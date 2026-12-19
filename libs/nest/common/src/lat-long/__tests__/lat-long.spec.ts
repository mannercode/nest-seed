import { type LatLongFixture, createLatLongFixture } from './lat-long.fixture.js'
import { LatLong } from '#common/lat-long'

describe('LatLong', () => {
    describe('distanceInMeters', () => {
        describe('서울과 부산 사이의 거리는', () => {
            let seoul: Parameters<typeof LatLong.distanceInMeters>[0]
            let busan: Parameters<typeof LatLong.distanceInMeters>[0]
            beforeEach(() => {
                seoul = { latitude: 37.5665, longitude: 126.978 }
                busan = { latitude: 35.1796, longitude: 129.0756 }
            })
            it('약 325km이다', () => {
                const actualDistance = LatLong.distanceInMeters(seoul, busan)

                const expectedDistance = 325000
                const tolerance = 0.05 * expectedDistance

                expect(actualDistance).toBeGreaterThan(expectedDistance - tolerance)
                expect(actualDistance).toBeLessThan(expectedDistance + tolerance)
            })
        })

        describe('두 좌표가 북극과 남극이면', () => {
            let northPole: Parameters<typeof LatLong.distanceInMeters>[0]
            let southPole: Parameters<typeof LatLong.distanceInMeters>[0]
            beforeEach(() => {
                northPole = { latitude: 90, longitude: 0 }
                southPole = { latitude: -90, longitude: 0 }
            })
            it('지구 둘레의 절반을 반환한다', () => {
                const distance = LatLong.distanceInMeters(northPole, southPole)

                expect(distance).toBeCloseTo(Math.PI * 6_371_000, -3)
            })
        })

        describe('두 좌표가 정반대 지점이면', () => {
            let seoul: Parameters<typeof LatLong.distanceInMeters>[0]
            let antipode: Parameters<typeof LatLong.distanceInMeters>[0]
            beforeEach(() => {
                seoul = { latitude: 37.5665, longitude: 126.978 }
                antipode = { latitude: -37.5665, longitude: 126.978 - 180 }
            })
            it('지구 둘레의 절반을 반환한다', () => {
                const distance = LatLong.distanceInMeters(seoul, antipode)
                const halfCircumference = Math.PI * 6_371_000

                expect(Math.abs(distance - halfCircumference)).toBeLessThan(
                    halfCircumference * 0.005
                )
            })
        })

        describe('정반대 좌표에서 반올림 오차가 생겨도', () => {
            let from: Parameters<typeof LatLong.distanceInMeters>[0]
            let to: Parameters<typeof LatLong.distanceInMeters>[0]
            beforeEach(() => {
                from = { latitude: 0.08, longitude: 0 }
                to = { latitude: -0.08, longitude: 180 }
            })
            it('거리는 유한하고 두 점의 순서를 바꿔도 같다', () => {
                const distance = LatLong.distanceInMeters(from, to)

                expect(distance).toBeCloseTo(Math.PI * 6_371_000, 5)
                expect(LatLong.distanceInMeters(to, from)).toBe(distance)
                expect(LatLong.distanceInMeters(from, from)).toBe(0)
            })
        })

        describe('서로 다른 두 지점이 1m보다 가까우면', () => {
            let a: Parameters<typeof LatLong.distanceInMeters>[0]
            let b: Parameters<typeof LatLong.distanceInMeters>[0]
            beforeEach(() => {
                a = { latitude: 37.5, longitude: 127.0 }
                b = { latitude: 37.5 + 1e-7, longitude: 127.0 }
            })
            it('거리를 0으로 반올림하지 않는다', () => {
                const distance = LatLong.distanceInMeters(a, b)

                expect(distance).toBeGreaterThan(0)
                expect(distance).toBeLessThan(1)
            })
        })
    })

    describe('GET /latLong', () => {
        let fix: LatLongFixture

        beforeEach(async () => {
            fix = await createLatLongFixture()
        })
        afterEach(() => fix.teardown())

        describe('좌표 문자열의 형식과 범위가 유효하면', () => {
            const validQuery = { location: '37.123,128.678' }

            it('위도와 경도를 반환한다', async () => {
                await fix.httpClient
                    .get('/latLong')
                    .query(validQuery)
                    .ok({ expected: { latitude: 37.123, longitude: 128.678 } })
            })
        })

        it('location 쿼리가 없으면 필수 값 누락 오류와 함께 400을 반환한다', async () => {
            await fix.httpClient
                .get('/latLong')
                .badRequest({
                    expected: {
                        code: 'ERR_LATLONG_REQUIRED',
                        message: 'The latLong query parameter is required'
                    }
                })
        })

        it.each([
            { condition: '콤마가 없으면', location: '37.123' },
            { condition: '배열이면', location: ['37.123,128.678', '38.123,129.678'] },
            { condition: '값이 세 개이면', location: '37.123,128.678,999' },
            { condition: '숫자가 아닌 문자가 섞이면', location: '37abc,127xyz' },
            { condition: '좌표 값이 20자를 넘으면', location: '123456789012345678901,127' },
            { condition: '지수 표기법을 쓰면', location: '1.23e-5,127' }
        ])('$condition 형식 오류와 함께 400을 반환한다', async ({ location }) => {
            await fix.httpClient
                .get('/latLong')
                .query({ location })
                .badRequest({
                    expected: {
                        code: 'ERR_LATLONG_INVALID_FORMAT',
                        message: 'latLong must be in the format "latitude,longitude"'
                    }
                })
        })

        describe('소수점으로 끝나는 좌표를 입력하면', () => {
            const queryWithTrailingDot = { location: '37.,127' }

            it('정수 좌표로 해석한다', async () => {
                await fix.httpClient
                    .get('/latLong')
                    .query(queryWithTrailingDot)
                    .ok({ expected: { latitude: 37, longitude: 127 } })
            })
        })

        const latitudeAboveMax = {
            field: 'latitude',
            constraints: { max: 'latitude must not be greater than 90' }
        }

        it.each([
            {
                condition: '위도가 20자이고 상한을 넘으면',
                location: '12345678901234567.89,127',
                details: [latitudeAboveMax]
            },
            {
                condition: '위도와 경도가 상한을 넘으면',
                location: '91,181',
                details: [
                    latitudeAboveMax,
                    {
                        field: 'longitude',
                        constraints: { max: 'longitude must not be greater than 180' }
                    }
                ]
            },
            {
                condition: '위도와 경도가 하한보다 작으면',
                location: '-91,-181',
                details: [
                    {
                        field: 'latitude',
                        constraints: { min: 'latitude must not be less than -90' }
                    },
                    {
                        field: 'longitude',
                        constraints: { min: 'longitude must not be less than -180' }
                    }
                ]
            }
        ])('$condition 범위를 벗어난 필드와 함께 400을 반환한다', async ({ location, details }) => {
            await fix.httpClient
                .get('/latLong')
                .query({ location })
                .badRequest({
                    expected: {
                        code: 'ERR_LATLONG_OUT_OF_RANGE',
                        message:
                            'Latitude must be between -90 and 90, longitude must be between -180 and 180',
                        details
                    }
                })
        })
    })
})
