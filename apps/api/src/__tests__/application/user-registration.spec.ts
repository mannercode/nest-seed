import {
    DateUtil,
    ensure,
    getRedisConnectionToken,
    type RedisConnection,
    S3ObjectService
} from '@mannercode/nest-common'
import { SchedulerRegistry } from '@nestjs/schedule'
import { ClientSession } from 'mongodb'
import { UserRegistrationService } from '#application'
import { REDIS_CONNECTION_NAME } from '#config'
import { type CreateUserDto, UserSchema } from '#core'
import { AssetsService } from '#infrastructure'
import { WebHomeViewSchema } from '#view'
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
                .ok({ schema: WebHomeViewSchema })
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
        it('가입하면 계정과 사진 소유권을 함께 저장한다', async () => {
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
        describe('가입 트랜잭션을 커밋할 수 없으면', () => {
            beforeEach(() => {
                vi.spyOn(ClientSession.prototype, 'commitTransaction').mockRejectedValueOnce(
                    new Error('commit failed')
                )
            })
            it('500을 반환하고 계정과 사진 소유권을 함께 롤백한다', async () => {
                await fix.httpClient
                    .post('/users')
                    .body({ ...applicant, photoAssetId: assetId })
                    .internalServerError()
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
            it('탈퇴를 커밋할 수 없으면 500을 반환하고 정리 작업 후에도 회원과 로그인 세션, 사진을 유지한다', async () => {
                const photoUrl = await getPhotoUrl(headers)
                vi.spyOn(ClientSession.prototype, 'commitTransaction').mockRejectedValueOnce(
                    new Error('commit failed')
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
                expect(await fix.module.get(AssetsService).findOwner(assetId)).toBeUndefined()
                expect(await downloadStatus(photoUrl)).toBe(404)
            })
            it('탈퇴 후 S3 삭제에 실패하면 500을 반환하고 정리 작업이 남은 사진을 삭제한다', async () => {
                const photoUrl = await getPhotoUrl(headers)
                const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
                vi.spyOn(storage, 'deleteObject').mockRejectedValueOnce(new Error('s3 down'))
                await fix.httpClient.delete('/users/me').headers(headers).internalServerError()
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
