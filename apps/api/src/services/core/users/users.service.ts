import { mapDocToDto, type TransactionContext } from '@mannercode/nest-common'
import { errorMessageOr } from '@mannercode/utils'
import { Injectable, Logger } from '@nestjs/common'
import {
    CreateUserDto,
    CreateUserSchema,
    UserCredentialsDto,
    UpdateUserDto,
    UpdateUserSchema,
    UserCredentialsSchema,
    UserSchema
} from './dtos/index.js'
import { UserAuthenticationService } from './internal/index.js'
import { User } from './models/index.js'
import { UsersRepository } from './users.repository.js'

@Injectable()
export class UsersService {
    private readonly logger = new Logger(UsersService.name)

    constructor(
        private readonly repository: UsersRepository,
        private readonly authenticationService: UserAuthenticationService
    ) {}

    async create(
        createDto: CreateUserDto,
        photoAssetId: string | null = null,
        transaction?: TransactionContext
    ) {
        createDto = CreateUserSchema.parse(createDto)
        const passwordHash = await this.authenticationService.hashPassword(createDto.password)

        const user = await this.repository.create(
            { ...createDto, password: passwordHash },
            photoAssetId,
            transaction
        )
        return this.toDto(user)
    }

    /** 트랜잭션을 사용하면 호출자가 커밋한 뒤 revokeSessions를 실행한다. */
    async deleteMany(userIds: string[], transaction?: TransactionContext): Promise<void> {
        await this.repository.deleteMany({ ids: userIds, transaction })
        if (!transaction) await this.revokeSessions(userIds)
    }

    async revokeSessions(userIds: string[]): Promise<void> {
        await Promise.all(userIds.map((id) => this.authenticationService.revokeAllForUser(id)))
    }

    async login(credentials: UserCredentialsDto) {
        credentials = UserCredentialsSchema.parse(credentials)
        const user = await this.authenticationService.authenticate(credentials)
        if (!user) return null

        const tokens = await this.authenticationService.generateAuthTokens({
            authVersion: user.authVersion,
            email: user.email,
            sub: user.id
        })
        return { tokens, user: this.toDto(user) }
    }

    async getMany(userIds: string[]) {
        const users = await this.repository.getMany({ ids: userIds })

        return users.map((user) => this.toDto(user))
    }

    async refreshAuthTokens(refreshToken: string) {
        return this.authenticationService.refreshAuthTokens(refreshToken)
    }

    async revokeSession(refreshToken: string): Promise<void> {
        await this.authenticationService.revokeSession(refreshToken)
    }

    async update(userId: string, updateDto: UpdateUserDto) {
        const { password, ...fields } = UpdateUserSchema.parse(updateDto)
        const patch: UpdateUserDto = fields
        if (typeof password === 'string') {
            const passwordHash = await this.authenticationService.hashPassword(password)
            patch.password = passwordHash
        }

        const user = await this.repository.update(userId, patch)
        if (patch.password !== undefined) {
            // 비밀번호와 함께 저장한 authVersion으로 이후 갱신을 차단한다.
            try {
                await this.authenticationService.revokeAllForUser(userId)
            } catch (error) {
                this.logger.warn('Failed to clear sessions after password change', {
                    userId,
                    reason: errorMessageOr(error, 'Unknown session cleanup error')
                })
            }
        }
        return this.toDto(user)
    }

    private toDto(user: Omit<User, 'password'>) {
        return mapDocToDto(user, UserSchema)
    }
}
