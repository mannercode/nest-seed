import { Module } from '@nestjs/common'
import { UsersModule } from '#core'
import { AssetsModule } from '#infrastructure'
import { UserRegistrationService } from './user-registration.service.js'
import {
    UserRegistrationWorkflow,
    UserRegistrationWorkflowClient
} from './user-registration.workflow.js'

@Module({
    imports: [UsersModule, AssetsModule],
    providers: [UserRegistrationService, UserRegistrationWorkflow, UserRegistrationWorkflowClient],
    exports: [UserRegistrationService, UserRegistrationWorkflow]
})
export class UserRegistrationModule {}
