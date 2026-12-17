import { escapeRegExp } from '@mannercode/common'
import { ConfigService } from '@nestjs/config'
import { AppConfigService } from '#config'
import { eventDemoResources } from '#infrastructure'

const scope = 'nest-seed-api-test'
export const projectId = (testId: string) => `project-${scope}-${testId}`
const testProjectPattern = new RegExp(escapeRegExp(projectId('')) + '[A-Za-z0-9_-]+')

function workerResource(prefix: string) {
    return {
        name: (workerId: string) => prefix + workerId,
        pattern: new RegExp(`^${escapeRegExp(prefix)}\\d+$`)
    }
}

// Compose에서는 앱 버킷에만 DNS 별칭이 있다. 테스트 워커의 버킷 이름은 URL 경로에 넣는다.
export const workerBucket = { ...workerResource('s3bucket-api-w'), forcePathStyle: true }
export const workerDatabase = workerResource('mongo-api-w')
export const cleanup = {
    bucketPattern: workerBucket.pattern,
    databasePattern: workerDatabase.pattern,
    redisKeyPattern: `*${projectId('')}*`,
    redisKeyScope: scope
}

export function testConfig() {
    const values = AppConfigService.schema.parse(process.env)
    return new AppConfigService(new ConfigService(values), values.PROJECT_ID)
}

export function ownsEventStream({ name, subjects }: { name: string; subjects?: string[] }) {
    if (subjects?.length !== 1) return false
    const subject = subjects[0]!
    const project = testProjectPattern.exec(subject)?.[0]
    if (!project) return false
    const event = eventDemoResources(project)
    return name === event.streamName && subject === event.subjects.queued
}
