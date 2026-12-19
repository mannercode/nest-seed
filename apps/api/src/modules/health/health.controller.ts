import { Public } from '@mannercode/nest-common'
import { Controller, Get } from '@nestjs/common'
import { HealthService } from './health.service.js'

@Controller('health')
export class HealthController {
    constructor(private readonly service: HealthService) {}

    @Get()
    @Public()
    health() {
        return this.service.check('all')
    }

    @Get('live')
    @Public()
    live() {
        return { status: 'ok' }
    }

    @Get('ready')
    @Public()
    ready() {
        return this.service.check('ready')
    }
}
