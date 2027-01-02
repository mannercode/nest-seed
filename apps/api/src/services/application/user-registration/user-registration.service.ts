import { DateUtil, ensure } from '@mannercode/nest-common'
import {
    ConflictException,
    Injectable,
    NotFoundException,
    OnModuleDestroy,
    UnprocessableEntityException
} from '@nestjs/common'
import { Cron, CronExpression, SchedulerRegistry } from '@nestjs/schedule'
import { UserErrors, UsersService } from '#core'
import { AssetErrors, AssetsService } from '#infrastructure'
import {
    CreateRegistrationPhotoSchema,
    RegisterUserSchema,
    type RegisterUserDto,
    type CreateRegistrationPhotoDto
} from './dtos.js'
import { RegistrationErrors } from './errors.js'
import { UserRegistrationWorkflowClient } from './user-registration.workflow.js'

const ASSET_DELETION_JOB = 'registration.processAssetDeletions'

@Injectable()
export class UserRegistrationService implements OnModuleDestroy {
    constructor(
        private readonly users: UsersService,
        private readonly assets: AssetsService,
        private readonly workflow: UserRegistrationWorkflowClient,
        private readonly scheduler: SchedulerRegistry
    ) {}

    async createPhotoUpload(input: CreateRegistrationPhotoDto) {
        return this.assets.create(CreateRegistrationPhotoSchema.parse(input))
    }

    async register(input: RegisterUserDto) {
        const { photoAssetId, ...user } = RegisterUserSchema.parse(input)
        if (!photoAssetId) return this.users.create(user)
        const upload = await this.assets.findCompletedUpload(photoAssetId)
        if (!upload) {
            throw new UnprocessableEntityException(RegistrationErrors.PhotoIncomplete(photoAssetId))
        }

        const userId = await this.users.beginRegistration(user, {
            photoAssetId: upload.id,
            expiresAt: upload.claimExpiresAt
        })
        await this.workflow.run({ action: 'claim', userId, photoAssetId: upload.id })

        // 응답이 끊겨도 워크플로가 계정을 활성화하지 않는다. 같은 가입 요청으로만 완료한다.
        const created = await this.users.completeRegistration(userId)
        if (created) return created
        if (!DateUtil.isBefore(DateUtil.now(), upload.claimExpiresAt)) {
            throw new NotFoundException(AssetErrors.ClaimExpired(upload.id, upload.claimExpiresAt))
        }
        throw new ConflictException(UserErrors.EmailAlreadyExists(user.email))
    }

    async deleteUser(userId: string) {
        const { photoAssetId } = ensure((await this.users.getMany([userId]))[0])
        if (!photoAssetId) return this.users.deleteMany([userId])
        await this.workflow.run({ action: 'withdraw', userId, photoAssetId })
    }

    @Cron(CronExpression.EVERY_10_MINUTES, { name: ASSET_DELETION_JOB, waitForCompletion: true })
    async processAssetDeletions() {
        const now = DateUtil.now()
        const expired = await this.users.expireRegistrations(now)
        for (const { id, photoAssetId } of expired) {
            await this.assets.abandonExpiredClaim(
                ensure(photoAssetId),
                { service: 'users', entityId: id },
                now
            )
            await this.users.cancelRegistration(id)
        }
        await this.assets.processDeletions()
    }

    onModuleDestroy() {
        // 스케줄러의 종료 훅은 저장소 연결이 닫힌 뒤 실행된다.
        return this.scheduler.getCronJobs().get(ASSET_DELETION_JOB)?.stop()
    }
}
