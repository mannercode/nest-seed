import { RestateWorkflowClient, S3ObjectService } from '@mannercode/nest-common'
import { Logger } from '@nestjs/common'
import { metrics } from '@opentelemetry/api'
import {
    AggregationTemporality,
    InMemoryMetricExporter,
    MeterProvider,
    PeriodicExportingMetricReader
} from '@opentelemetry/sdk-metrics'
import { firstValueFrom } from 'rxjs'
import {
    type AppTestContext,
    advancePastUploadDeadline,
    createAndLoginUser,
    createAppTestContext,
    testAssets,
    uploadFile
} from '#test-helpers'
import { AssetsService, EventDemoService, EventDemoConsumer } from '#infrastructure'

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
            resourceMetrics.scopeMetrics.flatMap(({ scope, metrics }) =>
                metrics.map(({ descriptor, dataPoints }) => {
                    const point = dataPoints[0]
                    if (!point) throw new Error(`No data for ${descriptor.name}`)
                    return [
                        descriptor.name,
                        {
                            scope: scope.name,
                            unit: descriptor.unit,
                            attributes: point.attributes,
                            value: point.value
                        }
                    ] as const
                })
            )
        )
    }

    it('소비자가 멈춘 사이 발행한 메시지를 미처리 수와 저장 용량에 반영한다', async () => {
        const before = await collect()
        expect(before['nest.events.running']).toMatchObject({ scope: 'nest.operations', value: 1 })
        await fix.module.get(EventDemoConsumer).onModuleDestroy()
        await fix.module.get(EventDemoService).publish('user', { message: 'waiting' })
        const exported = await collect()
        expect(exported).toMatchObject({
            'nest.events.running': { value: 0 },
            'nest.events.pending': { value: 1 }
        })
        expect(exported['nest.events.bytes']?.value).toBeGreaterThan(
            Number(before['nest.events.bytes']?.value)
        )
        expect(exported['nest.events.capacity']?.value).toBeGreaterThan(
            Number(exported['nest.events.bytes']?.value)
        )
    })
    it('첫 전달에 실패한 메시지를 다시 전달하면 재시도 수를 기록하고 미처리 수에서 제외한다', async () => {
        const { accessToken, user } = await createAndLoginUser(fix)
        const events = fix.module.get(EventDemoService)
        const failure = new Error('NATS offline')
        vi.spyOn(events, 'broadcast').mockRejectedValueOnce(failure)
        using errors = vi.spyOn(Logger.prototype, 'error')
        const received = firstValueFrom(events.observe(user.id))
        await fix.httpClient
            .post('/event-demo/messages')
            .headers({ Authorization: 'Bearer ' + accessToken })
            .body({ message: 'retry' })
            .accepted()
        await received
        expect(errors).toHaveBeenCalledWith('Demo message delivery failed', failure)
        // 구독자에게 발행한 후 JetStream이 ACK를 반영할 때까지 두 상태가 다를 수 있다.
        await expect
            .poll(collect)
            .toMatchObject({
                'nest.events.pending': { value: 0 },
                'nest.events.retries': { scope: 'nest.events', value: 1 }
            })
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
        expect((await collect())['nest.job.pending']?.value).toBe(0)

        vi.spyOn(RestateWorkflowClient.prototype, 'submit').mockRejectedValueOnce(
            new Error('offline')
        )
        await fix.httpClient
            .post('/job-demo/jobs')
            .headers(headers)
            .body({ text: 'waiting' })
            .internalServerError()
        expect((await collect())['nest.job.pending']?.value).toBe(1)
    })
    it('만료 업로드를 정리하면 마지막 성공 시각을 초 단위로 기록한다', async () => {
        const { assetId } = await uploadFile(fix, testAssets.small)
        advancePastUploadDeadline(fix)
        const assets = fix.module.get(AssetsService)
        const started = Date.now() / 1000
        await assets.processDeletions()
        await expect(assets.findMany([assetId])).resolves.toEqual([])
        const exported = await collect()
        const success = exported['nest.cron.last_success']
        expect(success).toMatchObject({
            scope: 'nest.assets',
            attributes: { 'job.name': 'cleanup-expired-uploads' }
        })
        expect(success?.value).toBeGreaterThanOrEqual(started)
        expect(success?.value).toBeLessThanOrEqual(Date.now() / 1000)
        expect(exported['nest.cron.duration']).toMatchObject({ unit: 's', value: { count: 1 } })
    })
    it('만료 파일 세 개 중 두 개를 삭제하지 못하면 작업 실패 한 건과 파일 실패 두 건, 소요 시간을 기록한다', async () => {
        const removed = await uploadFile(fix, testAssets.small)
        await uploadFile(fix, testAssets.small)
        await uploadFile(fix, testAssets.small)
        advancePastUploadDeadline(fix)
        const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
        const deleteObject = storage.deleteObject.bind(storage)
        using clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
        vi.spyOn(storage, 'deleteObject').mockImplementation(async (key) => {
            if (key === removed.key) return deleteObject(key)
            clock.mockReturnValue(2500)
            throw new Error('S3 unavailable')
        })
        await expect(fix.module.get(AssetsService).processDeletions()).rejects.toBeInstanceOf(
            AggregateError
        )

        await expect(storage.isUploadComplete({ key: removed.key })).resolves.toBe(false)
        const exported = await collect()
        const attributes = { 'job.name': 'cleanup-expired-uploads' }
        expect(exported).toMatchObject({
            'nest.cron.failures': { attributes, value: 1 },
            'nest.assets.delete.failures': { value: 2 },
            'nest.cron.duration': { attributes, unit: 's', value: { count: 1, sum: 1.5 } }
        })
        expect(exported['nest.cron.last_success']).toBeUndefined()
    })
})
