import inspector from 'node:inspector'

export type InstantInput = Temporal.Instant | number | string
export type PlainDateInput = Temporal.PlainDate | string

// `null`로 시작하는 상수는 값 자체가 중요하지 않은 테스트에서 필수 입력을 채울 때 쓴다.
// 모두 타입에 맞는 고정값이다. 실제 `null`을 검사할 때는 `null`을 직접 전달한다.
export const nullDate = new Date(0)
export const nullInstant = Temporal.Instant.fromEpochMilliseconds(0)
export const nullPlainDate = Temporal.PlainDate.from('1970-01-01')

/** 존재하지 않는 대상을 가리킬 때는 이 ID로 테스트 데이터를 만들지 않는다. */
export const nullObjectId = '000000000000000000000000'

export const oid = (value: number) => value.toString(16).padStart(24, '0')

/** 오프셋이 포함된 ISO 시각 문자열이나 epoch 밀리초로 Instant를 만든다. */
export function instant(value: InstantInput = 0): Temporal.Instant {
    if (value instanceof Temporal.Instant) return value
    if (typeof value === 'number') return Temporal.Instant.fromEpochMilliseconds(value)
    return Temporal.Instant.from(value)
}

/** 시간대 없는 날짜를 테스트에 사용할 수 있도록 PlainDate로 만든다. */
export function plainDate(value: PlainDateInput): Temporal.PlainDate {
    if (value instanceof Temporal.PlainDate) return value
    if (!/^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}$/.test(value)) {
        throw new RangeError(`Expected an ISO calendar date: ${value}`)
    }
    return Temporal.PlainDate.from(value)
}
export async function step(name: string, fn: () => Promise<void> | void): Promise<void> {
    try {
        await fn()
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`step "${name}" failed: ${message}`, {
            cause: error instanceof Error ? error : undefined
        })
    }
}
export const toAny = <T>(value: T) => value as any

export function withTestId(prefix: string) {
    const testId = process.env['TEST_ID']
    if (!testId) throw new Error('Environment variable TEST_ID is not defined')
    return `${prefix}-${testId}`
}

export function isDebuggingEnabled(): boolean {
    return inspector.url() !== undefined
}
