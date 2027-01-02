import { MongoConnection } from '@mannercode/nest-common'
import { HttpTestClient, nullObjectId, plainDate } from '@mannercode/nest-testing'
import { omit } from '@mannercode/utils'
import { Collection, MongoClient } from 'mongodb'
import { randomUUID } from 'node:crypto'
import { UsersService } from '#core'
import { type UserDto, UserSchema } from '#dtos'
import {
    buildCreateUserDto,
    createAndLoginUser,
    createUser,
    expectedErrors,
    loginUser,
    requestRegistrationPhotoUpload,
    testConfig,
    type AppTestContext,
    createAppTestContext
} from '#test-helpers'

it('빈 DB에서 시작한 앱도 이미 가입한 이메일로 다시 가입하면 409를 반환한다', async () => {
    // 워커 DB는 테스트마다 문서만 비우므로 이전에 생성한 고유 인덱스가 남는다.
    const { dbName, uri } = testConfig().mongo
    await using client = await MongoClient.connect(uri)
    const db = client.db(`${dbName}-${randomUUID()}`)
    await using cleanup = new AsyncDisposableStack()
    cleanup.defer(async () => {
        await db.dropDatabase()
    })
    const fix = await createAppTestContext({
        overrideProviders: [
            { original: MongoConnection, replacement: new MongoConnection(client, db, false) }
        ]
    })
    cleanup.defer(fix.teardown)

    const email = 'user@mail.com'
    await createUser(fix, { email })
    await fix.httpClient
        .post('/users')
        .body(buildCreateUserDto({ email: ` ${email.toUpperCase()} ` }))
        .conflict({ expected: expectedErrors.emailAlreadyExists(email) })
})

describe('UsersService', () => {
    let fix: AppTestContext
    let teardown: AppTestContext['teardown'] | undefined

    beforeEach(async () => {
        teardown = undefined

        fix = await createAppTestContext()
        teardown = fix.teardown
    })
    afterEach(() => teardown?.())

    describe('가입 사진 업로드를 요청하면', () => {
        it('계정을 만들지 않는다', async () => {
            const users = fix.module.get(MongoConnection).db.collection('users')
            const before = await users.countDocuments()
            await requestRegistrationPhotoUpload(fix)
            expect(await users.countDocuments()).toBe(before)
        })
    })

    describe('POST /users', () => {
        async function expectRejectedPassword(password: string) {
            const applicant = buildCreateUserDto()
            await fix.httpClient
                .post('/users')
                .body({ ...applicant, password })
                .badRequest({
                    expected: expectedErrors.validationFailed([
                        {
                            field: 'password',
                            constraints: { validation: expect.stringMatching(/\b15\b.*\b128\b/) }
                        }
                    ])
                })
            await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
        }

        it('비밀번호가 ASCII 14자이면 400과 길이 제한을 반환하고 수정 후 같은 이메일로 가입할 수 있다', () =>
            expectRejectedPassword('a'.repeat(14)))

        it('비밀번호가 이모지 14자이면 400과 길이 제한을 반환하고 수정 후 같은 이메일로 가입할 수 있다', () =>
            expectRejectedPassword('🌱'.repeat(14)))

        it('비밀번호가 ASCII 129자이면 400과 길이 제한을 반환하고 수정 후 같은 이메일로 가입할 수 있다', () =>
            expectRejectedPassword('a'.repeat(129)))

        it('비밀번호가 한글 129자이면 400과 길이 제한을 반환하고 수정 후 같은 이메일로 가입할 수 있다', () =>
            expectRejectedPassword('가'.repeat(129)))

        async function expectSignupAndLogin(password: string) {
            const applicant = buildCreateUserDto({ password })
            await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
            await fix.httpClient
                .post('/users/login')
                .body({ email: applicant.email, password })
                .ok()
        }

        it('ASCII 15자 비밀번호로 가입하고 로그인할 수 있다', () =>
            expectSignupAndLogin('a'.repeat(15)))

        it('이모지 15자 비밀번호로 가입하고 로그인할 수 있다', () =>
            expectSignupAndLogin('🌱'.repeat(15)))

        it('한글 128자 비밀번호로 가입하고 로그인할 수 있다', () =>
            expectSignupAndLogin('가'.repeat(128)))

        it('이모지 128자 비밀번호로 가입하고 로그인할 수 있다', () =>
            expectSignupAndLogin('🌱'.repeat(128)))

        it('공백 15자 비밀번호로 가입하고 로그인할 수 있다', () =>
            expectSignupAndLogin(' '.repeat(15)))

        describe('이메일에 대문자와 앞뒤 공백이 있고 이름이 날짜 형식이면', () => {
            const createDto = buildCreateUserDto({
                birthDate: plainDate('1996-02-29'),
                email: '  First.Last+Tag@Example.COM  ',
                name: '2000-01-02'
            })

            it('이메일만 공백을 제거한 소문자로 저장하고 이름과 생년월일은 그대로 반환한다', async () => {
                const { body } = await fix.httpClient
                    .post('/users')
                    .body(createDto)
                    .created({
                        schema: UserSchema,
                        expected: {
                            ...omit(createDto, ['password']),
                            email: 'first.last+tag@example.com',
                            id: expect.any(String),
                            photoAssetId: null
                        }
                    })
                const { user } = await loginUser(fix, {
                    email: 'first.last+tag@example.com',
                    password: createDto.password
                })
                expect(user).toEqual(body)
            })
        })

        async function expectSeparateAccounts(originalEmail: string, email: string) {
            const existing = await createUser(fix, { email: originalEmail })
            const created = await createUser(fix, { email })
            expect(created.email).toBe(email)
            expect(created.id).not.toBe(existing.id)
        }

        it('기존 이메일에서 점만 빼고 가입하면 별도 계정을 생성한다', () =>
            expectSeparateAccounts('first.last@example.com', 'firstlast@example.com'))

        it('기존 이메일에 +태그만 추가해 가입하면 별도 계정을 생성한다', () =>
            expectSeparateAccounts('first.last@example.com', 'first.last+tag@example.com'))

        async function expectInvalidField(field: string, body: Record<string, unknown>) {
            await fix.httpClient
                .post('/users')
                .body(body)
                .badRequest({
                    expected: expectedErrors.validationFailed([
                        { field, constraints: { validation: expect.stringMatching(/\S/) } }
                    ])
                })
        }

        it('이름이 불리언이면 400과 이름 필드 오류를 반환한다', () =>
            expectInvalidField('name', { ...buildCreateUserDto(), name: false }))

        it('비밀번호가 15자리 정수이면 400과 비밀번호 필드 오류를 반환한다', () =>
            expectInvalidField('password', {
                ...buildCreateUserDto(),
                password: 123_456_789_012_345
            }))

        it('이메일 형식이 잘못되면 400과 이메일 필드 오류를 반환한다', () =>
            expectInvalidField('email', buildCreateUserDto({ email: 'not-an-email' })))

        it('비밀번호가 없으면 400과 비밀번호 필드 오류를 반환한다', () =>
            expectInvalidField('password', omit(buildCreateUserDto(), ['password'])))

        describe('탈퇴한 사용자가 있으면', () => {
            const email = 'rejoin@mail.com'

            beforeEach(async () => {
                const { password } = buildCreateUserDto({ email })
                await createUser(fix, { email })
                const { accessToken } = await loginUser(fix, { email, password })
                await fix.httpClient
                    .delete('/users/me')
                    .headers({ Authorization: 'Bearer ' + accessToken })
                    .noContent()
            })

            it('같은 이메일로 다시 가입할 수 있다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body(buildCreateUserDto({ email: ` ${email.toUpperCase()} ` }))
                    .created({ schema: UserSchema })
            })
        })

        describe('대소문자와 앞뒤 공백만 다른 이메일로 동시에 가입하면', () => {
            const emails = ['race@mail.com', 'RACE@MAIL.COM', ' race@mail.com ', ' Race@Mail.Com ']

            it(
                '한 요청에만 201을, 나머지에는 409를 반환한다',
                async () => {
                    const serverUrl = fix.httpClient.serverUrl

                    const statuses = await Promise.all(
                        emails.map(async (email) => {
                            const client = new HttpTestClient(serverUrl)
                            const response = await client
                                .post('/users')
                                .body(buildCreateUserDto({ email }))
                                .send()
                            return response.status
                        })
                    )

                    expect(statuses.sort()).toEqual([201, 409, 409, 409])
                    const { user } = await loginUser(fix, {
                        email: 'race@mail.com',
                        password: buildCreateUserDto().password
                    })
                    expect(user.email).toBe('race@mail.com')
                },
                30 * 1000
            )
        })

        describe('요청 본문이 빈 객체이면', () => {
            const emptyBody = {}

            it('400을 반환한다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body(emptyBody)
                    .badRequest({ expected: expectedErrors.validationFailed(expect.any(Array)) })
            })
        })
    })

    describe('PATCH /users/me', () => {
        let user: UserDto
        let userAuth: { Authorization: string }

        beforeEach(async () => {
            user = await createUser(fix, { name: 'original-name' })
            const session = await loginUser(fix, {
                email: user.email,
                password: 'Example password 1!'
            })
            userAuth = { Authorization: `Bearer ${session.accessToken}` }
        })

        async function expectRejectedPasswordChange(password: string) {
            await fix.httpClient
                .patch('/users/me')
                .headers(userAuth)
                .body({ password })
                .badRequest({
                    expected: expectedErrors.validationFailed([
                        {
                            field: 'password',
                            constraints: { validation: expect.stringMatching(/\S/) }
                        }
                    ])
                })
            await fix.httpClient
                .post('/users/login')
                .body({ email: user.email, password: 'Example password 1!' })
                .ok()
        }

        it('비밀번호를 이모지 14자로 바꾸면 400을 반환하고 이전 비밀번호를 유지한다', () =>
            expectRejectedPasswordChange('🌱'.repeat(14)))

        it('비밀번호를 한글 129자로 바꾸면 400을 반환하고 이전 비밀번호를 유지한다', () =>
            expectRejectedPasswordChange('가'.repeat(129)))

        describe('새 비밀번호에 앞뒤 공백이 있으면', () => {
            const password = '  updated password  '

            it('공백까지 일치하는 비밀번호로만 로그인할 수 있다', async () => {
                await fix.httpClient.patch('/users/me').headers(userAuth).body({ password }).ok()
                await fix.httpClient.post('/users/login').body({ email: user.email, password }).ok()
                await fix.httpClient
                    .post('/users/login')
                    .body({ email: user.email, password: password.trim() })
                    .unauthorized({ expected: expectedErrors.unauthorized })
            })
        })

        describe('새 이메일에 대문자와 앞뒤 공백이 있으면', () => {
            const email = '  Renamed+Tag@Example.COM  '

            it('앞뒤 공백을 뺀 소문자로 저장하고 입력한 이메일로 로그인할 수 있다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers(userAuth)
                    .body({ email })
                    .ok({
                        schema: UserSchema,
                        expected: { ...user, email: 'renamed+tag@example.com' }
                    })
                await fix.httpClient
                    .post('/users/login')
                    .body({ email, password: 'Example password 1!' })
                    .ok()
            })
        })

        describe('두 사용자가 대소문자와 앞뒤 공백만 다른 이메일로 동시에 변경하면', () => {
            let attempts: { original: UserDto; headers: { Authorization: string }; email: string }[]
            const newEmail = 'change@mail.com'
            beforeEach(async () => {
                const other = await createUser(fix, { email: 'other@mail.com' })
                const session = await loginUser(fix, {
                    email: other.email,
                    password: 'Example password 1!'
                })
                attempts = [
                    { original: user, headers: userAuth, email: ' Change@Mail.Com ' },
                    {
                        original: other,
                        headers: { Authorization: 'Bearer ' + session.accessToken },
                        email: newEmail
                    }
                ]
            })
            it('한 계정만 변경에 성공하고 409를 받은 계정은 기존 이메일을 유지한다', async () => {
                const results = await Promise.all(
                    attempts.map(async (attempt) => {
                        const response = await new HttpTestClient(fix.httpClient.serverUrl)
                            .patch('/users/me')
                            .headers(attempt.headers)
                            .body({ email: attempt.email })
                            .send()
                        return { ...attempt, response }
                    })
                )
                expect(results.map(({ response }) => response.status).sort()).toEqual([200, 409])
                for (const { original, headers, response } of results) {
                    const expected =
                        response.status === 200 ? { ...original, email: newEmail } : original
                    if (response.status === 409)
                        expect(response.body).toEqual(expectedErrors.emailAlreadyExists(newEmail))
                    await fix.httpClient
                        .get('/users/me')
                        .headers(headers)
                        .ok({ schema: UserSchema, expected })
                }
            })
        })

        describe('생년월일과 이메일만 바꾸면', () => {
            const updateDto = { birthDate: plainDate('1900-12-31'), email: 'new@mail.com' }

            it('기존 이름을 함께 반환한다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers(userAuth)
                    .body(updateDto)
                    .ok({ schema: UserSchema, expected: { ...user, ...updateDto } })
            })
        })

        describe('name이 null이면', () => {
            const bodyWithNullName = { name: null }

            it('400을 반환한다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers(userAuth)
                    .body(bodyWithNullName)
                    .badRequest()
            })
        })

        describe('이름을 변경하면', () => {
            const updateDto = { name: 'update-name' }

            it('수정 응답과 이후 본인 조회에서 새 이름을 반환한다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers(userAuth)
                    .body(updateDto)
                    .ok({ schema: UserSchema, expected: { ...user, ...updateDto } })

                await fix.httpClient
                    .get('/users/me')
                    .headers(userAuth)
                    .ok({ schema: UserSchema, expected: { ...user, ...updateDto } })
            })
        })

        describe('비밀번호를 변경한 뒤', () => {
            const newPassword = '변경한 비밀번호🌱'.repeat(10)
            let refreshToken: string

            beforeEach(async () => {
                ;({ refreshToken } = await loginUser(fix, {
                    email: user.email,
                    password: 'Example password 1!'
                }))
                await fix.httpClient
                    .patch('/users/me')
                    .headers(userAuth)
                    .body({ password: newPassword })
                    .ok({ schema: UserSchema })
            })

            it('새 비밀번호로 로그인할 수 있다', async () => {
                await fix.httpClient
                    .post('/users/login')
                    .body({ email: user.email, password: newPassword })
                    .ok({
                        expected: {
                            accessToken: expect.any(String),
                            refreshToken: expect.any(String)
                        }
                    })
            })

            it('기존 리프레시 토큰으로 갱신하면 401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken })
                    .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            })
        })

        describe('새 이메일을 다른 사용자가 쓰고 있으면', () => {
            const existingEmail = 'taken@mail.com'

            beforeEach(async () => {
                await createUser(fix, { email: existingEmail })
            })

            it('409를 반환한다', async () => {
                await fix.httpClient
                    .patch('/users/me')
                    .headers(userAuth)
                    .body({ email: existingEmail })
                    .conflict({ expected: expectedErrors.emailAlreadyExists(existingEmail) })
            })
        })
    })

    describe('POST /users/refresh', () => {
        describe('탈퇴 전에 발급한 리프레시 토큰이면', () => {
            let refreshToken: string

            beforeEach(async () => {
                const session = await createAndLoginUser(fix)
                refreshToken = session.refreshToken
                await fix.httpClient
                    .delete('/users/me')
                    .headers({ Authorization: 'Bearer ' + session.accessToken })
                    .noContent()
            })

            it('401을 반환한다', async () => {
                await fix.httpClient
                    .post('/users/refresh')
                    .body({ refreshToken })
                    .unauthorized({ expected: expectedErrors.refreshTokenInvalid })
            })
        })
    })

    describe('expireRegistrations', () => {
        it('가입 만료 시각이 되면 계정 ID와 사진 ID만 반환한다', async () => {
            const users = fix.module.get(UsersService)
            const { assetId: photoAssetId, expiresAt } = await requestRegistrationPhotoUpload(fix)
            const id = await users.beginRegistration(buildCreateUserDto(), {
                photoAssetId,
                expiresAt
            })

            expect(await users.expireRegistrations(expiresAt)).toStrictEqual([{ id, photoAssetId }])
        })
    })

    describe('getMany', () => {
        let user: UserDto
        beforeEach(async () => {
            user = await createUser(fix)
        })
        it('비밀번호와 해시를 제외한 사용자 정보를 반환한다', async () => {
            const users = await fix.module.get(UsersService).getMany([user.id])
            expect(users).toEqual([user])
            expect(users[0]).not.toHaveProperty('password')
            expect(users[0]).not.toHaveProperty('passwordHash')
        })
        describe('요청한 ID 중 일부가 존재하지 않으면', () => {
            it('누락된 ID를 담은 예외를 던진다', async () => {
                await expect(
                    fix.module.get(UsersService).getMany([user.id, nullObjectId])
                ).rejects.toMatchObject({
                    response: expectedErrors.multipleDocumentsNotFound([nullObjectId])
                })
            })
        })
    })

    describe('update', () => {
        describe('ID에 해당하는 사용자가 없으면', () => {
            it('사용자 없음 예외를 던진다', async () => {
                await expect(
                    fix.module.get(UsersService).update(nullObjectId, {})
                ).rejects.toMatchObject({ response: expectedErrors.documentNotFound(nullObjectId) })
            })
        })
    })

    describe('deleteMany', () => {
        describe('사용자가 존재하면', () => {
            let user: UserDto
            beforeEach(async () => {
                user = await createUser(fix)
            })
            it('이후 조회에서 사용자 없음 예외를 던진다', async () => {
                const service = fix.module.get(UsersService)
                await service.deleteMany([user.id])
                await expect(service.getMany([user.id])).rejects.toMatchObject({ status: 404 })
            })
        })
        describe('ID에 해당하는 사용자가 없으면', () => {
            it('오류 없이 끝난다', async () => {
                await expect(
                    fix.module.get(UsersService).deleteMany([nullObjectId])
                ).resolves.toBeUndefined()
            })
        })
    })

    describe('create', () => {
        describe('중복 키가 아닌 오류로 저장에 실패하면', () => {
            let service: UsersService
            let failure: Error

            beforeEach(() => {
                service = fix.module.get(UsersService)
                failure = new Error('storage unavailable')
                vi.spyOn(Collection.prototype, 'insertOne').mockRejectedValueOnce(failure)
            })

            it('저장 오류를 그대로 던진다', async () => {
                await expect(service.create(buildCreateUserDto())).rejects.toBe(failure)
            })
        })
    })
})
