import {
    AppLoggerService,
    HttpExceptionLoggerFilter,
    HttpSuccessLoggerInterceptor,
    RequireExplicitAuthGuard,
    RestateEndpoint
} from '@mannercode/nest-common'
import { Module } from '@nestjs/common'
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core'
import { UserRegistrationModule, UserRegistrationWorkflow } from '#application'
import { AppConfigService } from '#config'
import { UsersModule } from '#core'
import {
    EventDemoHttpController,
    JobDemoHttpController,
    LoginRateLimiterService,
    RequestValidationPipe,
    UserAuthGuard,
    WebHomeViewHttpController,
    UsersHttpController
} from '#gateway'
import { AssetsModule, EventDemoModule, JobDemoModule, TextJobWorkflow } from '#infrastructure'
import { WebHomeViewModule } from '#view'
import { OperationalMetrics } from './modules/operational-metrics.js'
import { AppConfigModule, GlobalModule, HealthModule } from './modules/index.js'

@Module({
    imports: [
        GlobalModule,
        AppConfigModule,
        HealthModule,
        UsersModule,
        AssetsModule,
        UserRegistrationModule,
        EventDemoModule,
        JobDemoModule,
        WebHomeViewModule
    ],
    controllers: [
        UsersHttpController,
        WebHomeViewHttpController,
        EventDemoHttpController,
        JobDemoHttpController
    ],
    providers: [
        LoginRateLimiterService,
        OperationalMetrics,
        UserAuthGuard,
        {
            provide: RestateEndpoint,
            inject: [TextJobWorkflow, UserRegistrationWorkflow, AppConfigService, AppLoggerService],
            useFactory: (
                workflow: TextJobWorkflow,
                registration: UserRegistrationWorkflow,
                config: AppConfigService,
                logger: AppLoggerService
            ) =>
                new RestateEndpoint(
                    [workflow.definition, registration.definition],
                    config.restate.servicePort,
                    logger
                )
        },
        {
            provide: 'LOGGING_EXCLUDE_HTTP_PATHS',
            useValue: ['/health', '/health/live', '/health/ready']
        },
        { provide: APP_GUARD, useClass: RequireExplicitAuthGuard },
        { provide: APP_PIPE, useClass: RequestValidationPipe },
        { provide: APP_FILTER, useClass: HttpExceptionLoggerFilter },
        { provide: APP_INTERCEPTOR, useClass: HttpSuccessLoggerInterceptor }
    ]
})
export class AppModule {}
