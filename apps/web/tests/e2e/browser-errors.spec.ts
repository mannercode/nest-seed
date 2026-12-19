import { expect, type Page } from '@playwright/test'
import { isInitialized } from '@sentry/browser'
import { test } from '../instrumentation/test'
import '@/instrumentation-client'

test('DSN을 설정하지 않으면 오류 수집을 시작하지 않는다', () => {
    expect(isInitialized()).toBe(false)
})

async function report(page: Page, trigger: () => void) {
    const endpoint = '**/envelope/**'
    await page.route(endpoint, (route) => route.fulfill({ json: {} }))
    await page.goto('/login?token=private-query')
    const sent = page.waitForRequest(endpoint)
    await page.evaluate(trigger)
    return sent
}

test('브라우저 예외에서 빌드 버전과 코드 위치만 남기고 사용자 입력과 서명 URL을 제거한다', async ({
    page
}) => {
    const request = await report(page, () => {
        document.cookie = 'session=private-cookie'
        queueMicrotask(() => {
            const error = new TypeError('private-message')
            error.stack = [
                'TypeError: private-message',
                `    at privateFunction (${location.origin}/_next/static/chunks/app.js?X-Amz-Signature=private-signature:7:19)`,
                `    at load (${location.origin}/storage?url=private-signature:2:8)`,
                '    at request (https://storage.invalid/_next/static/chunks/private.js:21:9)'
            ].join('\n')
            throw error
        })
    })
    expect(await request.headerValue('cookie')).toBeNull()
    expect(await request.headerValue('referer')).toBeNull()
    const envelope = request.postData()!
    expect(envelope).not.toMatch(/private|X-Amz|storage\.invalid/)
    const event = JSON.parse(envelope.split('\n')[2]!)
    expect(event.release).toBe(process.env.SENTRY_TEST_RELEASE_VERSION)
    expect(event.exception.values).toMatchObject([
        {
            type: 'TypeError',
            stacktrace: {
                frames: [{ filename: '/_next/static/chunks/app.js', lineno: 7, colno: 19 }]
            }
        }
    ])
})

test('처리되지 않은 Promise 거부 사유는 전송하지 않는다', async ({ page }) => {
    const request = await report(page, () => {
        void Promise.reject('private-reason')
    })
    expect(request.postData()).toContain('UnhandledRejection')
    expect(request.postData()).not.toContain('private-reason')
})

test('오류 이름에 사용자 정보가 들어 있어도 일반 Error로 기록한다', async ({ page }) => {
    const request = await report(page, () => {
        const error = new Error('private-message')
        error.name = 'private-email@example.com'
        void Promise.reject(error)
    })
    const envelope = request.postData()!
    expect(envelope).not.toContain('private')
    const event = JSON.parse(envelope.split('\n')[2]!)
    expect(event.exception.values[0].type).toBe('Error')
})
