import {
    type ClientSession,
    type Collection,
    type Document,
    type IndexDescription,
    MongoClient
} from 'mongodb'
import {
    BaseDocument,
    MongoConnection,
    MongoHardDeleteRepository,
    MongoSoftDeleteRepository,
    SoftDeleteDocument,
    type MongoOperationOptions,
    type MongoRepositoryOptions
} from '#common/mongodb'

export class Sample extends SoftDeleteDocument {
    name: string
    secret?: string
}

export class HardSample extends BaseDocument {
    name: string
}

function connection(client: MongoClient) {
    return new MongoConnection(
        client,
        client.db(requiredEnvironment('TESTLIB_MONGO_DATABASE')),
        false
    )
}

export class SamplesRepository<
    const Projection extends Document | undefined = undefined
> extends MongoSoftDeleteRepository<Sample, Projection> {
    constructor(
        client: MongoClient,
        collectionName: string,
        options: MongoRepositoryOptions<Projection> = {}
    ) {
        super(connection(client), collectionName, { defaultSize: 3, maxSize: 5, ...options })
    }

    declare readonly collection: Collection
    override readonly find = super.find
    override readonly get = super.get
    override readonly findMany = super.findMany
    override readonly getMany = super.getMany
    override readonly delete = super.delete
    override readonly deleteMany = super.deleteMany
    override readonly allExist = super.allExist
    override readonly findWithPagination = super.findWithPagination
    override readonly findDocument = super.findDocument
    override readonly findDocuments = super.findDocuments
    override readonly findAndUpdateDocument = super.findAndUpdateDocument
    override readonly updateDocument = super.updateDocument
    override readonly updateDocuments = super.updateDocuments
    override readonly countDocuments = super.countDocuments
    override readonly distinctValues = super.distinctValues
    override readonly aggregateDocuments = super.aggregateDocuments
    override readonly idFilter = super.idFilter
    override readonly idsFilter = super.idsFilter
    override readonly withTransaction = super.withTransaction
    readonly toActiveFilter = super.activeFilter
    readonly toTimestamped = super.timestamped
    readonly insertDrafts = super.insertMany

    draft(name: string) {
        return { ...this.newDocument(), name }
    }

    create(name: string, options?: MongoOperationOptions) {
        return this.insertOne(this.draft(name), options)
    }

    async createMany(names: string[], options?: MongoOperationOptions) {
        const docs = names.map((name) => this.draft(name))
        await this.insertMany(docs, options)
        return docs
    }

    rename(id: string, name: string, session: ClientSession) {
        return this.updateDocument(
            this.activeFilter(this.idFilter(id)),
            { $set: { name } },
            { session }
        )
    }
}

export class HardSamplesRepository extends MongoHardDeleteRepository<HardSample> {
    constructor(
        client: MongoClient,
        collectionName: string,
        options?: MongoRepositoryOptions<undefined>
    ) {
        super(connection(client), collectionName, options)
    }

    declare readonly collection: Collection
    override readonly find = super.find
    override readonly delete = super.delete
    override readonly deleteMany = super.deleteMany
    override readonly idsFilter = super.idsFilter
    override readonly findWithPagination = super.findWithPagination
    override readonly withTransaction = super.withTransaction
    readonly toActiveFilter = super.activeFilter

    create(name: string, options?: MongoOperationOptions) {
        return this.insertOne({ ...this.newDocument(), name }, options)
    }

    async createMany(names: string[]) {
        const docs = names.map((name) => ({ ...this.newDocument(), name }))
        await this.insertMany(docs)
        return docs
    }
}

export type MongoRepositoryFixture = {
    client: MongoClient
    hard: HardSamplesRepository
    projected: SamplesRepository<{ secret: 0 }>
    soft: SamplesRepository
    teardown: () => Promise<void>
}

export async function createMongoRepositoryFixture(): Promise<MongoRepositoryFixture> {
    const client = new MongoClient(requiredEnvironment('TESTLIB_MONGO_URI'))
    await using setup = new AsyncDisposableStack()
    setup.defer(() => client.close())
    await client.connect()

    const customIndexes: IndexDescription[] = [{ key: { name: 1 }, name: 'name_lookup' }]
    const soft = new SamplesRepository(client, 'nativeCrudSoftSamples', { indexes: customIndexes })
    const hard = new HardSamplesRepository(client, 'nativeCrudHardSamples')
    const projected = new SamplesRepository(client, 'nativeCrudProjectedSamples', {
        projection: { secret: 0 }
    })

    await soft.onModuleInit()
    await hard.onModuleInit()
    await projected.onModuleInit()

    setup.move()
    return { client, hard, projected, soft, teardown: () => client.close() }
}

function requiredEnvironment(name: string): string {
    const value = process.env[name]
    if (!value) throw new Error(`Missing required environment variable: ${name}`)
    return value
}
