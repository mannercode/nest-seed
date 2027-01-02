import { EventDemoConsumer } from '#infrastructure'
import {
    getRedisConnectionToken,
    MongoConnection,
    type RedisConnection,
    RestateEndpoint
} from '@mannercode/nest-common'
import { HttpTestClient } from '@mannercode/nest-testing'
import { NestFactory } from '@nestjs/core'
import { MongoNotConnectedError } from 'mongodb'
import { Console } from 'node:console'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { hostname } from 'node:os'
import { PassThrough } from 'node:stream'
import { z } from 'zod'
import { AppConfigService, REDIS_CONNECTION_NAME } from '#config'
import { bootstrap } from '#api/bootstrap'
import {
    type AppTestContext,
    buildCreateUserDto,
    createAppTestContext,
    testConfig,
    unregisterRestateDeployment
} from '#test-helpers'

async function registeredUri(deployment: URL) {
    const response = await fetch(deployment)
    expect(response.status).toBe(200)
    const { uri } = z.object({ uri: z.url() }).parse(await response.json())
    return new URL(uri).href
}

describe('Health', () => {
    let fix: AppTestContext
    let teardown: AppTestContext['teardown'] | undefined

    beforeEach(async () => {
        teardown = undefined

        fix = await createAppTestContext()
        teardown = fix.teardown
    })

    afterEach(() => teardown?.())

    describe('GET /health/live', () => {
        it('MongoDB와 Redis가 응답하지 않아도 200을 반환한다', async () => {
            const redis = fix.module.get<RedisConnection>(
                getRedisConnectionToken(REDIS_CONNECTION_NAME)
            )
            vi.spyOn(redis, 'ping').mockRejectedValue(new Error('redis down'))
            vi.spyOn(fix.module.get(MongoConnection), 'ping').mockRejectedValue(
                new Error('mongo down')
            )
            const { body } = await fix.httpClient.get('/health/live').ok()
            expect(body).toEqual({ status: 'ok' })
        })
    })

    describe('GET /health/ready', () => {
        it('JetStream 소비자가 종료됐어도 200을 반환한다', async () => {
            await fix.module.get(EventDemoConsumer).onModuleDestroy()
            const { body } = await fix.httpClient.get('/health/ready').ok()
            expect(body).toEqual({ status: 'ok' })
        })

        it('MongoDB에 연결할 수 없으면 상세 오류를 제외하고 503을 반환한다', async () => {
            vi.spyOn(fix.module.get(MongoConnection), 'ping').mockRejectedValueOnce(
                new Error('mongo down')
            )
            const { body } = await fix.httpClient.get('/health/ready').serviceUnavailable()
            expect(body).toEqual({ status: 'error' })
        })

        it('Redis에 연결할 수 없으면 상세 오류를 제외하고 503을 반환한다', async () => {
            const redis = fix.module.get<RedisConnection>(
                getRedisConnectionToken(REDIS_CONNECTION_NAME)
            )
            vi.spyOn(redis, 'ping').mockRejectedValueOnce(new Error('redis down'))
            const { body } = await fix.httpClient.get('/health/ready').serviceUnavailable()
            expect(body).toEqual({ status: 'error' })
        })
    })

    describe('GET /health', () => {
        describe('MongoDB·Redis·NATS·Restate 연결이 정상이면', () => {
            it('200을 반환한다', async () => {
                const { body } = await fix.httpClient.get('/health').ok()

                const allUp = {
                    mongodb: { status: 'up' },
                    redis: { status: 'up' },
                    nats: { status: 'up' },
                    restate: { status: 'up' }
                }
                expect(body).toEqual({ status: 'ok', info: allUp, error: {}, details: allUp })
            })
        })

        describe('연결은 살아 있고 JetStream 소비자가 종료됐으면', () => {
            beforeEach(async () => {
                await fix.module.get(EventDemoConsumer).onModuleDestroy()
            })
            it('503과 NATS 소비 중단 사유를 반환한다', async () => {
                const { body } = await fix.httpClient.get('/health').serviceUnavailable()
                expect(body.error).toEqual({
                    nats: { status: 'down', reason: 'JetStream message consumer is stopped' }
                })
            })
        })
        describe('MongoDB 상태 확인에 실패하면', () => {
            beforeEach(() => {
                const mongo = fix.module.get(MongoConnection)
                vi.spyOn(mongo.db, 'command').mockRejectedValueOnce(new Error('mongo down'))
            })

            it('503과 MongoDB 실패 정보를 반환한다', async () => {
                const { body } = await fix.httpClient.get('/health').serviceUnavailable()
                const info = {
                    redis: { status: 'up' },
                    nats: { status: 'up' },
                    restate: { status: 'up' }
                }
                const error = { mongodb: { reason: 'Error: mongo down', status: 'down' } }

                expect(body).toEqual({
                    status: 'error',
                    info,
                    error,
                    details: { ...info, ...error }
                })
            })
        })
    })
})

describe('API 시작', () => {
    beforeEach(() => {
        vi.spyOn(AppConfigService.prototype, 'http', 'get').mockReturnValue({
            ...testConfig().http,
            port: 0
        })
    })

    it('앱이 실행되는 동안만 SIGTERM 종료 신호를 구독한다', async () => {
        const before = process.listeners('SIGTERM')
        const app = await bootstrap({ RESTATE_REGISTRATION: 'external' })
        try {
            expect(process.listeners('SIGTERM').some((handler) => !before.includes(handler))).toBe(
                true
            )
        } finally {
            await app.close()
        }
        expect(process.listeners('SIGTERM')).toEqual(before)
    })

    it('로거가 준비되기 전의 Nest 시작 로그와 실제 서버 주소를 ECS 로그로 내보낸다', async () => {
        vi.spyOn(AppConfigService.prototype, 'log', 'get').mockReturnValue({
            ...testConfig().log,
            consoleLogLevel: 'info'
        })
        await using cleanup = new AsyncDisposableStack()
        const output = new PassThrough()
        let log = ''
        output.setEncoding('utf8').on('data', (chunk) => {
            log += chunk
        })
        vi.stubGlobal('console', new Console(output))
        cleanup.defer(() => {
            vi.unstubAllGlobals()
        })
        const app = await bootstrap({ RESTATE_REGISTRATION: 'external' })
        cleanup.defer(() => app.close())

        const records = log
            .split('\n')
            .filter((line) => line.startsWith('{'))
            .map((line) => JSON.parse(line))
        expect(records).toContainEqual(
            expect.objectContaining({
                'ecs.version': expect.any(String),
                'log.level': 'info',
                message: expect.stringContaining('Starting Nest application')
            })
        )
        expect(records).toContainEqual(
            expect.objectContaining({
                'log.level': 'info',
                message: expect.stringMatching(/\S/),
                url: await app.getUrl()
            })
        )
    })
    it('테스트 앱은 호스트명과 실제 배정된 포트로 Restate에 등록한다', async () => {
        const fix = await createAppTestContext()
        try {
            const port = fix.app.get(RestateEndpoint).port
            expect(port).toBeGreaterThan(0)
            expect(await registeredUri(fix.deploymentUrl)).toBe(`http://${hostname()}:${port}/v2/`)
        } finally {
            await fix.teardown()
        }
    })

    describe('배포 진입점으로 API를 시작하면', () => {
        let deploymentHost: string
        let deployment: URL | undefined
        let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined
        const observeCreate = () => vi.spyOn(NestFactory, 'create')
        let created: ReturnType<typeof observeCreate>
        beforeEach(async () => {
            created = observeCreate()
            // 개발용 호스트명과 구분할 수 있도록 같은 리스너의 IP 주소를 지정한다.
            deploymentHost = (await lookup(hostname(), { family: 4 })).address
            vi.stubEnv('RESTATE_DEPLOYMENT_URI', `http://${deploymentHost}:0`)
            const register = RestateEndpoint.prototype.register
            vi.spyOn(RestateEndpoint.prototype, 'register').mockImplementationOnce(async function (
                this: RestateEndpoint,
                admin,
                uri
            ) {
                const target = new URL(uri)
                if (target.port === '0') target.port = String(this.port)
                deployment = await register.call(this, admin, target.href)
                return deployment
            })
        })
        afterEach(async () => {
            try {
                if (deployment) await unregisterRestateDeployment(deployment)
            } finally {
                await app?.close()
            }
        })
        it('지정한 주소로 Restate에 등록하고 상태 확인 요청에 200과 복제본 ID를 반환한다', async () => {
            await import('#api/main')
            app = await created.mock.results[0]!.value
            const port = app!.get(RestateEndpoint).port
            expect(await registeredUri(deployment!)).toBe(`http://${deploymentHost}:${port}/`)
            const response = await fetch(new URL('/health', await app!.getUrl()))
            expect(response.status).toBe(200)
            expect(response.headers.get('x-replica-id')).toBe(hostname())
            expect(await response.json()).toMatchObject({ status: 'ok' })
        })
    })
    describe('배포 도구가 Restate 등록을 담당하면', () => {
        let app: Awaited<ReturnType<typeof bootstrap>>
        let client: HttpTestClient
        let closing: Promise<void> | undefined

        beforeEach(async () => {
            closing = undefined
            vi.spyOn(RestateEndpoint.prototype, 'register').mockRejectedValue(
                new Error('admin down')
            )
            app = await bootstrap({ RESTATE_REGISTRATION: 'external' })
            client = new HttpTestClient(await app.getUrl())
        })
        afterEach(() => closing ?? app?.close())

        it('gzip을 지원하는 클라이언트에 큰 JSON 응답을 압축해 반환한다', async () => {
            const user = buildCreateUserDto({ name: '가'.repeat(500) })
            const response = await fetch(new URL('/users', client.serverUrl), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip' },
                body: JSON.stringify(user)
            })
            expect(response.status).toBe(201)
            expect(response.headers.get('content-encoding')).toBe('gzip')
            expect(await response.json()).toMatchObject({ name: user.name })
        })

        it('앱을 종료하면 열려 있는 SSE 연결을 끝낸다', async () => {
            const user = buildCreateUserDto()
            await client.post('/users').body(user).created()
            const { body } = await client
                .post('/users/login')
                .body({ email: user.email, password: user.password })
                .ok()
            const stream = await fetch(new URL('/event-demo/event-stream', client.serverUrl), {
                headers: { Authorization: 'Bearer ' + body.accessToken }
            })
            expect(stream.status).toBe(200)
            closing = app.close()
            expect((await stream.text()).trim()).toBe('')
            await closing
        })

        it('HTTP 어댑터는 진행 중인 요청이 끝날 때까지 종료를 보류하고 새 요청에는 503을 반환한다', async () => {
            await client.get('/users/viewer').ok({ expected: { userId: null } })
            const mongo = app.get(MongoConnection)
            const ping = mongo.ping.bind(mongo)
            const started = Promise.withResolvers<void>()
            const release = Promise.withResolvers<void>()
            vi.spyOn(mongo, 'ping').mockImplementationOnce(async () => {
                started.resolve()
                await release.promise
                await ping()
            })
            const pending = client.get('/health/ready').ok()
            await Promise.race([started.promise, pending])
            // app.close()는 HTTP 요청을 추적하지 않아도 서버 소켓이 닫힐 때까지 기다린다.
            // Nest가 DB 연결을 닫아도 되는 시점은 HTTP 어댑터의 beforeClose가 결정한다.
            let drained = false
            const draining = Promise.resolve(app.getHttpAdapter().beforeClose?.()).then(() => {
                drained = true
            })
            try {
                const response = await fetch(new URL('/users/viewer', client.serverUrl))
                expect(response.status).toBe(503)
                expect(response.headers.get('connection')).toBe('close')
                expect(drained).toBe(false)
            } finally {
                release.resolve()
                await pending
            }
            await draining
        })
    })
    describe('HTTP 본문 크기 설정이 유효하지 않으면', () => {
        beforeEach(() => {
            vi.spyOn(AppConfigService.prototype, 'http', 'get').mockReturnValue({
                port: 0,
                requestPayloadLimit: 'invalid'
            })
        })
        it('이미 열린 MongoDB 연결을 닫고 설정 오류를 던진다', async () => {
            const created = vi.spyOn(NestFactory, 'create')
            const starting = bootstrap()
            const app = await created.mock.results[0]!.value
            try {
                await expect(starting).rejects.toThrow(/limit/)
                await expect(app.get(MongoConnection).ping()).rejects.toThrow(
                    MongoNotConnectedError
                )
            } finally {
                await app.close()
            }
        })
    })
    describe('개발 진입점에서 Restate가 배포 등록을 거부하면', () => {
        const failure = new Error('Registration rejected')
        let listenerPort: number
        beforeEach(() => {
            vi.stubEnv('NODE_ENV', 'test')
            vi.spyOn(RestateEndpoint.prototype, 'register').mockImplementationOnce(async function (
                this: RestateEndpoint
            ) {
                listenerPort = this.port
                throw failure
            })
        })
        it('열린 리스너를 닫고 시작 오류를 전달한다', async () => {
            await expect(import('#api/development')).rejects.toThrow('Registration rejected')
            expect(process.env.NODE_ENV).toBe('development')
            expect(listenerPort).toBeGreaterThan(0)
            const connection = createConnection(listenerPort, '127.0.0.1')
            try {
                await expect(once(connection, 'connect')).rejects.toMatchObject({
                    code: 'ECONNREFUSED'
                })
            } finally {
                connection.destroy()
            }
        })
    })
})
