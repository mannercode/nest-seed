import { BadRequestException } from '@nestjs/common'
import { z } from 'zod'

export const PaginationErrors = {
    DirectionInvalid: () => ({
        code: 'ERR_PAGINATION_ORDERBY_DIRECTION_INVALID',
        message: 'Invalid direction. It should be either "asc" or "desc".'
    }),
    FormatInvalid: () => ({
        code: 'ERR_PAGINATION_ORDERBY_FORMAT_INVALID',
        message: "Invalid orderby format. It should be 'name:direction'"
    })
}

export const OrderDirection = { Asc: 'asc', Desc: 'desc' } as const

export type OrderDirection = (typeof OrderDirection)[keyof typeof OrderDirection]

export class OrderBy {
    direction: OrderDirection

    name: string
}

const OrderBySchema = z.object({ direction: z.enum(OrderDirection), name: z.string().min(1) })
const PositiveIntegerSchema = z.coerce.number().int().positive().nullable().optional()

function parseOrderBy(value: unknown): OrderBy {
    let orderBy = value
    if (typeof value === 'string') {
        const parts = value.split(':').map((part) => part.trim())
        const [name, direction] = parts
        if (parts.length !== 2 || !name || !direction) {
            throw new BadRequestException(PaginationErrors.FormatInvalid())
        }
        orderBy = { name, direction }
    }

    const result = OrderBySchema.safeParse(orderBy)
    if (result.success) return result.data

    throw new BadRequestException(
        typeof value === 'string'
            ? PaginationErrors.DirectionInvalid()
            : PaginationErrors.FormatInvalid()
    )
}

export const PaginationSchema = z.strictObject({
    orderby: z.transform(parseOrderBy).nullish(),
    page: PositiveIntegerSchema,
    size: PositiveIntegerSchema
})

export type PaginationDto = z.infer<typeof PaginationSchema>

export const paginationResultSchema = <Item extends z.ZodType>(item: Item) =>
    z.object({ items: z.array(item), page: z.number(), size: z.number(), total: z.number() })

export type PaginationResult<E> = z.infer<ReturnType<typeof paginationResultSchema<z.ZodType<E>>>>
