import { withTestId } from '@mannercode/nest-testing'
import {
    type RedisModuleFixture,
    createRedisModuleFixture,
    createRedisModuleNamedFixture,
    createRedisModuleDbSelectionFixture,
    createRedisModuleOptionsOnlyFixture,
    createRedisModuleAsyncFixture
} from './redis.module.fixture.js'
import { RedisConnectionRegistry, type RedisConnection } from '#common/redis'

describe('RedisConnectionRegistry', () => {
    it('동시에 종료하면 오류를 공유하고 재시도할 때는 quit에 실패한 연결만 닫는다', async () => {
        const registry = new RedisConnectionRegistry()
        const failure = new Error('quit failed')
        const successful = vi.fn().mockResolvedValue('OK')
        const retryable = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue('OK')
        registry.add({ quit: successful } as unknown as RedisConnection)
        registry.add({ quit: retryable } as unknown as RedisConnection)

        const first = registry.onModuleDestroy()
        expect(registry.onModuleDestroy()).toBe(first)
        await expect(first).rejects.toMatchObject({ name: 'AggregateError', errors: [failure] })
        expect(successful).toHaveBeenCalledTimes(1)

        await registry.onModuleDestroy()
        await registry.onModuleDestroy()
        expect(successful).toHaveBeenCalledTimes(1)
        expect(retryable).toHaveBeenCalledTimes(2)
    })
})

describe('RedisModule', () => {
    describe('forRoot', () => {
        describe('URL로 연결한 모듈이 있으면', () => {
            let fix: Awaited<ReturnType<typeof createRedisModuleFixture>>
            beforeEach(async () => {
                fix = await createRedisModuleFixture()
            })
            it('연결 상태를 조회하면 PONG을 반환한다', async () => {
                try {
                    const result = await fix.redis.ping()
                    expect(result).toBe('PONG')
                } finally {
                    await fix.teardown()
                }
            })
        })

        describe('이름을 지정해 연결한 모듈이 있으면', () => {
            let fix: Awaited<ReturnType<typeof createRedisModuleNamedFixture>>
            beforeEach(async () => {
                fix = await createRedisModuleNamedFixture()
            })
            it('연결 상태를 조회하면 PONG을 반환한다', async () => {
                try {
                    const result = await fix.redis.ping()
                    expect(result).toBe('PONG')
                } finally {
                    await fix.teardown()
                }
            })
        })

        describe('URL과 DB 선택 옵션으로 연결한 모듈이 있으면', () => {
            let fix: Awaited<ReturnType<typeof createRedisModuleDbSelectionFixture>>
            beforeEach(async () => {
                fix = await createRedisModuleDbSelectionFixture()
            })
            it('선택한 DB에 값을 저장하면 다른 DB와 격리된다', async () => {
                try {
                    const key = withTestId('db-selection')
                    await fix.redisDb1.set(key, 'value')

                    expect(await fix.redisDb0.get(key)).toBeNull()
                    expect(await fix.redisDb1.get(key)).toBe('value')
                } finally {
                    await fix.teardown()
                }
            })
        })

        describe('URL 없이 옵션으로 연결한 모듈이 있으면', () => {
            let fix: Awaited<ReturnType<typeof createRedisModuleOptionsOnlyFixture>>
            beforeEach(async () => {
                fix = await createRedisModuleOptionsOnlyFixture()
            })
            it('연결 상태를 조회하면 PONG을 반환한다', async () => {
                try {
                    const result = await fix.redis.ping()
                    expect(result).toBe('PONG')
                } finally {
                    await fix.teardown()
                }
            })
        })
    })

    describe('forRootAsync', () => {
        let fix: RedisModuleFixture

        beforeEach(async () => {
            fix = await createRedisModuleAsyncFixture()
        })
        afterEach(() => fix.teardown())

        it('비동기로 만든 연결에 PING을 보내면 PONG을 반환한다', async () => {
            const result = await fix.redis.ping()
            expect(result).toBe('PONG')
        })
    })
})
