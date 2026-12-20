import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
    CreateBucketCommand,
    DeleteBucketCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    PutObjectCommand,
    S3Client
} from '@aws-sdk/client-s3'
import { MongoClient, ObjectId } from 'mongodb'

const run = promisify(execFile)
const docker = (...args) => run('docker', args)
const MONGO_DATABASE = 'sample'

function command(script, env, ...args) {
    const scriptPath = join(process.env.WORKSPACE_ROOT, 'apps/api/scripts/data', script)
    return run(process.execPath, [scriptPath, ...args], {
        env: { ...process.env, MONGO_DATABASE, ...env }
    })
}

async function migrationStatus(uri) {
    const { stdout } = await command('migrate.js', { MONGO_URI: uri }, 'status')
    return stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
}

// --oplog는 전체 replica set을 내보내므로 개발용 DB가 없는 컨테이너를 새로 만든다.
async function startMongo(cleanup, replica = false) {
    const name = 'db-' + randomUUID()
    const host = name + ':27017'
    const { stdout } = await docker(
        'run',
        '--network',
        process.env.DEVCONTAINER_PROJECT_NAME,
        '--detach',
        '--name',
        name,
        process.env.MONGO_IMAGE,
        '--bind_ip_all',
        ...(replica ? ['--replSet', name] : [])
    )
    cleanup.defer(() => docker('rm', '--force', '--volumes', stdout.trim()))
    const uri = 'mongodb://' + host
    const direct = new MongoClient(uri + '/?directConnection=true')
    cleanup.defer(() => direct.close())
    await direct.connect()
    if (!replica) return { name, uri, db: direct.db(MONGO_DATABASE) }
    await direct
        .db('admin')
        .command({ replSetInitiate: { _id: name, members: [{ _id: 0, host }] } })
    const replicaUri = uri + '/?replicaSet=' + name
    const client = new MongoClient(replicaUri)
    cleanup.defer(() => client.close())
    await client.connect()
    return { name, uri: replicaUri, db: client.db(MONGO_DATABASE) }
}

test('인덱스 충돌로 중단한 마이그레이션은 충돌을 해소하고 해당 실행 ID로 재개할 수 있다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const { db, uri } = await startMongo(cleanup)
    const migrate = (...args) => command('migrate.js', { MONGO_URI: uri }, ...args)
    const jobs = db.collection('textjobs')
    const conflict = await jobs.createIndex({ createdAt: -1 }, { name: 'pending_by_creation' })
    await assert.rejects(migrate('apply'), /MongoServerError \((85|86)\)/)
    const { _id, runId, startedAt } = (await migrationStatus(uri)).find(
        (record) => record.runId && !record.finishedAt
    )
    await jobs.dropIndex(conflict)
    await assert.rejects(migrate('apply'), /Unfinished migration/)
    await assert.rejects(migrate('resume', randomUUID()), /No matching unfinished migration/)
    await migrate('resume', runId)
    await migrate('verify')
    const resumed = (await migrationStatus(uri)).find((record) => record._id === _id)
    assert.ok(resumed.finishedAt)
    assert.ok(resumed.runId && resumed.runId !== runId)
    assert.deepEqual(resumed.interrupted, [{ runId, startedAt }])
    const index = (await jobs.indexes()).find(({ name }) => name === conflict)
    assert.deepEqual(index.key, { createdAt: 1 })
    assert.deepEqual(index.partialFilterExpression, { deletedAt: null, result: null })
})

test('완료한 마이그레이션에 apply를 다시 실행해도 실행 이력이 바뀌지 않는다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const { uri } = await startMongo(cleanup)
    const apply = () => command('migrate.js', { MONGO_URI: uri }, 'apply')
    await apply()
    const completed = await migrationStatus(uri)
    assert.ok(completed.every((record) => record.finishedAt))
    await apply()
    assert.deepEqual(await migrationStatus(uri), completed)
})

test('이메일 인덱스 생성에 실패해도 로그에는 중복된 회원 정보를 출력하지 않는다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const { db, uri } = await startMongo(cleanup)
    const email = 'private@example.invalid'
    await db.collection('users').insertMany([{ email }, { email }])
    await assert.rejects(command('migrate.js', { MONGO_URI: uri }, 'apply'), (error) => {
        assert.match(error.stderr, /MongoServerError \(11000\)/)
        assert.equal((error.stdout + error.stderr).includes(email), false)
        return true
    })
})

async function backupAndReplay(cleanup, source) {
    const target = await startMongo(cleanup)
    const backupDir = await mkdtemp(join(tmpdir(), 'nest-data-'))
    cleanup.defer(() => rm(backupDir, { recursive: true }))
    const archivePath = join(backupDir, 'mongo.archive.gz')
    const containerPath = '/tmp/mongo.archive.gz'
    await docker(
        'exec',
        source.name,
        'mongodump',
        '--oplog',
        '--gzip',
        '--archive=' + containerPath
    )
    await docker('cp', source.name + ':' + containerPath, archivePath)
    await docker('cp', archivePath, target.name + ':' + containerPath)
    await docker(
        'exec',
        target.name,
        'mongorestore',
        '--oplogReplay',
        '--gzip',
        '--archive=' + containerPath,
        '--stopOnError',
        '--objcheck'
    )

    return { target, backupDir }
}

test('API를 아직 시작하지 않은 빈 DB도 마이그레이션 직후 백업하고 복원할 수 있다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const source = await startMongo(cleanup, true)
    await command('migrate.js', { MONGO_URI: source.uri }, 'apply')
    const { target, backupDir } = await backupAndReplay(cleanup, source)
    await command('migrate.js', { MONGO_URI: target.uri }, 'verify')
    const env = { BACKUP_DIR: backupDir, RECOVERY_MONGO_URI: target.uri }
    await command('recovery.js', env, 'backup')
    const { stdout } = await command('recovery.js', env, 'verify')
    assert.equal(JSON.parse(stdout).counts.users, 0)
})

test('사진 ID의 대소문자와 관계없이 사진을 백업·복원하고 손상된 사진은 거부한다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const source = await startMongo(cleanup, true)
    const s3 = new S3Client({
        region: process.env.S3_REGION,
        endpoint: process.env.S3_ENDPOINT,
        forcePathStyle: true,
        credentials: {
            accessKeyId: process.env.S3_ACCESS_KEY,
            secretAccessKey: process.env.S3_SECRET_KEY
        }
    })
    cleanup.defer(() => s3.destroy())
    const sourceBucket = 'photos-' + randomUUID()
    const targetBucket = 'recovered-' + randomUUID()
    const photos = [
        { photoAssetId: '0123456789abcdef01234567', Body: Buffer.from('sample photo') },
        { photoAssetId: 'ABCDEF0123456789ABCDEF01', Body: Buffer.from('second photo') }
    ].map((photo) => ({ ...photo, Key: photo.photoAssetId.toLowerCase() }))
    for (const Bucket of [sourceBucket, targetBucket]) {
        await s3.send(new CreateBucketCommand({ Bucket }))
        cleanup.defer(() => s3.send(new DeleteBucketCommand({ Bucket })))
        for (const { Key } of photos) {
            cleanup.defer(() => s3.send(new DeleteObjectCommand({ Bucket, Key })))
        }
    }
    const ContentType = 'image/jpeg'
    await command('migrate.js', { MONGO_URI: source.uri }, 'apply')
    for (const { photoAssetId, Key, Body } of photos) {
        await s3.send(new PutObjectCommand({ Bucket: sourceBucket, Key, Body, ContentType }))
        const user = await source.db
            .collection('users')
            .insertOne({ email: Key + '@example.invalid', photoAssetId })
        await source.db
            .collection('assets')
            .insertOne({
                _id: new ObjectId(Key),
                ownerService: 'users',
                ownerEntityId: user.insertedId.toHexString(),
                size: Body.length,
                mimeType: ContentType,
                checksum: {
                    algorithm: 'sha256',
                    base64: createHash('sha256').update(Body).digest('base64')
                }
            })
    }

    const { target, backupDir } = await backupAndReplay(cleanup, source)
    const recover = (operation, dir = backupDir) =>
        command(
            'recovery.js',
            {
                BACKUP_DIR: dir,
                RECOVERY_MONGO_URI: target.uri,
                S3_BUCKET: sourceBucket,
                S3_FORCE_PATH_STYLE: 'true',
                RECOVERY_S3_BUCKET: targetBucket,
                RECOVERY_S3_ENDPOINT: process.env.S3_ENDPOINT,
                RECOVERY_S3_REGION: process.env.S3_REGION,
                RECOVERY_S3_FORCE_PATH_STYLE: 'true',
                RECOVERY_S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
                RECOVERY_S3_SECRET_KEY: process.env.S3_SECRET_KEY
            },
            operation
        )
    await recover('backup')
    for (const { Key } of photos) {
        await s3.send(new DeleteObjectCommand({ Bucket: sourceBucket, Key }))
    }
    // 같은 시점의 DB 덤프라도 사진이 이미 삭제됐다면 새 백업을 완료 처리하면 안 된다.
    const incompleteDir = await mkdtemp(join(tmpdir(), 'incomplete-'))
    cleanup.defer(() => rm(incompleteDir, { recursive: true }))
    await copyFile(join(backupDir, 'mongo.archive.gz'), join(incompleteDir, 'mongo.archive.gz'))
    await assert.rejects(recover('backup', incompleteDir), /\(404\)/)
    await assert.rejects(stat(join(incompleteDir, 'manifest.json')), { code: 'ENOENT' })

    await recover('verify')
    await recover('restore-photos')
    for (const { Key, Body } of photos) {
        const photo = await s3.send(new GetObjectCommand({ Bucket: targetBucket, Key }))
        assert.deepEqual(Buffer.from(await photo.Body.transformToByteArray()), Body)
        assert.equal(photo.ContentType, ContentType)
    }
    await assert.rejects(recover('restore-photos'), /Recovery bucket is not empty/)
    await writeFile(join(backupDir, 'photos', photos[0].Key), Buffer.alloc(photos[0].Body.length))
    await assert.rejects(recover('verify'), /Photo checksum mismatch/)
})
