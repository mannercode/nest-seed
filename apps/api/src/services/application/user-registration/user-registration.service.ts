import { ensure } from '@mannercode/nest-common'
import { Injectable, OnModuleDestroy, UnprocessableEntityException } from '@nestjs/common'
import { Cron, CronExpression, SchedulerRegistry } from '@nestjs/schedule'
import { UsersService } from '#core'
import { AssetsService } from '#infrastructure'
import {
    CreateRegistrationPhotoSchema,
    RegisterUserSchema,
    type RegisterUserDto,
    type CreateRegistrationPhotoDto
} from './dtos.js'
import { RegistrationErrors } from './errors.js'
import { RegistrationTransactionRepository } from './registration-transaction.repository.js'

const ASSET_DELETION_JOB = 'registration.processAssetDeletions'

@Injectable()
export class UserRegistrationService implements OnModuleDestroy {
    constructor(
        private readonly users: UsersService,
        private readonly assets: AssetsService,
        private readonly transaction: RegistrationTransactionRepository,
        private readonly scheduler: SchedulerRegistry
    ) {}

    async createPhotoUpload(input: CreateRegistrationPhotoDto) {
        return this.assets.create(CreateRegistrationPhotoSchema.parse(input))
    }

    async register(input: RegisterUserDto) {
        const { photoAssetId, ...user } = RegisterUserSchema.parse(input)
        if (!photoAssetId) return this.users.create(user)
        if (!(await this.assets.isUploadComplete(photoAssetId))) {
            throw new UnprocessableEntityException(RegistrationErrors.PhotoIncomplete(photoAssetId))
        }

        // 다른 가입 요청이나 만료 정리 작업도 같은 사진을 수정할 수 있다.
        // 계정과 사진 소유권을 한 트랜잭션에 저장한다.
        return this.transaction.withTransaction(async (transaction) => {
            const created = await this.users.create(user, photoAssetId, transaction)
            await this.assets.claim(
                photoAssetId,
                { owner: { service: 'users', entityId: created.id } },
                transaction
            )
            return created
        })
    }

    async deleteUser(userId: string) {
        const { photoAssetId } = ensure((await this.users.getMany([userId]))[0])
        if (!photoAssetId) return this.users.deleteMany([userId])

        // 커밋 후 파일을 지우기 전에 중단돼도 정기 작업이 삭제 요청을 처리한다.
        const deletePhoto = await this.transaction.withTransaction(async (transaction) => {
            const remove = await this.assets.requestDeletion([photoAssetId], transaction)
            await this.users.deleteMany([userId], transaction)
            return remove
        })
        // Redis 세션 회수가 실패해도 응답 전에 사진 삭제를 시도한다.
        await using cleanup = new AsyncDisposableStack()
        cleanup.defer(deletePhoto)
        await this.users.revokeSessions([userId])
    }

    @Cron(CronExpression.EVERY_10_MINUTES, { name: ASSET_DELETION_JOB, waitForCompletion: true })
    async processAssetDeletions() {
        await this.assets.processDeletions()
    }

    onModuleDestroy() {
        // 스케줄러의 종료 훅은 저장소 연결이 닫힌 뒤 실행된다.
        return this.scheduler.getCronJobs().get(ASSET_DELETION_JOB)?.stop()
    }
}
