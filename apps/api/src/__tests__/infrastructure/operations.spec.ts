import { RestateWorkflowClient } from '@mannercode/nest-common'
import { metrics } from '@opentelemetry/api'
import {
    AggregationTemporality,
    InMemoryMetricExporter,
    MeterProvider,
    PeriodicExportingMetricReader
} from '@opentelemetry/sdk-metrics'
import { firstValueFrom } from 'rxjs'
import { type AppTestContext, createAndLoginUser, createAppTestContext } from '#test-helpers'
import { AssetsService, EventDemoService, MessageConsumer } from '#infrastructure'

describe('운영 지표', () => {
    let fix: AppTestContext
    let reader: PeriodicExportingMetricReader
    let provider: MeterProvider
    beforeEach(async () => {
        reader = new PeriodicExportingMetricReader({
            exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE)
        })
        provider = new MeterProvider({ readers: [reader] })
        metrics.setGlobalMeterProvider(provider)
        fix = await createAppTestContext()
    })
    afterEach(async () => {
        try {
            await fix?.teardown()
        } finally {
            metrics.disable()
            await provider.shutdown()
        }
    })
    async function collect() {
        const { resourceMetrics, errors } = await reader.collect()
        expect(errors).toEqual([])
        return Object.fromEntries(
            resourceMetrics.scopeMetrics.flatMap(({ metrics }) =>
                metrics.map((m) => [m.descriptor.name, m.dataPoints[0]!.value])
            )
        )
    }

    it('소비자가 멈춘 사이 발행한 메시지를 미처리 수와 저장 용량에 반영한다', async () => {
        const before = await collect()
        expect(before['nest.events.running']).toBe(1)
        await fix.module.get(MessageConsumer).onModuleDestroy()
        await fix.module.get(EventDemoService).publish('user', { message: 'waiting' })
        const exported = await collect()
        expect(exported).toMatchObject({ 'nest.events.running': 0, 'nest.events.pending': 1 })
        expect(exported['nest.events.bytes']).toBeGreaterThan(Number(before['nest.events.bytes']))
        expect(exported['nest.events.capacity']).toBeGreaterThan(
            Number(exported['nest.events.bytes'])
        )
    })
    it('첫 전달에 실패한 메시지를 다시 전달하면 재시도 수를 기록하고 미처리 수에서 제외한다', async () => {
        const { accessToken, user } = await createAndLoginUser(fix)
        const events = fix.module.get(EventDemoService)
        vi.spyOn(events, 'deliver').mockRejectedValueOnce(new Error('NATS offline'))
        const received = firstValueFrom(events.observe(user.id))
        await fix.httpClient
            .post('/event-demo/messages')
            .headers({ Authorization: 'Bearer ' + accessToken })
            .body({ message: 'retry' })
            .accepted()
        await received
        // 구독자에게 발행한 후 JetStream이 ACK를 반영할 때까지 두 상태가 다를 수 있다.
        await expect
            .poll(collect)
            .toMatchObject({ 'nest.events.pending': 0, 'nest.events.retries': 1 })
    })
    it('앱이 종료되면 닫힌 연결을 사용하던 지표를 더 이상 보고하지 않는다', async () => {
        await fix.teardown()
        const exported = await collect()
        expect(Object.keys(exported)).not.toContain('nest.events.running')
        expect(Object.keys(exported)).not.toContain('nest.events.pending')
        expect(Object.keys(exported)).not.toContain('nest.job.pending')
    })
    it('완료된 작업은 제외하고 Restate로 전달하지 못한 작업만 미완료 수에 반영한다', async () => {
        const { accessToken } = await createAndLoginUser(fix)
        const headers = { Authorization: 'Bearer ' + accessToken }
        const { body: completed } = await fix.httpClient
            .post('/job-demo/jobs')
            .headers(headers)
            .body({ text: 'done' })
            .accepted()
        await expect
            .poll(async () => {
                const { body } = await fix.httpClient
                    .get('/job-demo/jobs/' + completed.jobId)
                    .headers(headers)
                    .ok()
                return body.status
            })
            .toBe('completed')
        expect((await collect())['nest.job.pending']).toBe(0)

        vi.spyOn(RestateWorkflowClient.prototype, 'submit').mockRejectedValueOnce(
            new Error('offline')
        )
        await fix.httpClient
            .post('/job-demo/jobs')
            .headers(headers)
            .body({ text: 'waiting' })
            .internalServerError()
        expect((await collect())['nest.job.pending']).toBe(1)
    })
    it('만료 업로드를 정리하면 마지막 성공 시각을 초 단위로 기록한다', async () => {
        const started = Date.now() / 1000
        await fix.module.get(AssetsService).cleanupExpiredUploads()
        const success = (await collect())['nest.cron.last_success']
        expect(success).toBeGreaterThanOrEqual(started)
        expect(success).toBeLessThanOrEqual(Date.now() / 1000)
    })
})
