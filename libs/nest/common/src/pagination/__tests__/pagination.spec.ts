import { BadRequestException } from '@nestjs/common'
import { type PaginationFixture, createPaginationFixture } from './pagination.fixture.js'
import { CommonErrors } from '#common'
import { PaginationErrors, PaginationSchema } from '#common/pagination'

describe('PaginationDto', () => {
    describe('GET /pagination', () => {
        let fix: PaginationFixture

        beforeEach(async () => {
            fix = await createPaginationFixture()
        })
        afterEach(() => fix.teardown())

        describe('페이지·크기·정렬 조건이 유효하면', () => {
            const query = { page: 2, size: 3, orderby: 'name:asc' }

            it('PaginationDto로 변환해 반환한다', async () => {
                const expectedResponse = {
                    response: {
                        size: query.size,
                        orderby: { direction: 'asc', name: 'name' },
                        page: query.page
                    }
                }

                await fix.httpClient
                    .get('/pagination')
                    .query(query)
                    .ok({ expected: expectedResponse })
            })
        })

        describe('정렬 필드 이름이 문자열 "0"이면', () => {
            const queryWithNumericField = { orderby: '0:asc' }

            it('문자열 그대로 반환한다', async () => {
                await fix.httpClient
                    .get('/pagination')
                    .query(queryWithNumericField)
                    .ok({ expected: { response: { orderby: { direction: 'asc', name: '0' } } } })
            })
        })

        describe('orderby 형식이 잘못되었으면', () => {
            const malformedQuery = { orderby: 'wrong' }

            it('400을 반환한다', async () => {
                await fix.httpClient
                    .get('/pagination')
                    .query(malformedQuery)
                    .badRequest({ expected: CommonErrors.Pagination.FormatInvalid() })
            })
        })

        describe('정렬 방향이 유효하지 않으면', () => {
            const invalidDirectionQuery = { orderby: 'name:wrong' }

            it('400을 반환한다', async () => {
                await fix.httpClient
                    .get('/pagination')
                    .query(invalidDirectionQuery)
                    .badRequest({ expected: CommonErrors.Pagination.DirectionInvalid() })
            })
        })

        describe('정렬 방향이 대문자 ASC이면', () => {
            const uppercaseDirectionQuery = { orderby: 'name:ASC' }

            it('400을 반환한다', async () => {
                await fix.httpClient
                    .get('/pagination')
                    .query(uppercaseDirectionQuery)
                    .badRequest({ expected: CommonErrors.Pagination.DirectionInvalid() })
            })
        })

        describe('정렬 필드와 방향 양옆에 공백이 있으면', () => {
            const paddedSortQuery = { orderby: '  name  :  asc  ' }

            it('공백을 제거해 반환한다', async () => {
                await fix.httpClient
                    .get('/pagination')
                    .query(paddedSortQuery)
                    .ok({ expected: { response: { orderby: { direction: 'asc', name: 'name' } } } })
            })
        })

        describe('page가 0이면', () => {
            const zeroPageQuery = { page: 0, size: 10 }

            it('400을 반환한다', async () => {
                // 저장소는 `size`만 검사하므로 `page`가 0 이하인 요청은 DTO에서 거부해야 한다.
                await fix.httpClient.get('/pagination').query(zeroPageQuery).badRequest()
            })
        })

        describe('정의하지 않은 쿼리 파라미터가 있으면', () => {
            const queryWithUnknownField = { unknown: 'value' }

            it('400을 반환한다', async () => {
                await fix.httpClient.get('/pagination').query(queryWithUnknownField).badRequest()
            })
        })
    })

    describe('orderby가 올바른 객체이면', () => {
        let orderby: { direction: string; name: string }
        let input: unknown
        beforeEach(() => {
            orderby = { direction: 'asc', name: 'name' }
            input = { orderby }
        })
        it('페이지 조건을 변환하면 객체 값을 유지한다', () => {
            const dto = PaginationSchema.parse(input)

            expect(dto.orderby).toEqual(orderby)
        })
    })

    describe('orderby가 null이면', () => {
        let input: unknown
        beforeEach(() => {
            input = { orderby: null }
        })
        it('페이지 조건을 변환하면 null을 유지한다', () => {
            const dto = PaginationSchema.parse(input)

            expect(dto.orderby).toBeNull()
        })
    })

    describe.each([
        {
            condition: 'orderby 객체의 필드 이름이 비어 있으면',
            orderby: { direction: 'asc', name: '' }
        },
        { condition: 'orderby 객체에 name과 direction이 없으면', orderby: { evil: 'x' } },
        { condition: 'orderby가 배열이면', orderby: ['name:asc', 'name:desc'] },
        { condition: 'orderby가 숫자이면', orderby: 123 },
        { condition: 'orderby 문자열의 정렬 방향이 비어 있으면', orderby: 'name:' },
        { condition: 'orderby 문자열의 필드 이름이 비어 있으면', orderby: ':asc' }
    ])('$condition', ({ orderby }) => {
        it('형식 오류를 담은 BadRequestException을 던진다', () => {
            try {
                PaginationSchema.parse({ orderby })
            } catch (error) {
                if (!(error instanceof BadRequestException)) throw error
                expect(error.getStatus()).toBe(400)
                expect(error.getResponse()).toEqual(PaginationErrors.FormatInvalid())
                return
            }
            expect.fail('잘못된 정렬 조건을 허용했습니다.')
        })
    })
})
