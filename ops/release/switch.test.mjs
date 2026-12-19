import assert from 'node:assert/strict'
import test from 'node:test'
import { switchRelease } from './switch.mjs'

function platform({ initial = 'previous', status = 200, userId = null } = {}) {
    const active = { http: initial, workflow: initial }
    return {
        active,
        verify() {},
        route(version) {
            active.http = version
        },
        register(version) {
            active.workflow = version
        },
        probe() {
            return Response.json({ userId }, { status, headers: { 'x-nest-release': active.http } })
        }
    }
}
test('새 버전 응답을 확인하면 HTTP와 워크플로 모두 새 버전을 유지한다', async () => {
    const site = platform()
    await switchRelease('previous', 'candidate', site)
    assert.deepEqual(site.active, { http: 'candidate', workflow: 'candidate' })
})
test('새 버전의 사전 검증에 실패하면 두 경로를 전환하지 않고 검증 오류를 던진다', async () => {
    const site = platform()
    const failure = new Error('candidate unavailable')
    site.verify = async (version) => {
        assert.deepEqual(site.active, { http: 'previous', workflow: 'previous' })
        if (version === 'candidate') throw failure
    }
    await assert.rejects(switchRelease('previous', 'candidate', site), (error) => error === failure)
    assert.deepEqual(site.active, { http: 'previous', workflow: 'previous' })
})
test('이전 버전이 여전히 응답하면 두 경로를 이전 배포로 되돌린다', async () => {
    const site = platform()
    const previous = site.probe()
    site.probe = () => previous
    await assert.rejects(switchRelease('previous', 'candidate', site), assert.AssertionError)
    assert.deepEqual(site.active, { http: 'previous', workflow: 'previous' })
})
test('비로그인 요청에 새 버전이 사용자 ID를 반환하면 두 경로를 이전 배포로 되돌린다', async () => {
    const site = platform({ userId: 'unexpected-user' })
    await assert.rejects(switchRelease('previous', 'candidate', site), assert.AssertionError)
    assert.deepEqual(site.active, { http: 'previous', workflow: 'previous' })
})
test('최초 전환에서 새 버전이 502를 반환하면 HTTP를 닫고 등록한 워커는 보존한다', async () => {
    const site = platform({ initial: 'inactive', status: 502 })
    await assert.rejects(switchRelease('inactive', 'candidate', site), assert.AssertionError)
    assert.deepEqual(site.active, { http: 'inactive', workflow: 'candidate' })
})
test('워크플로 복귀에 실패해도 HTTP는 복귀하고 두 장애를 모두 알린다', async () => {
    const site = platform()
    const unavailable = new Error('admin unavailable')
    const failed = new Error('gateway down')
    const register = site.register
    site.register = (version) => {
        if (version === 'previous') throw unavailable
        register(version)
    }
    site.probe = () => {
        throw failed
    }
    await assert.rejects(
        switchRelease('previous', 'candidate', site),
        (error) =>
            error instanceof AggregateError &&
            error.errors[0] === failed &&
            error.errors[1] === unavailable
    )
    assert.deepEqual(site.active, { http: 'previous', workflow: 'candidate' })
})
