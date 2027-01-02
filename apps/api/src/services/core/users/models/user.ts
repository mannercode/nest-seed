import { SoftDeleteDocument } from '@mannercode/nest-common'

export class User extends SoftDeleteDocument {
    authVersion: number

    birthDate: Temporal.PlainDate

    email: string

    name: string

    passwordHash: string

    photoAssetId: string | null

    registrationExpiresAt: Temporal.Instant | null
}
