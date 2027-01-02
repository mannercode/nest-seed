import { isDeepStrictEqual } from 'node:util'

type TemporalValue = { equals?(other: unknown): boolean; toString(): string }
type TemporalEntry = { tag: string; value: TemporalValue }
type EqualitySnapshot = {
    value: object
    properties: Map<PropertyKey, unknown>
    temporalId: number | undefined
    entries?: Map<unknown, unknown> | Set<unknown>
}

export function isEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true

    const temporals: TemporalEntry[] = []
    return isDeepStrictEqual(createSnapshot(a, temporals), createSnapshot(b, temporals))
}

// Node가 구분하지 못하는 Temporal 값은 양쪽에서 같은 값에 같은 번호를 부여한다.
function getTemporalId(value: object, temporals: TemporalEntry[]) {
    const tag = Object.prototype.toString.call(value)
    if (!tag.startsWith('[object Temporal.')) return undefined

    // 시간대 별칭처럼 문자열이 달라도 equals가 같은 값으로 보는 경우가 있다.
    const index = temporals.findIndex(
        (entry) =>
            entry.tag === tag &&
            (typeof entry.value.equals === 'function'
                ? entry.value.equals(value)
                : entry.value.toString() === value.toString())
    )
    if (index !== -1) return index
    temporals.push({ tag, value })
    return temporals.length - 1
}

function createSnapshot(root: unknown, temporals: TemporalEntry[]) {
    const seen = new WeakMap<object, EqualitySnapshot>()

    function visit(value: unknown): unknown {
        if (typeof value !== 'object' || value === null) return value
        const previous = seen.get(value)
        if (previous) return previous

        const result: EqualitySnapshot = {
            value,
            properties: new Map(),
            temporalId: getTemporalId(value, temporals)
        }
        seen.set(value, result)
        for (const key of Reflect.ownKeys(value)) {
            if (Object.prototype.propertyIsEnumerable.call(value, key)) {
                result.properties.set(key, visit(Reflect.get(value, key)))
            }
        }
        if (value instanceof Map) {
            result.entries = new Map(
                Array.from(value, ([key, entry]) => [visit(key), visit(entry)])
            )
        } else if (value instanceof Set) {
            result.entries = new Set(Array.from(value, visit))
        }
        return result
    }

    return visit(root)
}
