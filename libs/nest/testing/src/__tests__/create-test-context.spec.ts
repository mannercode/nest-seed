import { Logger } from '@nestjs/common'
import inspector from 'node:inspector'
import { createTestContext } from '#testing'
import { type TestContextFixture, createTestContextFixture } from './create-test-context.fixture.js'

describe('createTestContext의 로그 설정', () => {
    async function collectLogs(inspectorUrl: string | undefined) {
        using inspectorState = vi.spyOn(inspector, 'url')
        inspectorState.mockReturnValue(inspectorUrl)
        const messages: unknown[] = []
        using output = vi.spyOn(console, 'log')
        output.mockImplementation((message) => {
            messages.push(message)
        })
        const ctx = await createTestContext({})
        try {
            Logger.log('test message')
            return messages
        } finally {
            await ctx.close()
        }
    }

    it('Node.js 인스펙터가 켜져 있으면 Nest 로그를 콘솔에 출력한다', async () => {
        expect(await collectLogs('ws://127.0.0.1:9229')).toContain('test message')
    })

    it('Node.js 인스펙터가 꺼져 있으면 Nest 로그를 콘솔에 출력하지 않는다', async () => {
        expect(await collectLogs(undefined)).not.toContain('test message')
    })
})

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
