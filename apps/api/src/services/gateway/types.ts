import type { Request } from 'express'
import type { UserAuthPayload } from '#core'

export type UserAuthRequest = Request & { user: UserAuthPayload }
export type OptionalUserAuthRequest = Request & { user: UserAuthPayload | null }
