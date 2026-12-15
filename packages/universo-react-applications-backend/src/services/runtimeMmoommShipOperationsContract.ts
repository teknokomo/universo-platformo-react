import { z } from 'zod'

export const MMOOMM_SHIP_OPERATIONS_COMMAND_NAMES = [
    'mmoomm.ship.operations.snapshot',
    'mmoomm.ship.inventory.transfer',
    'mmoomm.ship.fitting.preview',
    'mmoomm.ship.fitting.apply',
    'mmoomm.ship.fitting.preset.save',
    'mmoomm.ship.fitting.preset.apply'
] as const

export type MmoommShipOperationsCommandName = (typeof MMOOMM_SHIP_OPERATIONS_COMMAND_NAMES)[number]

const uuidV7Schema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u)
const assignmentsSchema = z
    .array(z.object({ slotCode: codeSchema, itemCode: codeSchema.nullable() }).strict())
    .min(1)
    .max(16)
    .refine((entries) => new Set(entries.map((entry) => entry.slotCode)).size === entries.length)

export const mmoommShipOperationsPayloadSchemas = {
    'mmoomm.ship.operations.snapshot': z.object({ shipId: uuidV7Schema.optional() }).strict(),
    'mmoomm.ship.inventory.transfer': z
        .object({
            shipId: uuidV7Schema.optional(),
            stationId: uuidV7Schema,
            direction: z.enum(['to_ship', 'to_station']),
            itemCode: codeSchema,
            quantity: z.number().int().min(1).max(1_000_000)
        })
        .strict(),
    'mmoomm.ship.fitting.preview': z.object({ shipId: uuidV7Schema.optional(), assignments: assignmentsSchema }).strict(),
    'mmoomm.ship.fitting.apply': z.object({ shipId: uuidV7Schema.optional(), assignments: assignmentsSchema }).strict(),
    'mmoomm.ship.fitting.preset.save': z
        .object({ shipId: uuidV7Schema.optional(), name: z.string().trim().min(1).max(80), assignments: assignmentsSchema })
        .strict(),
    'mmoomm.ship.fitting.preset.apply': z.object({ shipId: uuidV7Schema.optional(), presetId: uuidV7Schema }).strict()
} satisfies Record<MmoommShipOperationsCommandName, z.ZodType<Record<string, unknown>>>

export type MmoommShipOperationsPayload = {
    [K in MmoommShipOperationsCommandName]: z.infer<(typeof mmoommShipOperationsPayloadSchemas)[K]>
}[MmoommShipOperationsCommandName]

export type MmoommShipOperationsFailureCode =
    | 'INVALID_COMMAND'
    | 'SHIP_NOT_FOUND'
    | 'SHIP_NOT_OWNED'
    | 'CATALOG_UNAVAILABLE'
    | 'SHIP_STATE_CONFLICT'
    | 'ITEM_UNAVAILABLE'
    | 'INSUFFICIENT_STOCK'
    | 'CARGO_MASS_LIMIT'
    | 'CARGO_VOLUME_LIMIT'
    | 'INVALID_SLOT'
    | 'INCOMPATIBLE_ITEM'
    | 'INSUFFICIENT_POWER'
    | 'INSUFFICIENT_SLOT_POWER'
    | 'PRESET_NOT_FOUND'
    | 'PRESET_NAME_TAKEN'
    | 'INVALID_PRESET_NAME'
    | 'INVALID_QUANTITY'
    | 'STATION_UNAVAILABLE'
    | 'STATION_OUT_OF_RANGE'
    | 'STATION_ACCESS_DENIED'
    | 'STORAGE_UNAVAILABLE'

export type MmoommShipOperationsPolicyItem = Readonly<{
    itemCode: string
    category: 'ore' | 'component' | 'fuel' | 'goods' | 'equipment'
    unitCode: string
    massGrams: number
    volumeMilliliters: number
    isStackable: boolean
    compatibleSlotKinds: readonly string[]
    allowedShipModelCodes: readonly string[]
    powerDraw: number
    cargoMassBonusGrams: number
    cargoVolumeBonusMilliliters: number
}>

export type MmoommShipOperationsPolicySlot = Readonly<{ code: string; kind: string; maxPowerDraw: number }>
export type MmoommShipOperationsPolicyModel = Readonly<{
    modelCode: string
    cargoMassCapacityGrams: number
    cargoVolumeCapacityMilliliters: number
    powerCapacity: number
    slots: readonly MmoommShipOperationsPolicySlot[]
}>
export type MmoommShipOperationsPolicyCargo = Readonly<Record<string, number>>
export type MmoommShipOperationsPolicyFitting = Readonly<Record<string, string | null>>
export type MmoommShipOperationsPolicyPreset = Readonly<{
    presetId: string
    name: string
    assignments: MmoommShipOperationsPolicyFitting
    updatedAtMs: number
}>
export type MmoommShipOperationsPolicyCalculation = Readonly<{
    cargo: MmoommShipOperationsPolicyCargo
    fitting: MmoommShipOperationsPolicyFitting
    massGrams: number
    massCapacityGrams: number
    volumeMilliliters: number
    volumeCapacityMilliliters: number
    powerUsed: number
    powerCapacity: number
}>
export type MmoommShipOperationsPolicyResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; code: string }>

export interface MmoommShipOperationsPolicy {
    calculateMmoommShipOperationsCargo(input: {
        cargo: MmoommShipOperationsPolicyCargo
        fitting: MmoommShipOperationsPolicyFitting
        model: MmoommShipOperationsPolicyModel
        items: readonly MmoommShipOperationsPolicyItem[]
    }): MmoommShipOperationsPolicyResult<MmoommShipOperationsPolicyCalculation>
    transferMmoommShipInventory(input: {
        shipCargo: MmoommShipOperationsPolicyCargo
        stationStock: MmoommShipOperationsPolicyCargo
        itemCode: string
        quantity: number
        direction: 'to_ship' | 'to_station'
        fitting: MmoommShipOperationsPolicyFitting
        model: MmoommShipOperationsPolicyModel
        items: readonly MmoommShipOperationsPolicyItem[]
    }): MmoommShipOperationsPolicyResult<
        Readonly<{
            shipCargo: MmoommShipOperationsPolicyCargo
            stationStock: MmoommShipOperationsPolicyCargo
            calculation: MmoommShipOperationsPolicyCalculation
        }>
    >
    validateMmoommShipFitting(input: {
        cargo: MmoommShipOperationsPolicyCargo
        currentFitting: MmoommShipOperationsPolicyFitting
        assignments: MmoommShipOperationsPolicyFitting
        model: MmoommShipOperationsPolicyModel
        items: readonly MmoommShipOperationsPolicyItem[]
    }): MmoommShipOperationsPolicyResult<MmoommShipOperationsPolicyCalculation>
    saveMmoommShipFittingPreset(input: {
        presetId: string
        name: string
        assignments: MmoommShipOperationsPolicyFitting
        existingPresets: readonly MmoommShipOperationsPolicyPreset[]
        cargo: MmoommShipOperationsPolicyCargo
        currentFitting: MmoommShipOperationsPolicyFitting
        model: MmoommShipOperationsPolicyModel
        items: readonly MmoommShipOperationsPolicyItem[]
        nowMs: number
    }): MmoommShipOperationsPolicyResult<MmoommShipOperationsPolicyPreset>
    applyMmoommShipFittingPreset(input: {
        preset: MmoommShipOperationsPolicyPreset
        cargo: MmoommShipOperationsPolicyCargo
        currentFitting: MmoommShipOperationsPolicyFitting
        model: MmoommShipOperationsPolicyModel
        items: readonly MmoommShipOperationsPolicyItem[]
    }): MmoommShipOperationsPolicyResult<MmoommShipOperationsPolicyCalculation>
}
