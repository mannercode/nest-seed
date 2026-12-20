import { Injectable } from '@nestjs/common'
import type { RedisConnection } from '#common/redis'
import { getByPath } from '@mannercode/utils'

@Injectable()
export class RedisHealthIndicator {
    async check(key: string, redis: RedisConnection) {
        try {
            await redis.ping()

            return { [key]: { status: 'up' as const } }
        } catch (error: unknown) {
            const reason = getByPath(error, 'message', String(error))
            return { [key]: { reason, status: 'down' as const } }
        }
    }

    /** @deprecated check를 사용한다. */
    isHealthy(key: string, redis: RedisConnection) {
        return this.check(key, redis)
    }
}
