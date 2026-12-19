import { channel } from 'node:diagnostics_channel'
import type winston from 'winston'
import { AppLoggerService, createWinstonLogger } from '#common/logger'

const MESSAGE = Symbol.for('message')

function spyConsoleTransport(winstonLogger: winston.Logger) {
    const consoleTransport = winstonLogger.transports.find((t) => t.constructor.name === 'Console')
    if (!consoleTransport) throw new Error('Console transport not found')

    const spy = vi.spyOn(consoleTransport, 'log').mockImplementation((_info, next) => next())

    return { getOutput: () => spy.mock.calls.map((c) => String(c[0][MESSAGE])).join('\n') }
}

function createTestLogger(consoleLogLevel: string, environment = 'test') {
    return createWinstonLogger({
        consoleLogLevel,
        environment,
        serviceName: 'test-api',
        serviceNodeName: 'test-node'
    })
}

describe('createWinstonLogger', () => {
    describe('설정에 등록되지 않은 로그 수준을 지정하면', () => {
        let level: string
        beforeEach(() => {
            level = 'erorr'
        })
        it('설정 오류를 던진다', () => {
            expect(() => createTestLogger(level)).toThrow()
        })
    })

    describe('consoleLogLevel이 "silent"이면', () => {
        let level: string
        beforeEach(() => {
            level = 'silent'
        })
        it('transport를 등록하지 않는다', () => {
            const silentLogger = createTestLogger(level)

            try {
                expect(silentLogger.transports).toHaveLength(0)
                expect(silentLogger.silent).toBe(true)
            } finally {
                silentLogger.close()
            }
        })
    })
})

describe('AppLoggerService', () => {
    let consoleLogger: winston.Logger
    let appLogger: AppLoggerService
    let consoleSpy: ReturnType<typeof spyConsoleTransport>
    beforeEach(() => {
        consoleLogger = createTestLogger('debug')
        appLogger = new AppLoggerService(consoleLogger)
        consoleSpy = spyConsoleTransport(consoleLogger)
    })
    afterEach(() => appLogger.onModuleDestroy())
    it.each([
        ['log', 'info'],
        ['warn', 'warn'],
        ['error', 'error'],
        ['fatal', 'error'],
        ['debug', 'debug'],
        ['verbose', 'verbose']
    ] as const)('%s 메서드를 호출하면 %s 레벨의 ECS JSON 한 줄을 출력한다', (method, level) => {
        appLogger[method]('structured message', { contextType: 'service', nested: { value: 1 } })

        const output = consoleSpy.getOutput()
        expect(output.split('\n')).toHaveLength(1)
        expect(JSON.parse(output)).toMatchObject({
            '@timestamp': expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            'ecs.version': expect.any(String),
            'event.dataset': 'test-api',
            'log.level': level,
            'service.environment': 'test',
            'service.name': 'test-api',
            'service.node.name': 'test-node',
            contextType: 'service',
            message: 'structured message',
            nested: { value: 1 }
        })
    })
})

it('인증 정보와 서명 URL을 가린 뒤 오류 코드를 포함한 로그를 콘솔과 수집기에 전달한다', () => {
    const logger = createTestLogger('info')
    const sink = spyConsoleTransport(logger)
    const logs = channel('nest.ecs.log')
    const published: unknown[] = []
    const collect = (record: unknown) => published.push(structuredClone(record))
    logs.subscribe(collect)
    try {
        logger.error('Bearer originalToken', {
            failure: {
                password: 'rawPassword',
                authorization: 'rawHeader',
                code: 'UPLOAD',
                endpoint: 'mongodb://user:passwd@db:27017',
                url: '/storage?url=signed',
                remote: 'https://bucket.example/file?signature=private'
            }
        })
        const record = JSON.parse(sink.getOutput())
        expect(record).toMatchObject({
            message: 'Bearer [REDACTED]',
            failure: {
                password: '[REDACTED]',
                authorization: '[REDACTED]',
                code: 'UPLOAD',
                endpoint: 'mongodb://[REDACTED]@db:27017',
                url: '/storage?[REDACTED]',
                remote: 'https://bucket.example/file?[REDACTED]'
            }
        })
        expect(published).toEqual([record])
    } finally {
        logs.unsubscribe(collect)
        logger.close()
    }
})
