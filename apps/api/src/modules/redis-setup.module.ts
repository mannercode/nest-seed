import { RedisModule, RedisModuleOptions } from '@mannercode/common'
import { Module } from '@nestjs/common'
import { AppConfigService, REDIS_CONNECTION_NAME } from '#config'

@Module({
    imports: [
        RedisModule.forRootAsync(
            {
                inject: [AppConfigService],
                useFactory: (config: AppConfigService) => {
                    const { nodes } = config.redis
                    const redisOptions: RedisModuleOptions = {
                        nodes,
                        options: {
                            // 장애 조치 후 슬롯 정보가 갱신될 때까지 MOVED/ASK가 반복될 수 있어 상한을 높인다.
                            maxRedirections: 32,
                            retryDelayOnFailover: 200,
                            retryDelayOnClusterDown: 200,
                            slotsRefreshTimeout: 5000,
                            redisOptions: {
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
