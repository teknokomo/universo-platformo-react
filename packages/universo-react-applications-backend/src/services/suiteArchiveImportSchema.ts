import { z } from 'zod'
import { uuidV7Schema } from '@universo-react/types'

const SHA256_PATTERN = /^[a-f0-9]{64}$/u

export const suiteArchiveImportTargetIdSchema = uuidV7Schema

const applyImportQuerySchema = z
    .object({
        mode: z.literal('apply'),
        sourceApplicationId: uuidV7Schema,
        previewFingerprint: z.string().regex(SHA256_PATTERN),
        confirmImport: z.literal('true'),
        confirmDestructive: z.literal('true').optional()
    })
    .strict()

const inspectImportQuerySchema = z.object({ mode: z.literal('inspect'), sourceApplicationId: uuidV7Schema.optional() }).strict()
const previewImportQuerySchema = z.object({ mode: z.literal('preview'), sourceApplicationId: uuidV7Schema }).strict()
const dryRunImportQuerySchema = z.object({ mode: z.literal('dry-run'), sourceApplicationId: uuidV7Schema }).strict()

export const suiteArchiveImportQuerySchema = z.discriminatedUnion('mode', [
    inspectImportQuerySchema,
    previewImportQuerySchema,
    dryRunImportQuerySchema,
    applyImportQuerySchema
])

export type SuiteArchiveImportQuery = z.infer<typeof suiteArchiveImportQuerySchema>

export interface SuiteArchiveImportBlocker {
    readonly code: string
    readonly message: string
}
