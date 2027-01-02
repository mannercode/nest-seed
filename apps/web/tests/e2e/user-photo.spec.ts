import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock } from 'node:test'
import { NextRequest } from 'next/server.js'

import { test } from '../instrumentation/test'
import { S3_BUCKET, S3_ENDPOINT, WEB_BASE_URL, WEB_HTTP_BASE_URL } from '../playwright.config'
import { GET as downloadPhoto } from '@/app/storage/route'
import { storageProxyPath } from '@/lib/photos'

const storage = new URL(S3_ENDPOINT)
const basePath = storage.pathname.replace(/\/$/, '')
const storagePhotoUrl = (bucket: string) => `${storage.origin}${basePath}/${bucket}/photo.png`
const bucketHostPhotoUrl = (bucket: string) =>
    `${storage.protocol}//${bucket}.${storage.host}${basePath}/photo.png`
const storedPhoto = storagePhotoUrl(S3_BUCKET)

for (const [name, value] of Object.entries({ S3_ENDPOINT, S3_BUCKET })) {
    test(`사진 프록시에 ${name} 설정이 없으면 해당 설정이 필요하다는 예외를 던진다`, async () => {
        const request = new NextRequest(new URL(storageProxyPath(storedPhoto), WEB_BASE_URL))
        delete process.env[name]
        try {
            await expect(downloadPhoto(request)).rejects.toThrow(`${name} is required`)
        } finally {
            process.env[name] = value
        }
    })
}

test.describe('버킷 이름이 호스트명에 있는 사진 주소로 다운로드하면', () => {
    test.afterEach(() => mock.restoreAll())
    test('주소와 쿼리를 그대로 전달하고 다운로드를 취소하면 저장소 요청도 중단한다', async () => {
        const target = bucketHostPhotoUrl(S3_BUCKET) + '?X-Amz-Credential=test%2Fregion'
        const fetchStorage = globalThis.fetch
        const cancelled: string[] = []
        mock.method(globalThis, 'fetch', (url: URL, options: RequestInit) => {
            options.signal?.addEventListener('abort', () => cancelled.push(url.href))
            return fetchStorage(url, options)
        })
        const controller = new AbortController()
        const request = new NextRequest(new URL(storageProxyPath(target), WEB_BASE_URL), {
            signal: controller.signal
        })
        const download = downloadPhoto(request)
        controller.abort()
        await expect(download).rejects.toMatchObject({ name: 'AbortError' })
        expect(cancelled).toContain(target)
    })
})

async function expectRejectedPhoto(request: APIRequestContext, target: string) {
    const url = new URL(storageProxyPath(target), WEB_HTTP_BASE_URL)
    const response = await request.get(url.href, { maxRedirects: 0 })
    expect(response.status()).toBe(400)
}

test('사진 주소가 다른 저장소를 가리키면 프록시가 400을 반환한다', async ({ request }) => {
    const target = new URL(storedPhoto)
    target.hostname = 'other-storage.example'
    await expectRejectedPhoto(request, target.href)
})

const otherBucket = S3_BUCKET + '-other'

test('사진 주소의 경로에 다른 버킷이 있으면 프록시가 400을 반환한다', async ({ request }) => {
    await expectRejectedPhoto(request, storagePhotoUrl(otherBucket))
})

test('사진 주소의 호스트명에 다른 버킷이 있으면 프록시가 400을 반환한다', async ({ request }) => {
    await expectRejectedPhoto(request, bucketHostPhotoUrl(otherBucket))
})

test('사진 주소가 FTP를 사용하면 프록시가 400을 반환한다', async ({ request }) => {
    const target = new URL(storedPhoto)
    target.protocol = 'ftp:'
    await expectRejectedPhoto(request, target.href)
})

test('사진 주소에 사용자 이름이 있으면 프록시가 400을 반환한다', async ({ request }) => {
    const target = new URL(storedPhoto)
    target.username = 'user'
    await expectRejectedPhoto(request, target.href)
})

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

    async function submit(page: Page, status: number) {
        const [response] = await Promise.all([
            page.waitForResponse('/api/users'),
            page.getByRole('button', { name: '회원가입' }).click()
        ])
        expect(response.status()).toBe(status)
        return response.request().postDataJSON().photoAssetId
    }

    async function interruptSignup(page: Page, status: number, code: string) {
        await page.route(
            '/api/users',
            (route) => route.fulfill({ status, json: { code, message: '가입 요청 중단' } }),
            { times: 1 }
        )
        const id = await submit(page, status)
        expect(id).toEqual(expect.any(String))
        await expect(page.getByRole('main').getByRole('alert')).toHaveText('가입 요청 중단')
        return id
    }

    test('업로드 뒤 가입 서버가 500을 반환하면 재제출할 때 같은 사진 ID를 보낸다', async ({
        page
    }) => {
        const original = await interruptSignup(page, 500, 'UNAVAILABLE')
        expect(await submit(page, 201)).toBe(original)
        await expect(page).toHaveURL('/login')
    })

    test('사진이 만료되면 재제출할 때 다시 업로드한 사진 ID를 보낸다', async ({ page }) => {
        const expired = await interruptSignup(page, 404, 'ERR_ASSET_UPLOAD_EXPIRED')
        const replacement = await submit(page, 201)
        expect(replacement).toEqual(expect.any(String))
        expect(replacement).not.toBe(expired)
    })

    test('가입 요청이 실패한 뒤 사진을 제거하면 재제출할 때 사진 ID를 보내지 않는다', async ({
        page
    }) => {
        await interruptSignup(page, 500, 'UNAVAILABLE')
        await page.getByLabel('사진 (선택)').setInputFiles([])
        expect(await submit(page, 201)).toBeUndefined()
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
        test('가입 화면에 실패를 표시하고 같은 이메일로 사진 없이 가입할 수 있다', async ({
            page
        }) => {
            await page.getByRole('button', { name: '회원가입' }).click()
            await expect(page.getByRole('alert').filter({ hasText: '사진' })).toContainText(
                '사진 업로드에 실패했습니다.'
            )
            await expect(page).toHaveURL(`${WEB_BASE_URL}/signup`)
            await page.getByLabel('사진 (선택)').setInputFiles([])
            const [signup] = await Promise.all([
                page.waitForResponse('/api/users'),
                page.getByRole('button', { name: '회원가입' }).click()
            ])
            expect(signup.status()).toBe(201)
            expect(signup.request().postDataJSON().email).toBe(email)
            await expect(page).toHaveURL('/login')
        })
    })
})
