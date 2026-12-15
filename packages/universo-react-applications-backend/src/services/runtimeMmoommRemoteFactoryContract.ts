import { uuidV7Schema } from '@universo-react/types'
import { z } from 'zod'
import type { MmoommRuntimeCommandName } from './runtimeMmoommCommandTypes'
import type { PlainRecord } from './runtimeMmoommCommandSupport'

const identifierSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)
const quantitySchema = z.number().int().min(0).max(1_000_000_000)
const positiveQuantitySchema = quantitySchema.min(1)
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

const remoteFactorySupplySchema = z
    .object({
        resources: z.record(identifierSchema, quantitySchema).optional(),
        powerUnits: quantitySchema.optional(),
        fuelUnits: quantitySchema.optional()
    })
    .strict()

const operationBase = { factoryId: uuidV7Schema, expectedRevision: revisionSchema }

const remoteFactoryOperationPayloadSchema = z.discriminatedUnion('type', [
    z.object({ ...operationBase, type: z.literal('enqueue'), cycles: positiveQuantitySchema }).strict(),
    z.object({ ...operationBase, type: z.literal('start') }).strict(),
    z.object({ ...operationBase, type: z.literal('pause') }).strict(),
    z.object({ ...operationBase, type: z.literal('resume'), supply: remoteFactorySupplySchema.optional() }).strict(),
    z.object({ ...operationBase, type: z.literal('recover'), supply: remoteFactorySupplySchema.optional() }).strict(),
    z.object({ ...operationBase, type: z.literal('restart'), supply: remoteFactorySupplySchema.optional() }).strict(),
    z.object({ ...operationBase, type: z.literal('collect'), units: positiveQuantitySchema }).strict()
])

export const remoteFactoryPayloadSchemas = {
    'mmoomm.remote-factory.snapshot': z.object({}).strict(),
    'mmoomm.remote-factory.initialize': z.object({ siteId: uuidV7Schema }).strict(),
    'mmoomm.remote-factory.operate': remoteFactoryOperationPayloadSchema
} satisfies Partial<Record<MmoommRuntimeCommandName, z.ZodType<PlainRecord>>>

export type RemoteFactoryOperationPayload = z.infer<typeof remoteFactoryOperationPayloadSchema>
export type RemoteFactorySupply = z.infer<typeof remoteFactorySupplySchema>
