import { InstantFromInputSchema, PlainDateFromInputSchema } from '#common/utils'

describe('InstantFromInputSchema, PlainDateFromInputSchema', () => {
    describe.each(['buddhist', 'japanese', 'hebrew'])(
        'PlainDate가 %s 달력으로 표현되어 있으면',
        (calendar) => {
            let input: Temporal.PlainDate
            beforeEach(() => {
                input = Temporal.PlainDate.from('2025-01-01').withCalendar(calendar)
            })
            it('스키마로 변환하면 같은 ISO 날짜를 반환하고 원본을 보존한다', () => {
                const output = PlainDateFromInputSchema.parse(input)

                expect(output.calendarId).toBe('iso8601')
                expect(output.toString()).toBe('2025-01-01')
                expect(input.calendarId).toBe(calendar)
            })
        }
    )

    it('UTC 시각 문자열을 Instant로 변환한다', () => {
        const instant = InstantFromInputSchema.parse('2023-06-18T12:12:34.567Z')
        expect(instant).toBeInstanceOf(Temporal.Instant)
        expect(instant.toString()).toBe('2023-06-18T12:12:34.567Z')
    })
    it('날짜 문자열을 PlainDate로 변환한다', () => {
        const date = PlainDateFromInputSchema.parse('2023-06-18')
        expect(date).toBeInstanceOf(Temporal.PlainDate)
        expect(date.toString()).toBe('2023-06-18')
    })

    function expectInvalidInstant(input: unknown) {
        expect(InstantFromInputSchema.safeParse(input).success).toBe(false)
    }

    it('시각이 아닌 문자열은 Instant 검증에 실패한다', () => {
        expectInvalidInstant('not-an-instant')
    })

    it('UTC가 아닌 시각 문자열은 Instant 검증에 실패한다', () => {
        expectInvalidInstant('2023-06-18T12:12:34+09:00')
    })

    it('숫자는 Instant 검증에 실패한다', () => {
        expectInvalidInstant(0)
    })

    function expectInvalidPlainDate(input: unknown) {
        expect(PlainDateFromInputSchema.safeParse(input).success).toBe(false)
    }

    it('날짜가 아닌 문자열은 PlainDate 검증에 실패한다', () => {
        expectInvalidPlainDate('not-a-date')
    })

    it('시각이 포함된 날짜 문자열은 PlainDate 검증에 실패한다', () => {
        expectInvalidPlainDate('2023-06-18T00:00:00Z')
    })

    it('불리언은 PlainDate 검증에 실패한다', () => {
        expectInvalidPlainDate(false)
    })
})
