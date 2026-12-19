import {
    AckPolicy,
    DeliverPolicy,
    DiscardPolicy,
    jetstream,
    jetstreamManager,
    ReplayPolicy,
    RetentionPolicy,
    StorageType,
    type JetStreamClient,
    type JsMsg
} from '@nats-io/jetstream'
import { nanos } from '@nats-io/transport-node'
import type { NatsConnection } from './nats.types.js'
import { JsonUtil } from '#common/utils'

export type DurableMessage = {
    decode: () => unknown
    acknowledge: () => void
    retryAfter: (delayMs: number) => void
    discard: (reason: string) => void
    deliveryCount: number
    sequence: number
}

export type DurableMessages = AsyncIterable<DurableMessage> & {
    /**
     * 첫 메시지를 읽기 전에 구독을 닫으면 다음 읽기에서 반복이 끝난다.
     * 구독이 오류로 종료되면 `close()`도 메시지를 읽을 때와 같은 오류를 던진다.
     */
    close: () => Promise<void>
}

export type JetStreamChannelOptions = {
    streamName: string
    consumerName: string
    subject: string
    description: string
    maxAgeMs: number
    duplicateWindowMs: number
    maxBytes: number
    replicas?: number
    ackWaitMs: number
}

// 메시지를 저장하고 일정 시간 안에 같은 ID로 다시 발행한 메시지를 걸러낸다.
// 처리 후에는 확인 응답(ACK)을 보내야 한다. 서버가 ACK를 받지 못하면 처리한 메시지가 다시 올 수 있다.
export class JetStreamChannel {
    private readonly client: JetStreamClient
    private initialization: Promise<void> | undefined

    constructor(
        private readonly connection: NatsConnection,
        private readonly options: JetStreamChannelOptions
    ) {
        this.client = jetstream(connection)
    }

    initialize(): Promise<void> {
        this.initialization ??= this.createResources().catch((error: unknown) => {
            this.initialization = undefined
            throw error
        })
        return this.initialization
    }

    async publish(payload: object, messageId: string): Promise<void> {
        await this.initialize()
        await this.client.publish(this.options.subject, JsonUtil.stringify(payload), {
            expect: { streamName: this.options.streamName },
            msgID: messageId
        })
    }

    async stats() {
        const manager = await jetstreamManager(this.connection)
        const { streamName, consumerName } = this.options
        const [stream, consumer] = await Promise.all([
            manager.streams.info(streamName),
            manager.consumers.info(streamName, consumerName)
        ])
        return {
            bytes: stream.state.bytes,
            capacity: stream.config.max_bytes,
            pending: consumer.num_pending + consumer.num_ack_pending
        }
    }

    async consume(): Promise<DurableMessages> {
        await this.initialize()
        const consumer = await this.client.consumers.get(
            this.options.streamName,
            this.options.consumerName
        )
        const messages = await consumer.consume({ max_messages: 1 })
        let activeIterator: AsyncIterator<JsMsg> | undefined
        let closing: Promise<void> | undefined

        async function closeConsumer() {
            const closed = messages.close()
            const iterator = activeIterator ?? messages[Symbol.asyncIterator]()
            while (!(await iterator.next()).done) {
                // SDK의 종료 신호까지 읽되 남은 메시지는 ACK하지 않는다.
            }
            const error = await closed
            if (error) throw error
        }

        return {
            close: () => (closing ??= closeConsumer()),
            async *[Symbol.asyncIterator]() {
                if (closing) return await closing
                const iterator = messages[Symbol.asyncIterator]()
                activeIterator ??= iterator
                for await (const message of { [Symbol.asyncIterator]: () => iterator }) {
                    yield {
                        decode: () => message.json(),
                        acknowledge: () => message.ack(),
                        retryAfter: (delayMs: number) => message.nak(delayMs),
                        discard: (reason: string) => message.term(reason),
                        deliveryCount: message.info.deliveryCount,
                        sequence: message.seq
                    }
                }
            }
        }
    }

    private async createResources(): Promise<void> {
        const options = this.options
        const manager = await jetstreamManager(this.connection)
        await manager.streams.add({
            description: options.description,
            discard: DiscardPolicy.New,
            duplicate_window: nanos(options.duplicateWindowMs),
            max_age: nanos(options.maxAgeMs),
            max_bytes: options.maxBytes,
            name: options.streamName,
            num_replicas: options.replicas ?? 1,
            retention: RetentionPolicy.Limits,
            storage: StorageType.File,
            subjects: [options.subject]
        })
        await manager.consumers.add(options.streamName, {
            ack_policy: AckPolicy.Explicit,
            ack_wait: nanos(options.ackWaitMs),
            deliver_policy: DeliverPolicy.All,
            durable_name: options.consumerName,
            filter_subject: options.subject,
            replay_policy: ReplayPolicy.Instant
        })
    }
}
