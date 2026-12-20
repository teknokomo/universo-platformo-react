import { uuidV7Schema } from '@universo-react/types'
import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import { z } from 'zod'
import type { MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import {
    commandUnavailable,
    isPlainRecord,
    readFieldNumber,
    readFieldString,
    requireField,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandName } from './runtimeMmoommCommandTypes'
import type { MmoommShipOperationsPolicy } from './runtimeMmoommShipOperationsContract'
import { containsAsciiControlCharacters } from '../utils/asciiControlCharacters'

const MAX_LOGISTICS_STATE_JSON_BYTES = 4 * 1024 * 1024
export const MAX_LOGISTICS_ITEMS = 512
export const MAX_LOGISTICS_WORLDS = 256
export const MAX_LOGISTICS_INVENTORY_ROWS = MAX_LOGISTICS_WORLDS
export const MAX_LOGISTICS_SNAPSHOT_INVENTORY = 512
export const MAX_LOGISTICS_SNAPSHOT_SHIPMENTS = 512
export const MAX_LOGISTICS_SNAPSHOT_CARGO_LINES = 4_096
export const MAX_LOGISTICS_QUANTITY = 1_000_000_000
export const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER
export const DEFAULT_LOGISTICS_TRANSIT_DURATION_MS = 60_000
export const MIN_LOGISTICS_TRANSIT_DURATION_MS = 1_000
export const MAX_LOGISTICS_TRANSIT_DURATION_MS = 7 * 24 * 60 * 60 * 1_000

const userIdSchema = z.string().uuid()
const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const UUID_V7_FRAGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu
export const logisticsCodeSchema = z.string().min(1).max(128).regex(CODE_PATTERN)
export const positiveQuantitySchema = z.number().int().min(1).max(MAX_LOGISTICS_QUANTITY)
export const revisionSchema = z.number().int().min(0).max(MAX_SAFE_INTEGER)
export const logisticsTransitDurationSchema = z.number().int().min(MIN_LOGISTICS_TRANSIT_DURATION_MS).max(MAX_LOGISTICS_TRANSIT_DURATION_MS)
export const localizedNameSchema = z.object({ en: z.string().trim().min(1).max(120), ru: z.string().trim().min(1).max(120) }).strict()
export const logisticsCargoCapacityLineSchema = z
    .object({
        itemId: logisticsCodeSchema,
        unitId: logisticsCodeSchema,
        quantity: positiveQuantitySchema,
        capacityUnitsPerUnit: positiveQuantitySchema
    })
    .strict()
const logisticsChangeSchema = z.discriminatedUnion('type', [
    z
        .object({
            type: z.literal('reserve'),
            destinationLocationId: uuidV7Schema,
            cargo: z
                .array(
                    z
                        .object({
                            itemId: logisticsCodeSchema,
                            unitId: logisticsCodeSchema,
                            quantity: positiveQuantitySchema
                        })
                        .strict()
                )
                .min(1)
                .max(64)
        })
        .strict(),
    z.object({ type: z.literal('dispatch'), shipmentId: uuidV7Schema }).strict(),
    z.object({ type: z.literal('deliver'), shipmentId: uuidV7Schema }).strict(),
    z.object({ type: z.literal('cancel'), shipmentId: uuidV7Schema }).strict()
])

export type LogisticsCommandName = Extract<MmoommRuntimeCommandName, `mmoomm.logistics.${string}`>
export type LogisticsChange = z.infer<typeof logisticsChangeSchema>
export type LogisticsItem = Readonly<{ itemId: string; unitId: string; capacityUnitsPerUnit: number }>
export type LogisticsInventoryLine = Readonly<{ itemId: string; unitId: string; quantity: number }>
export type LogisticsShipmentCargo = Readonly<LogisticsInventoryLine & { capacityUnitsPerUnit: number }>
export type LogisticsShipment = Readonly<{
    shipmentId: string
    sourceLocationId: string
    destinationLocationId: string
    cargo: readonly LogisticsShipmentCargo[]
    capacityUnits: number
    status: 'reserved' | 'in_transit' | 'delivered' | 'cancelled'
    reservedAtMs: number
    reservationExpiresAtMs: number
    dispatchedAtMs?: number
    deliveryAvailableAtMs?: number
    deliveredAtMs?: number
    cancelledAtMs?: number
}>
export type LogisticsState = Readonly<{
    ownerUserId: string
    sourceLocationId: string
    carrierId: string
    revision: number
    lastUpdatedAtMs: number
    carrierCapacityUnits: number
    itemCatalog: readonly LogisticsItem[]
    inventory: readonly LogisticsInventoryLine[]
    shipments: readonly LogisticsShipment[]
    operations: readonly Readonly<{ operationId: string; requestFingerprint: string; shipmentId: string; revision: number }>[]
}>
export type LocalizedName = Readonly<{ en: string; ru: string }>
export type WorldView = Readonly<{ id: string; code: string; name: LocalizedName }>
export type LogisticsPolicy = MmoommCommandPolicy & {
    createMmoommLogisticsState: (input: unknown) => unknown
    transitionMmoommLogisticsShipment: (state: unknown, command: unknown, policyConfiguration?: unknown) => unknown
    parseMmoommLogisticsState: (input: unknown) => unknown
    calculateMmoommShipOperationsCargo: MmoommShipOperationsPolicy['calculateMmoommShipOperationsCargo']
}

export const logisticsPayloadSchemas = {
    'mmoomm.logistics.snapshot': z.object({}).strict(),
    'mmoomm.logistics.update': z
        .object({
            expectedRevision: revisionSchema,
            change: logisticsChangeSchema
        })
        .strict()
} satisfies Partial<Record<LogisticsCommandName, z.ZodType<PlainRecord>>>

export const parseBoundedJson = (value: unknown, maximumBytes: number): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maximumBytes) return commandUnavailable()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
}

export const serializeState = (state: LogisticsState): string => {
    let serialized: string | undefined
    try {
        serialized = JSON.stringify(state)
    } catch {
        return commandUnavailable()
    }
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_LOGISTICS_STATE_JSON_BYTES) {
        return commandUnavailable()
    }
    return serialized
}

export const parsePolicyState = (policy: LogisticsPolicy, input: unknown): LogisticsState => {
    let parsed: unknown
    try {
        parsed = policy.parseMmoommLogisticsState(input)
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(parsed) || parsed.success !== true || !isPlainRecord(parsed.data)) return commandUnavailable()
    const state = parsed.data as unknown as LogisticsState
    if (
        !isValidUuid(state.ownerUserId) ||
        !isUuidV7(state.sourceLocationId) ||
        !isUuidV7(state.carrierId) ||
        !Number.isSafeInteger(state.revision) ||
        state.revision < 0 ||
        !Number.isSafeInteger(state.carrierCapacityUnits) ||
        state.carrierCapacityUnits < 1 ||
        !Array.isArray(state.itemCatalog) ||
        !Array.isArray(state.inventory) ||
        !Array.isArray(state.shipments) ||
        !Array.isArray(state.operations)
    ) {
        return commandUnavailable()
    }
    return state
}

export const parseStoredState = (row: MmoommDomainRow, policy: LogisticsPolicy, actorId: string): LogisticsState => {
    if (readFieldString(row, 'OwnerUserId').toLowerCase() !== actorId) return commandUnavailable()
    const state = parsePolicyState(policy, parseBoundedJson(requireField(row, 'StateJson'), MAX_LOGISTICS_STATE_JSON_BYTES))
    if (
        state.ownerUserId.toLowerCase() !== actorId ||
        state.carrierId.toLowerCase() !== readFieldString(row, 'CarrierId').toLowerCase() ||
        state.sourceLocationId.toLowerCase() !== readFieldString(row, 'SourceLocationId').toLowerCase() ||
        state.revision !== readFieldNumber(row, 'Revision')
    ) {
        return commandUnavailable()
    }
    return state
}

export const safeLocalizedName = (en: unknown, ru: unknown): LocalizedName => {
    const parsed = localizedNameSchema.safeParse({ en, ru })
    if (
        !parsed.success ||
        UUID_V7_FRAGMENT.test(parsed.data.en) ||
        UUID_V7_FRAGMENT.test(parsed.data.ru) ||
        containsAsciiControlCharacters(parsed.data.en) ||
        containsAsciiControlCharacters(parsed.data.ru)
    ) {
        return commandUnavailable()
    }
    return parsed.data
}

export const compareCode = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

export const inventoryLinesToStock = (lines: readonly LogisticsInventoryLine[]): Record<string, number> => {
    const stock: Record<string, number> = Object.create(null) as Record<string, number>
    for (const line of [...lines].sort((left, right) => compareCode(left.itemId, right.itemId))) {
        if (line.quantity > 0) stock[line.itemId] = line.quantity
    }
    return stock
}

export const canonicalStockJson = (stock: Readonly<Record<string, number>>): string =>
    JSON.stringify(Object.fromEntries(Object.entries(stock).sort(([left], [right]) => compareCode(left, right))))

export const parseStock = (value: unknown, itemCatalog: readonly LogisticsItem[]): Record<string, number> => {
    const decoded = parseBoundedJson(value, 256 * 1024)
    const parsed = z.record(logisticsCodeSchema, positiveQuantitySchema).safeParse(decoded)
    if (!parsed.success || Object.keys(parsed.data).length > MAX_LOGISTICS_ITEMS) return commandUnavailable()
    const itemById = new Map(itemCatalog.map((item) => [item.itemId, item]))
    for (const itemId of Object.keys(parsed.data)) if (!itemById.has(itemId)) return commandUnavailable()
    return Object.fromEntries(Object.entries(parsed.data).sort(([left], [right]) => compareCode(left, right)))
}

export const stockToInventoryLines = (
    stock: Readonly<Record<string, number>>,
    itemCatalog: readonly LogisticsItem[]
): LogisticsInventoryLine[] => {
    const itemById = new Map(itemCatalog.map((item) => [item.itemId, item]))
    return Object.entries(stock)
        .sort(([left], [right]) => compareCode(left, right))
        .map(([itemId, quantity]) => {
            const item = itemById.get(itemId)
            if (!item || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_LOGISTICS_QUANTITY) {
                return commandUnavailable()
            }
            return { itemId, unitId: item.unitId, quantity }
        })
}

export const serializeStock = (stock: Readonly<Record<string, number>>): string => {
    const serialized = canonicalStockJson(stock)
    if (Buffer.byteLength(serialized, 'utf8') > 256 * 1024) return commandUnavailable()
    return serialized
}

const policyFailure = (value: unknown): never => {
    const code =
        isPlainRecord(value) && typeof value.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(value.code) ? value.code : 'REJECTED'
    throw new UpdateFailure(409, {
        error: 'The logistics command conflicts with the current logistics state',
        code: `RUNTIME_LOGISTICS_${code}`
    })
}

export type LogisticsPolicyIntent = Readonly<{
    type: 'dispatch_logistics_shipment' | 'deliver_logistics_shipment' | 'cancel_logistics_shipment'
    operationId: string
    shipmentId: string
    occurredAtMs: number
    ownerUserId: string
    carrierId: string
    sourceLocationId: string
    destinationLocationId: string
    cargo: readonly LogisticsShipmentCargo[]
    capacityUnits: number
}>

export const parseTransition = (
    policy: LogisticsPolicy,
    input: unknown,
    expectedRevision: number
): {
    state: LogisticsState
    shipment: LogisticsShipment
    changed: boolean
    replayed: boolean
    intent: LogisticsPolicyIntent | null
} => {
    if (!isPlainRecord(input)) return commandUnavailable()
    if (input.ok !== true) return policyFailure(input)
    if (
        !isPlainRecord(input.shipment) ||
        typeof input.changed !== 'boolean' ||
        typeof input.replayed !== 'boolean' ||
        !Array.isArray(input.hostCommands)
    ) {
        return commandUnavailable()
    }
    const state = parsePolicyState(policy, input.state)
    const shipment = input.shipment as unknown as LogisticsShipment
    const shipmentSchema = z
        .object({
            shipmentId: uuidV7Schema,
            sourceLocationId: uuidV7Schema,
            destinationLocationId: uuidV7Schema,
            cargo: z.array(logisticsCargoCapacityLineSchema).min(1).max(64),
            capacityUnits: positiveQuantitySchema,
            status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
            reservedAtMs: revisionSchema,
            reservationExpiresAtMs: revisionSchema,
            dispatchedAtMs: revisionSchema.optional(),
            deliveryAvailableAtMs: revisionSchema.optional(),
            deliveredAtMs: revisionSchema.optional(),
            cancelledAtMs: revisionSchema.optional()
        })
        .strict()
    const parsedShipment = shipmentSchema.safeParse(shipment)
    if (!parsedShipment.success) return commandUnavailable()
    const stateShipment = state.shipments.find((candidate) => candidate.shipmentId === parsedShipment.data.shipmentId)
    if (!stateShipment || JSON.stringify(stateShipment) !== JSON.stringify(parsedShipment.data)) return commandUnavailable()
    const commands = input.hostCommands
    if (!input.changed) {
        if (input.replayed !== true || commands.length !== 0 || state.revision <= expectedRevision) return commandUnavailable()
        return { state, shipment: parsedShipment.data, changed: false, replayed: true, intent: null }
    }
    if (input.replayed || state.revision < 1 || commands.length < 1 || commands.length > 2) return commandUnavailable()
    const casCommands = commands.filter((entry) => isPlainRecord(entry) && entry.type === 'compare_and_set_logistics_state')
    if (casCommands.length !== 1) return commandUnavailable()
    const cas = casCommands[0] as Record<string, unknown>
    if (cas.expectedRevision !== expectedRevision || !isPlainRecord(cas.nextState)) return commandUnavailable()
    const casState = parsePolicyState(policy, cas.nextState)
    if (
        serializeState(casState) !== serializeState(state) ||
        casState.revision !== state.revision ||
        cas.expectedRevision !== state.revision - 1
    ) {
        return commandUnavailable()
    }

    const intents = commands.filter((entry) => isPlainRecord(entry) && entry.type !== 'compare_and_set_logistics_state')
    if (intents.length > 1) return commandUnavailable()
    let intent: LogisticsPolicyIntent | null = null
    if (intents.length === 1) {
        const intentSchema = z
            .object({
                type: z.enum(['dispatch_logistics_shipment', 'deliver_logistics_shipment', 'cancel_logistics_shipment']),
                operationId: uuidV7Schema,
                shipmentId: uuidV7Schema,
                occurredAtMs: revisionSchema,
                ownerUserId: userIdSchema,
                carrierId: uuidV7Schema,
                sourceLocationId: uuidV7Schema,
                destinationLocationId: uuidV7Schema,
                cargo: z.array(logisticsCargoCapacityLineSchema).min(1).max(64),
                capacityUnits: positiveQuantitySchema
            })
            .strict()
        const parsedIntent = intentSchema.safeParse(intents[0])
        if (!parsedIntent.success) return commandUnavailable()
        intent = parsedIntent.data as LogisticsPolicyIntent
    }
    return { state, shipment: parsedShipment.data, changed: true, replayed: false, intent }
}
