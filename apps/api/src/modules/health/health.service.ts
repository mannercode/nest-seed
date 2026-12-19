import {
    getNatsConnectionToken,
    getRedisConnectionToken,
    NatsHealthIndicator,
    MongoHealthIndicator,
    RedisHealthIndicator,
    type NatsConnection,
    type RedisConnection,
    MongoConnection
} from '@mannercode/nest-common'
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common'
import { NATS_CONNECTION_NAME, REDIS_CONNECTION_NAME } from '#config'
import { MessageConsumer } from '#infrastructure'
import { RestateHealthIndicator } from './restate.health-indicator.js'

type HealthState = { status: 'down' | 'up' } & Record<string, unknown>
type HealthCheckResult = Record<string, HealthState>

@Injectable()
export class HealthService {
    constructor(
        private readonly redisHealth: RedisHealthIndicator,
        private readonly natsHealth: NatsHealthIndicator,
        private readonly restateHealth: RestateHealthIndicator,
        private readonly mongoHealth: MongoHealthIndicator,
        private readonly mongo: MongoConnection,
        private readonly eventConsumer: MessageConsumer,
        @Inject(getRedisConnectionToken(REDIS_CONNECTION_NAME))
        private readonly redisConnection: RedisConnection,
        @Inject(getNatsConnectionToken(NATS_CONNECTION_NAME))
        private readonly natsConnection: NatsConnection
    ) {}

    async check(scope: 'all' | 'ready') {
        const checks: (Promise<HealthCheckResult> | HealthCheckResult)[] = [
            this.mongoHealth.isHealthy('mongodb', this.mongo),
            this.redisHealth.isHealthy('redis', this.redisConnection)
        ]
        // 이벤트나 워크플로만 중단됐을 때도 회원 요청은 처리할 수 있다.
        if (scope === 'all') {
            checks.push(
                this.eventConsumer.isRunning
                    ? this.natsHealth.isHealthy('nats', this.natsConnection)
                    : { nats: { status: 'down', reason: 'JetStream message consumer is stopped' } },
                this.restateHealth.isHealthy('restate')
            )
        }
        const results = await Promise.all(checks)
        const info: HealthCheckResult = {}
        const error: HealthCheckResult = {}

        results.forEach((result) => {
            Object.entries(result).forEach(([key, state]) => {
                const target = state.status === 'up' ? info : error
                target[key] = state
            })
        })

        const response = scope === 'all' ? { details: { ...info, ...error }, error, info } : {}

        if (Object.keys(error).length > 0) {
            throw new ServiceUnavailableException({ status: 'error', ...response })
        }

        return { status: 'ok', ...response }
    }
}
