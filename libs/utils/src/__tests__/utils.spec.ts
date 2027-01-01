import {
    countBy,
    defaultTo,
    differenceWith,
    errorMessageOr,
    escapeRegExp,
    getByPath,
    maxBy,
    minBy,
    omit,
    orderBy,
    parseIsoDate,
    parseUtcInstant,
    pick,
    pickBy,
    sleep,
    sortBy,
    sumBy,
    uniq
} from '#utils'

describe('parseIsoDate', () => {
    it('네 자리를 넘는 연도도 같은 달력 날짜로 복원한다', () => {
        expect(parseIsoDate('+010000-01-02').equals({ year: 10000, month: 1, day: 2 })).toBe(true)
    })

    it('시각이 포함된 날짜이면 SyntaxError를 던진다', () => {
        expect(() => parseIsoDate('2024-02-29T00:00:00')).toThrow(SyntaxError)
    })

    it('달력에 없는 날짜이면 RangeError를 던진다', () => {
        expect(() => parseIsoDate('2023-02-29')).toThrow(RangeError)
    })
})

describe('parseUtcInstant', () => {
    it('UTC 시각에서 밀리초 미만을 버린다', () => {
        expect(parseUtcInstant('1970-01-01T00:00:00.123999999Z').epochNanoseconds).toBe(
            123_000_000n
        )
    })

    it('UTC를 나타내는 Z 대신 오프셋이 있으면 SyntaxError를 던진다', () => {
        expect(() => parseUtcInstant('1970-01-01T00:00:00+09:00')).toThrow(SyntaxError)
    })
})

describe('sleep', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it('주어진 시간이 지난 뒤 완료된다', async () => {
        const completed = vi.fn()
        const sleeping = sleep(10).then(completed)

        await vi.advanceTimersByTimeAsync(9)
        expect(completed).not.toHaveBeenCalled()

        await vi.advanceTimersByTimeAsync(1)
        await sleeping
        expect(completed).toHaveBeenCalledTimes(1)
    })
})

describe('errorMessageOr', () => {
    it('Error 인스턴스이면 오류 메시지를 반환한다', () => {
        expect(errorMessageOr(new TypeError('업로드 실패'), '요청 실패')).toBe('업로드 실패')
    })

    it('message 속성이 있어도 Error가 아니면 지정한 기본값을 반환한다', () => {
        expect(errorMessageOr({ message: '업로드 실패' }, '요청 실패')).toBe('요청 실패')
    })
})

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
        { path: 'groups[1].items[0].id', expected: 2 }
    ])('$path 경로의 값을 반환한다', ({ path, expected }) => {
        const input = {
            a: { b: { c: 3 } },
            groups: [{ items: [{ id: 1 }] }, { items: [{ id: 2 }, { id: 4 }] }]
        }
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

    it('원본을 유지하고 지정된 키를 제외한 객체를 반환한다', () => {
        const input = { a: 1, b: 2, c: 3 }
        expect(omit(input, ['b'])).toStrictEqual({ a: 1, c: 3 })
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

    it('나이 오름차순으로 정렬하고 나이가 같으면 이름 내림차순으로 정렬한다', () => {
        const input = [...items(), { age: 20, name: 'b' }]
        expect(orderBy(input, ['age', 'name'], ['asc', 'desc'])).toEqual([
            { age: 20, name: 'b' },
            { age: 20, name: 'a' },
            { age: 30, name: 'b' },
            { age: 30, name: 'a' }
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

describe('differenceWith', () => {
    it('절댓값이 비교 대상 중 하나와 일치하면 제외하고 나머지는 원래 순서로 반환한다', () => {
        const excluded = [{ v: 2 }, { v: 4 }]
        const result = differenceWith([3, -2, 1, 4], excluded, (a, b) => Math.abs(a) === b.v)
        expect(result).toEqual([3, 1])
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
    it('값과 키가 모두 조건을 만족하는 항목만 남긴다', () => {
        const result = pickBy({ a: 0, b: 0, c: 1 }, (value, key) => value === 0 && key !== 'b')
        expect(result).toStrictEqual({ a: 0 })
    })

    it('null을 제외할 때 프로토타입을 바꾸지 않고 __proto__·constructor 키를 보존한다', () => {
        const source = { ['__proto__']: { value: 1 }, constructor: 'data', omit: null }
        const result = pickBy(source, (value) => value !== null)

        expect(Object.keys(result)).toEqual(['__proto__', 'constructor'])
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
        expect(result).toEqual({ ['__proto__']: { value: 1 }, constructor: 'data' })
    })
})
