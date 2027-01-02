import type { Document, ObjectId } from 'mongodb'

export abstract class BaseDocument {
    createdAt: Temporal.Instant
    id: string
    updatedAt: Temporal.Instant
}

export abstract class SoftDeleteDocument extends BaseDocument {
    deletedAt: Temporal.Instant | null
}

export type StoredDocument<T> = Omit<T, 'id'> & Document & { __v: number; _id: ObjectId }

export type VersionedDocument<T> = T & { __v: number }
