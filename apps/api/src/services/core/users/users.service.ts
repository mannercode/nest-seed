import { mapDocToDto } from '@mannercode/nest-common'
import { errorMessageOr } from '@mannercode/utils'
import { ConflictException, Injectable, Logger } from '@nestjs/common'
import { UserSchema } from '#dtos'
import {
    CreateUserDto,
    CreateUserSchema,
    UserCredentialsDto,
    UpdateUserDto,
    UpdateUserSchema,
    UserCredentialsSchema
} from './dtos/index.js'
import { UserAuthenticationService } from './internal/index.js'
import { UserErrors } from './errors.js'
import { User } from './models/index.js'
import { type PendingRegistration, type UserPatchDto, UsersRepository } from './users.repository.js'

@Injectable()
export class UsersService {
    private readonly logger = new Logger(UsersService.name)

    constructor(
        private readonly repository: UsersRepository,
        private readonly authenticationService: UserAuthenticationService
    ) {}

    async create(input: CreateUserDto) {
        const user = await this.createAccount(CreateUserSchema.parse(input))
        return this.toDto(user)
    }

    async beginRegistration(input: CreateUserDto, registration: PendingRegistration) {
        const dto = CreateUserSchema.parse(input)
        const pending = await this.repository.findPendingRegistration(dto.email)
        if (!pending) return (await this.createAccount(dto, registration)).id

        if (
            pending.photoAssetId !== registration.photoAssetId ||
            pending.name !== dto.name ||
            !pending.birthDate.equals(dto.birthDate) ||
            !(await this.authenticationService.verifyPassword(dto.password, pending.passwordHash))
        ) {
            throw new ConflictException(UserErrors.EmailAlreadyExists(dto.email))
        }
        return pending.id
    }

    private async createAccount(
        { password, ...fields }: CreateUserDto,
        registration?: PendingRegistration
    ) {
        const passwordHash = await this.authenticationService.hashPassword(password)
        return this.repository.create({ ...fields, passwordHash }, registration)
    }

    async completeRegistration(userId: string) {
        const user = await this.repository.activate(userId)
        return user && this.toDto(user)
    }

    cancelRegistration(userId: string) {
        return this.repository.cancelRegistration(userId)
    }

    expireRegistrations(now: Temporal.Instant) {
        return this.repository.expireRegistrations(now)
    }

    async deleteMany(userIds: string[]): Promise<void> {
        await this.deactivate(userIds)
        await this.revokeSessions(userIds)
    }

    async deactivate(userIds: string[]): Promise<void> {
        await this.repository.deactivate(userIds)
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
        const users = await this.repository.getByIds(userIds)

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
        const patch: UserPatchDto = fields
        if (typeof password === 'string') {
            patch.passwordHash = await this.authenticationService.hashPassword(password)
        }

        const user = await this.repository.update(userId, patch)
        if (patch.passwordHash !== undefined) {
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

    private toDto(user: Omit<User, 'passwordHash'>) {
        return mapDocToDto(user, UserSchema)
    }
}
