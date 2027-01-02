import { defineWorkflow, RestateWorkflowClient } from '@mannercode/nest-common'
import {
    ConflictException,
    HttpException,
    Injectable,
    InternalServerErrorException,
    Logger,
    NotFoundException
} from '@nestjs/common'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { AppConfigService } from '#config'
import { UsersService } from '#core'
import { AssetsService } from '#infrastructure'

const InputSchema = z.strictObject({
    action: z.enum(['claim', 'withdraw']),
    userId: z.string(),
    photoAssetId: z.string()
})
type Input = z.infer<typeof InputSchema>

const ClaimFailureSchema = z.object({
    status: z.literal([404, 409]),
    response: z.looseObject({ code: z.string(), message: z.string() })
})
const ResultSchema = z.union([z.literal(['completed', 'failed']), ClaimFailureSchema])
type Result = z.infer<typeof ResultSchema>

@Injectable()
export class UserRegistrationWorkflow {
    private readonly logger = new Logger(UserRegistrationWorkflow.name)
    readonly definition

    constructor(
        users: UsersService,
        private readonly assets: AssetsService,
        config: AppConfigService
    ) {
        this.definition = defineWorkflow<Input, Result>({
            name: 'UserRegistration-' + config.projectId,
            input: InputSchema,
            run: async (ctx, { action, userId, photoAssetId }) => {
                if (action === 'claim') {
                    const result = await ctx.run(
                        'claim photo',
                        () => this.claimPhoto(userId, photoAssetId),
                        {}
                    )
                    if (typeof result === 'object') {
                        await ctx.run(
                            'cancel registration',
                            () => users.cancelRegistration(userId),
                            {}
                        )
                    }
                    return result
                }

                await ctx.run('deactivate account', () => users.deactivate([userId]), {})
                const revoked = await ctx.run(
                    'revoke sessions',
                    () => this.cleanup(() => users.revokeSessions([userId])),
                    {}
                )
                const deleted = await ctx.run(
                    'delete photo',
                    async () => {
                        // 삭제 요청의 저장은 반드시 성공해야 정기 작업이 남은 파일을 처리할 수 있다.
                        const remove = await assets.requestDeletion([photoAssetId])
                        return this.cleanup(remove)
                    },
                    {}
                )
                return revoked && deleted ? 'completed' : 'failed'
            },
            options: {
                abortTimeout: 5000,
                inactivityTimeout: 65000,
                workflowRetention: 24 * 60 * 60 * 1000
            }
        })
    }

    private async claimPhoto(userId: string, photoAssetId: string): Promise<Result> {
        try {
            await this.assets.claim(photoAssetId, { owner: { service: 'users', entityId: userId } })
            return 'completed'
        } catch (error) {
            if (error instanceof NotFoundException || error instanceof ConflictException) {
                return ClaimFailureSchema.parse({
                    status: error.getStatus(),
                    response: error.getResponse()
                })
            }
            // 쓰기 결과가 불분명하면 대기 계정을 보존한다. 같은 사용자의 재신청만 허용한다.
            this.logger.error('Photo claim interrupted', error)
            return 'failed'
        }
    }

    private async cleanup(operation: () => Promise<void>) {
        try {
            await operation()
            return true
        } catch (error) {
            this.logger.error('Account cleanup failed', error)
            return false
        }
    }
}

@Injectable()
export class UserRegistrationWorkflowClient extends RestateWorkflowClient<Input, Result> {
    constructor(workflow: UserRegistrationWorkflow, config: AppConfigService) {
        super(workflow.definition, config.restate.ingressUrl, ResultSchema)
    }

    async run(input: Input) {
        // 가입 재신청은 같은 소유자로 다시 시도한다. 탈퇴는 계정당 한 번만 실행한다.
        const workflowId = input.action === 'claim' ? randomUUID() : `withdraw-${input.userId}`
        const submission = await this.submit(input, workflowId)
        const result = await this.waitForCompletion(submission)
        if (result === 'completed') return
        if (result === 'failed') throw new InternalServerErrorException()
        throw new HttpException(result.response, result.status)
    }
}
