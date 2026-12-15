import { S3Client } from '@aws-sdk/client-s3'
import { createGlobalTeardown, waitForCleanup } from '@mannercode/tools/vitest-helpers'
import { jetstreamManager } from '@nats-io/jetstream'
import { connect } from '@nats-io/transport-node'
import { Cluster } from 'ioredis'
import { MongoClient } from 'mongodb'
import {
    cleanup,
    ownsEventStream,
    projectId,
    testConfig,
    workerBucket
} from './src/__tests__/helpers/resources.js'

export default function setup() {
    const config = testConfig()
    // 워커가 값을 덮어쓰기 전에 개발용 자원이 테스트 정리 대상에 포함되는지 확인한다.
    if (cleanup.databasePattern.test(config.mongo.dbName)) {
        throw new Error('MONGO_DATABASE가 Vitest 워커용 데이터베이스 이름과 겹칩니다.')
    }
    if (cleanup.bucketPattern.test(config.s3.bucket)) {
        throw new Error('S3_BUCKET이 Vitest 워커용 버킷 이름과 겹칩니다.')
    }
    if (config.projectId.includes(projectId(''))) {
        throw new Error('PROJECT_ID에 Vitest 전용 접두사가 포함되어 있습니다.')
    }

    const teardown = createGlobalTeardown({
        ...cleanup,
        connectMongo: () => MongoClient.connect(config.mongo.uri),
        createS3Client: () =>
            new S3Client({ ...config.s3, forcePathStyle: workerBucket.forcePathStyle }),
        connectRedis: () => new Cluster(config.redis.nodes)
    })

    return () => waitForCleanup([teardown(), cleanupEventStreams(config.nats)])
}

async function cleanupEventStreams(options: Parameters<typeof connect>[0]) {
    const connection = await connect(options)
    await using cleanup = new AsyncDisposableStack()
    cleanup.defer(() => connection.drain())
    const manager = await jetstreamManager(connection)
    const targets = []
    for await (const { config } of manager.streams.list()) {
        if (ownsEventStream(config)) targets.push(config.name)
    }
    await waitForCleanup(targets.map((name) => manager.streams.delete(name)))
}
