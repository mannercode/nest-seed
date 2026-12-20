import { ConfigService } from '@nestjs/config'
import { AppConfigService } from '#config'

describe('AppConfigService.schema', () => {
    const portSchema = AppConfigService.schema.shape.API_PORT

    it.each([3000, '3000', ' +3.00e+03 ', '.30E4'])(
        'API_PORT가 %j이면 숫자 3000을 반환한다',
        (value) => {
            expect(portSchema.parse(value)).toBe(3000)
        }
    )

    it.each(['', '0x10'])('API_PORT가 %j이면 검증에 실패한다', (value) => {
        expect(portSchema.safeParse(value).success).toBe(false)
    })

    it.each(['development', 'production'])('NODE_ENV로 %s을 허용한다', (env) => {
        expect(AppConfigService.schema.shape.NODE_ENV.parse(env)).toBe(env)
    })

    describe('HTTP_REQUEST_PAYLOAD_LIMIT', () => {
        const schema = AppConfigService.schema.shape.HTTP_REQUEST_PAYLOAD_LIMIT

        it.each(['1.5mb', '1572864'])('%s를 그대로 전달한다', (limit) => {
            expect(schema.parse(limit)).toBe(limit)
        })

        it('값이 비어 있으면 검증에 실패한다', () => {
            expect(schema.safeParse('').success).toBe(false)
        })
    })

    describe('필수 환경 변수 ASSET_UPLOAD_EXPIRES_SEC가 없으면', () => {
        let input: Record<string, unknown>
        beforeEach(() => {
            input = {}
        })
        it('검증에 실패한다', () => {
            const schema = AppConfigService.schema.pick({ ASSET_UPLOAD_EXPIRES_SEC: true })

            expect(schema.safeParse(input).success).toBe(false)
        })
    })

    describe('S3_FORCE_PATH_STYLE', () => {
        const schema = AppConfigService.schema.pick({ S3_FORCE_PATH_STYLE: true })

        describe.each([
            { condition: '소문자 false이면', value: 'false' },
            { condition: '공백을 포함한 대문자 FALSE이면', value: ' FALSE ' }
        ])('$condition', ({ value }) => {
            let input: unknown
            beforeEach(() => {
                input = { S3_FORCE_PATH_STYLE: value }
            })
            it('false로 변환한다', () => {
                expect(schema.parse(input)).toEqual({ S3_FORCE_PATH_STYLE: false })
            })
        })

        describe('값이 true·false가 아닌 문자열이면', () => {
            let input: unknown
            beforeEach(() => {
                input = { S3_FORCE_PATH_STYLE: 'yes' }
            })
            it('검증에 실패한다', () => {
                expect(schema.safeParse(input).success).toBe(false)
            })
        })
    })
})

describe('AppConfigService.deploymentSchema', () => {
    it('배포 도구가 등록하면 API에 워크플로 주소를 요구하지 않는다', () => {
        const input = { RESTATE_REGISTRATION: 'external' }
        expect(AppConfigService.deploymentSchema.parse(input)).toEqual(input)
    })

    it('등록 방식이 잘못되면 주소가 있어도 검증에 실패한다', () => {
        const input = { RESTATE_REGISTRATION: 'typo', RESTATE_DEPLOYMENT_URI: 'http://worker:9080' }
        expect(AppConfigService.deploymentSchema.safeParse(input).success).toBe(false)
    })

    describe.each([
        { condition: '없으면', uri: undefined },
        { condition: 'FTP 주소이면', uri: 'ftp://worker:9080' },
        { condition: '프로토콜이 https로 끝나기만 하면', uri: 'xhttps://worker:9080' },
        { condition: '프로토콜이 https로 시작하기만 하면', uri: 'httpsx://worker:9080' }
    ])('RESTATE_DEPLOYMENT_URI가 $condition', ({ uri }) => {
        it('오류 메시지에 변수 이름을 포함한다', () => {
            expect(() =>
                AppConfigService.deploymentSchema.parse({ RESTATE_DEPLOYMENT_URI: uri })
            ).toThrow('RESTATE_DEPLOYMENT_URI')
        })
    })
})

describe('AppConfigService.mongo', () => {
    let config: AppConfigService

    beforeEach(() => {
        const values = { MONGO_DATABASE: 'test-database', MONGO_URI: 'mongodb://mongo.test' }
        const configService = { get: (key: keyof typeof values) => values[key] } as ConfigService

        config = new AppConfigService(configService, 'test-project')
    })

    it('MongoDB 접속 주소와 데이터베이스 이름을 반환한다', () => {
        expect(config.mongo).toEqual({ dbName: 'test-database', uri: 'mongodb://mongo.test' })
    })
})

describe('AppConfigService.log', () => {
    describe('생성자에 넘긴 프로젝트 ID가 환경 변수 PROJECT_ID와 다르면', () => {
        const config = new AppConfigService(
            new ConfigService({ PROJECT_ID: 'raw', NODE_ENV: 'test', LOG_CONSOLE_LEVEL: 'silent' }),
            'injected'
        )
        it('로그 서비스 이름으로 주입된 프로젝트 ID를 반환한다', () => {
            expect(config.log.serviceName).toBe('injected')
        })
    })
})

describe('운영 인프라 연결 설정', () => {
    it('HTTP와 Restate의 포트 및 요청 본문 제한을 각 서버 설정에 반영한다', () => {
        const values = AppConfigService.schema.parse({
            ...process.env,
            API_PORT: '8100',
            HTTP_REQUEST_PAYLOAD_LIMIT: '2mb',
            RESTATE_ADMIN_URL: 'https://admin.example.com',
            RESTATE_SERVICE_PORT: '9200'
        })
        const config = new AppConfigService(new ConfigService(values), 'test')
        expect(config.http).toEqual({ port: 8100, requestPayloadLimit: '2mb' })
        expect(config.restate).toMatchObject({
            adminUrl: 'https://admin.example.com',
            servicePort: 9200
        })
    })

    it('Redis 클러스터의 세 노드에 각 호스트와 짝이 맞는 포트를 전달한다', () => {
        const values = AppConfigService.schema.parse({
            ...process.env,
            REDIS_HOST1: 'redis-a',
            REDIS_PORT1: '7101',
            REDIS_HOST2: 'redis-b',
            REDIS_PORT2: '7102',
            REDIS_HOST3: 'redis-c',
            REDIS_PORT3: '7103'
        })
        const config = new AppConfigService(new ConfigService(values), 'test')
        expect(config.redis.nodes).toEqual([
            { host: 'redis-a', port: 7101 },
            { host: 'redis-b', port: 7102 },
            { host: 'redis-c', port: 7103 }
        ])
    })

    it.each([
        { secured: 'Redis', redisTls: 'true', natsTls: 'false' },
        { secured: 'NATS', redisTls: 'false', natsTls: 'true' }
    ])(
        '$secured 연결에만 TLS를 적용하고 각 서버의 인증 정보를 유지한다',
        ({ redisTls, natsTls }) => {
            const values = AppConfigService.schema.parse({
                ...process.env,
                REDIS_TLS: redisTls,
                REDIS_PASSWORD: 'redis-password',
                REDIS_USERNAME: 'seed',
                NATS_TLS: natsTls,
                NATS_TOKEN: 'nats-token',
                NATS_STREAM_REPLICAS: '3'
            })
            const config = new AppConfigService(new ConfigService(values), 'test')
            expect(config.redis.security).toStrictEqual({
                tls: redisTls === 'true' ? {} : undefined,
                username: 'seed',
                password: 'redis-password'
            })
            expect(config.nats.tls).toStrictEqual(natsTls === 'true' ? {} : undefined)
            expect(config.nats.token).toBe('nats-token')
            expect(config.streamReplicas).toBe(3)
        }
    )
})
