import type { Request } from 'express'
import { elapsedSinceRequestStart, markRequestStart } from '#common/logger'

describe('request-timing', () => {
    let now: number
    beforeEach(() => {
        now = 0
        vi.spyOn(performance, 'now').mockImplementation(() => now)
    })

    it('두 요청이 서로 다른 시각에 시작하면 각 요청의 시작 시각부터 경과 시간을 계산한다', () => {
        const reqA = {} as Request
        const reqB = {} as Request

        markRequestStart(reqA)
        now = 50
        markRequestStart(reqB)
        now = 70

        expect(elapsedSinceRequestStart(reqA)).toBe(70)
        expect(elapsedSinceRequestStart(reqB)).toBe(20)
    })

    it('같은 요청의 시작 시각을 다시 기록하면 마지막 기록부터 경과 시간을 계산한다', () => {
        const req = {} as Request

        markRequestStart(req)
        now = 30
        markRequestStart(req)
        now = 45

        expect(elapsedSinceRequestStart(req)).toBe(15)
    })

    it('요청의 시작 시각을 기록하지 않았으면 경과 시간으로 0을 반환한다', () => {
        now = 50
        expect(elapsedSinceRequestStart({} as Request)).toBe(0)
    })
})
