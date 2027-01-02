import {
    assignIfDefined,
    DateUtil,
    MongoSoftDeleteRepository,
    isDuplicateKeyError,
    MongoErrors,
    plainDateFromMongo,
    MongoConnection,
    type MongoDocument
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
export type PendingRegistration = { photoAssetId: string; expiresAt: Temporal.Instant }

@Injectable()
export class UsersRepository extends MongoSoftDeleteRepository<User, typeof userProjection> {
    constructor(connection: MongoConnection) {
        super(connection, 'users', {
            indexes: [
                { key: { email: 1, deletedAt: 1 }, unique: true },
                { key: { registrationExpiresAt: 1 } }
            ],
            projection: userProjection
        })
    }

    protected override activeFilter(filter: MongoDocument) {
        return super.activeFilter({ ...filter, registrationExpiresAt: null })
    }

    findById(id: string) {
        return this.find({ id })
    }

    getByIds(ids: string[]) {
        return this.getMany({ ids })
    }

    deactivate(ids: string[]) {
        return this.deleteMany({ ids })
    }

    async create(input: UserWriteDto, registration?: PendingRegistration): Promise<User> {
        const fields = UserWriteSchema.parse(input)
        const user = {
            ...this.newDocument(),
            ...fields,
            authVersion: 0,
            photoAssetId: registration?.photoAssetId ?? null,
            registrationExpiresAt: registration?.expiresAt ?? null
        }
        try {
            await this.insertOne(user)
        } catch (error) {
            if (isDuplicateKeyError(error)) {
                throw new ConflictException(UserErrors.EmailAlreadyExists(user.email))
            }
            throw error
        }

        return user
    }

    async findPendingRegistration(email: string) {
        const user = await this.findDocument({
            email: { $eq: email },
            deletedAt: null,
            registrationExpiresAt: { $ne: null }
        })
        return user && this.toDomainDocument(user)
    }

    async activate(userId: string) {
        const user = await this.findAndUpdateDocument(
            {
                ...this.idFilter(userId),
                deletedAt: null,
                registrationExpiresAt: { $gt: DateUtil.now() }
            },
            this.timestamped({ $set: { registrationExpiresAt: null } }),
            { projection: this.projection, returnDocument: 'after' }
        )
        return user && this.toDomainDocument(user)
    }

    async expireRegistrations(now: Temporal.Instant) {
        // 활성화와 만료 중 하나만 성공한다. 사진 정리 도중 중단되면 다음 실행에서 다시 조회한다.
        const expired = { registrationExpiresAt: { $ne: null, $lte: now } }
        await this.updateDocuments(
            { ...expired, deletedAt: null },
            this.timestamped({ $set: { deletedAt: now } })
        )
        return this.findDocuments(
            { ...expired, deletedAt: { $ne: null } },
            { projection: { photoAssetId: 1 } }
        )
    }

    async cancelRegistration(userId: string) {
        // 가입이 완료되지 않은 신청 정보와 비밀번호 해시만 지운다.
        await this.collection.deleteOne({
            ...this.idFilter(userId),
            registrationExpiresAt: { $ne: null }
        })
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
