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
    it('종료할 때 이미 닫힌 연결은 건너뛰고 열린 연결의 drain 실패를 전달한다', async () => {
        const registry = new NatsConnectionRegistry()
        const failure = new Error('drain failed')
        const closed = vi.fn()
        const open = vi.fn().mockRejectedValue(failure)
        registry.add({ isClosed: () => true, drain: closed } as unknown as NatsConnection)
        registry.add({ isClosed: () => false, drain: open } as unknown as NatsConnection)

        await expect(registry.onModuleDestroy()).rejects.toMatchObject({ errors: [failure] })
        expect(closed).not.toHaveBeenCalled()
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
