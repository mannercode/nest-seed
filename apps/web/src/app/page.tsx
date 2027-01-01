'use client'

import { type HomeViewDto, HomeViewSchema } from 'api/dtos'
import { errorMessageOr } from '@mannercode/utils'
import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ApiError, getJson, postNoContent } from '@/lib/api-client'
import { storageProxyPath } from '@/lib/photos'

export default function HomePage() {
    const [home, setHome] = useState<HomeViewDto | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [loggingOut, setLoggingOut] = useState(false)

    useEffect(() => {
        let cancelled = false
        async function load() {
            try {
                const result = await getJson('/views/web/home', HomeViewSchema)
                if (!cancelled) setHome(result)
            } catch (err) {
                if (!cancelled && !(err instanceof ApiError && err.status === 401))
                    setError(errorMessageOr(err, '내 정보를 불러올 수 없습니다.'))
            } finally {
                if (!cancelled) setLoading(false)
            }
        }
        void load()
        return () => {
            cancelled = true
        }
    }, [])

    async function onLogout() {
        setLoggingOut(true)
        setError(null)
        try {
            await postNoContent('/users/logout', {})
        } catch (err) {
            setError(errorMessageOr(err, '로그아웃에 실패했습니다.'))
        } finally {
            setHome(null)
            setLoggingOut(false)
        }
    }

    function renderContent() {
        if (loading) return <p className="mt-6 text-slate-500">불러오는 중…</p>
        if (!home) {
            return (
                <section className="mt-6">
                    <p>로그인하면 내 정보와 사진을 확인할 수 있습니다.</p>
                    <nav className="mt-4 flex gap-4">
                        <Link href="/login" className="underline">
                            로그인
                        </Link>
                        <Link href="/signup" className="underline">
                            회원가입
                        </Link>
                    </nav>
                </section>
            )
        }

        const { user, photoUrl } = home
        return (
            <section className="mt-6 rounded-xl bg-white p-6 shadow">
                {photoUrl ? (
                    <Image
                        src={storageProxyPath(photoUrl)}
                        alt={user.name + '의 프로필 사진'}
                        width={128}
                        height={128}
                        unoptimized
                        className="mb-6 rounded-lg object-cover"
                    />
                ) : (
                    <p className="mb-6 text-sm text-slate-500">등록한 사진이 없습니다.</p>
                )}
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
                    <dt>이름</dt>
                    <dd>{user.name}</dd>
                    <dt>이메일</dt>
                    <dd>{user.email}</dd>
                    <dt>생년월일</dt>
                    <dd>{user.birthDate.toString()}</dd>
                </dl>
                <button
                    type="button"
                    onClick={() => void onLogout()}
                    disabled={loggingOut}
                    className="mt-8 underline"
                >
                    {loggingOut ? '로그아웃 중…' : '로그아웃'}
                </button>
            </section>
        )
    }

    return (
        <main className="mx-auto max-w-xl px-6 py-12">
            <h1 className="text-2xl font-semibold">내 정보</h1>
            {error && (
                <p role="alert" className="mt-4 text-sm text-red-600">
                    {error}
                </p>
            )}
            {renderContent()}
        </main>
    )
}
