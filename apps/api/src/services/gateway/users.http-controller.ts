import type { AuthTokens, PhotoUpload } from '@mannercode/contracts'
import { Auth, OptionalAuth, Public } from '@mannercode/nest-common'
import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Ip,
    Patch,
    Post,
    Req,
    UnauthorizedException
} from '@nestjs/common'
import {
    RefreshTokenBodySchema,
    type RefreshTokenBodyDto,
    type UpdateUserDto,
    type UserCredentialsDto,
    UpdateUserSchema,
    UserCredentialsSchema,
    UsersService
} from '#core'
import {
    UserRegistrationService,
    RegisterUserSchema,
    CreateRegistrationPhotoSchema,
    type RegisterUserDto,
    type CreateRegistrationPhotoDto
} from '#application'
import type { OptionalUserAuthRequest, UserAuthRequest } from './types.js'
import { AuthErrors } from './errors.js'
import { UserAuthGuard } from './guards/index.js'
import { LoginRateLimiterService } from './login-rate-limiter.service.js'

@Controller('users')
@Auth(UserAuthGuard)
export class UsersHttpController {
    constructor(
        private readonly usersService: UsersService,
        private readonly registration: UserRegistrationService,
        private readonly loginRateLimiter: LoginRateLimiterService
    ) {}

    @Post()
    @Public()
    async create(@Body({ schema: RegisterUserSchema }) createDto: RegisterUserDto) {
        return this.registration.register(createDto)
    }

    @Post('photo-upload')
    @Public()
    async createPhotoUpload(
        @Body({ schema: CreateRegistrationPhotoSchema }) input: CreateRegistrationPhotoDto
    ): Promise<PhotoUpload<Temporal.Instant>> {
        return this.registration.createPhotoUpload(input)
    }

    @Delete('me')
    @HttpCode(HttpStatus.NO_CONTENT)
    async deleteMe(@Req() req: UserAuthRequest) {
        await this.registration.deleteUser(req.user.sub)
    }

    @HttpCode(HttpStatus.OK)
    @Post('login')
    @Public()
    async login(
        @Body({ schema: UserCredentialsSchema }) body: UserCredentialsDto,
        @Ip() ip: string
    ): Promise<AuthTokens> {
        await this.loginRateLimiter.assertAllowed(ip)

        const result = await this.usersService.login(body)
        if (!result) {
            await this.loginRateLimiter.recordFailure(ip)
            throw new UnauthorizedException(AuthErrors.Unauthorized())
        }

        return result.tokens
    }

    @HttpCode(HttpStatus.OK)
    @Post('refresh')
    @Public()
    async refreshToken(
        @Body({ schema: RefreshTokenBodySchema }) body: RefreshTokenBodyDto
    ): Promise<AuthTokens> {
        return this.usersService.refreshAuthTokens(body.refreshToken)
    }

    @HttpCode(HttpStatus.NO_CONTENT)
    @Post('logout')
    @Public()
    async logout(@Body({ schema: RefreshTokenBodySchema }) body: RefreshTokenBodyDto) {
        await this.usersService.revokeRefreshToken(body.refreshToken)
    }

    @Get('viewer')
    @OptionalAuth(UserAuthGuard)
    getViewer(@Req() req: OptionalUserAuthRequest) {
        return { userId: req.user?.sub ?? null }
    }

    @Get('me')
    async getMe(@Req() req: UserAuthRequest) {
        const [user] = await this.usersService.getMany([req.user.sub])
        return user
    }

    @Patch('me')
    async updateMe(
        @Req() req: UserAuthRequest,
        @Body({ schema: UpdateUserSchema }) updateDto: UpdateUserDto
    ) {
        return this.usersService.update(req.user.sub, updateDto)
    }
}
