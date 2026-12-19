import { nullDate } from '@mannercode/nest-testing'
import { RequestValidationPipe } from '../index.js'
import {
    createRequestValidationPipeFixture,
    type RequestValidationPipeFixture
} from './request-validation.pipe.fixture.js'

describe('RequestValidationPipe', () => {
    describe('스키마 검증 오류에 필드 경로가 없으면', () => {
        let schema: NonNullable<Parameters<RequestValidationPipe['transform']>[1]['schema']>
        beforeEach(() => {
            schema = {
                '~standard': {
                    validate: () => ({ issues: [{ message: 'root validation failed' }] }),
                    vendor: 'test',
                    version: 1 as const
                }
            }
        })
        it('field가 빈 문자열인 예외를 던진다', async () => {
            await expect(
                new RequestValidationPipe().transform({}, { schema, type: 'body' })
            ).rejects.toMatchObject({
                response: {
                    code: 'ERR_REQUEST_VALIDATION_FAILED',
                    details: [{ constraints: { validation: 'root validation failed' }, field: '' }],
                    message: 'Validation failed'
                }
            })
        })
    })

    describe('HTTP 요청', () => {
        let fix: RequestValidationPipeFixture

        beforeEach(async () => {
            fix = await createRequestValidationPipeFixture()
        })
        afterEach(() => fix.teardown())

        // 응답을 만드는 함수로 예상값까지 만들면 같은 오류를 놓칠 수 있으므로, 기대하는 JSON을 직접 적는다.
        function expectedValidationError(field: string) {
            return {
                code: 'ERR_REQUEST_VALIDATION_FAILED',
                details: [{ constraints: { validation: expect.any(String) }, field }],
                message: 'Validation failed'
            }
        }

        describe('POST /', () => {
            it('요청 본문이 스키마에 맞으면 201과 밀리초 단위로 변환한 시각을 반환한다', async () => {
                await fix.httpClient
                    .post('/')
                    .body({ date: '2026-01-01T00:00:00.123456Z', sampleId: 'id' })
                    .created({ expected: { date: '2026-01-01T00:00:00.123Z', sampleId: 'id' } })
            })

            it('요청 본문에 정의하지 않은 필드가 있으면 400을 반환한다', async () => {
                await fix.httpClient
                    .post('/')
                    .body({ date: nullDate, sampleId: 'id', unknown: 'x' })
                    .badRequest({ expected: expectedValidationError('unknown') })
            })

            it('필수 필드 하나가 빠지면 400을 반환한다', async () => {
                await fix.httpClient
                    .post('/')
                    .body({ date: nullDate })
                    .badRequest({ expected: expectedValidationError('sampleId') })
            })
        })

        describe.each(['/array', '/nested'])('POST %s', (path) => {
            function requestBody(secondDate: string) {
                const samples = [
                    { date: '2026-01-01T00:00:00.987654Z', sampleId: 'first' },
                    { date: secondDate, sampleId: 'second' }
                ]
                return path === '/nested' ? { samples } : samples
            }

            it('201과 시각을 밀리초 단위로 변환한 항목을 요청 순서대로 반환한다', async () => {
                await fix.httpClient
                    .post(path)
                    .body(requestBody('2026-01-01T00:00:00.123456Z'))
                    .created({
                        expected: [
                            { date: '2026-01-01T00:00:00.987Z', sampleId: 'first' },
                            { date: '2026-01-01T00:00:00.123Z', sampleId: 'second' }
                        ]
                    })
            })

            it('두 번째 항목의 날짜가 잘못되면 400과 오류 경로 1.date를 반환한다', async () => {
                await fix.httpClient
                    .post(path)
                    .body(requestBody('wrong'))
                    .badRequest({ expected: expectedValidationError('1.date') })
            })
        })
    })
})
