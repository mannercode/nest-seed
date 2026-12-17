import { SetMetadata } from '@nestjs/common'

export const IS_OPTIONAL_AUTH_KEY = 'isOptionalAuth'

/**
 * 컨트롤러나 라우트에 `@OptionalAuth()`를 붙이거나 가드에 `optional: true`를 설정하면
 * `Authorization` 헤더를 생략할 수 있다. 헤더가 없으면 `req.user`는 `null`이다.
 * 헤더가 있으면 Bearer 토큰을 검증한다.
 */
export const OptionalAuth = () => SetMetadata(IS_OPTIONAL_AUTH_KEY, true)
