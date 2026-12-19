import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { JsonWebTokenError } from '@nestjs/jwt'
import { JwtVerifier } from './jwt-verifier.js'
import { IS_OPTIONAL_AUTH_KEY } from './optional-auth.decorator.js'
import { IS_PUBLIC_KEY } from './public.decorator.js'

export type BearerAuthOptions = {
    /** 설정하면 `aud` 클레임이 필수가 되고, 값이 다른 토큰은 거절한다. */
    audience?: string
    /** 설정하면 `iss` 클레임이 필수가 되고, 값이 다른 토큰은 거절한다. */
    issuer?: string
    secret: string
    /** 서명 검증 뒤 애플리케이션에서 요구하는 payload 형식을 확인한다. */
    validate?: (payload: unknown) => Promise<boolean>
}

export type AuthGuardOptions = {
    bearer: BearerAuthOptions
    /** true이면 `Authorization` 헤더가 없을 때도 통과시키고 `req.user`를 null로 둔다. */
    optional?: boolean
    /** 인증 실패 시 사용할 401 응답 본문. 생략하면 Nest 기본 응답을 쓴다. */
    errorBody?: string | object
}

@Injectable()
export abstract class AuthGuard implements CanActivate {
    constructor(
        protected readonly jwtVerifier: JwtVerifier,
        protected readonly reflector: Reflector,
        protected readonly options: AuthGuardOptions
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        if (this.isPublicRoute(context)) return true

        const request = context.switchToHttp().getRequest()
        const authorization: string | undefined = request.headers.authorization

        if (!authorization && (this.options.optional || this.isOptionalRoute(context))) {
            request.user = null
            return true
        }

        const token = this.bearerToken(authorization)
        request.user = await this.verifyBearer(token, this.options.bearer)
        return true
    }

    /** 명시한 정책에서 호출한다. optional 설정을 적용하지 않고 검증기 장애를 그대로 전달한다. */
    async authenticate(authorization: string | undefined): Promise<unknown> {
        const token = this.bearerToken(authorization)
        return this.verifyBearer(token, this.options.bearer, 'propagate')
    }

    private bearerToken(authorization: string | undefined): string {
        if (!authorization) throw new UnauthorizedException(this.options.errorBody)

        const sep = authorization.indexOf(' ')
        if (sep === -1) {
            throw new UnauthorizedException(this.options.errorBody)
        }
        const scheme = authorization.slice(0, sep)
        const token = authorization.slice(sep + 1).trim()
        if (scheme.toLowerCase() !== 'bearer') {
            throw new UnauthorizedException(this.options.errorBody)
        }

        return token
    }

    // @UseGuards로 직접 등록한 가드는 기존대로 검증기 오류를 모두 401로 변환한다.
    protected async verifyBearer(
        token: string,
        bearer: BearerAuthOptions,
        onVerifierError: 'unauthorized' | 'propagate' = 'unauthorized'
    ): Promise<unknown> {
        let payload: unknown
        try {
            payload = await this.jwtVerifier.verify(token, {
                audience: bearer.audience,
                issuer: bearer.issuer,
                secret: bearer.secret
            })
        } catch (error) {
            // JWT의 JSON이 깨지면 SyntaxError가 발생한다.
            const invalidToken = error instanceof JsonWebTokenError || error instanceof SyntaxError
            if (onVerifierError === 'propagate' && !invalidToken) throw error
            throw new UnauthorizedException(this.options.errorBody)
        }

        if (bearer.validate && !(await bearer.validate(payload))) {
            throw new UnauthorizedException(this.options.errorBody)
        }
        return payload
    }

    protected isPublicRoute(context: ExecutionContext): boolean {
        return this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
            context.getHandler(),
            context.getClass()
        ])
    }

    protected isOptionalRoute(context: ExecutionContext): boolean {
        return this.reflector.getAllAndOverride<boolean>(IS_OPTIONAL_AUTH_KEY, [
            context.getHandler(),
            context.getClass()
        ])
    }
}
