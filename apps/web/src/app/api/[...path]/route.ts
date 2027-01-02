import { createHash } from 'node:crypto'
import { isErrored } from 'node:stream'
import { ReadableStream } from 'node:stream/web'
import { type AuthTokensDto, AuthTokensSchema } from 'api/dtos'
import { type NextRequest, NextResponse } from 'next/server.js'
import { isOriginAllowed, resolveForwardedClientIp } from '@/lib/bff-proxy'

const ACCESS_COOKIE = 'nest-seed-user-access'
const REFRESH_COOKIE = 'nest-seed-user-refresh'
const REFRESH_PATH = 'users/refresh'
const MAX_REQUEST_BODY_BYTES = 1024 * 1024
const REFRESH_RESULT_GRACE_MS = 1000
const TRUST_PROXY_HEADERS = process.env.BFF_TRUST_PROXY_HEADERS === 'true'
const PRIVATE_RESPONSE_HEADERS = { 'Cache-Control': 'private, no-store' }
const COOKIE_OPTIONS = {
    httpOnly: true,
    path: '/',
    sameSite: 'lax' as const,
    secure: process.env.BFF_COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production'
}

type RouteContext = { params: Promise<{ path: string[] }> }
type AuthTokens = AuthTokensDto & { accessExpiresAt: Date; refreshExpiresAt: Date }
type RefreshResult =
    | { kind: 'success'; tokens: AuthTokens }
    | { kind: 'invalid' }
    | { kind: 'conflict'; error: { code: string; message: string } }
    | { kind: 'unavailable' }

const refreshFlights = new Map<string, Promise<RefreshResult>>()

class PayloadTooLargeError extends Error {}

function getApiBaseUrl(): string {
    const value = process.env.API_BASE_URL
    if (!value) throw new Error('API_BASE_URL is required')
    return value
}

async function proxy(request: NextRequest, context: RouteContext): Promise<NextResponse> {
    if (!isOriginAllowed(request.method, request.headers, request.nextUrl.protocol)) {
        return jsonResponse({ message: 'Invalid request origin' }, 403)
    }

    const { path } = await context.params
    const pathname = path.map(encodeURIComponent).join('/')
    const authPathname = pathname.toLowerCase()
    const isLogin = authPathname === 'users/login'
    const isLogout = authPathname === 'users/logout'
    // 토큰 갱신은 웹 서버 내부에서만 요청한다.
    if (authPathname === REFRESH_PATH || ((isLogin || isLogout) && request.method !== 'POST')) {
        return jsonResponse({ message: 'Not found' }, 404)
    }

    const cookieStore = request.cookies
    const accessToken = cookieStore.get(ACCESS_COOKIE)?.value
    const refreshToken = cookieStore.get(REFRESH_COOKIE)?.value
    let body: ArrayBuffer | undefined
    try {
        body = await readBody(request)
    } catch (error) {
        if (error instanceof PayloadTooLargeError) {
            return jsonResponse(
                { code: 'ERR_BFF_PAYLOAD_TOO_LARGE', message: 'Request body too large' },
                413
            )
        }
        throw error
    }

    if (isLogout) {
        let upstream: Response
        try {
            upstream = refreshToken
                ? await callApi(request, pathname, accessToken, jsonBody({ refreshToken }))
                : new Response(null, { status: 204 })
        } catch {
            upstream = Response.json({ message: 'Logout service unavailable' }, { status: 502 })
        }
        const response = await copyResponse(upstream)
        clearAuthCookies(response)
        return response
    }

    let upstream: Response
    try {
        upstream = await callApi(request, pathname, accessToken, body)
    } catch {
        return jsonResponse({ message: 'Upstream service unavailable' }, 502)
    }

    if (isLogin) {
        if (!upstream.ok) return copyResponse(upstream)
        const tokens = await parseTokens(upstream)
        if (!tokens) {
            return jsonResponse({ message: 'Invalid authentication response' }, 502)
        }
        const response = new NextResponse(null, { status: 204, headers: PRIVATE_RESPONSE_HEADERS })
        setAuthCookies(response, tokens)
        return response
    }

    if (upstream.status !== 401 || !refreshToken) return copyResponse(upstream)

    const refreshed = await refreshAuthTokens(refreshToken)
    if (refreshed.kind === 'invalid') {
        const response = await copyResponse(upstream)
        clearAuthCookies(response)
        return response
    }

    await discardResponseBody(upstream)
    // 늦게 도착한 실패 응답이 다른 BFF 인스턴스가 발급한 새 쿠키를 지우면 안 된다.
    if (refreshed.kind === 'conflict') return jsonResponse(refreshed.error, 409)
    if (refreshed.kind === 'unavailable') {
        return jsonResponse({ message: 'Authentication service unavailable' }, 502)
    }

    let response: NextResponse
    try {
        const retried = await callApi(request, pathname, refreshed.tokens.accessToken, body)
        response = await copyResponse(retried)
    } catch {
        response = jsonResponse({ message: 'Upstream service unavailable' }, 502)
    }
    setAuthCookies(response, refreshed.tokens)
    return response
}

async function readBody(request: NextRequest): Promise<ArrayBuffer | undefined> {
    if (request.method === 'GET' || request.method === 'HEAD') return undefined

    const contentLength = Number(request.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
        throw new PayloadTooLargeError()
    }

    const reader = request.body?.getReader()
    if (!reader) return undefined

    const chunks: Uint8Array[] = []
    let length = 0
    while (true) {
        const { done, value } = await reader.read()
        if (done) break

        length += value.byteLength
        if (length > MAX_REQUEST_BODY_BYTES) {
            await reader.cancel().catch(() => undefined)
            throw new PayloadTooLargeError()
        }
        chunks.push(value)
    }

    if (length === 0) return undefined

    const body = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
        body.set(chunk, offset)
        offset += chunk.byteLength
    }
    return body.buffer
}

function jsonBody(value: unknown): ArrayBuffer {
    return new TextEncoder().encode(JSON.stringify(value)).buffer
}

function apiUrl(pathname: string): URL {
    const base = getApiBaseUrl()
    return new URL(pathname, base.endsWith('/') ? base : `${base}/`)
}

async function callApi(
    request: NextRequest,
    pathname: string,
    accessToken: string | undefined,
    body: ArrayBuffer | undefined
): Promise<Response> {
    const url = apiUrl(pathname)
    url.search = request.nextUrl.search
    const headers = new Headers()
    const accept = request.headers.get('accept')
    const contentType = request.headers.get('content-type')
    const clientIp = resolveForwardedClientIp(request.headers, TRUST_PROXY_HEADERS)
    if (accept) headers.set('Accept', accept)
    if (contentType) headers.set('Content-Type', contentType)
    if (clientIp) headers.set('X-Forwarded-For', clientIp)
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)

    return fetch(url, {
        method: request.method,
        headers,
        body,
        // Next.js가 GET 응답 본문을 복제하면 프록시가 원본 연결을 닫을 수 없다.
        signal: request.signal,
        cache: 'no-store',
        redirect: 'manual'
    })
}

async function refreshAuthTokens(refreshToken: string): Promise<RefreshResult> {
    const key = createHash('sha256').update(refreshToken).digest('base64url')
    const existing = refreshFlights.get(key)
    if (existing) return existing

    const flight = performRefresh(refreshToken)
    refreshFlights.set(key, flight)
    void flight.then((result) => {
        if (result.kind === 'success') {
            // 이전 쿠키로 늦게 도착한 요청에도 새 토큰을 쓸 수 있도록 갱신 결과를 잠시 보관한다.
            setTimeout(() => refreshFlights.delete(key), REFRESH_RESULT_GRACE_MS)
        } else {
            refreshFlights.delete(key)
        }
    })
    return flight
}

async function performRefresh(refreshToken: string): Promise<RefreshResult> {
    try {
        const response = await fetch(apiUrl(REFRESH_PATH), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken }),
            cache: 'no-store'
        })
        if (response.status === 409) {
            const { code, message } = await response.json()
            if (typeof code !== 'string' || typeof message !== 'string')
                return { kind: 'unavailable' }
            return { kind: 'conflict', error: { code, message } }
        }
        if (!response.ok) {
            await discardResponseBody(response)
            return response.status < 500 ? { kind: 'invalid' } : { kind: 'unavailable' }
        }

        const tokens = await parseTokens(response)
        return tokens ? { kind: 'success', tokens } : { kind: 'unavailable' }
    } catch {
        return { kind: 'unavailable' }
    }
}

async function parseTokens(response: Response): Promise<AuthTokens | null> {
    try {
        const tokens = AuthTokensSchema.parse(await response.json())
        return {
            ...tokens,
            accessExpiresAt: tokenExpiresAt(tokens.accessToken),
            refreshExpiresAt: tokenExpiresAt(tokens.refreshToken)
        }
    } catch {
        return null
    }
}

async function discardResponseBody({ body }: Response): Promise<void> {
    if (body instanceof ReadableStream && isErrored(body)) return
    await body?.cancel()
}

async function copyResponse(upstream: Response): Promise<NextResponse> {
    const body = upstream.status === 204 ? null : upstream.body
    const response = new NextResponse(body, { status: upstream.status })
    for (const header of ['content-type', 'location', 'retry-after']) {
        const value = upstream.headers.get(header)
        if (value) response.headers.set(header, value)
    }
    response.headers.set('Cache-Control', PRIVATE_RESPONSE_HEADERS['Cache-Control'])
    return response
}

function jsonResponse(body: unknown, status: number): NextResponse {
    return NextResponse.json(body, { headers: PRIVATE_RESPONSE_HEADERS, status })
}

function setAuthCookies(response: NextResponse, tokens: AuthTokens): void {
    response.cookies.set(ACCESS_COOKIE, tokens.accessToken, {
        ...COOKIE_OPTIONS,
        expires: tokens.accessExpiresAt
    })
    response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, {
        ...COOKIE_OPTIONS,
        expires: tokens.refreshExpiresAt
    })
}

function clearAuthCookies(response: NextResponse): void {
    response.cookies.set(ACCESS_COOKIE, '', { ...COOKIE_OPTIONS, expires: new Date(0) })
    response.cookies.set(REFRESH_COOKIE, '', { ...COOKIE_OPTIONS, expires: new Date(0) })
}

function tokenExpiresAt(token: string): Date {
    const payload = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')
    ) as { exp?: number }
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp))
        throw new Error('Token expiry is missing')
    return new Date(payload.exp * 1000)
}

export const GET = proxy
export const POST = proxy
export const PATCH = proxy
export const PUT = proxy
export const DELETE = proxy
