import { globalHandlersIntegration, init } from '@sentry/browser'

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN
if (dsn) {
    const release = process.env.NEXT_PUBLIC_RELEASE_VERSION
    const types = new Set([
        'TypeError',
        'RangeError',
        'ReferenceError',
        'SyntaxError',
        'URIError',
        'EvalError',
        'AggregateError',
        'UnhandledRejection'
    ])
    init({
        dsn,
        release,
        defaultIntegrations: false,
        integrations: [globalHandlersIntegration()],
        sendClientReports: false,
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpBodies: [],
            httpHeaders: false,
            urlQueryParams: false,
            stackFrameVariables: false,
            frameContextLines: 0
        },
        transportOptions: { fetchOptions: { credentials: 'omit', referrerPolicy: 'no-referrer' } },
        beforeSend(event) {
            // 오류 메시지와 스택에 토큰, 서명 URL, 사용자 입력이 포함될 수 있다.
            const error = event.exception?.values?.[0]
            const name = String(error?.type)
            const frames = error?.stacktrace?.frames ?? []
            const locations = frames.flatMap(({ filename, lineno, colno }) => {
                const url = URL.parse(String(filename))
                if (
                    url?.origin !== location.origin ||
                    !/^\/_next\/static\/chunks\/[a-zA-Z0-9._~-]+\.js$/.test(url.pathname)
                )
                    return []
                return [{ filename: url.pathname, lineno, colno }]
            })
            return {
                type: event.type,
                event_id: event.event_id,
                timestamp: event.timestamp,
                platform: 'javascript',
                level: 'error',
                release,
                exception: {
                    values: [
                        {
                            type: types.has(name) ? name : 'Error',
                            mechanism: { type: 'browser', handled: false },
                            stacktrace: { frames: locations }
                        }
                    ]
                }
            }
        }
    })
}
