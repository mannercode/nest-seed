import 'reflect-metadata'
import { S3Client } from '@aws-sdk/client-s3'
import { getVitestWorkerId, setupVitestLifecycle } from '@mannercode/tools/vitest-helpers'
import { MongoClient } from 'mongodb'
import { createMongoDriverOptions } from '@mannercode/nest-common'
import {
    attachSharedTestMongoConnection,
    clearSharedTestMongoConnection
} from './src/__tests__/helpers/shared-mongo-connection.js'

import {
    projectId,
    testConfig,
    workerBucket,
    workerDatabase
} from './src/__tests__/helpers/resources.js'

process.env.LOG_CONSOLE_LEVEL = 'silent'
process.env.RESTATE_SERVICE_PORT = '0'

// AppModule을 import할 때 Nest가 환경 변수를 검증해 저장하므로 beforeAll보다 먼저 지정한다.
const workerId = getVitestWorkerId()
process.env.MONGO_DATABASE = workerDatabase.name(workerId)
process.env.S3_BUCKET = workerBucket.name(workerId)
process.env.S3_FORCE_PATH_STYLE = String(workerBucket.forcePathStyle)
process.env.TEST_ID = `startup-w${workerId}`
process.env.PROJECT_ID = projectId(process.env.TEST_ID)
const config = testConfig()

setupVitestLifecycle({
    connectMongo: async () => {
        const { uri, dbName } = config.mongo
        const client = await MongoClient.connect(
            uri,
            createMongoDriverOptions({
                appName: `nest-seed-test-w${workerId}-p${process.pid}-shared`
            })
        )
        return { client, dbName }
    },
    afterMongoConnect: attachSharedTestMongoConnection,
    createS3Client: () => new S3Client(config.s3),
    bucketName: () => config.s3.bucket,
    onBeforeEach: (testId) => {
        process.env.PROJECT_ID = projectId(testId)
    }
})

afterAll(clearSharedTestMongoConnection)
afterEach(() => vi.unstubAllEnvs())
