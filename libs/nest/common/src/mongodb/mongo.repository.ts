import { BadRequestException, NotFoundException, type OnModuleInit } from '@nestjs/common'
import {
    BSON,
    type ClientSession,
    type Collection,
    type Document,
    type IndexDescription,
    type MongoClient
} from 'mongodb'
import type { PaginationDto, PaginationResult } from '#common/pagination'
import type { BaseDocument, SoftDeleteDocument, VersionedDocument } from './mongo.document.js'
import { defaultTo, uniq } from '@mannercode/utils'
import { Assume, DateUtil, Require } from '#common/utils'
import { MongoErrors } from './errors.js'
import type { MongoConnection } from './mongo-connection.js'
import type {
    MongoOperationOptions,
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

const initializationByClient = new WeakMap<MongoClient, Map<string, Promise<void>>>()

export type DocumentScope = 'active' | 'deleted' | 'all'
type ReadOptions<Scope> = MongoOperationOptions & { scope?: Scope }
type DeleteMode = 'one' | 'many'
type TransactionOptions = {
    snapshot?: {
        commitTimeoutMs: number
        /** MongoDB 드라이버 7.10은 withTransaction의 timeoutMS를 무시한다. */
        timeoutMs: number
    }
}

export type MongoRepositoryOptions<Projection extends Document | undefined = Document | undefined> =
    {
        defaultSize?: number
        maxSize?: number
        indexes?: IndexDescription[]
        projection?: Projection
    }

abstract class MongoRepository<
    Doc extends BaseDocument,
    Projection extends Document | undefined,
    Scope extends DocumentScope = never
> implements OnModuleInit {
    private readonly client: MongoClient
    private readonly indexes: IndexDescription[]
    private readonly defaultSize: number
    private readonly maxSize: number
    protected readonly collection: Collection
    protected readonly projection: Projection | undefined

    constructor(
        connection: MongoConnection,
        collectionName: string,
        options: MongoRepositoryOptions<Projection> = {}
    ) {
        this.client = connection.client
        this.collection = connection.db.collection(collectionName)
        this.projection = options.projection
        this.indexes = options.indexes ?? []
        this.defaultSize = options.defaultSize ?? 0
        this.maxSize = options.maxSize ?? 0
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

    /** 콜백은 재실행될 수 있다. 참여할 연산마다 같은 session을 넘기고 순서대로 기다린다. */
    protected async withTransaction<T>(
        callback: (session: ClientSession) => Promise<T>,
        { snapshot }: TransactionOptions = {}
    ): Promise<T> {
        await using session = this.client.startSession()
        return await session.withTransaction(
            callback,
            snapshot && {
                maxCommitTimeMS: snapshot.commitTimeoutMs,
                timeoutMS: snapshot.timeoutMs,
                readConcern: { level: 'snapshot' },
                writeConcern: { w: 'majority' }
            }
        )
    }

    protected newDocument(): VersionedDocument<Doc> {
        const now = DateUtil.now()
        return {
            __v: 0,
            createdAt: now,
            id: newObjectIdString(),
            updatedAt: now
        } as VersionedDocument<Doc>
    }

    protected async insertOne(
        doc: VersionedDocument<Doc>,
        options: MongoOperationOptions = {}
    ): Promise<Doc> {
        options.signal?.throwIfAborted()
        await this.collection.insertOne(withoutPublicId({ ...doc, _id: objectId(doc.id) }), options)
        return doc
    }

    protected async insertMany(
        docs: Array<VersionedDocument<Doc>>,
        options: MongoOperationOptions = {}
    ): Promise<void> {
        if (docs.length === 0) return
        options.signal?.throwIfAborted()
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

    protected async delete({ id, ...options }: { id: string } & MongoOperationOptions) {
        const deletedCount = await this.deleteMatching(
            this.activeFilter(this.idFilter(id)),
            'one',
            options
        )
        if (deletedCount === 0) throw new NotFoundException(MongoErrors.DocumentNotFound(id))
    }

    protected async deleteMany({ ids, ...options }: { ids: string[] } & MongoOperationOptions) {
        const deletedCount = await this.deleteMatching(
            this.activeFilter(this.idsFilter(ids)),
            'many',
            options
        )
        return { deletedCount }
    }

    protected abstract deleteMatching(
        filter: Document,
        mode: DeleteMode,
        options: MongoOperationOptions
    ): Promise<number>

    protected async allExist(ids: string[], { scope, ...options }: ReadOptions<Scope> = {}) {
        const uniqueIds = uniq(ids.map((id) => objectId(id).toHexString()))
        if (uniqueIds.length === 0) return true
        const count = await this.collection.countDocuments(
            this.scopeFilter(this.idsFilter(uniqueIds), scope),
            options
        )
        return count === uniqueIds.length
    }

    protected async find({ id, scope, ...options }: { id: string } & ReadOptions<Scope>) {
        const doc = await this.collection.findOne(this.scopeFilter(this.idFilter(id), scope), {
            ...options,
            projection: this.projection
        })
        return doc ? this.fromStored(doc) : null
    }

    protected async get(args: { id: string } & ReadOptions<Scope>) {
        const doc = await this.find(args)
        if (!doc) throw new NotFoundException(MongoErrors.DocumentNotFound(args.id))
        return doc
    }

    protected async findMany(args: { ids: string[] } & ReadOptions<Scope>) {
        const docs = await this.findStoredDocuments(args, this.projection)
        return docs.map((doc) => this.fromStored(doc))
    }

    protected async getMany({ ids, ...options }: { ids: string[] } & ReadOptions<Scope>) {
        const uniqueIds = uniq(ids.map((id) => objectId(id).toHexString()))
        Assume.equalLength(uniqueIds, ids, `Duplicate IDs detected and removed:${ids}`)

        // ID를 제외한 projection도 누락 검사를 위해 _id를 함께 조회한다.
        const projection: Document = { ...this.projection }
        const omitId = projection._id === 0 || projection._id === false
        if (omitId) delete projection._id
        const docs = await this.findStoredDocuments({ ids: uniqueIds, ...options }, projection)
        const foundIds = new Set(docs.map((row) => row._id.toHexString()))
        const missingIds = uniqueIds.filter((id) => !foundIds.has(id))
        if (missingIds.length > 0) {
            throw new NotFoundException(MongoErrors.MultipleDocumentsNotFound(missingIds))
        }

        return docs.map((doc) => {
            if (!omitId) return this.fromStored(doc)
            const { _id, ...fields } = doc
            return this.fromStored(fields)
        })
    }

    private findStoredDocuments(
        { ids, scope, ...options }: { ids: string[] } & ReadOptions<Scope>,
        projection: Document | undefined
    ) {
        return this.collection
            .find(this.scopeFilter(this.idsFilter(ids), scope), { ...options, projection })
            .toArray()
    }

    protected async findWithPagination({
        filter = {},
        pagination,
        scope,
        ...options
    }: { filter?: Document; pagination: PaginationDto } & ReadOptions<Scope>): Promise<
        PaginationResult<ProjectedDocument<Doc, Projection>>
    > {
        const size = defaultTo(pagination.size, this.defaultSize)
        const page = defaultTo(pagination.page, 1)

        if (size <= 0) throw new BadRequestException(MongoErrors.SizeInvalid(size))
        if (this.maxSize < size) {
            throw new BadRequestException(MongoErrors.MaxSizeExceeded(this.maxSize, size))
        }

        const query = this.scopeFilter(filter, scope)
        const cursor = this.collection
            .find(query, { ...options, projection: this.projection })
            .limit(size)
            .skip((page - 1) * size)

        if (pagination.orderby) {
            const { direction, name } = pagination.orderby
            cursor.sort({ [name]: direction })
        }

        // MongoDB는 같은 트랜잭션 안에서 병렬 연산을 지원하지 않는다.
        const count = () => this.collection.countDocuments(query, options)
        const [rows, total] = options.session
            ? [await cursor.toArray(), await count()]
            : await Promise.all([cursor.toArray(), count()])

        return { items: rows.map((doc) => this.fromStored(doc)), page, size, total }
    }

    private fromStored(doc: Document) {
        return this.toDomainDocument(mongoToPublic<ProjectedDocument<Doc, Projection>>(doc))
    }

    protected toDomainDocument(
        doc: ProjectedDocument<Doc, Projection>
    ): ProjectedDocument<Doc, Projection> {
        return doc
    }

    /**
     * 호출자가 지정한 필터와 projection만 적용한다.
     * 삭제된 문서를 제외하려면 activeFilter로 필터를 만든다. toDomainDocument는 호출하지 않는다.
     */
    protected async findDocument<const P extends Document | undefined = undefined>(
        filter: Document,
        options: MongoReadOptions<P> = {}
    ) {
        const doc = await this.collection.findOne(encodeMongoDocument(filter), options)
        return mongoToPublic<ProjectedDocument<VersionedDocument<Doc>, NoInfer<P>>>(doc)
    }

    /** 여러 문서를 조회한다. 필터와 projection, 도메인 변환 규칙은 {@link findDocument}와 같다. */
    protected async findDocuments<const P extends Document | undefined = undefined>(
        filter: Document,
        options: MongoReadOptions<P> = {}
    ) {
        const docs = await this.collection.find(encodeMongoDocument(filter), options).toArray()
        return mongoArrayToPublic<ProjectedDocument<VersionedDocument<Doc>, NoInfer<P>>>(docs)
    }

    protected async findAndUpdateDocument<const P extends Document | undefined = undefined>(
        filter: Document,
        update: Document,
        options: MongoWriteOptions<P> = {}
    ) {
        const doc = await this.collection.findOneAndUpdate(
            encodeMongoDocument(filter),
            encodeMongoDocument(update),
            options
        )
        return mongoToPublic<ProjectedDocument<VersionedDocument<Doc>, NoInfer<P>>>(doc)
    }

    protected async updateDocument(
        filter: Document,
        update: Document,
        options: MongoWriteOptions = {}
    ) {
        const result = await this.collection.updateOne(
            encodeMongoDocument(filter),
            encodeMongoDocument(update),
            options
        )
        return decodeMongoValues(result) as MongoWriteResult
    }

    protected async updateDocuments(
        filter: Document,
        update: Document,
        options: MongoWriteOptions = {}
    ) {
        const result = await this.collection.updateMany(
            encodeMongoDocument(filter),
            encodeMongoDocument(update),
            options
        )
        return decodeMongoValues(result) as MongoWriteResult
    }

    protected countDocuments(filter: Document, options: MongoOperationOptions = {}) {
        return this.collection.countDocuments(encodeMongoDocument(filter), options)
    }

    protected async distinctValues<T>(
        field: string,
        filter: Document,
        options: MongoOperationOptions = {}
    ) {
        const values = await this.collection.distinct(field, encodeMongoDocument(filter), options)
        return decodeMongoValues(values) as T[]
    }

    protected async aggregateDocuments<T extends Document>(
        pipeline: Document[],
        options: MongoOperationOptions = {}
    ): Promise<T[]> {
        const docs = await this.collection
            .aggregate(pipeline.map(encodeMongoDocument), options)
            .toArray()
        // 집계의 _id는 그룹 키이므로 이름을 유지하고 값만 변환한다.
        return decodeMongoValues(docs) as T[]
    }

    protected idFilter(id: string): Document {
        return { _id: objectId(id) }
    }

    protected idsFilter(ids: string[]): Document {
        return { _id: { $in: objectIds(ids) } }
    }

    protected activeFilter(filter: Document): Document {
        return encodeMongoDocument(filter)
    }

    protected scopeFilter(filter: Document, _scope?: Scope): Document {
        return this.activeFilter(filter)
    }

    /** 갱신 문서에 `updatedAt`을 현재 시각으로 설정하고 `__v`를 1 증가시키는 연산을 추가한다. */
    protected timestamped(update: Document) {
        return encodeMongoDocument({
            ...update,
            $inc: { ...update.$inc, __v: 1 },
            $set: { ...update.$set, updatedAt: DateUtil.now() }
        })
    }
}

/** ID 조회와 페이지 조회는 기본적으로 활성 문서만 반환한다. */
export abstract class MongoSoftDeleteRepository<
    Doc extends SoftDeleteDocument,
    Projection extends Document | undefined = undefined
> extends MongoRepository<Doc, Projection, DocumentScope> {
    constructor(
        connection: MongoConnection,
        collectionName: string,
        options: MongoRepositoryOptions<Projection> = {}
    ) {
        super(connection, collectionName, {
            ...options,
            indexes: [{ key: { deletedAt: 1 } }, ...(options.indexes ?? [])]
        })
    }

    protected override newDocument(): VersionedDocument<Doc> {
        return { ...super.newDocument(), deletedAt: null }
    }

    protected override activeFilter(filter: Document): Document {
        return { $and: [encodeMongoDocument(filter), { deletedAt: null }] }
    }

    protected override scopeFilter(filter: Document, scope: DocumentScope = 'active'): Document {
        if (scope === 'all') return encodeMongoDocument(filter)
        if (scope === 'deleted') {
            return { $and: [encodeMongoDocument(filter), { deletedAt: { $ne: null } }] }
        }
        return this.activeFilter(filter)
    }

    protected override async deleteMatching(
        filter: Document,
        mode: DeleteMode,
        options: MongoOperationOptions
    ) {
        const operation = mode === 'one' ? 'updateOne' : 'updateMany'
        const { modifiedCount } = await this.collection[operation](
            filter,
            this.timestamped({ $set: { deletedAt: DateUtil.now() } }),
            options
        )
        return modifiedCount
    }
}

export abstract class MongoHardDeleteRepository<
    Doc extends BaseDocument & { deletedAt?: never },
    Projection extends Document | undefined = undefined
> extends MongoRepository<Doc, Projection> {
    protected override async deleteMatching(
        filter: Document,
        mode: DeleteMode,
        options: MongoOperationOptions
    ) {
        const operation = mode === 'one' ? 'deleteOne' : 'deleteMany'
        const { deletedCount } = await this.collection[operation](filter, options)
        return deletedCount
    }
}
