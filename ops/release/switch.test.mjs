import assert from 'node:assert/strict'
import test from 'node:test'
import { switchRelease } from './switch.mjs'

function platform(initial = 'previous') {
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
            return Response.json({ userId: null }, { headers: { 'x-nest-release': active.http } })
        }
    }
}
test('새 버전 응답을 확인하면 HTTP와 워크플로 모두 새 버전을 유지한다', async () => {
    const site = platform()
    await switchRelease('previous', 'candidate', site)
    assert.deepEqual(site.active, { http: 'candidate', workflow: 'candidate' })
})
test('이전 버전이 여전히 응답하면 두 경로를 이전 배포로 되돌린다', async () => {
    const site = platform()
    const previous = site.probe()
    site.probe = () => previous
    await assert.rejects(switchRelease('previous', 'candidate', site), assert.AssertionError)
    assert.deepEqual(site.active, { http: 'previous', workflow: 'previous' })
})
test('최초 전환에 실패하면 HTTP를 닫고 등록한 워커는 보존한다', async () => {
    const site = platform('inactive')
    site.probe = () => new Response(null, { status: 502 })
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
