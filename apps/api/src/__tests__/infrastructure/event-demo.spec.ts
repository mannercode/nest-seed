import {
    getNatsConnectionToken,
    JetStreamChannel,
    TimeUtil,
    type DurableMessages,
    type DurableMessage,
    type NatsConnection
} from '@mannercode/nest-common'
import { jetstreamManager } from '@nats-io/jetstream'
import { nanos } from '@nats-io/transport-node'
import { Logger } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import { HttpTestClient } from '@mannercode/nest-testing'
import { AppConfigService, NATS_CONNECTION_NAME } from '#config'
import { EventDemoService, eventDemoResources, EventDemoConsumer } from '#infrastructure'
import {
    createAppTestContext,
    createTestResources,
    buildCreateUserDto,
    createUser,
    loginUser,
    createAndLoginUser,
    ownsEventStream,
    projectId,
    type AppTestContext
} from '#test-helpers'

it('같은 프로젝트의 이전 배포와 JetStream 스트림, 소비자, 발행 주소를 공유한다', () => {
    // 이름이 바뀌면 기존 메시지와 소비 위치를 이어받을 수 없다.
    expect(eventDemoResources('demo')).toEqual({
        streamName: 'DEMO_EVENTS_2A97516C354B68848CDBD8F5',
        consumerName: 'DEMO_MESSAGES_2A97516C354B68848CDBD8F5',
        subjects: { queued: 'demo.event-demo.queued', received: 'demo.event-demo.received' }
    })
})

describe('이벤트 서비스 수명 주기', () => {
    let fix: AppTestContext
    beforeEach(async () => {
        fix = await createAppTestContext()
    })
    afterEach(() => fix?.teardown())

    it('JetStream에 스트림 설명과 보관 기간 7일, 중복 제거 기간 10분, ACK 대기 시간 30초를 설정한다', async () => {
        const connection = fix.module.get<NatsConnection>(
            getNatsConnectionToken(NATS_CONNECTION_NAME)
        )
        const manager = await jetstreamManager(connection)
        const { streamName, consumerName } = eventDemoResources(
            fix.module.get(AppConfigService).projectId
        )
        const stream = await manager.streams.info(streamName)
        const consumer = await manager.consumers.info(streamName, consumerName)
        expect(stream.config).toMatchObject({
            description: expect.stringMatching(/\S/),
            max_age: nanos(TimeUtil.toMs('7d')),
            duplicate_window: nanos(TimeUtil.toMs('10m'))
        })
        expect(consumer.config.ack_wait).toBe(nanos(TimeUtil.toMs('30s')))
    })

    it('앱을 종료하면 대기 중인 이벤트 구독이 끝난다', async () => {
        const subscription = fix.module.get(EventDemoService).observe('user').subscribe()
        expect(subscription.closed).toBe(false)
        await fix.teardown()
        expect(subscription.closed).toBe(true)
    })
})

describe('ownsEventStream', () => {
    const event = eventDemoResources(projectId('worker-1'))
    const appEvent = eventDemoResources('app')

    function expectStreamOwnership(name: string, subjects: string[], owned: boolean) {
        expect(ownsEventStream({ name, subjects })).toBe(owned)
    }

    it('테스트 스트림이 발행용 subject만 사용하면 true를 반환한다', () => {
        expectStreamOwnership(event.streamName, [event.subjects.queued], true)
    })
    it('다른 스트림이 테스트 subject를 사용하면 false를 반환한다', () => {
        expectStreamOwnership('other', [event.subjects.queued], false)
    })
    it('테스트 스트림이 수신 전용 subject를 사용하면 false를 반환한다', () => {
        expectStreamOwnership(event.streamName, [event.subjects.received], false)
    })
    it('테스트 스트림이 다른 subject도 함께 사용하면 false를 반환한다', () => {
        expectStreamOwnership(event.streamName, [event.subjects.queued, 'other'], false)
    })
    it('앱이 생성한 스트림이면 false를 반환한다', () => {
        expectStreamOwnership(appEvent.streamName, [appEvent.subjects.queued], false)
    })

    it('테스트 ID가 같아도 스트림을 만든 Stryker 워커만 해당 스트림을 정리 대상으로 선택한다', () => {
        const worker = createTestResources('0')
        const other = createTestResources('1')
        const vitest = createTestResources(undefined)
        const stream = eventDemoResources(worker.projectId('same'))
        const config = { name: stream.streamName, subjects: [stream.subjects.queued] }

        const [subjectPrefix] = stream.subjects.queued.split('.')
        expect(worker.cleanup.eventSubjectFilter).toBe(`${subjectPrefix}.>`)
        expect(worker.ownsEventStream(config)).toBe(true)
        expect(other.ownsEventStream(config)).toBe(false)
        expect(vitest.ownsEventStream(config)).toBe(false)
    })
})

type ReceivedEvent = { id: string | undefined; data: string }

function expectEvent(event: ReceivedEvent, expected: { id: string; message: string }) {
    expect(event.id).toBe(expected.id)
    expect(JSON.parse(event.data)).toEqual(expected)
}

function openEventStream(serverUrl: string, token: string) {
    const ready = Promise.withResolvers<void>()
    const received = Promise.withResolvers<ReceivedEvent>()
    const failed = Promise.withResolvers<never>()
    const messages: ReceivedEvent[] = []
    const stream = new HttpTestClient(serverUrl)
        .get('/event-demo/event-stream')
        .headers({ Authorization: 'Bearer ' + token })
        .sse(
            (data, id) => {
                const event = { data, id }
                messages.push(event)
                received.resolve(event)
            },
            failed.reject,
            ready.resolve
        )
    return {
        stream,
        messages,
        ready: Promise.race([ready.promise, failed.promise]),
        firstMessage: () => Promise.race([received.promise, failed.promise])
    }
}

describe('POST /event-demo/messages', () => {
    let fix: AppTestContext
    let session: Awaited<ReturnType<typeof createAndLoginUser>>
    const streams: HttpTestClient[] = []
    beforeEach(async () => {
        fix = await createAppTestContext()
        session = await createAndLoginUser(fix)
    })
    afterEach(async () => {
        for (const stream of streams.splice(0)) stream.abort()
        await fix?.teardown()
    })
    it('인증 정보가 없으면 401을 반환한다', async () => {
        await fix.httpClient.post('/event-demo/messages').body({ message: 'hello' }).unauthorized()
    })
    describe('메시지가 비어 있으면', () => {
        it('400을 반환한다', async () => {
            await fix.httpClient
                .post('/event-demo/messages')
                .headers({ Authorization: 'Bearer ' + session.accessToken })
                .body({ message: '' })
                .badRequest()
        })
    })
    describe('JetStream이 메시지 접수를 거절하면', () => {
        beforeEach(() => {
            vi.spyOn(JetStreamChannel.prototype, 'publish').mockRejectedValueOnce(
                new Error('publish rejected')
            )
        })
        it('500을 반환한다', async () => {
            await fix.httpClient
                .post('/event-demo/messages')
                .headers({ Authorization: 'Bearer ' + session.accessToken })
                .body({ message: 'hello' })
                .internalServerError()
        })
    })
    describe('두 사용자가 SSE를 구독한 상태에서', () => {
        let mine: ReturnType<typeof openEventStream>
        beforeEach(async () => {
            const applicant = buildCreateUserDto({ email: 'other@mail.com' })
            await createUser(fix, applicant)
            const otherSession = await loginUser(fix, {
                email: applicant.email,
                password: applicant.password
            })
            mine = openEventStream(fix.httpClient.serverUrl, session.accessToken)
            const other = openEventStream(fix.httpClient.serverUrl, otherSession.accessToken)
            streams.push(mine.stream, other.stream)
            await Promise.all([mine.ready, other.ready])
            const { body } = await fix.httpClient
                .post('/event-demo/messages')
                .headers({ Authorization: 'Bearer ' + otherSession.accessToken })
                .body({ message: 'other event' })
                .accepted()
            expectEvent(await other.firstMessage(), { id: body.id, message: 'other event' })
        })
        async function expectOwnEvent(message: string) {
            const { body } = await fix.httpClient
                .post('/event-demo/messages')
                .headers({ Authorization: 'Bearer ' + session.accessToken })
                .body({ message })
                .accepted()
            await mine.firstMessage()
            expect(body).toEqual({ id: expect.stringMatching(/\S/) })
            for (const event of mine.messages) {
                expectEvent(event, { id: body.id, message })
            }
        }
        it('발행하면 202와 이벤트 ID를 반환하고 구독자는 자기 메시지만 같은 ID로 받는다', async () => {
            await expectOwnEvent('hello event')
        })
        it('첫 전달이 실패해도 202와 이벤트 ID를 반환하고 재시도 후 자기 메시지만 같은 ID로 받는다', async () => {
            vi.spyOn(fix.module.get(EventDemoService), 'broadcast').mockRejectedValueOnce(
                new Error('NATS temporarily unavailable')
            )
            await expectOwnEvent('hello event')
        })
    })
})

describe('메시지 소비자의 입력과 종료', () => {
    let module: TestingModule
    const consume = vi.fn<EventDemoService['consume']>()
    let consumer: EventDemoConsumer
    let next: ReturnType<typeof vi.fn<() => Promise<IteratorResult<DurableMessage>>>>
    let messages: DurableMessages
    const spyErrors = () => vi.spyOn(Logger.prototype, 'error')
    let errors: ReturnType<typeof spyErrors>
    beforeEach(async () => {
        next = vi.fn()
        messages = { [Symbol.asyncIterator]: () => ({ next }), close: vi.fn(async () => undefined) }
        consume.mockResolvedValue(messages)
        errors = spyErrors().mockImplementation(() => undefined)
        module = await Test.createTestingModule({
            providers: [EventDemoConsumer, { provide: EventDemoService, useValue: { consume } }]
        }).compile()
        consumer = module.get(EventDemoConsumer)
    })
    afterEach(() => module.close())
    describe('소비가 예기치 않게 끝나면', () => {
        beforeEach(() => {
            next.mockResolvedValue({ done: true, value: undefined })
        })
        it('소비 중단 상태와 원인을 남긴다', async () => {
            await consumer.onModuleInit()
            expect(errors).toHaveBeenCalledWith('Message consumer stopped unexpectedly')
            expect(consumer.isRunning).toBe(false)
        })
    })
    describe('소비 중 연결 오류가 발생하면', () => {
        const error = new Error('connection lost')
        beforeEach(() => {
            next.mockRejectedValue(error)
        })
        it('소비 중단 상태와 원인을 남긴다', async () => {
            await consumer.onModuleInit()
            expect(errors).toHaveBeenCalledWith('Message consumer failed', error)
            expect(consumer.isRunning).toBe(false)
        })
    })
    describe('다음 메시지를 기다리는 동안 구독을 종료하면', () => {
        let pending: PromiseWithResolvers<IteratorResult<DurableMessage>>
        beforeEach(() => {
            pending = Promise.withResolvers()
            next.mockReturnValue(pending.promise)
        })
        async function expectCleanShutdown() {
            await consumer.onModuleInit()
            await consumer.onModuleDestroy()
            expect(consumer.isRunning).toBe(false)
            expect(errors).not.toHaveBeenCalled()
        }
        it('구독 종료로 읽기가 끝나면 오류를 기록하지 않고 소비를 멈춘다', async () => {
            messages.close = async () => pending.resolve({ done: true, value: undefined })
            await expectCleanShutdown()
        })
        it('구독 종료로 읽기에 실패해도 오류를 기록하지 않고 소비를 멈춘다', async () => {
            messages.close = async () => pending.reject(new Error('closed'))
            await expectCleanShutdown()
        })
    })
    describe('소비 작업이 끝나기 전에 구독 종료가 실패하면', () => {
        const failure = new Error('subscription failed')
        let read: ReturnType<typeof Promise.withResolvers<IteratorResult<DurableMessage>>>
        let closing: ReturnType<typeof Promise.withResolvers<void>>
        beforeEach(() => {
            read = Promise.withResolvers()
            closing = Promise.withResolvers()
            next.mockReturnValueOnce(read.promise)
            vi.mocked(messages.close).mockReturnValueOnce(closing.promise)
        })
        it('소비 작업이 끝난 뒤 종료 오류를 던진다', async () => {
            await consumer.onModuleInit()
            const stopped = consumer
                .onModuleDestroy()
                .catch((error: unknown) => ({ error, running: consumer.isRunning }))
            closing.reject(failure)
            await closing.promise.catch(() => undefined)
            read.resolve({ done: true, value: undefined })
            await expect(stopped).resolves.toEqual({ error: failure, running: false })
        })
    })
    describe('소비를 시작하지 못하면', () => {
        beforeEach(() => {
            consume.mockRejectedValue(new Error('cannot consume'))
        })
        it('초기화 오류를 던지고 소비 중단 상태를 유지하며 종료할 수 있다', async () => {
            await expect(consumer.onModuleInit()).rejects.toThrow('cannot consume')
            expect(consumer.isRunning).toBe(false)
            await expect(consumer.onModuleDestroy()).resolves.toBeUndefined()
        })
    })
    describe('스키마가 잘못된 메시지를 받으면', () => {
        let invalid: DurableMessage
        let discarded: ReturnType<typeof Promise.withResolvers<void>>
        beforeEach(() => {
            discarded = Promise.withResolvers<void>()
            const end = Promise.withResolvers<IteratorResult<DurableMessage>>()
            invalid = {
                decode: () => ({ message: 1 }),
                acknowledge: vi.fn(),
                retryAfter: vi.fn(),
                discard: vi.fn(() => discarded.resolve()),
                deliveryCount: 1,
                sequence: 1
            }
            next.mockResolvedValueOnce({ done: false, value: invalid }).mockReturnValue(end.promise)
            messages.close = async () => {
                end.resolve({ done: true, value: undefined })
            }
        })
        it('메시지를 폐기하며 처리 완료나 재시도로 표시하지 않는다', async () => {
            await consumer.onModuleInit()
            await discarded.promise
            expect(invalid.discard).toHaveBeenCalledWith('Invalid demo message')
            expect(invalid.acknowledge).not.toHaveBeenCalled()
            expect(invalid.retryAfter).not.toHaveBeenCalled()
            expect(errors).toHaveBeenCalledWith('Invalid demo message', expect.any(Error))
        })
    })
})
