import { BadRequestException } from '@nestjs/common'
import { type PaginationFixture, createPaginationFixture } from './pagination.fixture.js'
import { PaginationSchema } from '#common/pagination'

describe('PaginationDto', () => {
    const invalidFormat = {
        code: 'ERR_PAGINATION_ORDERBY_FORMAT_INVALID',
        message: "Invalid orderby format. It should be 'name:direction'"
    }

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
                    .badRequest({ expected: invalidFormat })
            })
        })

        it.each(['wrong', 'ASC'])(
            '정렬 방향이 %s이면 방향 오류와 함께 400을 반환한다',
            async (direction) => {
                await fix.httpClient
                    .get('/pagination')
                    .query({ orderby: `name:${direction}` })
                    .badRequest({
                        expected: {
                            code: 'ERR_PAGINATION_ORDERBY_DIRECTION_INVALID',
                            message: 'Invalid direction. It should be either "asc" or "desc".'
                        }
                    })
            }
        )

        describe('정렬 필드와 방향 양옆에 공백이 있으면', () => {
            const paddedSortQuery = { orderby: '  name  :  desc  ' }

            it('공백을 제거해 반환한다', async () => {
                await fix.httpClient
                    .get('/pagination')
                    .query(paddedSortQuery)
                    .ok({
                        expected: { response: { orderby: { direction: 'desc', name: 'name' } } }
                    })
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

    it.each(['asc', 'desc'])(
        'orderby 객체의 정렬 방향이 %s이면 필드 이름과 방향을 유지한다',
        (direction) => {
            const dto = PaginationSchema.parse({ orderby: { direction, name: 'name' } })

            expect(dto.orderby).toEqual({ direction, name: 'name' })
        }
    )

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

    function expectInvalidOrderBy(orderby: unknown) {
        try {
            PaginationSchema.parse({ orderby })
        } catch (error) {
            if (!(error instanceof BadRequestException)) throw error
            expect(error.getStatus()).toBe(400)
            expect(error.getResponse()).toEqual(invalidFormat)
            return
        }
        expect.fail('잘못된 정렬 조건을 허용했습니다.')
    }

    it('orderby 객체의 필드 이름이 빈 문자열이면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy({ direction: 'asc', name: '' })
    })

    it('orderby 객체에 필드 이름이 없으면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy({ direction: 'asc' })
    })

    it('orderby 객체의 정렬 방향이 잘못되면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy({ direction: 'wrong', name: 'name' })
    })

    it('orderby가 배열이면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy(['name:asc', 'name:desc'])
    })

    it('orderby가 숫자이면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy(123)
    })

    it('orderby 문자열의 정렬 방향이 비어 있으면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy('name:')
    })

    it('orderby 문자열의 필드 이름이 비어 있으면 형식 오류로 BadRequestException을 던진다', () => {
        expectInvalidOrderBy(':asc')
    })
})
