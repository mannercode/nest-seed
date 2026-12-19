import { AppLoggerService, JsonUtil, RestateEndpoint } from '@mannercode/nest-common'
import type { INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import compression from 'compression'
import express from 'express'
import { hostname } from 'node:os'
import { AppConfigService } from '#config'
import { AppModule } from './app.module.js'

export async function bootstrap(deploymentUri?: string) {
    // Nest 시작 로그도 ECS 형식으로 표준 출력에 쓰기 위해 로거가 준비될 때까지 모아 둔다.
    const app = await NestFactory.create(AppModule, { bufferLogs: true })
    await using setup = new AsyncDisposableStack()
    setup.defer(() => app.close())
    const { http } = app.get(AppConfigService)
    const logger = app.get(AppLoggerService)
    app.useLogger(logger)

    // 테스트에서 어느 API 서버가 응답했는지 알 수 있도록 x-replica-id 헤더에 컨테이너의 호스트명을 넣는다.
    const replicaId = hostname()
    app.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
        res.setHeader('x-replica-id', replicaId)
        next()
    })

    configureHttpApp(app)
    app.enableShutdownHooks()

    await initializeApi(app, deploymentUri)
    const server = await app.listen(http.port)
    // NGINX는 API 연결을 60초간 쓰지 않으면 닫는다. NGINX가 먼저 닫도록 Node의 대기 시간은 65초로 둔다.
    server.keepAliveTimeout = 65_000
    server.headersTimeout = 66_000

    logger.log('Application is running', { url: await app.getUrl() })
    setup.move()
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

export async function initializeApi(app: INestApplication, deploymentUri?: string) {
    await app.init()
    const endpoint = app.get(RestateEndpoint)
    const { adminUrl } = app.get(AppConfigService).restate
    const uri = deploymentUri ?? `http://${hostname()}:${endpoint.port}`
    return endpoint.register(adminUrl, uri)
}
