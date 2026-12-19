import assert from 'node:assert/strict'

function endpoint(value) {
    const url = URL.parse(value)
    assert(url && ['http:', 'https:'].includes(url.protocol), 'Expected an HTTP(S) endpoint')
    assert(
        !url.username && !url.password && !url.search && !url.hash,
        'Unexpected URL credentials, query or fragment'
    )
    return url.href
}

const [command, target, ...extra] = process.argv.slice(2)
assert(
    ['register', 'retire'].includes(command) && !extra.length,
    'Usage: node restate.mjs register|retire <deployment-uri>'
)
const uri = endpoint(target)
const admin = endpoint(process.env.RESTATE_ADMIN_URL).replace(/\/+$/, '')
const token = process.env.RESTATE_ADMIN_TOKEN

async function request(path, method = 'GET', body) {
    const headers = { accept: 'application/json' }
    if (token) headers.authorization = 'Bearer ' + token
    if (body) headers['content-type'] = 'application/json'
    const response = await fetch(admin + path, {
        method,
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(30000)
    })
    if (!response.ok) throw new Error(`Restate ${method} ${path} failed (HTTP ${response.status})`)
    if (method !== 'DELETE') return response.json()
}

async function lookup() {
    const { deployments } = await request('/deployments')
    assert(Array.isArray(deployments), 'Invalid deployment list')
    const matches = deployments.filter((d) => d.type !== 'lambda' && endpoint(d.uri) === uri)
    assert(matches.length <= 1, 'Ambiguous deployment URI')
    const deployment = matches[0]
    if (!deployment) return
    assert.match(deployment.id, /^dp_[a-zA-Z0-9]+$/)
    assert(
        deployments.filter((item) => item.id === deployment.id).length === 1,
        'Ambiguous deployment ID'
    )
    assert(
        Array.isArray(deployment.services) && deployment.services.length > 0,
        'Missing deployment services'
    )
    return deployment
}

async function verifyServices(deployment, active) {
    const { services } = await request('/services')
    assert(Array.isArray(services), 'Invalid service list')
    if (!active) {
        assert(
            !services.some((s) => s.deployment_id === deployment.id),
            'Cannot retire the latest deployment'
        )
    }
    for (const { name, revision } of deployment.services) {
        assert(
            typeof name === 'string' && name && Number.isInteger(revision),
            'Invalid deployed service'
        )
        const latest = services.find((s) => s.name === name)
        assert(latest && Number.isInteger(latest.revision), `Missing current revision for ${name}`)
        assert.match(latest.deployment_id, /^dp_[a-zA-Z0-9]+$/)
        if (active) {
            assert(
                latest.deployment_id === deployment.id && latest.revision === revision,
                `Deployment is not current for ${name}`
            )
        } else {
            assert(latest.revision > revision, `No newer deployment for ${name}`)
        }
    }
}

async function register() {
    // 이전 주소를 다시 등록해도 최신 버전으로 바뀌지 않는다. 롤백에도 새 주소를 쓴다.
    const { id } = await request('/deployments', 'POST', { uri, force: false, use_http_11: false })
    const deployment = await lookup()
    assert(deployment && deployment.id === id, 'Restate did not register the expected URI')
    await verifyServices(deployment, true)
    console.log(`Registered ${id} at ${uri}`)
}

async function retire() {
    const deployment = await lookup()
    if (!deployment) {
        console.log(`No deployment at ${uri}`)
        return
    }
    await verifyServices(deployment, false)
    // Restate 1.8.2는 강제 삭제만 지원한다. 배포 잠금을 유지한 채 진행 중인 작업을 확인한다.
    const { id } = deployment
    const { rows } = await request('/query', 'POST', {
        query: `SELECT COUNT(1) AS inv_count FROM sys_invocation_status WHERE pinned_deployment_id = '${id}' AND status != 'completed'`
    })
    assert(
        Array.isArray(rows) && rows.length === 1 && rows[0].inv_count === 0,
        `Unable to confirm that ${id} has drained`
    )
    await request(`/deployments/${id}?force=true`, 'DELETE')
    assert(!(await lookup()), `Deployment still present at ${uri}`)
    console.log(`Retired ${id} at ${uri}`)
}

if (command === 'register') await register()
else await retire()
