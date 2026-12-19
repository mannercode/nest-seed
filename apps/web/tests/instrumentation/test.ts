import { test as base, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { WEB_BASE_URL } from '../playwright.config'

declare global {
    var __coverage__: unknown
}

const coverageDir = process.env.WEB_COVERAGE_DIR

function saveCoverage(source: string, coverage: unknown) {
    if (coverageDir && coverage)
        writeFileSync(join(coverageDir, `${source}-${randomUUID()}.json`), JSON.stringify(coverage))
}

async function usePage(page: Page, use: (page: Page) => Promise<void>) {
    if (!coverageDir) return use(page)

    // API 응답 문서로 이동해도 이전 화면의 카운터를 같은 탭에서 이어 간다.
    await page.addInitScript((origin) => {
        if (window !== window.top || location.origin !== origin) return
        const previous = sessionStorage.getItem('__coverage__')
        if (previous) globalThis.__coverage__ = JSON.parse(previous)
        window.addEventListener('pagehide', () => {
            if (globalThis.__coverage__)
                sessionStorage.setItem('__coverage__', JSON.stringify(globalThis.__coverage__))
        })
    }, new URL(WEB_BASE_URL).origin)
    await use(page)
    if (!page.isClosed())
        saveCoverage('browser', await page.evaluate(() => globalThis.__coverage__))
}

if (coverageDir && process.env.TEST_WORKER_INDEX) {
    process.once('exit', () => saveCoverage('worker', globalThis.__coverage__))
}

export const test = base.extend<{ otherPage: Page }>({
    page: async ({ page }, use) => usePage(page, use),
    otherPage: async ({ browser }, use) => {
        const page = await browser.newPage({ baseURL: WEB_BASE_URL })
        try {
            await usePage(page, use)
        } finally {
            await page.close()
        }
    }
})
