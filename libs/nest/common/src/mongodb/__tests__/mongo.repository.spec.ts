import {
    Collection,
    type ClientSession,
    MongoExpiredSessionError,
    type Db,
    type IndexDescription,
    MongoClient,
    MongoNotConnectedError
} from 'mongodb'
import { BadRequestException, Logger, NotFoundException } from '@nestjs/common'
import { omit } from '@mannercode/utils'
import type { MockInstance } from 'vitest'
import { OrderDirection } from '#common/pagination'
import { z } from 'zod'
import { InstantFromInputSchema, JsonUtil, paginationResultSchema } from '#common'
import {
    MongoConnection,
    MongoHardDeleteRepository,
    newObjectIdString,
    objectId
} from '#common/mongodb'
import {
    createMongoRepositoryFixture,
    SamplesRepository,
    HardSamplesRepository,
    type HardSample,
    type Sample,
    type MongoRepositoryFixture
} from './mongo.repository.fixture.js'

describe('createMongoRepositoryFixture', () => {
    let failure: Error
    let db: Db | undefined
    let originalConnect: MongoClient['connect']
    let connectSpy: MockInstance<MongoClient['connect']>

    beforeEach(() => {
        failure = new Error('fixture initialization failed')
        originalConnect = MongoClient.prototype.connect
        db = undefined
        connectSpy = vi.spyOn(MongoClient.prototype, 'connect').mockImplementation(async function (
            this: MongoClient
        ) {
            db = this.db()
            return originalConnect.call(this)
        })
    })

    afterEach(async () => {
        await db?.client.close()
    })

    describe('연결 직후 초기화가 실패하면', () => {
        beforeEach(() => {
            connectSpy.mockImplementationOnce(async function (this: MongoClient) {
                db = this.db()
                await originalConnect.call(this)
                throw failure
            })
        })

        it('연결을 닫고 최초 초기화 오류를 던진다', async () => {
            await expect(createMongoRepositoryFixture()).rejects.toBe(failure)
            await expect(db!.command({ ping: 1 })).rejects.toThrow(MongoNotConnectedError)
        })
    })

    describe('인덱스 초기화가 실패하면', () => {
        beforeEach(() => {
            vi.spyOn(Collection.prototype, 'createIndexes').mockRejectedValueOnce(failure)
        })

        it('연결을 닫고 최초 초기화 오류를 던진다', async () => {
            await expect(createMongoRepositoryFixture()).rejects.toBe(failure)
            await expect(db!.command({ ping: 1 })).rejects.toThrow(MongoNotConnectedError)
        })
    })

    describe('인덱스 초기화와 연결 정리가 모두 실패하면', () => {
        const cleanupError = new Error('cleanup failed')
        beforeEach(() => {
            vi.spyOn(Collection.prototype, 'createIndexes').mockRejectedValueOnce(failure)
            vi.spyOn(MongoClient.prototype, 'close').mockRejectedValueOnce(cleanupError)
        })
        it('두 오류를 함께 던진다', async () => {
            await expect(createMongoRepositoryFixture()).rejects.toMatchObject({
                name: 'SuppressedError',
                error: cleanupError,
                suppressed: failure
            })
        })
    })
})

describe('MongoDB Repository', () => {
    let fix: MongoRepositoryFixture
    const documentNotFound = (notFoundId: string) => ({
        code: 'ERR_MONGO_DOCUMENT_NOT_FOUND',
        message: 'Document not found',
        notFoundId
    })
    async function expectMissingDocuments(result: Promise<unknown>, notFoundIds: string[]) {
        await expect(result).rejects.toBeInstanceOf(NotFoundException)
        await expect(result).rejects.toMatchObject({
            response: {
                code: 'ERR_MONGO_MULTIPLE_DOCUMENTS_NOT_FOUND',
                message: 'One or more documents not found',
                notFoundIds
            }
        })
    }

    beforeEach(async () => {
        fix = await createMongoRepositoryFixture()
    })

    afterEach(async () => {
        await fix.teardown()
    })

    describe('문서 연산', () => {
        describe('문서 하나가 존재하면', () => {
            let created: Sample
            beforeEach(async () => {
                created = await fix.soft.create('sample')
            })
            it('ObjectId 조건으로 조회·수정하면 결과 문서에 문자열 id만 반환한다', async () => {
                const filter = fix.soft.idFilter(created.id)
                const found = await fix.soft.findDocument(filter)
                expect(found).toMatchObject({ id: created.id, name: 'sample' })
                expect(found).not.toHaveProperty('_id')
                expect(filter).toEqual({ _id: objectId(created.id) })
                expect(await fix.soft.findDocument({ _id: created.id })).toBeNull()

                const onlyIds = await fix.soft.findDocuments(
                    { $or: [fix.soft.idsFilter([created.id])] },
                    { projection: { _id: true } }
                )
                expectTypeOf(onlyIds).toEqualTypeOf<{ id: string }[]>()
                expect(onlyIds).toEqual([{ id: created.id }])
                const updated = await fix.soft.findAndUpdateDocument(
                    filter,
                    { $set: { name: 'updated' } },
                    { returnDocument: 'after' }
                )
                expect(updated).toMatchObject({ id: created.id, name: 'updated' })
                expect(updated).not.toHaveProperty('_id')
                const page = await fix.soft.findWithPagination({ filter, pagination: {} })
                expect(page.total).toBe(1)
                expect(page.items).toEqual([updated])
                expect(await fix.soft.get({ id: created.id })).toEqual(updated)
                expect(await fix.soft.getMany({ ids: [created.id] })).toEqual([updated])
                expect(await fix.soft.countDocuments(filter)).toBe(1)
                expect(await fix.soft.distinctValues<string>('_id', filter)).toEqual([created.id])
            })

            it('이름을 _id로 투영하면 그 값을 id로 반환한다', async () => {
                const found = await fix.soft.findDocument(fix.soft.idFilter(created.id), {
                    projection: { _id: '$name', name: 1 }
                })
                expect(found).toEqual({ id: 'sample', name: 'sample' })
            })

            it('문서 ID와 문자열 그룹 키로 각각 집계하면 ObjectId 결과도 문자열로 반환한다', async () => {
                expect(
                    await fix.soft.aggregateDocuments([
                        { $match: fix.soft.idFilter(created.id) },
                        { $group: { _id: '$_id', count: { $sum: 1 } } }
                    ])
                ).toEqual([{ _id: created.id, count: 1 }])
                expect(
                    await fix.soft.aggregateDocuments([
                        { $group: { _id: '$name', count: { $sum: 1 } } },
                        { $match: { _id: 'sample' } }
                    ])
                ).toEqual([{ _id: 'sample', count: 1 }])
            })
        })

        describe('새 ID로 문서를 추가할 때', () => {
            let id: string
            let update: {
                $setOnInsert: ReturnType<typeof fix.soft.idFilter>
                $set: { name: string }
            }
            beforeEach(() => {
                id = newObjectIdString()
                update = { $setOnInsert: fix.soft.idFilter(id), $set: { name: 'upserted' } }
            })
            it.each(['updateDocument', 'updateDocuments'] as const)(
                '%s로 upsert하면 BSON ID로 저장하고 문자열 ID를 반환한다',
                async (method) => {
                    const inserted = await fix.soft[method]({ name: 'upserted' }, update, {
                        upsert: true
                    })
                    expect(inserted).toMatchObject({ upsertedCount: 1, upsertedId: id })
                    expect(update.$setOnInsert._id).toEqual(objectId(id))
                    expect(await fix.soft.collection.findOne({ _id: objectId(id) })).toMatchObject({
                        _id: objectId(id),
                        name: 'upserted'
                    })
                    expect(
                        await fix.soft[method](fix.soft.idFilter(id), { $set: { name: 'updated' } })
                    ).toMatchObject({ matchedCount: 1, modifiedCount: 1, upsertedId: null })
                    expect(await fix.soft.findDocument(fix.soft.idFilter(id))).toEqual({
                        id,
                        name: 'updated'
                    })
                }
            )
        })

        describe('여러 문서에 조회 옵션을 적용하면', () => {
            beforeEach(async () => {
                await fix.soft.createMany(['a', 'b', 'c'])
            })
            it('정렬 순서와 개수, 반환 필드를 지정할 수 있다', async () => {
                expect(await fix.soft.findDocument({ name: 'a' })).toMatchObject({ name: 'a' })
                const found = await fix.soft.findDocument(
                    { name: 'a' },
                    { projection: { _id: 0, name: 1 } }
                )
                expectTypeOf(found).toEqualTypeOf<{ name: string } | null>()
                expect(found).toEqual({ name: 'a' })
                expect(await fix.soft.findDocuments({})).toHaveLength(3)
                expect(
                    await fix.soft.findDocuments(
                        {},
                        { sort: { name: -1 }, limit: 2, projection: { _id: 0, name: 1 } }
                    )
                ).toEqual([{ name: 'c' }, { name: 'b' }])
            })
        })

        describe('여러 문서를 수정할 때', () => {
            beforeEach(async () => {
                await fix.soft.createMany(['a', 'b'])
            })
            it('findAndUpdateDocument는 반환 옵션에 따라 수정 전후 문서를 반환한다', async () => {
                expect(
                    await fix.soft.findAndUpdateDocument({ name: 'a' }, { $set: { name: 'old' } })
                ).toMatchObject({ name: 'a' })
                expect(
                    await fix.soft.findAndUpdateDocument(
                        { name: 'old' },
                        { $set: { name: 'new' } },
                        { returnDocument: 'after', projection: { _id: 0, name: 1 } }
                    )
                ).toEqual({ name: 'new' })
            })

            it.each([
                ['updateDocument', 1],
                ['updateDocuments', 2]
            ] as const)('%s는 조건에 맞는 두 문서 중 %i개를 수정한다', async (method, count) => {
                await fix.soft.create('other')
                const filter = { name: { $in: ['a', 'b'] } }
                const result = await fix.soft[method](filter, { $set: { secret: 'shared' } })

                expect(result.modifiedCount).toBe(count)
                expect(await fix.soft.countDocuments({ ...filter, secret: 'shared' })).toBe(count)
                expect(await fix.soft.countDocuments({ name: 'other', secret: 'shared' })).toBe(0)
            })

            it('트랜잭션 안에서 여러 문서를 수정·조회한 뒤 실패하면 변경을 모두 되돌린다', async () => {
                await expect(
                    fix.soft.withTransaction(async (session) => {
                        const signal = new AbortController().signal
                        await fix.soft.updateDocument(
                            { name: 'a' },
                            { $set: { name: 'changed' } },
                            { session, signal }
                        )
                        await fix.soft.updateDocuments(
                            {},
                            { $set: { secret: 'inside' } },
                            { session, signal }
                        )
                        expect(
                            await fix.soft.findDocuments({ secret: 'inside' }, { session, signal })
                        ).toHaveLength(2)
                        expect(
                            await fix.soft.findDocument({ name: 'changed' }, { session, signal })
                        ).toMatchObject({ secret: 'inside' })
                        expect(
                            await fix.soft.findAndUpdateDocument(
                                { name: 'b' },
                                { $set: { name: 'inside' } },
                                { session, signal, returnDocument: 'after' }
                            )
                        ).toMatchObject({ name: 'inside' })
                        throw new Error('rollback')
                    })
                ).rejects.toThrow('rollback')
                expect(
                    await fix.soft.findDocuments(
                        {},
                        { projection: { _id: 0, name: 1, secret: 1 }, sort: { name: 1 } }
                    )
                ).toEqual([{ name: 'a' }, { name: 'b' }])
            })
        })

        describe('같은 이름의 문서와 다른 이름의 문서가 있으면', () => {
            beforeEach(async () => {
                await fix.soft.createMany(['a', 'a', 'b'])
            })
            it('개수·고유 값·집계를 조회하면 해당 문서들을 반영한다', async () => {
                expect(await fix.soft.countDocuments({ name: 'a' })).toBe(2)
                expect(await fix.soft.distinctValues<string>('name', {})).toEqual(['a', 'b'])
                expect(
                    await fix.soft.aggregateDocuments([
                        { $group: { _id: '$name', count: { $sum: 1 } } },
                        { $sort: { _id: 1 } }
                    ])
                ).toEqual([
                    { _id: 'a', count: 2 },
                    { _id: 'b', count: 1 }
                ])
            })
        })
    })

    describe('onModuleInit', () => {
        let sequence = 0

        const harness = (indexes?: IndexDescription[]) => {
            const createIndexes = vi.fn(async () => [] as string[])
            const collection = {
                createIndexes,
                namespace: `test.initialization${sequence++}`
            } as unknown as Collection
            const client = {} as MongoClient
            const repository = new RepositoryHarness(collection, client, indexes)
            return { createIndexes, repository }
        }

        describe('같은 client·namespace·인덱스 선언을 쓰는 저장소 두 개가 있으면', () => {
            let createIndexes: ReturnType<typeof harness>['createIndexes']
            let first: RepositoryHarness
            let second: RepositoryHarness
            beforeEach(() => {
                createIndexes = vi.fn(async () => [] as string[])
                const client = {} as MongoClient
                const namespace = `test.memoized${sequence++}`
                first = new RepositoryHarness(
                    { createIndexes, namespace } as unknown as Collection,
                    client
                )
                second = new RepositoryHarness(
                    { createIndexes, namespace } as unknown as Collection,
                    client
                )
            })
            it('동시에 초기화해도 인덱스 생성은 한 번만 호출한다', async () => {
                await Promise.all([first.onModuleInit(), second.onModuleInit()])

                expect(createIndexes).toHaveBeenCalledTimes(1)
            })
        })

        describe('이미 초기화한 컬렉션에 unique 인덱스를 추가로 선언하면', () => {
            let repository: SamplesRepository

            beforeEach(async () => {
                const collectionName = 'nativeCrudAdditionalIndexes'
                const first = new SamplesRepository(fix.client, collectionName, {
                    indexes: [{ key: { name: 1 }, name: 'name_lookup' }]
                })
                await first.onModuleInit()
                repository = new SamplesRepository(fix.client, collectionName, {
                    indexes: [{ key: { secret: 1 }, name: 'secret_unique', unique: true }]
                })
            })

            it('후속 초기화가 인덱스를 생성해 중복 쓰기를 거절한다', async () => {
                await repository.onModuleInit()

                expect(await repository.collection.listIndexes().toArray()).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({ name: 'secret_unique', unique: true })
                    ])
                )
                await repository.collection.insertOne({ secret: 'same' })
                await expect(
                    repository.collection.insertOne({ secret: 'same' })
                ).rejects.toMatchObject({ code: 11000 })
            })
        })

        describe('같은 이름의 인덱스를 다른 옵션으로 선언하면', () => {
            let repository: SamplesRepository

            beforeEach(() => {
                repository = new SamplesRepository(fix.client, fix.soft.collection.collectionName, {
                    indexes: [{ key: { name: 1 }, name: 'name_lookup', unique: true }]
                })
            })

            it('인덱스 옵션 충돌을 호출자에게 전달한다', async () => {
                await expect(repository.onModuleInit()).rejects.toMatchObject({ code: 86 })
            })
        })

        describe('복합 인덱스의 필드 순서가 다르면', () => {
            let first: HardSamplesRepository
            let second: HardSamplesRepository

            beforeEach(() => {
                const collectionName = 'nativeCrudOrderedIndexes'
                first = new HardSamplesRepository(fix.client, collectionName, {
                    indexes: [
                        {
                            key: new Map([
                                ['name', 1],
                                ['secret', 1]
                            ])
                        }
                    ]
                })
                second = new HardSamplesRepository(fix.client, collectionName, {
                    indexes: [
                        {
                            key: new Map([
                                ['secret', 1],
                                ['name', 1]
                            ])
                        }
                    ]
                })
            })

            it('동시에 초기화해도 두 인덱스를 모두 생성한다', async () => {
                await Promise.all([first.onModuleInit(), second.onModuleInit()])

                const indexes = await second.collection.listIndexes().toArray()
                expect(indexes.map(({ name }) => name)).toEqual(
                    expect.arrayContaining(['name_1_secret_1', 'secret_1_name_1'])
                )
            })
        })

        describe('첫 인덱스 생성에 실패한 뒤', () => {
            let createIndexes: ReturnType<typeof harness>['createIndexes']
            let repository: RepositoryHarness
            beforeEach(() => {
                ;({ createIndexes, repository } = harness())

                createIndexes.mockRejectedValueOnce(new Error('index unavailable'))
            })
            it('다시 초기화하면 인덱스 생성을 재시도한다', async () => {
                await expect(repository.onModuleInit()).rejects.toThrow('index unavailable')
                await expect(repository.onModuleInit()).resolves.toBeUndefined()

                expect(createIndexes).toHaveBeenCalledTimes(2)
            })
        })

        describe('추가 인덱스가 없는 hard delete 저장소가 있으면', () => {
            let createIndexes: ReturnType<typeof harness>['createIndexes']
            let repository: RepositoryHarness
            beforeEach(() => {
                ;({ createIndexes, repository } = harness([]))
            })
            it('인덱스를 생성하지 않는다', async () => {
                await repository.onModuleInit()

                expect(createIndexes).not.toHaveBeenCalled()
            })
        })

        describe('추가 인덱스를 선언한 hard delete 저장소가 있으면', () => {
            let sagaIndex: IndexDescription
            let createIndexes: ReturnType<typeof harness>['createIndexes']
            let repository: RepositoryHarness
            beforeEach(() => {
                sagaIndex = { key: { sagaId: 1 }, unique: true }
                ;({ createIndexes, repository } = harness([sagaIndex]))
            })
            it('선언한 인덱스를 생성한다', async () => {
                await repository.onModuleInit()

                expect(createIndexes).toHaveBeenCalledWith([sagaIndex])
            })
        })

        it('soft delete 저장소에 기본 인덱스와 추가 인덱스를 지정한 방향으로 생성한다', async () => {
            const indexes = await fix.soft.collection.listIndexes().toArray()
            const keysByName = Object.fromEntries(indexes.map(({ name, key }) => [name, key]))

            expect(keysByName).toEqual({
                _id_: { _id: 1 },
                deletedAt_1: { deletedAt: 1 },
                name_lookup: { name: 1 }
            })
        })
    })

    describe('insertOne, insertMany, toDomainDocument', () => {
        it('기본 필드를 채우고 public id는 저장하지 않는다', async () => {
            const controller = new AbortController()
            const created = await fix.soft.create('sample', { signal: controller.signal })
            const stored = await fix.soft.collection.findOne({ _id: objectId(created.id) })

            expect(created).toMatchObject({
                __v: 0,
                createdAt: expect.any(Temporal.Instant),
                deletedAt: null,
                id: expect.any(String),
                name: 'sample',
                updatedAt: expect.any(Temporal.Instant)
            })
            expect(created).not.toHaveProperty('_id')
            expect(stored).toMatchObject({
                _id: objectId(created.id),
                createdAt: expect.any(Date),
                name: 'sample',
                updatedAt: expect.any(Date)
            })
            expect(stored).not.toHaveProperty('id')
        })

        it('여러 문서를 한 번에 저장하면 원본을 변경하지 않고 각 문서를 그대로 조회할 수 있다', async () => {
            const controller = new AbortController()
            const drafts = ['a', 'b', 'c'].map((name) => fix.soft.draft(name))
            const expected = drafts.map((doc) => ({ ...doc }))

            await fix.soft.insertDrafts(drafts, { signal: controller.signal })

            const stored = await fix.soft.findMany({ ids: expected.map(({ id }) => id) })
            expect(stored).toHaveLength(expected.length)
            expect(stored).toEqual(expect.arrayContaining(expected))
            expect(drafts).toStrictEqual(expected)
        })

        describe('삽입 전에 요청이 취소됐으면', () => {
            const reason = new Error('cancelled')
            const signal = AbortSignal.abort(reason)
            it('한 문서를 저장하지 않고 취소 사유를 던진다', async () => {
                await expect(fix.soft.create('one', { signal })).rejects.toBe(reason)
                expect(await fix.soft.countDocuments({})).toBe(0)
            })
            it.each([1, 2])(
                '%i건의 일괄 삽입을 요청하면 문서를 저장하지 않고 취소 사유를 던진다',
                async (count) => {
                    const names = Array.from({ length: count }, (_, index) => String(index))
                    await expect(fix.soft.createMany(names, { signal })).rejects.toBe(reason)
                    expect(await fix.soft.countDocuments({})).toBe(0)
                }
            )
        })

        describe('삽입할 문서 배열이 비어 있으면', () => {
            let documents: Parameters<typeof fix.soft.insertDrafts>[0]
            beforeEach(() => {
                documents = []
            })
            it('삽입을 요청해도 driver를 호출하지 않는다', async () => {
                const insertMany = vi.spyOn(fix.soft.collection, 'insertMany')

                await fix.soft.insertDrafts(documents)

                expect(insertMany).not.toHaveBeenCalled()
            })
        })

        describe('DB가 일부 문서만 저장했다고 응답하면', () => {
            beforeEach(() => {
                vi.spyOn(fix.soft.collection, 'insertMany').mockResolvedValueOnce({
                    acknowledged: true,
                    insertedCount: 1,
                    insertedIds: { 0: objectId(fix.soft.draft('a').id) }
                })
            })
            it('개수 불일치 예외를 던진다', async () => {
                await expect(
                    fix.soft.insertDrafts([fix.soft.draft('a'), fix.soft.draft('b')])
                ).rejects.toThrow(
                    expect.objectContaining({ status: 500, cause: expect.stringMatching(/!==/) })
                )
            })
        })

        describe('제외 대상인 secret 필드를 가진 문서가 존재하면', () => {
            let draft: ReturnType<MongoRepositoryFixture['projected']['draft']>
            beforeEach(async () => {
                draft = fix.projected.draft('projected')
                draft.secret = 'hidden'
                await fix.projected.insertDrafts([draft])
            })
            it('공용 조회에서는 secret을 제외하고 원본 저장 값은 유지한다', async () => {
                const found = await fix.projected.get({ id: draft.id })
                const raw = await fix.projected.collection.findOne({ _id: objectId(draft.id) })

                expect(found).not.toHaveProperty('secret')
                expect(raw).toMatchObject({ secret: 'hidden' })
            })
        })

        describe('hard delete 저장소이면', () => {
            let repository: HardSamplesRepository
            beforeEach(() => {
                repository = fix.hard
            })
            it('문서를 생성하면 deletedAt 필드를 만들지 않는다', async () => {
                const created = await repository.create('hard')
                const raw = await repository.collection.findOne({ _id: objectId(created.id) })

                expect(created).not.toHaveProperty('deletedAt')
                expect(raw).not.toHaveProperty('deletedAt')
            })
        })
    })

    describe('find, get, findMany, getMany, allExist', () => {
        describe('영문자가 포함된 ID를 저장한 뒤', () => {
            const id = 'abcdef123456abcdef123456'
            const upperId = id.toUpperCase()
            const missingId = 'fedcba123456fedcba123456'
            let created: Sample

            beforeEach(async () => {
                const draft = { ...fix.soft.draft('sample'), id }
                await fix.soft.insertDrafts([draft])
                created = draft
            })

            describe('조회할 ID가 대문자로 쓰여 있으면', () => {
                let query: Parameters<typeof fix.soft.getMany>[0]
                beforeEach(() => {
                    query = { ids: [upperId] }
                })
                it('getMany는 같은 문서를 한 번 반환한다', async () => {
                    await expect(fix.soft.getMany(query)).resolves.toEqual([created])
                })
            })

            describe('조회할 ID에 대문자로 쓴 기존 ID와 누락 ID가 섞여 있으면', () => {
                let query: Parameters<typeof fix.soft.getMany>[0]
                beforeEach(() => {
                    query = { ids: [upperId, missingId.toUpperCase()] }
                })
                it('getMany는 누락된 ID만 담은 NotFoundException을 던진다', async () => {
                    await expectMissingDocuments(fix.soft.getMany(query), [missingId])
                })
            })

            describe('조회할 목록에 대소문자만 다른 중복 ID가 있으면', () => {
                let ids: Parameters<typeof fix.soft.allExist>[0]
                beforeEach(() => {
                    ids = [id, upperId]
                })
                it('getMany는 같은 문서를 한 번 반환한다', async () => {
                    await expect(fix.soft.getMany({ ids })).resolves.toEqual([created])
                })
                it('allExist는 true를 반환한다', async () => {
                    await expect(fix.soft.allExist(ids)).resolves.toBe(true)
                })
            })

            describe('조회할 ID에 대소문자가 다른 중복 ID와 누락 ID가 섞여 있으면', () => {
                let ids: Parameters<typeof fix.soft.allExist>[0]
                beforeEach(() => {
                    ids = [id, upperId, missingId.toUpperCase()]
                })
                it('allExist는 false를 반환한다', async () => {
                    await expect(fix.soft.allExist(ids)).resolves.toBe(false)
                })
            })
        })

        describe('문서 하나를 저장한 뒤', () => {
            let created: Sample
            beforeEach(async () => {
                created = await fix.soft.create('sample')
            })
            it('find는 저장한 문서를 반환한다', async () => {
                await expect(fix.soft.find({ id: created.id })).resolves.toMatchObject({
                    id: created.id,
                    name: 'sample'
                })
            })

            function projectedRepository<const Projection extends { _id: 0 | false; name?: 1 }>(
                projection: Projection
            ) {
                return new SamplesRepository(fix.client, fix.soft.collection.collectionName, {
                    projection
                })
            }

            it('get으로 이름만 조회하면 이름만 담은 문서를 반환한다', async () => {
                const repository = projectedRepository({ _id: 0, name: 1 })
                const item = await repository.get({ id: created.id })
                expectTypeOf(item).toEqualTypeOf<{ name: string }>()
                expect(item).toStrictEqual({ name: created.name })
            })

            it('get으로 ID만 제외하면 나머지 필드를 모두 반환한다', async () => {
                const repository = projectedRepository({ _id: false })
                const item = await repository.get({ id: created.id })
                expectTypeOf(item).toEqualTypeOf<Omit<Sample, 'id'>>()
                expect(item).toStrictEqual(omit(created, ['id']))
            })

            it('getMany로 이름만 조회하면 이름만 담은 문서 목록을 반환한다', async () => {
                const repository = projectedRepository({ _id: 0, name: 1 })
                const items = await repository.getMany({ ids: [created.id] })
                expectTypeOf(items).items.toEqualTypeOf<{ name: string }>()
                expect(items).toStrictEqual([{ name: created.name }])
            })

            it('getMany로 ID만 제외하면 나머지 필드를 모두 담은 문서 목록을 반환한다', async () => {
                const repository = projectedRepository({ _id: false })
                const items = await repository.getMany({ ids: [created.id] })
                expectTypeOf(items).items.toEqualTypeOf<Omit<Sample, 'id'>>()
                expect(items).toStrictEqual([omit(created, ['id'])])
            })

            const missingId = '000000000000000000000000'
            it('getMany로 이름만 조회할 때 문서가 없으면 누락된 ID만 담은 NotFoundException을 던진다', async () => {
                const repository = projectedRepository({ _id: 0, name: 1 })
                await expectMissingDocuments(repository.getMany({ ids: [created.id, missingId] }), [
                    missingId
                ])
            })

            it('getMany로 ID만 제외할 때 문서가 없으면 누락된 ID만 담은 NotFoundException을 던진다', async () => {
                const repository = projectedRepository({ _id: false })
                await expectMissingDocuments(repository.getMany({ ids: [created.id, missingId] }), [
                    missingId
                ])
            })

            describe('조회할 ID에 해당하는 문서가 없으면', () => {
                let missingId: string
                beforeEach(() => {
                    missingId = objectId('000000000000000000000000').toHexString()
                })
                it('find는 null을 반환한다', async () => {
                    await expect(fix.soft.find({ id: missingId })).resolves.toBeNull()
                })
                it('get은 문서 없음 예외를 던진다', async () => {
                    const result = fix.soft.get({ id: missingId })
                    await expect(result).rejects.toBeInstanceOf(NotFoundException)
                    await expect(result).rejects.toMatchObject({
                        response: documentNotFound(missingId)
                    })
                })

                it('allExist는 false를 반환한다', async () => {
                    await expect(fix.soft.allExist([missingId])).resolves.toBe(false)
                })
            })

            describe('조회할 ID 목록에 중복이 있으면', () => {
                let query: Parameters<typeof fix.soft.getMany>[0]
                beforeEach(() => {
                    query = { ids: [created.id, created.id] }
                })
                it('getMany는 경고를 남기고 문서를 한 번만 반환한다', async () => {
                    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined)

                    const docs = await fix.soft.getMany(query)

                    expect(docs).toHaveLength(1)
                    expect(warn).toHaveBeenCalledWith(
                        expect.stringContaining('Duplicate IDs detected')
                    )
                })
            })

            describe('조회할 ID 목록이 비어 있으면', () => {
                let ids: string[]
                beforeEach(() => {
                    ids = []
                })
                it('allExist는 true를 반환한다', async () => {
                    await expect(fix.soft.allExist(ids)).resolves.toBe(true)
                })
            })
        })

        describe('문서 두 개를 저장한 뒤', () => {
            let samples: Sample[]
            beforeEach(async () => {
                samples = await fix.soft.createMany(['a', 'b'])
            })
            it('두 문서의 ID 중 하나가 중복되어도 allExist는 true를 반환한다', async () => {
                const [first, second] = samples
                if (!first || !second) throw new Error('두 문서가 필요합니다.')

                await expect(fix.soft.allExist([first.id, second.id, first.id])).resolves.toBe(true)
            })
            describe('조회할 ID에 기존 ID와 누락 ID가 섞여 있으면', () => {
                let first: Sample
                let missingId: string
                let ids: string[]
                beforeEach(() => {
                    const sample = samples[0]
                    if (!sample) throw new Error('sample must exist')
                    first = sample
                    missingId = '000000000000000000000000'
                    ids = [first.id, missingId]
                })
                it('findMany는 기존 문서만 반환한다', async () => {
                    await expect(fix.soft.findMany({ ids })).resolves.toEqual([
                        expect.objectContaining({ id: first.id })
                    ])
                })
                it('getMany는 누락된 ID만 담은 NotFoundException을 던진다', async () => {
                    await expectMissingDocuments(fix.soft.getMany({ ids }), [missingId])
                })
            })
            it('다른 문서가 있어도 getMany는 요청한 두 ID의 문서만 반환한다', async () => {
                await fix.soft.create('other')
                const ids = samples.map(({ id }) => id)

                const found = await fix.soft.getMany({ ids })

                expect(found.map(({ id }) => id).sort()).toEqual(ids.sort())
            })
        })
    })

    describe('활성 문서와 삭제한 문서가 함께 있으면', () => {
        let activeId: string
        let deletedId: string
        let ids: string[]

        beforeEach(async () => {
            activeId = (await fix.soft.create('active')).id
            deletedId = (await fix.soft.create('deleted')).id
            ids = [activeId, deletedId]
            await fix.soft.delete({ id: deletedId })
        })

        it('단건 조회는 지정한 범위에 문서가 있을 때만 반환한다', async () => {
            expect(await fix.soft.find({ id: activeId, scope: 'deleted' })).toBeNull()
            expect(await fix.soft.get({ id: deletedId, scope: 'all' })).toMatchObject({
                id: deletedId,
                deletedAt: expect.any(Temporal.Instant)
            })
            await expect(fix.soft.get({ id: deletedId, scope: 'active' })).rejects.toMatchObject({
                response: documentNotFound(deletedId)
            })
        })

        it('여러 ID의 존재 여부와 누락된 ID를 같은 범위에서 판정한다', async () => {
            expect(await fix.soft.allExist(ids)).toBe(false)
            expect(await fix.soft.allExist(ids, { scope: 'all' })).toBe(true)
            expect(await fix.soft.allExist([deletedId], { scope: 'deleted' })).toBe(true)
            expect(await fix.soft.findMany({ ids, scope: 'deleted' })).toEqual([
                expect.objectContaining({ id: deletedId })
            ])
            await expectMissingDocuments(fix.soft.getMany({ ids, scope: 'deleted' }), [activeId])
        })

        it('삭제한 문서도 기본 projection을 지키고 누락 검사를 위해 조회한 ID를 숨긴다', async () => {
            const names = new SamplesRepository(fix.client, fix.soft.collection.collectionName, {
                projection: { _id: 0, name: 1 }
            })
            expect(await names.getMany({ ids: [deletedId], scope: 'deleted' })).toEqual([
                { name: 'deleted' }
            ])
            await expectMissingDocuments(names.getMany({ ids, scope: 'deleted' }), [activeId])
            expect(await names.findWithPagination({ pagination: {}, scope: 'deleted' })).toEqual({
                items: [{ name: 'deleted' }],
                page: 1,
                size: 3,
                total: 1
            })
        })

        it('페이지 목록과 전체 개수에 조회 조건과 삭제 범위를 함께 적용한다', async () => {
            const extra = await fix.soft.create('other')
            await fix.soft.delete({ id: extra.id })
            const filter = fix.soft.idsFilter(ids)
            const pagination = { size: 1, orderby: { name: 'name', direction: OrderDirection.Asc } }
            expect(await fix.soft.findWithPagination({ filter, pagination })).toMatchObject({
                items: [{ id: activeId }],
                total: 1
            })
            expect(
                await fix.soft.findWithPagination({ filter, pagination, scope: 'deleted' })
            ).toMatchObject({ items: [{ id: deletedId }], total: 1 })
            expect(
                await fix.soft.findWithPagination({ filter, pagination, scope: 'all' })
            ).toMatchObject({ items: [{ id: activeId }], total: 2 })
        })
    })

    it('페이지 크기를 설정하지 않은 저장소는 크기를 직접 지정해도 페이지 조회를 거절한다', async () => {
        await expect(fix.hard.findWithPagination({ pagination: {} })).rejects.toMatchObject({
            response: { code: 'ERR_MONGO_SIZE_INVALID', size: 0 }
        })
        await expect(
            fix.hard.findWithPagination({ pagination: { size: 1 } })
        ).rejects.toMatchObject({
            response: { code: 'ERR_MONGO_MAX_SIZE_EXCEEDED', maxSize: 0, size: 1 }
        })
    })

    it('hard delete 저장소도 페이지 크기를 설정하면 남은 문서를 조회한다', async () => {
        const repository = new HardSamplesRepository(fix.client, 'pagedHardSamples', {
            defaultSize: 1,
            maxSize: 2
        })
        const removed = await repository.create('removed')
        const kept = await repository.create('kept')
        await repository.delete({ id: removed.id })
        expect(await repository.findWithPagination({ pagination: {} })).toEqual({
            items: [kept],
            page: 1,
            size: 1,
            total: 1
        })
        expectTypeOf<{ id: string; scope: 'deleted' }>().not.toExtend<
            Parameters<typeof repository.find>[0]
        >()
    })

    describe('delete, deleteMany', () => {
        describe('soft delete 저장소에 문서가 존재하면', () => {
            let created: Sample
            beforeEach(async () => {
                created = await fix.soft.create('soft')
            })
            it('삭제하면 원본 문서는 삭제 시각과 함께 남고 공용 조회에서는 제외한다', async () => {
                await fix.soft.delete({ id: created.id })

                await expect(fix.soft.find({ id: created.id })).resolves.toBeNull()
                const raw = await fix.soft.collection.findOne({ _id: objectId(created.id) })
                expect(raw).toMatchObject({
                    deletedAt: expect.any(Date),
                    updatedAt: expect.any(Date)
                })
            })
        })

        describe('삭제할 ID에 해당하는 문서가 없으면', () => {
            let query: Parameters<typeof fix.soft.delete>[0]
            const missingId = '000000000000000000000000'
            beforeEach(() => {
                query = { id: missingId }
            })
            it('soft delete를 요청하면 NotFoundException을 던진다', async () => {
                const result = fix.soft.delete(query)
                await expect(result).rejects.toBeInstanceOf(NotFoundException)
                await expect(result).rejects.toMatchObject({
                    response: documentNotFound(missingId)
                })
            })
        })

        it('일괄 soft delete는 지정한 문서에만 삭제 시각을 기록하고 재삭제 시 0건을 반환한다', async () => {
            const targets = await fix.soft.createMany(['a', 'b'])
            const kept = await fix.soft.create('kept')
            const ids = targets.map(({ id }) => id)

            await expect(fix.soft.deleteMany({ ids })).resolves.toEqual({ deletedCount: 2 })
            const active = await fix.soft.findMany({ ids: [...ids, kept.id] })
            expect(active.map(({ id }) => id)).toEqual([kept.id])
            const stored = await fix.soft.collection.find(fix.soft.idsFilter(ids)).toArray()
            expect(stored).toHaveLength(2)
            for (const doc of stored) expect(doc.deletedAt).toBeInstanceOf(Date)
            await expect(fix.soft.deleteMany({ ids })).resolves.toEqual({ deletedCount: 0 })
        })

        it('hard delete로 원본을 삭제한 뒤 같은 ID로 다시 삭제하면 문서 없음 예외를 던진다', async () => {
            const kept = await fix.hard.create('kept')
            const { id } = await fix.hard.create('target')

            await fix.hard.delete({ id })
            await expect(fix.hard.collection.findOne({ _id: objectId(id) })).resolves.toBeNull()
            await expect(fix.hard.find({ id: kept.id })).resolves.toMatchObject({ id: kept.id })
            await expect(fix.hard.delete({ id })).rejects.toBeInstanceOf(NotFoundException)
        })

        it('일괄 hard delete는 지정한 문서만 물리적으로 삭제한다', async () => {
            const targets = await fix.hard.createMany(['a', 'b'])
            const kept = await fix.hard.create('kept')
            const ids = targets.map(({ id }) => id)

            await expect(fix.hard.deleteMany({ ids })).resolves.toEqual({ deletedCount: 2 })
            const remaining = await fix.hard.collection.countDocuments(fix.hard.idsFilter(ids))
            expect(remaining).toBe(0)
            await expect(fix.hard.find({ id: kept.id })).resolves.toMatchObject({ id: kept.id })
        })
    })

    describe('findWithPagination', () => {
        describe('저장된 문서가 존재하면', () => {
            let committed: Sample
            let count: MockInstance<MongoRepositoryFixture['soft']['collection']['countDocuments']>
            beforeEach(async () => {
                committed = await fix.soft.create('committed')
                const find = fix.soft.collection.find.bind(fix.soft.collection)
                const countDocuments = fix.soft.collection.countDocuments.bind(fix.soft.collection)
                let itemsRead = false

                vi.spyOn(fix.soft.collection, 'find').mockImplementation((...args) => {
                    const cursor = find(...args)
                    const toArray = cursor.toArray.bind(cursor)
                    vi.spyOn(cursor, 'toArray').mockImplementation(async () => {
                        const items = await toArray()
                        itemsRead = true
                        return items
                    })
                    return cursor
                })
                count = vi
                    .spyOn(fix.soft.collection, 'countDocuments')
                    .mockImplementation((...args) => {
                        expect(itemsRead).toBe(true)
                        return countDocuments(...args)
                    })
            })
            it('트랜잭션에서 페이지를 조회하면 미커밋 변경을 반영하고 롤백 후에는 기존 문서를 반환한다', async () => {
                await expect(
                    fix.soft.withTransaction(async (session) => {
                        const created = await fix.soft.create('uncommitted', { session })
                        const second = await fix.soft.create('also-uncommitted', { session })
                        await fix.soft.delete({ id: committed.id, session })

                        const result = await fix.soft.findWithPagination({
                            pagination: {},
                            session
                        })

                        expect(result.items).toHaveLength(2)
                        expect(result.items).toEqual(expect.arrayContaining([created, second]))
                        expect(result).toMatchObject({ page: 1, size: 3, total: 2 })
                        expect(count).toHaveBeenCalledTimes(1)
                        throw new Error('rollback pagination changes')
                    })
                ).rejects.toThrow('rollback pagination changes')

                expect(await fix.soft.findWithPagination({ pagination: {} })).toEqual({
                    items: [committed],
                    page: 1,
                    size: 3,
                    total: 1
                })
            })
        })

        describe('이름이 서로 다른 문서를 저장한 뒤', () => {
            beforeEach(async () => {
                await fix.soft.createMany(['d', 'a', 'c', 'b', 'e'])
            })
            describe('이름 오름차순으로 두 번째 페이지를 요청하면', () => {
                let query: Parameters<typeof fix.soft.findWithPagination>[0]
                beforeEach(() => {
                    query = {
                        pagination: {
                            orderby: { direction: OrderDirection.Asc, name: 'name' },
                            page: 2,
                            size: 2
                        }
                    }
                })
                it('그 페이지의 문서와 전체 개수를 반환한다', async () => {
                    const result = await fix.soft.findWithPagination(query)

                    expect(result).toMatchObject({ page: 2, size: 2, total: 5 })
                    expect(result.items.map(({ name }) => name)).toEqual(['c', 'd'])

                    const ItemSchema = z.object({
                        name: z.string(),
                        createdAt: InstantFromInputSchema
                    })
                    const restored = paginationResultSchema(ItemSchema).parse(
                        JSON.parse(JsonUtil.stringify(result))
                    )
                    expect(restored).toEqual({
                        ...result,
                        items: result.items.map(({ name, createdAt }) => ({ name, createdAt }))
                    })
                })
            })
        })

        describe('문서를 이름순과 다른 순서로 저장한 뒤', () => {
            beforeEach(async () => {
                await fix.soft.createMany(['a', 'c', 'b', 'd'])
            })
            describe('이름 내림차순으로 정렬하고 page와 size에 null을 지정하면', () => {
                let query: Parameters<typeof fix.soft.findWithPagination>[0]
                beforeEach(() => {
                    query = {
                        pagination: {
                            orderby: { direction: OrderDirection.Desc, name: 'name' },
                            page: null,
                            size: null
                        }
                    }
                })
                it('기본 페이지 크기를 적용한다', async () => {
                    const result = await fix.soft.findWithPagination(query)

                    expect(result).toMatchObject({ page: 1, size: 3, total: 4 })
                    expect(result.items.map(({ name }) => name)).toEqual(['d', 'c', 'b'])
                })
            })
        })

        describe('페이지 크기가 0이면', () => {
            let query: Parameters<typeof fix.soft.findWithPagination>[0]
            beforeEach(() => {
                query = { pagination: { size: 0 } }
            })
            it('BadRequestException을 던진다', async () => {
                await expect(fix.soft.findWithPagination(query)).rejects.toBeInstanceOf(
                    BadRequestException
                )
            })
        })
        describe('페이지 크기가 상한을 넘으면', () => {
            let query: Parameters<typeof fix.soft.findWithPagination>[0]
            beforeEach(() => {
                query = { pagination: { size: 6 } }
            })
            it('상한과 요청 크기를 담은 BadRequestException을 던진다', async () => {
                const result = fix.soft.findWithPagination(query)
                await expect(result).rejects.toBeInstanceOf(BadRequestException)
                await expect(result).rejects.toMatchObject({
                    response: {
                        code: 'ERR_MONGO_MAX_SIZE_EXCEEDED',
                        message: "The 'size' parameter exceeds the maximum allowed value",
                        maxSize: 5,
                        size: 6
                    }
                })
            })
        })

        describe('이름이 다른 문서 두 개와 삭제한 동명 문서가 있으면', () => {
            let target: Sample
            let other: Sample
            beforeEach(async () => {
                target = await fix.soft.create('target')
                other = await fix.soft.create('other')
                const deleted = await fix.soft.create('target')
                await fix.soft.delete({ id: deleted.id })
            })
            describe('이름 필터 없이 한 건씩 조회하면', () => {
                it('첫 문서와 삭제되지 않은 전체 개수를 반환한다', async () => {
                    const result = await fix.soft.findWithPagination({
                        pagination: {
                            size: 1,
                            orderby: { name: 'name', direction: OrderDirection.Asc }
                        }
                    })
                    expect(result.items.map(({ id }) => id)).toEqual([other.id])
                    expect(result.total).toBe(2)
                })
            })
            describe('이름으로 조회하면', () => {
                it('삭제되지 않은 동명 문서와 그 개수를 반환한다', async () => {
                    const result = await fix.soft.findWithPagination({
                        filter: { name: 'target' },
                        pagination: {}
                    })
                    expect(result.items.map(({ id }) => id)).toEqual([target.id])
                    expect(result.total).toBe(1)
                })
            })
        })
    })

    describe('activeFilter, timestamped', () => {
        describe('soft delete 저장소이면', () => {
            let repository: SamplesRepository
            let filter: { name: string }
            beforeEach(() => {
                repository = fix.soft
                filter = { name: 'sample' }
            })
            it('조회 필터를 만들면 삭제되지 않은 문서만 찾는 조건을 추가한다', () => {
                expect(repository.toActiveFilter(filter)).toEqual({
                    $and: [filter, { deletedAt: null }]
                })
            })
        })

        describe('hard delete 저장소이면', () => {
            let repository: HardSamplesRepository
            let filter: { name: string }
            beforeEach(() => {
                repository = fix.hard
                filter = { name: 'sample' }
            })
            it('조회 필터를 만들면 입력한 조건을 그대로 반환한다', () => {
                expect(repository.toActiveFilter(filter)).toEqual(filter)
            })
        })

        describe('수정 조건에 증가·설정·삭제 연산이 있으면', () => {
            let input: Parameters<typeof fix.soft.toTimestamped>[0]
            beforeEach(() => {
                input = { $inc: { count: 2 }, $set: { name: 'changed' }, $unset: { old: 1 } }
            })
            it('수정 조건을 만들면 갱신 시각과 버전 증가를 추가하고 기존 연산을 유지한다', () => {
                const update = fix.soft.toTimestamped(input)

                expect(update).toMatchObject({
                    $inc: { __v: 1, count: 2 },
                    $set: { name: 'changed', updatedAt: expect.any(Date) },
                    $unset: { old: 1 }
                })
            })
        })

        describe('수정 조건이 비어 있으면', () => {
            let input: Parameters<typeof fix.soft.toTimestamped>[0]
            beforeEach(() => {
                input = {}
            })
            it('수정 조건을 만들면 갱신 시각과 버전 증가를 추가한다', () => {
                expect(fix.soft.toTimestamped(input)).toMatchObject({
                    $inc: { __v: 1 },
                    $set: { updatedAt: expect.any(Date) }
                })
            })
        })
    })

    describe('withTransaction', () => {
        it('트랜잭션에서 삭제한 문서는 같은 세션에서만 삭제로 보이고 롤백하면 원본이 남는다', async () => {
            const original = await fix.soft.create('visible')
            const { id } = original
            const rollback = new Error('rollback')
            await expect(
                fix.soft.withTransaction(async (session) => {
                    await fix.soft.delete({ id, session })
                    expect(await fix.soft.find({ id, session })).toBeNull()
                    expect(await fix.soft.get({ id, session, scope: 'deleted' })).toMatchObject({
                        id,
                        deletedAt: expect.any(Temporal.Instant)
                    })
                    expect(await fix.soft.findMany({ ids: [id], session })).toEqual([])
                    expect(await fix.soft.find({ id })).toEqual(original)
                    throw rollback
                })
            ).rejects.toBe(rollback)
            expect(await fix.soft.get({ id })).toEqual(original)
        })

        it('일괄 삽입한 문서는 같은 세션의 조회와 집계에만 보이고 롤백하면 사라진다', async () => {
            const rollback = new Error('rollback')
            await expect(
                fix.soft.withTransaction(async (session) => {
                    const docs = await fix.soft.createMany(['a', 'b'], { session })
                    const ids = docs.map(({ id }) => id)
                    const filter = fix.soft.idsFilter(ids)
                    expect(await fix.soft.allExist(ids, { session })).toBe(true)
                    expect(await fix.soft.countDocuments(filter, { session })).toBe(2)
                    expect(
                        (await fix.soft.distinctValues<string>('name', filter, { session })).sort()
                    ).toEqual(['a', 'b'])
                    expect(
                        await fix.soft.aggregateDocuments([{ $count: 'total' }], { session })
                    ).toEqual([{ total: 2 }])
                    expect(await fix.soft.getMany({ ids, session })).toEqual(
                        expect.arrayContaining(docs)
                    )
                    expect(await fix.soft.findMany({ ids })).toEqual([])
                    throw rollback
                })
            ).rejects.toBe(rollback)
            expect(await fix.soft.countDocuments({})).toBe(0)
        })

        it('여러 Repository의 쓰기를 함께 커밋하고 세션을 종료한다', async () => {
            const { soft, hard, session } = await fix.soft.withTransaction(async (session) => ({
                soft: await fix.soft.create('committed', { session }),
                hard: await fix.hard.create('also-committed', { session }),
                session
            }))

            await expect(fix.soft.find({ id: soft.id })).resolves.toMatchObject({
                name: 'committed'
            })
            await expect(fix.hard.find({ id: hard.id })).resolves.toMatchObject({
                name: 'also-committed'
            })
            expect(session.hasEnded).toBe(true)
            await expect(fix.soft.find({ id: soft.id, session })).rejects.toThrow(
                MongoExpiredSessionError
            )
            await expect(fix.hard.create('late-write', { session })).rejects.toThrow(
                MongoExpiredSessionError
            )
        })

        describe('콜백이 여러 저장소에 쓴 뒤 실패했을 때', () => {
            const callbackError = new Error('boom')
            let created: { soft: Sample; hard: HardSample; session: ClientSession } | undefined
            let callback: Parameters<typeof fix.soft.withTransaction>[0]
            beforeEach(async () => {
                created = undefined
                callback = async (session) => {
                    created = {
                        soft: await fix.soft.create('rolled-back', { session }),
                        hard: await fix.hard.create('also-rolled-back', { session }),
                        session
                    }
                    throw callbackError
                }
            })
            it('모든 쓰기를 롤백하고 세션을 종료한다', async () => {
                const result = fix.soft.withTransaction(callback)

                await expect(result).rejects.toBe(callbackError)
                if (!created) throw new Error('session should create draft documents')
                await expect(fix.soft.find({ id: created.soft.id })).resolves.toBeNull()
                await expect(fix.hard.find({ id: created.hard.id })).resolves.toBeNull()
                expect(created.session.hasEnded).toBe(true)
                await expect(
                    fix.hard.find({ id: created.hard.id, session: created.session })
                ).rejects.toThrow(MongoExpiredSessionError)
            })

            describe('세션 종료도 실패하면', () => {
                const closeError = new Error('session cleanup failed')
                beforeEach(() => {
                    const session = fix.client.startSession()
                    session.once('ended', () => {
                        throw closeError
                    })
                    vi.spyOn(fix.client, 'startSession').mockReturnValueOnce(session)
                })
                it('두 오류를 함께 던지고 모든 쓰기를 롤백한다', async () => {
                    await expect(fix.soft.withTransaction(callback)).rejects.toMatchObject({
                        name: 'SuppressedError',
                        error: closeError,
                        suppressed: callbackError
                    })
                    if (!created) throw new Error('session should create draft documents')
                    await expect(fix.soft.find({ id: created.soft.id })).resolves.toBeNull()
                    await expect(fix.hard.find({ id: created.hard.id })).resolves.toBeNull()
                })
            })
        })

        it('동시에 실행한 트랜잭션의 커밋과 롤백은 서로 섞이지 않는다', async () => {
            let releaseFirst!: () => void
            const firstMayFinish = new Promise<void>((resolve) => (releaseFirst = resolve))
            let firstWriteDone!: () => void
            const firstWrote = new Promise<void>((resolve) => (firstWriteDone = resolve))
            let rolledBackId: string | undefined
            const first = fix.soft.withTransaction(async (session) => {
                const created = await fix.hard.create('rolled-back', { session })
                rolledBackId = created.id
                firstWriteDone()
                await firstMayFinish
                throw new Error('abort first')
            })
            // 첫 쓰기가 실패하면 준비 신호를 기다리지 않고 원래 오류를 전달한다.
            await Promise.race([firstWrote, first])

            try {
                const committed = await fix.hard.withTransaction(async (session) =>
                    fix.soft.create('committed', { session })
                )
                await expect(fix.soft.find({ id: committed.id })).resolves.toMatchObject({
                    name: 'committed'
                })
            } finally {
                releaseFirst()
                await expect(first).rejects.toThrow('abort first')
            }

            if (!rolledBackId) throw new Error('first session should create a draft id')
            await expect(fix.hard.find({ id: rolledBackId })).resolves.toBeNull()
        })

        describe('콜백이 일시적이지 않은 오류를 던지면', () => {
            let attempts: number
            let callback: Parameters<typeof fix.soft.withTransaction>[0]
            beforeEach(() => {
                attempts = 0
                callback = async () => {
                    attempts++
                    throw new Error('permanent')
                }
            })
            it('콜백을 재시도하지 않는다', async () => {
                await expect(fix.soft.withTransaction(callback)).rejects.toThrow('permanent')
                expect(attempts).toBe(1)
            })
        })

        describe('문서가 존재하면', () => {
            let created: Sample
            beforeEach(async () => {
                created = await fix.soft.create('initial')
            })
            it('같은 문서를 동시에 수정하면 충돌한 트랜잭션을 재시도해 마지막 값을 저장한다', async () => {
                let releaseFirst!: () => void
                const firstMayFinish = new Promise<void>((resolve) => (releaseFirst = resolve))
                let firstWriteDone!: () => void
                const firstWrote = new Promise<void>((resolve) => (firstWriteDone = resolve))

                const first = fix.soft.withTransaction(async (session) => {
                    await fix.soft.rename(created.id, 'first', session)
                    firstWriteDone()
                    await firstMayFinish
                })
                await firstWrote

                let attempts = 0
                const sessions: ClientSession[] = []
                try {
                    await fix.soft.withTransaction(
                        async (session) => {
                            sessions.push(session)
                            attempts++
                            if (attempts === 2) {
                                releaseFirst()
                                await first
                            }
                            await fix.soft.rename(created.id, 'second', session)
                        },
                        { snapshot: { commitTimeoutMs: 10_000, timeoutMs: 45_000 } }
                    )
                } finally {
                    releaseFirst()
                    await first
                }

                expect(attempts).toBe(2)
                expect(sessions.every((session) => session.hasEnded)).toBe(true)
                await expect(
                    fix.soft.find({ id: created.id, session: sessions[0] })
                ).rejects.toThrow(MongoExpiredSessionError)
                await expect(fix.soft.find({ id: created.id })).resolves.toMatchObject({
                    name: 'second'
                })
            })
        })
    })
})

class RepositoryHarness extends MongoHardDeleteRepository<HardSample> {
    constructor(
        collection: Collection,
        client: MongoClient,
        indexes: IndexDescription[] = [{ key: { name: 1 } }]
    ) {
        super(
            new MongoConnection(client, { collection: () => collection } as unknown as Db, false),
            'sample',
            { indexes }
        )
    }
}
