import { type TestContextFixture, createTestContextFixture } from './create-test-context.fixture.js'

describe('createTestContext', () => {
    let fix: TestContextFixture

    beforeEach(async () => {
        fix = await createTestContextFixture()
    })
    afterEach(() => fix.teardown())

    it('ignoreGuards에 지정한 가드를 건너뛰고 교체한 서비스의 응답을 반환한다', async () => {
        await fix.httpClient
            .get('/message/value')
            .ok({ expected: { received: 'value', message: 'mock' } })
    })

    it('ignoreGuards에 지정하지 않은 가드가 요청을 거부하면 403을 반환한다', async () => {
        await fix.httpClient.get('/private').forbidden()
    })
})
