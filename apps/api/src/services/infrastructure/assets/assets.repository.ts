import {
    DateUtil,
    MongoConnection,
    MongoDocumentRepository,
    pickIds,
    type TransactionContext,
    type VersionedDocument
} from '@mannercode/nest-common'
import { Injectable } from '@nestjs/common'
import { CreateAssetDto } from './dtos/index.js'
import { Asset } from './models/index.js'

type PendingAsset = Omit<VersionedDocument<Asset>, 'claimExpiresAt' | 'uploadExpiresAt'>

@Injectable()
export class AssetsRepository extends MongoDocumentRepository<Asset> {
    constructor(connection: MongoConnection) {
        super(connection, 'assets')
    }

    async assignOwner(
        assetId: string,
        owner: { entityId: string; service: string },
        now: Temporal.Instant,
        transaction?: TransactionContext
    ) {
        // 파일 소유자는 기한 안에 한 번만 등록할 수 있다. 등록한 소유자는 바꿀 수 없다.
        // 같은 소유자라면 기한이 지나도 완료 요청을 다시 보낼 수 있다.
        const doc = await this.findAndUpdateDocument(
            this.activeFilter({
                ...this.idFilter(assetId),
                deletionRequestedAt: null,
                $or: [
                    { ownerEntityId: owner.entityId, ownerService: owner.service },
                    { ownerEntityId: null, ownerService: null, claimExpiresAt: { $gt: now } }
                ]
            }),
            this.timestamped({
                $set: { ownerEntityId: owner.entityId, ownerService: owner.service }
            }),
            { returnDocument: 'after', transaction }
        )
        return doc
    }

    newAsset(createDto: CreateAssetDto): PendingAsset {
        const asset = this.newDocument()
        asset.originalName = createDto.originalName
        asset.mimeType = createDto.mimeType
        asset.size = createDto.size
        asset.checksum = createDto.checksum
        asset.ownerEntityId = null
        asset.ownerService = null
        asset.deletionRequestedAt = null
        asset.storageCleanedAt = null

        return asset
    }

    async create(
        asset: PendingAsset,
        claimExpiresAt: Temporal.Instant,
        uploadExpiresAt: Temporal.Instant
    ) {
        return this.insertOne({ ...asset, claimExpiresAt, uploadExpiresAt })
    }

    async requestExpiredDeletion(now: Temporal.Instant): Promise<void> {
        await this.updateDocuments(
            this.activeFilter({
                claimExpiresAt: { $lte: now },
                deletionRequestedAt: null,
                ownerEntityId: null,
                ownerService: null
            }),
            this.timestamped({ $set: { deletionRequestedAt: DateUtil.now() } })
        )
    }

    async requestDeletion(assetIds: string[], transaction?: TransactionContext): Promise<string[]> {
        const assets = await this.findDocuments(this.idsFilter(assetIds), {
            projection: { _id: 1 },
            transaction
        })
        const storedIds = pickIds(assets)
        await this.updateDocuments(
            this.activeFilter({ ...this.idsFilter(storedIds), deletionRequestedAt: null }),
            this.timestamped({ $set: { deletionRequestedAt: DateUtil.now() } }),
            { transaction }
        )
        return storedIds
    }

    async findPendingDeletion(now: Temporal.Instant): Promise<Asset[]> {
        return this.findDocuments({
            $or: [
                { deletedAt: null, deletionRequestedAt: { $ne: null } },
                this.storageCleanupFilter(now)
            ]
        })
    }

    async markStorageCleaned(assetIds: string[], now: Temporal.Instant): Promise<void> {
        await this.updateDocuments(
            { ...this.idsFilter(assetIds), ...this.storageCleanupFilter(now) },
            this.timestamped({ $set: { storageCleanedAt: DateUtil.now() } })
        )
    }

    private storageCleanupFilter(now: Temporal.Instant) {
        const issuedLifetime = { $subtract: ['$claimExpiresAt', '$createdAt'] }
        return {
            deletedAt: { $ne: null },
            storageCleanedAt: null,
            uploadExpiresAt: { $lte: now },
            $expr: { $gte: [{ $subtract: [now, '$deletedAt'] }, issuedLifetime] }
        }
    }
}
