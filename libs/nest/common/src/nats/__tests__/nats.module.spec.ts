import { createTestContext } from '@mannercode/nest-testing'
import { Inject, Injectable, Module } from '@nestjs/common'
import { registerAs } from '@nestjs/config'
import {
    DEFAULT_NATS_CONNECTION_NAME,
    getNatsConnectionToken,
    NatsConnectionRegistry,
    NatsModule,
    type NatsConnection
} from '#common/nats'

@Injectable()
class SiblingConsumer {
    constructor(@Inject(getNatsConnectionToken('forRoot')) readonly connection: NatsConnection) {}
}

// `NatsModule`을 가져오지 않은 모듈에서도 `forRoot()`로 등록한 연결을 주입받을 수 있는지 확인한다.
@Module({ providers: [SiblingConsumer] })
class SiblingModule {}

describe('getNatsConnectionToken', () => {
    describe('연결 이름이 없으면', () => {
        let name: Parameters<typeof getNatsConnectionToken>[0]
        beforeEach(() => {
            name = undefined
        })
        it('기본 이름을 사용한다', () => {
            expect(getNatsConnectionToken(name)).toBe(
                `NatsConnection:${DEFAULT_NATS_CONNECTION_NAME}`
            )
        })
    })

    describe('연결 이름이 지정되어 있으면', () => {
        let name: Parameters<typeof getNatsConnectionToken>[0]
        beforeEach(() => {
            name = 'foo'
        })
        it('지정한 이름을 사용한다', () => {
            expect(getNatsConnectionToken(name)).toBe('NatsConnection:foo')
        })
    })
})

describe('NatsConnectionRegistry', () => {
    describe('종료할 두 연결 중 하나가 첫 종료에 실패하면', () => {
        let closeSuccessful: ReturnType<typeof vi.fn>
        let registry: NatsConnectionRegistry
        let connection: { isClosed: () => boolean; drain: ReturnType<typeof vi.fn> }
        beforeEach(() => {
            registry = new NatsConnectionRegistry()
            connection = {
                isClosed: () => false,
                drain: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined)
            }
            closeSuccessful = vi.fn().mockResolvedValue(undefined)
            registry.add({ isClosed: () => false, drain: closeSuccessful } as any)
            registry.add(connection as any)
        })
        it('동시에 종료해도 오류를 공유하고 다시 종료하면 실패했던 연결만 닫는다', async () => {
            const first = registry.onModuleDestroy()
            expect(registry.onModuleDestroy()).toBe(first)
            await expect(first).rejects.toBeInstanceOf(AggregateError)
            await expect(first).rejects.toMatchObject({ errors: [new Error('boom')] })
            expect(closeSuccessful).toHaveBeenCalledTimes(1)
            await registry.onModuleDestroy()
            await registry.onModuleDestroy()
            expect(connection.drain).toHaveBeenCalledTimes(2)
            expect(closeSuccessful).toHaveBeenCalledTimes(1)
        })
    })
})

describe('NatsModule', () => {
    it('forRoot는 연결을 전역 제공자로 노출한다', async () => {
        const ctx = await createTestContext({
            imports: [
                NatsModule.forRoot(
                    JSON.parse(process.env.TESTLIB_NATS_OPTIONS as string),
                    'forRoot'
                ),
                SiblingModule
            ]
        })
        try {
            const consumer = ctx.module.get(SiblingConsumer)
            expect(consumer.connection.info).toBeDefined()
        } finally {
            await ctx.close()
        }
    })

    it('forRootAsync는 설정 모듈에서 받은 주소로 연결한다', async () => {
        const config = registerAs('nats', () => JSON.parse(process.env.TESTLIB_NATS_OPTIONS!))
        const ctx = await createTestContext({
            imports: [NatsModule.forRootAsync(config.asProvider(), 'forRootAsync')]
        })
        try {
            const nc = ctx.module.get<NatsConnection>(getNatsConnectionToken('forRootAsync'))
            expect(nc.info).toBeDefined()
        } finally {
            await ctx.close()
        }
    })
})
