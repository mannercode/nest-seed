import { z } from 'zod'

const ownerField = z.string().regex(/\S/)

export const ClaimAssetSchema = z.object({
    owner: z.object({ entityId: ownerField, service: ownerField })
})
export type ClaimAssetDto = z.infer<typeof ClaimAssetSchema>
