import { expect, test, type Request, type Route } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'

type Action = [name: string, run: () => Promise<unknown>]

const imagePath = join(import.meta.dirname, 'fixtures/image.png')
const seed = process.env.MONKEY_SEED
const steps = Number(process.env.MONKEY_STEPS)

test('화면에서 임의로 행동해도 로그인 상태에 맞는 화면을 계속 조작할 수 있다', async ({ page }) => {
    if (!seed || !Number.isSafeInteger(steps) || steps < 1)
        throw new Error('시드와 행동 횟수를 확인하세요.')
    console.log(`pnpm -C apps/web test:monkey ${seed} ${steps}`)

    const email = `monkey-${randomUUID()}@example.com`
    const emailInput = page.getByLabel('이메일')
    const passwordInput = page.getByLabel('비밀번호')
    const password = 'Monkey password 123!'
    const photo = page.getByLabel('사진 (선택)')
    const logoutButton = page.getByRole('button', { name: '로그아웃' })
    let registered = false
    let withPhoto = false
    let loggedIn = false

    const errors: string[] = []
    const submissions: Request[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('response', (response) => {
        if (response.status() >= 500)
            errors.push(`${response.status()} ${new URL(response.url()).pathname}`)
    })
    page.on('request', (request) => {
        if (
            request.method() === 'POST' &&
            new URL(request.url()).pathname.startsWith('/api/users')
        ) {
            submissions.push(request)
        }
    })

    async function checkSubmissions(...expected: string[]) {
        const results = await Promise.all(
            submissions.splice(0).map(async (request) => {
                const response = await request.response()
                return `${new URL(request.url()).pathname} ${response?.status()}`
            })
        )
        expect(results).toEqual(expected)
    }

    async function followLink(name: string, path: string) {
        await page.getByRole('link', { name }).click()
        await expect(page).toHaveURL(path)
    }

    const openLogin: Action = ['로그인 화면', () => followLink('로그인', '/login')]
    const openSignup: Action = ['회원가입 화면', () => followLink('회원가입', '/signup')]

    async function fillForm(signup: boolean, value: string) {
        if (signup) await page.getByLabel('이름').fill('Monkey User')
        await emailInput.fill(email)
        await passwordInput.fill(value)
    }

    async function submit(title: '회원가입' | '로그인', method: 'enter' | 'dblclick') {
        const signup = title === '회원가입'
        await fillForm(signup, password)
        if (signup) withPhoto = Boolean(await photo.inputValue())
        if (method === 'enter') {
            await page.keyboard.press('Enter')
            await page.keyboard.press('Enter')
        } else {
            await page.getByRole('button', { name: title }).dblclick()
        }
        await expect(page).toHaveURL(signup ? '/login' : '/')
        if (signup) {
            await checkSubmissions(
                ...(withPhoto ? ['/api/users/photo-upload 201'] : []),
                '/api/users 201'
            )
            registered = true
        } else {
            await checkSubmissions('/api/users/login 204')
            loggedIn = true
        }
    }

    async function leaveLogin() {
        // 브라우저는 허용하지만 API가 거절하는 이메일로 로그인한다.
        await emailInput.fill('monkey@invalid')
        await passwordInput.fill(password)
        const login = Promise.withResolvers<Route>()
        await page.route('**/api/users/login', login.resolve, { times: 1 })
        await page.getByRole('button', { name: '로그인' }).click()
        const route = await login.promise
        await followLink('회원가입', '/signup')
        await route.continue()
        await checkSubmissions('/api/users/login 400')
        await expect(page).toHaveURL('/signup')
    }

    async function logout() {
        await logoutButton.click()
        await expect(page.getByRole('link', { name: '로그인' })).toBeVisible()
        await checkSubmissions('/api/users/logout 204')
        loggedIn = false
    }

    async function homeActions(): Promise<Action[]> {
        if (!loggedIn) {
            await expect(page.getByRole('link', { name: '로그인' })).toBeVisible()
            await expect(page.getByRole('link', { name: '회원가입' })).toBeVisible()
            return [openLogin, openSignup]
        }
        await expect(page.getByText(email)).toBeVisible()
        await expect(logoutButton).toBeEnabled()
        if (withPhoto) {
            const image = page.getByRole('img', { name: 'Monkey User의 프로필 사진' })
            await expect(image).toBeVisible()
            await expect
                .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
                .toBeGreaterThan(0)
        } else {
            await expect(page.getByText('등록한 사진이 없습니다.')).toBeVisible()
        }
        return [['로그아웃', logout]]
    }

    async function formActions(signup: boolean): Promise<Action[]> {
        const title = signup ? '회원가입' : '로그인'
        await expect(page.getByRole('heading', { name: title })).toBeVisible()
        await expect(page.getByRole('button', { name: title })).toBeEnabled()
        const actions: Action[] = [
            ['이메일 일부 입력', () => emailInput.fill('monkey@')],
            [
                '짧은 비밀번호로 제출',
                async () => {
                    await fillForm(signup, '🌱'.repeat(14))
                    await passwordInput.press('Enter')
                    await expect(passwordInput).toBeFocused()
                }
            ]
        ]
        if (signup) {
            actions.push(openLogin, ['사진 선택', () => photo.setInputFiles(imagePath)])
            if (await photo.inputValue())
                actions.push(['사진 선택 취소', () => photo.setInputFiles([])])
        } else {
            actions.push(openSignup, ['로그인 응답 전 회원가입 화면으로 이동', leaveLogin])
        }
        if (signup ? !registered : registered) {
            actions.push(
                [`${title} 버튼 두 번 클릭`, () => submit(title, 'dblclick')],
                [`${title} Enter 두 번`, () => submit(title, 'enter')]
            )
        }
        return actions
    }

    async function actionsForScreen(): Promise<Action[]> {
        const path = new URL(page.url()).pathname
        expect(['/', '/login', '/signup']).toContain(path)
        const actions = path === '/' ? await homeActions() : await formActions(path === '/signup')
        actions.unshift(['새로고침', () => page.reload()])
        const history = await page.evaluate(() => ({
            back: navigation.canGoBack,
            forward: navigation.canGoForward
        }))
        if (history.back) actions.push(['뒤로 가기', () => page.goBack()])
        if (history.forward) actions.push(['앞으로 가기', () => page.goForward()])
        const status = await page.evaluate(async () => (await fetch('/api/users/me')).status)
        expect(status).toBe(loggedIn ? 200 : 401)
        if (!loggedIn) await expect(page.getByText(email)).toHaveCount(0)
        await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
        expect(errors).toEqual([])
        return actions
    }

    await page.goto('/signup')
    let actions = await actionsForScreen()
    for (let step = 1; step <= steps; step++) {
        const random = createHash('sha256').update(`${seed}:${step}`).digest().readUInt32BE()
        const [name, run] = actions[random % actions.length]!
        const label = `${step}. ${new URL(page.url()).pathname} — ${name}`
        console.log(label)
        await test.step(label, async () => {
            await run()
            actions = await actionsForScreen()
            await checkSubmissions()
        })
    }
})
