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
    const auth = z
        .enum(['static', 'provider'])
        .optional()
        .parse(process.env[prefix + 'CREDENTIALS'])
    const client = new S3Client({
        endpoint: env('ENDPOINT'),
        region: env('REGION'),
        forcePathStyle: z.enum(['true', 'false']).parse(env('FORCE_PATH_STYLE')) === 'true',
        credentials:
            auth === 'provider'
                ? undefined
                : { accessKeyId: env('ACCESS_KEY'), secretAccessKey: env('SECRET_KEY') }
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

// 미등록 사진은 업로드 전일 수 있다. 회원과 소유권이 연결된 사진만 복구한다.
function ownedPhotos(db) {
    return db
        .collection('assets')
        .find({ deletedAt: null, ownerService: 'users', ownerEntityId: { $ne: null } })
}

async function inventory(db, source) {
    const users = db.collection('users')
    const counts = {}
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map(
        ({ name }) => name
    )
    for (const name of ['users', 'assets', 'textjobs', 'schema_migrations']) {
        if (!collections.includes(name)) throw new OperationError(`Missing collection: ${name}`)
        counts[name] = await db.collection(name).countDocuments()
    }
    if (
        !counts.schema_migrations ||
        (await db.collection('schema_migrations').findOne({ finishedAt: null }))
    ) {
        throw new OperationError('Missing or unfinished migration')
    }
    let photos = 0
    for await (const asset of ownedPhotos(db)) {
        const key = asset._id.toHexString()
        const owner = await users.findOne(
            { _id: new ObjectId(asset.ownerEntityId), deletedAt: null, photoAssetId: key },
            { projection: { _id: 1 } }
        )
        if (!owner || asset.deletionRequestedAt)
            throw new OperationError(`Photo ownership mismatch: ${key}`)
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
    if (photos !== (await users.countDocuments({ deletedAt: null, photoAssetId: { $ne: null } }))) {
        throw new OperationError('Unresolved user photo references')
    }
    const archive = createHash('sha256')
    await pipeline(createReadStream(join(backupDir, 'mongo.archive.gz')), archive)
    return { database: MONGO_DATABASE, mongoSha256: archive.digest('hex'), counts, photos }
}

async function restorePhotos(db, sourceBucket) {
    const target = storage('RECOVERY_S3_')
    const Bucket = target.bucket
    const { client } = target
    try {
        if (!sourceBucket || Bucket === sourceBucket)
            throw new OperationError('A separate recovery bucket is required')
        const listing = await client.send(new ListObjectsV2Command({ Bucket, MaxKeys: 1 }))
        if (listing.Contents?.length) throw new OperationError('Recovery bucket is not empty')
        for await (const asset of ownedPhotos(db)) {
            const Key = asset._id.toHexString()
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
    } finally {
        client.destroy()
    }
}

await runWithDatabase(RECOVERY_MONGO_URI, MONGO_DATABASE, async (db) => {
    if (command === 'backup') {
        const source = storage('S3_')
        try {
            await mkdir(photosDir, { mode: 0o700 })
            const result = await inventory(db, source)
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
        const result = await inventory(db)
        if (!isDeepStrictEqual(manifest.inventory, result))
            throw new OperationError('Backup manifest mismatch')
        if (command === 'restore-photos') await restorePhotos(db, manifest.sourceBucket)
        console.log(JSON.stringify({ command, backupDir, ...result }))
    }
})
