import { AppLoggerService, JsonUtil, RestateEndpoint } from '@mannercode/nest-common'
import type { INestApplication } from '@nestjs/common'
import { SSE_METADATA } from '@nestjs/common/constants'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import compression from 'compression'
import express from 'express'
import { hostname } from 'node:os'
import { ReplaySubject, takeUntil } from 'rxjs'
import type { z } from 'zod'
import { AppConfigService } from '#config'
import { AppModule } from './app.module.js'

class DrainingExpressAdapter extends ExpressAdapter {
    private readonly pending = new Set<Promise<void>>()
    private readonly closing = new ReplaySubject<void>(1)

    trackRequests(app: INestApplication) {
        app.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
            const completed = Promise.withResolvers<void>()
            this.pending.add(completed.promise)
            res.once('close', () => {
                this.pending.delete(completed.promise)
                completed.resolve()
            })
            next()
        })
        app.useGlobalInterceptors({
            intercept: (context, next) =>
                Reflect.getMetadata(SSE_METADATA, context.getHandler())
                    ? next.handle().pipe(takeUntil(this.closing))
                    : next.handle()
        })
    }

    override async beforeClose() {
        // Nest가 DB 연결을 닫기 전에 새 요청을 차단하고 SSE 구독과 진행 중인 응답을 끝낸다.
        super.beforeClose()
        this.closing.next()
        await Promise.all(this.pending)
    }
}

export async function bootstrap(deployment?: z.infer<typeof AppConfigService.deploymentSchema>) {
    // Nest 시작 로그도 ECS 형식으로 표준 출력에 쓰기 위해 로거가 준비될 때까지 모아 둔다.
    const adapter = new DrainingExpressAdapter()
    const app = await NestFactory.create(AppModule, adapter, {
        bufferLogs: true,
        return503OnClosing: true
    })
    await using setup = new AsyncDisposableStack()
    setup.defer(() => app.close())
    const { http } = app.get(AppConfigService)
    const logger = app.get(AppLoggerService)
    app.useLogger(logger)
    adapter.trackRequests(app)

    // 테스트에서 어느 API 서버가 응답했는지 알 수 있도록 x-replica-id 헤더에 컨테이너의 호스트명을 넣는다.
    const replicaId = hostname()
    app.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
        res.setHeader('x-replica-id', replicaId)
        next()
    })

    configureHttpApp(app)
    app.enableShutdownHooks()

    if (deployment?.RESTATE_REGISTRATION !== 'external') {
        await registerRestateDeployment(app, deployment?.RESTATE_DEPLOYMENT_URI)
    }
    const server = await app.listen(http.port)
    // NGINX는 API 연결을 60초간 쓰지 않으면 닫는다. NGINX가 먼저 닫도록 Node의 대기 시간은 65초로 둔다.
    server.keepAliveTimeout = 65_000
    server.headersTimeout = 66_000

    logger.log('Application is running', { url: await app.getUrl() })
    setup.move()
    return app
}

export function configureHttpApp(app: INestApplication): void {
    const { requestPayloadLimit } = app.get(AppConfigService).http
    const expressApp: express.Application = app.getHttpAdapter().getInstance()

    // NGINX는 직접 연결된 상대의 IP를 X-Forwarded-For 끝에 붙인다.
    // Express는 오른쪽부터 신뢰하는 프록시 주소를 건너뛰고 처음 만나는 IP를 클라이언트 주소로 쓴다.
    expressApp.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal'])
    expressApp.set('json replacer', JsonUtil.temporalReplacer)
    app.use(compression())
    app.use(express.json({ limit: requestPayloadLimit }))
}

/** `app.init()`으로 앱을 초기화한 뒤 Restate에 배포를 등록하고 관리 URL을 반환한다. */
export async function registerRestateDeployment(app: INestApplication, deploymentUri?: string) {
    await app.init()
    const endpoint = app.get(RestateEndpoint)
    const { adminUrl } = app.get(AppConfigService).restate
    const uri = deploymentUri ?? `http://${hostname()}:${endpoint.port}/v2/`
    return endpoint.register(adminUrl, uri)
}
