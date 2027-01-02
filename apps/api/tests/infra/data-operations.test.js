import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
    CreateBucketCommand,
    DeleteBucketCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    ListObjectsV2Command,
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
        process.env.WORKSPACE_NAME,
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

async function createPhotoData(cleanup) {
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

    return { source, s3, sourceBucket, targetBucket, photos, ContentType }
}

async function replayPhotoData(cleanup, { source, sourceBucket, targetBucket }) {
    const { target, backupDir } = await backupAndReplay(cleanup, source)
    const recover = (operation, dir = backupDir) =>
        command(
            'recovery.js',
            {
                BACKUP_DIR: dir,
                MONGO_URI: source.uri,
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
    return { target, backupDir, recover }
}

test('사진 ID의 대소문자와 관계없이 사진을 백업·복원하고 손상된 사진은 거부한다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const data = await createPhotoData(cleanup)
    const { s3, sourceBucket, targetBucket, photos, ContentType } = data
    const { backupDir, recover } = await replayPhotoData(cleanup, data)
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

test('복원 대상에서만 대기 신청과 전용 사진을 지우고 가입을 마친 회원의 사진은 보존한다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const data = await createPhotoData(cleanup)
    const { source, s3, sourceBucket, targetBucket, photos, ContentType } = data
    const users = source.db.collection('users')
    const assets = source.db.collection('assets')
    const registrationExpiresAt = new Date('2030-01-01T00:00:00Z')
    const pendingKeys = [new ObjectId(), new ObjectId()]
    for (const [index, _id] of pendingKeys.entries()) {
        const Key = _id.toHexString()
        const { insertedId } = await users.insertOne({
            email: Key + '@example.invalid',
            photoAssetId: Key,
            registrationExpiresAt
        })
        // 소유권 확정 직전과 직후에 중단된 신청을 모두 복원 대상에서 제외한다.
        const owner =
            index === 0
                ? { ownerService: null, ownerEntityId: null }
                : { ownerService: 'users', ownerEntityId: insertedId.toHexString() }
        await assets.insertOne({ _id, ...owner })
        await s3.send(
            new PutObjectCommand({ Bucket: sourceBucket, Key, Body: 'pending', ContentType })
        )
        for (const Bucket of [sourceBucket, targetBucket]) {
            cleanup.defer(() => s3.send(new DeleteObjectCommand({ Bucket, Key })))
        }
    }
    await users.insertOne({
        email: 'competing@example.invalid',
        photoAssetId: photos[0].Key,
        registrationExpiresAt
    })
    const { target, backupDir, recover } = await replayPhotoData(cleanup, data)
    const archivePath = join(backupDir, 'mongo.archive.gz')
    const archive = await readFile(archivePath)
    const keys = async (Bucket) => {
        const { Contents } = await s3.send(new ListObjectsV2Command({ Bucket }))
        return Contents.map(({ Key }) => Key).sort()
    }
    const registeredKeys = photos.map(({ Key }) => Key).sort()
    const originalKeys = await keys(sourceBucket)
    const { stdout } = await recover('backup')
    assert.equal(JSON.parse(stdout).photos, registeredKeys.length)
    await recover('verify')
    assert.equal(await target.db.collection('users').countDocuments(), 5)
    assert.equal(await target.db.collection('assets').countDocuments(), 4)
    await recover('restore-photos')
    await recover('verify')

    assert.equal(await target.db.collection('users').countDocuments(), 2)
    assert.equal(
        await target.db
            .collection('users')
            .countDocuments({ registrationExpiresAt: { $ne: null } }),
        0
    )
    assert.deepEqual(
        (await target.db.collection('assets').distinct('_id')).map((id) => id.toHexString()).sort(),
        registeredKeys
    )
    assert.deepEqual(await keys(targetBucket), registeredKeys)
    assert.equal(await users.countDocuments(), 5)
    assert.equal(await assets.countDocuments(), 4)
    assert.deepEqual(await keys(sourceBucket), originalKeys)
    assert.deepEqual(await readFile(archivePath), archive)
})

test('원본 MongoDB 주소를 복원 대상으로 지정하면 사진 복원을 거절한다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const { uri } = await startMongo(cleanup)
    await assert.rejects(
        command(
            'recovery.js',
            { MONGO_URI: uri, RECOVERY_MONGO_URI: uri, BACKUP_DIR: tmpdir() },
            'restore-photos'
        ),
        /A separate recovery database is required/
    )
})

test('탈퇴 후 사진 삭제 요청을 기록하기 전의 백업은 복원 DB에만 삭제 요청을 남긴다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const data = await createPhotoData(cleanup)
    const { source, s3, targetBucket, photos } = data
    const withdrawnAt = new Date('2026-07-24T10:00:00Z')
    const asset = { _id: new ObjectId(photos[0].Key) }
    await source.db
        .collection('users')
        .updateOne({ photoAssetId: photos[0].photoAssetId }, { $set: { deletedAt: withdrawnAt } })
    const { target, recover } = await replayPhotoData(cleanup, data)
    await recover('backup')
    await recover('restore-photos')
    await recover('verify')
    const { Contents } = await s3.send(new ListObjectsV2Command({ Bucket: targetBucket }))
    assert.deepEqual(
        Contents.map(({ Key }) => Key),
        [photos[1].Key]
    )
    assert.deepEqual(
        (await target.db.collection('assets').findOne(asset)).deletionRequestedAt,
        withdrawnAt
    )
    assert.equal(
        (await source.db.collection('assets').findOne(asset)).deletionRequestedAt,
        undefined
    )
})

test('활성 계정이 참조하는 사진의 소유권이 없으면 백업을 완료하지 않는다', async () => {
    await using cleanup = new AsyncDisposableStack()
    const data = await createPhotoData(cleanup)
    await data.source.db
        .collection('assets')
        .updateOne(
            { _id: new ObjectId(data.photos[0].Key) },
            { $set: { ownerService: null, ownerEntityId: null } }
        )
    const { backupDir, recover } = await replayPhotoData(cleanup, data)
    await assert.rejects(recover('backup'), /Unresolved user photo references/)
    await assert.rejects(stat(join(backupDir, 'manifest.json')), { code: 'ENOENT' })
})
