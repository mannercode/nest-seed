import { BadRequestException } from '@nestjs/common'
import { ObjectId, type Document, type Filter } from 'mongodb'
import { escapeRegExp, uniq } from '@mannercode/utils'
import { Assume, DateUtil } from '#common/utils'
import { MongoErrors } from './errors.js'

export const newObjectId = () => new ObjectId()
export const newObjectIdString = () => newObjectId().toHexString()

export const objectId = (id: string | ObjectId) => {
    if (id instanceof ObjectId) return id
    if (!ObjectId.isValid(id)) {
        throw new BadRequestException(MongoErrors.InvalidObjectId(id))
    }
    return new ObjectId(id)
}

export const objectIds = (ids: Array<ObjectId | string>) => ids.map((id) => objectId(id))

export function mongoToPublic<T>(doc: Document): T
export function mongoToPublic<T>(doc: null | Document): null | T
export function mongoToPublic<T>(doc: null | Document): null | T {
    if (!doc) return null
    const { _id, ...fields } = doc
    const result = decodeMongoValues(fields) as Document
    // projection으로 ID를 제외한 결과에는 id를 추가하지 않는다.
    if (_id !== undefined) {
        result.id =
            typeof _id?.toHexString === 'function' ? _id.toHexString() : decodeMongoValues(_id)
    }
    return result as T
}

export function mongoArrayToPublic<T>(docs: Document[]): T[] {
    return docs.map((doc) => mongoToPublic<T>(doc))
}

export function withoutPublicId<T extends object>(doc: T & { id?: string }): Document {
    const stored = { ...doc }
    delete stored.id
    return encodeMongoDocument(stored)
}

/** MongoDB driver에 전달하기 전에 Temporal 값을 BSON으로 저장할 수 있는 값으로 바꾼다. */
export function encodeMongoValues(value: unknown): unknown {
    if (value instanceof Temporal.Instant) return DateUtil.toDate(value)
    if (value instanceof Temporal.PlainDate) return DateUtil.plainDateToDate(value)
    if (Array.isArray(value)) return value.map(encodeMongoValues)
    if (!isEncodableRecord(value)) return value

    return Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [key, encodeMongoValues(nested)])
    )
}

export function encodeMongoDocument(value: object): Document {
    return encodeMongoValues(value) as Document
}

function isEncodableRecord(value: unknown): value is Record<string, unknown> {
    if (
        value === null ||
        typeof value !== 'object' ||
        Object.prototype.toString.call(value) !== '[object Object]'
    ) {
        return false
    }

    return !('_bsontype' in value) && !('toBSON' in value && typeof value.toBSON === 'function')
}

/** BSON Date로 저장된 날짜 전용 필드를 PlainDate로 정규화한다. */
export function plainDateFromMongo(
    value: Date | Temporal.Instant | Temporal.PlainDate
): Temporal.PlainDate {
    if (value instanceof Temporal.PlainDate) return DateUtil.plainDateFromInput(value)
    if (value instanceof Temporal.Instant) return DateUtil.toPlainDate(DateUtil.toDate(value))
    return DateUtil.toPlainDate(value)
}

export function decodeMongoValues(value: unknown): unknown {
    if (value instanceof ObjectId) return value.toHexString()
    if (value instanceof Date) return DateUtil.fromDate(value)
    if (Array.isArray(value)) return value.map(decodeMongoValues)
    if (!isPlainObject(value)) return value

    return Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [key, decodeMongoValues(nested)])
    )
}

function isPlainObject(value: unknown): value is Document {
    if (value === null || typeof value !== 'object') return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

export function isDuplicateKeyError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}

export type QueryBuilderOptions = { allowEmpty?: boolean }

export class QueryBuilder {
    private query: Record<string, any> = {}

    addEquals(field: string, value?: any): this {
        if (value !== undefined && value !== null) this.query[field] = value
        return this
    }

    addId(field: string, id?: string): this {
        if (id) this.query[field] = objectId(id)
        return this
    }

    addIn(field: string, values?: string[]): this {
        if (values !== undefined) {
            const uniqueValues = uniq(values)
            Assume.equalLength(
                uniqueValues,
                values,
                `Duplicate ${String(field)} detected and removed: ${values}`
            )
            this.query[field] = { $in: uniqueValues }
        }
        return this
    }

    addRange(field: string, range?: { end?: Temporal.Instant; start?: Temporal.Instant }): this {
        if (range) {
            const { end, start } = range
            if (start && end) this.query[field] = { $gte: start, $lte: end }
            else if (start) this.query[field] = { $gte: start }
            else if (end) this.query[field] = { $lte: end }
        }
        return this
    }

    addLiteralMatch(
        field: string,
        value?: string,
        options?: { caseSensitive?: boolean; prefix?: boolean }
    ): this {
        if (value) {
            const pattern = options?.prefix ? '^' + escapeRegExp(value) : escapeRegExp(value)
            this.query[field] = options?.caseSensitive
                ? new RegExp(pattern)
                : new RegExp(pattern, 'i')
        }
        return this
    }

    /** @deprecated addLiteralMatch를 사용한다. */
    addRegex(...args: Parameters<QueryBuilder['addLiteralMatch']>): this {
        return this.addLiteralMatch(...args)
    }

    build({ allowEmpty }: QueryBuilderOptions = {}): Filter<Document> {
        if (!allowEmpty && Object.keys(this.query).length === 0) {
            throw new BadRequestException(MongoErrors.FiltersRequired())
        }
        return encodeMongoDocument(this.query)
    }
}
