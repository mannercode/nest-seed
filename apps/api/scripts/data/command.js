import { MongoClient } from 'mongodb'

// 호출자가 공개해도 되는 고정 진단 문구만 이 오류에 담는다.
export class OperationError extends Error {}

export async function runWithDatabase(uri, database, operation) {
    try {
        const client = new MongoClient(uri, {
            writeConcern: { w: 'majority' },
            readPreference: 'primary'
        })
        try {
            await operation(client.db(database))
        } finally {
            await client.close()
        }
    } catch (error) {
        // SDK 예외에는 접속 정보나 인덱스 위반을 유발한 실제 문서의 값이 담길 수 있다.
        if (error instanceof OperationError) throw error
        const code = error.$metadata?.httpStatusCode ?? error.code
        const reason = error.constructor.name
        const suffix = Number.isInteger(code) ? ` (${code})` : ''
        throw new OperationError(`Data command failed: ${reason}${suffix}`)
    }
}
