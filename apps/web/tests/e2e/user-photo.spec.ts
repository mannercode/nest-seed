import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock } from 'node:test'
import { NextRequest } from 'next/server.js'

import { API_BASE_URL, S3_BUCKET, S3_ENDPOINT, WEB_BASE_URL } from '../playwright.config'
import { GET as downloadPhoto } from '@/app/storage/route'
import { photoUrl } from '@/lib/photos'

const storage = new URL(S3_ENDPOINT)
test.describe('사진 다운로드를 취소하면', () => {
    test.afterEach(() => mock.restoreAll())
    test('저장소 요청도 중단된다', async () => {
        const fetchStorage = globalThis.fetch
        const cancelled: string[] = []
        mock.method(globalThis, 'fetch', (url: URL, options: RequestInit) => {
            options.signal?.addEventListener('abort', () => cancelled.push(url.href))
            return fetchStorage(url, options)
        })
        const controller = new AbortController()
        const target = `${storage.href.replace(/\/$/, '')}/${S3_BUCKET}/photo.png`
        const request = new NextRequest(new URL(photoUrl(target), WEB_BASE_URL), {
            signal: controller.signal
        })
        const download = downloadPhoto(request)
        controller.abort()
        await expect(download).rejects.toMatchObject({ name: 'AbortError' })
        expect(cancelled).toContain(target)
    })
})

const otherBucket = S3_BUCKET + '-other'
for (const [condition, target] of [
    ['다른 저장소', 'https://other-storage.example/photo.png'],
    ['경로에 있는 다른 버킷', `${storage.href.replace(/\/$/, '')}/${otherBucket}/photo.png`],
    ['호스트명에 있는 다른 버킷', `${storage.protocol}//${otherBucket}.${storage.host}/photo.png`]
] as const) {
    test.describe(`사진 주소의 대상이 ${condition}이면`, () => {
        test('사진 프록시가 400을 반환한다', async ({ page }) => {
            const response = await page.goto(photoUrl(target))
            expect(response?.status()).toBe(400)
        })
    })
}

test.describe('가입 양식에 사진을 첨부한 뒤', () => {
    const imagePath = join(import.meta.dirname, 'fixtures/image.png')
    const password = '🌱'.repeat(15)
    let email: string
    test.beforeEach(async ({ page }) => {
        email = `photo-${randomUUID()}@example.com`
        await page.goto(`${WEB_BASE_URL}/signup`)
        await page.getByRole('textbox', { name: '이름' }).fill('Photo User')
        await page.getByRole('textbox', { name: '이메일' }).fill(email)
        await page.getByLabel('비밀번호').fill(password)
        await page.getByLabel('사진 (선택)').setInputFiles(imagePath)
    })
    test('이모지 15자로 가입하고 로그인하면 본인 정보와 업로드한 사진을 표시한다', async ({
        page
    }) => {
        await page.getByRole('button', { name: '회원가입' }).click()
        await expect(page).toHaveURL(`${WEB_BASE_URL}/login`)
        await page.getByRole('textbox', { name: '이메일' }).fill(email)
        await page.getByLabel('비밀번호').fill(password)
        const [download] = await Promise.all([
            page.waitForResponse(
                (response) =>
                    response.request().resourceType() === 'image' &&
                    new URL(response.url()).pathname === '/storage'
            ),
            page.getByRole('button', { name: '로그인' }).click()
        ])
        expect(download.status()).toBe(200)
        await expect(page.getByText(email)).toBeVisible()
        const photo = page.getByRole('img', { name: 'Photo User의 프로필 사진' })
        await expect(photo).toBeVisible()
        await expect
            .poll(() => photo.evaluate((image) => (image as HTMLImageElement).naturalWidth))
            .toBeGreaterThan(0)
        const source = await photo.evaluate((image) => (image as HTMLImageElement).currentSrc)
        expect(source === download.url()).toBe(true)
        expect((await download.body()).equals(await readFile(imagePath))).toBe(true)
    })
    test.describe('사진 전송이 실패하면', () => {
        test.beforeEach(async ({ page }) => {
            await page.route(
                (url) => url.pathname === '/storage',
                (route) => route.fulfill({ status: 503, body: 'Storage unavailable' })
            )
        })
        test('가입 화면에 실패를 표시하고 계정을 만들지 않는다', async ({ page, request: api }) => {
            await page.getByRole('button', { name: '회원가입' }).click()
            await expect(page.getByRole('alert').filter({ hasText: '사진' })).toContainText(
                '사진 업로드에 실패했습니다.'
            )
            await expect(page).toHaveURL(`${WEB_BASE_URL}/signup`)
            const login = await api.post(`${API_BASE_URL}/users/login`, {
                data: { email, password }
            })
            expect(login.status()).toBe(401)
        })
    })
})
