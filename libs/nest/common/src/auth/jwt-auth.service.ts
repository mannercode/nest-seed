import {
    ConflictException,
    Injectable,
    InternalServerErrorException,
    Logger,
    UnauthorizedException
} from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { Redis } from 'ioredis'
import type { AuthConfig, JwtAuthTokens } from './jwt-auth.types.js'
import { userSessionKeys } from './user-session-keys.js'
import { defaultTo, omit } from '@mannercode/utils'
import { ensure, generateShortId, sha256 } from '#common/utils'

export const JwtAuthErrors = {
    RefreshTokenReplaced: () => ({
        code: 'ERR_JWT_AUTH_REFRESH_TOKEN_REPLACED',
        message: 'The refresh token has already been replaced'
    }),
    RefreshTokenInvalid: () => ({
        code: 'ERR_JWT_AUTH_REFRESH_TOKEN_INVALID',
        message: 'The provided refresh token is invalid'
    })
}

const JWT_ALGORITHM = 'HS256' as const
const ROTATE_SESSION_SCRIPT = `
    local current = redis.call('GET', KEYS[1])
    if not current then return 0 end
    if current ~= ARGV[1] then return 2 end
    redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
    redis.call('PEXPIRE', KEYS[2], ARGV[3])
    return 1
`

/** 로그인 세션마다 현재 리프레시 토큰의 해시 하나만 보관한다. */
@Injectable()
export class JwtAuthService {
    private readonly logger = new Logger(JwtAuthService.name)

    constructor(
        private readonly jwtService: JwtService,
        private readonly config: AuthConfig,
        private readonly redis: Redis,
        public readonly prefix: string
    ) {}

    static getInjectionToken(name?: string) {
        return `JwtAuthService_${defaultTo(name, 'default')}`
    }

    /** @deprecated getInjectionToken을 사용한다. */
    static getName = JwtAuthService.getInjectionToken

    async generateAuthTokens(payload: object): Promise<JwtAuthTokens> {
        const userId = this.getSubjectId(payload)
        const sessionId = generateShortId(30)
        const tokens = await this.createTokens(payload, sessionId)
        const ttlMs = this.config.refreshTokenTtlMs
        const keys = userSessionKeys(this.prefix, userId)

        // 세션 데이터와 해당 사용자의 세션 ID 목록을 같은 hash slot에 둬 함께 생성한다.
        const results = await this.redis
            .multi()
            .set(keys.session(sessionId), sha256(tokens.refreshToken, 'hex'), 'PX', ttlMs)
            .sadd(keys.index, sessionId)
            .pexpire(keys.index, ttlMs)
            .exec()
        this.assertTransactionSucceeded(results)
        this.logger.log('token.issued', { userId, sessionId })
        return tokens
    }

    /**
     * 서명을 확인한 뒤 `validateSession`이 있으면 호출한다. 이 함수가 던진 예외는 그대로 전달한다.
     * 이때 새 토큰을 만들거나 Redis의 토큰 해시를 바꾸지 않는다.
     */
    async refreshAuthTokens(
        refreshToken: string,
        validateSession?: (
            subjectId: string,
            payload: Readonly<Record<string, unknown>>
        ) => Promise<void>
    ): Promise<JwtAuthTokens> {
        const payload = await this.verifyRefreshToken(refreshToken)
        const { userId, sessionId } = this.getSession(payload)
        await validateSession?.(userId, payload)
        const tokens = await this.createTokens(omit(payload, ['sessionId']), sessionId)

        // 로그아웃한 세션이 되살아나지 않도록 해시 확인과 교체를 한 번에 처리한다.
        const keys = userSessionKeys(this.prefix, userId)
        const result = await this.redis.eval(
            ROTATE_SESSION_SCRIPT,
            2,
            keys.session(sessionId),
            keys.index,
            sha256(refreshToken, 'hex'),
            sha256(tokens.refreshToken, 'hex'),
            this.config.refreshTokenTtlMs
        )
        if (result === 0) throw new UnauthorizedException(JwtAuthErrors.RefreshTokenInvalid())
        if (result === 2) throw new ConflictException(JwtAuthErrors.RefreshTokenReplaced())
        if (result !== 1) {
            throw new InternalServerErrorException('Internal server error', {
                cause: 'Refresh token rotation returned an invalid result'
            })
        }

        this.logger.log('token.refreshed', { userId, sessionId })
        return tokens
    }

    /** 이미 교체된 갱신 토큰도 JWT 검증을 통과하면 해당 세션을 종료한다. */
    async revokeSession(refreshToken: string): Promise<void> {
        const payload = await this.verifyRefreshToken(refreshToken)
        const { userId, sessionId } = this.getSession(payload)
        const keys = userSessionKeys(this.prefix, userId)
        const results = await this.redis
            .multi()
            .del(keys.session(sessionId))
            .srem(keys.index, sessionId)
            .exec()
        this.assertTransactionSucceeded(results)
        this.logger.log('session.revoked', { userId, sessionId })
    }

    /** @deprecated revokeSession을 사용한다. */
    revokeRefreshToken(refreshToken: string): Promise<void> {
        return this.revokeSession(refreshToken)
    }

    async revokeAllSessions(subjectId: string): Promise<void> {
        const keys = userSessionKeys(this.prefix, subjectId)
        const sessionIds = await this.redis.smembers(keys.index)
        if (sessionIds.length === 0) return

        // 조회한 세션만 제거한다. 그 이후 새 로그인으로 추가된 세션의 인덱스는 보존한다.
        const results = await this.redis
            .multi()
            .del(...sessionIds.map(keys.session))
            .srem(keys.index, ...sessionIds)
            .exec()
        this.assertTransactionSucceeded(results)
        this.logger.log('sessions.revoked', { userId: subjectId, sessionIds })
    }

    private assertTransactionSucceeded(results: [Error | null, unknown][] | null) {
        for (const [error] of ensure(results, 'Redis transaction was aborted')) {
            if (error) {
                throw new InternalServerErrorException('Internal server error', {
                    cause: error.message
                })
            }
        }
    }

    private async createTokens(payload: object, sessionId: string): Promise<JwtAuthTokens> {
        const accessToken = await this.createToken(
            payload,
            this.config.accessSecret,
            this.config.accessTokenTtlMs
        )
        const refreshToken = await this.createToken(
            { ...payload, sessionId },
            this.config.refreshSecret,
            this.config.refreshTokenTtlMs
        )
        return { accessToken, refreshToken }
    }

    private async createToken(payload: object, secret: string, ttlMs: number) {
        return this.jwtService.signAsync<object>(
            { ...payload, jti: generateShortId() },
            {
                algorithm: JWT_ALGORITHM,
                audience: this.config.audience,
                expiresIn: Math.floor(ttlMs / 1000),
                issuer: this.config.issuer,
                secret
            }
        )
    }

    private async verifyRefreshToken(token: string) {
        try {
            const decoded = await this.jwtService.verifyAsync(token, {
                algorithms: [JWT_ALGORITHM],
                audience: this.config.audience,
                issuer: this.config.issuer,
                secret: this.config.refreshSecret
            })
            return omit(decoded, ['aud', 'exp', 'iat', 'iss', 'jti'])
        } catch (error) {
            this.logger.warn('verify.failed', { reason: (error as Error).message })
            throw new UnauthorizedException(JwtAuthErrors.RefreshTokenInvalid())
        }
    }

    private getSession(payload: Record<string, unknown>) {
        const userId = this.getSubjectId(payload)
        const { sessionId } = payload
        if (typeof sessionId !== 'string' || !sessionId) {
            throw new UnauthorizedException(JwtAuthErrors.RefreshTokenInvalid())
        }
        return { userId, sessionId }
    }

    private getSubjectId({ sub }: { sub?: unknown }): string {
        if (typeof sub !== 'string' || !sub) {
            throw new UnauthorizedException(JwtAuthErrors.RefreshTokenInvalid())
        }
        return sub
    }
}
