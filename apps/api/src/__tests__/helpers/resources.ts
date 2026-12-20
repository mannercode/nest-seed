import { escapeRegExp } from '@mannercode/utils'
import { ConfigService } from '@nestjs/config'
import { AppConfigService } from '#config'
import { eventDemoResources } from '#infrastructure'

function workerResource(prefix: string) {
    return {
        name: (poolId: string) => prefix + poolId,
        pattern: new RegExp(`^${escapeRegExp(prefix)}\\d+$`)
    }
}

export function createTestResources(strykerWorkerId: string | undefined) {
    if (strykerWorkerId !== undefined && !/^(0|[1-9]\d*)$/.test(strykerWorkerId)) {
        throw new Error('STRYKER_MUTATOR_WORKER는 0 이상의 정수여야 합니다.')
    }

    // Stryker 워커마다 Vitest 풀 번호가 1부터 다시 시작한다.
    const isMutation = strykerWorkerId !== undefined
    const namespace = isMutation ? `api-s${strykerWorkerId}` : 'api'
    const workerDatabase = workerResource(`mongo-${namespace}-w`)
    // Compose에서는 앱 버킷에만 DNS 별칭이 있다. 테스트 워커의 버킷 이름은 URL 경로에 넣는다.
    const workerBucket = { ...workerResource(`s3bucket-${namespace}-w`), forcePathStyle: true }
    const scope = `nest-seed-${namespace}-test`
    // NATS가 워커별로 스트림 목록을 반환하도록 변이 검사에서는 접두사를 독립 토큰으로 둔다.
    const projectPrefix = `project-${scope}${isMutation ? '.' : '-'}`
    const projectId = (testId: string) => projectPrefix + testId
    const testProjectPattern = new RegExp(`^${escapeRegExp(projectPrefix)}[A-Za-z0-9_-]+`)
    const cleanup = {
        bucketPattern: workerBucket.pattern,
        databasePattern: workerDatabase.pattern,
        eventSubjectFilter: isMutation ? `${projectPrefix}>` : undefined,
        redisKeyPattern: `*${projectPrefix}*`,
        redisKeyScope: scope
    }

    function ownsEventStream({ name, subjects }: { name: string; subjects?: string[] }) {
        if (subjects?.length !== 1) return false
        const subject = subjects[0]!
        const project = testProjectPattern.exec(subject)?.[0]
        if (!project) return false
        const event = eventDemoResources(project)
        return name === event.streamName && subject === event.subjects.queued
    }

    return { cleanup, ownsEventStream, projectId, workerBucket, workerDatabase }
}

export const { cleanup, ownsEventStream, projectId, workerBucket, workerDatabase } =
    createTestResources(process.env.STRYKER_MUTATOR_WORKER)

export function testConfig() {
    const values = AppConfigService.schema.parse(process.env)
    return new AppConfigService(new ConfigService(values), values.PROJECT_ID)
}
