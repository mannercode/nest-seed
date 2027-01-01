import { Auth } from '@mannercode/nest-common'
import { Controller, Get, Req } from '@nestjs/common'
import type { HomeViewDto } from '#dtos'
import { WebHomeViewService } from '#view'
import type { UserAuthRequest } from './types.js'
import { UserAuthGuard } from './guards/index.js'

@Controller('views/web')
@Auth(UserAuthGuard)
export class WebHomeViewHttpController {
    constructor(private readonly webHomeView: WebHomeViewService) {}
    @Get('home')
    async home(@Req() req: UserAuthRequest): Promise<HomeViewDto> {
        return this.webHomeView.getHome(req.user.sub)
    }
}
