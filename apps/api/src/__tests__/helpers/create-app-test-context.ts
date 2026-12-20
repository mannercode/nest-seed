import { AppLoggerService, MongoConnection } from '@mannercode/nest-common'
import {
    createTestContext,
    HttpTestClient,
    isDebuggingEnabled,
    type TestContext,
    type TestModuleOptions
} from '@mannercode/nest-testing'
import { SchedulerRegistry } from '@nestjs/schedule'
import { DEMO_EVENTS_MAX_BYTES } from '#infrastructure'
import { AppModule } from '#api/app.module'
import { configureHttpApp, registerRestateDeployment } from '#api/bootstrap'
import { getSharedTestMongoConnection } from './shared-mongo-connection.js'

const TEST_DEMO_EVENTS_MAX_BYTES = 1024 * 1024

export async function createAppTestContext({
    beforeDeploymentRemoval,
    ...metadata
}: TestModuleOptions & { beforeDeploymentRemoval?: () => Promise<void> } = {}) {
    const imports = [AppModule, ...(metadata.imports ?? [])]
    const sharedMongo = getSharedTestMongoConnection()
    const overrideProviders = [
        { original: DEMO_EVENTS_MAX_BYTES, replacement: TEST_DEMO_EVENTS_MAX_BYTES },
        {
            original: MongoConnection,
            replacement: new MongoConnection(sharedMongo.client, sharedMongo.db, false)
        },
        ...(metadata.overrideProviders ?? [])
    ]

    await using setup = new AsyncDisposableStack()
    const ctx = await createTestContext({
        ...metadata,
        imports,
        overrideProviders,
        configureApp: async (app) => {
            configureHttpApp(app)
            if (isDebuggingEnabled()) {
                const logger = app.get(AppLoggerService)
                app.useLogger(logger)
            }
            await metadata.configureApp?.(app)
        }
    })

    setup.defer(ctx.close)
    const deploymentUrl = await registerRestateDeployment(ctx.app)
    setup.defer(async () => {
        await beforeDeploymentRemoval?.()
        await unregisterRestateDeployment(deploymentUrl)
    })
    await stopAllCronJobs(ctx)

    await ctx.app.listen(0, '127.0.0.1')
    const httpClient = new HttpTestClient(await ctx.app.getUrl())
    const resources = setup.move()
    return { ...ctx, httpClient, deploymentUrl, teardown: () => resources.disposeAsync() }
}

export async function unregisterRestateDeployment(deploymentUrl: URL) {
    // 작업 완료 기록의 보관 기간이 남아 있어도 테스트용 Restate 배포를 삭제한다.
    deploymentUrl.searchParams.set('force', 'true')
    const response = await fetch(deploymentUrl, { method: 'DELETE' })
    if (!response.ok) {
        throw new Error(`Restate test endpoint removal failed: ${await response.text()}`)
    }
}

export type AppTestContext = Awaited<ReturnType<typeof createAppTestContext>>

async function stopAllCronJobs(ctx: TestContext) {
    const scheduler = ctx.module.get(SchedulerRegistry)

    const cronJobs = scheduler.getCronJobs()

    for (const [_name, job] of cronJobs.entries()) {
        await job.stop()
    }
}
