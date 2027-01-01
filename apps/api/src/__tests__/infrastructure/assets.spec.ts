import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import {
    CacheService,
    Checksum,
    MongoConnection,
    DateUtil,
    ensure,
    pickIds,
    S3ObjectService
} from '@mannercode/nest-common'
import { nullObjectId } from '@mannercode/nest-testing'
import { getVitestPoolId } from '@mannercode/tools/vitest-helpers'
import { sleep } from '@mannercode/utils'
import { HttpStatus, Logger } from '@nestjs/common'
import { Collection } from 'mongodb'
import { AppConfigService } from '#config'
import type { AssetPresignedUploadDto } from '#dtos'
import { type AssetDto, AssetsService, CreateAssetSchema } from '#infrastructure'
import {
    advancePastUploadDeadline,
    buildCreateAssetDto,
    buildClaimAssetDto,
    createAsset,
    createTestResources,
    downloadAsset,
    expectedErrors,
    failNextMongoUpdateAfterStorageDelete,
    overrideConfigGetter,
    requestRegistrationPhotoUpload,
    pauseNextMongoFindOneAndUpdate,
    pauseNextStorageDelete,
    testAssets,
    uploadAndClaimAsset,
    uploadAsset,
    uploadFile,
    workerBucket,
    workerDatabase,
    type TestAsset,
    type AppTestContext,
    createAppTestContext
} from '#test-helpers'

type UploadedFile = Awaited<ReturnType<typeof uploadFile>>

it('Vitest 풀 번호가 같아도 Stryker 워커는 자기 DB와 버킷만 정리 대상으로 선택한다', () => {
    const worker = createTestResources('1')
    const other = createTestResources('10')
    const vitest = createTestResources(undefined)
    const { databasePattern, bucketPattern } = worker.cleanup

    expect(worker.workerDatabase.name('1')).toMatch(databasePattern)
    expect(worker.workerBucket.name('1')).toMatch(bucketPattern)
    expect(other.workerDatabase.name('1')).not.toMatch(databasePattern)
    expect(other.workerBucket.name('1')).not.toMatch(bucketPattern)
    expect(vitest.workerDatabase.name('1')).not.toMatch(databasePattern)
    expect(vitest.workerBucket.name('1')).not.toMatch(bucketPattern)
})

describe('AssetsService', () => {
    let fix: AppTestContext
    let teardown: AppTestContext['teardown'] | undefined
    let assetsService: AssetsService
    const file = testAssets.small

    beforeEach(async () => {
        teardown = undefined

        fix = await createAppTestContext()
        teardown = fix.teardown
        assetsService = fix.module.get(AssetsService)
    })
    afterEach(() => teardown?.())

    describe('두 파일 중 하나만 S3에서 삭제하지 못했으면', () => {
        let files: UploadedFile[]
        let ids: string[]
        let storage: S3ObjectService
        beforeEach(async () => {
            files = await Promise.all([uploadFile(fix, file), uploadFile(fix, file)])
            ids = files.map(({ assetId }) => assetId)
            await Promise.all(ids.map((id) => assetsService.claim(id, buildClaimAssetDto())))
            storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            const failedKey = ensure(files[0]).key
            const failure = new Error('one S3 delete failed')
            const deleteObject = storage.deleteObject.bind(storage)
            using deletion = vi.spyOn(storage, 'deleteObject')
            deletion.mockImplementation(async (key) => {
                if (key === failedKey) throw failure
                return deleteObject(key)
            })
            await expect(assetsService.deleteMany(ids)).rejects.toBe(failure)
            await expect(assetsService.getMany(ids)).resolves.toHaveLength(2)
            await expect(storage.isUploadComplete({ key: ensure(files[0]).key })).resolves.toBe(
                true
            )
            await expect(storage.isUploadComplete({ key: ensure(files[1]).key })).resolves.toBe(
                false
            )
        })
        it('S3에 파일이 남아 있어도 업로드 완료 여부를 조회하면 문서 없음 예외를 던진다', async () => {
            const { assetId } = ensure(files[0])
            await expect(assetsService.isUploadComplete(assetId)).rejects.toMatchObject({
                status: HttpStatus.NOT_FOUND,
                response: expectedErrors.documentNotFound(assetId)
            })
        })
        it('같은 삭제를 재요청하면 남은 파일과 두 자산 기록을 모두 제거한다', async () => {
            await assetsService.deleteMany(ids)
            await expect(assetsService.findMany(ids)).resolves.toEqual([])
            for (const { key } of files) {
                await expect(storage.isUploadComplete({ key })).resolves.toBe(false)
            }
        })
    })

    describe('파일 삭제 후 자산 DB 삭제가 한 번 실패했으면', () => {
        let uploaded: UploadedFile
        beforeEach(async () => {
            uploaded = await uploadFile(fix, file)
            await assetsService.claim(uploaded.assetId, buildClaimAssetDto())
            const failure = failNextMongoUpdateAfterStorageDelete(fix)
            await expect(assetsService.deleteMany([uploaded.assetId])).rejects.toBe(failure)
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
            await expect(assetsService.getMany([uploaded.assetId])).resolves.toHaveLength(1)
        })
        it('다시 삭제하면 남은 DB 기록을 제거한다', async () => {
            await assetsService.deleteMany([uploaded.assetId])
            await expect(assetsService.findMany([uploaded.assetId])).resolves.toEqual([])
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
        })
    })

    describe('만료 정리가 S3 삭제에서 한 번 실패했으면', () => {
        let uploaded: UploadedFile
        let owned: AssetDto
        beforeEach(async () => {
            uploaded = await uploadFile(fix, file)
            owned = await uploadAndClaimAsset(fix, file)
            advancePastUploadDeadline(fix)
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            vi.spyOn(storage, 'deleteObject').mockRejectedValueOnce(
                new Error('cleanup interrupted')
            )
            await expect(assetsService.processDeletions()).rejects.toThrow('cleanup interrupted')
            await expect(assetsService.getMany([uploaded.assetId])).resolves.toHaveLength(1)
        })
        it('정리를 재실행하면 미확정 파일만 삭제하고 소유권이 있는 파일은 보존한다', async () => {
            await assetsService.processDeletions()
            await expect(assetsService.findMany([uploaded.assetId])).resolves.toEqual([])
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
            await expect(assetsService.isUploadComplete(owned.id)).resolves.toBe(true)
            await expect(assetsService.findOwner(owned.id)).resolves.toEqual(owned.owner)
        })
    })

    describe('파일 삭제 후 DB 기록을 지우기 전에 앱을 재시작하면', () => {
        let uploaded: UploadedFile
        let owned: AssetDto
        beforeEach(async () => {
            uploaded = await uploadFile(fix, file)
            owned = await uploadAndClaimAsset(fix, file)
            advancePastUploadDeadline(fix)
            const failure = failNextMongoUpdateAfterStorageDelete(fix)
            await expect(assetsService.processDeletions()).rejects.toBe(failure)
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
            await expect(assetsService.getMany([uploaded.assetId])).resolves.toHaveLength(1)

            await fix.teardown()
            teardown = undefined
            fix = await createAppTestContext()
            teardown = fix.teardown
            assetsService = fix.module.get(AssetsService)
        })
        it('정리 작업이 남은 삭제 요청을 처리하고 완료된 파일을 보존한다', async () => {
            await assetsService.processDeletions()
            await expect(assetsService.findOwner(uploaded.assetId)).resolves.toBeUndefined()
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
            await expect(assetsService.isUploadComplete(owned.id)).resolves.toBe(true)
        })
    })

    describe('기한 안에 소유자 등록을 요청했지만 DB에 저장하기 전에 기한이 지나 정리가 시작되면', () => {
        let uploaded: UploadedFile
        let ownerGate: ReturnType<typeof pauseNextMongoFindOneAndUpdate> | undefined
        let storageGate: ReturnType<typeof pauseNextStorageDelete> | undefined
        let completion: Promise<PromiseSettledResult<void>> | undefined
        let cleanup: Promise<void> | undefined
        beforeEach(async () => {
            ownerGate = undefined
            storageGate = undefined
            completion = undefined
            cleanup = undefined
            uploaded = await uploadFile(fix, file)
            ownerGate = pauseNextMongoFindOneAndUpdate()
            completion = Promise.allSettled([
                assetsService.claim(uploaded.assetId, buildClaimAssetDto())
            ]).then((results) => ensure(results[0]))
            await ownerGate.started
            advancePastUploadDeadline(fix)
            storageGate = pauseNextStorageDelete(fix)
            cleanup = assetsService.processDeletions()
            await storageGate.started
        })
        afterEach(async () => {
            ownerGate?.release()
            storageGate?.release()
            await Promise.all([completion, cleanup])
        })
        it('소유권 부여를 재개하면 문서 없음 예외를 던지고 정리는 파일과 자산을 제거한다', async () => {
            ensure(ownerGate).release()
            expect(await ensure(completion)).toMatchObject({
                status: 'rejected',
                reason: {
                    status: HttpStatus.NOT_FOUND,
                    response: expectedErrors.documentNotFound(uploaded.assetId)
                }
            })
            ensure(storageGate).release()
            await cleanup
            await expect(assetsService.findOwner(uploaded.assetId)).resolves.toBeUndefined()
            const storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
        })
    })

    describe('만료된 업로드와 완료된 파일이 함께 있는 상태에서', () => {
        let uploaded: UploadedFile
        let owned: AssetDto
        let gate: ReturnType<typeof pauseNextStorageDelete> | undefined
        let cleanup: Promise<void> | undefined
        let storage: S3ObjectService
        async function startCleanupUntilDelete() {
            cleanup = assetsService.processDeletions()
            await ensure(gate).started
        }

        beforeEach(async () => {
            gate = undefined
            cleanup = undefined
            uploaded = await uploadFile(fix, file)
            owned = await uploadAndClaimAsset(fix, file)
            advancePastUploadDeadline(fix)
            storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            gate = pauseNextStorageDelete(fix)
        })
        afterEach(async () => {
            gate?.release()
            await cleanup
        })
        describe('첫 정리가 락을 보유한 채 파일 삭제를 기다리는 동안', () => {
            beforeEach(startCleanupUntilDelete)
            it('다른 정리가 끝나도 첫 정리가 재개될 때까지 파일과 기록이 남는다', async () => {
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(true)
                await expect(assetsService.findOwner(uploaded.assetId)).resolves.toBeNull()
                ensure(gate).release()
                await cleanup
                await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
                await expect(assetsService.findOwner(uploaded.assetId)).resolves.toBeUndefined()
                await expect(assetsService.isUploadComplete(owned.id)).resolves.toBe(true)
            })
        })

        describe('첫 번째 정리가 파일 삭제를 기다리는 동안 락이 만료되면', () => {
            beforeEach(async () => {
                const ttlMs = 1
                const cache = fix.module.get<CacheService>(CacheService.getInjectionToken('assets'))
                const withLock = cache.withLock.bind(cache)
                using lock = vi.spyOn(cache, 'withLock')
                lock.mockImplementationOnce((key, _ttl, work) => withLock(key, ttlMs, work))
                await startCleanupUntilDelete()
                await sleep(ttlMs)
            })
            it('두 번째 정리가 먼저 만료 파일과 기록을 제거하고 두 정리 모두 완료 파일을 보존한다', async () => {
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
                await expect(assetsService.findOwner(uploaded.assetId)).resolves.toBeUndefined()
                ensure(gate).release()
                await cleanup
                await expect(storage.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
                await expect(assetsService.findOwner(uploaded.assetId)).resolves.toBeUndefined()
                await expect(assetsService.isUploadComplete(owned.id)).resolves.toBe(true)
            })
        })
    })

    describe('파일 삭제 후 같은 키에 업로드가 완료되면', () => {
        const uploadExpiresInSec = 60
        let upload: AssetPresignedUploadDto
        let key: string
        let signedExpiresAt: Temporal.Instant
        let storage: S3ObjectService

        beforeEach(async () => {
            storage = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
            await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec })
            const createdAt = DateUtil.add({ seconds: -5 })
            vi.spyOn(DateUtil, 'now').mockReturnValue(createdAt)
            upload = await createAsset(fix, file)
            key = ensure(upload.fields.key)
            const policy = JSON.parse(
                Buffer.from(ensure(upload.fields.Policy), 'base64').toString()
            )
            signedExpiresAt = Temporal.Instant.from(policy.expiration)
            expect((await uploadAsset(file.filePath, upload)).ok).toBe(true)
            await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 0 })
        })

        describe('삭제 유예기간이 서명보다 먼저 끝나면', () => {
            beforeEach(async () => {
                await assetsService.claim(upload.assetId, buildClaimAssetDto())
                await assetsService.deleteMany([upload.assetId])
                await expect(storage.isUploadComplete({ key })).resolves.toBe(false)
                vi.mocked(DateUtil.now).mockReturnValue(upload.expiresAt)
                await assetsService.processDeletions()
                expect((await uploadAsset(file.filePath, upload)).ok).toBe(true)
            })
            it('서명이 만료될 때까지 파일을 보존한 뒤 삭제하고 정리를 마친다', async () => {
                vi.mocked(DateUtil.now).mockReturnValue(
                    signedExpiresAt.subtract({ milliseconds: 1 })
                )
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key })).resolves.toBe(true)
                vi.mocked(DateUtil.now).mockReturnValue(signedExpiresAt)
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key })).resolves.toBe(false)
                vi.spyOn(storage, 'deleteObject').mockRejectedValue(
                    new Error('S3 delete unavailable')
                )
                await expect(assetsService.processDeletions()).resolves.toBeUndefined()
            })
        })

        describe('서명이 만료된 뒤 첫 정리가 파일을 지우면', () => {
            let cleanupAt: Temporal.Instant
            beforeEach(async () => {
                const deletedAt = signedExpiresAt.add({ seconds: 1 })
                vi.mocked(DateUtil.now).mockReturnValue(deletedAt)
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key })).resolves.toBe(false)
                expect((await uploadAsset(file.filePath, upload)).ok).toBe(true)

                cleanupAt = deletedAt.add({ seconds: uploadExpiresInSec })
            })
            it('늦게 올라온 파일을 발급 당시 유효기간만큼 보존한 뒤 삭제한다', async () => {
                vi.mocked(DateUtil.now).mockReturnValue(cleanupAt.subtract({ milliseconds: 1 }))
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key })).resolves.toBe(true)
                vi.mocked(DateUtil.now).mockReturnValue(cleanupAt)
                await assetsService.processDeletions()
                await expect(storage.isUploadComplete({ key })).resolves.toBe(false)
            })
        })
    })

    describe('POST /users/photo-upload', () => {
        const assets = () => fix.module.get(MongoConnection).db.collection('assets')
        describe('허용된 이미지를 요청하면', () => {
            it('소유자가 없는 자산 하나를 저장하고 업로드 요청을 반환한다', async () => {
                const before = await assets().countDocuments()
                const upload = await requestRegistrationPhotoUpload(fix)
                await expect(assetsService.findOwner(upload.assetId)).resolves.toBeNull()
                expect(await assets().countDocuments()).toBe(before + 1)
            })
        })
        it('발급받은 주소로 사진을 올리면 현재 워커의 DB에서 자산을, 버킷에서 파일을 조회할 수 있다', async () => {
            const poolId = getVitestPoolId()
            const bucket = workerBucket.name(poolId)
            const { mongo, s3 } = fix.module.get(AppConfigService)
            expect(mongo.dbName).toBe(workerDatabase.name(poolId))
            expect(fix.module.get(MongoConnection).db.databaseName).toBe(mongo.dbName)
            expect(s3.bucket).toBe(bucket)
            expect(s3.forcePathStyle).toBe(workerBucket.forcePathStyle)

            const upload = await requestRegistrationPhotoUpload(fix)
            expect((await uploadAsset(testAssets.image.filePath, upload)).ok).toBe(true)
            await expect(assetsService.findOwner(upload.assetId)).resolves.toBeNull()

            const client = new S3Client(s3)
            try {
                const stored = await client.send(
                    new HeadObjectCommand({ Bucket: bucket, Key: ensure(upload.fields.key) })
                )
                expect(stored.ContentLength).toBe(testAssets.image.size)
            } finally {
                client.destroy()
            }
        })
        async function expectRejectedPhoto(metadata: { mimeType: string } | { size: number }) {
            const before = await assets().countDocuments()
            await fix.httpClient
                .post('/users/photo-upload')
                .body({ ...buildCreateAssetDto(), ...metadata })
                .badRequest()
            expect(await assets().countDocuments()).toBe(before)
        }
        it('이미지가 아니면 400을 반환하고 자산을 저장하지 않는다', async () => {
            await expectRejectedPhoto({ mimeType: 'text/plain' })
        })
        it('사진이 5 MiB보다 크면 400을 반환하고 자산을 저장하지 않는다', async () => {
            await expectRejectedPhoto({ size: 5 * 1024 * 1024 + 1 })
        })
    })

    describe('create', () => {
        it('일반 텍스트 파일의 메타데이터로 업로드 요청을 발급한다', async () => {
            const createDto = CreateAssetSchema.parse(buildCreateAssetDto(file))
            const uploadRequest = await assetsService.create(createDto)

            expect(uploadRequest).toEqual({
                assetId: expect.any(String),
                expiresAt: expect.any(Temporal.Instant),
                fields: expect.any(Object),
                method: 'POST',
                url: expect.any(String)
            })

            expect(uploadRequest.fields).toEqual(
                expect.objectContaining({
                    'Content-Type': createDto.mimeType,
                    key: uploadRequest.assetId
                })
            )
        })

        describe('업로드할 파일의 체크섬이 발급 시 지정한 값과 다르면', () => {
            let uploadRequest: AssetPresignedUploadDto
            let form: FormData
            beforeEach(async () => {
                const createDto = buildCreateAssetDto(file)
                uploadRequest = await assetsService.create(createDto)

                // size 검증(content-length-range)에 걸리지 않도록 길이는 같고 내용만 다른 본문을 쓴다.
                const tampered = Buffer.alloc(createDto.size, 'x')
                form = new FormData()
                Object.entries(uploadRequest.fields).forEach(([key, value]) => {
                    form.append(key, value)
                })
                form.append('file', new Blob([tampered], { type: createDto.mimeType }), 'tampered')
            })
            it('업로드하면 400과 체크섬 불일치 사유를 반환한다', async () => {
                const uploadRes = await fetch(uploadRequest.url, { body: form, method: 'POST' })
                expect(uploadRes.status).toBe(400)
                expect(await uploadRes.text()).toContain('<Code>BadDigest</Code>')
            })
        })

        describe('S3 업로드 정책이 만료되었으면', () => {
            let uploadRequest: AssetPresignedUploadDto

            beforeEach(async () => {
                await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 1 })
                using signingClock = vi.spyOn(Date, 'now')
                signingClock.mockReturnValue(Date.now() - 2_000)
                uploadRequest = await assetsService.create(buildCreateAssetDto(file))
            })

            it('업로드하면 403과 정책 만료 사유를 반환한다', async () => {
                const uploadRes = await uploadAsset(file.filePath, uploadRequest)
                expect(uploadRes.status).toBe(403)
                expect(await uploadRes.text()).toContain('Policy expired')
            })
        })
    })

    describe('isUploadComplete', () => {
        it('두 에셋 중 S3에 업로드한 에셋에만 true를 반환한다', async () => {
            const uploaded = await uploadFile(fix, file)
            const pending = await createAsset(fix, file)

            await expect(assetsService.isUploadComplete(uploaded.assetId)).resolves.toBe(true)
            await expect(assetsService.isUploadComplete(pending.assetId)).resolves.toBe(false)
        })
    })

    describe('claim', () => {
        describe('업로드한 파일에 소유자가 없으면', () => {
            let assetId: string

            beforeEach(async () => {
                assetId = (await uploadFile(fix, file)).assetId
                await expect(assetsService.findOwner(assetId)).resolves.toBeNull()
            })

            it('완료 처리 시 지정한 소유자를 등록한다', async () => {
                const claimDto = buildClaimAssetDto({ entityId: 'new-owner' })

                await assetsService.claim(assetId, claimDto)

                await expect(assetsService.findOwner(assetId)).resolves.toEqual(claimDto.owner)
            })
            it('소유자 ID가 비어 있으면 검증 예외를 던지고 이후 정상 소유자를 등록할 수 있다', async () => {
                const invalid = buildClaimAssetDto({ entityId: '' })
                await expect(assetsService.claim(assetId, invalid)).rejects.toMatchObject({
                    issues: [{ path: ['owner', 'entityId'] }]
                })
                const valid = buildClaimAssetDto()
                await assetsService.claim(assetId, valid)
                expect(await assetsService.findOwner(assetId)).toEqual(valid.owner)
            })
        })

        describe('발급한 업로드가 만료된 뒤 새 업로드의 유효기간을 늘리면', () => {
            let assetId: string

            beforeEach(async () => {
                await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 60 })
                const createdAsset = await assetsService.create(buildCreateAssetDto(file))
                assetId = createdAsset.assetId
                advancePastUploadDeadline(fix)
                await overrideConfigGetter(fix.module, 'asset', { uploadExpiresInSec: 3600 })
            })

            it('404 예외를 던지고 남은 기록은 만료 정리로 삭제한다', async () => {
                const claimDto = buildClaimAssetDto()
                await expect(assetsService.claim(assetId, claimDto)).rejects.toMatchObject({
                    status: HttpStatus.NOT_FOUND
                })
                await expect(assetsService.getMany([assetId])).resolves.toMatchObject([
                    { id: assetId, owner: null }
                ])
                await assetsService.processDeletions()
                await expect(assetsService.getMany([assetId])).rejects.toMatchObject({
                    status: HttpStatus.NOT_FOUND
                })
            })
        })

        describe('소유자가 확정된 에셋의 업로드 기한이 지났으면', () => {
            let assetId: string
            let claimDto: ReturnType<typeof buildClaimAssetDto>
            beforeEach(async () => {
                assetId = (await uploadFile(fix, file)).assetId
                claimDto = buildClaimAssetDto()
                await assetsService.claim(assetId, claimDto)
                advancePastUploadDeadline(fix)
            })
            it('같은 소유자로 완료 처리를 재요청해도 소유권을 유지하고 만료 정리에서 파일을 보존한다', async () => {
                await assetsService.claim(assetId, claimDto)
                expect(await assetsService.findOwner(assetId)).toEqual(claimDto.owner)
                await assetsService.processDeletions()
                await expect(assetsService.isUploadComplete(assetId)).resolves.toBe(true)
            })
        })

        describe('소유권이 확정된 자산', () => {
            let assetId: string
            let original: ReturnType<typeof buildClaimAssetDto>
            beforeEach(async () => {
                assetId = (await uploadFile(fix, file)).assetId
                original = buildClaimAssetDto()
                await assetsService.claim(assetId, original)
            })
            async function expectClaimConflict(other: typeof original) {
                await expect(assetsService.claim(assetId, other)).rejects.toMatchObject({
                    status: HttpStatus.CONFLICT
                })
                await expect(assetsService.findOwner(assetId)).resolves.toEqual(original.owner)
                await expect(assetsService.isUploadComplete(assetId)).resolves.toBe(true)
            }
            it('엔티티 ID만 다르면 409 예외를 던지고 기존 소유권과 파일을 유지한다', async () => {
                await expectClaimConflict(buildClaimAssetDto({ entityId: nullObjectId }))
            })
            it('서비스만 다르면 409 예외를 던지고 기존 소유권과 파일을 유지한다', async () => {
                await expectClaimConflict(buildClaimAssetDto({ service: 'other-service' }))
            })
            it('서비스명이 공백뿐이면 검증 예외를 던지고 기존 소유권을 유지한다', async () => {
                const invalid = buildClaimAssetDto({ service: ' \t ' })
                await expect(assetsService.claim(assetId, invalid)).rejects.toMatchObject({
                    issues: [{ path: ['owner', 'service'] }]
                })
                expect(await assetsService.findOwner(assetId)).toEqual(original.owner)
            })
        })

        describe('ID에 해당하는 에셋이 없으면', () => {
            let assetId: Parameters<typeof assetsService.claim>[0]
            beforeEach(() => {
                assetId = nullObjectId
            })
            it('404 예외를 던진다', async () => {
                await expect(
                    assetsService.claim(assetId, buildClaimAssetDto())
                ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND })
            })
        })
    })

    describe('findMany, getMany', () => {
        describe('서로 다른 파일을 업로드했으면', () => {
            let assets: { id: string; source: TestAsset }[]

            beforeEach(async () => {
                assets = await Promise.all(
                    [testAssets.small, testAssets.json].map(async (source) => {
                        const { assetId } = await uploadFile(fix, source)
                        await assetsService.claim(assetId, buildClaimAssetDto())
                        return { id: assetId, source }
                    })
                )
            })

            it('findMany는 요청한 ID 중 존재하는 파일의 다운로드 정보만 반환한다', async () => {
                const { id, source } = ensure(assets[1])
                const found = await assetsService.findMany([nullObjectId, id])

                expect(pickIds(found)).toEqual([id])
                const buffer = await downloadAsset(ensure(found[0]))
                expect(Checksum.fromBuffer(buffer)).toEqual(source.checksum)
            })

            it('getMany는 각 파일의 정보와 원본을 내려받을 수 있는 URL을 반환한다', async () => {
                const fetchedAssets = await assetsService.getMany(pickIds(assets))

                expect(fetchedAssets).toHaveLength(assets.length)
                for (const { id, source } of assets) {
                    const asset = ensure(fetchedAssets.find((item) => item.id === id))
                    expect(asset).toEqual({
                        ...buildCreateAssetDto(source),
                        id,
                        owner: buildClaimAssetDto().owner,
                        download: {
                            expiresAt: expect.any(Temporal.Instant),
                            url: expect.any(String)
                        }
                    })
                    expect(Checksum.fromBuffer(await downloadAsset(asset))).toEqual(source.checksum)
                }
            })
        })

        describe('ID에 해당하는 에셋이 없으면', () => {
            let assetIds: Parameters<typeof assetsService.getMany>[0]
            beforeEach(() => {
                assetIds = [nullObjectId]
            })
            it('getMany는 404 예외를 던진다', async () => {
                await expect(assetsService.getMany(assetIds)).rejects.toMatchObject({
                    status: HttpStatus.NOT_FOUND
                })
            })
        })
    })

    describe('deleteMany', () => {
        describe('완료 처리된 에셋이 있는 상태에서', () => {
            let assets: [AssetDto, AssetDto, AssetDto]

            beforeEach(async () => {
                assets = await Promise.all([
                    uploadAndClaimAsset(fix, file),
                    uploadAndClaimAsset(fix, file),
                    uploadAndClaimAsset(fix, file)
                ])
            })

            it('저장 기록과 파일을 함께 삭제한다', async () => {
                await expect(assetsService.deleteMany(pickIds(assets))).resolves.toBeUndefined()

                for (const asset of assets) {
                    await expect(assetsService.getMany([asset.id])).rejects.toMatchObject({
                        status: HttpStatus.NOT_FOUND
                    })
                    const response = await fetch(asset.download.url)
                    expect(response.status).toBe(404)
                }
            })

            describe('존재하지 않는 에셋의 ID가 삭제 목록에 섞여 있으면', () => {
                it('목록에 있는 두 에셋의 기록과 파일만 삭제한다', async () => {
                    const [first, second, remaining] = assets

                    await assetsService.deleteMany([first.id, nullObjectId, second.id])

                    for (const asset of [first, second]) {
                        await expect(assetsService.findOwner(asset.id)).resolves.toBeUndefined()
                        expect((await fetch(asset.download.url)).status).toBe(404)
                    }
                    await expect(assetsService.findOwner(remaining.id)).resolves.toEqual(
                        remaining.owner
                    )
                    await expect(assetsService.isUploadComplete(remaining.id)).resolves.toBe(true)
                    expect(Checksum.fromBuffer(await downloadAsset(remaining))).toEqual(
                        file.checksum
                    )
                })
            })

            describe('세 파일 중 두 파일의 S3 삭제가 실패하면', () => {
                const firstError = new Error('first deletion failed')
                const secondError = 'second deletion failed'
                let assetIds: string[]
                beforeEach(() => {
                    assetIds = pickIds(assets)
                    const storage = fix.module.get<S3ObjectService>(
                        S3ObjectService.getInjectionToken()
                    )
                    vi.spyOn(storage, 'deleteObject')
                        .mockRejectedValueOnce(firstError)
                        .mockRejectedValueOnce(secondError)
                })
                it('실패 건수와 원인을 기록하고 재시도할 에셋을 남긴 채 두 오류를 함께 던진다', async () => {
                    using warning = vi.spyOn(Logger.prototype, 'warn')
                    await expect(assetsService.deleteMany(assetIds)).rejects.toMatchObject({
                        name: 'AggregateError',
                        message: 'Failed to delete S3 objects',
                        errors: [firstError, secondError]
                    })
                    expect(warning).toHaveBeenCalledWith(
                        'partial S3 delete failure; DB rows retained for retry',
                        {
                            failedCount: 2,
                            totalCount: 3,
                            reasons: [firstError.message, secondError]
                        }
                    )
                    await expect(assetsService.getMany(assetIds)).resolves.toHaveLength(3)
                })
            })
        })

        it('삭제할 ID가 없으면 DB 쓰기 장애가 있어도 오류 없이 끝난다', async () => {
            vi.spyOn(Collection.prototype, 'updateMany').mockRejectedValueOnce(
                new Error('database unavailable')
            )
            await expect(assetsService.deleteMany([])).resolves.toBeUndefined()
        })

        describe('에셋의 S3 객체를 삭제하는 중 오류가 발생하면', () => {
            let asset: AssetDto
            beforeEach(async () => {
                asset = await uploadAndClaimAsset(fix, file)
                const s3Service = fix.module.get<S3ObjectService>(
                    S3ObjectService.getInjectionToken()
                )
                vi.spyOn(s3Service, 'deleteObject').mockRejectedValueOnce(new Error('s3 down'))
            })
            it('S3 오류를 던지고 기존 파일은 계속 내려받을 수 있다', async () => {
                await expect(assetsService.deleteMany([asset.id])).rejects.toThrow('s3 down')
                const [remaining] = await assetsService.getMany([asset.id])
                expect(Checksum.fromBuffer(await downloadAsset(ensure(remaining)))).toEqual(
                    file.checksum
                )
            })
        })
    })

    describe('processDeletions', () => {
        describe('미완료 에셋의 업로드 기한이 남아 있으면', () => {
            it('에셋을 유지한다', async () => {
                const { assetId } = await createAsset(fix, file)
                await assetsService.processDeletions()

                await expect(assetsService.getMany([assetId])).resolves.toHaveLength(1)
            })
        })

        describe('미완료 에셋과 완료된 에셋의 업로드 기한이 지났으면', () => {
            it('미완료 에셋만 삭제하고 완료된 에셋의 소유권과 파일을 유지한다', async () => {
                const pending = await createAsset(fix, file)
                const claimed = await uploadAndClaimAsset(fix, file)
                advancePastUploadDeadline(fix)

                await assetsService.processDeletions()

                await expect(assetsService.getMany([pending.assetId])).rejects.toMatchObject({
                    status: HttpStatus.NOT_FOUND
                })
                await expect(assetsService.findOwner(claimed.id)).resolves.toEqual(claimed.owner)
                await expect(assetsService.isUploadComplete(claimed.id)).resolves.toBe(true)
            })
        })

        describe('S3 업로드 후 완료 처리 전에 기한이 지난 에셋이 존재하면', () => {
            let uploaded: UploadedFile
            let s3Service: S3ObjectService
            beforeEach(async () => {
                uploaded = await uploadFile(fix, file)
                advancePastUploadDeadline(fix)
                await expect(
                    assetsService.claim(uploaded.assetId, buildClaimAssetDto())
                ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND })
                s3Service = fix.module.get<S3ObjectService>(S3ObjectService.getInjectionToken())
                await expect(s3Service.isUploadComplete({ key: uploaded.key })).resolves.toBe(true)
            })
            it('S3 객체와 DB 기록을 모두 삭제한다', async () => {
                await assetsService.processDeletions()
                await expect(s3Service.isUploadComplete({ key: uploaded.key })).resolves.toBe(false)
                await expect(assetsService.getMany([uploaded.assetId])).rejects.toMatchObject({
                    status: HttpStatus.NOT_FOUND
                })
            })
        })
    })
})
