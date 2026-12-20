import { type DurableMessage, type DurableMessages } from '@mannercode/nest-common'
import { metrics } from '@opentelemetry/api'
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { DemoMessageSchema } from './dtos.js'
import { EventDemoService } from './event-demo.service.js'

@Injectable()
export class EventDemoConsumer implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(EventDemoConsumer.name)
    private readonly retries = metrics.getMeter('nest.events').createCounter('nest.events.retries')
    private messages: DurableMessages | undefined
    private task: Promise<void> | undefined
    private running = false
    private stopping = false
    get isRunning() {
        return this.running
    }
    constructor(private readonly events: EventDemoService) {}
    async onModuleInit() {
        this.messages = await this.events.consume()
        this.running = true
        this.task = this.consume(this.messages)
    }
    async onModuleDestroy() {
        this.stopping = true
        try {
            await this.messages?.close()
        } finally {
            await this.task
        }
    }
    private async consume(messages: DurableMessages) {
        try {
            for await (const message of messages) await this.process(message)
            if (!this.stopping) this.logger.error('Message consumer stopped unexpectedly')
        } catch (error) {
            if (!this.stopping) this.logger.error('Message consumer failed', error)
        } finally {
            this.running = false
        }
    }
    private async process(message: DurableMessage) {
        let event
        try {
            event = DemoMessageSchema.parse(message.decode())
        } catch (error) {
            this.logger.error('Invalid demo message', error)
            message.discard('Invalid demo message')
            return
        }
        try {
            // 발행 후 JetStream이 ACK를 받지 못하면 같은 ID의 이벤트가 다시 발행될 수 있다.
            await this.events.broadcast(event)
            message.acknowledge()
        } catch (error) {
            this.logger.error('Demo message delivery failed', error)
            this.retries.add(1)
            message.retryAfter(1000)
        }
    }
}
