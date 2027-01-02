const {
    CreateBucketCommand,
    DeleteBucketCommand,
    DeleteObjectsCommand,
    ListBucketsCommand,
    ListObjectsV2Command
} = require('@aws-sdk/client-s3')
const { execFile } = require('node:child_process')
const { randomInt } = require('node:crypto')
const { once } = require('node:events')
const { isIPv4 } = require('node:net')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)

async function runDocker(...args) {
    const { stdout } = await execFileAsync('docker', args)
    return stdout.trim()
}

/** Dev Container에서 Testcontainers의 소켓 경로와 루트리스 Docker의 호스트 IP 중 지정하지 않은 값만 설정한다. */
async function configureTestcontainersHost() {
    const containerName = process.env.WORKSPACE_NAME
    if (!containerName) return

    const needsSocketPath = process.env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE === undefined
    const needsHostIp =
        process.env.TESTCONTAINERS_HOST_OVERRIDE === undefined && (await isRootlessDocker())
    if (!needsSocketPath && !needsHostIp) return

    const [container] = JSON.parse(await runDocker('container', 'inspect', containerName))
    const socketPath = needsSocketPath ? getDockerSocketPath(container.Mounts) : undefined
    const hostIp = needsHostIp ? await getDockerHostIp(container.Image) : undefined

    if (socketPath) process.env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE = socketPath
    if (hostIp) process.env.TESTCONTAINERS_HOST_OVERRIDE = hostIp
}

async function isRootlessDocker() {
    const securityOptions = await runDocker('info', '--format', '{{json .SecurityOptions}}')
    return JSON.parse(securityOptions)?.includes('name=rootless') === true
}

function getDockerSocketPath(mounts) {
    // Ryuk은 Dev Container에 마운트된 소켓을 Docker 호스트 경로로 다시 마운트한다.
    const socket = mounts.find(
        (mount) => mount.Type === 'bind' && mount.Destination === '/var/run/docker-host.sock'
    )
    if (!socket?.Source) throw new Error('Dev Container의 Docker 소켓 마운트를 찾을 수 없습니다.')
    return socket.Source
}

async function getDockerHostIp(imageId) {
    // 공개 포트에 브리지 게이트웨이로 접속할 수 없어 호스트에서 문서용 주소까지의 경로만 조회한다.
    const ipCommand = ['run', '--rm', '--pull=never', '--network=host', '--entrypoint=ip', imageId]
    const routes = await runDocker(...ipCommand, '-4', '-j', 'route', 'get', '192.0.2.1')
    const hostIp = JSON.parse(routes)[0]?.prefsrc
    if (!isIPv4(hostIp)) throw new Error('Docker 호스트의 IPv4 주소를 찾을 수 없습니다.')
    return hostIp
}

async function waitForCleanup(operations) {
    const results = await Promise.allSettled(operations)
    const failures = results
        .filter((result) => result.status === 'rejected')
        .map((result) => result.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Test resource cleanup failed')
}

function getVitestPoolId() {
    const id = process.env.VITEST_POOL_ID
    if (!id || !/^[1-9]\d*$/.test(id)) throw new Error('VITEST_POOL_ID must be a positive integer')
    return id
}

function generateTestId() {
    const chars = 'useandom26T198340PX75pxJACKVERYMINDBUSHWOLFGQZbfghjklqvwyzrict'
    return Array.from({ length: 10 }, () => chars[randomInt(chars.length)]).join('')
}

async function cleanCollections(mongoClient, dbName) {
    const db = mongoClient.db(dbName)
    const collections = await db.collections()
    // 연결 풀에 부하가 몰리지 않도록 컬렉션을 하나씩 비운다.
    for (const collection of collections) {
        await collection.deleteMany({})
    }
}

async function dropMatchingDatabases(mongoClient, pattern) {
    const { databases } = await mongoClient.db().admin().listDatabases()
    const targets = databases.filter((d) => pattern.test(d.name))
    await waitForCleanup(targets.map((d) => mongoClient.db(d.name).dropDatabase()))
}

async function ensureBucket(s3Client, bucket) {
    try {
        await s3Client.send(new CreateBucketCommand({ Bucket: bucket }))
    } catch (err) {
        if (err.name !== 'BucketAlreadyOwnedByYou') {
            throw err
        }
    }
}

async function emptyBucket(s3Client, bucket) {
    let continuationToken

    do {
        const listed = await s3Client.send(
            new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: continuationToken })
        )

        if (listed.Contents?.length) {
            const response = await s3Client.send(
                new DeleteObjectsCommand({
                    Bucket: bucket,
                    Delete: { Objects: listed.Contents.map((o) => ({ Key: o.Key })) }
                })
            )
            if (response.Errors?.length) {
                throw new Error(
                    `S3 cleanup failed for bucket ${bucket}: ${JSON.stringify(response.Errors)}`
                )
            }
        }

        continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
    } while (continuationToken)
}

async function dropMatchingBuckets(s3Client, pattern) {
    const { Buckets } = await s3Client.send(new ListBucketsCommand({}))
    const targets = (Buckets ?? []).filter((b) => pattern.test(b.Name))

    await waitForCleanup(
        targets.map(async (bucket) => {
            await emptyBucket(s3Client, bucket.Name)
            await s3Client.send(new DeleteBucketCommand({ Bucket: bucket.Name }))
        })
    )
}

/** @typedef {import('mongodb').MongoClient} MongoClient */
/** @typedef {{client: MongoClient, dbName: string}} WorkerMongoConnection */

/**
 * 호출자가 MongoDB 연결 함수와 S3 클라이언트 생성 함수를 넘긴다.
 * 이 도구는 Vitest 워커마다 같은 순서로 DB와 버킷을 준비하고 정리한다.
 *
 * @param {object} options
 * @param {(poolId: string) => Promise<WorkerMongoConnection>} options.connectMongo
 * @param {() => import('@aws-sdk/client-s3').S3Client} options.createS3Client
 * @param {(poolId: string) => string} options.bucketName
 * @param {(client: MongoClient, dbName: string) => void | Promise<void>} [options.afterMongoConnect]
 * @param {(testId: string) => void | Promise<void>} [options.onBeforeEach]
 */
function setupVitestLifecycle({
    connectMongo,
    createS3Client,
    bucketName,
    afterMongoConnect,
    onBeforeEach
}) {
    const connections = new AsyncDisposableStack()
    let mongoClient
    let s3Client
    let dbName
    let bucket

    beforeAll(async () => {
        const poolId = getVitestPoolId()

        const m = await connectMongo(poolId)
        mongoClient = m.client
        connections.defer(() => mongoClient.close())
        dbName = m.dbName
        if (afterMongoConnect) await afterMongoConnect(mongoClient, dbName)

        s3Client = createS3Client()
        connections.defer(() => s3Client.destroy())
        bucket = bucketName(poolId)
        await ensureBucket(s3Client, bucket)

        await waitForCleanup([cleanCollections(mongoClient, dbName), emptyBucket(s3Client, bucket)])
    })

    afterAll(() => connections.disposeAsync())

    beforeEach(async () => {
        const currentTestId = generateTestId()
        process.env.TEST_ID = currentTestId
        if (onBeforeEach) await onBeforeEach(currentTestId)
    })

    afterEach(async () => {
        await waitForCleanup([cleanCollections(mongoClient, dbName), emptyBucket(s3Client, bucket)])
    })
}

/**
 * 워커 풀이 끝난 뒤 해당 워크스페이스의 MongoDB·S3·Redis 자원을 정리한다.
 *
 * @param {object} options
 * @param {() => Promise<MongoClient>} options.connectMongo
 * @param {() => import('@aws-sdk/client-s3').S3Client} options.createS3Client
 * @param {() => import('ioredis').Redis | import('ioredis').Cluster} options.connectRedis
 * @param {RegExp} options.databasePattern
 * @param {RegExp} options.bucketPattern
 * @param {string} options.redisKeyPattern
 * @param {string} options.redisKeyScope
 */
function createGlobalTeardown({
    connectMongo,
    createS3Client,
    connectRedis,
    databasePattern,
    bucketPattern,
    redisKeyPattern,
    redisKeyScope
}) {
    if (!(databasePattern instanceof RegExp) || !(bucketPattern instanceof RegExp)) {
        throw new Error('createGlobalTeardown requires databasePattern and bucketPattern')
    }
    assertScopedRedisKeyPattern(redisKeyPattern, redisKeyScope)

    return async function globalTeardown() {
        await waitForCleanup([
            cleanupMongoMatching(connectMongo, databasePattern),
            cleanupS3Matching(createS3Client, bucketPattern),
            cleanupRedisMatching(connectRedis, redisKeyPattern, redisKeyScope)
        ])
    }
}

async function cleanupMongoMatching(connectMongo, pattern) {
    const client = await connectMongo()
    await using cleanup = new AsyncDisposableStack()
    cleanup.defer(() => client.close())
    await dropMatchingDatabases(client, pattern)
}

async function cleanupS3Matching(createS3Client, pattern) {
    const client = createS3Client()
    await using cleanup = new AsyncDisposableStack()
    cleanup.defer(() => client.destroy())
    await dropMatchingBuckets(client, pattern)
}

async function cleanupRedisMatching(connectRedis, keyPattern, redisKeyScope) {
    assertScopedRedisKeyPattern(keyPattern, redisKeyScope)

    const redis = connectRedis()
    await using cleanup = new AsyncDisposableStack()
    cleanup.defer(() => redis.quit())
    const targets = await redisWriteTargets(redis)
    await waitForCleanup(targets.map((target) => deleteMatchingRedisKeys(target, keyPattern)))
}

function assertScopedRedisKeyPattern(keyPattern, redisKeyScope) {
    if (typeof keyPattern !== 'string' || keyPattern.trim().length === 0) {
        throw new Error('cleanupRedisMatching requires a scoped Redis key pattern')
    }

    if (
        typeof redisKeyScope !== 'string' ||
        !/^[A-Za-z0-9_-]{16,}$/.test(redisKeyScope) ||
        !/^\*?[A-Za-z0-9:._/-]+\*?$/.test(keyPattern) ||
        !keyPattern.includes(redisKeyScope)
    ) {
        throw new Error(
            'cleanupRedisMatching requires redisKeyScope (16+ safe literal characters) in key pattern'
        )
    }
}

async function redisWriteTargets(redis) {
    if (typeof redis.nodes !== 'function') return [redis]

    // Redis Cluster가 ready 상태가 되기 전에는 nodes()가 빈 배열을 반환할 수 있다.
    if (redis.status !== 'ready') {
        await once(redis, 'ready')
    }
    const masters = redis.nodes('master')
    if (masters.length === 0) {
        throw new Error('cleanupRedisMatching: no master nodes — cleanup would be a no-op')
    }
    return masters
}

async function deleteMatchingRedisKeys(redis, keyPattern) {
    let cursor = '0'

    do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', keyPattern, 'COUNT', '100')
        await waitForCleanup(keys.map((key) => redis.unlink(key)))
        cursor = nextCursor
    } while (cursor !== '0')
}

module.exports = {
    configureTestcontainersHost,
    createGlobalTeardown,
    getVitestPoolId,
    setupVitestLifecycle,
    waitForCleanup
}
