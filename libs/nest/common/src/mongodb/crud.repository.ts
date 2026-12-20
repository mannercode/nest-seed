import { BadRequestException, NotFoundException, type OnModuleInit } from '@nestjs/common'
import {
    BSON,
    type Collection,
    type Document,
    type IndexDescription,
    type MongoClient
} from 'mongodb'
import type { PaginationDto, PaginationResult } from '#common/pagination'
import type { TransactionContext } from '#common/transaction'
import type { CrudDocument, VersionedDocument } from './mongo.document.js'
import { defaultTo, uniq } from '@mannercode/utils'
import { Assume, DateUtil, Require } from '#common/utils'
import { MongoErrors } from './errors.js'
import { MongoTransactionRepository } from './mongo-transaction.repository.js'
import type { MongoConnection } from './mongo-connection.js'
import type {
    MongoReadOptions,
    MongoWriteOptions,
    MongoWriteResult,
    ProjectedDocument
} from './mongo.types.js'
import {
    decodeMongoValues,
    mongoArrayToPublic,
    mongoToPublic,
    encodeMongoDocument,
    newObjectIdString,
    objectId,
    objectIds,
    withoutPublicId
} from './mongo.util.js'

type TransactionArg = TransactionContext | undefined
const initializationByClient = new WeakMap<MongoClient, Map<string, Promise<void>>>()

export type CrudRepositoryOptions<Projection extends Document | undefined = Document | undefined> =
    { hardDelete?: boolean; indexes?: IndexDescription[]; projection?: Projection }

/**
 * 기본 `projection`을 조회 결과 타입에 반영하려면
 * `MongoDocumentRepository<User, typeof userProjection>`처럼 두 번째 타입 인자를 지정한다.
 */
export abstract class MongoDocumentRepository<
    Doc extends CrudDocument,
    Projection extends Document | undefined = undefined
>
    extends MongoTransactionRepository
    implements OnModuleInit
{
    readonly collection: Collection
    protected readonly hardDelete: boolean
    private readonly indexes: IndexDescription[]
    protected readonly projection: Projection | undefined

    constructor(
        connection: MongoConnection,
        collectionName: string,
        options: CrudRepositoryOptions<Projection> = {}
    ) {
        super(connection)
        this.collection = connection.db.collection(collectionName)
        this.hardDelete = options.hardDelete ?? false
        this.projection = options.projection
        this.indexes = [
            ...(this.hardDelete ? [] : [{ key: { deletedAt: 1 } }]),
            ...(options.indexes ?? [])
        ]
    }

    /**
     * 호출자가 지정한 필터와 projection만 적용한다.
     * 삭제된 문서를 제외하려면 activeFilter로 필터를 만든다. toDomainDocument는 호출하지 않는다.
     */
    async findDocument<const P extends Document | undefined = undefined>(
        filter: Document,
        options: MongoReadOptions<P> = {}
    ) {
        const { transaction, ...readOptions } = options
        const doc = await this.collection.findOne(encodeMongoDocument(filter), {
            ...readOptions,
            session: this.getSession(transaction)
        })
        return mongoToPublic<ProjectedDocument<VersionedDocument<Doc>, NoInfer<P>>>(doc)
    }

    /** 여러 문서를 조회한다. 필터와 projection, 도메인 변환 규칙은 {@link findDocument}와 같다. */
    async findDocuments<const P extends Document | undefined = undefined>(
        filter: Document,
        options: MongoReadOptions<P> = {}
    ) {
        const { transaction, ...readOptions } = options
        const docs = await this.collection
            .find(encodeMongoDocument(filter), {
                ...readOptions,
                session: this.getSession(transaction)
            })
            .toArray()
        return mongoArrayToPublic<ProjectedDocument<VersionedDocument<Doc>, NoInfer<P>>>(docs)
    }

    async findAndUpdateDocument<const P extends Document | undefined = undefined>(
        filter: Document,
        update: Document,
        options: MongoWriteOptions<P> = {}
    ) {
        const { transaction, ...writeOptions } = options
        const doc = await this.collection.findOneAndUpdate(
            encodeMongoDocument(filter),
            encodeMongoDocument(update),
            { ...writeOptions, session: this.getSession(transaction) }
        )
        return mongoToPublic<ProjectedDocument<VersionedDocument<Doc>, NoInfer<P>>>(doc)
    }

    async updateDocument(filter: Document, update: Document, options: MongoWriteOptions = {}) {
        const { transaction, ...writeOptions } = options
        const result = await this.collection.updateOne(
            encodeMongoDocument(filter),
            encodeMongoDocument(update),
            { ...writeOptions, session: this.getSession(transaction) }
        )
        return decodeMongoValues(result) as MongoWriteResult
    }

    async updateDocuments(filter: Document, update: Document, options: MongoWriteOptions = {}) {
        const { transaction, ...writeOptions } = options
        const result = await this.collection.updateMany(
            encodeMongoDocument(filter),
            encodeMongoDocument(update),
            { ...writeOptions, session: this.getSession(transaction) }
        )
        return decodeMongoValues(result) as MongoWriteResult
    }

    async countDocuments(filter: Document) {
        return this.collection.countDocuments(encodeMongoDocument(filter))
    }

    async distinctValues<T>(field: string, filter: Document) {
        const values = await this.collection.distinct(field, encodeMongoDocument(filter))
        return decodeMongoValues(values) as T[]
    }

    async aggregateDocuments<T extends Document>(pipeline: Document[]): Promise<T[]> {
        const docs = await this.collection.aggregate(pipeline.map(encodeMongoDocument)).toArray()
        // 집계의 _id는 그룹 키이므로 이름을 유지하고 값만 변환한다.
        return decodeMongoValues(docs) as T[]
    }

    async onModuleInit() {
        if (this.indexes.length === 0) return

        let initializations = initializationByClient.get(this.client)
        if (!initializations) {
            initializations = new Map()
            initializationByClient.set(this.client, initializations)
        }

        // BSON으로 비교 키를 만들어 Map과 복합 인덱스의 필드 순서까지 구분한다.
        const key = Buffer.from(
            BSON.serialize({ namespace: this.collection.namespace, indexes: this.indexes })
        ).toString('base64')
        let initialization = initializations.get(key)
        if (!initialization) {
            initialization = this.collection.createIndexes(this.indexes).then(() => undefined)
            initializations.set(key, initialization)
        }

        try {
            await initialization
        } catch (error) {
            initializations.delete(key)
            throw error
        }
    }

    async delete({ id, transaction }: { id: string; transaction?: TransactionArg }) {
        const session = this.getSession(transaction)
        const filter = this.activeFilter({ _id: objectId(id) })
        const result = this.hardDelete
            ? await this.collection.findOneAndDelete(filter, { session })
            : await this.collection.findOneAndUpdate(
                  filter,
                  this.timestamped({ $set: { deletedAt: DateUtil.now() } }),
                  { returnDocument: 'before', session }
              )

        if (!result) throw new NotFoundException(MongoErrors.DocumentNotFound(id))
    }

    async deleteMany({ ids, transaction }: { ids: string[]; transaction?: TransactionArg }) {
        const session = this.getSession(transaction)
        const filter = this.activeFilter({ _id: { $in: objectIds(ids) } })
        if (this.hardDelete) {
            const { deletedCount } = await this.collection.deleteMany(filter, { session })
            return { deletedCount }
        }

        const { modifiedCount } = await this.collection.updateMany(
            filter,
            this.timestamped({ $set: { deletedAt: DateUtil.now() } }),
            { session }
        )
        return { deletedCount: modifiedCount }
    }

    async allExist(
        ids: string[],
        transaction: TransactionArg = undefined,
        signal: AbortSignal | undefined = undefined
    ) {
        const uniqueIds = uniq(ids.map((id) => objectId(id).toHexString()))
        if (uniqueIds.length === 0) return true
        const session = this.getSession(transaction)
        const count = await this.collection.countDocuments(
            this.activeFilter({ _id: { $in: objectIds(uniqueIds) } }),
            { session, signal }
        )
        return count === uniqueIds.length
    }

    async find({ id, transaction }: { id: string; transaction?: TransactionArg }) {
        const doc = await this.collection.findOne(this.activeFilter({ _id: objectId(id) }), {
            projection: this.projection,
            session: this.getSession(transaction)
        })
        return doc
            ? this.toDomainDocument(mongoToPublic<ProjectedDocument<Doc, Projection>>(doc))
            : null
    }

    async findMany({
        ids,
        transaction,
        signal
    }: {
        ids: string[]
        transaction?: TransactionArg
        signal?: AbortSignal | undefined
    }) {
        const docs = await this.findStoredDocuments(ids, transaction, signal, this.projection)
        return docs.map((doc) =>
            this.toDomainDocument(mongoToPublic<ProjectedDocument<Doc, Projection>>(doc))
        )
    }

    private findStoredDocuments(
        ids: string[],
        transaction: TransactionArg,
        signal: AbortSignal | undefined,
        projection: Document | undefined
    ) {
        return this.collection
            .find(this.activeFilter({ _id: { $in: objectIds(ids) } }), {
                projection,
                session: this.getSession(transaction),
                signal
            })
            .toArray()
    }

    async get({ id, transaction }: { id: string; transaction?: TransactionArg }) {
        const doc = await this.find({ id, transaction })
        if (!doc) throw new NotFoundException(MongoErrors.DocumentNotFound(id))
        return doc
    }

    async getMany({
        ids,
        transaction,
        signal
    }: {
        ids: string[]
        transaction?: TransactionArg
        signal?: AbortSignal | undefined
    }) {
        const uniqueIds = uniq(ids.map((id) => objectId(id).toHexString()))
        Assume.equalLength(uniqueIds, ids, `Duplicate IDs detected and removed:${ids}`)
        let docs: ProjectedDocument<Doc, Projection>[]
        let foundIds: Set<string>
        if (this.projection && (this.projection._id === 0 || this.projection._id === false)) {
            // 빠진 문서를 확인하려고 `_id`도 함께 조회한다. `toDomainDocument`에 넘기기 전에 `_id`를 뺀다.
            const { _id, ...projection } = this.projection
            const rows = await this.findStoredDocuments(uniqueIds, transaction, signal, projection)
            foundIds = new Set(rows.map((row) => row._id.toHexString()))
            docs = rows.map(({ _id, ...fields }) =>
                this.toDomainDocument(mongoToPublic<ProjectedDocument<Doc, Projection>>(fields))
            )
        } else {
            docs = await this.findMany({ ids: uniqueIds, transaction, signal })
            foundIds = new Set(docs.map((doc: Document) => doc.id))
        }
        const missingIds = uniqueIds.filter((id) => !foundIds.has(id))
        if (missingIds.length > 0) {
            throw new NotFoundException(MongoErrors.MultipleDocumentsNotFound(missingIds))
        }
        return docs
    }

    protected newDocument(): VersionedDocument<Doc> {
        const now = DateUtil.now()
        return {
            __v: 0,
            ...(this.hardDelete ? {} : { deletedAt: null }),
            createdAt: now,
            id: newObjectIdString(),
            updatedAt: now
        } as VersionedDocument<Doc>
    }

    protected async insertOne(
        doc: VersionedDocument<Doc>,
        transaction: TransactionArg = undefined,
        signal: AbortSignal | undefined = undefined
    ): Promise<Doc> {
        signal?.throwIfAborted()
        // 드라이버는 공개 쓰기 옵션 타입에 없는 `signal`도 처리한다.
        // 진행 중인 쓰기에도 Restate의 취소 신호가 전달되도록 옵션 객체에 담는다.
        const options = { session: this.getSession(transaction), signal }
        await this.collection.insertOne(withoutPublicId({ ...doc, _id: objectId(doc.id) }), options)
        return doc
    }

    protected async insertMany(
        docs: Array<VersionedDocument<Doc>>,
        transaction: TransactionArg = undefined,
        signal: AbortSignal | undefined = undefined
    ): Promise<void> {
        if (docs.length === 0) return
        signal?.throwIfAborted()
        const options = { session: this.getSession(transaction), signal }
        const result = await this.collection.insertMany(
            docs.map((doc) => withoutPublicId({ ...doc, _id: objectId(doc.id) })),
            options
        )
        Require.equals(
            docs.length,
            result.insertedCount,
            'The number of inserted documents should match the requested count'
        )
    }

    protected idFilter(id: string): Document {
        return { _id: objectId(id) }
    }

    protected idsFilter(ids: string[]): Document {
        return { _id: { $in: objectIds(ids) } }
    }

    protected activeFilter(filter: Document): Document {
        const encoded = encodeMongoDocument(filter)
        if (this.hardDelete) return encoded
        return { $and: [encoded, { deletedAt: null }] }
    }

    /** 갱신 문서에 `updatedAt`을 현재 시각으로 설정하고 `__v`를 1 증가시키는 연산을 추가한다. */
    protected timestamped(update: Document) {
        return encodeMongoDocument({
            ...update,
            $inc: { ...update.$inc, __v: 1 },
            $set: { ...update.$set, updatedAt: DateUtil.now() }
        })
    }

    protected toDomainDocument(
        doc: ProjectedDocument<Doc, Projection>
    ): ProjectedDocument<Doc, Projection> {
        return doc
    }
}

export abstract class CrudRepository<
    Doc extends CrudDocument,
    Projection extends Document | undefined = undefined
> extends MongoDocumentRepository<Doc, Projection> {
    constructor(
        connection: MongoConnection,
        collectionName: string,
        protected readonly defaultSize: number,
        protected readonly maxSize: number,
        options?: CrudRepositoryOptions<Projection>
    ) {
        super(connection, collectionName, options)
    }

    async findWithPagination(args: {
        filter?: Document
        pagination: PaginationDto
        transaction?: TransactionArg
    }) {
        const { filter = {}, pagination, transaction } = args
        const size = defaultTo(pagination.size, this.defaultSize)
        const page = defaultTo(pagination.page, 1)

        if (size <= 0) throw new BadRequestException(MongoErrors.SizeInvalid(size))
        if (this.maxSize < size) {
            throw new BadRequestException(MongoErrors.MaxSizeExceeded(this.maxSize, size))
        }

        const activeFilter = encodeMongoDocument(this.activeFilter(filter))
        const session = this.getSession(transaction)
        const cursor = this.collection
            .find(activeFilter, { projection: this.projection, session })
            .limit(size)
            .skip((page - 1) * size)

        if (pagination.orderby) {
            const { direction, name } = pagination.orderby
            cursor.sort({ [name]: direction })
        }

        // MongoDB는 같은 트랜잭션 안에서 병렬 연산을 지원하지 않는다.
        const [rawItems, total] = session
            ? [
                  await cursor.toArray(),
                  await this.collection.countDocuments(activeFilter, { session })
              ]
            : await Promise.all([
                  cursor.toArray(),
                  this.collection.countDocuments(activeFilter, { session })
              ])

        return {
            items: rawItems.map((doc) =>
                this.toDomainDocument(mongoToPublic<ProjectedDocument<Doc, Projection>>(doc))
            ),
            page,
            size,
            total
        } as PaginationResult<ProjectedDocument<Doc, Projection>>
    }
}
