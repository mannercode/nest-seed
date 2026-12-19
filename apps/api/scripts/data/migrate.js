import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { OperationError, runWithDatabase } from './command.js'
import { z } from 'zod'

const { MONGO_DATABASE, MONGO_URI } = z
    .object({ MONGO_DATABASE: z.string().min(1), MONGO_URI: z.string().min(1) })
    .parse(process.env)
const [command, previousRunId] = z
    .union([
        z.tuple([z.enum(['status', 'apply', 'verify'])]),
        z.tuple([z.literal('resume'), z.uuid()])
    ])
    .parse(process.argv.slice(2))

const migrationsDir = new URL('./migrations/', import.meta.url)
const files = (await readdir(migrationsDir)).sort()
const migrations = []
for (const [position, file] of files.entries()) {
    const match = /^(\d{4})-[a-z0-9-]+\.js$/.exec(file)
    if (!match || Number(match[1]) !== position + 1)
        throw new OperationError(`Invalid migration: ${file}`)
    const filePath = new URL(file, migrationsDir)
    const checksum = createHash('sha256')
        .update(await readFile(filePath))
        .digest('hex')
    migrations.push({ file, checksum, ...(await import(filePath.href)) })
}

await runWithDatabase(MONGO_URI, MONGO_DATABASE, async (db) => {
    const history = db.collection('schema_migrations')
    const records = await history
        .find(
            {},
            {
                projection: {
                    _id: 1,
                    checksum: 1,
                    runId: 1,
                    startedAt: 1,
                    finishedAt: 1,
                    interrupted: 1
                }
            }
        )
        .sort({ _id: 1 })
        .toArray()
    for (const [i, record] of records.entries()) {
        const expected = migrations[i]
        if (
            !expected ||
            record._id !== expected.file ||
            record.checksum !== expected.checksum ||
            (!record.finishedAt && i !== records.length - 1)
        ) {
            throw new OperationError('Migration history mismatch')
        }
    }
    const last = records.at(-1)
    const interrupted = last && !last.finishedAt ? last : undefined
    if (command === 'resume' && previousRunId !== interrupted?.runId) {
        throw new OperationError('No matching unfinished migration')
    }
    for (const [i, migration] of migrations.entries()) {
        const record = records[i]
        const { file, checksum } = migration
        if (command === 'status') {
            console.log(JSON.stringify(record ?? { _id: file, pending: true }))
            continue
        }
        if (record?.finishedAt) {
            await migration.verify(db)
            continue
        }
        if (command === 'verify' || (record && command !== 'resume')) {
            throw new OperationError(
                `Unfinished migration: ${file}. Check status before continuing.`
            )
        }
        // 같은 버전을 두 프로세스가 동시에 시작할 수 없도록 _id를 먼저 선점한다.
        const runId = randomUUID()
        const attempt = { runId, startedAt: new Date() }
        if (record) {
            const claimed = await history.updateOne(
                { _id: file, runId: previousRunId, finishedAt: null },
                {
                    $set: attempt,
                    $push: { interrupted: { runId: previousRunId, startedAt: record.startedAt } }
                }
            )
            if (!claimed.matchedCount) throw new OperationError(`Migration changed: ${file}`)
        } else {
            await history.insertOne({ _id: file, checksum, ...attempt })
        }
        await migration.apply(db)
        await migration.verify(db)
        const completed = await history.updateOne(
            { _id: file, runId },
            { $currentDate: { finishedAt: true } }
        )
        if (!completed.matchedCount) throw new OperationError(`Migration changed: ${file}`)
        console.log(JSON.stringify({ applied: file, runId }))
    }
})
