import { z } from 'zod'
import type { PlainRecord } from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandName } from './runtimeMmoommCommandTypes'

export const MMOOMM_SHIP_INTEGRITY_COMMAND_NAMES = [
    'mmoomm.ship-integrity.snapshot',
    'mmoomm.ship-integrity.trigger-hazard',
    'mmoomm.ship-integrity.repair'
] as const satisfies readonly MmoommRuntimeCommandName[]

export type MmoommShipIntegrityCommandName = (typeof MMOOMM_SHIP_INTEGRITY_COMMAND_NAMES)[number]

const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const positiveRepairAmountSchema = z.number().int().min(1).max(100_000)

export const shipIntegrityPayloadSchemas = {
    'mmoomm.ship-integrity.snapshot': z.object({}).strict(),
    'mmoomm.ship-integrity.trigger-hazard': z.object({ expectedRevision: revisionSchema }).strict(),
    'mmoomm.ship-integrity.repair': z.object({ expectedRevision: revisionSchema, integrityPoints: positiveRepairAmountSchema }).strict()
} satisfies Record<MmoommShipIntegrityCommandName, z.ZodType<PlainRecord>>
