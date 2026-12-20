import { createTestContext } from '@mannercode/nest-testing'
import { waitForCleanup } from '@mannercode/tools/vitest-helpers'
import {
    getNatsConnectionToken,
    NatsModule,
    NatsPubSubModule,
    NatsPubSubService,
    type NatsConnection
} from '#common/nats'

export type NatsPubSubServiceFixture = {
    pubSubA: NatsPubSubService
    pubSubB: NatsPubSubService
    connectionB: NatsConnection
    drainReceivers: () => Promise<void>
    teardown: () => Promise<void>
}

// 복제본 간 메시지 전달을 검증하려고 같은 NATS 서버에 두 인스턴스를 연결한다.
export async function createNatsPubSubServiceFixture(): Promise<NatsPubSubServiceFixture> {
    const contexts: Array<Awaited<ReturnType<typeof createTestContext>>> = []
    const teardown = () => waitForCleanup(contexts.map((context) => context.close()))

    await using setup = new AsyncDisposableStack()
    setup.defer(teardown)
    const contextA = await createTestContext({
        imports: [
            NatsModule.forRootAsync(
                { useFactory: () => JSON.parse(process.env.TESTLIB_NATS_OPTIONS as string) },
                'replicaA'
            ),
            NatsPubSubModule.register({ name: 'replicaA', natsName: 'replicaA' })
        ]
    })

    contexts.push(contextA)

    const contextB = await createTestContext({
        imports: [
            NatsModule.forRootAsync(
                { useFactory: () => JSON.parse(process.env.TESTLIB_NATS_OPTIONS as string) },
                'replicaB'
            ),
            NatsPubSubModule.register({ name: 'replicaB', natsName: 'replicaB' })
        ]
    })

    contexts.push(contextB)

    const pubSubA = contextA.module.get<NatsPubSubService>(
        NatsPubSubService.getInjectionToken('replicaA')
    )
    const pubSubB = contextB.module.get<NatsPubSubService>(
        NatsPubSubService.getInjectionToken('replicaB')
    )

    const ncA = contextA.module.get<NatsConnection>(getNatsConnectionToken('replicaA'))
    const ncB = contextB.module.get<NatsConnection>(getNatsConnectionToken('replicaB'))

    // 두 연결이 서버와 왕복 가능한 상태인지 확인한다.
    await Promise.all([ncA.flush(), ncB.flush()])

    const drainReceivers = async () => {
        await Promise.all([ncA.drain(), ncB.drain()])
        await Promise.all([pubSubA.onModuleDestroy(), pubSubB.onModuleDestroy()])
    }
    setup.move()
    return { pubSubA, pubSubB, connectionB: ncB, drainReceivers, teardown }
}
