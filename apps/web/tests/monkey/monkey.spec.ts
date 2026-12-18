import { test, type Page } from '@playwright/test'
import { createHash, randomInt } from 'node:crypto'

type Action = [name: string, run: () => Promise<unknown>]

const keys = ['Tab', 'Shift+Tab', 'Enter', 'Escape', 'Backspace', 'Space', 'ArrowDown', 'ArrowUp']

async function chooseAction(page: Page, seed: string, step: number): Promise<Action> {
    const screen = await page.locator('body').evaluate((body) => {
        const selector =
            'a[href], button, input, textarea, select, [tabindex], [contenteditable], [role="button"]'
        const points = []
        for (const element of body.querySelectorAll(selector)) {
            if (element.matches(':disabled') || !element.checkVisibility()) continue
            const rect = element.getBoundingClientRect()
            const x = Math.floor(rect.left + rect.width / 2)
            const y = Math.floor(rect.top + rect.height / 2)
            if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight) points.push({ x, y })
        }
        return {
            points,
            width: innerWidth,
            height: innerHeight,
            back: navigation.canGoBack,
            forward: navigation.canGoForward
        }
    })

    // 단계마다 난수를 따로 만들어 이전 화면의 요소 수가 달라져도 다음 단계의 난수는 유지한다.
    const bytes = createHash('sha256').update(`${seed}:${step}`).digest()
    const key = keys[bytes[0] % keys.length]
    const text = bytes.toString('base64url').slice(0, 1 + (bytes[1] % bytes.length))
    const dy = bytes.readInt16BE(2) % screen.height
    const actions: Action[] = [
        [`키 ${key}`, () => page.keyboard.press(key)],
        [`입력 ${text}`, () => page.keyboard.insertText(text)],
        [`스크롤 ${dy}`, () => page.mouse.wheel(0, dy)],
        ['새로고침', () => page.reload()]
    ]
    if (screen.back) actions.push(['뒤로 가기', () => page.evaluate(() => history.back())])
    if (screen.forward) actions.push(['앞으로 가기', () => page.evaluate(() => history.forward())])

    screen.points.push({
        x: bytes.readUInt16BE(4) % screen.width,
        y: bytes.readUInt16BE(6) % screen.height
    })
    const clickCount = 1 + (bytes[8] % 3)
    for (const { x, y } of screen.points) {
        actions.push([
            `(${x}, ${y}) ${clickCount}회 클릭`,
            () => page.mouse.click(x, y, { clickCount })
        ])
    }
    return actions[bytes.readUInt32BE(9) % actions.length]
}

test('무작위로 화면을 조작해도 처리되지 않은 예외와 서버 오류가 발생하지 않는다', async ({
    page
}, testInfo) => {
    const seed = process.env.MONKEY_SEED ?? String(randomInt(2 ** 32))
    const steps = process.env.MONKEY_STEPS ? Number(process.env.MONKEY_STEPS) : undefined
    if (steps !== undefined && (!Number.isSafeInteger(steps) || steps < 1))
        throw new Error('행동 횟수를 확인하세요.')
    console.log(`시드 ${seed}, 행동 횟수 ${steps ?? '무제한'}`)
    page.setDefaultTimeout(testInfo.timeout)
    test.setTimeout(0)

    let failure: Error | undefined
    page.on('pageerror', (error) => {
        failure ??= error
    })
    page.on('response', (response) => {
        if (response.status() >= 500)
            failure ??= new Error(`${response.status()} ${new URL(response.url()).pathname}`)
    })

    const recent: string[] = []
    let step = 0
    try {
        await page.goto('/')
        if (failure) throw failure
        while (step < (steps ?? Infinity)) {
            const [name, run] = await chooseAction(page, seed, ++step)
            recent.push(`${step}. ${new URL(page.url()).pathname} — ${name}`)
            if (recent.length > 20) recent.shift()
            await run()
            if (failure) throw failure
        }
    } catch (error) {
        console.error(recent.join('\n'))
        console.error(`pnpm -C apps/web test:monkey ${seed} ${Math.max(1, step)}`)
        throw error
    }
})
