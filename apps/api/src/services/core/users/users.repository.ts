import {
    assignIfDefined,
    MongoDocumentRepository,
    isDuplicateKeyError,
    MongoErrors,
    plainDateFromMongo,
    MongoConnection,
    type TransactionContext
} from '@mannercode/nest-common'
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { z } from 'zod'
import { UserErrors } from './errors.js'
import { User } from './models/index.js'

const UserWriteSchema = z.strictObject({
    birthDate: z.instanceof(Temporal.PlainDate),
    email: z.string().min(1),
    name: z.string().min(1),
    passwordHash: z.string().min(1)
})
const UserPatchSchema = UserWriteSchema.partial()
type UserWriteDto = z.infer<typeof UserWriteSchema>
export type UserPatchDto = z.infer<typeof UserPatchSchema>

const userProjection = { passwordHash: 0 } as const

@Injectable()
export class UsersRepository extends MongoDocumentRepository<User, typeof userProjection> {
    constructor(connection: MongoConnection) {
        super(connection, 'users', {
            indexes: [{ key: { email: 1, deletedAt: 1 }, unique: true }],
            projection: userProjection
        })
    }

    async create(
        input: UserWriteDto,
        photoAssetId: string | null,
        transaction?: TransactionContext
    ): Promise<User> {
        const fields = UserWriteSchema.parse(input)
        const user = { ...this.newDocument(), ...fields, authVersion: 0, photoAssetId }
        try {
            await this.insertOne(user, transaction)
        } catch (error) {
            if (isDuplicateKeyError(error)) {
                throw new ConflictException(UserErrors.EmailAlreadyExists(user.email))
            }
            throw error
        }

        return user
    }

    async findForAuthentication({ email }: { email: string }) {
        const user = await this.findDocument(this.activeFilter({ email: { $eq: email } }))

        return user ? this.toDomainDocument(user) : null
    }

    async update(userId: string, input: UserPatchDto) {
        const fields = UserPatchSchema.parse(input)
        const patch: UserPatchDto = {}
        assignIfDefined(patch, fields, 'name')
        assignIfDefined(patch, fields, 'email')
        assignIfDefined(patch, fields, 'birthDate')
        assignIfDefined(patch, fields, 'passwordHash')
        const update = this.timestamped({ $set: patch })
        if (patch.passwordHash !== undefined) update.$inc.authVersion = 1

        try {
            const user = await this.findAndUpdateDocument(
                this.activeFilter(this.idFilter(userId)),
                update,
                { projection: this.projection, returnDocument: 'after' }
            )

            if (!user) throw new NotFoundException(MongoErrors.DocumentNotFound(userId))

            return this.toDomainDocument(user)
        } catch (error) {
            if (isDuplicateKeyError(error) && patch.email) {
                throw new ConflictException(UserErrors.EmailAlreadyExists(patch.email))
            }
            throw error
        }
    }

    protected override toDomainDocument<T extends Omit<User, 'passwordHash'>>(doc: T): T {
        doc.birthDate = plainDateFromMongo(doc.birthDate)
        return doc
    }
}
