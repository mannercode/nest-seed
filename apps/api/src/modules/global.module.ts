import { AppLoggerService, createWinstonLogger, JwtVerifierModule } from '@mannercode/nest-common'
import { Global, Module } from '@nestjs/common'
import { ScheduleModule } from '@nestjs/schedule'
import { hostname } from 'node:os'
import { AppConfigService } from '#config'

@Global()
@Module({
    exports: [AppLoggerService, JwtVerifierModule],
    imports: [ScheduleModule.forRoot(), JwtVerifierModule],
    providers: [
        {
            inject: [AppConfigService],
            provide: AppLoggerService,
            useFactory: async ({ log }: AppConfigService) => {
                const logger = createWinstonLogger({ ...log, serviceNodeName: hostname() })
                return new AppLoggerService(logger)
            }
        }
    ]
})
export class GlobalModule {}
