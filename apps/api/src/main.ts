import { AppConfigService } from '#config'
import { bootstrap } from './bootstrap.js'

const { RESTATE_DEPLOYMENT_URI } = AppConfigService.deploymentSchema.parse(process.env)
await bootstrap(RESTATE_DEPLOYMENT_URI)
