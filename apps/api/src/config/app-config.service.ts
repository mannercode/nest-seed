import { BaseConfigService, ConsoleLogLevelSchema } from '@mannercode/nest-common'
import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { z } from 'zod'
import { PROJECT_ID_TOKEN } from './project-id.js'

const booleanFromEnvironment = z.union([
    z.boolean(),
    z
        .string()
        .trim()
        .pipe(z.stringbool({ falsy: ['false'], truthy: ['true'] }))
])
const decimalNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const numberFromEnvironment = z.union([
    z.number().finite(),
    z.string().trim().regex(decimalNumber).transform(Number).pipe(z.number().finite())
])
const requiredString = z.string().min(1)
const httpUrl = z.url({ protocol: /^https?$/ })

@Injectable()
export class AppConfigService extends BaseConfigService {
    static schema = z.object({
        AUTH_ACCESS_SECRET: z.string().min(20),

        AUTH_ACCESS_TOKEN_EXPIRATION: requiredString,
        AUTH_AUDIENCE: requiredString,
        AUTH_ISSUER: requiredString,
        AUTH_LOGIN_FAILURE_WINDOW: requiredString,
        AUTH_LOGIN_IP_FAILURE_LIMIT: numberFromEnvironment.pipe(z.number().int().min(1)),
        AUTH_REFRESH_SECRET: z.string().min(20),
        AUTH_REFRESH_TOKEN_EXPIRATION: requiredString,
        API_PORT: numberFromEnvironment,

        HTTP_REQUEST_PAYLOAD_LIMIT: requiredString,
        LOG_CONSOLE_LEVEL: ConsoleLogLevelSchema,
        MONGO_URI: requiredString,
        MONGO_DATABASE: requiredString,
        NODE_ENV: z.enum(['development', 'production', 'test']),
        REDIS_TLS: booleanFromEnvironment.optional(),
        REDIS_PASSWORD: requiredString.optional(),
        REDIS_USERNAME: requiredString.optional(),
        REDIS_HOST1: requiredString,
        REDIS_HOST2: requiredString,
        REDIS_HOST3: requiredString,

        REDIS_PORT1: numberFromEnvironment,
        REDIS_PORT2: numberFromEnvironment,
        REDIS_PORT3: numberFromEnvironment,

        NATS_TLS: booleanFromEnvironment.optional(),
        NATS_TOKEN: requiredString.optional(),
        NATS_STREAM_REPLICAS: numberFromEnvironment.pipe(z.number().int().min(1).max(5)).optional(),
        NATS_HOST: requiredString,
        NATS_PORT: numberFromEnvironment,

        RESTATE_ADMIN_URL: httpUrl,
        RESTATE_INGRESS_URL: z.url(),
        RESTATE_SERVICE_PORT: numberFromEnvironment.pipe(z.number().int().min(0).max(65_535)),

        S3_CREDENTIALS: z.enum(['static', 'provider']).optional(),
        S3_ACCESS_KEY: requiredString.optional(),
        S3_BUCKET: requiredString,
        S3_ENDPOINT: requiredString,
        S3_FORCE_PATH_STYLE: booleanFromEnvironment,
        S3_REGION: requiredString,
        S3_SECRET_KEY: requiredString.optional(),

        PROJECT_ID: requiredString,

        ASSET_UPLOAD_EXPIRES_SEC: numberFromEnvironment,
        ASSET_DOWNLOAD_EXPIRES_SEC: numberFromEnvironment
    })

    static deploymentSchema = z.discriminatedUnion('RESTATE_REGISTRATION', [
        z.object({
            RESTATE_REGISTRATION: z.undefined().optional(),
            RESTATE_DEPLOYMENT_URI: httpUrl
        }),
        z.object({ RESTATE_REGISTRATION: z.literal('external') })
    ])

    get auth() {
        return {
            accessSecret: this.getString('AUTH_ACCESS_SECRET'),
            accessTokenExpiration: this.getString('AUTH_ACCESS_TOKEN_EXPIRATION'),
            audience: this.getString('AUTH_AUDIENCE'),
            issuer: this.getString('AUTH_ISSUER'),
            refreshSecret: this.getString('AUTH_REFRESH_SECRET'),
            refreshTokenExpiration: this.getString('AUTH_REFRESH_TOKEN_EXPIRATION')
        }
    }

    get loginRateLimit() {
        return {
            failureWindow: this.getString('AUTH_LOGIN_FAILURE_WINDOW'),
            ipFailureLimit: this.getNumber('AUTH_LOGIN_IP_FAILURE_LIMIT')
        }
    }

    get http() {
        return {
            port: this.getNumber('API_PORT'),
            requestPayloadLimit: this.getString('HTTP_REQUEST_PAYLOAD_LIMIT')
        }
    }

    get log() {
        return {
            consoleLogLevel: this.getString('LOG_CONSOLE_LEVEL'),
            environment: this.getString('NODE_ENV'),
            serviceName: this.projectId
        }
    }

    get mongo() {
        return { uri: this.getString('MONGO_URI'), dbName: this.getString('MONGO_DATABASE') }
    }

    get redis() {
        const nodes = [
            { host: this.getString('REDIS_HOST1'), port: this.getNumber('REDIS_PORT1') },
            { host: this.getString('REDIS_HOST2'), port: this.getNumber('REDIS_PORT2') },
            { host: this.getString('REDIS_HOST3'), port: this.getNumber('REDIS_PORT3') }
        ]

        return {
            nodes,
            security: {
                username: this.settings.get<string>('REDIS_USERNAME'),
                password: this.settings.get<string>('REDIS_PASSWORD'),
                tls: this.settings.get<boolean>('REDIS_TLS') ? {} : undefined
            }
        }
    }

    get nats() {
        return {
            servers: [`${this.getString('NATS_HOST')}:${this.getNumber('NATS_PORT')}`],
            token: this.settings.get<string>('NATS_TOKEN'),
            tls: this.settings.get<boolean>('NATS_TLS') ? {} : undefined
        }
    }
    get streamReplicas() {
        return this.settings.get<number>('NATS_STREAM_REPLICAS')
    }

    get restate() {
        return {
            adminUrl: this.getString('RESTATE_ADMIN_URL'),
            ingressUrl: this.getString('RESTATE_INGRESS_URL'),
            servicePort: this.getNumber('RESTATE_SERVICE_PORT')
        }
    }

    get s3() {
        return {
            bucket: this.getString('S3_BUCKET'),
            credentials:
                this.settings.get('S3_CREDENTIALS') === 'provider'
                    ? undefined
                    : {
                          accessKeyId: this.getString('S3_ACCESS_KEY'),
                          secretAccessKey: this.getString('S3_SECRET_KEY')
                      },
            endpoint: this.getString('S3_ENDPOINT'),
            forcePathStyle: this.getBoolean('S3_FORCE_PATH_STYLE'),
            region: this.getString('S3_REGION')
        }
    }

    get asset() {
        return {
            uploadExpiresInSec: this.getNumber('ASSET_UPLOAD_EXPIRES_SEC'),
            downloadExpiresInSec: this.getNumber('ASSET_DOWNLOAD_EXPIRES_SEC')
        }
    }

    constructor(
        private readonly settings: ConfigService,
        @Inject(PROJECT_ID_TOKEN) readonly projectId: string
    ) {
        super(settings)
    }
}
