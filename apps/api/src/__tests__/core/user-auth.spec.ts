import { HttpStatus, Logger } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { Collection } from 'mongodb'
import { AppConfigService, REDIS_CONNECTION_NAME } from '#config'
import { UsersService } from '#core'
import { type UserDto, UserSchema } from '#dtos'
import {
    buildCreateUserDto,
    createUser,
    expectedErrors,
    loginUser,
    type AppTestContext,
    createAppTestContext
} from '#test-helpers'
import {
    CacheService,
    ensure,
    getRedisConnectionToken,
    JwtAuthService,
    type JwtAuthTokens,
    MongoConnection,
    PasswordHasher,
    type RedisConnection,
    TimeUtil
} from '@mannercode/nest-common'

// AppConfigModule을 import할 때 Nest가 환경 변수를 검증해 저장하므로 인증 설정을 먼저 지정한다.
const IP_FAILURE_LIMIT = vi.hoisted(() => {
    const limit = 3
    vi.stubEnv('AUTH_LOGIN_IP_FAILURE_LIMIT', String(limit))
    vi.stubEnv('AUTH_LOGIN_FAILURE_WINDOW', '5m')
    vi.stubEnv('AUTH_ACCESS_TOKEN_EXPIRATION', '3m')
    vi.stubEnv('AUTH_REFRESH_TOKEN_EXPIRATION', '2h')
    return limit
})
const LOGIN_RATE_LIMITED_ERROR = {
    code: 'ERR_AUTH_LOGIN_RATE_LIMITED',
    message: 'Too many login attempts'
}

type ResumeRequest<T> = () => Promise<T>

async function pauseNextTokenIssue<T>(request: () => Promise<T>): Promise<ResumeRequest<T>> {
    const started = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const sign = JwtService.prototype.signAsync
    vi.spyOn(JwtService.prototype, 'signAsync').mockImplementationOnce(async function (
        this: JwtService,
        payload,
        options
    ) {
        started.resolve()
        await held.promise
        return sign.call(this, payload, options)
    })
    try {
        const response = request()
        await Promise.race([
            started.promise,
            response.then(() => {
                throw new Error('HTTP request completed before JWT signing started')
            })
        ])
        return () => {
            held.resolve()
            return response
        }
    } catch (error) {
        held.resolve()
        throw error
    }
}

async function expectCurrentUser(
    fix: AppTestContext,
    session: { accessToken: string; user: UserDto }
) {
    await fix.httpClient
        .get('/users/me')
        .headers({ Authorization: `Bearer ${session.accessToken}` })
        .ok({ schema: UserSchema, expected: session.user })
}

describe('UserAuthentication', () => {
    let fix: AppTestContext
    let teardown: AppTestContext['teardown'] | undefined
    let registeredUser: UserDto
    const credentials = { email: 'user@mail.com', password: 'Example password 1!' }

    beforeEach(async () => {
        teardown = undefined
        fix = await createAppTestContext()
        teardown = fix.teardown

        registeredUser = await createUser(fix, credentials)
    })
    afterEach(() => teardown?.())

    describe('로그인한 사용자의 계정에 인증되지 않은 요청을 보내면', () => {
        let session: Awaited<ReturnType<typeof loginUser>>
        beforeEach(async () => {
            session = await loginUser(fix, credentials)
        })

        async function expectReadDenied(headers: Record<string, string>) {
            await fix.httpClient
                .get('/users/me')
                .headers(headers)
                .unauthorized({ expected: expectedErrors.unauthorized })
        }

        it('인증 정보 없이 본인 정보를 조회하면 401을 반환한다', () => expectReadDenied({}))

        it('잘못된 토큰으로 본인 정보를 조회하면 401을 반환한다', () =>
            expectReadDenied({ Authorization: 'Bearer invalid-token' }))

        async function expectUpdateDenied(headers: Record<string, string>) {
            await fix.httpClient
                .patch('/users/me')
                .headers(headers)
                .body({ name: 'denied' })
                .unauthorized({ expected: expectedErrors.unauthorized })
            await expectCurrentUser(fix, session)
        }

        it('인증 정보 없이 본인 정보를 수정하면 401을 반환하고 사용자 정보를 유지한다', () =>
            expectUpdateDenied({}))

        it('잘못된 토큰으로 본인 정보를 수정하면 401을 반환하고 사용자 정보를 유지한다', () =>
            expectUpdateDenied({ Authorization: 'Bearer invalid-token' }))

        async function expectDeletionDenied(headers: Record<string, string>) {
            await fix.httpClient
                .delete('/users/me')
                .headers(headers)
                .unauthorized({ expected: expectedErrors.unauthorized })
            await expectCurrentUser(fix, session)
            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: session.refreshToken })
                .ok()
        }

        it('인증 정보 없이 탈퇴를 요청하면 401을 반환하고 사용자와 로그인 세션을 유지한다', () =>
            expectDeletionDenied({}))

        it('잘못된 토큰으로 탈퇴를 요청하면 401을 반환하고 사용자와 로그인 세션을 유지한다', () =>
            expectDeletionDenied({ Authorization: 'Bearer invalid-token' }))
    })

    describe('두 사용자가 각각 로그인한 상태에서', () => {
        let mine: Awaited<ReturnType<typeof loginUser>>
        let other: Awaited<ReturnType<typeof loginUser>>
        let headers: { Authorization: string }
        beforeEach(async () => {
            mine = await loginUser(fix, credentials)
            const otherCredentials = { ...credentials, email: 'other-user@mail.com' }
            await createUser(fix, otherCredentials)
            other = await loginUser(fix, otherCredentials)
            headers = { Authorization: `Bearer ${mine.accessToken}` }
        })
        it('타인 ID를 조회 조건으로 보내도 본인 정보를 반환한다', async () => {
            await fix.httpClient
                .get('/users/me')
                .headers(headers)
                .query({ userId: other.user.id })
                .ok({ schema: UserSchema, expected: mine.user })
        })
        describe.each(['id', 'userId'])('수정 본문의 %s에 타인 ID를 넣었으면', (field) => {
            it('400과 허용하지 않은 필드 이름을 반환하고 두 계정의 정보를 유지한다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers(headers)
                    .body({ [field]: other.user.id, name: 'denied' })
                    .badRequest({
                        expected: expectedErrors.validationFailed([
                            { field, constraints: { validation: expect.stringMatching(/\S/) } }
                        ])
                    })
                await expectCurrentUser(fix, mine)
                await expectCurrentUser(fix, other)
            })
        })
        it('탈퇴 요청에 타인 ID를 보내도 본인 계정만 삭제하고 타인의 세션을 유지한다', async () => {
            await fix.httpClient
                .delete('/users/me')
                .headers(headers)
                .query({ userId: other.user.id })
                .noContent()
            await fix.httpClient
                .get('/users/me')
                .headers(headers)
                .notFound({ expected: expectedErrors.multipleDocumentsNotFound([mine.user.id]) })
            await expectCurrentUser(fix, other)
            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: other.refreshToken })
                .ok()
        })
    })

    describe('POST /users/login', () => {
        async function expectInvalidPassword(password: string) {
            await fix.httpClient
                .post('/users/login')
                .body({ ...credentials, password })
                .badRequest({
                    expected: expectedErrors.validationFailed([
                        {
                            field: 'password',
                            constraints: { validation: expect.stringMatching(/\S/) }
                        }
                    ])
                })
        }

        it('이모지 14자 비밀번호로 로그인하면 400을 반환한다', () =>
            expectInvalidPassword('🌱'.repeat(14)))

        it('ASCII 129자 비밀번호로 로그인하면 400을 반환한다', () =>
            expectInvalidPassword('a'.repeat(129)))

        describe('등록된 이메일과 대소문자·앞뒤 공백만 다르면', () => {
            const credentialsWithPaddedEmail = { ...credentials, email: '  USER@MAIL.COM  ' }

            it('해당 사용자의 토큰을 반환한다', async () => {
                const { body } = await fix.httpClient
                    .post('/users/login')
                    .body(credentialsWithPaddedEmail)
                    .ok()
                await fix.httpClient
                    .get('/users/me')
                    .headers({ Authorization: `Bearer ${body.accessToken}` })
                    .ok({
                        schema: UserSchema,
                        expected: expect.objectContaining({ email: credentials.email })
                    })
            })
        })

        it.each([
            ['ASCII', 'a'.repeat(72)],
            ['한글', '가'.repeat(24)],
            ['이모지', '🌱'.repeat(18)]
        ])(
            '처음 72바이트가 같은 %s 비밀번호는 뒷부분까지 일치하면 200, 다르면 401을 반환한다',
            async (_, prefix) => {
                const email = 'long-password@mail.com'
                const password = `${prefix}original`
                await fix.httpClient
                    .post('/users')
                    .body(buildCreateUserDto({ email, password }))
                    .created()
                await fix.httpClient.post('/users/login').body({ email, password }).ok()
                await fix.httpClient
                    .post('/users/login')
                    .body({ email, password: `${prefix}different` })
                    .unauthorized({ expected: expectedErrors.unauthorized })
            }
        )

        describe('이메일과 비밀번호가 등록 정보와 일치하면', () => {
            it('Authorization 헤더에 잘못된 토큰이 있어도 200을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/login')
                    .headers({ Authorization: 'Bearer invalid-token' })
                    .body(credentials)
                    .ok()
            })

            it('유효기간이 각각 3분과 2시간인 액세스 토큰과 리프레시 토큰을 반환한다', async () => {
                const { body } = await fix.httpClient
                    .post('/users/login')
                    .body(credentials)
                    .ok<JwtAuthTokens>({
                        expected: {
                            accessToken: expect.any(String),
                            refreshToken: expect.any(String)
                        }
                    })

                const jwt = new JwtService()
                function lifetimeSeconds(token: string) {
                    const { exp, iat } = jwt.decode<{ exp: number; iat: number }>(token)
                    return exp - iat
                }
                expect(lifetimeSeconds(body.accessToken)).toBe(180)
                expect(lifetimeSeconds(body.refreshToken)).toBe(7200)
            })
        })

        describe('비밀번호가 틀리면', () => {
            const wrongCredentials = { ...credentials, password: 'incorrect password' }

            it('401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/login')
                    .body(wrongCredentials)
                    .unauthorized({ expected: expectedErrors.unauthorized })
            })
        })

        describe('등록되지 않은 이메일이면', () => {
            const unregisteredCredentials = { ...credentials, email: 'unknown@mail.com' }

            it('401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/login')
                    .body(unregisteredCredentials)
                    .unauthorized({ expected: expectedErrors.unauthorized })
            })
        })

        describe('이전 배포에서 누적한 IPv6 주소의 로그인 실패 횟수가 한도에 도달하면', () => {
            beforeEach(async () => {
                const redis = fix.module.get<RedisConnection>(
                    getRedisConnectionToken(REDIS_CONNECTION_NAME)
                )
                const config = fix.module.get(AppConfigService)
                const counters = new CacheService(redis, `login-rate-limit:${config.projectId}`)
                // 이전 배포가 2001:db8::a에 사용한 키를 그대로 둔다.
                await counters.set(
                    'ip:JuUY3RzqdIMFPHW4IASmrjwaWXYw3t8BXa5a8fZouEU',
                    String(IP_FAILURE_LIMIT - 1),
                    TimeUtil.toMs(config.loginRateLimit.failureWindow)
                )
                await fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': '2001:db8::a' })
                    .body({ ...credentials, password: 'incorrect password' })
                    .unauthorized({ expected: expectedErrors.unauthorized })
            })
            it('프록시가 같은 주소를 대문자와 탭으로 보내도 429를 반환하고 다른 주소에서는 로그인할 수 있다', async () => {
                await fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': '2001:DB8::A\t, 127.0.0.1' })
                    .body(credentials)
                    .tooManyRequests({ expected: LOGIN_RATE_LIMITED_ERROR })
                await fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': '2001:db8::b' })
                    .body(credentials)
                    .ok()
            })
        })

        describe('로그인 실패 한도에 한 번 모자란 IP에서 로그인에 성공한 뒤', () => {
            let ip: string
            beforeEach(async () => {
                ip = '198.51.100.100'

                for (let index = 0; index < IP_FAILURE_LIMIT - 1; index++) {
                    await fix.httpClient
                        .post('/users/login')
                        .headers({ 'X-Forwarded-For': ip })
                        .body({
                            email: `unknown-${index}@mail.com`,
                            password: 'incorrect password'
                        })
                        .unauthorized({ expected: expectedErrors.unauthorized })
                }

                await fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': ip })
                    .body(credentials)
                    .ok()
            })
            it('같은 IP에서 틀린 비밀번호로 두 번 더 시도하면 차례로 401과 429를 반환한다', async () => {
                const wrongCredentials = { ...credentials, password: 'incorrect password' }
                await fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': ip })
                    .body(wrongCredentials)
                    .unauthorized({ expected: expectedErrors.unauthorized })

                await fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': ip })
                    .body(wrongCredentials)
                    .tooManyRequests({ expected: LOGIN_RATE_LIMITED_ERROR })
            })
        })

        describe('경로 접두어가 다른 두 앱이 Redis를 공유할 때', () => {
            const blockedIp = '203.0.113.2'
            let replica: AppTestContext | undefined
            beforeEach(async () => {
                replica = undefined
                replica = await createAppTestContext({
                    configureApp: async (app) => {
                        app.setGlobalPrefix('replica')
                    }
                })
                for (let index = 0; index < IP_FAILURE_LIMIT; index++) {
                    await fix.httpClient
                        .post('/users/login')
                        .headers({ 'X-Forwarded-For': blockedIp })
                        .body({ ...credentials, password: 'incorrect password' })
                        .unauthorized({ expected: expectedErrors.unauthorized })
                }
            })
            afterEach(() => replica?.teardown())
            it('다른 앱에서도 한도에 도달한 IPv4 주소에만 429를 반환한다', async () => {
                const { httpClient } = ensure(replica)
                await httpClient
                    .post('/replica/users/login')
                    .headers({ 'X-Forwarded-For': blockedIp })
                    .body(credentials)
                    .tooManyRequests({ expected: LOGIN_RATE_LIMITED_ERROR })
                await httpClient
                    .post('/replica/users/login')
                    .headers({ 'X-Forwarded-For': '203.0.113.3' })
                    .body(credentials)
                    .ok()
            })
        })
    })

    describe('GET /users/viewer', () => {
        it('인증 정보가 없으면 userId에 null을 반환한다', async () => {
            await fix.httpClient.get('/users/viewer').ok({ expected: { userId: null } })
        })

        it('액세스 토큰이 유효하면 해당 사용자의 ID를 반환한다', async () => {
            const { accessToken } = await loginUser(fix, credentials)
            await fix.httpClient
                .get('/users/viewer')
                .headers({ Authorization: `Bearer ${accessToken}` })
                .ok({ expected: { userId: registeredUser.id } })
        })

        it('토큰이 잘못되었으면 401을 반환한다', async () => {
            await fix.httpClient
                .get('/users/viewer')
                .headers({ Authorization: 'Bearer invalid-token' })
                .unauthorized({ expected: expectedErrors.unauthorized })
        })
    })

    describe('GET /users/me', () => {
        describe('로그인한 상태에서', () => {
            let session: Awaited<ReturnType<typeof loginUser>>
            beforeEach(async () => {
                session = await loginUser(fix, credentials)
            })
            it('가입 응답과 같은 본인 정보를 반환한다', () => {
                expect(session.user).toEqual(registeredUser)
            })

            describe('Authorization 헤더에 리프레시 토큰이 있으면', () => {
                it('401을 반환한다', async () => {
                    const refreshTokenHeaders = { Authorization: `Bearer ${session.refreshToken}` }

                    // 두 토큰은 발급자와 대상이 같아 서명 키로 구분한다.
                    await fix.httpClient
                        .get('/users/me')
                        .headers(refreshTokenHeaders)
                        .unauthorized({ expected: expectedErrors.unauthorized })
                })
            })
        })

        async function expectInvalidClaims(payload: { email: string; sub?: string }) {
            const { auth } = fix.module.get(AppConfigService)
            const token = await new JwtService().signAsync(payload, {
                audience: auth.audience,
                issuer: auth.issuer,
                secret: auth.accessSecret,
                expiresIn: '5m'
            })
            await fix.httpClient
                .get('/users/me')
                .headers({ Authorization: `Bearer ${token}` })
                .unauthorized({ expected: expectedErrors.unauthorized })
        }

        it('올바르게 서명한 토큰에 사용자 ID가 없으면 401을 반환한다', () =>
            expectInvalidClaims({ email: credentials.email }))

        it('올바르게 서명한 토큰에 잘못된 형식의 이메일이 있으면 401을 반환한다', () =>
            expectInvalidClaims({ email: 'invalid', sub: registeredUser.id }))
    })

    describe('PATCH /users/me', () => {
        describe('사용자가 로그인했으면', () => {
            let accessToken: string
            let user: UserDto

            beforeEach(async () => {
                ;({ accessToken, user } = await loginUser(fix, credentials))
            })

            it('비밀번호를 변경해도 기존 액세스 토큰으로 본인 정보를 조회할 수 있다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers({ Authorization: `Bearer ${accessToken}` })
                    .body({ password: 'updated password' })
                    .ok({ schema: UserSchema })
                await fix.httpClient
                    .get('/users/me')
                    .headers({ Authorization: `Bearer ${accessToken}` })
                    .ok({ schema: UserSchema, expected: user })
            })
        })
    })

    describe('POST /users/refresh', () => {
        describe('리프레시 토큰이 유효하면', () => {
            it('새 토큰으로 본인 조회와 재갱신이 가능하고 이전 토큰을 재사용하면 409를 반환한다', async () => {
                const tokens = await loginUser(fix, credentials)
                const { body } = await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken: tokens.refreshToken })
                    .ok<JwtAuthTokens>({
                        expected: {
                            accessToken: expect.stringMatching(/\S/),
                            refreshToken: expect.stringMatching(/\S/)
                        }
                    })

                expect(body.accessToken).not.toEqual(tokens.accessToken)
                expect(body.refreshToken).not.toEqual(tokens.refreshToken)
                await expectCurrentUser(fix, {
                    accessToken: body.accessToken,
                    user: registeredUser
                })
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken: tokens.refreshToken })
                    .conflict({
                        expected: {
                            code: 'ERR_JWT_AUTH_REFRESH_TOKEN_REPLACED',
                            message: 'The refresh token has already been replaced'
                        }
                    })
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken: body.refreshToken })
                    .ok()
            })
        })

        describe('로그인 후 이름만 변경했으면', () => {
            let session: Awaited<ReturnType<typeof loginUser>>
            beforeEach(async () => {
                session = await loginUser(fix, credentials)
                await fix.httpClient
                    .patch('/users/me')
                    .headers({ Authorization: `Bearer ${session.accessToken}` })
                    .body({ name: 'Updated' })
                    .ok({ schema: UserSchema, expected: { ...session.user, name: 'Updated' } })
            })
            it('기존 세션으로 토큰을 갱신할 수 있다', async () => {
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken: session.refreshToken })
                    .ok()
            })
        })

        describe('기존 계정과 리프레시 토큰에 모두 인증 버전이 없으면', () => {
            let refreshToken: string
            beforeEach(async () => {
                const users = fix.module.get(MongoConnection).db.collection('users')
                const result = await users.updateOne(
                    { email: registeredUser.email },
                    { $unset: { authVersion: '' } }
                )
                expect(result.modifiedCount).toBe(1)
                const jwt = fix.module.get<JwtAuthService>(JwtAuthService.getInjectionToken())
                ;({ refreshToken } = await jwt.generateAuthTokens({
                    sub: registeredUser.id,
                    email: registeredUser.email
                }))
            })
            it('401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken })
                    .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            })
        })

        describe('계정 조회가 한 번 실패하면', () => {
            let session: Awaited<ReturnType<typeof loginUser>>
            let failure: Error
            beforeEach(async () => {
                session = await loginUser(fix, credentials)
                failure = new Error('Account database unavailable')
                vi.spyOn(Collection.prototype, 'findOne').mockRejectedValueOnce(failure)
            })
            it('갱신에 실패해도 복구 후 같은 토큰으로 다시 시도할 수 있다', async () => {
                await expect(
                    fix.module.get(UsersService).refreshAuthTokens(session.refreshToken)
                ).rejects.toBe(failure)
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken: session.refreshToken })
                    .ok()
            })
        })

        describe('리프레시 토큰이 유효하지 않으면', () => {
            const invalidRefreshBody = { refreshToken: 'invalid-token' }

            it('401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/refresh')
                    .body(invalidRefreshBody)
                    .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            })
        })
    })

    describe('POST /users/logout', () => {
        it('두 세션 중 로그아웃한 세션의 갱신만 거부하고 기존 액세스 토큰은 유지한다', async () => {
            const session = await loginUser(fix, credentials)
            const other = await loginUser(fix, credentials)
            const { refreshToken } = session

            await fix.httpClient.post('/users/logout').body({ refreshToken }).noContent()
            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: other.refreshToken })
                .ok()
            await expectCurrentUser(fix, session)
        })

        describe('리프레시 토큰이 유효하지 않으면', () => {
            const invalidRefreshBody = { refreshToken: 'garbage' }

            it('401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/logout')
                    .body(invalidRefreshBody)
                    .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            })
        })
    })

    describe('POST /users/me/logout-all', () => {
        let headers: { Authorization: string }

        beforeEach(async () => {
            const { accessToken } = await loginUser(fix, credentials)
            headers = { Authorization: `Bearer ${accessToken}` }
        })

        it('유효한 액세스 토큰으로도 404를 반환한다', async () => {
            await fix.httpClient.post('/users/me/logout-all').headers(headers).notFound()
        })
    })

    describe('같은 IP에서 틀린 비밀번호로 동시에 로그인하면', () => {
        const attemptCount = IP_FAILURE_LIMIT + 1
        let checking: PromiseWithResolvers<void>
        let resume: PromiseWithResolvers<void>
        beforeEach(() => {
            checking = Promise.withResolvers<void>()
            resume = Promise.withResolvers<void>()
            const verify = PasswordHasher.verify.bind(PasswordHasher)
            let arrivals = 0
            vi.spyOn(PasswordHasher, 'verify').mockImplementation(async (...args) => {
                if (++arrivals === attemptCount) checking.resolve()
                await resume.promise
                return verify(...args)
            })
        })
        it('한도까지는 401을, 초과한 요청에는 429를 반환한다', async () => {
            const requests = Array.from({ length: attemptCount }, () =>
                fix.httpClient
                    .post('/users/login')
                    .headers({ 'X-Forwarded-For': '203.0.113.1' })
                    .body({ ...credentials, password: 'incorrect password' })
                    .send()
            )
            try {
                await Promise.race([
                    checking.promise,
                    Promise.race(requests).then(({ status }) => {
                        throw new Error(
                            `Login returned HTTP ${status} before all requests reached password verification`
                        )
                    })
                ])
            } finally {
                resume.resolve()
                await Promise.allSettled(requests)
            }
            const responses = await Promise.all(requests)
            const outcomes = responses.map(({ status, body }) => ({ status, body }))
            expect(outcomes.filter(({ status }) => status === HttpStatus.UNAUTHORIZED)).toEqual(
                Array.from({ length: IP_FAILURE_LIMIT }, () => ({
                    status: HttpStatus.UNAUTHORIZED,
                    body: expectedErrors.unauthorized
                }))
            )
            expect(outcomes.filter(({ status }) => status !== HttpStatus.UNAUTHORIZED)).toEqual([
                { status: HttpStatus.TOO_MANY_REQUESTS, body: LOGIN_RATE_LIMITED_ERROR }
            ])
        })
    })

    describe('탈퇴 후 기존 액세스 토큰으로', () => {
        let accessToken: string
        let user: UserDto
        beforeEach(async () => {
            ;({ accessToken, user } = await loginUser(fix, credentials))
            await fix.httpClient
                .delete('/users/me')
                .headers({ Authorization: `Bearer ${accessToken}` })
                .noContent()
        })
        it('본인 정보를 조회하면 404를 반환한다', async () => {
            await fix.httpClient
                .get('/users/me')
                .headers({ Authorization: `Bearer ${accessToken}` })
                .notFound({ expected: expectedErrors.multipleDocumentsNotFound([user.id]) })
        })
        it('이름과 이메일을 수정하면 404를 반환한다', async () => {
            await fix.httpClient
                .patch('/users/me')
                .headers({ Authorization: `Bearer ${accessToken}` })
                .body({ name: 'must-not-change', email: 'changed@mail.com' })
                .notFound({ expected: expectedErrors.documentNotFound(user.id) })
        })
    })

    describe('비밀번호 검증 후 로그인 토큰을 발급하기 전에', () => {
        let session: Awaited<ReturnType<typeof loginUser>>
        let resumeLogin: ResumeRequest<{ body: JwtAuthTokens }> | undefined

        beforeEach(async () => {
            resumeLogin = undefined
            session = await loginUser(fix, credentials)
            resumeLogin = await pauseNextTokenIssue(() =>
                fix.httpClient.post('/users/login').body(credentials).ok<JwtAuthTokens>()
            )
        })
        afterEach(async () => {
            await resumeLogin?.()
        })

        it('비밀번호를 변경하면 해당 로그인 세션을 갱신할 수 없다', async () => {
            await fix.httpClient
                .patch('/users/me')
                .headers({ Authorization: `Bearer ${session.accessToken}` })
                .body({ password: 'updated password' })
                .ok({ schema: UserSchema, expected: session.user })
            const { body } = await ensure(resumeLogin)()

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: session.refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: body.refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })

            const current = await loginUser(fix, { ...credentials, password: 'updated password' })
            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: current.refreshToken })
                .ok()
        })

        it('계정을 삭제하면 해당 로그인 세션을 갱신할 수 없다', async () => {
            await fix.httpClient
                .delete('/users/me')
                .headers({ Authorization: `Bearer ${session.accessToken}` })
                .noContent()
            const { body } = await ensure(resumeLogin)()

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: session.refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: body.refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
        })
    })

    describe('계정 변경 후 기존 세션 회수에 실패하면', () => {
        let session: Awaited<ReturnType<typeof loginUser>>
        let redis: RedisConnection

        beforeEach(async () => {
            session = await loginUser(fix, credentials)
            redis = fix.module.get<RedisConnection>(getRedisConnectionToken(REDIS_CONNECTION_NAME))
        })

        it('비밀번호 변경은 200을 반환하고 실패 사유를 기록하며 새 세션만 갱신할 수 있다', async () => {
            const failure = new Error('Redis session revocation failed')
            vi.spyOn(redis, 'smembers').mockRejectedValueOnce(failure)
            using warnings = vi.spyOn(Logger.prototype, 'warn')
            const password = 'updated password'
            await fix.httpClient
                .patch('/users/me')
                .headers({ Authorization: `Bearer ${session.accessToken}` })
                .body({ password })
                .ok({ schema: UserSchema, expected: session.user })
            expect(warnings).toHaveBeenCalledWith(expect.stringMatching(/\S/), {
                userId: session.user.id,
                reason: failure.message
            })

            const { body: current } = await fix.httpClient
                .post('/users/login')
                .body({ ...credentials, password })
                .ok()

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: session.refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: current.refreshToken })
                .ok()
        })

        it('Redis가 오류 사유를 주지 않아도 비밀번호 변경은 200을 반환하고 경고에 사유를 남긴다', async () => {
            vi.spyOn(redis, 'smembers').mockRejectedValueOnce(undefined)
            using warnings = vi.spyOn(Logger.prototype, 'warn')

            await fix.httpClient
                .patch('/users/me')
                .headers({ Authorization: `Bearer ${session.accessToken}` })
                .body({ password: 'updated password' })
                .ok()
            expect(warnings).toHaveBeenCalledWith(expect.stringMatching(/\S/), {
                userId: session.user.id,
                reason: expect.stringMatching(/\S/)
            })
        })

        it('탈퇴 오류가 나도 해당 계정으로 로그인하거나 이전 세션을 갱신할 수 없다', async () => {
            const failure = new Error('Redis session revocation failed')
            vi.spyOn(redis, 'smembers').mockRejectedValueOnce(failure)
            const usersService = fix.module.get(UsersService)
            await expect(usersService.deleteMany([session.user.id])).rejects.toBe(failure)
            await fix.httpClient
                .post('/users/login')
                .body(credentials)
                .unauthorized({ expected: expectedErrors.unauthorized })

            await fix.httpClient
                .post('/users/refresh')
                .body({ refreshToken: session.refreshToken })
                .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
        })
    })

    describe('토큰 갱신 도중', () => {
        let session: Awaited<ReturnType<typeof loginUser>>
        let resumeRefresh: ResumeRequest<unknown> | undefined
        beforeEach(async () => {
            resumeRefresh = undefined
            session = await loginUser(fix, credentials)
            resumeRefresh = await pauseNextTokenIssue(() =>
                fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken: session.refreshToken })
                    .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            )
        })
        afterEach(async () => {
            await resumeRefresh?.()
        })
        it('비밀번호를 변경하면 갱신은 401을 반환하고 기존 액세스 토큰으로 본인 정보를 조회할 수 있다', async () => {
            await fix.httpClient
                .patch('/users/me')
                .headers({ Authorization: `Bearer ${session.accessToken}` })
                .body({ password: 'updated password' })
                .ok({ schema: UserSchema, expected: session.user })
            await ensure(resumeRefresh)()
            await expectCurrentUser(fix, session)
        })
        it('로그아웃하면 갱신은 401을 반환하고 기존 액세스 토큰으로 본인 정보를 조회할 수 있다', async () => {
            await fix.httpClient
                .post('/users/logout')
                .body({ refreshToken: session.refreshToken })
                .noContent()
            await ensure(resumeRefresh)()
            await expectCurrentUser(fix, session)
        })
    })
})
