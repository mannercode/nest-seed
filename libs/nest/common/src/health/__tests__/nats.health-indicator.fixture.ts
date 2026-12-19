import { createTestContext } from '@mannercode/nest-testing'
import { getNatsConnectionToken, NatsModule, type NatsConnection } from '#common/nats'
import { NatsHealthIndicator } from '#common/health'

export type NatsHealthIndicatorFixture = {
    connection: NatsConnection
    natsIndicator: NatsHealthIndicator
    teardown: () => Promise<void>
}

export async function createNatsHealthIndicatorFixture() {
    const { close, module } = await createTestContext({
        imports: [NatsModule.forRoot(JSON.parse(process.env.TESTLIB_NATS_OPTIONS as string))],
        providers: [NatsHealthIndicator]
    })

    const natsIndicator = module.get(NatsHealthIndicator)
    const connection = module.get(getNatsConnectionToken())

    const teardown = async () => {
        await close()
    }

    return { connection, natsIndicator, teardown }
}
