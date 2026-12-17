import type { Serde } from '@restatedev/restate-sdk'
import { JsonUtil } from '#common/utils'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * `Temporal` 값을 기존 형식의 JSON 문자열로 저장한다.
 * 값을 읽는 쪽에서 DTO 스키마를 적용해 원래 타입으로 되돌린다.
 */
export const TemporalJsonSerde: Serde<unknown> = {
    contentType: 'application/json',
    deserialize: (data) => (data.length === 0 ? undefined : JSON.parse(decoder.decode(data))),
    serialize: (value) =>
        value === undefined ? new Uint8Array() : encoder.encode(JsonUtil.stringify(value))
}
