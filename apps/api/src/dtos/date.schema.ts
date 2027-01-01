import { z } from 'zod'

export function dateSchema<T extends Temporal.Instant | Temporal.PlainDate>(
    parse: (value: string) => T
) {
    return z.string().transform((value, context) => {
        try {
            return parse(value)
        } catch {
            context.addIssue({ code: 'custom', message: 'Invalid ISO date or time' })
            return z.NEVER
        }
    })
}
