import {
    CacheService,
    getRedisConnectionToken,
    sha256,
    TimeUtil,
    type RedisConnection
} from '@mannercode/nest-common'
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common'
import { AppConfigService, REDIS_CONNECTION_NAME } from '#config'
import { AuthErrors } from './errors.js'

@Injectable()
export class LoginRateLimiterService {
    private readonly failureWindowMs: number
    private readonly ipFailureLimit: number
    private readonly counters: CacheService

    constructor(
        @Inject(getRedisConnectionToken(REDIS_CONNECTION_NAME)) redis: RedisConnection,
        config: AppConfigService
    ) {
        this.failureWindowMs = TimeUtil.toMs(config.loginRateLimit.failureWindow)
        this.ipFailureLimit = config.loginRateLimit.ipFailureLimit
        this.counters = new CacheService(redis, `login-rate-limit:${config.projectId}`)
    }

    async assertAllowed(ip: string): Promise<void> {
        const failures = Number((await this.counters.get(this.getIpKey(ip))) ?? 0)
        if (this.ipFailureLimit <= failures) this.throwRateLimited()
    }

    async recordFailure(ip: string): Promise<void> {
        const failures = await this.counters.incrementWithExpiry(
            this.getIpKey(ip),
            this.failureWindowMs
        )
        // 여러 요청이 첫 검사를 동시에 통과할 수 있어 실패 횟수를 늘린 뒤 한도를 다시 확인한다.
        if (this.ipFailureLimit < failures) this.throwRateLimited()
    }

    private getIpKey(ip: string): string {
        return `ip:${sha256(ip.trim().toLowerCase(), 'base64url')}`
    }

    private throwRateLimited(): never {
        throw new HttpException(AuthErrors.LoginRateLimited(), HttpStatus.TOO_MANY_REQUESTS)
    }
}
