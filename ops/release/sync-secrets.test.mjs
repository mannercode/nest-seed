import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { secretData } from './sync-secrets.mjs'

function credentials() {
    return {
        AUTH_ACCESS_SECRET: 'a'.repeat(32),
        AUTH_REFRESH_SECRET: 'b'.repeat(32),
        NATS_TOKEN: 'token',
        MONGO_URI: 'mongodb://cluster/',
        REDIS_PASSWORD: 'password'
    }
}
test('비밀값 입력 형식이 잘못돼도 오류 출력에 원문이 남지 않는다', () => {
    const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('./sync-secrets.mjs', import.meta.url)), 'nest-migrate'],
        {
            env: { KUBE_CONTEXT: 'test', NAMESPACE: 'test' },
            input: '{"MONGO_URI": private-value}',
            encoding: 'utf8'
        }
    )
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Invalid secret JSON/)
    assert.doesNotMatch(result.stdout + result.stderr, /private-value/)
})
test('서비스 계정 모드에서 S3 정적 키를 포함한 설정을 거부한다', () => {
    assert.throws(
        () =>
            secretData('nest-api', 'provider', {
                ...credentials(),
                S3_ACCESS_KEY: 'static',
                S3_SECRET_KEY: 'key'
            }),
        /Unexpected/
    )
})
test('정적 키 모드에서 S3 비밀 키를 누락하면 갱신을 거부한다', () => {
    assert.throws(
        () => secretData('nest-api', 'static', { ...credentials(), S3_ACCESS_KEY: 'static' }),
        /missing/
    )
})
test('마이그레이션 자격 증명에 앱의 서명 키가 섞이면 갱신을 거부한다', () => {
    assert.throws(() => secretData('nest-migrate', undefined, credentials()), /Unexpected/)
})
test('인증 키를 공유하면 오류에 키를 노출하지 않고 갱신을 거부한다', () => {
    const values = credentials()
    values.AUTH_REFRESH_SECRET = values.AUTH_ACCESS_SECRET
    assert.throws(() => secretData('nest-api', 'provider', values), {
        message: 'Use separate signing keys'
    })
})
