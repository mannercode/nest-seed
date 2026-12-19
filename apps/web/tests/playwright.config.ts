import { defineConfig, devices } from '@playwright/test'

function requiredEnvironment(name: string): string {
    const value = process.env[name]
    if (!value) throw new Error(`${name} is required for browser tests`)
    return value
}

export const API_BASE_URL = requiredEnvironment('API_BASE_URL')
export const WEB_BASE_URL = requiredEnvironment('WEB_BASE_URL')
export const WEB_NO_SENTRY_URL = requiredEnvironment('WEB_NO_SENTRY_URL')
export const S3_ENDPOINT = requiredEnvironment('S3_ENDPOINT')
export const S3_BUCKET = requiredEnvironment('S3_BUCKET')

// Playwright의 HTTP 요청은 Chromium의 호스트 매핑을 거치지 않는다.
export const WEB_HTTP_BASE_URL = new URL(WEB_BASE_URL)
WEB_HTTP_BASE_URL.hostname = 'web'

export default defineConfig({
    testDir: process.env.MONKEY ? './monkey' : './e2e',
    outputDir: './_output/test-results',
    forbidOnly: true,
    workers: 1,
    reporter: [['list'], ['html', { outputFolder: './_output/report', open: 'never' }]],
    use: {
        baseURL: WEB_BASE_URL,
        screenshot: 'only-on-failure',
        trace: process.env.MONKEY && !process.env.MONKEY_STEPS ? 'off' : 'retain-on-failure',
        // 브라우저에서 Web Crypto를 쓸 수 있도록 web.localhost를 Docker의 web 서비스에 연결한다.
        launchOptions: {
            args: [
                `--host-resolver-rules=MAP ${new URL(WEB_BASE_URL).hostname} ${WEB_HTTP_BASE_URL.hostname}`
            ]
        }
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }]
})
