import { PASSWORD_LENGTH } from '@mannercode/contracts'
import { PlainDateFromInputSchema } from '@mannercode/nest-common'
import { z } from 'zod'

export const CreateUserSchema = z.strictObject({
    birthDate: PlainDateFromInputSchema,
    email: z.string().trim().toLowerCase().pipe(z.email()),
    name: z.string().min(1),
    password: z.string().refine((value) => {
        const length = [...value].length
        return PASSWORD_LENGTH.min <= length && length <= PASSWORD_LENGTH.max
    }, `Password must contain ${PASSWORD_LENGTH.min} to ${PASSWORD_LENGTH.max} Unicode code points.`)
})

export type CreateUserDto = z.infer<typeof CreateUserSchema>
