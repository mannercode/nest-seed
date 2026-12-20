import { Env } from '#common/utils'

describe('Env', () => {
    afterEach(() => vi.unstubAllEnvs())

    describe('getString', () => {
        describe('환경 변수가 설정되어 있으면', () => {
            beforeEach(() => vi.stubEnv('TEST_STRING', 'hello'))

            it('설정한 문자열을 반환한다', () => {
                expect(Env.getString('TEST_STRING')).toBe('hello')
            })
        })

        describe('환경 변수가 없으면', () => {
            beforeEach(() => vi.stubEnv('TEST_STRING', undefined))

            it('환경 변수 누락 예외를 던진다', () => {
                expect(() => Env.getString('TEST_STRING')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: 'Environment variable TEST_STRING is not defined'
                    })
                )
            })
        })
    })

    describe('getNumber', () => {
        describe('환경 변수에 숫자 문자열이 설정되어 있으면', () => {
            beforeEach(() => vi.stubEnv('TEST_NUMBER', '123'))

            it('숫자로 변환해 반환한다', () => {
                expect(Env.getNumber('TEST_NUMBER')).toBe(123)
            })
        })

        function expectInvalidNumber(value: string) {
            vi.stubEnv('TEST_NUMBER', value)
            expect(() => Env.getNumber('TEST_NUMBER')).toThrow(
                expect.objectContaining({
                    status: 500,
                    cause: 'Environment variable TEST_NUMBER must be a valid number'
                })
            )
        }

        it('환경 변수 값이 영문자뿐이면 유효한 숫자가 아니라는 예외를 던진다', () => {
            expectInvalidNumber('abc')
        })

        it('환경 변수 값이 공백뿐이면 유효한 숫자가 아니라는 예외를 던진다', () => {
            expectInvalidNumber(' ')
        })

        it('환경 변수 값이 탭뿐이면 유효한 숫자가 아니라는 예외를 던진다', () => {
            expectInvalidNumber('\t')
        })

        it('환경 변수 값이 "NaN"이면 유효한 숫자가 아니라는 예외를 던진다', () => {
            expectInvalidNumber('NaN')
        })

        it('환경 변수 값이 "Infinity"이면 유효한 숫자가 아니라는 예외를 던진다', () => {
            expectInvalidNumber('Infinity')
        })

        it('환경 변수 값에 숫자 뒤로 문자가 이어지면 유효한 숫자가 아니라는 예외를 던진다', () => {
            expectInvalidNumber('123abc')
        })

        describe('환경 변수가 없으면', () => {
            beforeEach(() => vi.stubEnv('TEST_NUMBER', undefined))

            it('환경 변수 누락 예외를 던진다', () => {
                expect(() => Env.getNumber('TEST_NUMBER')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: 'Environment variable TEST_NUMBER is not defined'
                    })
                )
            })
        })
    })

    describe('getBoolean', () => {
        describe.each([
            { value: 'true', expected: true },
            { value: 'TRUE', expected: true },
            { value: 'True', expected: true },
            { value: 'false', expected: false },
            { value: 'FALSE', expected: false }
        ])('환경 변수 값이 "$value"이면', ({ value, expected }) => {
            beforeEach(() => vi.stubEnv('TEST_BOOLEAN', value))

            it('대소문자와 관계없이 불리언으로 변환한다', () => {
                expect(Env.getBoolean('TEST_BOOLEAN')).toBe(expected)
            })
        })

        function expectInvalidBoolean(value: string) {
            vi.stubEnv('TEST_BOOLEAN', value)
            expect(() => Env.getBoolean('TEST_BOOLEAN')).toThrow(
                expect.objectContaining({
                    status: 500,
                    cause: 'Environment variable TEST_BOOLEAN must be true or false'
                })
            )
        }

        it('환경 변수 값이 "1"이면 true나 false가 아니라는 예외를 던진다', () => {
            expectInvalidBoolean('1')
        })

        it('환경 변수 값이 "yes"이면 true나 false가 아니라는 예외를 던진다', () => {
            expectInvalidBoolean('yes')
        })

        it('환경 변수 값이 "tru"이면 true나 false가 아니라는 예외를 던진다', () => {
            expectInvalidBoolean('tru')
        })

        it('환경 변수 값이 "truthy"이면 true나 false가 아니라는 예외를 던진다', () => {
            expectInvalidBoolean('truthy')
        })

        it('환경 변수 값이 공백뿐이면 true나 false가 아니라는 예외를 던진다', () => {
            expectInvalidBoolean(' ')
        })

        describe('환경 변수 값이 빈 문자열이면', () => {
            beforeEach(() => vi.stubEnv('TEST_BOOLEAN', ''))

            it('환경 변수 누락 예외를 던진다', () => {
                expect(() => Env.getBoolean('TEST_BOOLEAN')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: 'Environment variable TEST_BOOLEAN is not defined'
                    })
                )
            })
        })
    })
})
