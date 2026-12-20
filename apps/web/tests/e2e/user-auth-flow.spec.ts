import {
    expect,
    type APIRequestContext,
    type BrowserContext,
    type Page,
    type Route,
    type Response as BrowserResponse
} from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mock } from 'node:test'
import { NextRequest } from 'next/server.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { test } from '../instrumentation/test'
import { API_BASE_URL, WEB_BASE_URL, WEB_HTTP_BASE_URL } from '../playwright.config'
import RootLayout from '@/app/layout'
import { GET, PATCH, POST } from '@/app/api/[...path]/route'

const PASSWORD = 'DevPassword1234!'
const ACCESS_COOKIE = 'nest-seed-user-access'
const REFRESH_COOKIE = 'nest-seed-user-refresh'

function userEmail() {
    return `e2e-user-${randomUUID()}@example.com`
}

async function fillCredentials(page: Page, email: string, password: string) {
    await page.getByLabel('이메일').fill(email)
    await page.getByLabel('비밀번호').fill(password)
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

async function signupByHttp(api: APIRequestContext) {
    const email = userEmail()
    const signup = await api.post(`${API_BASE_URL}/users`, {
        data: { name: 'E2E User', email, birthDate: '2000-01-01', password: PASSWORD }
    })
    expect(signup.status()).toBe(201)
    return email
}

async function createAndLoginUser(page: Page, api: APIRequestContext, path: string) {
    const email = await signupByHttp(api)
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

async function getCookie(context: BrowserContext, name: string) {
    const cookie = (await context.cookies(WEB_BASE_URL)).find((cookie) => cookie.name === name)
    expect(cookie, name).toBeDefined()
    return cookie!
}

async function cookieHeader(context: BrowserContext) {
    const cookies = await context.cookies(WEB_BASE_URL)
    return cookies.map(({ name, value }) => name + '=' + value).join('; ')
}

async function expectLoginCookies(context: BrowserContext, login: BrowserResponse) {
    const headers = await login.headerValues('set-cookie')
    for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
        const cookie = await getCookie(context, name)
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

async function expectNoAuthCookies(context: BrowserContext) {
    const names = (await context.cookies(WEB_BASE_URL)).map((cookie) => cookie.name)
    expect(names).not.toContain(ACCESS_COOKIE)
    expect(names).not.toContain(REFRESH_COOKIE)
}

function callApiRoute(
    method: 'GET' | 'PATCH' | 'POST',
    path: string[],
    headers: HeadersInit,
    body?: BodyInit
) {
    const url = new URL('/api/' + path.join('/'), WEB_BASE_URL)
    const request = new NextRequest(url, { method, headers, body })
    return { GET, PATCH, POST }[method](request, { params: Promise.resolve({ path }) })
}

function requestMe(cookie: string) {
    return callApiRoute('GET', ['users', 'me'], { cookie })
}

// fetch는 취소 사유를 그대로 전달하므로 문자열로 취소하면 Error 객체가 없는 경로를 거친다.
async function cancelNextRequest(page: Page, path: string) {
    await page.addInitScript((path) => {
        const send = window.fetch
        window.fetch = (input, init) => {
            if (input !== path) return send(input, init)
            window.fetch = send
            return send(input, { ...init, signal: AbortSignal.abort('cancelled') })
        }
    }, path)
}

test('서버에서 렌더링한 문서는 한국어로 설정되고 본문에 페이지를 포함한다', async ({ page }) => {
    const children = createElement('main', null, '내 정보')
    await page.setContent(renderToStaticMarkup(createElement(RootLayout, { children })))
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
    await expect(page.getByRole('main')).toHaveText('내 정보')
})

for (const { path, action, endpoint, status, nextPath } of [
    {
        path: '/signup',
        action: '회원가입',
        endpoint: '/api/users',
        status: 201,
        nextPath: '/login'
    },
    { path: '/login', action: '로그인', endpoint: '/api/users/login', status: 204, nextPath: '/' }
] as const) {
    test(`${action} 화면은 14자와 129자 비밀번호를 그대로 두고 유효하지 않은 값으로 판정한다`, async ({
        page
    }) => {
        await page.goto(path)
        const input = page.getByLabel('비밀번호')
        for (const length of [14, 129]) {
            const password = '🌱'.repeat(length)
            await input.fill(password)
            await expect(input).toHaveValue(password)
            expect(await input.evaluate((element) => element.matches(':invalid'))).toBe(true)
        }
    })

    test(`${action} 요청이 취소되면 오류를 표시하고 다시 제출하면 다음 화면으로 이동한다`, async ({
        page,
        request
    }) => {
        const email = path === '/login' ? await signupByHttp(request) : userEmail()
        await cancelNextRequest(page, endpoint)
        await page.goto(path)
        if (path === '/signup') await page.getByLabel('이름').fill('Seed Tester')
        await fillCredentials(page, email, PASSWORD)
        const submit = page.getByRole('button', { name: action })
        await submit.click()
        await expect(page.getByRole('main').getByRole('alert')).toHaveText(action + ' 실패')

        const [response] = await Promise.all([page.waitForResponse(endpoint), submit.click()])
        expect(response.status()).toBe(status)
        await expect(page).toHaveURL(nextPath)
    })
}

async function respondUnavailable(page: Page, path: string, message: string) {
    await page.route(path, (route) =>
        route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message } })
    )
}

async function expectHomeError(page: Page, message: string) {
    await page.goto('/')
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(message)
    await expect(page.getByRole('link', { name: '로그인' })).toBeVisible()
}

test('홈 조회가 503을 반환하면 서버 오류 메시지와 로그인 링크를 표시한다', async ({ page }) => {
    const message = '잠시 후 다시 시도하세요.'
    await respondUnavailable(page, '/api/views/web/home', message)
    await expectHomeError(page, message)
})

test('홈 조회가 취소되면 조회 실패 안내와 로그인 링크를 표시한다', async ({ page }) => {
    await cancelNextRequest(page, '/api/views/web/home')
    await expectHomeError(page, '내 정보를 불러올 수 없습니다.')
})

async function expectLogoutError(page: Page, email: string, message: string) {
    await page.goto('/')
    await expect(page.getByText(email)).toBeVisible()
    await page.getByRole('button', { name: '로그아웃' }).click()
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(message)
    await expect(page.getByText(email)).toHaveCount(0)
}

test('로그아웃이 503을 반환하면 개인정보를 숨기고 서버 오류 메시지를 표시한다', async ({
    page,
    request
}) => {
    const email = await createAndLoginUser(page, request, '/api/users/login')
    const message = '잠시 후 다시 시도하세요.'
    await respondUnavailable(page, '/api/users/logout', message)
    await expectLogoutError(page, email, message)
})

test('로그아웃이 취소되면 개인정보를 숨기고 로그아웃 실패 안내를 표시한다', async ({
    page,
    request
}) => {
    const email = await createAndLoginUser(page, request, '/api/users/login')
    await cancelNextRequest(page, '/api/users/logout')
    await expectLogoutError(page, email, '로그아웃에 실패했습니다.')
})

test('홈을 떠난 뒤 이전 조회가 성공해도 다시 연 홈에서 받은 401을 덮어쓰지 않는다', async ({
    page
}) => {
    const path = '/api/views/web/home'
    const first = Promise.withResolvers<Route>()
    await page.route(path, (route) => first.resolve(route), { times: 1 })
    await page.route('/api/users/login', (route) => route.fulfill({ status: 204 }))
    await page.goto('/login')
    await fillCredentials(page, userEmail(), PASSWORD)
    await page.getByRole('button', { name: '로그인' }).click()
    const pending = await first.promise
    await expect(page.getByText('불러오는 중…')).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible()
    const [anonymous] = await Promise.all([page.waitForResponse(path), page.goForward()])
    expect(anonymous.status()).toBe(401)
    const login = page.getByRole('link', { name: '로그인' })
    await expect(login).toBeVisible()
    const [late] = await Promise.all([
        page.waitForResponse(path),
        pending.fulfill({ json: { user: { name: '이전 사용자' }, photoUrl: null } })
    ])
    expect(late.status()).toBe(200)
    await late.finished()
    await expect(login).toBeVisible()
    await expect(page.getByText('이전 사용자')).toHaveCount(0)
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
})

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
    await fillCredentials(page, email, password)
    await page.getByLabel('생년월일').fill(birthDate)
    await Promise.all([
        waitForSubmit('/api/users', 201),
        page.getByRole('button', { name: '회원가입' }).click()
    ])
    await expect(page).toHaveURL('/login')

    await fillCredentials(page, email, password)
    const [login, home] = await Promise.all([
        waitForSubmit('/api/users/login', 204),
        page.waitForResponse('/api/views/web/home'),
        page.getByRole('button', { name: '로그인' }).click()
    ])
    await expectLoginCookies(context, login)
    expect(home.status()).toBe(200)
    await expect(page).toHaveURL('/')
    for (const [label, value] of Object.entries({
        이름: name,
        이메일: email,
        생년월일: birthDate
    })) {
        const field = page.locator(`dt:text-is("${label}") + dd`)
        await expect(field).toBeVisible()
        await expect(field).toHaveText(value)
    }
    await expect(page.getByText('등록한 사진이 없습니다.')).toBeVisible()
})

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
        await fillCredentials(page, 'login@example.com', PASSWORD)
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
    const [login] = await Promise.all([
        page.waitForResponse(path),
        createAndLoginUser(page, api, path)
    ])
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
    let accessCookie: Awaited<ReturnType<typeof getCookie>>
    let refreshToken: string

    test.beforeEach(async ({ context, page, request: api }) => {
        email = await createAndLoginUser(page, api, '/api/users/login')
        accessCookie = await getCookie(context, ACCESS_COOKIE)
        refreshToken = (await getCookie(context, REFRESH_COOKIE)).value
    })

    function refreshSession(api: APIRequestContext) {
        return api.post(`${API_BASE_URL}/users/refresh`, { data: { refreshToken } })
    }

    async function expectSessionPreserved(context: BrowserContext, api: APIRequestContext) {
        const access = await getCookie(context, ACCESS_COOKIE)
        const refresh = await getCookie(context, REFRESH_COOKIE)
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
        await expectNoAuthCookies(context)
        expect((await page.goto('/api/users/me'))?.status()).toBe(401)
        expect((await refreshSession(api)).status()).toBe(401)
    })

    test('갱신 후 본인 조회가 실패해도 새 쿠키를 보내고 1초 동안만 갱신 결과를 재사용한다', async () => {
        const cookie = REFRESH_COOKIE + '=' + refreshToken
        const fetchApi = globalThis.fetch
        const upstream = mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
            if (url.pathname === '/users/me' && new Headers(init.headers).has('authorization'))
                throw new TypeError('User service unavailable')
            return fetchApi(url, init)
        })
        mock.timers.enable({ apis: ['setTimeout'] })
        try {
            const failed = await requestMe(cookie)
            expect(failed.status).toBe(502)
            expect(await failed.json()).toEqual({ message: 'Upstream service unavailable' })
            upstream.mock.restore()

            mock.timers.tick(999)
            const reused = await requestMe(cookie)
            expect(reused.status).toBe(200)
            expect(await reused.json()).toMatchObject({ email })
            for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
                const issued = failed.cookies.get(name)?.value
                expect(issued).toMatch(/\S/)
                expect(reused.cookies.get(name)?.value).toBe(issued)
            }

            mock.timers.tick(1)
            const expired = await requestMe(cookie)
            expect(expired.status).toBe(409)
            expect(expired.headers.has('set-cookie')).toBe(false)
        } finally {
            mock.timers.reset()
            mock.restoreAll()
        }
    })

    test.describe('액세스 쿠키의 토큰이 유효하지 않으면', () => {
        const invalidAccess = 'invalid-access-token'

        async function refreshedCookies(context: BrowserContext, previousRefresh: string) {
            const access = await getCookie(context, ACCESS_COOKIE)
            const refresh = await getCookie(context, REFRESH_COOKIE)
            expect(access.value).toMatch(/\S/)
            expect(refresh.value).toMatch(/\S/)
            expect(access.value === invalidAccess, ACCESS_COOKIE).toBe(false)
            expect(refresh.value === previousRefresh, REFRESH_COOKIE).toBe(false)
            return { access: access.value, refresh: refresh.value }
        }

        test.beforeEach(async ({ context }) => {
            await context.addCookies([{ ...accessCookie, value: invalidAccess }])
        })

        test('갱신에 성공한 응답이 로그아웃 뒤 도착해도 다음 본인 조회는 401을 반환하고 인증 쿠키가 남지 않는다', async ({
            page,
            context,
            request
        }) => {
            const path = '/api/users/me'
            const getProfileStatus = () =>
                page.evaluate(async (path) => (await fetch(path)).status, path)
            const pending = Promise.withResolvers<Route>()
            await page.route(path, (route) => pending.resolve(route), { times: 1 })
            const first = getProfileStatus()
            const route = await Promise.race([pending.promise, first])
            if (typeof route === 'number') throw new Error('로그아웃 전에 조회 응답이 도착했다')
            try {
                // 갱신 쿠키가 브라우저에 먼저 반영되지 않도록 별도 HTTP 컨텍스트로 조회한다.
                const response = await request.get(new URL(path, WEB_HTTP_BASE_URL).href, {
                    headers: { cookie: await cookieHeader(context) }
                })
                expect(response.status()).toBe(200)
                expect(await response.json()).toMatchObject({ email })
                const cookies = response
                    .headersArray()
                    .filter(({ name }) => name.toLowerCase() === 'set-cookie')
                for (const name of [ACCESS_COOKIE, REFRESH_COOKIE])
                    expect(
                        cookies.some(({ value }) => value.startsWith(name + '=')),
                        name
                    ).toBe(true)

                const logout = await sendJsonFromBrowser(page, 'POST', '/api/users/logout', {})
                expect(logout.status).toBe(204)
                await expectNoAuthCookies(context)
                await route.fulfill({ response })
            } catch (error) {
                await Promise.allSettled([route.abort(), first])
                throw error
            }
            expect(await first).toBe(200)
            expect.soft(await getProfileStatus()).toBe(401)
            await expectNoAuthCookies(context)
        })

        test('갱신 서비스 연결 실패 시 502를 반환하고 복구 후 같은 쿠키로 다시 요청할 수 있다', async ({
            context
        }) => {
            const cookie = await cookieHeader(context)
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

        test('홈 조회 응답 직후 같은 쿠키로 이름을 수정하면 두 브라우저 모두 같은 새 토큰을 받는다', async ({
            browser,
            context,
            page
        }) => {
            const otherPage = await browser.newPage({
                baseURL: WEB_BASE_URL,
                storageState: await context.storageState()
            })
            try {
                const name = 'Updated User'
                const home = await otherPage.goto('/api/views/web/home', { waitUntil: 'commit' })
                const updated = await sendJsonFromBrowser(page, 'PATCH', '/api/users/me', { name })

                expect(home?.status()).toBe(200)
                expect(updated.status).toBe(200)
                expect(await home!.json()).toMatchObject({ user: { email } })
                expect(JSON.parse(updated.body)).toMatchObject({ email, name })
                const issued = await refreshedCookies(otherPage.context(), refreshToken)
                const reused = await refreshedCookies(context, refreshToken)
                expect(reused.access === issued.access, ACCESS_COOKIE).toBe(true)
                expect(reused.refresh === issued.refresh, REFRESH_COOKIE).toBe(true)
            } finally {
                await otherPage.close()
            }
        })

        test('홈 조회와 이름 수정이 겹치면 한 번만 갱신하고 두 응답에 같은 새 토큰을 반환한다', async ({
            context
        }) => {
            const cookie = await cookieHeader(context)
            const refreshStarted = Promise.withResolvers<void>()
            const firstPatch = Promise.withResolvers<Response>()
            const refreshStatuses: number[] = []
            const fetchApi = globalThis.fetch
            async function fetchDuringRefresh(url: URL, init: RequestInit) {
                if (url.pathname === '/users/refresh') {
                    refreshStarted.resolve()
                    // 이름 수정이 401을 받을 때까지 갱신을 보류해 완료된 결과의 재사용과 구분한다.
                    await firstPatch.promise
                    const response = await fetchApi(url, init)
                    refreshStatuses.push(response.status)
                    return response
                }
                const response = fetchApi(url, init)
                if (init.method === 'PATCH') firstPatch.resolve(response)
                return response
            }
            const upstream = mock.method(globalThis, 'fetch', fetchDuringRefresh)
            try {
                const home = callApiRoute('GET', ['views', 'web', 'home'], { cookie })
                const earlyHome = await Promise.race([refreshStarted.promise, home])
                expect(earlyHome?.status, '토큰 갱신 전에 홈 조회가 끝났다').toBeUndefined()

                const name = 'Updated User'
                const update = callApiRoute(
                    'PATCH',
                    ['users', 'me'],
                    { cookie, 'Content-Type': 'application/json' },
                    JSON.stringify({ name })
                )
                const initial = await Promise.race([firstPatch.promise, update])
                expect(initial.status).toBe(401)

                const [view, updated] = await Promise.all([home, update])
                expect(view.status).toBe(200)
                expect(updated.status).toBe(200)
                expect(refreshStatuses).toEqual([200])
                expect(await view.json()).toMatchObject({ user: { email } })
                expect(await updated.json()).toMatchObject({ email, name })
                for (const [key, previous] of [
                    [ACCESS_COOKIE, invalidAccess],
                    [REFRESH_COOKIE, refreshToken]
                ]) {
                    const issued = view.cookies.get(key)?.value
                    expect(issued, key).toMatch(/\S/)
                    expect(issued === previous, key).toBe(false)
                    expect(updated.cookies.get(key)?.value === issued, key).toBe(true)
                }
            } finally {
                upstream.mock.restore()
            }
        })

        test('서로 다른 사용자가 동시에 요청하면 새 쿠키로 각자 본인 정보를 조회하고 다시 갱신할 수 있다', async ({
            otherPage,
            context,
            page,
            request: api
        }) => {
            const otherEmail = await createAndLoginUser(otherPage, api, '/api/users/login')
            const otherContext = otherPage.context()
            const otherAccess = await getCookie(otherContext, ACCESS_COOKIE)
            const otherRefresh = await getCookie(otherContext, REFRESH_COOKIE)
            await otherContext.addCookies([{ ...otherAccess, value: invalidAccess }])

            const [mine, other] = await Promise.all([
                page.goto('/api/users/me'),
                otherPage.goto('/api/users/me')
            ])
            expect(mine?.status()).toBe(200)
            expect(other?.status()).toBe(200)
            expect(await mine!.json()).toMatchObject({ email })
            expect(await other!.json()).toMatchObject({ email: otherEmail })

            // 웹 서버의 자동 갱신이 잘못된 액세스 쿠키를 가리지 않도록 API에 직접 요청한다.
            async function expectOwner(accessToken: string, expectedEmail: string) {
                const profile = await fetch(`${API_BASE_URL}/users/me`, {
                    headers: { Authorization: `Bearer ${accessToken}` }
                })
                expect(profile.status).toBe(200)
                expect((await profile.json()).email).toBe(expectedEmail)
            }

            for (const [browserContext, previousRefresh, owner] of [
                [context, refreshToken, email],
                [otherContext, otherRefresh.value, otherEmail]
            ] as const) {
                const issued = await refreshedCookies(browserContext, previousRefresh)
                await expectOwner(issued.access, owner)
                const renewed = await fetch(`${API_BASE_URL}/users/refresh`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ refreshToken: issued.refresh })
                })
                expect(renewed.status).toBe(200)
                await expectOwner((await renewed.json()).accessToken, owner)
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
            await expectNoAuthCookies(context)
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

test.describe('API 프록시', () => {
    test.afterEach(() => {
        mock.restoreAll()
        process.env.API_BASE_URL = API_BASE_URL
    })

    function postUser(operation: 'login' | 'logout', headers: HeadersInit = {}, body?: BodyInit) {
        return callApiRoute('POST', ['users', operation], headers, body)
    }

    test('로그인 요청에 명시된 Origin을 확인할 수 없거나 출처가 다르면 403을 반환한다', async () => {
        const { origin, host } = new URL(WEB_BASE_URL)
        const invalidOrigins: HeadersInit[] = [
            { origin },
            { host, origin: 'invalid' },
            { host, origin: 'http://other.example' }
        ]
        for (const headers of invalidOrigins) {
            const response = await postUser('login', headers)
            expect(response.status).toBe(403)
            expect(await response.json()).toEqual({ message: 'Invalid request origin' })
        }
    })

    test('신뢰하는 프록시가 보낸 마지막 주소가 유효할 때만 API로 전달한다', async () => {
        const base = new URL('/v1/', API_BASE_URL)
        process.env.API_BASE_URL = base.href
        mock.method(globalThis, 'fetch', async (url: URL, { headers }: RequestInit) =>
            Response.json(
                { url: url.href, ip: new Headers(headers).get('x-forwarded-for') },
                { status: 400 }
            )
        )
        for (const [headers, ip] of [
            [{ 'x-forwarded-for': '192.0.2.1, 192.0.2.2' }, '192.0.2.2'],
            [{ 'x-forwarded-for': 'invalid', 'x-real-ip': '192.0.2.1' }, null],
            [{ 'x-real-ip': '2001:db8::1' }, '2001:db8::1'],
            [{ 'x-real-ip': 'invalid' }, null]
        ] as const) {
            const response = await postUser('login', headers, '')
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ url: new URL('users/login', base).href, ip })
        }
    })

    test('선언한 크기나 실제 본문이 1 MiB를 넘으면 전송 취소가 실패해도 413을 반환한다', async () => {
        const limit = 1024 * 1024
        const declared = await postUser('login', { 'content-length': String(limit + 1) })
        let cancelled = false
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(new Uint8Array(limit))
                controller.enqueue(new Uint8Array(1))
            },
            cancel() {
                cancelled = true
                throw new Error('Upload cancellation failed')
            }
        })
        const streamed = await postUser('login', {}, body)
        expect(cancelled).toBe(true)
        for (const response of [declared, streamed]) {
            expect(response.status).toBe(413)
            expect(await response.json()).toMatchObject({ code: 'ERR_BFF_PAYLOAD_TOO_LARGE' })
        }
    })

    test('요청 본문을 읽지 못하면 원래 오류를 던진다', async () => {
        const failure = new Error('Upload interrupted')
        const body = new ReadableStream({ start: (controller) => controller.error(failure) })
        await expect(postUser('login', {}, body)).rejects.toBe(failure)
    })

    test('API 주소가 없으면 조회 시 502를 반환하고 로그아웃 시 인증 쿠키를 지운다', async () => {
        delete process.env.API_BASE_URL
        expect((await requestMe('')).status).toBe(502)
        for (const [cookie, status] of [
            [REFRESH_COOKIE + '=expired', 502],
            [ACCESS_COOKIE + '=old', 204]
        ] as const) {
            const response = await postUser('logout', { cookie })
            expect(response.status).toBe(status)
            for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
                expect(response.cookies.get(name)).toMatchObject({
                    value: '',
                    expires: new Date(0)
                })
            }
        }
    })

    test('로그인 응답의 JSON이나 토큰이 잘못되면 쿠키를 발급하지 않고 502를 반환한다', async () => {
        const upstream = mock.method(globalThis, 'fetch')
        const token = (payload: object) =>
            `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`
        const accessToken = token({ exp: 2_000_000_000 })
        for (const invalid of [
            new Response('invalid JSON'),
            Response.json({ accessToken, refreshToken: 'invalid' }),
            Response.json({ accessToken, refreshToken: token({}) })
        ]) {
            upstream.mock.mockImplementationOnce(async () => invalid)
            const response = await postUser('login')
            expect(response.status).toBe(502)
            expect(await response.json()).toEqual({ message: 'Invalid authentication response' })
            expect(response.headers.has('set-cookie')).toBe(false)
        }
    })

    test('갱신 응답에 토큰이나 충돌 정보가 빠지면 502를 반환하고 쿠키를 유지한다', async () => {
        const upstream = mock.method(globalThis, 'fetch')
        const conflict = Response.json({ code: 'conflict' }, { status: 409 })
        for (const invalid of [Response.json({}), conflict]) {
            const body = new ReadableStream({
                start: (controller) => controller.error(new Error('Connection closed'))
            })
            upstream.mock.mockImplementation(async () => invalid)
            upstream.mock.mockImplementationOnce(async () => new Response(body, { status: 401 }))
            const response = await requestMe(REFRESH_COOKIE + '=expired')
            expect(response.status).toBe(502)
            expect(await response.json()).toEqual({ message: 'Authentication service unavailable' })
            expect(response.headers.has('set-cookie')).toBe(false)
        }
    })
})
