import {
    DateUtil,
    ensure,
    getRedisConnectionToken,
    type RedisConnection,
    RestateWorkflowClient,
    S3ObjectService
} from '@mannercode/nest-common'
import { SchedulerRegistry } from '@nestjs/schedule'
import { UserRegistrationService } from '#application'
import { REDIS_CONNECTION_NAME } from '#config'
import { UsersService, type CreateUserDto } from '#core'
import { HomeViewSchema, UserSchema } from '#dtos'
import { AssetsService } from '#infrastructure'
import {
    buildCreateUserDto,
    advancePastUploadDeadline,
    requestRegistrationPhotoUpload,
    createAppTestContext,
    expectedErrors,
    loginUser,
    uploadAsset,
    testAssets,
    overrideConfigGetter,
    type AppTestContext
} from '#test-helpers'

async function downloadStatus(url: string) {
    const response = await fetch(url)
    await response.body?.cancel()
    return response.status
}

describe('UserRegistrationService', () => {
    const assetDeletionJob = 'registration.processAssetDeletions'
    let fix: AppTestContext
    let applicant: CreateUserDto
    beforeEach(async () => {
        fix = await createAppTestContext()
        applicant = buildCreateUserDto()
    })
    afterEach(() => fix?.teardown())
    it('자산 정리 예약을 이미 삭제했으면 앱 종료 시 예외를 던지지 않는다', async () => {
        fix.module.get(SchedulerRegistry).deleteCronJob(assetDeletionJob)
        await expect(fix.teardown()).resolves.toBeUndefined()
    })

    describe('사진 업로드 기한', () => {
        beforeEach(async () => {
            vi.spyOn(DateUtil, 'now').mockReturnValue(
                Temporal.Instant.from('2026-01-01T12:00:00.750Z')
            )
            await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 60 })
        })
        async function expectUploadExpiry(signedAt: string, expiresAt: string) {
            using signingClock = vi.spyOn(Date, 'now')
            signingClock.mockReturnValue(Date.parse(signedAt))
            const upload = await requestRegistrationPhotoUpload(fix)
            expect(upload.expiresAt.epochMilliseconds).toBe(Date.parse(expiresAt))
        }
        it('S3 정책이 먼저 만료되면 정책 만료 시각을 반환한다', async () => {
            await expectUploadExpiry('2026-01-01T12:00:00.900Z', '2026-01-01T12:01:00Z')
        })
        it('사진 소유권 확정 기한이 먼저 끝나면 소유권 확정 기한을 반환한다', async () => {
            await expectUploadExpiry('2026-01-01T12:00:01.100Z', '2026-01-01T12:01:00.750Z')
        })
    })
    describe('파일 삭제에 실패한 사진으로 가입하면', () => {
        let assetId: string
        beforeEach(async () => {
            const upload = await requestRegistrationPhotoUpload(fix)
            expect((await uploadAsset(testAssets.image.filePath, upload)).ok).toBe(true)
            assetId = upload.assetId
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            const assets = fix.module.get(AssetsService)
            const { download } = ensure((await assets.getMany([assetId]))[0])
            const failure = new Error('photo delete failed')
            vi.spyOn(storage, 'deleteObject').mockRejectedValueOnce(failure)
            await expect(assets.deleteMany([assetId])).rejects.toBe(failure)
            expect(await downloadStatus(download.url)).toBe(200)
        })
        it('404를 반환하고 계정을 만들지 않는다', async () => {
            await fix.httpClient
                .post('/users')
                .body({ ...applicant, photoAssetId: assetId })
                .notFound({ expected: expectedErrors.documentNotFound(assetId) })
            await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
        })
    })
    describe('전송하지 않은 사진으로 가입하면', () => {
        let assetId: string
        beforeEach(async () => {
            assetId = (await requestRegistrationPhotoUpload(fix)).assetId
        })
        it('422를 반환하고 계정을 만들지 않는다', async () => {
            await fix.httpClient
                .post('/users')
                .body({ ...applicant, photoAssetId: assetId })
                .unprocessableEntity({
                    expected: {
                        code: 'ERR_REGISTRATION_PHOTO_INCOMPLETE',
                        message: 'Photo upload is not complete.',
                        assetId
                    }
                })
            expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeNull()
            await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
        })
    })
    describe('소유권 확정 기한이 지난 사진으로 가입하면', () => {
        let assetId: string
        beforeEach(async () => {
            await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 60 })
            const clock = vi.spyOn(DateUtil, 'now')
            clock.mockReturnValue(Temporal.Instant.from('2026-01-01T12:00:00.750Z'))
            const upload = await requestRegistrationPhotoUpload(fix)
            expect((await uploadAsset(testAssets.image.filePath, upload)).ok).toBe(true)
            assetId = upload.assetId
            clock.mockReturnValue(Temporal.Instant.from('2026-01-01T12:01:01Z'))
        })
        it('사진 ID와 만료 시각을 담은 404를 반환하고 계정을 만들지 않는다', async () => {
            await fix.httpClient
                .post('/users')
                .body({ ...applicant, photoAssetId: assetId })
                .notFound({
                    expected: {
                        code: 'ERR_ASSET_UPLOAD_EXPIRED',
                        message: 'The upload request for this asset has expired.',
                        assetId,
                        expiresAt: '2026-01-01T12:01:00.750Z'
                    }
                })
            await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
        })
    })
    describe('업로드한 사진', () => {
        let assetId: string
        async function getPhotoUrl(headers: { Authorization: string }) {
            const { body } = await fix.httpClient
                .get('/views/web/home')
                .headers(headers)
                .ok({ schema: HomeViewSchema })
            const photoUrl = ensure(body.photoUrl)
            expect(await downloadStatus(photoUrl)).toBe(200)
            return photoUrl
        }

        beforeEach(async () => {
            const upload = await requestRegistrationPhotoUpload(fix)
            expect((await uploadAsset(testAssets.image.filePath, upload)).ok).toBe(true)
            assetId = upload.assetId
        })
        describe('발급 후 새 업로드의 유효기간을 줄이면', () => {
            beforeEach(async () => {
                await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 1 })
                vi.spyOn(DateUtil, 'now').mockReturnValue(DateUtil.add({ seconds: 2 }))
                await fix.module.get(AssetsService).processDeletions()
            })
            it('기존 사진으로 가입할 수 있다', async () => {
                const { body } = await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .created({ schema: UserSchema })
                expect(body.photoAssetId).toBe(assetId)
            })
        })
        it('사진 소유권을 확정한 계정으로 로그인할 수 있다', async () => {
            const { body } = await fix.httpClient
                .post('/users')
                .body({ ...applicant, photoAssetId: assetId })
                .created({ schema: UserSchema })
            expect(body.photoAssetId).toBe(assetId)
            expect(await fix.module.get(AssetsService).findOwner(assetId)).toEqual({
                service: 'users',
                entityId: body.id
            })
            const { user } = await loginUser(fix, {
                email: applicant.email,
                password: applicant.password
            })
            expect(user).toEqual(body)
        })
        describe('대문자 사진 ID로 가입한 회원이 탈퇴하면', () => {
            let headers: { Authorization: string }
            let photoUrl: string
            beforeEach(async () => {
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId.toUpperCase() })
                    .created({ schema: UserSchema })
                const { accessToken } = await loginUser(fix, {
                    email: applicant.email,
                    password: applicant.password
                })
                headers = { Authorization: 'Bearer ' + accessToken }
                photoUrl = await getPhotoUrl(headers)
            })
            it('업로드한 사진을 삭제한다', async () => {
                await fix.httpClient.delete('/users/me').headers(headers).noContent()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })
        })
        it('같은 사진으로 동시에 가입하면 한 계정만 사진을 소유한다', async () => {
            const applicants = ['first@mail.com', 'second@mail.com'].map((email) =>
                buildCreateUserDto({ email })
            )
            const results = await Promise.all(
                applicants.map((input) =>
                    fix.httpClient
                        .post('/users')
                        .body({ ...input, photoAssetId: assetId })
                        .send()
                )
            )
            expect(results.map((result) => result.status).sort()).toEqual([201, 409])
            const created = UserSchema.parse(
                ensure(results.find((result) => result.status === 201)).body
            )
            const winner = ensure(applicants.find(({ email }) => email === created.email))
            const { user } = await loginUser(fix, {
                email: winner.email,
                password: winner.password
            })
            expect(user).toEqual(created)
            expect(await fix.module.get(AssetsService).findOwner(assetId)).toEqual({
                service: 'users',
                entityId: created.id
            })
            const other = ensure(applicants[results.findIndex((result) => result.status === 409)])
            await fix.httpClient.post('/users').body(other).created({ schema: UserSchema })
        })
        describe('다운로드 URL 발급이 실패하면', () => {
            beforeEach(() => {
                vi.spyOn(
                    fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken()),
                    'presignDownload'
                ).mockRejectedValueOnce(new Error('signing failed'))
            })
            it('사진을 첨부해 가입할 수 있고 홈 조회는 500을 반환한다', async () => {
                const { body: user } = await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .created({ schema: UserSchema })
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toEqual({
                    service: 'users',
                    entityId: user.id
                })
                const { accessToken } = await loginUser(fix, {
                    email: applicant.email,
                    password: applicant.password
                })
                await fix.httpClient
                    .get('/views/web/home')
                    .headers({ Authorization: 'Bearer ' + accessToken })
                    .internalServerError()
            })
        })
        describe('사진 소유권 작업을 Restate에 제출할 수 없으면', () => {
            beforeEach(() => {
                vi.spyOn(RestateWorkflowClient.prototype, 'submit').mockRejectedValueOnce(
                    new Error('submission failed')
                )
            })
            it('500을 반환하고 같은 신청자가 재시도할 때까지 로그인과 소유권 확정을 보류한다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .internalServerError()
                await fix.module.get(UserRegistrationService).processAssetDeletions()
                await fix.httpClient
                    .post('/users/login')
                    .body({ email: applicant.email, password: applicant.password })
                    .unauthorized()
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeNull()
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .created({ schema: UserSchema })
            })

            it('다른 사람이 같은 사진으로 가입하면 기존 대기 계정이 만료돼도 사진을 보존한다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .internalServerError()
                const { body: owner } = await fix.httpClient
                    .post('/users')
                    .body({
                        ...buildCreateUserDto({ email: 'owner@mail.com' }),
                        photoAssetId: assetId
                    })
                    .created({ schema: UserSchema })
                advancePastUploadDeadline(fix)
                await fix.module.get(UserRegistrationService).processAssetDeletions()
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toEqual({
                    service: 'users',
                    entityId: owner.id
                })
                await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
            })
        })

        it('사진 소유권 저장 응답이 유실되면 500을 반환하고 같은 신청자의 재시도로 가입을 완료한다', async () => {
            const assets = fix.module.get(AssetsService)
            const claim = assets.claim.bind(assets)
            vi.spyOn(assets, 'claim').mockImplementationOnce(async (...args) => {
                await claim(...args)
                throw new Error('lost claim response')
            })
            const input = { ...applicant, photoAssetId: assetId }
            await fix.httpClient.post('/users').body(input).internalServerError()
            const owner = ensure(await assets.findOwner(assetId))
            await fix.httpClient
                .post('/users/login')
                .body({ email: applicant.email, password: applicant.password })
                .unauthorized()

            const { body } = await fix.httpClient
                .post('/users')
                .body(input)
                .created({ schema: UserSchema })
            expect(body.id).toBe(owner.entityId)
            expect(await assets.findOwner(assetId)).toEqual(owner)
        })

        describe('사진 소유권이 확정된 뒤 계정 활성화가 중단되면', () => {
            beforeEach(async () => {
                vi.spyOn(
                    fix.module.get(UsersService),
                    'completeRegistration'
                ).mockRejectedValueOnce(new Error('interrupted before activation'))
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .internalServerError()
            })

            it('정기 작업은 가입을 완료하지 않고 동일한 신청자가 재시도하면 같은 계정을 활성화한다', async () => {
                const owner = ensure(await fix.module.get(AssetsService).findOwner(assetId))
                await fix.module.get(UserRegistrationService).processAssetDeletions()
                const credentials = { email: applicant.email, password: applicant.password }
                await fix.httpClient.post('/users/login').body(credentials).unauthorized()
                const { body } = await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId.toUpperCase() })
                    .created({ schema: UserSchema })
                expect(body.id).toBe(owner.entityId)
                expect((await loginUser(fix, credentials)).user).toEqual(body)
            })

            it('재시도할 때 비밀번호가 다르면 409를 반환하고 계정을 활성화하지 않는다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body({
                        ...applicant,
                        password: 'Different password 1!',
                        photoAssetId: assetId
                    })
                    .conflict({ expected: expectedErrors.emailAlreadyExists(applicant.email) })
                await fix.httpClient
                    .post('/users/login')
                    .body({ email: applicant.email, password: applicant.password })
                    .unauthorized()
            })

            it('같은 이메일로 다른 사진을 보내면 409를 반환하고 새 사진에는 소유자를 지정하지 않는다', async () => {
                const other = await requestRegistrationPhotoUpload(fix)
                expect((await uploadAsset(testAssets.image.filePath, other)).ok).toBe(true)
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: other.assetId })
                    .conflict({ expected: expectedErrors.emailAlreadyExists(applicant.email) })
                expect(await fix.module.get(AssetsService).findOwner(other.assetId)).toBeNull()
            })

            async function expectProfileConflict(
                changes: { name: string } | { birthDate: string }
            ) {
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, ...changes, photoAssetId: assetId })
                    .conflict({ expected: expectedErrors.emailAlreadyExists(applicant.email) })
            }

            it('재시도할 때 이름이 다르면 409를 반환한다', async () => {
                await expectProfileConflict({ name: 'another' })
            })
            it('재시도할 때 생년월일이 다르면 409를 반환한다', async () => {
                await expectProfileConflict({ birthDate: '2000-03-04' })
            })

            it('두 가입 요청이 소유권을 확정해도 먼저 활성화한 요청만 201을 반환한다', async () => {
                const users = fix.module.get(UsersService)
                const complete = users.completeRegistration.bind(users)
                const claimed = Promise.withResolvers<void>()
                const resume = Promise.withResolvers<void>()
                vi.spyOn(users, 'completeRegistration').mockImplementationOnce(async (userId) => {
                    claimed.resolve()
                    await resume.promise
                    return complete(userId)
                })
                const input = { ...applicant, photoAssetId: assetId }
                const first = fix.httpClient.post('/users').body(input).send()
                try {
                    await Promise.race([claimed.promise, first])
                    await fix.httpClient.post('/users').body(input).created({ schema: UserSchema })
                } finally {
                    resume.resolve()
                }
                const response = await first
                expect(response.status).toBe(409)
                expect(response.body).toEqual(expectedErrors.emailAlreadyExists(applicant.email))
            })

            it('기한이 지나 재시도하면 404를 반환하고 정기 작업이 대기 계정과 사진을 정리한다', async () => {
                const assets = fix.module.get(AssetsService)
                const { download } = ensure((await assets.getMany([assetId]))[0])
                advancePastUploadDeadline(fix)
                const result = await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .send()
                expect(result.status).toBe(404)
                expect(result.body).toMatchObject({ code: 'ERR_ASSET_UPLOAD_EXPIRED', assetId })
                await fix.module.get(UserRegistrationService).processAssetDeletions()
                expect(await assets.findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(download.url)).toBe(404)
                await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
            })

            it('만료된 사진의 삭제 요청을 저장하다 중단되면 다음 정리에서 다시 처리한다', async () => {
                const assets = fix.module.get(AssetsService)
                const registration = fix.module.get(UserRegistrationService)
                const failure = new Error('interrupted while scheduling deletion')
                vi.spyOn(assets, 'abandonExpiredClaim').mockRejectedValueOnce(failure)
                advancePastUploadDeadline(fix)
                await expect(registration.processAssetDeletions()).rejects.toBe(failure)
                await registration.processAssetDeletions()
                expect(await assets.findOwner(assetId)).toBeUndefined()
                await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
            })
        })
        describe('다른 계정이 사용 중인 사진으로 가입하면', () => {
            beforeEach(async () => {
                await fix.httpClient
                    .post('/users')
                    .body({
                        ...buildCreateUserDto({ email: 'first@mail.com' }),
                        photoAssetId: assetId
                    })
                    .created({ schema: UserSchema })
            })
            it('409를 반환하고 새 계정을 만들지 않는다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .conflict({
                        expected: {
                            code: 'ERR_ASSET_ALREADY_OWNED',
                            message: 'The asset already belongs to another owner.',
                            assetId
                        }
                    })
                await fix.httpClient.post('/users').body(applicant).created({ schema: UserSchema })
            })
        })
        describe('사진을 첨부해 가입하고 로그인한 뒤', () => {
            let headers: { Authorization: string }
            let otherHeaders: { Authorization: string }
            let refreshToken: string
            beforeEach(async () => {
                const other = buildCreateUserDto({ email: 'other@mail.com' })
                await fix.httpClient.post('/users').body(other).created({ schema: UserSchema })
                otherHeaders = {
                    Authorization:
                        'Bearer ' +
                        (await loginUser(fix, { email: other.email, password: other.password }))
                            .accessToken
                }
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .created({ schema: UserSchema })
                const session = await loginUser(fix, {
                    email: applicant.email,
                    password: applicant.password
                })
                headers = { Authorization: 'Bearer ' + session.accessToken }
                refreshToken = session.refreshToken
            })

            async function expectRegisteredProfile() {
                const { body } = await fix.httpClient
                    .get('/users/me')
                    .headers(headers)
                    .ok({ schema: UserSchema })
                expect(body).toMatchObject({ email: applicant.email, photoAssetId: assetId })
                return body
            }

            describe('가입 사진이 삭제되면', () => {
                beforeEach(async () => {
                    await fix.module.get(AssetsService).deleteMany([assetId])
                })
                it('본인 정보를 조회하면 200과 가입 당시의 사진 ID를 반환한다', async () => {
                    await expectRegisteredProfile()
                })
            })
            it('탈퇴를 Restate에 제출할 수 없으면 500을 반환하고 정리 작업 후에도 회원과 로그인 세션, 사진을 유지한다', async () => {
                const photoUrl = await getPhotoUrl(headers)
                vi.spyOn(RestateWorkflowClient.prototype, 'submit').mockRejectedValueOnce(
                    new Error('submission failed')
                )
                await fix.httpClient.delete('/users/me').headers(headers).internalServerError()
                await fix.module.get(UserRegistrationService).processAssetDeletions()

                const user = await expectRegisteredProfile()
                await fix.httpClient.post('/users/refresh').body({ refreshToken }).ok()
                expect
                    .soft(await fix.module.get(AssetsService).findOwner(assetId))
                    .toEqual({ service: 'users', entityId: user.id })
                expect(await downloadStatus(photoUrl)).toBe(200)
            })
            it('탈퇴 후 세션 회수에 실패하면 500을 반환하고 사진은 즉시 삭제한다', async () => {
                const photoUrl = await getPhotoUrl(headers)
                const redis = fix.module.get<RedisConnection>(
                    getRedisConnectionToken(REDIS_CONNECTION_NAME)
                )
                vi.spyOn(redis, 'smembers').mockRejectedValueOnce(new Error('redis down'))
                await fix.httpClient.delete('/users/me').headers(headers).internalServerError()
                await fix.httpClient.get('/users/me').headers(headers).notFound()
                await fix.httpClient.post('/users/refresh').body({ refreshToken }).unauthorized()
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })
            it('탈퇴 중 사진 삭제 요청의 저장이 중단되면 로그인을 차단한 상태로 작업을 재개해 204를 반환한다', async () => {
                const assets = fix.module.get(AssetsService)
                const pending = Promise.withResolvers<void>()
                const resume = Promise.withResolvers<void>()
                vi.spyOn(assets, 'requestDeletion').mockImplementationOnce(async () => {
                    pending.resolve()
                    await resume.promise
                    throw new Error('interrupted before recording photo deletion')
                })
                const withdrawal = fix.httpClient.delete('/users/me').headers(headers).noContent()
                try {
                    await Promise.race([pending.promise, withdrawal])
                    await fix.httpClient.get('/users/me').headers(headers).notFound()
                    await fix.httpClient
                        .post('/users/login')
                        .body({ email: applicant.email, password: applicant.password })
                        .unauthorized()
                    expect(await assets.isUploadComplete(assetId)).toBe(true)
                } finally {
                    resume.resolve()
                    await withdrawal
                }
                expect(await assets.findOwner(assetId)).toBeUndefined()
            })
            it('탈퇴 요청이 겹칠 때 S3 삭제가 한 번 실패하면 두 요청 모두 500을 반환하고 정리 작업이 사진을 삭제한다', async () => {
                const photoUrl = await getPhotoUrl(headers)
                const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
                vi.spyOn(storage, 'deleteObject').mockRejectedValueOnce(new Error('s3 down'))

                // 두 요청 모두 계정이 비활성화되기 전에 사진 ID를 읽도록 한다.
                const users = fix.module.get(UsersService)
                const getMany = users.getMany.bind(users)
                const accountRead = Promise.withResolvers<void>()
                const resume = Promise.withResolvers<void>()
                vi.spyOn(users, 'getMany').mockImplementationOnce(async (ids) => {
                    const accounts = await getMany(ids)
                    accountRead.resolve()
                    await resume.promise
                    return accounts
                })

                const withdraw = () =>
                    fix.httpClient.delete('/users/me').headers(headers).internalServerError()
                const first = withdraw()
                try {
                    await Promise.race([accountRead.promise, first])
                    await withdraw()
                } finally {
                    resume.resolve()
                    await first
                }

                await fix.httpClient.get('/users/me').headers(headers).notFound()
                expect(await downloadStatus(photoUrl)).toBe(200)

                await fix.module.get(UserRegistrationService).processAssetDeletions()
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })
            it('탈퇴하면 본인 계정과 사진만 삭제하고 다른 사용자는 계속 본인 정보를 조회할 수 있다', async () => {
                const photoUrl = await getPhotoUrl(headers)
                await fix.httpClient.delete('/users/me').headers(headers).noContent()
                await fix.httpClient
                    .post('/users/login')
                    .body({ email: applicant.email, password: applicant.password })
                    .unauthorized()
                await fix.httpClient.get('/users/me').headers(headers).notFound()
                const { body: other } = await fix.httpClient
                    .get('/users/me')
                    .headers(otherHeaders)
                    .ok({ schema: UserSchema })
                expect(other.email).toBe('other@mail.com')
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })
        })
        describe('소유권이 확정되기 전에 유효기간이 지난 경우', () => {
            let photoUrl: string
            beforeEach(async () => {
                const assets = fix.module.get(AssetsService)
                const { download } = ensure((await assets.getMany([assetId]))[0])
                photoUrl = download.url
                expect(await downloadStatus(photoUrl)).toBe(200)
                advancePastUploadDeadline(fix)
            })
            it('만료 정리를 실행하면 사진 파일과 자산 기록을 삭제한다', async () => {
                await fix.module.get(UserRegistrationService).processAssetDeletions()
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })

            it('정리 도중 앱을 종료해도 사진 파일과 자산 기록을 삭제한다', async () => {
                const assets = fix.module.get(AssetsService)
                const job = fix.module.get(SchedulerRegistry).getCronJob(assetDeletionJob)
                const stopping = Promise.withResolvers<void>()
                const stop = job.stop.bind(job)
                vi.spyOn(job, 'stop').mockImplementationOnce(() => {
                    const completion = stop()
                    stopping.resolve()
                    return completion
                })
                const cleanup = assets.processDeletions.bind(assets)
                // 앱 종료로 다음 실행 예약이 취소된 뒤에야 진행 중인 정리 작업이 Redis 락을 얻도록 한다.
                vi.spyOn(assets, 'processDeletions').mockImplementationOnce(() =>
                    stopping.promise.then(cleanup)
                )
                await Promise.all([job.fireOnTick(), fix.teardown()])

                fix = await createAppTestContext()
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })
        })
    })
})
