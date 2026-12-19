import {
    expect,
    test,
    type APIRequestContext,
    type BrowserContext,
    type Page,
    type Response as BrowserResponse
} from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mock } from 'node:test'
import { NextRequest } from 'next/server.js'

import { API_BASE_URL, WEB_BASE_URL } from '../playwright.config'
import { GET } from '@/app/api/[...path]/route'

const PASSWORD = 'DevPassword1234!'
const ACCESS_COOKIE = 'nest-seed-user-access'
const REFRESH_COOKIE = 'nest-seed-user-refresh'

function userEmail() {
    return `e2e-user-${randomUUID()}@example.com`
}

async function sendJsonFromBrowser(
    page: Page,
    method: 'POST' | 'PATCH',
    path: string,
    data: Record<string, string>
) {
    return page.evaluate(
        async ({ method, path, data }) => {
            const response = await fetch(path, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            })
            return { status: response.status, body: await response.text() }
        },
        { method, path, data }
    )
}

async function loginByHttp(page: Page, api: APIRequestContext, path: string) {
    const email = userEmail()
    const signup = await api.post(`${API_BASE_URL}/users`, {
        data: { name: 'E2E User', email, birthDate: '2000-01-01', password: PASSWORD }
    })
    expect(signup.status()).toBe(201)

    // web.localhost의 Secure 쿠키는 실제 브라우저에서 받는다.
    await page.goto('/login')
    const login = await sendJsonFromBrowser(page, 'POST', path, { email, password: PASSWORD })
    expect(login.status).toBe(204)
    return email
}

async function expectRefreshBlocked(page: Page, path: string, refreshToken: string) {
    const response = await sendJsonFromBrowser(page, 'POST', path, { refreshToken })
    expect(response.status).toBe(404)
    expect(/"(?:accessToken|refreshToken)"\s*:/.test(response.body)).toBe(false)
}

async function sessionCookie(context: BrowserContext, name: string) {
    const cookie = (await context.cookies(WEB_BASE_URL)).find((cookie) => cookie.name === name)
    expect(cookie, name).toBeDefined()
    return cookie!
}

async function expectLoginCookies(context: BrowserContext, login: BrowserResponse) {
    const headers = await login.headerValues('set-cookie')
    for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
        const cookie = await sessionCookie(context, name)
        expect(cookie.httpOnly, name).toBe(true)
        expect(cookie.sameSite, name).toBe('Lax')

        // Chromium은 Date 헤더로 시계 차이를 보정하므로 서버가 보낸 Expires를 확인한다.
        const { exp } = JSON.parse(
            Buffer.from(cookie.value.split('.')[1]!, 'base64url').toString('utf8')
        )
        const header = headers.find((value) => value.startsWith(name + '='))
        const expires = header?.match(/;\s*Expires=([^;]+)/i)?.[1]
        expect(expires, name).toBe(new Date(exp * 1000).toUTCString())
    }
}

async function expectSignedOut(context: BrowserContext) {
    const names = (await context.cookies(WEB_BASE_URL)).map((cookie) => cookie.name)
    expect(names).not.toContain(ACCESS_COOKIE)
    expect(names).not.toContain(REFRESH_COOKIE)
}

function requestMe(cookie: string) {
    const request = new NextRequest(new URL('/api/users/me', WEB_BASE_URL), { headers: { cookie } })
    return GET(request, { params: Promise.resolve({ path: ['users', 'me'] }) })
}

test('사진 없이 가입하고 앞뒤 공백을 포함한 128자 비밀번호로 로그인하면 홈에 본인 정보를 표시한다', async ({
    page,
    context
}) => {
    const email = userEmail()
    const name = 'Seed Tester'
    const birthDate = '1993-04-23'
    const password = ` ${'🌱'.repeat(126)} `

    async function waitForSubmit(path: string, status: number) {
        const response = await page.waitForResponse(path)
        expect(response.status(), path).toBe(status)
        expect(response.request().postDataJSON().password).toBe(password)
        return response
    }

    await page.goto('/signup')
    await page.getByLabel('이름').fill(name)
    await page.getByLabel('이메일').fill(email)
    await page.getByLabel('비밀번호').fill(password)
    await page.getByLabel('생년월일').fill(birthDate)
    await Promise.all([
        waitForSubmit('/api/users', 201),
        page.getByRole('button', { name: '회원가입' }).click()
    ])
    await expect(page).toHaveURL('/login')

    await page.getByLabel('이메일').fill(email)
    await page.getByLabel('비밀번호').fill(password)
    const [login, home] = await Promise.all([
        waitForSubmit('/api/users/login', 204),
        page.waitForResponse('/api/views/web/home'),
        page.getByRole('button', { name: '로그인' }).click()
    ])
    await expectLoginCookies(context, login)
    expect(home.status()).toBe(200)
    await expect(page).toHaveURL('/')
    await expect(page.getByText(name)).toBeVisible()
    await expect(page.getByText(email)).toBeVisible()
    await expect(page.getByText(birthDate)).toBeVisible()
    await expect(page.getByText('등록한 사진이 없습니다.')).toBeVisible()
})

for (const [name, pathname] of [
    ['가입', '/signup'],
    ['로그인', '/login']
] as const) {
    test(`${name} 화면은 14자와 129자 비밀번호를 그대로 두고 유효하지 않은 값으로 판정한다`, async ({
        page
    }) => {
        await page.goto(pathname)
        const input = page.getByLabel('비밀번호')
        for (const length of [14, 129]) {
            const password = '🌱'.repeat(length)
            await input.fill(password)
            await expect(input).toHaveValue(password)
            expect(await input.evaluate((element) => element.matches(':invalid'))).toBe(true)
        }
    })
}

for (const { condition, status, body } of [
    { condition: '빈 HTTP 200', status: 200, body: '' },
    { condition: 'HTML 본문이 있는 HTTP 503', status: 503, body: '<h1>Unavailable</h1>' }
]) {
    test(`로그인 API가 ${condition}을 반환하면 로그인 화면에 HTTP 상태를 표시한다`, async ({
        page
    }) => {
        await page.route('**/api/users/login', (route) =>
            route.fulfill({ status, contentType: 'text/html', body })
        )
        await page.goto('/login')
        await page.getByLabel('이메일').fill('login@example.com')
        await page.getByLabel('비밀번호').fill(PASSWORD)
        await page.getByRole('button', { name: '로그인' }).click()
        await expect(page.getByRole('main').getByRole('alert')).toContainText(String(status))
        await expect(page).toHaveURL('/login')
    })
}

test('로그인 경로의 대소문자가 달라도 204를 반환하고 토큰은 쿠키로만 전달한다', async ({
    page,
    context,
    request: api
}) => {
    const path = '/api/Users/Login'
    const [login] = await Promise.all([page.waitForResponse(path), loginByHttp(page, api, path)])
    await expectLoginCookies(context, login)
})

test('로그인 전에 갱신 경로를 직접 요청하면 토큰을 노출하지 않고 404를 반환한다', async ({
    page
}) => {
    await page.goto('/login')
    await expectRefreshBlocked(page, '/api/users/refresh', 'client-controlled-refresh-token')
})

test.describe('보호 API가 401을 반환하고 토큰 갱신이 503을 반환하면', () => {
    test.afterEach(() => mock.restoreAll())
    test('502를 반환하고 두 API 응답 본문을 닫는다', async () => {
        const closed: number[] = []
        mock.method(globalThis, 'fetch', async (url: URL) => {
            const status = url.pathname === '/users/refresh' ? 503 : 401
            const body = new ReadableStream({
                cancel: () => {
                    closed.push(status)
                }
            })
            return new Response(body, { status })
        })

        const response = await requestMe(REFRESH_COOKIE + '=expired')
        expect(response.status).toBe(502)
        expect(closed.sort()).toEqual([401, 503])
    })
})

test.describe('로그인 후', () => {
    let email: string
    let accessCookie: Awaited<ReturnType<typeof sessionCookie>>
    let refreshToken: string

    test.beforeEach(async ({ context, page, request: api }) => {
        email = await loginByHttp(page, api, '/api/users/login')
        accessCookie = await sessionCookie(context, ACCESS_COOKIE)
        refreshToken = (await sessionCookie(context, REFRESH_COOKIE)).value
    })

    function refreshSession(api: APIRequestContext) {
        return api.post(`${API_BASE_URL}/users/refresh`, { data: { refreshToken } })
    }

    async function expectSessionPreserved(context: BrowserContext, api: APIRequestContext) {
        const access = await sessionCookie(context, ACCESS_COOKIE)
        const refresh = await sessionCookie(context, REFRESH_COOKIE)
        expect(access.value === accessCookie.value, ACCESS_COOKIE).toBe(true)
        expect(refresh.value === refreshToken, REFRESH_COOKIE).toBe(true)
        expect((await refreshSession(api)).status()).toBe(200)
    }

    test('대소문자를 바꾼 갱신 경로도 404를 반환하고 쿠키와 서버 세션을 유지한다', async ({
        context,
        page,
        request: api
    }) => {
        await expectRefreshBlocked(page, '/api/Users/Refresh', refreshToken)
        await expectSessionPreserved(context, api)
    })

    for (const method of ['GET', 'HEAD']) {
        test(`${method} 로그아웃 요청은 404를 반환하고 쿠키와 서버 세션을 유지한다`, async ({
            context,
            page,
            request: api
        }) => {
            const status = await page.evaluate(
                async (method) => (await fetch('/api/users/logout', { method })).status,
                method
            )
            expect(status).toBe(404)
            await expectSessionPreserved(context, api)
        })
    }

    test('홈에서 로그아웃하면 브라우저 쿠키와 서버 세션을 폐기한다', async ({
        page,
        context,
        request: api
    }) => {
        await page.goto('/')
        const [logout] = await Promise.all([
            page.waitForResponse('/api/users/logout'),
            page.getByRole('button', { name: '로그아웃' }).click()
        ])
        expect(logout.status()).toBe(204)
        await expect(page.getByRole('link', { name: '로그인' })).toBeVisible()
        await expectSignedOut(context)
        expect((await page.goto('/api/users/me'))?.status()).toBe(401)
        expect((await refreshSession(api)).status()).toBe(401)
    })

    test.describe('액세스 쿠키의 토큰이 유효하지 않으면', () => {
        const invalidAccess = 'invalid-access-token'

        async function refreshedCookies(context: BrowserContext, previousRefresh: string) {
            const access = await sessionCookie(context, ACCESS_COOKIE)
            const refresh = await sessionCookie(context, REFRESH_COOKIE)
            expect(access.value).toMatch(/\S/)
            expect(refresh.value).toMatch(/\S/)
            expect(access.value === invalidAccess, ACCESS_COOKIE).toBe(false)
            expect(refresh.value === previousRefresh, REFRESH_COOKIE).toBe(false)
            return { access: access.value, refresh: refresh.value }
        }

        test.beforeEach(async ({ context }) => {
            await context.addCookies([{ ...accessCookie, value: invalidAccess }])
        })

        test('갱신 서비스 연결 실패 시 502를 반환하고 복구 후 같은 쿠키로 다시 요청할 수 있다', async ({
            context
        }) => {
            const cookies = await context.cookies(WEB_BASE_URL)
            const cookie = cookies.map(({ name, value }) => name + '=' + value).join('; ')
            const fetchApi = globalThis.fetch
            const mockFetch = mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
                if (url.href === new URL('/users/refresh', API_BASE_URL).href)
                    throw new TypeError('Refresh service unavailable')
                return fetchApi(url, init)
            })
            try {
                const failed = await requestMe(cookie)
                expect(failed.status).toBe(502)
                expect(await failed.json()).toEqual({
                    message: 'Authentication service unavailable'
                })
                expect(failed.headers.has('set-cookie')).toBe(false)
            } finally {
                mockFetch.mock.restore()
            }

            const recovered = await requestMe(cookie)
            expect(recovered.status).toBe(200)
            expect(await recovered.json()).toMatchObject({ email })
            const issued = recovered.cookies.get(REFRESH_COOKIE)
            expect(issued?.value).toMatch(/\S/)
            expect(issued?.value === refreshToken).toBe(false)
        })

        for (const [timing, concurrent] of [
            ['홈 조회 응답 직후', false],
            ['홈 조회와 동시에', true]
        ] as const) {
            test(`같은 쿠키로 ${timing} 이름 수정을 요청하면 두 브라우저 모두 같은 새 토큰을 받는다`, async ({
                browser,
                context,
                page
            }) => {
                const otherPage = await browser.newPage({
                    baseURL: WEB_BASE_URL,
                    storageState: await context.storageState()
                })
                try {
                    const newName = 'Updated User'
                    const getHome = () =>
                        otherPage.goto('/api/views/web/home', { waitUntil: 'commit' })
                    const updateName = () =>
                        sendJsonFromBrowser(page, 'PATCH', '/api/users/me', { name: newName })
                    const [home, updated] = concurrent
                        ? await Promise.all([getHome(), updateName()])
                        : [await getHome(), await updateName()]

                    expect(home?.status()).toBe(200)
                    expect(updated.status).toBe(200)
                    expect(await home!.json()).toMatchObject({ user: { email } })
                    expect(JSON.parse(updated.body)).toMatchObject({ email, name: newName })
                    const issued = await refreshedCookies(otherPage.context(), refreshToken)
                    const reused = await refreshedCookies(context, refreshToken)
                    expect(reused.access === issued.access, ACCESS_COOKIE).toBe(true)
                    expect(reused.refresh === issued.refresh, REFRESH_COOKIE).toBe(true)
                } finally {
                    await otherPage.close()
                }
            })
        }

        test('서로 다른 사용자가 동시에 요청하면 각자 본인 정보와 서로 다른 새 토큰을 받는다', async ({
            browser,
            context,
            page,
            request: api
        }) => {
            const otherPage = await browser.newPage({ baseURL: WEB_BASE_URL })
            try {
                const otherEmail = await loginByHttp(otherPage, api, '/api/users/login')
                const otherContext = otherPage.context()
                const otherAccess = await sessionCookie(otherContext, ACCESS_COOKIE)
                const otherRefresh = await sessionCookie(otherContext, REFRESH_COOKIE)
                await otherContext.addCookies([{ ...otherAccess, value: invalidAccess }])

                const [mine, other] = await Promise.all([
                    page.goto('/api/users/me'),
                    otherPage.goto('/api/users/me')
                ])
                expect(mine?.status()).toBe(200)
                expect(other?.status()).toBe(200)
                expect(await mine!.json()).toMatchObject({ email })
                expect(await other!.json()).toMatchObject({ email: otherEmail })

                const issued = await refreshedCookies(context, refreshToken)
                const otherIssued = await refreshedCookies(otherContext, otherRefresh.value)
                expect(issued.access === otherIssued.access, ACCESS_COOKIE).toBe(false)
                expect(issued.refresh === otherIssued.refresh, REFRESH_COOKIE).toBe(false)
            } finally {
                await otherPage.close()
            }
        })

        test('서버에서 로그아웃한 세션은 401을 반환하고 두 인증 쿠키를 지운다', async ({
            page,
            context,
            request: api
        }) => {
            const logout = await api.post(`${API_BASE_URL}/users/logout`, {
                data: { refreshToken }
            })
            expect(logout.status()).toBe(204)
            const response = await page.goto('/api/users/me')
            expect(response?.status()).toBe(401)
            await expectSignedOut(context)
        })

        test('다른 요청이 갱신 토큰을 먼저 교체하면 갱신 오류와 409를 반환하고 쿠키를 유지한다', async ({
            page,
            request: api
        }) => {
            expect((await refreshSession(api)).status()).toBe(200)
            const conflict = await refreshSession(api)
            expect(conflict.status()).toBe(409)
            const { code, message } = await conflict.json()

            const response = await page.goto('/api/users/me')
            expect(response?.status()).toBe(409)
            expect(await response?.json()).toEqual({ code, message })
            expect(await response?.headerValue('set-cookie')).toBeNull()
        })
    })
})
