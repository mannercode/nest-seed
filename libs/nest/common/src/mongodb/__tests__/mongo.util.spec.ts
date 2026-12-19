import { assignIfDefined, mapDocToDto } from '#common/utils'
import { z } from 'zod'
import { BadRequestException, Logger } from '@nestjs/common'
import { Decimal128, ObjectId, UUID } from 'mongodb'
import {
    decodeMongoValues,
    encodeMongoDocument,
    encodeMongoValues,
    isDuplicateKeyError,
    mongoArrayToPublic,
    mongoToPublic,
    newObjectIdString,
    objectId,
    objectIds,
    plainDateFromMongo,
    QueryBuilder,
    withoutPublicId
} from '#common/mongodb'

describe('newObjectIdString, objectId, objectIds', () => {
    it('새로운 문자열 ObjectId를 만든다', () => {
        const first = newObjectIdString()
        const second = newObjectIdString()

        expect(first).toMatch(/^[0-9a-f]{24}$/)
        expect(second).not.toBe(first)
    })

    it('ObjectId를 변환하면 같은 객체를 반환한다', () => {
        const id = new ObjectId()
        expect(objectId(id)).toBe(id)
    })

    it('유효한 ID 문자열을 변환하면 같은 ID의 ObjectId를 반환한다', () => {
        const id = new ObjectId()
        expect(objectId(id.toHexString())).toEqual(id)
    })

    it('목록에 ObjectId와 ID 문자열이 섞여 있으면 모두 ObjectId로 반환한다', () => {
        const first = new ObjectId()
        const second = new ObjectId()
        expect(objectIds([first, second.toHexString()])).toEqual([first, second])
    })

    it('빈 ID 목록을 변환하면 빈 배열을 반환한다', () => {
        expect(objectIds([])).toEqual([])
    })

    it('유효하지 않은 ID 문자열을 변환하면 BadRequestException을 던진다', () => {
        expect(() => objectId('invalid-id')).toThrow(BadRequestException)
    })

    it('목록에 유효하지 않은 ID가 있으면 예외를 던진다', () => {
        expect(() => objectIds([newObjectIdString(), 'invalid-id'])).toThrow('not a valid ObjectId')
    })
})

describe('mongoToPublic, mongoArrayToPublic, withoutPublicId, encodeMongoValues, plainDateFromMongo', () => {
    it.each(['buddhist', 'japanese', 'hebrew'])(
        '%s 달력의 날짜를 BSON에서 복원하거나 직접 변환하면 같은 ISO 날짜를 반환한다',
        (calendar) => {
            const date = Temporal.PlainDate.from('2025-01-01').withCalendar(calendar)
            const stored = encodeMongoValues(date) as Date
            const restored = plainDateFromMongo(stored)
            const native = plainDateFromMongo(date)

            expect(stored.toISOString()).toBe('2025-01-01T00:00:00.000Z')
            expect(restored.toString()).toBe('2025-01-01')
            expect(restored.calendarId).toBe('iso8601')
            expect(native.equals(restored)).toBe(true)
        }
    )

    it('원본을 변경하지 않고 _id를 문자열 id로 교체한다', () => {
        const _id = new ObjectId()
        const doc = { _id, name: 'sample' }

        const mapped = mongoToPublic<{ id: string; name: string }>(doc)

        expect(mapped).toStrictEqual({ id: _id.toHexString(), name: 'sample' })
        expect(doc).toEqual({ _id, name: 'sample' })
        expect(doc._id).toBe(_id)
    })

    it('_id가 BSON UUID이면 UUID 문자열을 반환한다', () => {
        const uuid = new UUID()
        expect(mongoToPublic({ _id: uuid })).toEqual({ id: uuid.toHexString() })
    })

    it('투영된 _id가 null이면 id에 null을 유지한다', () => {
        expect(mongoToPublic({ _id: null })).toEqual({ id: null })
    })

    it('변환할 문서가 null이면 null을 반환한다', () => {
        expect(mongoToPublic(null)).toBeNull()
    })

    it('문서 배열을 변환하면 각 ObjectId를 문자열 ID로 반환한다', () => {
        const first = new ObjectId()
        const second = new ObjectId()
        expect(mongoArrayToPublic([{ _id: first }, { _id: second }])).toStrictEqual([
            { id: first.toHexString() },
            { id: second.toHexString() }
        ])
    })

    it('문서에 _id가 없으면 id 필드를 추가하지 않는다', () => {
        expect(mongoToPublic({ name: 'sample' })).toStrictEqual({ name: 'sample' })
    })

    it('중첩된 ObjectId도 문자열로 반환하고 원본과 다른 BSON 값은 보존한다', () => {
        const _id = new ObjectId()
        const relatedId = new ObjectId()
        const decimal = Decimal128.fromString('12.34')
        const nested = Object.assign(Object.create(null), { relatedId })
        const doc = { _id, decimal, history: [nested, null], relatedId }

        expect(mongoToPublic(doc)).toEqual({
            decimal,
            history: [{ relatedId: relatedId.toHexString() }, null],
            id: _id.toHexString(),
            relatedId: relatedId.toHexString()
        })
        expect(doc.relatedId).toBe(relatedId)
        expect(nested.relatedId).toBe(relatedId)
        expect(decodeMongoValues(decimal)).toBe(decimal)
    })

    it('저장용 복사본에서는 public id만 제거한다', () => {
        const input = { id: 'public', name: 'sample' }

        expect(withoutPublicId(input)).toStrictEqual({ name: 'sample' })
        expect(input).toEqual({ id: 'public', name: 'sample' })
    })

    it('BSON Date로 변환하면 Instant의 시각을 유지하고 PlainDate는 UTC 자정으로 저장한다', () => {
        const at = Temporal.Instant.from('2025-01-01T12:34:56.789Z')
        const date = Temporal.PlainDate.from('2025-01-01')
        expect(encodeMongoValues({ at, date })).toEqual({
            at: new Date('2025-01-01T12:34:56.789Z'),
            date: new Date('2025-01-01T00:00:00.000Z')
        })
    })

    it('DTO class 내부의 Temporal은 변환하고 BSON 원자값은 보존한다', () => {
        class NestedDto {
            at = Temporal.Instant.from('2025-01-01T12:34:56.789Z')
        }

        const id = new ObjectId()
        const decimal = Decimal128.fromString('12.34')
        const customBson = { toBSON: () => ({ value: 'serialized by the driver' }) }
        const encoded = encodeMongoValues({ customBson, decimal, id, nested: new NestedDto() })

        expect(encoded).toEqual({
            customBson,
            decimal,
            id,
            nested: { at: new Date('2025-01-01T12:34:56.789Z') }
        })
        expect(encodeMongoValues(id)).toBe(id)
        expect(encodeMongoValues(decimal)).toBe(decimal)
        expect(encodeMongoValues(customBson)).toBe(customBson)
    })

    it('BSON Date timestamp를 Instant로 복원한다', () => {
        const _id = new ObjectId()
        const mapped = mongoToPublic<{
            at: Temporal.Instant
            history: Array<{ at: Temporal.Instant }>
            id: string
        }>({
            _id,
            at: new Date('2025-01-01T12:34:56.789Z'),
            history: [{ at: new Date('2025-01-01T12:34:56.789Z') }]
        })

        expect(mapped.at).toBeInstanceOf(Temporal.Instant)
        expect(mapped.at.toString()).toBe('2025-01-01T12:34:56.789Z')
        expect(mapped.history[0]?.at).toBeInstanceOf(Temporal.Instant)
    })

    it('ISO 달력의 PlainDate를 복원하면 같은 객체를 반환한다', () => {
        const date = Temporal.PlainDate.from('2025-01-01')
        expect(plainDateFromMongo(date)).toBe(date)
    })

    it.each([
        { type: 'Instant', value: Temporal.Instant.from('2025-01-01T00:00:00.000Z') },
        { type: 'Date', value: new Date('2025-01-01T23:59:59.999Z') }
    ])('$type 객체를 복원하면 UTC 날짜에 해당하는 PlainDate를 반환한다', ({ value }) => {
        expect(plainDateFromMongo(value).toString()).toBe('2025-01-01')
    })
})

describe('MongoDB 문서 값 변환', () => {
    it('필드명이나 조건식에서 ID 타입을 추측하지 않는다', () => {
        const id = newObjectIdString()
        const at = Temporal.Instant.from('2025-01-01T00:00:00Z')
        const document = {
            $and: [{ _id: id }, { _id: { $in: [id] } }],
            $setOnInsert: { _id: id, createdAt: at },
            userId: id
        }
        expect(encodeMongoDocument(document)).toEqual({
            $and: [{ _id: id }, { _id: { $in: [id] } }],
            $setOnInsert: { _id: id, createdAt: new Date('2025-01-01T00:00:00Z') },
            userId: id
        })
        expect(document.$setOnInsert.createdAt).toBe(at)
        expect(encodeMongoDocument({ _id: 'group-key' })).toEqual({ _id: 'group-key' })
    })
})

describe('QueryBuilder', () => {
    let builder: QueryBuilder

    beforeEach(() => {
        builder = new QueryBuilder()
    })

    it.each([undefined, null])('동등 조건의 값이 %s이면 조건을 생략한다', (value) => {
        expect(builder.addEquals('value', value).build({ allowEmpty: true })).toStrictEqual({})
    })

    it.each([0, false, ''])('동등 조건의 값이 %j이면 해당 값을 유지한다', (value) => {
        expect(builder.addEquals('value', value).build()).toEqual({ value })
    })

    it('ID 문자열로 조건을 추가하면 ObjectId로 변환한다', () => {
        const id = new ObjectId()
        expect(builder.addId('_id', id.toHexString()).build()).toEqual({ _id: id })
    })

    it('ID가 없으면 조건을 생략한다', () => {
        expect(builder.addId('_id').build({ allowEmpty: true })).toStrictEqual({})
    })

    it('in 조건의 값에 중복이 있으면 중복을 제거하고 경고를 기록한다', () => {
        const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined)
        expect(builder.addIn('entityId', ['a', 'a', 'b']).build()).toEqual({
            entityId: { $in: ['a', 'b'] }
        })
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Duplicate entityId'))
    })

    it('in 조건의 빈 목록은 유지하고 값이 없는 조건은 생략한다', () => {
        const filter = builder.addIn('x', []).addIn('y').build()
        expect(filter).toStrictEqual({ x: { $in: [] } })
    })

    it.each([
        {
            condition: '날짜 범위에 시작과 끝 시각이 모두 있으면',
            range: {
                start: Temporal.Instant.from('2025-01-01T00:00:00Z'),
                end: Temporal.Instant.from('2025-01-02T00:00:00Z')
            },
            expected: {
                $gte: new Date('2025-01-01T00:00:00Z'),
                $lte: new Date('2025-01-02T00:00:00Z')
            }
        },
        {
            condition: '날짜 범위에 시작 시각만 있으면',
            range: { start: Temporal.Instant.from('2025-01-01T00:00:00Z') },
            expected: { $gte: new Date('2025-01-01T00:00:00Z') }
        },
        {
            condition: '날짜 범위에 끝 시각만 있으면',
            range: { end: Temporal.Instant.from('2025-01-02T00:00:00Z') },
            expected: { $lte: new Date('2025-01-02T00:00:00Z') }
        }
    ])('$condition 지정한 경계를 조건에 포함한다', ({ range, expected }) => {
        expect(builder.addRange('at', range).build()).toStrictEqual({ at: expected })
    })

    it.each([
        { condition: '날짜 범위를 지정하지 않으면', range: undefined },
        { condition: '날짜 범위가 빈 객체이면', range: {} }
    ])('$condition 범위 조건을 생략한다', ({ range }) => {
        expect(builder.addRange('at', range).build({ allowEmpty: true })).toStrictEqual({})
    })

    it.each([
        {
            condition: '옵션이 없으면 특수문자를 이스케이프하고 대소문자를 구분하지 않는다',
            value: '.*',
            options: undefined,
            expected: /\.\*/i
        },
        {
            condition: '접두어 일치를 지정하면 문자열 시작 부분에만 일치한다',
            value: 'a.b',
            options: { prefix: true },
            expected: /^a\.b/i
        },
        {
            condition: '대소문자 구분을 지정하면 대소문자가 같은 문자열에만 일치한다',
            value: 'Text',
            options: { caseSensitive: true },
            expected: /Text/
        },
        {
            condition: '접두어 일치와 대소문자 구분을 함께 적용한다',
            value: 'Text',
            options: { caseSensitive: true, prefix: true },
            expected: /^Text/
        }
    ])('정규식 검색에서 $condition', ({ value, options, expected }) => {
        expect(builder.addRegex('name', value, options).build()).toEqual({ name: expected })
    })

    it('검색어가 없으면 정규식 조건을 생략한다', () => {
        expect(builder.addRegex('name').build({ allowEmpty: true })).toStrictEqual({})
    })

    it('빈 필터를 허용하지 않고 검색 조건이 비어 있으면 예외를 던진다', () => {
        expect(() => builder.build()).toThrow(BadRequestException)
    })
})

describe('isDuplicateKeyError', () => {
    it.each([
        { condition: '오류 코드가 11000이면', input: { code: 11000 }, expected: true },
        { condition: '오류 코드가 11000이 아니면', input: { code: 121 }, expected: false },
        { condition: '오류 객체에 code가 없으면', input: { message: 'error' }, expected: false },
        { condition: '오류 값이 null이면', input: null, expected: false },
        { condition: '오류 값이 문자열이면', input: 'error', expected: false }
    ])('$condition `$expected`를 반환한다', ({ input, expected }) => {
        expect(isDuplicateKeyError(input)).toBe(expected)
    })
})

describe('assignIfDefined, mapDocToDto', () => {
    const SampleSchema = z.strictObject({
        id: z.string(),
        name: z.string(),
        optional: z.boolean().optional()
    })

    it.each([
        {
            condition: '복사할 값이 문자열이면',
            value: 'new',
            initial: 'old',
            expected: 'new',
            result: '새 문자열로 바꾼다'
        },
        {
            condition: '복사할 값이 null이면',
            value: null,
            initial: 'old',
            expected: null,
            result: 'null로 바꾼다'
        },
        {
            condition: '복사할 값이 undefined이면',
            value: undefined,
            initial: 'new',
            expected: 'new',
            result: '기존 값을 유지한다'
        }
    ])('$condition $result', ({ value, initial, expected }) => {
        const target: { email: string; id: string; name: string | null } = {
            email: 'old',
            id: 'old',
            name: initial
        }
        assignIfDefined(target, { name: value }, 'name')
        expect(target).toEqual({ email: 'old', id: 'old', name: expected })
    })

    it('변환 함수를 지정하면 변환한 문자열을 저장한다', () => {
        const target = { email: 'old', id: 'old', name: 'old' }
        assignIfDefined(target, { id: '123' }, 'id', (id) => 'obj:' + id)
        expect(target).toEqual({ email: 'old', id: 'obj:123', name: 'old' })
    })

    it('복사할 값이 null이면 변환 함수에 null을 전달하고 변환한 값을 저장한다', () => {
        const source: { name: string | null | undefined } = { name: null }
        const target = { name: 'old' }
        assignIfDefined(target, source, 'name', (value) => {
            expectTypeOf(value).toEqualTypeOf<string | null>()
            return value === null ? 'empty' : value.toUpperCase()
        })
        expect(target.name).toBe('empty')
    })

    describe('문자열을 숫자 필드에 복사하면', () => {
        it('숫자를 반환하는 변환 함수가 필요하다', () => {
            const target = { count: 0 }
            const source = { count: '2' }
            const assignCount = assignIfDefined<typeof target, typeof source, 'count'>
            type Args = Parameters<typeof assignCount>
            type Fields = [typeof target, typeof source, 'count']

            expectTypeOf<Fields>().not.toExtend<Args>()
            expectTypeOf<[...Fields, (value: string) => string]>().not.toExtend<Args>()
            assignCount(target, source, 'count', Number)
            expect(target.count).toBe(2)
        })
    })

    it('스키마에 선언한 필드만 DTO로 매핑한다', () => {
        const dto = mapDocToDto(
            { extra: true, id: 'id', name: 'name', optional: undefined },
            SampleSchema
        )

        expect(dto).toStrictEqual({ id: 'id', name: 'name', optional: undefined })
    })
})
