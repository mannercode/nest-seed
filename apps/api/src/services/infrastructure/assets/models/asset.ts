import { type Checksum, CrudDocument } from '@mannercode/nest-common'

export class Asset extends CrudDocument {
    checksum: Checksum

    claimExpiresAt: Temporal.Instant

    deletionRequestedAt: Temporal.Instant | null

    mimeType: string

    originalName: string

    ownerEntityId: null | string

    ownerService: null | string

    size: number

    storageCleanedAt: Temporal.Instant | null

    uploadExpiresAt: Temporal.Instant
}
