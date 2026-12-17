import { z } from 'zod'
import type { MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import type {
    MmoommShipOperationsPolicyCargo,
    MmoommShipOperationsPolicyFitting,
    MmoommShipOperationsPolicyItem,
    MmoommShipOperationsPolicyModel,
    MmoommShipOperationsPolicyPreset
} from './runtimeMmoommShipOperationsContract'

const MAX_CONFIG_JSON_BYTES = 256 * 1024
const CARGO_QUANTITY_SCALE = 1_000
const MAX_CARGO_QUANTITY = 1_000_000
const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u)
const localizedSchema = z.object({ en: z.string().trim().min(1).max(120), ru: z.string().trim().min(1).max(120) }).strict()
export const normalizeShipOperationsCargoQuantity = (value: unknown): number | null => {
    const quantity = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_CARGO_QUANTITY) return null
    const scaled = Math.round(quantity * CARGO_QUANTITY_SCALE)
    if (!Number.isSafeInteger(scaled) || Math.abs(quantity - scaled / CARGO_QUANTITY_SCALE) > 1e-9) return null
    return scaled / CARGO_QUANTITY_SCALE
}

const cargoQuantitySchema = z
    .number()
    .finite()
    .gt(0)
    .max(MAX_CARGO_QUANTITY)
    .refine((quantity) => normalizeShipOperationsCargoQuantity(quantity) !== null)
    .transform((quantity) => normalizeShipOperationsCargoQuantity(quantity) as number)
const cargoSchema = z.record(codeSchema, cargoQuantitySchema)
const fittingSchema = z.record(codeSchema, codeSchema.nullable())
const presetSchema = z
    .object({
        presetId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu),
        name: z.string().trim().min(1).max(80),
        assignments: fittingSchema,
        updatedAtMs: z.number().int().nonnegative()
    })
    .strict()
const slotDefinitionSchema = z
    .object({
        code: codeSchema,
        kind: codeSchema,
        nameEn: z.string().trim().min(1).max(120),
        nameRu: z.string().trim().min(1).max(120),
        maxPowerDraw: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
    })
    .strict()

export type MmoommShipOperationsItemView = MmoommShipOperationsPolicyItem & Readonly<{ name: z.infer<typeof localizedSchema> }>
export type MmoommShipOperationsSlotView = Readonly<{
    code: string
    kind: string
    name: z.infer<typeof localizedSchema>
    maxPowerDraw: number
}>
export type MmoommShipOperationsModelView = MmoommShipOperationsPolicyModel &
    Readonly<{ name: z.infer<typeof localizedSchema>; slots: readonly MmoommShipOperationsSlotView[] }>
export type MmoommShipOperationsPersistedState = Readonly<{
    fitting: MmoommShipOperationsPolicyFitting
    presets: readonly MmoommShipOperationsPolicyPreset[]
}>
export type MmoommShipOperationsStation = Readonly<{
    id: string
    code: string
    name: z.infer<typeof localizedSchema>
    worldId: string
    position: Readonly<{ x: number; y: number; z: number }>
    dockingRangeMeters: number
    isPublic: boolean
    initialStock: MmoommShipOperationsPolicyCargo
}>

const asSafeInteger = (value: unknown): number | null => {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

export const readShipOperationsString = (row: MmoommDomainRow, field: string): string | null => {
    const value = row.fields[field]
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

export const readShipOperationsNumber = (row: MmoommDomainRow, field: string): number | null => asSafeInteger(row.fields[field])

export const readShipOperationsFiniteNumber = (row: MmoommDomainRow, field: string): number | null => {
    const raw = row.fields[field]
    if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
    return Number.isFinite(value) ? value : null
}

export const readShipOperationsBoolean = (row: MmoommDomainRow, field: string): boolean | null => {
    const value = row.fields[field]
    if (value === true || value === 't' || value === 'true' || value === 1) return true
    if (value === false || value === 'f' || value === 'false' || value === 0) return false
    return null
}

const parseJson = (value: unknown): unknown | null => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_CONFIG_JSON_BYTES) return null
    try {
        return JSON.parse(value) as unknown
    } catch {
        return null
    }
}

const parseStringArray = (value: unknown, maximum: number): string[] | null => {
    const decoded = parseJson(value)
    if (!Array.isArray(decoded) || decoded.length > maximum) return null
    const parsed = z.array(codeSchema).max(maximum).safeParse(decoded)
    return parsed.success && new Set(parsed.data).size === parsed.data.length ? parsed.data : null
}

const parseCargo = (value: unknown): MmoommShipOperationsPolicyCargo | null => {
    const decoded = parseJson(value)
    if (decoded === null) return null
    const parsed = cargoSchema.safeParse(decoded)
    return parsed.success && Object.keys(parsed.data).length <= 500 ? parsed.data : null
}

export const parseShipOperationsCargoJson = parseCargo

const parseFitting = (value: unknown): MmoommShipOperationsPolicyFitting | null => {
    const decoded = parseJson(value)
    if (decoded === null) return null
    const parsed = fittingSchema.safeParse(decoded)
    return parsed.success && Object.keys(parsed.data).length <= 16 ? parsed.data : null
}

export const parseShipOperationsItems = (rows: readonly MmoommDomainRow[]): MmoommShipOperationsItemView[] | null => {
    if (rows.length === 0 || rows.length > 500) return null
    const items: MmoommShipOperationsItemView[] = []
    const codes = new Set<string>()
    for (const row of rows) {
        const itemCode = readShipOperationsString(row, 'Code')
        const name = localizedSchema.safeParse({ en: row.fields.NameEn, ru: row.fields.NameRu })
        const category = z.enum(['ore', 'component', 'fuel', 'goods', 'equipment']).safeParse(row.fields.Category)
        const unitCode = readShipOperationsString(row, 'UnitCode')
        const massGrams = readShipOperationsNumber(row, 'MassGrams')
        const volumeMilliliters = readShipOperationsNumber(row, 'VolumeMilliliters')
        const isStackable = readShipOperationsBoolean(row, 'IsStackable')
        const compatibleSlotKinds = parseStringArray(row.fields.CompatibleSlotKindsJson, 16)
        const allowedShipModelCodes = parseStringArray(row.fields.AllowedShipModelCodesJson, 64)
        const powerDraw = readShipOperationsNumber(row, 'PowerDraw')
        const cargoMassBonusGrams = readShipOperationsNumber(row, 'CargoMassBonusGrams')
        const cargoVolumeBonusMilliliters = readShipOperationsNumber(row, 'CargoVolumeBonusMilliliters')
        if (
            !itemCode ||
            !codeSchema.safeParse(itemCode).success ||
            codes.has(itemCode) ||
            !name.success ||
            !category.success ||
            !unitCode ||
            !codeSchema.safeParse(unitCode).success ||
            massGrams === null ||
            volumeMilliliters === null ||
            isStackable === null ||
            compatibleSlotKinds === null ||
            allowedShipModelCodes === null ||
            powerDraw === null ||
            cargoMassBonusGrams === null ||
            cargoVolumeBonusMilliliters === null
        ) {
            return null
        }
        codes.add(itemCode)
        items.push({
            itemCode,
            name: name.data,
            category: category.data,
            unitCode,
            massGrams,
            volumeMilliliters,
            isStackable,
            compatibleSlotKinds,
            allowedShipModelCodes,
            powerDraw,
            cargoMassBonusGrams,
            cargoVolumeBonusMilliliters
        })
    }
    return items
}

export const parseShipOperationsModels = (rows: readonly MmoommDomainRow[]): MmoommShipOperationsModelView[] | null => {
    if (rows.length === 0 || rows.length > 100) return null
    const models: MmoommShipOperationsModelView[] = []
    const codes = new Set<string>()
    for (const row of rows) {
        const modelCode = readShipOperationsString(row, 'Code')
        const name = localizedSchema.safeParse({ en: row.fields.NameEn, ru: row.fields.NameRu })
        const cargoMassCapacityGrams = readShipOperationsNumber(row, 'CargoMassCapacityGrams')
        const cargoVolumeCapacityMilliliters = readShipOperationsNumber(row, 'CargoVolumeCapacityMilliliters')
        const powerCapacity = readShipOperationsNumber(row, 'PowerCapacity')
        const decodedSlots = parseJson(row.fields.SlotsJson)
        const slotsResult = z.array(slotDefinitionSchema).min(1).max(16).safeParse(decodedSlots)
        if (
            !modelCode ||
            !codeSchema.safeParse(modelCode).success ||
            codes.has(modelCode) ||
            !name.success ||
            cargoMassCapacityGrams === null ||
            cargoMassCapacityGrams === 0 ||
            cargoVolumeCapacityMilliliters === null ||
            cargoVolumeCapacityMilliliters === 0 ||
            powerCapacity === null ||
            !slotsResult.success ||
            new Set(slotsResult.data.map((slot) => slot.code)).size !== slotsResult.data.length
        ) {
            return null
        }
        codes.add(modelCode)
        models.push({
            modelCode,
            name: name.data,
            cargoMassCapacityGrams,
            cargoVolumeCapacityMilliliters,
            powerCapacity,
            slots: slotsResult.data.map((slot) => ({
                code: slot.code,
                kind: slot.kind,
                name: { en: slot.nameEn, ru: slot.nameRu },
                maxPowerDraw: slot.maxPowerDraw
            }))
        })
    }
    return models
}

export const parseShipOperationsState = (row: MmoommDomainRow): MmoommShipOperationsPersistedState | null => {
    const fitting = parseFitting(row.fields.FittingJson)
    const decodedPresets = parseJson(row.fields.PresetsJson)
    const presets = z.array(presetSchema).max(20).safeParse(decodedPresets)
    if (!fitting || !presets.success) return null
    const names = new Set<string>()
    const ids = new Set<string>()
    for (const preset of presets.data) {
        const normalizedName = preset.name.toLocaleLowerCase('en-US')
        if (names.has(normalizedName) || ids.has(preset.presetId)) return null
        names.add(normalizedName)
        ids.add(preset.presetId)
    }
    return { fitting, presets: presets.data }
}

export const parseShipOperationsStation = (row: MmoommDomainRow): MmoommShipOperationsStation | null => {
    const code = readShipOperationsString(row, 'Code')
    const name = localizedSchema.safeParse({ en: row.fields.NameEn, ru: row.fields.NameRu })
    const worldId = readShipOperationsString(row, 'WorldId')
    const x = readShipOperationsFiniteNumber(row, 'PositionX')
    const y = readShipOperationsFiniteNumber(row, 'PositionY')
    const z = readShipOperationsFiniteNumber(row, 'PositionZ')
    const dockingRangeMeters = readShipOperationsFiniteNumber(row, 'DockingRangeMeters')
    const isPublic = readShipOperationsBoolean(row, 'IsPublic')
    const initialStock = parseCargo(row.fields.InitialInventoryJson)
    if (
        !code ||
        !codeSchema.safeParse(code).success ||
        !name.success ||
        !worldId ||
        x === null ||
        y === null ||
        z === null ||
        dockingRangeMeters === null ||
        dockingRangeMeters < 0 ||
        isPublic === null ||
        !initialStock
    ) {
        return null
    }
    return { id: row.id, code, name: name.data, worldId, position: { x, y, z }, dockingRangeMeters, isPublic, initialStock }
}

export const isShipOperationsPresetArray = (value: unknown): value is MmoommShipOperationsPolicyPreset[] =>
    z.array(presetSchema).max(20).safeParse(value).success
