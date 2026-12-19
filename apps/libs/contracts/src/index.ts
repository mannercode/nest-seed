/** 공백을 포함한 유니코드 코드 포인트 수 */
export const PASSWORD_LENGTH = { min: 15, max: 128 } as const

export const REGISTRATION_PHOTO = {
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxSizeMiB: 5
} as const

export type AuthTokens = { accessToken: string; refreshToken: string }

// API 컨트롤러에서는 직렬화 전의 날짜 타입을 지정한다. JSON에서는 날짜와 시각 모두 문자열이다.
export type HomeView<BirthDate = string> = {
    user: {
        id: string
        name: string
        email: string
        birthDate: BirthDate
        photoAssetId: string | null
    }
    photoUrl: string | null
}

export type PhotoUpload<ExpiresAt = string> = {
    assetId: string
    /** S3 업로드 기한과 사진 소유자 등록 기한 중 이른 시각. 발급 후 설정을 바꿔도 두 기한은 유지된다. */
    expiresAt: ExpiresAt
    fields: Record<string, string>
    method: 'POST'
    url: string
}
