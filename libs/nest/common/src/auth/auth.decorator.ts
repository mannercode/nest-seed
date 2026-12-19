import { type AuthGuards, setAuthPolicy } from './auth-policy.js'

/** 지정한 가드 중 하나가 인증에 성공해야 한다. 선언한 순서대로 검증한다. */
export function Auth(...guards: AuthGuards) {
    return setAuthPolicy({ mode: 'required', guards })
}
