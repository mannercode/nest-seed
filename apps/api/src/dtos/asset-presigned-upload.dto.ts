import { parseUtcInstant } from '@mannercode/utils'
import { z } from 'zod'
import { dateSchema } from './date.schema.ts'

export const AssetPresignedUploadSchema = z.strictObject({
    assetId: z.string(),
    /** S3 업로드 기한과 자산 소유자 등록 기한 중 이른 시각. 발급 후 설정을 바꿔도 두 기한은 유지된다. */
    expiresAt: dateSchema(parseUtcInstant),
    fields: z.record(z.string(), z.string()),
    method: z.literal('POST'),
    url: z.string()
})

export type AssetPresignedUploadDto = z.infer<typeof AssetPresignedUploadSchema>
