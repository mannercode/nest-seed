import { createTestContext, withTestId } from '@mannercode/nest-testing'
import { Injectable } from '@nestjs/common'
import { ConfigModule, registerAs } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { Redis } from 'ioredis'
import { getRedisConnectionToken, RedisModule } from '#common/redis'
import { InjectJwtAuth, JwtAuthModule, JwtAuthService } from '#common/auth'

export const TEST_AUTH_AUDIENCE = 'test-audience'
export const TEST_AUTH_ISSUER = 'test-issuer'
export const TEST_REFRESH_TOKEN_TTL_MS = 3000

export type JwtAuthServiceFixture = {
    configuredPrefix: string
    signer: JwtService
    jwtService: JwtAuthService
    redis: Redis
    teardown: () => Promise<void>
}

@Injectable()
class TestInjectJwtAuthService {
    constructor(@InjectJwtAuth() readonly _: JwtAuthService) {}
}

export async function createJwtAuthServiceFixture() {
    const configuredPrefix = withTestId('jwt-auth')
    const session = registerAs('session', () => ({ prefix: configuredPrefix }))
    const { close, module } = await createTestContext({
        imports: [
            RedisModule.forRoot({ type: 'single', url: process.env.TESTLIB_REDIS_URL }),
            JwtAuthModule.register({
                imports: [ConfigModule.forFeature(session)],
                inject: [session.KEY],
                prefix: async (value: ReturnType<typeof session>) => value.prefix,
                useFactory() {
                    return {
                        auth: {
                            accessSecret: 'accessSecret',
                            accessTokenTtlMs: 2000,
                            audience: TEST_AUTH_AUDIENCE,
                            issuer: TEST_AUTH_ISSUER,
                            refreshSecret: 'refreshSecret',
                            refreshTokenTtlMs: TEST_REFRESH_TOKEN_TTL_MS
                        }
                    }
                }
            })
        ],
        providers: [TestInjectJwtAuthService]
    })

    const jwtService = module.get(JwtAuthService.getInjectionToken())
    const redis = module.get(getRedisConnectionToken())

    const teardown = async () => {
        await close()
    }

    return { configuredPrefix, signer: module.get(JwtService), jwtService, redis, teardown }
}

export async function createJwtAuthServiceFixtureWithShortTtl() {
    const configuredPrefix = withTestId('jwt-auth-short')
    const { close, module } = await createTestContext({
        imports: [
            RedisModule.forRoot({ type: 'single', url: process.env.TESTLIB_REDIS_URL }),
            JwtAuthModule.register({
                prefix: configuredPrefix,
                useFactory() {
                    return {
                        auth: {
                            accessSecret: 'accessSecret',
                            // 1초 미만 TTL은 내림 후 0초가 되어 즉시 만료된다.
                            accessTokenTtlMs: 500,
                            audience: TEST_AUTH_AUDIENCE,
                            issuer: TEST_AUTH_ISSUER,
                            refreshSecret: 'refreshSecret',
                            refreshTokenTtlMs: TEST_REFRESH_TOKEN_TTL_MS
                        }
                    }
                }
            })
        ]
    })

    const jwtService = module.get(JwtAuthService.getInjectionToken())
    const redis = module.get(getRedisConnectionToken())

    const teardown = async () => {
        await close()
    }

    return { configuredPrefix, signer: module.get(JwtService), jwtService, redis, teardown }
}
