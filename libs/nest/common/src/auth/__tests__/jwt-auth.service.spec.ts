import { JwtService } from '@nestjs/jwt'
import { createHash } from 'node:crypto'
import type { JwtAuthTokens } from '#common/auth'
import {
    type JwtAuthServiceFixture,
    createJwtAuthServiceFixture,
    TEST_AUTH_AUDIENCE,
    TEST_AUTH_ISSUER,
    TEST_REFRESH_TOKEN_TTL_MS,
    createJwtAuthServiceFixtureWithShortTtl
} from './jwt-auth.service.fixture.js'

const decode = (token: string) => new JwtService().decode<Record<string, any>>(token)
type SessionValidator = NonNullable<
    Parameters<JwtAuthServiceFixture['jwtService']['refreshAuthTokens']>[1]
>
const sessionKey = (fix: JwtAuthServiceFixture, token: string) => {
    const { sub, sessionId } = decode(token)
    return `${fix.configuredPrefix}:default:{${sub}}:session:${sessionId}`
}

function pauseNextTokenIssue(signer: JwtService) {
    const sign = signer.signAsync.bind(signer)
    const reached = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    vi.spyOn(signer, 'signAsync').mockImplementationOnce(async (...args) => {
        reached.resolve()
        await held.promise
        return sign(...args)
    })
    return { reached: reached.promise, release: held.resolve }
}

async function signedRefresh(payload: object, options: object = {}) {
    return new JwtService().signAsync(payload, {
        algorithm: 'HS256',
        audience: TEST_AUTH_AUDIENCE,
        issuer: TEST_AUTH_ISSUER,
        secret: 'refreshSecret',
        ...options
    })
}

describe('JwtAuthService', () => {
    const invalidTokenError = {
        status: 401,
        response: {
            code: 'ERR_JWT_AUTH_REFRESH_TOKEN_INVALID',
            message: 'The provided refresh token is invalid'
        }
    }
    const replacedTokenError = {
        status: 409,
        response: {
            code: 'ERR_JWT_AUTH_REFRESH_TOKEN_REPLACED',
            message: 'The refresh token has already been replaced'
        }
    }

    let fix: JwtAuthServiceFixture
    let userSessionIndex: string
    beforeEach(async () => {
        fix = await createJwtAuthServiceFixture()
        userSessionIndex = `${fix.configuredPrefix}:default:{u1}:sessions`
    })
    afterEach(() => fix.teardown())

    async function redisTimeMs() {
        const [seconds, microseconds] = await fix.redis.time()
        return Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000)
    }

    async function expectSessionExpiry(key: string, startedAtMs: number) {
        const finishedAtMs = await redisTimeMs()
        const expiresAtMs = await fix.redis.pexpiretime(key)
        expect(expiresAtMs).toBeGreaterThanOrEqual(startedAtMs + TEST_REFRESH_TOKEN_TTL_MS)
        expect(expiresAtMs).toBeLessThanOrEqual(finishedAtMs + TEST_REFRESH_TOKEN_TTL_MS)
        expect(await fix.redis.pexpiretime(userSessionIndex)).toBe(expiresAtMs)
    }

    describe('generateAuthTokens', () => {
        it('사용자 클레임과 issuer·audience를 가진 토큰을 발급한다', async () => {
            const tokens = await fix.jwtService.generateAuthTokens({ sub: 'u1', email: 'email' })
            expect(decode(tokens.accessToken)).toMatchObject({
                sub: 'u1',
                email: 'email',
                iss: TEST_AUTH_ISSUER,
                aud: TEST_AUTH_AUDIENCE
            })
            expect(decode(tokens.accessToken).sessionId).toBeUndefined()
            expect(decode(tokens.refreshToken)).toMatchObject({
                sub: 'u1',
                sessionId: expect.any(String)
            })
        })

        it('세션 해시와 사용자 인덱스를 만료 시간과 함께 저장한다', async () => {
            const startedAtMs = await redisTimeMs()
            const { refreshToken } = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
            const key = sessionKey(fix, refreshToken)
            await expectSessionExpiry(key, startedAtMs)
            expect(await fix.redis.get(key)).toBe(
                createHash('sha256').update(refreshToken).digest('hex')
            )
            expect(await fix.redis.smembers(userSessionIndex)).toEqual([
                decode(refreshToken).sessionId
            ])
        })

        describe('세션 인덱스 키에 집합 대신 문자열이 저장되어 있으면', () => {
            beforeEach(async () => {
                await fix.redis.set(userSessionIndex, 'wrong-type')
            })
            it('Redis 자료형 오류를 원인으로 500 예외를 던진다', async () => {
                await expect(
                    fix.jwtService.generateAuthTokens({ sub: 'u1' })
                ).rejects.toMatchObject({
                    status: 500,
                    cause: expect.stringContaining('WRONGTYPE')
                })
            })
        })

        describe('감시 중인 세션 인덱스가 변경되었으면', () => {
            beforeEach(async () => {
                await fix.redis.watch(userSessionIndex)
                await fix.redis.sadd(userSessionIndex, 'changed-session')
            })
            it('트랜잭션 중단을 원인으로 500 예외를 던진다', async () => {
                await expect(
                    fix.jwtService.generateAuthTokens({ sub: 'u1' })
                ).rejects.toMatchObject({ status: 500, cause: 'Redis transaction was aborted' })
            })
        })

        describe('액세스 토큰 TTL이 1초 미만이면', () => {
            let short: JwtAuthServiceFixture
            beforeEach(async () => {
                short = await createJwtAuthServiceFixtureWithShortTtl()
            })
            afterEach(() => short.teardown())
            it('만료 시각이 발급 시각과 같다', async () => {
                const { accessToken } = await short.jwtService.generateAuthTokens({ sub: 'u1' })
                expect(decode(accessToken).exp).toBe(decode(accessToken).iat)
            })
        })

        async function expectNoSession(payload: object) {
            await expect(fix.jwtService.generateAuthTokens(payload)).rejects.toMatchObject({
                status: 401
            })
            expect(await fix.redis.keys(`${fix.configuredPrefix}:*`)).toEqual([])
        }

        it('sub가 없으면 401 예외를 던지고 세션을 만들지 않는다', async () => {
            await expectNoSession({})
        })

        it('sub가 숫자이면 401 예외를 던지고 세션을 만들지 않는다', async () => {
            await expectNoSession({ sub: 12345 })
        })

        it('sub가 빈 문자열이면 401 예외를 던지고 세션을 만들지 않는다', async () => {
            await expectNoSession({ sub: '' })
        })
    })

    describe('이전 Redis 키 형식으로 저장한 로그인 세션이 있으면', () => {
        let refreshToken: string
        let key: string
        const sessionId = 'existing-session'
        beforeEach(async () => {
            const remainingSeconds = 60
            refreshToken = await signedRefresh(
                { sub: 'u1', sessionId, jti: 'existing-token' },
                { expiresIn: remainingSeconds }
            )
            key = `${fix.configuredPrefix}:default:{u1}:session:${sessionId}`
            await fix.redis.set(
                key,
                createHash('sha256').update(refreshToken).digest('hex'),
                'EX',
                remainingSeconds
            )
            await fix.redis.sadd(userSessionIndex, sessionId)
            await fix.redis.expire(userSessionIndex, remainingSeconds)
        })
        it('토큰을 갱신하면 해시를 교체하고 기존 세션과 인덱스의 만료 시각을 함께 갱신한다', async () => {
            const startedAtMs = await redisTimeMs()
            const renewed = await fix.jwtService.refreshAuthTokens(refreshToken)
            await expectSessionExpiry(key, startedAtMs)
            expect(renewed.refreshToken).not.toBe(refreshToken)
            expect(await fix.redis.get(key)).toBe(
                createHash('sha256').update(renewed.refreshToken).digest('hex')
            )
            expect(await fix.redis.smembers(userSessionIndex)).toEqual([sessionId])
        })
        it('전체 로그아웃을 하면 기존 세션 키와 세션 인덱스를 함께 삭제한다', async () => {
            await fix.jwtService.revokeAllSessions('u1')
            expect(await fix.redis.exists(key, userSessionIndex)).toBe(0)
        })
    })

    describe('refreshAuthTokens', () => {
        let original: JwtAuthTokens
        beforeEach(async () => {
            original = await fix.jwtService.generateAuthTokens({ sub: 'u1', email: 'email' })
        })

        it('같은 세션의 토큰을 교체하고 업무 클레임을 유지한다', async () => {
            const rotated = await fix.jwtService.refreshAuthTokens(original.refreshToken)
            expect(rotated.accessToken).not.toBe(original.accessToken)
            const previous = decode(original.refreshToken)
            const current = decode(rotated.refreshToken)
            expect(current).toMatchObject({
                sub: 'u1',
                email: 'email',
                sessionId: previous.sessionId,
                jti: expect.any(String)
            })
            expect(current.jti).not.toBe(previous.jti)
        })

        describe('추가 세션 검증이 성공하면', () => {
            let validateSession: ReturnType<typeof vi.fn<SessionValidator>>
            beforeEach(() => {
                validateSession = vi.fn<SessionValidator>().mockResolvedValue(undefined)
            })
            it('서명을 확인한 주체와 클레임을 검증 함수에 전달한 뒤 토큰을 교체한다', async () => {
                const rotated = await fix.jwtService.refreshAuthTokens(
                    original.refreshToken,
                    validateSession
                )
                expect(validateSession).toHaveBeenCalledExactlyOnceWith('u1', {
                    sub: 'u1',
                    email: 'email',
                    sessionId: decode(original.refreshToken).sessionId
                })
                expect(rotated.refreshToken).not.toBe(original.refreshToken)
            })
        })

        describe('추가 세션 검증이 실패하면', () => {
            let failure: Error
            let validateSession: ReturnType<typeof vi.fn<SessionValidator>>
            beforeEach(() => {
                failure = new Error('Account lookup failed')
                validateSession = vi.fn<SessionValidator>().mockRejectedValue(failure)
            })
            it('검증 오류를 그대로 던지고 기존 토큰을 교체하지 않는다', async () => {
                await expect(
                    fix.jwtService.refreshAuthTokens(original.refreshToken, validateSession)
                ).rejects.toBe(failure)
                await expect(
                    fix.jwtService.refreshAuthTokens(original.refreshToken)
                ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            })
        })

        it('액세스 토큰으로 갱신하면 추가 세션 검증 전에 401 예외를 던진다', async () => {
            const validateSession = vi.fn<SessionValidator>()
            await expect(
                fix.jwtService.refreshAuthTokens(original.accessToken, validateSession)
            ).rejects.toMatchObject(invalidTokenError)
            expect(validateSession).not.toHaveBeenCalled()
        })

        describe('같은 세션의 토큰을 두 번 교체했으면', () => {
            let first: JwtAuthTokens
            let second: JwtAuthTokens
            beforeEach(async () => {
                first = await fix.jwtService.refreshAuthTokens(original.refreshToken)
                second = await fix.jwtService.refreshAuthTokens(first.refreshToken)
            })
            it('이전 토큰으로 갱신하면 409 예외를 던지고 최신 토큰은 계속 갱신할 수 있다', async () => {
                for (const old of [
                    original.refreshToken,
                    first.refreshToken,
                    original.refreshToken
                ]) {
                    await expect(fix.jwtService.refreshAuthTokens(old)).rejects.toMatchObject(
                        replacedTokenError
                    )
                }
                await expect(
                    fix.jwtService.refreshAuthTokens(second.refreshToken)
                ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            })
        })

        it('같은 토큰으로 동시에 갱신하면 한 요청만 성공하고 새 토큰으로 다시 갱신할 수 있다', async () => {
            const results = await Promise.allSettled(
                Array.from({ length: 8 }, () =>
                    fix.jwtService.refreshAuthTokens(original.refreshToken)
                )
            )
            const successes = results.filter((result) => result.status === 'fulfilled')
            expect(successes).toHaveLength(1)
            for (const result of results.filter((result) => result.status === 'rejected')) {
                expect(result.reason).toMatchObject(replacedTokenError)
            }
            await expect(
                fix.jwtService.refreshAuthTokens(successes[0]!.value.refreshToken)
            ).resolves.toMatchObject({ accessToken: expect.any(String) })
        })

        describe('진행 중인 갱신이 새 토큰 발급을 기다리면', () => {
            let pause: ReturnType<typeof pauseNextTokenIssue>
            let rotating: Promise<JwtAuthTokens>
            let completion: Promise<unknown> | undefined
            beforeEach(async () => {
                completion = undefined
                pause = pauseNextTokenIssue(fix.signer)
                rotating = fix.jwtService.refreshAuthTokens(original.refreshToken)
                completion = Promise.allSettled([rotating])
                await pause.reached
            })
            afterEach(async () => {
                pause.release()
                await completion
            })

            it('해당 세션을 폐기하면 갱신은 401 예외를 던지고 세션은 폐기된 채로 남는다', async () => {
                await fix.jwtService.revokeSession(original.refreshToken)
                pause.release()

                await expect(rotating).rejects.toMatchObject({ status: 401 })
                expect(await fix.redis.get(sessionKey(fix, original.refreshToken))).toBeNull()
                expect(await fix.redis.smembers(userSessionIndex)).toEqual([])
            })

            it('모든 세션을 폐기하면 갱신은 401 예외를 던지고 세션은 폐기된 채로 남는다', async () => {
                await fix.jwtService.revokeAllSessions('u1')
                pause.release()

                await expect(rotating).rejects.toMatchObject({ status: 401 })
                expect(await fix.redis.get(sessionKey(fix, original.refreshToken))).toBeNull()
                expect(await fix.redis.smembers(userSessionIndex)).toEqual([])
            })
        })
        describe('새 토큰 서명에 실패하면', () => {
            beforeEach(() => {
                vi.spyOn(fix.signer, 'signAsync').mockRejectedValueOnce(new Error('signing failed'))
            })
            it('서명 오류를 던지고 이전 토큰으로 다시 갱신할 수 있다', async () => {
                await expect(
                    fix.jwtService.refreshAuthTokens(original.refreshToken)
                ).rejects.toThrow('signing failed')
                await expect(
                    fix.jwtService.refreshAuthTokens(original.refreshToken)
                ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            })
        })

        describe('Redis가 토큰 교체 결과로 null을 반환하면', () => {
            beforeEach(() => {
                vi.spyOn(fix.redis, 'eval').mockResolvedValueOnce(null)
            })
            it('500 예외를 던지고 기존 토큰으로 다시 갱신할 수 있다', async () => {
                await expect(
                    fix.jwtService.refreshAuthTokens(original.refreshToken)
                ).rejects.toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: 'Refresh token rotation returned an invalid result'
                    })
                )
                await expect(
                    fix.jwtService.refreshAuthTokens(original.refreshToken)
                ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            })
        })
    })

    describe('로그아웃', () => {
        describe('세션은 존재하지만 세션 인덱스가 문자열로 바뀌었으면', () => {
            let tokens: JwtAuthTokens
            beforeEach(async () => {
                tokens = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                await fix.redis.set(userSessionIndex, 'wrong-type')
            })
            it('로그아웃 시 Redis 자료형 오류를 원인으로 500 예외를 던진다', async () => {
                await expect(
                    fix.jwtService.revokeSession(tokens.refreshToken)
                ).rejects.toMatchObject({
                    status: 500,
                    cause: expect.stringContaining('WRONGTYPE')
                })
            })
        })

        describe('세션 인덱스를 읽은 직후 자료형이 바뀌면', () => {
            beforeEach(async () => {
                await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                const read = fix.redis.smembers.bind(fix.redis)
                vi.spyOn(fix.redis, 'smembers').mockImplementationOnce(async (key) => {
                    const ids = await read(key)
                    await fix.redis.set(key, 'wrong-type')
                    return ids
                })
            })
            it('전체 로그아웃은 Redis 자료형 오류를 원인으로 500 예외를 던진다', async () => {
                await expect(fix.jwtService.revokeAllSessions('u1')).rejects.toMatchObject({
                    status: 500,
                    cause: expect.stringContaining('WRONGTYPE')
                })
            })
        })

        describe('같은 사용자의 로그인 세션이 두 개 존재하면', () => {
            let first: JwtAuthTokens
            let second: JwtAuthTokens
            beforeEach(async () => {
                first = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                second = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
            })
            it('기존 revokeRefreshToken으로 한 세션을 종료하면 해당 세션의 갱신만 거부한다', async () => {
                await fix.jwtService.revokeRefreshToken(first.refreshToken)
                await expect(
                    fix.jwtService.refreshAuthTokens(first.refreshToken)
                ).rejects.toMatchObject({ status: 401 })
                await expect(
                    fix.jwtService.refreshAuthTokens(second.refreshToken)
                ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            })
        })

        describe('토큰을 갱신한 세션과 다른 로그인 세션 및 다른 사용자의 세션이 존재하면', () => {
            let rotated: JwtAuthTokens
            let second: JwtAuthTokens
            let other: JwtAuthTokens
            beforeEach(async () => {
                const first = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                rotated = await fix.jwtService.refreshAuthTokens(first.refreshToken)
                second = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                other = await fix.jwtService.generateAuthTokens({ sub: 'u2' })
            })
            it('전체 로그아웃하면 대상 사용자의 모든 세션을 폐기하고 다른 사용자는 유지한다', async () => {
                await fix.jwtService.revokeAllSessions('u1')
                for (const token of [rotated.refreshToken, second.refreshToken]) {
                    await expect(fix.jwtService.refreshAuthTokens(token)).rejects.toMatchObject({
                        status: 401
                    })
                }
                await expect(
                    fix.jwtService.refreshAuthTokens(other.refreshToken)
                ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            })
        })

        describe('로그아웃 대상을 조회한 직후 새 세션이 생기면', () => {
            let old: JwtAuthTokens
            let added: JwtAuthTokens
            beforeEach(async () => {
                old = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                const read = fix.redis.smembers.bind(fix.redis)
                vi.spyOn(fix.redis, 'smembers').mockImplementationOnce(async (key) => {
                    const ids = await read(key)
                    added = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
                    return ids
                })
            })
            it('전체 로그아웃은 이전 세션만 폐기하고 새 세션은 다음 로그아웃에서 폐기한다', async () => {
                await fix.jwtService.revokeAllSessions('u1')
                await expect(
                    fix.jwtService.refreshAuthTokens(old.refreshToken)
                ).rejects.toMatchObject({ status: 401 })
                const rotated = await fix.jwtService.refreshAuthTokens(added.refreshToken)
                await fix.jwtService.revokeAllSessions('u1')
                await expect(
                    fix.jwtService.refreshAuthTokens(rotated.refreshToken)
                ).rejects.toMatchObject({ status: 401 })
            })
        })

        describe('사용자의 활성 세션이 없으면', () => {
            let userId: string
            beforeEach(() => {
                userId = 'missing'
            })
            it('전체 로그아웃을 요청하면 오류 없이 완료한다', async () => {
                await expect(fix.jwtService.revokeAllSessions(userId)).resolves.toBeUndefined()
            })
        })
    })

    describe('서명과 클레임 검증', () => {
        async function expectInvalidClaims(payload: object) {
            const token = await signedRefresh(payload)
            const validateSession = async () => {
                throw new Error('Invalid claims reached session validation')
            }
            await expect(
                fix.jwtService.refreshAuthTokens(token, validateSession)
            ).rejects.toMatchObject(invalidTokenError)
        }

        it('서명된 리프레시 토큰에 sessionId가 없으면 세션 검증 전에 401 예외를 던진다', async () => {
            await expectInvalidClaims({ sub: 'u1' })
        })

        it('서명된 리프레시 토큰의 sessionId가 빈 문자열이면 세션 검증 전에 401 예외를 던진다', async () => {
            await expectInvalidClaims({ sub: 'u1', sessionId: '' })
        })

        it('서명된 리프레시 토큰의 sessionId가 숫자이면 세션 검증 전에 401 예외를 던진다', async () => {
            await expectInvalidClaims({ sub: 'u1', sessionId: 1 })
        })

        it('서명된 리프레시 토큰에 sub가 없으면 세션 검증 전에 401 예외를 던진다', async () => {
            await expectInvalidClaims({ sessionId: 's1' })
        })

        describe('토큰 문자열이 깨져 있으면', () => {
            let token: string
            beforeEach(() => {
                token = 'garbage'
            })
            it('토큰 갱신을 요청하면 401 예외를 던진다', async () => {
                await expect(fix.jwtService.refreshAuthTokens(token)).rejects.toMatchObject({
                    status: 401
                })
            })
            it('로그아웃을 요청하면 401 예외를 던진다', async () => {
                await expect(fix.jwtService.revokeSession(token)).rejects.toMatchObject({
                    status: 401
                })
            })
        })

        it('만료된 리프레시 토큰으로 로그아웃하면 401 예외를 던지고 활성 세션을 유지한다', async () => {
            const { refreshToken } = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
            const { sub, sessionId } = decode(refreshToken)
            const expired = await signedRefresh({ sub, sessionId }, { expiresIn: '-1s' })

            await expect(fix.jwtService.revokeSession(expired)).rejects.toMatchObject(
                invalidTokenError
            )
            await expect(fix.jwtService.refreshAuthTokens(refreshToken)).resolves.toMatchObject({
                refreshToken: expect.any(String)
            })
        })

        async function expectRefreshRejectedWithSessionPreserved(options: object) {
            const original = await fix.jwtService.generateAuthTokens({ sub: 'u1' })
            const { sub, sessionId } = decode(original.refreshToken)
            const invalidToken = await signedRefresh({ sub, sessionId }, options)
            const validateSession = vi.fn<SessionValidator>()
            await expect(
                fix.jwtService.refreshAuthTokens(invalidToken, validateSession)
            ).rejects.toMatchObject(invalidTokenError)
            expect(validateSession).not.toHaveBeenCalled()

            await expect(
                fix.jwtService.refreshAuthTokens(original.refreshToken, validateSession)
            ).resolves.toMatchObject({ refreshToken: expect.any(String) })
            expect(validateSession).toHaveBeenCalledTimes(1)
        }

        it('만료된 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ expiresIn: '-1s' })
        })

        it('서명 알고리즘이 none인 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ algorithm: 'none' })
        })

        it('HS384로 서명한 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ algorithm: 'HS384' })
        })

        it('HS512로 서명한 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ algorithm: 'HS512' })
        })

        it('issuer가 다른 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ issuer: 'other' })
        })

        it('audience가 다른 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ audience: 'other' })
        })

        it('서명 키가 다른 토큰으로 갱신하면 세션 검증 전에 401 예외를 던지고 활성 세션을 유지한다', async () => {
            await expectRefreshRejectedWithSessionPreserved({ secret: 'wrong' })
        })
    })
})
