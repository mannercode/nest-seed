import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scriptPath = join(import.meta.dirname, 'sync-secrets.mjs')

function credentials() {
    return {
        AUTH_ACCESS_SECRET: 'a'.repeat(32),
        AUTH_REFRESH_SECRET: 'b'.repeat(32),
        NATS_TOKEN: 'token',
        MONGO_URI: 'mongodb://cluster/',
        REDIS_PASSWORD: 'password',
        S3_ACCESS_KEY: 'access',
        S3_SECRET_KEY: 'secret'
    }
}

function sync(name, input) {
    // PATH에는 표준 입력을 기록하는 모의 kubectl만 둔다.
    using sandbox = mkdtempDisposableSync(join(tmpdir(), 'nest-secrets-'))
    const secretPath = join(sandbox.path, 'secret.json')
    writeFileSync(join(sandbox.path, 'kubectl'), '#!/bin/sh\n/bin/cat >secret.json\n', {
        mode: 0o700
    })
    const result = spawnSync(process.execPath, [scriptPath, name], {
        cwd: sandbox.path,
        env: { KUBE_CONTEXT: 'test', NAMESPACE: 'test', PATH: sandbox.path },
        input: typeof input === 'string' ? input : JSON.stringify(input),
        encoding: 'utf8'
    })
    if (result.error) throw result.error
    return {
        status: result.status,
        output: result.stdout + result.stderr,
        secret: existsSync(secretPath) ? JSON.parse(readFileSync(secretPath, 'utf8')) : undefined
    }
}

function expectRejected(name, input, reason) {
    const { status, output, secret } = sync(name, input)
    assert.notEqual(status, 0)
    assert.match(output, reason)
    assert.equal(secret, undefined)
    return output
}

for (const [name, condition, values] of [
    ['nest-api', '필수 키만', credentials()],
    ['nest-api', 'Redis 사용자 이름까지', { ...credentials(), REDIS_USERNAME: 'operator' }],
    ['nest-migrate', 'DB 주소만', { MONGO_URI: 'mongodb://migration/' }]
]) {
    test(`${name}에 ${condition} 전달하면 각 값을 base64로 인코딩한 Secret을 전송한다`, () => {
        const { status, secret } = sync(name, values)
        assert.equal(status, 0)
        const data = Object.fromEntries(
            Object.entries(values).map(([key, value]) => [
                key,
                Buffer.from(value).toString('base64')
            ])
        )
        assert.deepEqual(secret, {
            apiVersion: 'v1',
            kind: 'Secret',
            metadata: { name },
            type: 'Opaque',
            data
        })
    })
}

test('비밀값 입력 형식이 잘못돼도 오류 출력에 원문이 남지 않는다', () => {
    const output = expectRejected(
        'nest-migrate',
        '{"MONGO_URI": private-value}',
        /Invalid secret JSON/
    )
    assert.doesNotMatch(output, /private-value/)
})

for (const key of ['S3_ACCESS_KEY', 'S3_SECRET_KEY']) {
    test(`API 자격 증명에서 ${key}를 누락하면 갱신을 거부한다`, () => {
        const values = credentials()
        delete values[key]
        expectRejected('nest-api', values, /missing/)
    })
}

test('마이그레이션 자격 증명에 앱의 서명 키가 섞이면 갱신을 거부한다', () => {
    const { MONGO_URI, AUTH_ACCESS_SECRET } = credentials()
    expectRejected('nest-migrate', { MONGO_URI, AUTH_ACCESS_SECRET }, /Unexpected/)
})

test('인증 키를 공유하면 오류에 키를 노출하지 않고 갱신을 거부한다', () => {
    const values = credentials()
    values.AUTH_REFRESH_SECRET = values.AUTH_ACCESS_SECRET
    const output = expectRejected('nest-api', values, /Use separate signing keys/)
    assert.ok(!output.includes(values.AUTH_ACCESS_SECRET))
})
