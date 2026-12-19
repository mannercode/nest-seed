import { AppConfigService } from '#config'
import { bootstrap } from './bootstrap.js'

await bootstrap(AppConfigService.deploymentSchema.parse(process.env))
