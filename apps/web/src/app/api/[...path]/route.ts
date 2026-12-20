import { createHash } from 'node:crypto'
import { isErrored } from 'node:stream'
import { ReadableStream } from 'node:stream/web'
import type { AuthTokens } from '@mannercode/contracts'
import { type NextRequest, NextResponse } from 'next/server.js'
import { isOriginAllowed, resolveForwardedClientIp } from '@/lib/bff-proxy'

const ACCESS_COOKIE = 'nest-seed-user-access'
const REFRESH_COOKIE = 'nest-seed-user-refresh'
const AUTH_PREFIX = 'users'
const MAX_REQUEST_BODY_BYTES = 1024 * 1024
const REFRESH_RESULT_GRACE_MS = 1000
const AUTH_OPERATIONS = new Set(['login', 'logout', 'refresh'])
const TRUST_PROXY_HEADERS = process.env.BFF_TRUST_PROXY_HEADERS === 'true'
const PRIVATE_RESPONSE_HEADERS = { 'Cache-Control': 'private, no-store' }
const COOKIE_OPTIONS = {
    httpOnly: true,
    path: '/',
    sameSite: 'lax' as const,
    secure: process.env.BFF_COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production'
}

type RouteContext = { params: Promise<{ path: string[] }> }
type RefreshResult = {
    status: number
    tokens: AuthTokens | null
    conflict?: { code: string; message: string }
}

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
    if (isBlockedAuthEndpoint(authPathname.split('/'), request.method)) {
        return jsonResponse({ message: 'Not found' }, 404)
    }

    const authPath = `${AUTH_PREFIX}/`
    const isLogin = request.method === 'POST' && authPathname === `${authPath}login`
    const isLogout = request.method === 'POST' && authPathname === `${authPath}logout`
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

    if (isLogin && upstream.ok) {
        const tokens = await parseTokens(upstream)
        if (!tokens) {
            return jsonResponse({ message: 'Invalid authentication response' }, 502)
        }
        const response = new NextResponse(null, { status: 204, headers: PRIVATE_RESPONSE_HEADERS })
        setAuthCookies(response, tokens)
        return response
    }

    if (upstream.status === 401 && refreshToken && !isLogin) {
        const refreshed = await refreshAuthTokens(authPath, refreshToken)
        if (!refreshed.tokens && !refreshed.conflict && refreshed.status < 500) {
            const response = await copyResponse(upstream)
            clearAuthCookies(response)
            return response
        }

        await discardResponseBody(upstream)
        if (refreshed.tokens) {
            const tokens = refreshed.tokens
            let response: NextResponse
            try {
                const retried = await callApi(request, pathname, tokens.accessToken, body)
                response = await copyResponse(retried)
            } catch {
                response = jsonResponse({ message: 'Upstream service unavailable' }, 502)
            }
            setAuthCookies(response, tokens)
            return response
        }

        // 늦게 도착한 실패 응답이 다른 BFF 인스턴스가 발급한 새 쿠키를 지우면 안 된다.
        if (refreshed.conflict) {
            return jsonResponse(refreshed.conflict, refreshed.status)
        }
        return jsonResponse({ message: 'Authentication service unavailable' }, 502)
    }

    return copyResponse(upstream)
}

function isBlockedAuthEndpoint(path: string[], method: string): boolean {
    if (path.length !== 2) return false

    const [namespace, operation] = path
    const isAuthEndpoint =
        namespace === AUTH_PREFIX && operation !== undefined && AUTH_OPERATIONS.has(operation)

    // 토큰 갱신은 웹 서버 내부에서만 요청한다.
    return isAuthEndpoint && (operation === 'refresh' || method !== 'POST')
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

async function refreshAuthTokens(authPath: string, refreshToken: string): Promise<RefreshResult> {
    const key = createHash('sha256').update(refreshToken).digest('base64url')
    const existing = refreshFlights.get(key)
    if (existing) return existing

    const flight = performRefresh(authPath, refreshToken)
    refreshFlights.set(key, flight)
    void flight.then((result) => {
        if (result.tokens) {
            // 이전 쿠키로 늦게 도착한 요청에도 새 토큰을 쓸 수 있도록 갱신 결과를 잠시 보관한다.
            setTimeout(() => refreshFlights.delete(key), REFRESH_RESULT_GRACE_MS)
        } else {
            refreshFlights.delete(key)
        }
    })
    return flight
}

async function performRefresh(authPath: string, refreshToken: string): Promise<RefreshResult> {
    try {
        const response = await fetch(apiUrl(`${authPath}refresh`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken }),
            cache: 'no-store'
        })
        if (response.status === 409) {
            const { code, message } = await response.json()
            if (typeof code !== 'string' || typeof message !== 'string')
                return { status: 502, tokens: null }
            return { status: response.status, tokens: null, conflict: { code, message } }
        }
        if (!response.ok) {
            await discardResponseBody(response)
            return { status: response.status, tokens: null }
        }

        const tokens = await parseTokens(response)
        return tokens ? { status: response.status, tokens } : { status: 502, tokens: null }
    } catch {
        return { status: 502, tokens: null }
    }
}

async function parseTokens(response: Response): Promise<AuthTokens | null> {
    const value = (await response.json().catch(() => null)) as Partial<AuthTokens> | null
    if (!value || typeof value.accessToken !== 'string' || typeof value.refreshToken !== 'string') {
        return null
    }
    try {
        tokenExpiresAtSec(value.accessToken)
        tokenExpiresAtSec(value.refreshToken)
        return { accessToken: value.accessToken, refreshToken: value.refreshToken }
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
        expires: new Date(tokenExpiresAtSec(tokens.accessToken) * 1000)
    })
    response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, {
        ...COOKIE_OPTIONS,
        expires: new Date(tokenExpiresAtSec(tokens.refreshToken) * 1000)
    })
}

function clearAuthCookies(response: NextResponse): void {
    response.cookies.set(ACCESS_COOKIE, '', { ...COOKIE_OPTIONS, expires: new Date(0) })
    response.cookies.set(REFRESH_COOKIE, '', { ...COOKIE_OPTIONS, expires: new Date(0) })
}

function tokenExpiresAtSec(token: string): number {
    const payload = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')
    ) as { exp?: number }
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp))
        throw new Error('Token expiry is missing')
    return payload.exp
}

export const GET = proxy
export const POST = proxy
export const PATCH = proxy
export const PUT = proxy
export const DELETE = proxy
