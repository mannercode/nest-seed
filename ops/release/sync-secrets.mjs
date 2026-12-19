import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { json } from 'node:stream/consumers'

// 저장소와 프로세스 인자에 자격 증명을 남기지 않는다.
export function secretData(name, mode, values) {
    assert(['nest-api', 'nest-migrate'].includes(name), 'Invalid secret name')
    assert(
        values !== null && typeof values === 'object' && !Array.isArray(values),
        'Expected a JSON object'
    )
    const keys = ['MONGO_URI']
    if (name === 'nest-api') {
        assert(['static', 'provider'].includes(mode), 'Specify static or provider')
        keys.push('AUTH_ACCESS_SECRET', 'AUTH_REFRESH_SECRET', 'REDIS_PASSWORD', 'NATS_TOKEN')
        if ('REDIS_USERNAME' in values) keys.push('REDIS_USERNAME')
        if (mode === 'static') keys.push('S3_ACCESS_KEY', 'S3_SECRET_KEY')
        assert(
            values.AUTH_ACCESS_SECRET !== values.AUTH_REFRESH_SECRET,
            'Use separate signing keys'
        )
    }
    assert(
        Object.keys(values).length === keys.length &&
            keys.every((key) => Object.hasOwn(values, key)),
        'Unexpected or missing secret keys'
    )
    const data = {}
    for (const key of keys) {
        const value = values[key]
        assert(typeof value === 'string' && value.trim() && !value.includes('\0'), 'Invalid ' + key)
        if (key.startsWith('AUTH_')) assert(value.length >= 20, 'Invalid ' + key)
        data[key] = Buffer.from(value).toString('base64')
    }
    return data
}

if (import.meta.main) {
    const { KUBE_CONTEXT: cluster, NAMESPACE: namespace } = process.env
    assert(cluster && namespace, 'Set KUBE_CONTEXT and NAMESPACE')
    const [name, mode, ...extra] = process.argv.slice(2)
    assert(
        !extra.length && (name === 'nest-api' || !mode),
        'Usage: sync-secrets.mjs nest-api static|provider or sync-secrets.mjs nest-migrate'
    )
    // JSON.parse의 구문 오류는 입력의 일부를 포함할 수 있다.
    const values = await json(process.stdin).catch(() => {
        throw new Error('Invalid secret JSON')
    })
    const data = secretData(name, mode, values)
    const result = spawnSync(
        'kubectl',
        [
            '--context',
            cluster,
            '--namespace',
            namespace,
            'apply',
            '--server-side',
            '--field-manager=nest-secrets',
            '-f',
            '-'
        ],
        {
            input: JSON.stringify({
                apiVersion: 'v1',
                kind: 'Secret',
                metadata: { name },
                type: 'Opaque',
                data
            })
        }
    )
    if (result.error) throw result.error
    // API 서버의 오류 본문에 Secret 데이터가 포함될 수 있다.
    if (result.status !== 0) throw new Error('Could not update ' + name + ' in ' + namespace)
    console.log('Updated', name, 'in', namespace)
}
