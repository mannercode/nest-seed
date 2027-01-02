import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http2'
import { hostname } from 'node:os'
import test from 'node:test'
import { promisify } from 'node:util'
import * as restate from '@restatedev/restate-sdk'
import { connect } from '@restatedev/restate-sdk-clients'

const run = promisify(execFile)
const docker = (...args) => run('docker', args)

test(
    'Restate 서버를 강제 종료하고 재시작하면 완료한 step의 결과를 재사용하고 중단된 step만 다시 실행한다',
    { timeout: 120_000 },
    async (t) => {
        const completedStepEntered = Promise.withResolvers()
        const interruptedStepEntered = Promise.withResolvers()
        const resumedStepEntered = Promise.withResolvers()
        let completedStepCalls = 0
        let interruptedStepCalls = 0
        const runId = randomUUID().replaceAll('-', '')

        const definition = restate.workflow({
            handlers: {
                run: async (ctx) => {
                    const value = await ctx.run('completed before restart', async () => {
                        completedStepCalls += 1
                        completedStepEntered.resolve()
                        return 41
                    })

                    return ctx.run(
                        'interrupted by restart',
                        async () => {
                            interruptedStepCalls += 1
                            if (interruptedStepCalls === 1) {
                                interruptedStepEntered.resolve()
                                await rejectsWhenAborted(ctx.request().attemptCompletedSignal)
                            }

                            resumedStepEntered.resolve()
                            return value + 1
                        },
                        { initialRetryInterval: 100, maxRetryAttempts: 5, maxRetryDuration: 30_000 }
                    )
                }
            },
            name: `JournalRecoveryProbe${runId}`,
            options: { abortTimeout: 1_000, inactivityTimeout: 10_000, workflowRetention: 60_000 }
        })

        await using cleanup = new AsyncDisposableStack()
        const endpoint = await createEndpoint(definition)
        cleanup.defer(() => endpoint.close())
        const server = await startRestate(t, cleanup, runId)
        await registerEndpoint(server.adminUrl, endpoint.uri)

        const ingress = connect({
            retry: {
                initialInterval: 250,
                maxAttempts: 20,
                maxDuration: 60_000,
                maxInterval: 3_000
            },
            url: server.ingressUrl
        })
        const client = ingress.workflowClient(definition, `recovery-${runId}`)
        const submission = await client.workflowSubmit()

        await withTimeout(completedStepEntered.promise, 15_000, 'completed step did not start')
        await withTimeout(
            interruptedStepEntered.promise,
            15_000,
            'interruptible step did not start'
        )

        await docker('kill', '-s', 'SIGKILL', server.id)
        await docker('start', server.id)

        await withTimeout(
            resumedStepEntered.promise,
            60_000,
            'interrupted step did not resume after Restate restart'
        )
        const result = await withTimeout(
            ingress.result(submission),
            60_000,
            'workflow result was not recovered'
        )
        assert.equal(result, 42)

        assert.equal(completedStepCalls, 1, 'completed durable step must be replayed')
        assert.equal(interruptedStepCalls, 2, 'only the interrupted durable step must retry')
    }
)

async function startRestate(t, cleanup, runId) {
    const name = `restate-${runId}`
    const { stdout } = await docker(
        'create',
        '--name',
        name,
        '--network',
        requiredEnvironment('WORKSPACE_NAME'),
        '--volume',
        '/restate-data',
        '--memory',
        '2g',
        '--env',
        'RESTATE_ROCKSDB_TOTAL_MEMORY_SIZE=1 GiB',
        '--env',
        'RESTATE_ADMIN__QUERY_ENGINE__MEMORY_SIZE=256 MiB',
        '--env',
        'RESTATE_BIFROST__RECORD_CACHE_MEMORY_SIZE=128 MiB',
        requiredEnvironment('RESTATE_IMAGE')
    )
    const id = stdout.trim()
    cleanup.defer(() => docker('rm', '--force', '--volumes', id))
    await docker('start', id)

    const adminUrl = `http://${name}:9070`
    const ingressUrl = `http://${name}:8080`
    await t.waitFor(
        async () => {
            for (const url of [`${adminUrl}/health`, `${ingressUrl}/restate/health`]) {
                const response = await fetch(url, { signal: AbortSignal.timeout(3_000) })
                await response.body?.cancel()
                assert.ok(response.ok, `${url} returned ${response.status}`)
            }
        },
        { timeout: 60_000 }
    )
    return { id, adminUrl, ingressUrl }
}

async function createEndpoint(definition) {
    const sessions = new Set()
    const server = createServer(
        restate.createEndpointHandler({ logger: () => undefined, services: [definition] })
    )
    server.on('session', (session) => {
        sessions.add(session)
        session.once('close', () => sessions.delete(session))
    })
    server.listen(0, '0.0.0.0')
    await once(server, 'listening')

    return {
        close: async () => {
            const closed = once(server, 'close')
            server.close()
            sessions.forEach((session) => session.destroy())
            await closed
        },
        get uri() {
            const address = server.address()
            if (!address || typeof address === 'string') {
                throw new Error('Restate recovery endpoint is not listening.')
            }
            return `http://${hostname()}:${address.port}`
        }
    }
}

async function registerEndpoint(adminUrl, uri) {
    const response = await fetch(`${adminUrl}/deployments`, {
        body: JSON.stringify({ force: false, uri, use_http_11: false }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        signal: AbortSignal.timeout(10_000)
    })
    if (!response.ok) throw new Error(`Restate registration failed: ${await response.text()}`)
    await response.body?.cancel()
}

async function rejectsWhenAborted(signal) {
    if (signal.aborted) throw signal.reason
    await new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
}

function withTimeout(promise, timeoutMs, message) {
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
            timer.unref()
        })
    ])
}

function requiredEnvironment(name) {
    const value = process.env[name]
    if (!value) throw new Error(`${name} must be defined.`)
    return value
}
