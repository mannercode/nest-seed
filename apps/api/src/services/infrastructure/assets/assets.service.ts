import {
    CacheService,
    DateUtil,
    InjectCache,
    InjectS3Object,
    mapDocToDto,
    pickIds,
    S3ObjectService,
    MongoErrors
} from '@mannercode/nest-common'
import { getByPath } from '@mannercode/utils'
import { metrics } from '@opentelemetry/api'
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { AppConfigService } from '#config'
import type { AssetPresignedUploadDto } from '#dtos'
import { AssetsRepository } from './assets.repository.js'
import {
    CreateAssetDto,
    ClaimAssetSchema,
    type ClaimAssetDto,
    type AssetOwnerDto,
    AssetDto,
    AssetSchema
} from './dtos/index.js'
import { AssetErrors } from './errors.js'
import { Asset } from './models/index.js'

const DELETION_LOCK_KEY = 'process-asset-deletions'
// 락이 만료되면 두 정리 작업이 겹칠 수 있다.
// 삭제 상태를 기록하고 같은 파일을 여러 번 삭제해도 결과가 같도록 한다.
const DELETION_LOCK_TTL_MS = 5 * 60 * 1000

@Injectable()
export class AssetsService {
    private readonly meter = metrics.getMeter('nest.assets')
    private readonly cronTime = this.meter.createHistogram('nest.cron.duration', { unit: 's' })
    private readonly lastSuccess = this.meter.createGauge('nest.cron.last_success')
    private readonly failures = this.meter.createCounter('nest.cron.failures')
    private readonly deleteFailures = this.meter.createCounter('nest.assets.delete.failures')
    private readonly logger = new Logger(AssetsService.name)

    constructor(
        private readonly repository: AssetsRepository,
        @InjectS3Object() private readonly s3Service: S3ObjectService,
        @InjectCache('assets') private readonly cache: CacheService,
        private readonly config: AppConfigService
    ) {}

    async processDeletions() {
        // 모든 복제본이 실행하므로 한 복제본만 작업하도록 분산 락을 쓴다.
        await this.cache.withLock(DELETION_LOCK_KEY, DELETION_LOCK_TTL_MS, async () => {
            const attributes = { 'job.name': DELETION_LOCK_KEY }
            const start = performance.now()
            try {
                const now = DateUtil.now()
                await this.repository.requestExpiredDeletion(now)
                const pendingDeletions = await this.repository.findPendingDeletion(now)

                if (0 < pendingDeletions.length) {
                    const assetIds = pickIds(pendingDeletions)
                    await this.deleteStoredAssets(assetIds)
                    // 서명이 만료되기 전에 시작한 업로드가 파일을 지운 뒤에 끝날 수 있다.
                    // 첫 삭제 후에도 발급 당시 유효기간만큼 기다린다.
                    await this.repository.markStorageCleaned(assetIds, now)
                }
                this.lastSuccess.record(Date.now() / 1000, attributes)
            } catch (error) {
                this.failures.add(1, attributes)
                throw error
            } finally {
                this.cronTime.record((performance.now() - start) / 1000, attributes)
            }
        })
    }

    async create(createDto: CreateAssetDto): Promise<AssetPresignedUploadDto> {
        const asset = this.repository.newAsset(createDto)

        const { checksum, mimeType, size } = createDto
        const expiresInSec = this.config.asset.uploadExpiresInSec

        // 업로드 조건에 체크섬을 넣는다. S3는 파일의 체크섬이 미리 지정한 값과 다르면 업로드를 거부한다.
        const presigned = await this.s3Service.presignUploadPost({
            checksum,
            contentType: mimeType,
            expiresInSec,
            key: asset.id,
            maxContentLength: size,
            minContentLength: size
        })

        const claimExpiresAt = DateUtil.add({ base: asset.createdAt, seconds: expiresInSec })
        await this.repository.create(asset, claimExpiresAt, presigned.expiresAt)
        return {
            assetId: asset.id,
            expiresAt: DateUtil.earliest([presigned.expiresAt, claimExpiresAt]),
            fields: presigned.fields,
            method: 'POST' as const,
            url: presigned.url
        }
    }

    async deleteMany(assetIds: string[]): Promise<void> {
        if (assetIds.length === 0) return

        const deleteFiles = await this.requestDeletion(assetIds)
        await deleteFiles()
    }

    /** 요청을 먼저 저장한다. 반환된 함수를 실행하다 중단되면 정기 작업이 파일을 삭제한다. */
    async requestDeletion(assetIds: string[]) {
        const storedIds = await this.repository.requestDeletion(assetIds)
        return () => this.deleteStoredAssets(storedIds)
    }

    private async deleteStoredAssets(assetIds: string[]): Promise<void> {
        const results = await Promise.allSettled(
            assetIds.map((assetId) => this.s3Service.deleteObject(assetId))
        )
        const errors: unknown[] = results
            .filter((r) => r.status === 'rejected')
            .map((r) => r.reason)
        if (errors.length > 0) {
            this.deleteFailures.add(errors.length)
            this.logger.warn('partial S3 delete failure; DB rows retained for retry', {
                failedCount: errors.length,
                reasons: errors.map((error) => getByPath(error, 'message', String(error))),
                totalCount: assetIds.length
            })
            if (errors.length === 1) throw errors[0]
            throw new AggregateError(errors, 'Failed to delete S3 objects')
        }

        await this.repository.markDeleted(assetIds)
    }

    async claim(assetId: string, input: ClaimAssetDto): Promise<void> {
        const { owner } = ClaimAssetSchema.parse(input)
        // 만료 확인과 소유권 부여를 나누면 그사이 정리 작업이 S3 객체를 지울 수 있다.
        const updatedAsset = await this.repository.assignOwner(assetId, owner, DateUtil.now())

        if (!updatedAsset) {
            const asset = await this.repository.getById(assetId)
            if (asset.deletionRequestedAt) {
                throw new NotFoundException(MongoErrors.DocumentNotFound(assetId))
            }
            if (asset.ownerEntityId !== null) {
                throw new ConflictException(AssetErrors.AlreadyOwned(assetId))
            }
            // 소유자 등록에 실패해도 파일을 바로 지우지 않는다.
            // 기한이 지난 뒤에도 소유자가 없으면 정기 작업이 삭제한다.
            throw new NotFoundException(AssetErrors.ClaimExpired(assetId, asset.claimExpiresAt))
        }
    }

    async abandonExpiredClaim(assetId: string, owner: AssetOwnerDto, now: Temporal.Instant) {
        await this.repository.abandonClaim(assetId, owner, now)
    }

    async findMany(assetIds: string[]) {
        const assets = await this.repository.findByIds(assetIds)

        return this.toDtos(assets)
    }

    async getMany(assetIds: string[]) {
        const assets = await this.repository.getByIds(assetIds)

        return this.toDtos(assets)
    }

    /**
     * 자산이 없으면 `undefined`, 자산은 있지만 소유자가 없으면 `null`을 반환한다.
     * 소유자가 등록됐으면 `{ service, entityId }`를 반환한다.
     */
    async findOwner(
        assetId: string
    ): Promise<{ entityId: string; service: string } | null | undefined> {
        const asset = await this.repository.findById(assetId)

        if (!asset) return undefined

        return this.toOwner(asset)
    }

    async isUploadComplete(assetId: string): Promise<boolean> {
        return (await this.findCompletedUpload(assetId)) !== null
    }

    async findCompletedUpload(assetId: string) {
        const { id, mimeType, size, deletionRequestedAt, claimExpiresAt } =
            await this.repository.getById(assetId)
        if (deletionRequestedAt) {
            throw new NotFoundException(MongoErrors.DocumentNotFound(assetId))
        }

        const uploaded = await this.s3Service.isUploadComplete({
            contentLength: size,
            contentType: mimeType,
            key: id
        })
        return uploaded ? { id, claimExpiresAt } : null
    }

    private toDtos(assets: Asset[]): Promise<AssetDto[]> {
        return Promise.all(
            assets.map(async (asset) => {
                const download = await this.s3Service.presignDownload({
                    expiresInSec: this.config.asset.downloadExpiresInSec,
                    key: asset.id
                })
                return mapDocToDto({ ...asset, download, owner: this.toOwner(asset) }, AssetSchema)
            })
        )
    }

    private toOwner(asset: Asset): { entityId: string; service: string } | null {
        if (!asset.ownerEntityId || !asset.ownerService) return null

        return { entityId: asset.ownerEntityId, service: asset.ownerService }
    }
}
