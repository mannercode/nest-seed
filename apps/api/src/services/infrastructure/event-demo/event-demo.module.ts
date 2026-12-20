import { NatsPubSubModule } from '@mannercode/nest-common'
import { Module } from '@nestjs/common'
import { NATS_CONNECTION_NAME } from '#config'
import { DEMO_EVENTS_MAX_BYTES, EventDemoService } from './event-demo.service.js'
import { EventDemoConsumer } from './event-demo.consumer.js'
@Module({
    imports: [NatsPubSubModule.register({ natsName: NATS_CONNECTION_NAME })],
    providers: [
        EventDemoService,
        EventDemoConsumer,
        { provide: DEMO_EVENTS_MAX_BYTES, useValue: 256 * 1024 * 1024 }
    ],
    exports: [EventDemoService, EventDemoConsumer]
})
export class EventDemoModule {}
