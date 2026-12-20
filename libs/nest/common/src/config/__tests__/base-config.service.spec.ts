import { InternalServerErrorException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
    type BaseConfigServiceFixture,
    createBaseConfigServiceFixture
} from './base-config.service.fixture.js'
import { BaseConfigService } from '#common/config'

describe('BaseConfigService', () => {
    describe('환경 변수로 설정하면', () => {
        let fix: BaseConfigServiceFixture

        beforeEach(async () => {
            vi.stubEnv('TEST_STRING_KEY', 'value')
            vi.stubEnv('TEST_NUMBER_KEY', '123')
            vi.stubEnv('TEST_NUMBER_ZERO_KEY', '0')
            vi.stubEnv('TEST_BOOLEAN_KEY', 'true')
            vi.stubEnv('TEST_BOOLEAN_FALSE_KEY', 'false')
            vi.stubEnv('not-exists-key', undefined)

            fix = await createBaseConfigServiceFixture()
            return fix.teardown
        })
        afterEach(() => vi.unstubAllEnvs())

        it.each([
            ['getString', 'TEST_STRING_KEY', 'value'],
            ['getNumber', 'TEST_NUMBER_KEY', 123],
            ['getNumber', 'TEST_NUMBER_ZERO_KEY', 0],
            ['getBoolean', 'TEST_BOOLEAN_KEY', true],
            ['getBoolean', 'TEST_BOOLEAN_FALSE_KEY', false]
        ] as const)('%s로 %s를 조회하면 %j를 반환한다', (method, key, expected) => {
            expect(fix.appConfigService[method](key)).toBe(expected)
        })

        it.each(['getNumber', 'getBoolean'] as const)(
            '%s로 없는 환경 변수를 조회하면 500 예외를 던진다',
            (method) => {
                expect(() => fix.appConfigService[method]('not-exists-key')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: "Key 'not-exists-key' is not defined"
                    })
                )
            }
        )
    })

    describe('getString', () => {
        function expectInvalidString(value: unknown) {
            const service = createServiceWithConfig({ S: value })
            expect(() => service.getString('S')).toThrow(
                expect.objectContaining({ status: 500, cause: "Key 'S' is not a string" })
            )
        }

        it('설정 값이 null이면 문자열이 아니라는 500 예외를 던진다', () => {
            expectInvalidString(null)
        })

        it('설정 값이 숫자이면 문자열이 아니라는 500 예외를 던진다', () => {
            expectInvalidString(123)
        })

        it('설정 값이 불리언이면 문자열이 아니라는 500 예외를 던진다', () => {
            expectInvalidString(true)
        })

        it('설정 값이 빈 배열이면 문자열이 아니라는 500 예외를 던진다', () => {
            expectInvalidString([])
        })

        it('설정 값이 빈 객체이면 문자열이 아니라는 500 예외를 던진다', () => {
            expectInvalidString({})
        })

        describe('설정에 요청한 키가 없으면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({})
            })
            it('누락된 키를 알리는 500 예외를 던진다', () => {
                expect(() => service.getString('SOME_KEY')).toThrow(
                    expect.objectContaining({ status: 500, cause: "Key 'SOME_KEY' is not defined" })
                )
            })
        })

        describe('설정 값이 빈 문자열이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ SOME_KEY: '' })
            })
            it('빈 값을 알리는 500 예외를 던진다', () => {
                expect(() => service.getString('SOME_KEY')).toThrow(
                    expect.objectContaining({ status: 500, cause: "Key 'SOME_KEY' is not defined" })
                )
            })
        })
    })

    describe('getNumber', () => {
        function expectInvalidNumber(value: unknown) {
            const service = createServiceWithConfig({ N: value })
            expect(() => service.getNumber('N')).toThrow(
                expect.objectContaining({
                    status: 500,
                    cause: expect.stringContaining('not a finite number')
                })
            )
        }

        it('설정 값이 null이면 유한한 수가 아니라는 500 예외를 던진다', () => {
            expectInvalidNumber(null)
        })

        it('설정 값이 true이면 유한한 수가 아니라는 500 예외를 던진다', () => {
            expectInvalidNumber(true)
        })

        it('설정 값이 false이면 유한한 수가 아니라는 500 예외를 던진다', () => {
            expectInvalidNumber(false)
        })

        it('설정 값이 빈 배열이면 유한한 수가 아니라는 500 예외를 던진다', () => {
            expectInvalidNumber([])
        })

        it('설정 값이 숫자가 든 배열이면 유한한 수가 아니라는 500 예외를 던진다', () => {
            expectInvalidNumber([123])
        })

        it('설정 값이 빈 객체이면 유한한 수가 아니라는 500 예외를 던진다', () => {
            expectInvalidNumber({})
        })

        describe('설정 값이 유한한 수이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ N: 1.5 })
            })
            it('값을 그대로 반환한다', () => {
                expect(service.getNumber('N')).toBe(1.5)
            })
        })

        describe('설정 값이 Infinity이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ BAD: Infinity })
            })
            it('예외를 던진다', () => {
                expect(() => service.getNumber('BAD')).toThrow(InternalServerErrorException)
            })
        })

        describe('설정 값이 숫자 문자열이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ N: '42' })
            })
            it('숫자로 변환해 반환한다', () => {
                expect(service.getNumber('N')).toBe(42)
            })
        })

        describe('설정 값이 숫자로 변환할 수 없는 문자열이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ N: 'abc' })
            })
            it('유한한 수가 아니라는 500 예외를 던진다', () => {
                expect(() => service.getNumber('N')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: "Key 'N' is not a finite number: 'abc'"
                    })
                )
            })
        })

        describe('설정 값이 빈 문자열이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ N: '' })
            })
            it('500 예외를 던진다', () => {
                expect(() => service.getNumber('N')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: "Key 'N' is not a finite number: ''"
                    })
                )
            })
        })
    })

    describe('getBoolean', () => {
        function expectInvalidBoolean(value: unknown) {
            const service = createServiceWithConfig({ B: value })
            expect(() => service.getBoolean('B')).toThrow(InternalServerErrorException)
        }

        it('설정 값이 null이면 불리언 조회 시 500 예외를 던진다', () => {
            expectInvalidBoolean(null)
        })

        it('설정 값이 숫자 1이면 불리언 조회 시 500 예외를 던진다', () => {
            expectInvalidBoolean(1)
        })

        it('설정 값이 문자열 "true"를 담은 배열이면 불리언 조회 시 500 예외를 던진다', () => {
            expectInvalidBoolean(['true'])
        })

        it('설정 값이 문자열 "true"로 변환되는 객체이면 불리언 조회 시 500 예외를 던진다', () => {
            expectInvalidBoolean({ toString: () => 'true' })
        })

        describe.each([true, false])('설정 값이 불리언 %s이면', (value) => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ B: value })
            })
            it('원래 값을 반환한다', () => {
                expect(service.getBoolean('B')).toBe(value)
            })
        })

        describe.each([
            { value: 'true', expected: true },
            { value: 'false', expected: false }
        ])('설정 값이 문자열 "$value"이면', ({ value, expected }) => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ B: value })
            })
            it('불리언으로 변환해 반환한다', () => {
                expect(service.getBoolean('B')).toBe(expected)
            })
        })

        it.each([
            ['  TRUE  ', true],
            ['False', false]
        ] as const)(
            '설정 값이 "%s"이면 대소문자와 앞뒤 공백을 무시하고 %s를 반환한다',
            (value, expected) => {
                const service = createServiceWithConfig({ B: value })
                expect(service.getBoolean('B')).toBe(expected)
            }
        )

        describe('설정 값이 "true"나 "false"가 아닌 문자열이면', () => {
            let service: BaseConfigService
            beforeEach(() => {
                service = createServiceWithConfig({ B: 'maybe' })
            })
            it('500 예외를 던진다', () => {
                expect(() => service.getBoolean('B')).toThrow(
                    expect.objectContaining({
                        status: 500,
                        cause: "Key 'B' is not a boolean: 'maybe'"
                    })
                )
            })
        })
    })
})

class TestConfigService extends BaseConfigService {
    constructor(configService: ConfigService) {
        super(configService)
    }
}

function createServiceWithConfig(values: Record<string, unknown>) {
    return new TestConfigService(new ConfigService(values))
}
