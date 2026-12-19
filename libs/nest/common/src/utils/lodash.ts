import { isDeepStrictEqual } from 'node:util'

type TemporalValue = { equals?(other: unknown): boolean; toString(): string }
type TemporalEntry = { tag: string; value: TemporalValue; key: symbol }

type EqualitySnapshot = {
    value: object
    properties: Map<PropertyKey, unknown>
    temporal?: symbol
    entries?: Map<unknown, unknown> | Set<unknown>
}

function getTemporalTag(value: object): string | undefined {
    const tag = Object.prototype.toString.call(value)
    return tag.startsWith('[object Temporal.') ? tag : undefined
}

export function isEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true

    const temporals: TemporalEntry[] = []
    return isDeepStrictEqual(
        equalitySnapshot(a, new WeakMap(), temporals),
        equalitySnapshot(b, new WeakMap(), temporals)
    )
}

// Node의 기본 비교에서 빠지는 `Temporal` 값도 따로 비교한다.
// 열거 가능한 속성과 `Map`·`Set`의 원소를 확인하고 순환 참조도 유지한다.
function equalitySnapshot(
    value: unknown,
    seen: WeakMap<object, EqualitySnapshot>,
    temporals: TemporalEntry[]
): unknown {
    if (typeof value !== 'object' || value === null) return value
    if (seen.has(value)) return seen.get(value)

    const snapshot: EqualitySnapshot = { value, properties: new Map() }
    seen.set(value, snapshot)
    const tag = getTemporalTag(value)
    if (tag) {
        const temporal = value as TemporalValue
        // 별칭 시간대처럼 문자열은 달라도 equals가 같은 값으로 보는 경우를 보존한다.
        const previous = temporals.find(
            (entry) =>
                entry.tag === tag &&
                (typeof entry.value.equals === 'function'
                    ? entry.value.equals(temporal)
                    : entry.value.toString() === temporal.toString())
        )
        if (previous) {
            snapshot.temporal = previous.key
        } else {
            const key = Symbol(tag)
            temporals.push({ tag, value: temporal, key })
            snapshot.temporal = key
        }
    }
    for (const key of Reflect.ownKeys(value)) {
        if (Object.prototype.propertyIsEnumerable.call(value, key)) {
            snapshot.properties.set(key, equalitySnapshot(Reflect.get(value, key), seen, temporals))
        }
    }
    if (value instanceof Map) {
        snapshot.entries = new Map(
            [...value].map(([key, entry]) => [
                equalitySnapshot(key, seen, temporals),
                equalitySnapshot(entry, seen, temporals)
            ])
        )
    } else if (value instanceof Set) {
        snapshot.entries = new Set(
            [...value].map((entry) => equalitySnapshot(entry, seen, temporals))
        )
    }
    return snapshot
}
