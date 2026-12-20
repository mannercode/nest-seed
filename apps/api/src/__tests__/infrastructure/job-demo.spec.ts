import { RestateWorkflowClient, TemporalJsonSerde } from '@mannercode/nest-common'
import { nullObjectId } from '@mannercode/nest-testing'
import type { INestApplication } from '@nestjs/common'
import {
    context,
    createContextKey,
    INVALID_SPAN_CONTEXT,
    propagation,
    ROOT_CONTEXT,
    SpanKind,
    trace,
    type TextMapPropagator,
    type Tracer,
    type TracerProvider
} from '@opentelemetry/api'
import { connect, HttpCallError } from '@restatedev/restate-sdk-clients'
import { Collection } from 'mongodb'
import { z } from 'zod'
import { AppConfigService } from '#config'
import {
    JobDemoService,
    TextJobInputSchema,
    type TextJobResult,
    TextJobResultSchema,
    TextJobSchema,
    TextJobWorkflow
} from '#infrastructure'
import {
    createAppTestContext,
    createAndLoginUser,
    createUser,
    loginUser,
    unregisterRestateDeployment,
    type AppTestContext
} from '#test-helpers'

describe('작업을 제출할 수 없는 테스트 앱에서', () => {
    let fix: AppTestContext
    beforeEach(async () => {
        fix = await createAppTestContext({
            overrideProviders: [{ original: JobDemoService, replacement: {} }]
        })
    })
    afterEach(() => fix?.teardown())

    it('GET /health는 200을 반환한다', async () => {
        const { body } = await fix.httpClient.get('/health').ok()
        expect(body.status).toBe('ok')
    })

    it('Restate에 프로젝트별 워크플로의 중단 시간과 완료 결과 보관 기간을 등록한다', async () => {
        const response = await fetch(fix.deploymentUrl)
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
            services: expect.arrayContaining([
                expect.objectContaining({
                    name: 'TextJob-' + fix.app.get(AppConfigService).projectId,
                    ty: 'Workflow',
                    inactivity_timeout: '1m 5s',
                    abort_timeout: '5s',
                    workflow_completion_retention: '1d'
                })
            ])
        })
    })
})

describe('임시 Restate 배포 정리', () => {
    const failure = new HttpCallError(404, 'workflow not found', 'result unavailable')
    let waitForWorkflows: () => Promise<void>
    beforeEach(async () => {
        const jobs = { submit: vi.fn().mockResolvedValue({ jobId: 'job' }) }
        waitForWorkflows = trackRestateCompletions(jobs, vi.fn().mockRejectedValue(failure))
        await jobs.submit('user', { text: 'value' })
    })
    it('작업 완료를 확인할 수 없으면 조회 오류를 전달한다', async () => {
        await expect(waitForWorkflows()).rejects.toMatchObject({ errors: [failure] })
    })
})

describe('JobDemoService', () => {
    let fix: AppTestContext
    let token: string
    let jobs: ReturnType<typeof trackJobResults>
    beforeEach(async () => {
        fix = await createAppTestContext({
            configureApp: async (app) => {
                jobs = trackJobResults(app)
            },
            beforeDeploymentRemoval: () => jobs.waitForWorkflows()
        })
        token = (await createAndLoginUser(fix)).accessToken
    })
    afterEach(() => fix?.teardown())
    describe('인증 없이 작업을 요청하면', () => {
        it('401을 반환한다', async () => {
            await fix.httpClient.post('/job-demo/jobs').body({ text: 'hello' }).unauthorized()
        })
    })
    describe('빈 문자열로 작업을 제출하면', () => {
        it('400을 반환한다', async () => {
            await fix.httpClient
                .post('/job-demo/jobs')
                .headers({ Authorization: 'Bearer ' + token })
                .body({ text: '' })
                .badRequest()
        })
    })
    describe('Restate에 등록되지 않은 워크플로로 작업을 제출하면', () => {
        beforeEach(() => {
            const { definition } = fix.app.get(TextJobWorkflow)
            const missing = { name: 'Unregistered-' + definition.name }
            const ingress = connect({ url: fix.app.get(AppConfigService).restate.ingressUrl })
            vi.spyOn(RestateWorkflowClient.prototype, 'submit').mockImplementationOnce(
                (input, jobId) =>
                    ingress
                        .workflowClient<typeof definition>(missing, jobId)
                        .workflowSubmit(TextJobInputSchema.parse(input))
            )
        })
        it('500을 반환하고 앱 종료 시 임시 배포를 삭제한다', async () => {
            await fix.httpClient
                .post('/job-demo/jobs')
                .headers({ Authorization: 'Bearer ' + token })
                .body({ text: 'hello' })
                .internalServerError()
            await fix.teardown()
            expect((await fetch(fix.deploymentUrl)).status).toBe(404)
        })
    })
    describe('작업의 접수 응답을 받지 못하면', () => {
        const failure = new Error('submission response lost')
        beforeEach(() => {
            vi.spyOn(RestateWorkflowClient.prototype, 'submit').mockRejectedValueOnce(failure)
        })
        // 이 테스트는 전송 전에 실패를 주입했으므로 남겨 둔 배포를 지울 수 있다.
        afterEach(() => unregisterRestateDeployment(fix.deploymentUrl))
        it('제출 요청에 500을 반환한다. 앱을 종료할 때는 배포를 남겨 두고 접수 오류를 전달한다', async () => {
            await fix.httpClient
                .post('/job-demo/jobs')
                .headers({ Authorization: 'Bearer ' + token })
                .body({ text: 'hello' })
                .internalServerError()
            await expect(fix.teardown()).rejects.toMatchObject({ errors: [failure] })
            expect((await fetch(fix.deploymentUrl)).status).toBe(200)
        })
    })
    async function submitTextJob(text: string) {
        const { body } = await fix.httpClient
            .post('/job-demo/jobs')
            .headers({ Authorization: 'Bearer ' + token })
            .body({ text })
            .accepted({ schema: z.object({ jobId: z.string() }) })
        return body.jobId
    }

    async function expectStoredResult(jobId: string, result: TextJobResult) {
        await fix.httpClient
            .get('/job-demo/jobs/' + jobId)
            .headers({ Authorization: 'Bearer ' + token })
            .ok({ schema: TextJobSchema, expected: { jobId, status: 'completed', result } })
    }

    async function expectCompletedJob(jobId: string, result: TextJobResult) {
        await expect(jobs.waitForJob(jobId)).resolves.toEqual(result)
        await expectStoredResult(jobId, result)
    }

    it('워커가 작업을 완료하면 제출 요청의 추적 정보에 연결된 소비자 스팬을 내보낸다', async () => {
        using cleanup = new DisposableStack()
        const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
        const finished = collectWorkerSpans(traceparent, cleanup)

        await submitTextJob('trace')
        await jobs.waitForWorkflows()

        expect(finished).toContainEqual({
            scope: 'nest.jobs',
            name: 'TextJob.run',
            kind: SpanKind.CONSUMER,
            traceparent
        })
    })

    describe('같은 사용자가 서로 다른 텍스트 작업을 제출하면', () => {
        it('각 작업 ID에 해당하는 대문자 변환 결과를 반환한다', async () => {
            const firstId = await submitTextJob('Hello 🌱')
            const secondId = await submitTextJob('straße!')
            await jobs.waitForWorkflows()
            await expectCompletedJob(firstId, { text: 'HELLO 🌱', characterCount: 7 })
            await expectCompletedJob(secondId, { text: 'STRASSE!', characterCount: 8 })
        })
    })
    describe('본인이 제출한 작업이 있어도', () => {
        it('존재하지 않는 작업 ID로 조회하면 404를 반환한다', async () => {
            await submitTextJob('existing')
            await fix.httpClient
                .get('/job-demo/jobs/' + nullObjectId)
                .headers({ Authorization: 'Bearer ' + token })
                .notFound()
        })
    })
    describe('첫 결과 저장이 실패하면', () => {
        let writeFailure: Promise<void>
        beforeEach(() => {
            const failed = Promise.withResolvers<void>()
            writeFailure = failed.promise
            vi.spyOn(Collection.prototype, 'updateOne').mockImplementationOnce(async () => {
                failed.resolve()
                throw new Error('storage unavailable')
            })
        })
        it('재시도 후 같은 작업의 결과를 조회할 수 있다', async () => {
            const jobId = await submitTextJob('Hello 🌱')
            await writeFailure
            await expectCompletedJob(jobId, { text: 'HELLO 🌱', characterCount: 7 })
        })
    })
    it('결과 저장 직후 DB 응답이 유실되면 재시도 후에도 같은 작업 ID로 동일한 결과를 반환한다', async () => {
        const stored = Promise.withResolvers<void>()
        const loseResponse = Promise.withResolvers<void>()
        const updateOne = Collection.prototype.updateOne
        vi.spyOn(Collection.prototype, 'updateOne').mockImplementationOnce(async function (
            this: Collection,
            ...args
        ) {
            await updateOne.apply(this, args)
            stored.resolve()
            await loseResponse.promise
            throw new Error('write response lost')
        })

        const result = { text: 'STRASSE!', characterCount: 8 }
        let jobId: string
        try {
            jobId = await submitTextJob('straße!')
            await stored.promise
            await expectStoredResult(jobId, result)
        } finally {
            loseResponse.resolve()
        }
        await expectCompletedJob(jobId, result)
    })
    describe('작업 결과를 저장하기 전에', () => {
        const started = () => Promise.withResolvers<void>()
        let entered: ReturnType<typeof started>
        let resume: ReturnType<typeof started>
        beforeEach(() => {
            entered = started()
            resume = started()
            const updateOne = Collection.prototype.updateOne
            vi.spyOn(Collection.prototype, 'updateOne').mockImplementationOnce(async function (
                this: Collection,
                ...args
            ) {
                entered.resolve()
                await resume.promise
                return updateOne.apply(this, args)
            })
        })
        afterEach(() => resume.resolve())
        it('조회하면 pending을 반환한다', async () => {
            try {
                const { body } = await fix.httpClient
                    .post('/job-demo/jobs')
                    .headers({ Authorization: 'Bearer ' + token })
                    .body({ text: 'waiting' })
                    .accepted()
                await entered.promise
                await fix.httpClient
                    .get('/job-demo/jobs/' + body.jobId)
                    .headers({ Authorization: 'Bearer ' + token })
                    .ok({
                        schema: TextJobSchema,
                        expected: { jobId: body.jobId, status: 'pending' }
                    })
            } finally {
                resume.resolve()
            }
        })
    })
    describe('다른 사용자가 제출한 작업이면', () => {
        let jobId: string
        let otherToken: string
        beforeEach(async () => {
            const { body } = await fix.httpClient
                .post('/job-demo/jobs')
                .headers({ Authorization: 'Bearer ' + token })
                .body({ text: 'private' })
                .accepted()
            jobId = body.jobId
            const user = await createUser(fix, { email: 'other@mail.com' })
            otherToken = (
                await loginUser(fix, { email: user.email, password: 'Example password 1!' })
            ).accessToken
        })
        it('조회하면 404를 반환한다', async () => {
            await fix.httpClient
                .get('/job-demo/jobs/' + jobId)
                .headers({ Authorization: 'Bearer ' + otherToken })
                .notFound()
        })
    })
})

function collectWorkerSpans(traceparent: string, cleanup: DisposableStack) {
    const parentKey = createContextKey('traceparent')
    const requestContext = ROOT_CONTEXT.setValue(parentKey, traceparent)
    cleanup.use(vi.spyOn(context, 'active').mockReturnValue(requestContext))
    const finished: unknown[] = []
    const propagator: TextMapPropagator = {
        fields: () => ['traceparent'],
        inject: (source, carrier, setter) => {
            const parent = source.getValue(parentKey)
            if (typeof parent === 'string') setter.set(carrier, 'traceparent', parent)
        },
        extract: (target, carrier, getter) =>
            target.setValue(parentKey, getter.get(carrier, 'traceparent'))
    }
    const provider: TracerProvider = {
        getTracer(scope) {
            const startSpan: Tracer['startSpan'] = (name, options, parent) => {
                const span = trace.wrapSpanContext(INVALID_SPAN_CONTEXT)
                span.end = () => {
                    finished.push({
                        scope,
                        name,
                        kind: options?.kind,
                        traceparent: parent?.getValue(parentKey)
                    })
                }
                return span
            }
            const startActiveSpan = (
                ...[name, options, parent, run]: Parameters<Tracer['startActiveSpan']>
            ) => run(startSpan(name, options, parent))
            return { startSpan, startActiveSpan: startActiveSpan as Tracer['startActiveSpan'] }
        }
    }
    if (!propagation.setGlobalPropagator(propagator))
        throw new Error('Propagator already registered')
    cleanup.defer(() => propagation.disable())
    if (!trace.setGlobalTracerProvider(provider))
        throw new Error('Tracer provider already registered')
    cleanup.defer(() => trace.disable())
    return finished
}

function trackJobResults(app: INestApplication) {
    const { restate } = app.get(AppConfigService)
    const ingress = connect({ url: restate.ingressUrl, retry: true, serde: TemporalJsonSerde })
    const { definition } = app.get(TextJobWorkflow)
    const waitForJob = async (jobId: string) =>
        TextJobResultSchema.parse(
            await ingress.workflowClient<typeof definition>(definition, jobId).workflowAttach()
        )
    const waitForWorkflows = trackRestateCompletions(app.get(JobDemoService), waitForJob)
    return { waitForJob, waitForWorkflows }
}

function trackRestateCompletions(
    jobs: Pick<JobDemoService, 'submit'>,
    waitForJob: (jobId: string) => Promise<unknown>
) {
    const completions = new Set<Promise<unknown>>()
    const failures: unknown[] = []
    const submit = jobs.submit.bind(jobs)
    jobs.submit = (...args) => {
        const submission = submit(...args)
        const completion = submission
            .then(
                ({ jobId }) => waitForJob(jobId),
                (error: unknown) => {
                    // 제출 시 404는 Restate에 대상이 없어 기다릴 작업도 없다는 응답이다.
                    if (!(error instanceof HttpCallError && error.status === 404)) throw error
                }
            )
            .catch((error: unknown) => failures.push(error))
            .finally(() => completions.delete(completion))
        completions.add(completion)
        return submission
    }
    return async () => {
        while (completions.size > 0) await Promise.all(completions)
        if (failures.length)
            throw new AggregateError(failures, 'Could not confirm Restate workflow completion')
    }
}
