import { z } from 'zod'
import { UserSchema } from './user.dto.ts'

export const HomeViewSchema = z.strictObject({ user: UserSchema, photoUrl: z.string().nullable() })

export type HomeViewDto = z.infer<typeof HomeViewSchema>
