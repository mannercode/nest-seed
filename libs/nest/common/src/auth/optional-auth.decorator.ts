import { type AuthGuards, setAuthPolicyWithFlag } from './auth-policy.js'

export const IS_OPTIONAL_AUTH_KEY = 'isOptionalAuth'

/**
 * Authorization 헤더가 없으면 req.user를 null로 두고, 있으면 지정한 가드로 검증한다.
 * 인자 없는 `@OptionalAuth()`는 `@UseGuards`로 인증 가드를 직접 등록할 때만 쓴다.
 */
export function OptionalAuth(...guards: AuthGuards | []) {
    return setAuthPolicyWithFlag({ mode: 'optional', guards }, IS_OPTIONAL_AUTH_KEY)
}
