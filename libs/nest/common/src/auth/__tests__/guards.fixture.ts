import { createHttpTestContext, HttpTestClient } from '@mannercode/nest-testing'
import {
    Controller,
    Get,
    Injectable,
    Req,
    ServiceUnavailableException,
    UseGuards
} from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import {
    Auth,
    AuthGuard,
    JwtVerifier,
    JwtVerifierModule,
    OptionalAuth,
    Public,
    RequireExplicitAuthGuard
} from '#common/auth'

const TEST_SECRET = 'test-secret'

@Injectable()
export class BearerOnlyGuard extends AuthGuard {
    constructor(jwtVerifier: JwtVerifier, reflector: Reflector) {
        super(jwtVerifier, reflector, {
            bearer: {
                secret: TEST_SECRET,
                validate: async (payload) => (payload as { userId?: string }).userId === 'user-1'
            }
        })
    }
}

@Injectable()
class OptionalBearerGuard extends AuthGuard {
    constructor(jwtVerifier: JwtVerifier, reflector: Reflector) {
        super(jwtVerifier, reflector, { bearer: { secret: TEST_SECRET }, optional: true })
    }
}

@Controller('bearer')
@UseGuards(BearerOnlyGuard)
class BearerController {
    @Get('protected')
    getProtected(@Req() request: { user: unknown }) {
        return { user: request.user }
    }

    @Public()
    @Get('public')
    getPublic() {
        return { message: 'public' }
    }

    @OptionalAuth()
    @Get('optional-route')
    getOptionalRoute(@Req() request: { user: unknown }) {
        return { user: request.user }
    }
}

@Controller('optional')
@UseGuards(OptionalBearerGuard)
class OptionalController {
    @Get('')
    getOptional(@Req() request: { user: unknown }) {
        return { user: request.user }
    }

    @Public()
    @Get('public')
    getPublicOptional() {
        return { message: 'public optional' }
    }
}

@Injectable()
class AdminGuard extends AuthGuard {
    constructor(jwtVerifier: JwtVerifier, reflector: Reflector) {
        super(jwtVerifier, reflector, {
            bearer: {
                secret: TEST_SECRET,
                validate: async (payload) => {
                    const { adminId } = payload as { adminId?: string }
                    if (adminId === 'unavailable') throw new ServiceUnavailableException()
                    return adminId === 'admin-1'
                }
            }
        })
    }
}

@Controller()
@Auth(BearerOnlyGuard, AdminGuard)
class AuthPolicyController {
    @Get('required')
    required(@Req() request: { user: unknown }) {
        return { user: request.user }
    }

    @Get('optional')
    @OptionalAuth(AdminGuard, BearerOnlyGuard)
    optional(@Req() request: { user: unknown }) {
        return { user: request.user }
    }

    @Get('public')
    @Public()
    publicRoute() {
        return { message: 'public' }
    }
}

@Controller()
@OptionalAuth(BearerOnlyGuard)
class OptionalPolicyController {
    @Get('override-optional')
    @Auth(BearerOnlyGuard)
    required() {}
}

@Controller()
@Public()
class PublicPolicyController {
    @Get('override-public')
    @Auth(OptionalBearerGuard)
    required() {}
}

@Controller()
class MissingPolicyController {
    @Get('undeclared')
    undeclared() {}

    @Get('no-guards')
    @OptionalAuth()
    noGuards() {}
}

const guardModules = {
    local: {
        controllers: [BearerController, OptionalController],
        providers: [BearerOnlyGuard, OptionalBearerGuard]
    },
    global: {
        controllers: [
            AuthPolicyController,
            OptionalPolicyController,
            PublicPolicyController,
            MissingPolicyController
        ],
        providers: [
            BearerOnlyGuard,
            OptionalBearerGuard,
            AdminGuard,
            { provide: APP_GUARD, useClass: RequireExplicitAuthGuard }
        ]
    }
}

export type GuardsFixture = {
    httpClient: HttpTestClient
    jwtService: JwtService
    teardown: () => Promise<void>
}

export async function createGuardsFixture(
    mode: 'local' | 'global' = 'local'
): Promise<GuardsFixture> {
    const signingModule = JwtModule.register({ secret: TEST_SECRET })
    const testContext = await createHttpTestContext({
        ...guardModules[mode],
        imports: [signingModule, JwtVerifierModule]
    })

    const jwtService = testContext.module.select(signingModule).get(JwtService, { strict: true })

    return { httpClient: testContext.httpClient, jwtService, teardown: testContext.close }
}
