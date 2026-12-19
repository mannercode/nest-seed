import { type CanActivate, Controller, Get, Injectable, Param, UseGuards } from '@nestjs/common'
import { createHttpTestContext, HttpTestClient } from '#testing'

export type TestContextFixture = { httpClient: HttpTestClient; teardown: () => Promise<void> }

@Injectable()
class SampleService {
    getMessage() {
        return 'original'
    }
}

@Injectable()
class MessageGuard implements CanActivate {
    canActivate() {
        return false
    }
}

@Injectable()
class PrivateGuard extends MessageGuard {}

@Controller()
class SampleController {
    constructor(private readonly sampleService: SampleService) {}

    @Get('message/:arg')
    @UseGuards(MessageGuard)
    getHttpMessage(@Param('arg') arg: string) {
        return { received: arg, message: this.sampleService.getMessage() }
    }

    @Get('private')
    @UseGuards(PrivateGuard)
    getPrivateMessage() {
        return { private: true }
    }
}

export async function createTestContextFixture(): Promise<TestContextFixture> {
    const { httpClient, close } = await createHttpTestContext({
        controllers: [SampleController],
        ignoreGuards: [MessageGuard],
        overrideProviders: [{ original: SampleService, replacement: { getMessage: () => 'mock' } }],
        providers: [SampleService]
    })

    return { httpClient, teardown: close }
}
