import { RedisModule, RedisModuleOptions } from '@mannercode/nest-common'
import { Module } from '@nestjs/common'
import { AppConfigService, REDIS_CONNECTION_NAME } from '#config'

@Module({
    imports: [
        RedisModule.forRootAsync(
            {
                inject: [AppConfigService],
                useFactory: (config: AppConfigService) => {
                    const { nodes, security } = config.redis
                    const redisOptions: RedisModuleOptions = {
                        nodes,
                        options: {
                            // 장애로 Redis 노드가 바뀌면 슬롯 정보가 갱신될 때까지 MOVED나 ASK가 반복될 수 있다.
                            // 그동안 요청을 다른 노드로 보낼 수 있는 횟수를 늘린다.
                            maxRedirections: 32,
                            // TLS 인증서의 DNS 이름을 검증할 때까지 초기 노드의 호스트명을 보존한다.
                            dnsLookup: (host, callback) => callback(null, host),
                            retryDelayOnFailover: 200,
                            retryDelayOnClusterDown: 200,
                            slotsRefreshTimeout: 5000,
                            redisOptions: {
                                ...security,
                                // 첫 TCP keep-alive 패킷을 보내기 전까지의 유휴 시간이다.
                                keepAlive: 30_000,
                                connectTimeout: 10_000,
                                // `null`이면 연결이 복구될 때까지 대기 중인 명령이 무한정 쌓일 수 있다.
                                maxRetriesPerRequest: 20
                            }
                        },
                        type: 'cluster'
                    }
                    return redisOptions
                }
            },
            REDIS_CONNECTION_NAME
        )
    ]
})
export class RedisSetupModule {}
