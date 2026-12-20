import {
    JwtAuthErrors,
    JwtAuthService,
    InjectJwtAuth,
    PasswordHasher
} from '@mannercode/nest-common'
import { Injectable, UnauthorizedException } from '@nestjs/common'
import type { UserAuthPayload, UserCredentialsDto } from '../dtos/index.js'
import { UsersRepository } from '../users.repository.js'

@Injectable()
export class UserAuthenticationService {
    constructor(
        private readonly repository: UsersRepository,
        @InjectJwtAuth() private readonly jwtAuthService: JwtAuthService
    ) {}

    async authenticate({ email, password }: UserCredentialsDto) {
        const user = await this.repository.findForAuthentication({ email })
        const passwordHash = user?.password

        const isValid = await this.verifyPassword(password, passwordHash)

        return user && isValid ? user : null
    }

    async generateAuthTokens(payload: UserAuthPayload & { authVersion: number }) {
        return this.jwtAuthService.generateAuthTokens(payload)
    }

    async hashPassword(password: string) {
        return PasswordHasher.hash(password)
    }

    async refreshAuthTokens(refreshToken: string) {
        return this.jwtAuthService.refreshAuthTokens(
            refreshToken,
            async (userId, { authVersion }) => {
                const user = await this.repository.find({ id: userId })
                if (typeof authVersion !== 'number' || !user || user.authVersion !== authVersion) {
                    throw new UnauthorizedException(JwtAuthErrors.RefreshTokenInvalid())
                }
            }
        )
    }

    async revokeAllForUser(userId: string): Promise<void> {
        await this.jwtAuthService.revokeAllSessions(userId)
    }

    async revokeSession(refreshToken: string): Promise<void> {
        await this.jwtAuthService.revokeSession(refreshToken)
    }

    async verifyPassword(password: string, passwordHash: string | undefined) {
        return PasswordHasher.verify(password, passwordHash)
    }
}
