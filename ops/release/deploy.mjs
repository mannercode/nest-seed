import { switchRelease } from './switch.mjs'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const [action, revision, ...extra] = process.argv.slice(2)
const {
    KUBE_CONTEXT: kubeContext,
    NAMESPACE: namespace,
    VALUES_PATH: valuesPath,
    API_IMAGE: api,
    WEB_IMAGE: web,
    RESTATE_ADMIN_URL: admin
} = process.env
assert(
    ['deploy', 'rollback', 'retire'].includes(action) && !extra.length,
    'Usage: deploy.mjs deploy|rollback|retire <revision>'
)
assert(
    revision && revision !== 'inactive' && /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(revision),
    'Invalid revision'
)
assert(kubeContext && namespace && admin, 'Set KUBE_CONTEXT, NAMESPACE and RESTATE_ADMIN_URL')
const label = 'nest-seed.io/release'
const runtimeDir = join(import.meta.dirname, '../runtime')

function kubectl(args, input) {
    return execFileSync('kubectl', ['--context', kubeContext, '--namespace', namespace, ...args], {
        encoding: 'utf8',
        input,
        stdio: ['pipe', 'pipe', 'inherit']
    }).trim()
}
function resource(kind, name) {
    return JSON.parse(kubectl(['get', kind, name, '-o', 'json']))
}
function render(phase) {
    return execFileSync(
        'helm',
        [
            'template',
            'nest',
            runtimeDir,
            '-n',
            namespace,
            '-f',
            valuesPath,
            '--set-string',
            'phase=' + phase,
            '--set-string',
            'revision=' + revision,
            '--set-string',
            'images.api=' + api,
            '--set-string',
            'images.web=' + web
        ],
        { encoding: 'utf8' }
    )
}
function restate(operation, name) {
    const url = 'http://' + name + '.' + namespace + '.svc:9080'
    execFileSync(process.execPath, [join(import.meta.dirname, 'restate.mjs'), operation, url], {
        stdio: 'inherit'
    })
}

function verify(target) {
    for (const role of ['api', 'web']) {
        const deployment = 'nest-' + role + '-' + target
        console.log(kubectl(['rollout', 'status', 'deployment/' + deployment, '--timeout=5m']))
        assert.equal(resource('deployment', deployment).metadata.labels[label], target)
    }
    // DNS와 네트워크 정책을 포함한 실제 웹 → API 경로로 확인한다.
    kubectl([
        'exec',
        'deployment/nest-web-' + target,
        '--',
        'env',
        'NODE_OPTIONS=',
        'node',
        '--input-type=module',
        '-e',
        `const response = await fetch('http://127.0.0.1:3200/api/users/viewer',{signal:AbortSignal.timeout(10000)})
         if (response.status!==200 || (await response.json()).userId!==null) process.exit(1)`
    ])
}

// 조건이 충족되거나 실패가 확정될 때까지 Kubernetes의 변경 이벤트를 읽는다.
async function watchUntil(resources, timeout, ready) {
    const watch = spawn(
        'kubectl',
        [
            '--context',
            kubeContext,
            '--namespace',
            namespace,
            'get',
            ...resources,
            '--watch',
            '--request-timeout=' + timeout,
            '-o',
            'jsonpath={.metadata.resourceVersion}{"\\n"}'
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    try {
        for await (const line of createInterface({ input: watch.stdout })) {
            if (line && ready()) return
        }
        throw new Error('Stopped watching ' + resources.join(' ') + ' before it was ready')
    } finally {
        watch.kill()
    }
}

async function waitForService(name, target) {
    const slices = ['endpointslices', '-l', 'kubernetes.io/service-name=' + name]
    await watchUntil(slices, '60s', () => {
        // 여러 EndpointSlice가 따로 바뀔 수 있으므로 전체 대상을 한 번에 비교한다.
        const { items } = JSON.parse(kubectl(['get', ...slices, '-o', 'json']))
        const ready = items
            .flatMap((item) => item.endpoints ?? [])
            .filter((ep) => ep.conditions?.ready !== false)
        if (!ready.length) return false
        const pods = JSON.parse(kubectl(['get', 'pods', '-l', label + '=' + target, '-o', 'json']))
        const expected = new Set(pods.items.map((pod) => pod.metadata.uid))
        return ready.every((ep) => expected.has(ep.targetRef?.uid))
    })
}

async function route(target) {
    const patch = { spec: { selector: { [label]: target } } }
    kubectl(['patch', 'service', 'nest-web', '--type=merge', '-p', JSON.stringify(patch)])
    assert.equal(resource('service', 'nest-web').spec.selector[label], target)
    if (target !== 'inactive') await waitForService('nest-web', target)
}
// 이전 이미지로 돌아갈 때에도 Restate에는 새 주소를 등록한다.
async function register(target) {
    const name = 'nest-worker-' + randomUUID()
    kubectl(
        ['create', '-f', '-'],
        JSON.stringify({
            apiVersion: 'v1',
            kind: 'Service',
            metadata: { name, labels: { [label]: target, 'nest-seed.io/worker': 'true' } },
            spec: {
                selector: { 'app.kubernetes.io/name': 'nest-api', [label]: target },
                ports: [{ port: 9080, targetPort: 'worker', name: 'worker' }]
            }
        })
    )
    await waitForService(name, target)
    restate('register', name)
}
function retire(current) {
    assert.notEqual(revision, current, 'Cannot retire active traffic')
    const selector = label + '=' + revision
    const { items } = JSON.parse(
        kubectl(['get', 'services', '-l', selector + ',nest-seed.io/worker=true', '-o', 'json'])
    )
    for (const service of items) restate('retire', service.metadata.name)
    // 하나라도 실행 중이면 워커 주소와 앱을 모두 유지한다.
    console.log(kubectl(['delete', 'hpa,pdb,services,deployments,jobs', '-l', selector]))
}

async function release() {
    const current = resource('service', 'nest-web').spec.selector[label]
    assert(current, 'Missing traffic selector')
    if (action === 'retire') return retire(current)
    assert.notEqual(revision, current, 'Already active')
    const host = resource('configmap', 'nest-edge').data.host
    assert(host && /^[a-z0-9.-]+$/.test(host), 'Invalid host')
    if (action === 'deploy') {
        assert(valuesPath, 'Set VALUES_PATH')
        for (const image of [api, web])
            assert(
                image && /^[a-z0-9./_:-]+@sha256:[0-9a-f]{64}$/.test(image),
                'Use immutable images'
            )
        const manifest = render('release')
        console.log(kubectl(['create', '--dry-run=server', '-f', '-'], manifest))
        console.log(kubectl(['create', '-f', '-'], render('migration')))
        const job = 'nest-migrate-' + revision
        await watchUntil(['job/' + job], '10m', () => {
            const { status } = resource('job', job)
            const conditions = (status?.conditions ?? [])
                .filter((c) => c.status === 'True')
                .map((c) => c.type)
            assert(!conditions.includes('Failed'), 'Migration failed for ' + revision)
            return conditions.includes('Complete')
        })
        console.log(kubectl(['create', '-f', '-'], manifest))
    }
    await switchRelease(current, revision, {
        verify,
        register,
        route,
        probe: () =>
            fetch('https://' + host + '/api/users/viewer', {
                redirect: 'error',
                signal: AbortSignal.timeout(10000)
            })
    })
    console.log('Active release', revision)
}

kubectl(['create', 'configmap', 'nest-release-lock', '--from-literal=revision=' + revision])
try {
    await release()
} finally {
    kubectl(['delete', 'configmap', 'nest-release-lock'])
}
