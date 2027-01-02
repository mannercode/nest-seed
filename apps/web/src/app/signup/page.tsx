'use client'

import { REGISTRATION_PHOTO, UserSchema } from 'api/dtos'
import { errorMessageOr } from '@mannercode/utils'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { ApiError, postJson } from '@/lib/api-client'
import { passwordInput } from '@/lib/password-input'
import { uploadRegistrationPhoto } from '@/lib/photos'

const invalidPhotoCodes = new Set([
    'ERR_ASSET_UPLOAD_EXPIRED',
    'ERR_ASSET_ALREADY_OWNED',
    'ERR_MONGO_DOCUMENT_NOT_FOUND',
    'ERR_REGISTRATION_PHOTO_INCOMPLETE'
])

export default function SignupPage() {
    const router = useRouter()
    const [name, setName] = useState('')
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [birthDate, setBirthDate] = useState('2000-01-01')
    const [photo, setPhoto] = useState<File | null>(null)
    const photoAssetId = useRef<string | undefined>(undefined)
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault()
        setError(null)
        setBusy(true)
        try {
            // 대기 중인 가입은 같은 사진 ID로 다시 제출해야 이어서 처리할 수 있다.
            if (photo) photoAssetId.current ??= await uploadRegistrationPhoto(photo)
            await postJson(
                '/users',
                { name, email, password, birthDate, photoAssetId: photoAssetId.current },
                UserSchema
            )
            router.push('/login')
        } catch (err) {
            if (err instanceof ApiError && err.code && invalidPhotoCodes.has(err.code)) {
                photoAssetId.current = undefined
            }
            setError(errorMessageOr(err, '회원가입 실패'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <main className="flex min-h-screen items-center justify-center px-6 py-12">
            <form
                onSubmit={onSubmit}
                className="w-full max-w-md space-y-5 rounded-xl bg-white p-8 shadow"
            >
                <h1 className="text-xl font-semibold">회원가입</h1>
                <label className="block text-sm font-medium text-slate-700">
                    이름
                    <input
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className={inputCls}
                    />
                </label>
                <label className="block text-sm font-medium text-slate-700">
                    이메일
                    <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className={inputCls}
                    />
                </label>
                <label className="block text-sm font-medium text-slate-700">
                    비밀번호
                    <input
                        type="password"
                        {...passwordInput}
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className={inputCls}
                    />
                </label>
                <label className="block text-sm font-medium text-slate-700">
                    생년월일
                    <input
                        type="date"
                        required
                        value={birthDate}
                        onChange={(e) => setBirthDate(e.target.value)}
                        className={inputCls}
                    />
                </label>
                <label className="block text-sm font-medium text-slate-700">
                    사진 (선택)
                    <input
                        type="file"
                        accept={REGISTRATION_PHOTO.mimeTypes.join(',')}
                        disabled={busy}
                        onChange={(e) => {
                            photoAssetId.current = undefined
                            setPhoto(e.target.files?.[0] ?? null)
                        }}
                        className={inputCls}
                    />
                    <span className="mt-1 block text-xs text-slate-500">
                        JPEG·PNG·WebP, 최대 {REGISTRATION_PHOTO.maxSizeMiB} MiB
                    </span>
                </label>
                {error && (
                    <p role="alert" className="text-sm text-red-600">
                        {error}
                    </p>
                )}
                <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
                >
                    {busy ? '가입 중…' : '회원가입'}
                </button>
                <p className="text-center text-sm text-slate-500">
                    이미 계정이 있으면{' '}
                    <Link href="/login" className="font-medium text-slate-900 underline">
                        로그인
                    </Link>
                </p>
            </form>
        </main>
    )
}

const inputCls =
    'mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none'
