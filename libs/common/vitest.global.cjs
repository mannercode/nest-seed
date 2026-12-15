const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { parseEnv } = require('node:util')

const { GenericContainer, Wait } = require('testcontainers')
const { MongoDBContainer } = require('@testcontainers/mongodb')
const { NatsContainer } = require('@testcontainers/nats')

module.exports = async function globalSetup() {
    const rootDir = process.env.WORKSPACE_ROOT
    if (!rootDir) throw new Error('WORKSPACE_ROOT is required')
    const infraPath = join(rootDir, 'apps/api/infra/.env.infra')
    const infra = parseEnv(readFileSync(infraPath, 'utf8'))
    function image(name) {
        const value = process.env[name] ?? infra[name]
        if (!value) throw new Error(`${name} is required`)
        return value
    }

    const s3Port = 7070
    const storage = {
        ROOT_ACCESS_KEY_ID: 'admin',
        ROOT_SECRET_ACCESS_KEY: 'password',
        VGW_REGION: 'us-east-1',
        VGW_PORT: `:${s3Port}`,
        VGW_HEALTH: '/_/health',
        VGW_BACKEND: 'posix',
        VGW_BACKEND_ARGS: '/data'
    }
    await using setup = new AsyncDisposableStack()
    const definitions = [
        new MongoDBContainer(image('MONGO_IMAGE'))
            .withCommand(['--replSet', 'rs0', '--bind_ip_all', '--wiredTigerCacheSizeGB', '0.25'])
            .withResourcesQuota({ memory: 1 }),

        new GenericContainer(image('REDIS_IMAGE'))
            .withExposedPorts(6379)
            .withResourcesQuota({ memory: 0.125 }),

        new GenericContainer(image('S3_IMAGE'))
            .withExposedPorts(s3Port)
            .withEnvironment(storage)
            .withTmpFs({ '/data': 'rw' })
            .withWaitStrategy(Wait.forHttp(storage.VGW_HEALTH, s3Port))
            .withResourcesQuota({ memory: 0.5 }),

        new NatsContainer(image('NATS_IMAGE')).withJetStream().withResourcesQuota({ memory: 0.25 })
    ]
    // 한 컨테이너가 실패해도 병렬로 시작한 나머지 컨테이너까지 회수한다.
    const results = await Promise.allSettled(
        definitions.map(async (container) => setup.use(await container.start()))
    )
    const failures = results
        .filter((result) => result.status === 'rejected')
        .map((result) => result.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Test container startup failed')
    const [mongo, redis, s3, nats] = results.map((result) => result.value)

    const mongoUri = new URL(mongo.getConnectionString())
    mongoUri.searchParams.set('directConnection', 'true')
    process.env.TESTLIB_MONGO_URI = mongoUri.href
    process.env.TESTLIB_REDIS_URL = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`
    process.env.TESTLIB_S3_OPTIONS = JSON.stringify({
        endpoint: `http://${s3.getHost()}:${s3.getMappedPort(s3Port)}`,
        region: storage.VGW_REGION,
        credentials: {
            accessKeyId: storage.ROOT_ACCESS_KEY_ID,
            secretAccessKey: storage.ROOT_SECRET_ACCESS_KEY
        },
        forcePathStyle: true
    })
    // `NatsContainer`는 기본으로 사용자/비밀번호 인증을 켠다.
    // 테스트 코드가 인증 방식까지 알 필요 없도록 컨테이너가 제공한 연결 옵션 전체를 전달한다.
    process.env.TESTLIB_NATS_OPTIONS = JSON.stringify(nats.getConnectionOptions())

    const containers = setup.move()
    return () => containers.disposeAsync()
}
