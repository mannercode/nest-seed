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

function parseOrderBy(value: unknown): null | OrderBy | undefined {
    if (value === undefined || value === null) {
        return value
    }

    if (typeof value === 'object') {
        // 객체로 전달된 정렬 조건도 필드 이름과 방향을 검증한다.
        const { direction, name } = value as Partial<OrderBy>
        if (
            Array.isArray(value) ||
            typeof name !== 'string' ||
            name.length === 0 ||
            !Object.values(OrderDirection).includes(direction as OrderDirection)
        ) {
            throw new BadRequestException(PaginationErrors.FormatInvalid())
        }
        return { direction: direction as OrderDirection, name }
    }

    if (typeof value !== 'string') {
        throw new BadRequestException(PaginationErrors.FormatInvalid())
    }

    const parts = value.split(':').map((part) => part.trim())

    if (parts.length !== 2) {
        throw new BadRequestException(PaginationErrors.FormatInvalid())
    }

    const [name, direction] = parts

    if (!name || !direction) {
        throw new BadRequestException(PaginationErrors.FormatInvalid())
    }

    const parsedDirection = direction as OrderDirection
    if (!Object.values(OrderDirection).includes(parsedDirection)) {
        throw new BadRequestException(PaginationErrors.DirectionInvalid())
    }

    return { direction: parsedDirection, name }
}

const OrderBySchema = z.object({ direction: z.enum(OrderDirection), name: z.string() })
const PositiveIntegerSchema = z.coerce.number().int().positive().nullable().optional()

export const PaginationSchema = z.strictObject({
    orderby: z.preprocess(parseOrderBy, OrderBySchema.nullable().optional()),
    page: PositiveIntegerSchema,
    size: PositiveIntegerSchema
})

export type PaginationDto = z.infer<typeof PaginationSchema>

export const paginationResultSchema = <Item extends z.ZodType>(item: Item) =>
    z.object({ items: z.array(item), page: z.number(), size: z.number(), total: z.number() })

export type PaginationResult<E> = z.infer<ReturnType<typeof paginationResultSchema<z.ZodType<E>>>>
