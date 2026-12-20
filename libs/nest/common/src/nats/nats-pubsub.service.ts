import { DynamicModule, Inject, Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common'
import type { NatsConnection } from './nats.types.js'
import { defaultTo } from '@mannercode/utils'
import { getNatsConnectionToken } from './nats.tokens.js'

type MessageHandler = (message: string) => void
type Subscription = ReturnType<NatsConnection['subscribe']>

type SubscriptionState = {
    handlers: Set<MessageHandler>
    ready: Promise<void>
    queue: string | undefined
    sub: Subscription
    subject: string
}

function getSubscriptionKey(subject: string, queue?: string) {
    return JSON.stringify([subject, queue ?? null])
}

// 같은 subject/queue의 핸들러는 등록 순서로 실행한다.
@Injectable()
export class NatsPubSubService implements OnModuleDestroy {
    private readonly logger = new Logger(NatsPubSubService.name)
    private readonly subscriptions = new Map<string, SubscriptionState>()
    private readonly consumeTasks = new Set<Promise<void>>()

    private stopping = false

    constructor(private readonly connection: NatsConnection) {}

    static getInjectionToken(name?: string) {
        return `NatsPubSubService_${defaultTo(name, 'default')}`
    }

    /** @deprecated getInjectionToken을 사용한다. */
    static getName = NatsPubSubService.getInjectionToken

    async onModuleDestroy() {
        this.stopping = true
        for (const { handlers, sub } of this.subscriptions.values()) {
            handlers.clear()
            sub.unsubscribe()
        }
        this.subscriptions.clear()
        await Promise.all(this.consumeTasks)
    }

    async publish(subject: string, message: string): Promise<void> {
        this.connection.publish(subject, message)
        // 메시지를 보낸 뒤 `flush()`로 서버의 응답을 확인하고 나서 `publish()`를 끝낸다.
        await this.connection.flush()
    }

    async subscribe(
        subject: string,
        handler: MessageHandler,
        options: { queue?: string } = {}
    ): Promise<void> {
        if (this.stopping) throw new Error('NATS subscription service is stopping')
        const key = getSubscriptionKey(subject, options.queue)
        let state = this.subscriptions.get(key)
        if (!state) {
            const sub = this.connection.subscribe(subject, { queue: options.queue })
            state = {
                handlers: new Set(),
                ready: this.connection.flush(),
                queue: options.queue,
                sub,
                subject
            }
            this.subscriptions.set(key, state)
            this.startConsumeLoop(key, state)
        }

        state.handlers.add(handler)
        try {
            // 같은 구독에 여러 핸들러를 동시에 등록해도 모두 서버가 구독 요청을 처리할 때까지 기다린다.
            await state.ready
            if (this.subscriptions.get(key) !== state) {
                throw new Error('NATS subscription ended before it was ready')
            }
        } catch (error) {
            this.removeSubscription(key, state)
            throw error
        }
    }

    async unsubscribe(subject: string, handler: MessageHandler): Promise<void> {
        for (const [key, state] of this.subscriptions) {
            if (state.subject !== subject) continue

            state.handlers.delete(handler)
            if (state.handlers.size === 0) this.removeSubscription(key, state)
        }
    }

    private removeSubscription(key: string, state: SubscriptionState) {
        if (this.subscriptions.get(key) === state) {
            this.subscriptions.delete(key)
            state.handlers.clear()
            state.sub.unsubscribe()
        }
    }

    private startConsumeLoop(key: string, state: SubscriptionState) {
        // 수신 중단과 메시지가 없는 상태를 구분하려고 오류를 기록한다.
        const task = (async () => {
            try {
                for await (const msg of state.sub) {
                    const text = msg.string()
                    for (const handler of state.handlers) {
                        try {
                            await handler(text)
                        } catch (err) {
                            this.logger.error(
                                `NATS message handler failed (subject=${state.subject}, queue=${state.queue ?? 'none'})`,
                                err
                            )
                        }
                    }
                }
            } catch (err) {
                this.logger.error(
                    `NATS consume loop terminated unexpectedly (subject=${state.subject}, queue=${state.queue ?? 'none'})`,
                    err
                )
            } finally {
                this.removeSubscription(key, state)
            }
        })()
        this.consumeTasks.add(task)
        void task.finally(() => this.consumeTasks.delete(task))
    }
}

export type NatsPubSubModuleOptions = { name?: string; natsName?: string }

export function InjectNatsPubSub(name?: string): ParameterDecorator {
    return Inject(NatsPubSubService.getInjectionToken(name))
}

@Module({})
export class NatsPubSubModule {
    static register(options: NatsPubSubModuleOptions = {}): DynamicModule {
        const { name, natsName } = options

        const provider = {
            inject: [getNatsConnectionToken(natsName)],
            provide: NatsPubSubService.getInjectionToken(name),
            useFactory: (connection: NatsConnection) => new NatsPubSubService(connection)
        }

        return { exports: [provider], module: NatsPubSubModule, providers: [provider] }
    }
}
