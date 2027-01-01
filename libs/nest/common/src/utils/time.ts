import { InternalServerErrorException } from '@nestjs/common'
import { ensure } from './validator.js'

const largerUnits = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }
const msPerUnit: Record<string, number> = { ...largerUnits, ms: 1 }
const timeToken = /(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(ms|s|m|h|d)/g
const timeFormat = new RegExp(String.raw`^${timeToken.source}(?:\s*${timeToken.source})*$`)

export class TimeUtil {
    /**
     * 밀리초 값을 `1d2h3m4s5ms`처럼 큰 단위부터 이어 붙인 문자열로 변환한다.
     * 0은 `0ms`, 음수는 toMs가 같은 값으로 읽도록 각 항목에 `-`를 붙인다.
     */
    static fromMs(milliseconds: number): string {
        if (milliseconds === 0) {
            return '0ms'
        }

        const sign = milliseconds < 0 ? '-' : ''
        let remainingMs = Math.abs(milliseconds)

        let result = ''
        for (const [unit, unitMs] of Object.entries(largerUnits)) {
            const amount = Math.floor(remainingMs / unitMs)
            // 큰 값의 나머지를 보존하려고 toMs와 같은 방식으로 계산해 뺀다.
            remainingMs -= amount * unitMs
            if (amount > 0) result += `${sign}${amount}${unit}`
        }
        if (remainingMs > 0) result += `${sign}${remainingMs}ms`

        return result
    }

    /**
     * `1d 2h`, `30m`, `500ms` 같은 시간 표현식을 밀리초로 변환한다.
     * 단위는 `ms`, `s`, `m`, `h`, `d`만 허용하며, 형식이 맞지 않으면 예외를 던진다.
     */
    static toMs(timeExpression: string): number {
        if (!timeFormat.test(timeExpression)) {
            throw new InternalServerErrorException('Internal server error', {
                cause: `Invalid time format(${timeExpression})`
            })
        }

        let totalMilliseconds = 0

        // 반올림 오차를 줄이려고 fromMs의 출력을 작은 단위부터 더한다.
        for (const [, amount, unit] of Array.from(timeExpression.matchAll(timeToken)).reverse()) {
            const unitMs = msPerUnit[ensure(unit)]
            totalMilliseconds += Number(amount) * ensure(unitMs)
        }

        return totalMilliseconds
    }
}
