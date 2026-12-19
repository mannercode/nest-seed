import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const scriptPath = join(import.meta.dirname, 'restate.mjs')
const target = 'http://nest-worker-a:9080'
const earlier = { name: 'workflow', revision: 1, deployment_id: 'dp_1' }
const current = { name: 'workflow', revision: 2, deployment_id: 'dp_2' }

function queryInvocations(query, invocations) {
    using db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE sys_invocation_status (pinned_deployment_id TEXT, status TEXT)')
    const insert = db.prepare('INSERT INTO sys_invocation_status VALUES (?, ?)')
    for (const [deployment, status] of invocations) insert.run(deployment.deployment_id, status)
    return db.prepare(query).all()
}

async function admin(t, { latest, invocations = [], missingCount, uri = target + '/' }) {
    const deployment = { id: earlier.deployment_id, uri, type: 'http', services: [earlier] }
    const deployments = latest ? [deployment] : []
    const server = createServer(async (request, response) => {
        function reply(result, status = 200) {
            response.writeHead(status, { 'content-type': 'application/json' })
            response.end(JSON.stringify(result))
        }

        if (request.headers.authorization !== 'Bearer token') return reply({}, 401)
        switch (request.method + ' ' + request.url) {
            case 'POST /deployments': {
                const registration = await json(request)
                if (!deployments.length) {
                    deployments.push({ ...deployment, uri: registration.uri })
                    latest = earlier
                    return reply({ id: deployment.id }, 201)
                }
                if (registration.force) latest = earlier
                return reply({ id: earlier.deployment_id })
            }
            case 'GET /deployments':
                return reply({ deployments })
            case 'GET /services':
                return reply({ services: [latest] })
            case 'POST /query': {
                const { query } = await json(request)
                if (missingCount) return reply({ rows: [] })
                try {
                    return reply({ rows: queryInvocations(query, invocations) })
                } catch (error) {
                    return reply({ message: error.message }, 400)
                }
            }
            case `DELETE /deployments/${deployment.id}?force=true`:
                deployments.length = 0
                return reply({}, 202)
            default:
                return reply({}, 404)
        }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server[Symbol.asyncDispose]())
    const env = {
        RESTATE_ADMIN_URL: 'http://127.0.0.1:' + server.address().port,
        RESTATE_ADMIN_TOKEN: 'token'
    }
    return {
        deployments,
        invoke: (command) => run(process.execPath, [scriptPath, command, target], { env })
    }
}

test('새 배포는 워크플로 주소로 등록한다', async (t) => {
    const { invoke, deployments } = await admin(t, {})
    await invoke('register')
    assert.equal(deployments[0].uri, target + '/')
})

test('등록된 주소가 요청한 주소와 다르면 배포에 실패한다', async (t) => {
    const { invoke } = await admin(t, { latest: earlier, uri: 'http://nest-worker-b:9080/' })
    await assert.rejects(invoke('register'), /expected URI/)
})

test('이전 주소를 다시 등록해도 최신 버전을 덮어쓰지 않고 실패한다', async (t) => {
    const { invoke } = await admin(t, { latest: current })
    await assert.rejects(invoke('register'), /not current/)
})

for (const [condition, state, reason] of [
    ['최신 버전이면', { latest: earlier }, /latest deployment/],
    [
        '해당 배포에 중단된 작업이 남아 있으면',
        { latest: current, invocations: [[earlier, 'suspended']] },
        /drained/
    ],
    ['작업 수를 확인할 수 없으면', { latest: current, missingCount: true }, /drained/]
]) {
    test(`${condition} 배포를 삭제하지 않고 실패한다`, async (t) => {
        const { invoke, deployments } = await admin(t, state)
        await assert.rejects(invoke('retire'), reason)
        assert.equal(deployments.length, 1)
    })
}

test('이전 버전의 작업만 완료되면 그 배포를 삭제하고 재실행에도 성공한다', async (t) => {
    const { invoke, deployments } = await admin(t, {
        latest: current,
        invocations: [
            [earlier, 'completed'],
            [current, 'suspended']
        ]
    })
    await invoke('retire')
    assert.deepEqual(deployments, [])
    await invoke('retire')
})
