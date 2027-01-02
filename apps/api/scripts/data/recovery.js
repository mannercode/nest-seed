import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual } from 'node:util'
import {
    GetObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client
} from '@aws-sdk/client-s3'
import { ObjectId } from 'mongodb'
import { OperationError, runWithDatabase } from './command.js'
import { z } from 'zod'

const [command] = z
    .tuple([z.enum(['backup', 'verify', 'restore-photos'])])
    .parse(process.argv.slice(2))
const required = z.string().min(1)
const {
    BACKUP_DIR: backupDir,
    RECOVERY_MONGO_URI,
    MONGO_DATABASE
} = z
    .object({ BACKUP_DIR: required, RECOVERY_MONGO_URI: required, MONGO_DATABASE: required })
    .parse(process.env)
const manifestPath = join(backupDir, 'manifest.json')
const photosDir = join(backupDir, 'photos')

function storage(prefix) {
    const env = (key) => required.parse(process.env[prefix + key])
    const client = new S3Client({
        endpoint: env('ENDPOINT'),
        region: env('REGION'),
        forcePathStyle: z.enum(['true', 'false']).parse(env('FORCE_PATH_STYLE')) === 'true',
        credentials: { accessKeyId: env('ACCESS_KEY'), secretAccessKey: env('SECRET_KEY') }
    })
    return { client, bucket: env('BUCKET') }
}

async function checkPhoto(body, asset) {
    const algorithm = z.enum(['sha1', 'sha256']).parse(asset.checksum.algorithm)
    const hash = createHash(algorithm)
    let size = 0
    for await (const chunk of body) {
        size += chunk.length
        hash.update(chunk)
    }
    if (size !== asset.size || hash.digest('base64') !== asset.checksum.base64) {
        throw new OperationError(`Photo checksum mismatch: ${asset._id}`)
    }
}

async function download({ client, bucket }, asset) {
    const result = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: asset._id.toHexString() })
    )
    if (result.ContentType !== asset.mimeType || result.ContentLength !== asset.size) {
        result.Body.destroy()
        throw new OperationError(`Photo metadata mismatch: ${asset._id}`)
    }
    return result.Body
}

const pendingRegistration = { registrationExpiresAt: { $ne: null } }
const completedRegistration = { registrationExpiresAt: null }

async function pendingRegistrations(db) {
    const registrations = await db
        .collection('users')
        .find(pendingRegistration, { projection: { photoAssetId: 1 } })
        .toArray()
    const ids = registrations.map(({ _id }) => _id)
    return {
        users: { _id: { $in: ids }, ...pendingRegistration },
        // 여러 신청에 같은 사진 ID가 있을 수 있다. 이미 다른 소유자가 있으면 보존한다.
        photos: {
            _id: { $in: registrations.map(({ photoAssetId }) => new ObjectId(photoAssetId)) },
            $or: [
                { ownerService: null, ownerEntityId: null },
                { ownerService: 'users', ownerEntityId: { $in: ids.map((id) => id.toHexString()) } }
            ]
        }
    }
}

async function* ownedPhotos(db, pending) {
    const assets = db
        .collection('assets')
        .find({
            deletedAt: null,
            deletionRequestedAt: null,
            ownerService: 'users',
            ownerEntityId: { $ne: null },
            $nor: [pending.photos]
        })
    for await (const asset of assets) {
        const key = asset._id.toHexString()
        const owner = await db
            .collection('users')
            .findOne(
                { _id: new ObjectId(asset.ownerEntityId), ...completedRegistration },
                { projection: { photoAssetId: 1, deletedAt: 1 } }
            )
        if (typeof owner?.photoAssetId !== 'string' || owner.photoAssetId.toLowerCase() !== key) {
            throw new OperationError(`Photo ownership mismatch: ${key}`)
        }
        yield { asset, key, withdrawnAt: owner.deletedAt }
    }
}

/** source가 있으면 S3에서 사진을 복사한 뒤 검증하고, 없으면 기존 백업의 사진을 검증한다. */
async function inventory(db, pending, source) {
    const users = db.collection('users')
    // 복원 전후에 같은 manifest로 검증할 수 있도록 복원 대상만 센다.
    const filters = { users: completedRegistration, assets: { $nor: [pending.photos] } }
    const counts = {}
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map(
        ({ name }) => name
    )
    for (const name of ['users', 'assets', 'textjobs', 'schema_migrations']) {
        if (!collections.includes(name)) throw new OperationError(`Missing collection: ${name}`)
        counts[name] = await db.collection(name).countDocuments(filters[name])
    }
    if (
        !counts.schema_migrations ||
        (await db.collection('schema_migrations').findOne({ finishedAt: null }))
    ) {
        throw new OperationError('Missing or unfinished migration')
    }
    let photos = 0
    for await (const { asset, key, withdrawnAt } of ownedPhotos(db, pending)) {
        if (withdrawnAt) continue
        const photoPath = join(photosDir, key)
        if (source) {
            await pipeline(
                await download(source, asset),
                createWriteStream(photoPath, { flags: 'wx', mode: 0o600 })
            )
        }
        await checkPhoto(createReadStream(photoPath), asset)
        photos++
    }
    if (
        photos !==
        (await users.countDocuments({
            deletedAt: null,
            photoAssetId: { $ne: null },
            ...completedRegistration
        }))
    ) {
        throw new OperationError('Unresolved user photo references')
    }
    const archive = createHash('sha256')
    await pipeline(createReadStream(join(backupDir, 'mongo.archive.gz')), archive)
    return { database: MONGO_DATABASE, mongoSha256: archive.digest('hex'), counts, photos }
}

async function restorePhotos(db, sourceBucket, pending) {
    const target = storage('RECOVERY_S3_')
    const Bucket = target.bucket
    const { client } = target
    try {
        if (!sourceBucket || Bucket === sourceBucket)
            throw new OperationError('A separate recovery bucket is required')
        const listing = await client.send(new ListObjectsV2Command({ Bucket, MaxKeys: 1 }))
        if (listing.Contents?.length) throw new OperationError('Recovery bucket is not empty')
        for await (const { asset, key: Key, withdrawnAt } of ownedPhotos(db, pending)) {
            if (withdrawnAt) {
                // 탈퇴 후 사진 삭제 요청을 기록하기 전에 만든 백업도 정기 작업이 정리할 수 있게 한다.
                await db
                    .collection('assets')
                    .updateOne(
                        { _id: asset._id, deletionRequestedAt: null },
                        {
                            $set: { deletionRequestedAt: withdrawnAt },
                            $currentDate: { updatedAt: true },
                            $inc: { __v: 1 }
                        }
                    )
                continue
            }
            await client.send(
                new PutObjectCommand({
                    Bucket,
                    Key,
                    IfNoneMatch: '*',
                    ContentType: asset.mimeType,
                    ContentLength: asset.size,
                    Body: createReadStream(join(photosDir, Key))
                })
            )
            await checkPhoto(await download(target, asset), asset)
        }
        // 사진 복사가 끝난 뒤 복원 DB에서만 미완료 신청과 해당 사진 기록을 지운다.
        await db.collection('assets').deleteMany(pending.photos)
        await db.collection('users').deleteMany(pending.users)
    } finally {
        client.destroy()
    }
}

await runWithDatabase(RECOVERY_MONGO_URI, MONGO_DATABASE, async (db) => {
    if (command === 'restore-photos' && RECOVERY_MONGO_URI === process.env.MONGO_URI) {
        throw new OperationError('A separate recovery database is required')
    }
    const pending = await pendingRegistrations(db)
    if (command === 'backup') {
        const source = storage('S3_')
        try {
            await mkdir(photosDir, { mode: 0o700 })
            const result = await inventory(db, pending, source)
            // 스냅샷이 중간에 실패하면 완료 표시를 남기지 않는다.
            const manifest = {
                sourceBucket: source.bucket,
                finishedAt: new Date(),
                inventory: result
            }
            const pendingPath = manifestPath + '.pending'
            await writeFile(pendingPath, JSON.stringify(manifest), {
                flag: 'wx',
                mode: 0o600,
                flush: true
            })
            await rename(pendingPath, manifestPath)
            console.log(JSON.stringify({ command, backupDir, ...result }))
        } finally {
            source.client.destroy()
        }
    } else {
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        const result = await inventory(db, pending)
        if (!isDeepStrictEqual(manifest.inventory, result))
            throw new OperationError('Backup manifest mismatch')
        if (command === 'restore-photos') await restorePhotos(db, manifest.sourceBucket, pending)
        console.log(JSON.stringify({ command, backupDir, ...result }))
    }
})
