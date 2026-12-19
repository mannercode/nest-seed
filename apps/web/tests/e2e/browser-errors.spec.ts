import { expect, type Page } from '@playwright/test'
import { test } from '../instrumentation/test'
import { WEB_NO_SENTRY_URL } from '../playwright.config'

const endpoint = '**/envelope/**'

test('DSN 없이 빌드한 페이지에서는 처리되지 않은 예외가 발생해도 전송하지 않는다', async ({
    page
}) => {
    const sent: string[] = []
    await page.route(endpoint, (route) => {
        sent.push(route.request().url())
        return route.fulfill({ json: {} })
    })
    await page.goto(new URL('/login', WEB_NO_SENTRY_URL).href)
    const error = page.waitForEvent('pageerror')
    await page.evaluate(() => {
        queueMicrotask(() => {
            throw new Error('unreported')
        })
    })
    expect((await error).message).toBe('unreported')
    // 예외가 발생한 직후부터 다음 화면을 표시할 때까지 전송 요청을 관찰한다.
    await page.getByRole('link', { name: '회원가입' }).click()
    await expect(page.getByRole('heading', { name: '회원가입' })).toBeVisible()
    expect(sent).toEqual([])
})

async function report(page: Page, trigger: () => void) {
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
