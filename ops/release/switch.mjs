import assert from 'node:assert/strict'

/** 이미 준비된 배포만 전환한다. HTTP 복귀는 Restate 관리 서버 장애 중에도 가능해야 한다. */
export async function switchRelease(current, target, { verify, register, route, probe }) {
    await verify(target)
    try {
        await register(target)
        await route(target)
        const response = await probe()
        assert.equal(response.status, 200)
        assert.equal(response.headers.get('x-nest-release'), target)
        assert.equal((await response.json()).userId, null)
    } catch (failure) {
        try {
            await route(current)
            if (current !== 'inactive') await register(current)
        } catch (rollbackFailure) {
            throw new AggregateError(
                [failure, rollbackFailure],
                'Check HTTP and workflow routing before resuming deployment'
            )
        }
        throw failure
    }
}
