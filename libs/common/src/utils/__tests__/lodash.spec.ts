import { instant } from '@mannercode/testing'
import {
    countBy,
    defaultTo,
    differenceWith,
    escapeRegExp,
    getByPath,
    isEqual,
    maxBy,
    minBy,
    omit,
    orderBy,
    pick,
    pickBy,
    sortBy,
    sumBy,
    uniq
} from '#common/utils'

describe('defaultTo', () => {
    it.each([null, undefined, NaN])('값이 %s이면 기본값을 반환한다', (value) => {
        expect(defaultTo(value, 1)).toBe(1)
    })

    it.each([0, '', '값'])('값이 %j이면 원래 값을 유지한다', (value) => {
        expect(defaultTo(value, '기본값')).toBe(value)
    })
})

describe('getByPath', () => {
    it.each([
        { path: 'a.b.c', expected: 3 },
        { path: 'arr[0].id', expected: 1 }
    ])('$path 경로의 값을 반환한다', ({ path, expected }) => {
        const input = { a: { b: { c: 3 } }, arr: [{ id: 1 }] }
        expect(getByPath(input, path)).toBe(expected)
    })

    it.each([
        { condition: '마지막 키가 없으면', input: { a: { b: { d: 3 } } } },
        { condition: '대상 객체가 null이면', input: null },
        { condition: '경로 중간의 a가 null이면', input: { a: null } },
        { condition: '경로 중간의 b가 undefined이면', input: { a: { b: undefined } } }
    ])('$condition 기본값을 반환한다', ({ input }) => {
        expect(getByPath(input, 'a.b.c', 'fallback')).toBe('fallback')
    })
})

describe('omit', () => {
    it.each([null, undefined])('입력이 %s이면 undefined를 반환한다', (input) => {
        expect(omit<{ a: number }, 'a'>(input, ['a'])).toBeUndefined()
    })

    it('지정된 키를 제외한 객체를 반환한다', () => {
        expect(omit({ a: 1, b: 2, c: 3 }, ['b'])).toStrictEqual({ a: 1, c: 3 })
    })

    it('입력 객체를 변경하지 않는다', () => {
        const input = { a: 1, b: 2, c: 3 }
        omit(input, ['b'])
        expect(input).toEqual({ a: 1, b: 2, c: 3 })
    })
})

describe('pick', () => {
    it('지정된 키만 포함한 객체를 반환한다', () => {
        expect(pick({ a: 1, b: 2, c: 3 }, ['a', 'c'])).toStrictEqual({ a: 1, c: 3 })
    })

    it('선택할 키 중 객체에 없는 키가 있으면 존재하는 키만 반환한다', () => {
        const input: { a: number; b?: number } = { a: 1 }
        expect(pick(input, ['a', 'b'])).toStrictEqual({ a: 1 })
    })

    it('프로토타입을 바꾸지 않고 __proto__·constructor·symbol 키와 값을 보존한다', () => {
        const symbol = Symbol('field')
        const source = { ['__proto__']: { value: 1 }, constructor: 'data', [symbol]: 2 }
        const result = pick(source, ['__proto__', 'constructor', symbol])

        expect(Object.keys(result)).toEqual(['__proto__', 'constructor'])
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
        expect(result.__proto__).toEqual({ value: 1 })
        expect(result.constructor).toBe('data')
        expect(result[symbol]).toBe(2)
    })
})

describe('uniq', () => {
    it('첫 등장 순서를 유지하면서 중복 요소를 제거한다', () => {
        expect(uniq([3, 1, 1, 2, 1, 3])).toEqual([3, 1, 2])
    })
})

describe('sortBy', () => {
    it.each([
        { condition: '키 이름으로', key: 'name' as const },
        { condition: '키 추출 함수로', key: (item: { name: string }) => item.name }
    ])('$condition 정렬한다', ({ key }) => {
        const items = [{ name: 'c' }, { name: 'a' }, { name: 'b' }]
        expect(sortBy(items, key)).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c' }])
    })

    it('키의 값이 같은 항목들의 원래 순서를 유지한다', () => {
        const items = [
            { id: 'first', v: 1 },
            { id: 'second', v: 1 }
        ]
        expect(sortBy(items, 'v').map((item) => item.id)).toEqual(['first', 'second'])
    })

    it('빈 배열을 정렬하면 빈 배열을 반환한다', () => {
        expect(sortBy<{ name: string }>([], 'name')).toEqual([])
    })
})

describe('orderBy', () => {
    function items() {
        return [
            { age: 30, name: 'b' },
            { age: 20, name: 'a' },
            { age: 30, name: 'a' }
        ]
    }

    it('키 추출 함수와 방향 하나로 정렬한다', () => {
        const result = orderBy(items(), (item) => item.age, 'desc')
        expect(result.map((item) => item.age)).toEqual([30, 30, 20])
    })

    it('정렬 방향을 지정하지 않으면 오름차순으로 반환한다', () => {
        const result = orderBy([{ v: 3 }, { v: 1 }, { v: 2 }], ['v'])
        expect(result).toEqual([{ v: 1 }, { v: 2 }, { v: 3 }])
    })

    it('여러 키 이름과 여러 방향으로 정렬한다', () => {
        expect(orderBy(items(), ['age', 'name'], ['desc', 'asc'])).toEqual([
            { age: 30, name: 'a' },
            { age: 30, name: 'b' },
            { age: 20, name: 'a' }
        ])
    })

    it('정렬 방향 배열이 비어 있으면 모든 키를 오름차순으로 정렬한다', () => {
        expect(orderBy(items(), ['age', 'name'], [])).toEqual([
            { age: 20, name: 'a' },
            { age: 30, name: 'a' },
            { age: 30, name: 'b' }
        ])
    })
})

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

    it('두 Map의 Instant 키와 중첩된 Instant 값이 다르면 false를 반환한다', () => {
        const first = new Map([[instant(0), { at: instant(1) }]])
        const second = new Map([[instant(1), { at: instant(0) }]])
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

describe('differenceWith', () => {
    it('비교 함수로 차집합을 구한다', () => {
        const result = differenceWith([1, 2, 3], [{ v: 2 }], (a, b) => a === b.v)
        expect(result).toEqual([1, 3])
    })
})

describe('escapeRegExp', () => {
    it('정규식 특수문자를 이스케이프한다', () => {
        expect(escapeRegExp('[test](foo)')).toBe('\\[test\\]\\(foo\\)')
    })
})

describe('maxBy', () => {
    it('최대값 항목을 반환한다', () => {
        expect(maxBy([{ v: 1 }, { v: 3 }, { v: 2 }], (i) => i.v)).toEqual({ v: 3 })
    })

    it('빈 배열이면 undefined를 반환한다', () => {
        expect(maxBy([], (item: number) => item)).toBeUndefined()
    })
})

describe('minBy', () => {
    it('최소값 항목을 반환한다', () => {
        expect(minBy([{ v: 3 }, { v: 1 }, { v: 2 }], (i) => i.v)).toEqual({ v: 1 })
    })

    it('빈 배열이면 undefined를 반환한다', () => {
        expect(minBy([], (item: number) => item)).toBeUndefined()
    })
})

describe('countBy', () => {
    it('프로토타입을 바꾸지 않고 __proto__·constructor·toString을 키로 사용한다', () => {
        const counts = countBy(['constructor', 'constructor', '__proto__', 'toString'])
        expect(counts).toEqual({ constructor: 2, ['__proto__']: 1, toString: 1 })
        expect(Object.getPrototypeOf(counts)).toBe(Object.prototype)
    })

    it('키 함수로 그룹별 개수를 센다', () => {
        expect(countBy([6.1, 4.2, 6.3], (n) => String(Math.floor(n)))).toEqual({ '4': 1, '6': 2 })
    })

    it('키 함수를 지정하지 않으면 각 값을 키로 사용한다', () => {
        expect(countBy(['a', 'b', 'a'])).toEqual({ a: 2, b: 1 })
    })

    it('빈 배열이면 빈 객체를 반환한다', () => {
        expect(countBy([])).toStrictEqual({})
    })
})

describe('sumBy', () => {
    it('각 항목에서 추출한 값을 합산한다', () => {
        expect(sumBy([{ v: 1 }, { v: 2 }, { v: 3 }], (i) => i.v)).toBe(6)
    })

    it('빈 배열이면 0을 반환한다', () => {
        expect(sumBy([], (item: number) => item)).toBe(0)
    })
})

describe('pickBy', () => {
    it('조건 함수가 true를 반환하는 항목만 남긴다', () => {
        expect(pickBy({ a: 1, b: null, c: 3 }, (v) => v != null)).toStrictEqual({ a: 1, c: 3 })
    })

    it('null을 제외할 때 프로토타입을 바꾸지 않고 __proto__·constructor 키를 보존한다', () => {
        const source = { ['__proto__']: { value: 1 }, constructor: 'data', omit: null }
        const result = pickBy(source, (value) => value !== null)

        expect(Object.keys(result)).toEqual(['__proto__', 'constructor'])
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
        expect(result).toEqual({ ['__proto__']: { value: 1 }, constructor: 'data' })
    })
})
