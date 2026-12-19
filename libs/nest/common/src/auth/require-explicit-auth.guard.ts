import {
    type CanActivate,
    type ExecutionContext,
    ForbiddenException,
    Injectable,
    UnauthorizedException
} from '@nestjs/common'
import { ModuleRef, Reflector } from '@nestjs/core'
import { AUTH_POLICY, type AuthPolicy } from './auth-policy.js'

/** 메서드의 정책을 우선하고 컨트롤러에도 정책이 없으면 접근을 거부한다. */
@Injectable()
export class RequireExplicitAuthGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly moduleRef: ModuleRef
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const policy = this.reflector.getAllAndOverride<AuthPolicy>(AUTH_POLICY, [
            context.getHandler(),
            context.getClass()
        ])
        if (policy?.mode === 'public') return true
        if (!policy?.guards.length) throw new ForbiddenException()

        const request = context.switchToHttp().getRequest()
        const authorization: string | undefined = request.headers.authorization
        if (policy.mode === 'optional' && authorization === undefined) {
            request.user = null
            return true
        }

        let lastFailure: UnauthorizedException | undefined
        for (const Guard of policy.guards) {
            const guard = this.moduleRef.get(Guard, { strict: false })
            try {
                request.user = await guard.authenticate(authorization)
                return true
            } catch (error) {
                if (!(error instanceof UnauthorizedException)) throw error
                lastFailure = error
            }
        }
        throw lastFailure
    }
}
