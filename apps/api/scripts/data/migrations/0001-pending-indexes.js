import { isDeepStrictEqual } from 'node:util'
import { OperationError } from '../command.js'

const indexes = [
    // API 시작 전에도 빈 회원 컬렉션을 백업할 수 있도록 가입 시 쓰는 인덱스를 미리 만든다.
    { collection: 'users', key: { email: 1, deletedAt: 1 }, unique: true },
    {
        collection: 'assets',
        name: 'unclaimed_by_expiration',
        key: { claimExpiresAt: 1 },
        partialFilterExpression: {
            deletedAt: null,
            deletionRequestedAt: null,
            ownerEntityId: null,
            ownerService: null
        }
    },
    {
        collection: 'textjobs',
        name: 'pending_by_creation',
        key: { createdAt: 1 },
        partialFilterExpression: { deletedAt: null, result: null }
    }
]

export async function apply(db) {
    for (const { collection, key, ...options } of indexes) {
        await db.collection(collection).createIndex(key, options)
    }
}

export async function verify(db) {
    for (const { collection, name, key, partialFilterExpression, unique } of indexes) {
        const existing = await db.collection(collection).indexes()
        const index = existing.find(
            (candidate) =>
                JSON.stringify(candidate.key) === JSON.stringify(key) &&
                (!name || name === candidate.name) &&
                !!candidate.unique === !!unique
        )
        if (
            !index ||
            !isDeepStrictEqual(index.partialFilterExpression, partialFilterExpression) ||
            index.hidden ||
            index.expireAfterSeconds !== undefined
        ) {
            throw new OperationError(
                `Expected index missing or changed: ${collection}.${JSON.stringify(key)}`
            )
        }
    }
}
