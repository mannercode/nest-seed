import { CrudDocument } from '@mannercode/nest-common'

export class User extends CrudDocument {
    authVersion: number

    birthDate: Temporal.PlainDate

    email: string

    name: string

    password: string

    photoAssetId: string | null
}
