import type { S3Client } from '@aws-sdk/client-s3'
import type { Cluster, Redis } from 'ioredis'
import type { MongoClient } from 'mongodb'

export type WorkerMongoConnection = { client: MongoClient; dbName: string }

export type VitestLifecycleOptions = {
    afterMongoConnect?: (client: MongoClient, dbName: string) => Promise<void> | void
    bucketName: (poolId: string) => string
    connectMongo: (poolId: string) => Promise<WorkerMongoConnection>
    createS3Client: () => S3Client
    onBeforeEach?: (testId: string) => Promise<void> | void
}

export function configureTestcontainersHost(): Promise<void>
export function setupVitestLifecycle(options: VitestLifecycleOptions): void
export function createGlobalTeardown(options: {
    connectMongo: () => Promise<MongoClient>
    connectRedis: () => Redis | Cluster
    createS3Client: () => S3Client
    databasePattern: RegExp
    bucketPattern: RegExp
    redisKeyPattern: string
    redisKeyScope: string
}): () => Promise<void>
export function getVitestPoolId(): string
export function waitForCleanup(operations: Iterable<Promise<unknown>>): Promise<void>
