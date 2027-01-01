import { parseIsoDate } from '@mannercode/utils'
import { z } from 'zod'
import { dateSchema } from './date.schema.ts'

/** 공백을 포함한 유니코드 코드 포인트 수 */
export const PASSWORD_LENGTH = { min: 15, max: 128 } as const

export const REGISTRATION_PHOTO = {
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxSizeMiB: 5
} as const

export const UserSchema = z.strictObject({
    birthDate: z.union([z.instanceof(Temporal.PlainDate), dateSchema(parseIsoDate)]),
    email: z.string(),
    id: z.string(),
    name: z.string(),
    photoAssetId: z.string().nullable()
})

export type UserDto = z.infer<typeof UserSchema>
