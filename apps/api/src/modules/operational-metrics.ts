import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { metrics, type BatchObservableResult, type ObservableResult } from '@opentelemetry/api'
import { EventDemoService, JobDemoService, EventDemoConsumer } from '#infrastructure'

@Injectable()
export class OperationalMetrics implements OnModuleInit, OnModuleDestroy {
    private readonly meter = metrics.getMeter('nest.operations')
    private readonly bytes = this.meter.createObservableGauge('nest.events.bytes')
    private readonly capacity = this.meter.createObservableGauge('nest.events.capacity')
    private readonly pending = this.meter.createObservableGauge('nest.events.pending')
    private readonly running = this.meter.createObservableGauge('nest.events.running')
    private readonly jobsPending = this.meter.createObservableGauge('nest.job.pending')
    private readonly stream = [this.bytes, this.capacity, this.pending]
    constructor(
        private readonly events: EventDemoService,
        private readonly consumer: EventDemoConsumer,
        private readonly jobs: JobDemoService
    ) {}
    private readonly collectStream = async (result: BatchObservableResult) => {
        const stats = await this.events.stats()
        result.observe(this.pending, stats.pending)
        result.observe(this.capacity, stats.capacity)
        result.observe(this.bytes, stats.bytes)
    }
    private readonly collectConsumer = (result: ObservableResult) =>
        result.observe(Number(this.consumer.isRunning))
    private readonly collectJobs = async (result: ObservableResult) =>
        result.observe(await this.jobs.pendingCount())
    onModuleInit() {
        this.meter.addBatchObservableCallback(this.collectStream, this.stream)
        this.running.addCallback(this.collectConsumer)
        this.jobsPending.addCallback(this.collectJobs)
    }
    onModuleDestroy() {
        this.meter.removeBatchObservableCallback(this.collectStream, this.stream)
        this.running.removeCallback(this.collectConsumer)
        this.jobsPending.removeCallback(this.collectJobs)
    }
}
