import { setAuthPolicyWithFlag } from './auth-policy.js'

export const IS_PUBLIC_KEY = 'isPublic'

/** Authorization 헤더가 있어도 인증을 시도하지 않는다. */
export const Public = () => setAuthPolicyWithFlag({ mode: 'public' }, IS_PUBLIC_KEY)
