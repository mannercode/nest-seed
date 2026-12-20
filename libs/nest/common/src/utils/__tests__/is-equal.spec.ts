import { instant } from '@mannercode/nest-testing'
import { isEqual } from '#common/utils'

describe('isEqual', () => {
    it('같은 객체를 비교하면 getter를 실행하지 않고 true를 반환한다', () => {
        let reads = 0
        const input = {
            get value() {
                return ++reads
            }
        }
        expect(isEqual(input, input)).toBe(true)
        expect(reads).toBe(0)
    })

    it.each([
        ['두 수가 같으면', 1, 1],
        ['두 값이 모두 null이면', null, null],
        ['두 값이 모두 NaN이면', NaN, NaN],
        ['두 배열의 요소가 모두 같으면', [1, 2], [1, 2]],
        ['두 객체의 키와 값이 모두 같으면', { a: 1 }, { a: 1 }],
        ['두 객체의 중첩 배열까지 같으면', { a: [1] }, { a: [1] }],
        ['두 Date의 시각이 같으면', new Date(0), new Date(0)]
    ])('%s true를 반환한다', (_, first, second) => {
        expect(isEqual(first, second)).toBe(true)
    })

    it.each([
        ['두 수가 다르면', 1, 2],
        ['첫 값이 0이고 둘째 값이 -0이면', 0, -0],
        ['두 문자열이 다르면', 'a', 'b'],
        ['한 값이 null이고 다른 값이 undefined이면', null, undefined],
        ['한 값이 수이고 다른 값이 문자열이면', 1, '1'],
        ['한 값이 수이고 다른 값이 null이면', 1, null],
        ['두 배열의 요소가 하나라도 다르면', [1, 2], [1, 3]],
        ['두 배열의 길이가 다르면', [1], [1, 2]],
        ['두 객체의 값이 다르면', { a: 1 }, { a: 2 }],
        ['두 객체의 키 개수가 다르면', { a: 1 }, { a: 1, b: 2 }],
        ['첫 값이 빈 배열이고 둘째 값이 빈 객체이면', [], {}],
        ['첫 값이 빈 객체이고 둘째 값이 빈 배열이면', {}, []],
        ['두 객체의 프로토타입이 다르면', Object.create(null), {}],
        ['두 Date의 시각이 다르면', new Date(0), new Date(1)],
        ['두 Map의 키와 값이 다르면', new Map([['a', 1]]), new Map([['b', 2]])]
    ])('%s false를 반환한다', (_, first, second) => {
        expect(isEqual(first, second)).toBe(false)
    })

    function cyclicObject(fields: Record<PropertyKey, unknown>) {
        fields.self = fields
        return fields
    }

    it('두 순환 참조 객체의 구조와 값이 같으면 true를 반환한다', () => {
        expect(isEqual(cyclicObject({ x: 1 }), cyclicObject({ x: 1 }))).toBe(true)
    })

    it('두 Instant의 시각이 다르면 false를 반환한다', () => {
        expect(isEqual(instant(0), instant(1))).toBe(false)
    })

    it('두 PlainDate의 날짜가 다르면 false를 반환한다', () => {
        const first = Temporal.PlainDate.from('2026-08-30')
        const second = Temporal.PlainDate.from('2026-08-31')
        expect(isEqual(first, second)).toBe(false)
    })

    it('한 값이 Instant이고 다른 값이 PlainDate이면 false를 반환한다', () => {
        const date = Temporal.PlainDate.from('2026-08-30')
        expect(isEqual(instant('2026-08-30T00:00:00Z'), date)).toBe(false)
    })

    it('PlainDate와 빈 객체는 순서를 바꿔 비교해도 false를 반환한다', () => {
        const date = Temporal.PlainDate.from('2026-08-30')
        expect(isEqual(date, {})).toBe(false)
        expect(isEqual({}, date)).toBe(false)
    })

    it.each([
        { condition: '같으면', other: 'P1D', expected: true },
        { condition: '다르면', other: 'P2D', expected: false }
    ])('두 Duration의 기간이 $condition `$expected`를 반환한다', ({ other, expected }) => {
        expect(isEqual(Temporal.Duration.from('P1D'), Temporal.Duration.from(other))).toBe(expected)
    })

    it.each([
        { condition: '같으면', time: 0, expected: true },
        { condition: '다르면', time: 1, expected: false }
    ])('객체 안 배열의 Instant 시각이 $condition `$expected`를 반환한다', ({ time, expected }) => {
        expect(isEqual({ at: [instant(0)] }, { at: [instant(time)] })).toBe(expected)
    })

    it('Instant와 시각 문자열이 들어 있는 배열을 비교하면 false를 반환한다', () => {
        const first = instant(0)
        expect(isEqual([first], [first.toString()])).toBe(false)
    })

    it('두 Set에 같은 Instant들이 서로 다른 순서로 들어 있으면 true를 반환한다', () => {
        const first = new Set([instant(0), instant(1)])
        const second = new Set([instant(1), instant(0)])
        expect(isEqual(first, second)).toBe(true)
    })

    it('두 Set의 Instant 시각이 다르면 false를 반환한다', () => {
        expect(isEqual(new Set([instant(0)]), new Set([instant(1)]))).toBe(false)
    })

    it('두 Set에서 같은 시각을 가리키는 Instant의 개수가 다르면 false를 반환한다', () => {
        const first = new Set([instant(0), instant(0), instant(1)])
        const second = new Set([instant(0), instant(1), instant(1)])
        expect(isEqual(first, second)).toBe(false)
    })

    it('두 Map의 키로 쓴 Instant만 다르면 false를 반환한다', () => {
        const first = new Map([[instant(0), { at: instant(0) }]])
        const second = new Map([[instant(1), { at: instant(0) }]])
        expect(isEqual(first, second)).toBe(false)
    })

    it('두 Map의 값에 중첩된 Instant만 다르면 false를 반환한다', () => {
        const first = new Map([[instant(0), { at: instant(0) }]])
        const second = new Map([[instant(0), { at: instant(1) }]])
        expect(isEqual(first, second)).toBe(false)
    })

    it('두 Map의 Instant 키와 값이 별개 객체이지만 시각은 같으면 true를 반환한다', () => {
        const first = new Map([[instant(0), instant(1)]])
        const second = new Map([[instant(0), instant(1)]])
        expect(isEqual(first, second)).toBe(true)
    })

    it('같은 시각의 별개 Instant 키에 연결된 값이 다르면 false를 반환한다', () => {
        const first = new Map([
            [instant(0), instant(0)],
            [instant(0), instant(1)]
        ])
        const second = new Map([
            [instant(0), instant(2)],
            [instant(0), instant(1)]
        ])
        expect(isEqual(first, second)).toBe(false)
    })

    it('같은 시각의 별개 Instant 키에 연결된 값의 삽입 순서만 다르면 true를 반환한다', () => {
        const first = new Map([
            [instant(0), 'first'],
            [instant(0), 'second']
        ])
        const second = new Map([
            [instant(0), 'second'],
            [instant(0), 'first']
        ])
        expect(isEqual(first, second)).toBe(true)
    })

    it.each([
        { condition: '같으면', time: 0, expected: true },
        { condition: '다르면', time: 1, expected: false }
    ])(
        '두 순환 객체의 symbol 속성에 든 Instant 시각이 $condition `$expected`를 반환한다',
        ({ time, expected }) => {
            const at = Symbol('at')
            const first = cyclicObject({ [at]: instant(0) })
            const second = cyclicObject({ [at]: instant(time) })
            expect(isEqual(first, second)).toBe(expected)
        }
    )

    it('두 PlainMonthDay의 월일은 같지만 참조 연도가 다르면 false를 반환한다', () => {
        const first = new Temporal.PlainMonthDay(2, 29, 'iso8601', 2000)
        const second = new Temporal.PlainMonthDay(2, 29, 'iso8601', 1972)
        expect(isEqual([first], [second])).toBe(false)
    })

    it('ZonedDateTime을 비교하면 시간대의 별칭과 대표 이름을 같은 시간대로 본다', () => {
        const alias = Temporal.ZonedDateTime.from('2026-01-01T10:00-05:00[US/Eastern]')
        const primary = Temporal.ZonedDateTime.from('2026-01-01T10:00-05:00[America/New_York]')
        expect(isEqual(alias, primary)).toBe(true)
        expect(isEqual({ at: alias }, { at: primary })).toBe(true)
        expect(isEqual({ at: alias }, { at: primary.withTimeZone('UTC') })).toBe(false)
    })
})
