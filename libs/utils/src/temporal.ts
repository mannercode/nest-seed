const ISO_PLAIN_DATE = /^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}$/
const ISO_UTC_INSTANT = /^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/

/** 날짜만 허용한다. 형식 오류는 SyntaxError, 유효하지 않은 날짜는 RangeError로 구분한다. */
export function parseIsoDate(value: string): Temporal.PlainDate {
    if (!ISO_PLAIN_DATE.test(value)) throw new SyntaxError('Expected an ISO calendar date.')
    return Temporal.PlainDate.from(value)
}

/** UTC 시각을 저장·전송 정밀도에 맞춰 밀리초 단위로 복원한다. */
export function parseUtcInstant(value: string): Temporal.Instant {
    if (!ISO_UTC_INSTANT.test(value)) throw new SyntaxError('Expected an ISO 8601 UTC instant.')
    return Temporal.Instant.fromEpochMilliseconds(Temporal.Instant.from(value).epochMilliseconds)
}
