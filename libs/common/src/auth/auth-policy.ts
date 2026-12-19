import { applyDecorators, type CustomDecorator, SetMetadata, type Type } from '@nestjs/common'
import type { AuthGuard } from './auth.guard.js'

export const AUTH_POLICY = Symbol('AUTH_POLICY')

export type AuthGuards = [Type<AuthGuard>, ...Type<AuthGuard>[]]
export type AuthPolicy =
    | { mode: 'required'; guards: AuthGuards }
    | { mode: 'optional'; guards: AuthGuards | [] }
    | { mode: 'public' }

export function setAuthPolicy(policy: AuthPolicy): ClassDecorator & MethodDecorator {
    return (target: object, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
        const subject = descriptor?.value ?? target
        if (Reflect.hasOwnMetadata(AUTH_POLICY, subject)) {
            throw new TypeError(`Multiple authentication policies on ${subject.name}`)
        }
        Reflect.defineMetadata(AUTH_POLICY, policy, subject)
    }
}

// @UseGuards로 등록한 기존 가드와 메타데이터를 읽는 호출자를 위해 이전 키도 유지한다.
export function setAuthPolicyWithFlag(policy: AuthPolicy, key: string): CustomDecorator {
    return Object.assign(applyDecorators(setAuthPolicy(policy), SetMetadata(key, true)), {
        KEY: key
    })
}
