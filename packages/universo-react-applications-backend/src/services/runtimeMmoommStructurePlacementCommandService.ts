import { generateUuidV7, isValidUuid, isUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { parseShipOperationsCargoJson } from './runtimeMmoommShipOperationsData'
import {
    commandConflict,
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readFieldString,
    requireField,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import { describeFlightContextForRuntimeScope } from './runtimeFlightRoomBridge'
import {
    appendRuntimeMmoommInventoryMovements,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory,
    type RuntimeMmoommInventoryContext
} from './runtimeMmoommInventoryLedger'
import {
    mmoommStructurePlacementPayloadSchemas,
    mmoommStructurePlacementSnapshotSchema,
    mmoommStructurePlacementUpdatedProductPayloadSchema
} from './runtimeMmoommStructurePlacementContract'

export const structurePlacementPayloadSchemas = mmoommStructurePlacementPayloadSchemas

const MAX_RULES_JSON_BYTES = 64 * 1024
const MAX_CARGO_JSON_BYTES = 256 * 1024
const MAX_STATE_JSON_BYTES = 6 * 1024 * 1024
const MAX_ITEM_DEFINITIONS = 256
const MAX_STRUCTURE_COORDINATE_MM = 1_000_000_000
const MAX_STRUCTURE_RADIUS_MM = 1_000_000
const MAX_STRUCTURE_PLACEMENTS = 500
const MAX_STRUCTURE_OPERATIONS = 1_024

type RuntimeDomainStore = ReturnType<typeof createMmoommDomainStore>
type LocalizedText = z.infer<typeof localizedTextSchema>
type StructurePlacementPolicy = MmoommCommandPolicy & {
    createMmoommStructurePlacementState: (...args: unknown[]) => unknown
    transitionMmoommStructurePlacement: (...args: unknown[]) => unknown
}
type StructurePlacementRole = 'operator' | 'denied'
type StructurePlacementAuthorization = Readonly<{
    actorUserId: string
    worldId: string
    role: StructurePlacementRole
}>
type StructurePlacementRules = z.infer<typeof structurePlacementRulesSchema>
type StructurePlacementState = z.infer<typeof structurePlacementStateSchema>
type Position = z.infer<typeof positionSchema>
type ItemNames = ReadonlyMap<string, LocalizedText>

const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
const localizedTextSchema = z.object({ en: z.string().trim().min(1).max(120), ru: z.string().trim().min(1).max(120) }).strict()
const timestampSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const revisionSchema = timestampSchema
const coordinateSchema = z.number().int().min(-MAX_STRUCTURE_COORDINATE_MM).max(MAX_STRUCTURE_COORDINATE_MM)
const positionSchema = z.object({ x: coordinateSchema, y: coordinateSchema, z: coordinateSchema }).strict()
const positiveQuantitySchema = z.number().int().min(1).max(1_000_000_000)

const zoneSchema = z
    .object({
        zoneCode: codeSchema,
        zoneType: z.enum(['orbital', 'surface', 'industrial']),
        center: positionSchema,
        radiusMm: z.number().int().min(1).max(MAX_STRUCTURE_COORDINATE_MM)
    })
    .strict()
const costSchema = z.object({ itemCode: codeSchema, quantity: positiveQuantitySchema }).strict()
const blueprintSchema = z
    .object({
        blueprintCode: codeSchema,
        name: localizedTextSchema,
        description: localizedTextSchema,
        allowedZoneTypes: z
            .array(z.enum(['orbital', 'surface', 'industrial']))
            .min(1)
            .max(3),
        collisionRadiusMm: z.number().int().min(1).max(MAX_STRUCTURE_RADIUS_MM),
        costs: z.array(costSchema).min(1).max(32)
    })
    .strict()
const structurePlacementRulesSchema = z
    .object({
        rulesVersion: z.number().int().min(1).max(2_147_483_647),
        zones: z.array(zoneSchema).min(1).max(64),
        blueprints: z.array(blueprintSchema).min(1).max(64)
    })
    .strict()

const STRUCTURE_ITEM_TO_CARGO_CODE: Readonly<Record<string, string>> = Object.freeze({
    alloy: 'ALLOY',
    'power-cell': 'POWER_CELL'
})

const placementSchema = z
    .object({
        placementId: z.string().uuid().refine(isUuidV7),
        ownerUserId: z.string().uuid(),
        blueprintCode: codeSchema,
        zoneCode: codeSchema,
        position: positionSchema,
        collisionRadiusMm: z.number().int().min(1).max(MAX_STRUCTURE_RADIUS_MM),
        placedAtMs: timestampSchema
    })
    .strict()
const operationReceiptSchema = z
    .object({
        operationId: z.string().uuid().refine(isUuidV7),
        actorUserId: z.string().uuid(),
        placementId: z.string().uuid().refine(isUuidV7),
        requestFingerprint: z.string().min(1).max(4_096),
        revision: timestampSchema.min(1)
    })
    .strict()
const structurePlacementStateSchema = z
    .object({
        worldId: z.string().uuid().refine(isUuidV7),
        rulesVersion: z.number().int().min(1).max(2_147_483_647),
        revision: revisionSchema,
        updatedAtMs: timestampSchema,
        placements: z.array(placementSchema).max(MAX_STRUCTURE_PLACEMENTS),
        operations: z.array(operationReceiptSchema).max(MAX_STRUCTURE_OPERATIONS)
    })
    .strict()

const mapStoreError = (error: unknown): never => {
    if (!(error instanceof MmoommDomainStoreError)) throw error
    if (error.code === 'ROW_CONFLICT' || error.code === 'ROW_AMBIGUOUS') return commandConflict()
    return commandUnavailable()
}

const parseBoundedJson = (value: unknown, maximumBytes: number): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maximumBytes) return commandUnavailable()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
}

const parseWithSchema = <T>(value: unknown, schema: z.ZodType<T>): T => {
    const parsed = schema.safeParse(value)
    if (!parsed.success) return commandUnavailable()
    return parsed.data
}

const requireStructurePolicy = (policy: MmoommCommandPolicy): StructurePlacementPolicy => {
    const candidate = policy as StructurePlacementPolicy
    if (
        typeof candidate.createMmoommStructurePlacementState !== 'function' ||
        typeof candidate.transitionMmoommStructurePlacement !== 'function'
    ) {
        return commandUnavailable()
    }
    return candidate
}

const resolveStructurePlacementRole = (actorId: string, ownerUserId: string): StructurePlacementRole => {
    if (!isValidUuid(actorId) || !isValidUuid(ownerUserId)) return 'denied'
    return actorId.toLowerCase() === ownerUserId.toLowerCase() ? 'operator' : 'denied'
}

const assertDomainSchema = async (store: RuntimeDomainStore): Promise<void> => {
    const expected: ReadonlyArray<Readonly<{ object: string; fields: ReadonlyArray<readonly [string, string]> }>> = [
        {
            object: OBJECTS.world,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING']
            ]
        },
        {
            object: OBJECTS.ship,
            fields: [
                ['OwnerUserId', 'STRING'],
                ['WorldId', 'REF'],
                ['ActiveTransferId', 'STRING']
            ]
        },
        {
            object: OBJECTS.structurePlacementRules,
            fields: [
                ['Code', 'STRING'],
                ['WorldId', 'REF'],
                ['RulesVersion', 'NUMBER'],
                ['RulesJson', 'STRING']
            ]
        },
        {
            object: OBJECTS.structurePlacementState,
            fields: [
                ['WorldId', 'REF'],
                ['Revision', 'NUMBER'],
                ['StateJson', 'STRING'],
                ['UpdatedAtMs', 'NUMBER']
            ]
        },
        {
            object: OBJECTS.shipOperationsState,
            fields: [
                ['ShipId', 'REF'],
                ['OwnerUserId', 'STRING'],
                ['ModelCode', 'STRING'],
                ['FittingJson', 'STRING'],
                ['PresetsJson', 'STRING'],
                ['UpdatedAtMs', 'NUMBER']
            ]
        },
        {
            object: OBJECTS.itemDefinition,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING']
            ]
        }
    ]
    for (const definition of expected) {
        const object = await store.resolveObject(definition.object)
        for (const [codename, dataType] of definition.fields) {
            if (object.fields.get(codename)?.dataType !== dataType) return commandUnavailable()
        }
    }
}

const parseLocalizedName = (en: unknown, ru: unknown): LocalizedText => parseWithSchema({ en, ru }, localizedTextSchema)

const normalizeItemCode = (code: string): string => code.toLowerCase().replace(/_/gu, '-')

const loadItemNames = async (store: RuntimeDomainStore): Promise<ItemNames> => {
    const rows = await store.list({ codename: OBJECTS.itemDefinition, limit: MAX_ITEM_DEFINITIONS + 1, orderBy: 'Code' })
    if (rows.length > MAX_ITEM_DEFINITIONS) return commandUnavailable()
    const names = new Map<string, LocalizedText>()
    for (const row of rows) {
        const key = normalizeItemCode(readFieldString(row, 'Code'))
        if (!codeSchema.safeParse(key).success || names.has(key)) return commandUnavailable()
        names.set(key, parseLocalizedName(readFieldString(row, 'NameEn'), readFieldString(row, 'NameRu')))
    }
    return names
}

const materialInventoryFromCargo = (
    rules: StructurePlacementRules,
    cargo: Readonly<Record<string, number>>,
    itemNames: ItemNames
): Array<{ itemCode: string; quantity: number }> => {
    const itemCodes = [...new Set(rules.blueprints.flatMap((blueprint) => blueprint.costs.map((cost) => cost.itemCode)))].sort()
    return itemCodes.map((itemCode) => {
        const cargoCode = STRUCTURE_ITEM_TO_CARGO_CODE[itemCode]
        if (!cargoCode || !itemNames.has(itemCode)) return commandUnavailable()
        return { itemCode, quantity: cargo[cargoCode] ?? 0 }
    })
}

const cargoAfterPlacement = (input: {
    cargo: Readonly<Record<string, number>>
    inventoryDebits: readonly Readonly<{ itemCode: string; quantity: number }>[]
}): Record<string, number> => {
    const nextCargo: Record<string, number> = { ...input.cargo }
    for (const cost of input.inventoryDebits) {
        const cargoCode = STRUCTURE_ITEM_TO_CARGO_CODE[cost.itemCode]
        if (!cargoCode) return commandUnavailable()
        const available = nextCargo[cargoCode] ?? 0
        if (available < cost.quantity) {
            throw new UpdateFailure(409, { error: 'Structure materials changed during placement', code: 'INSUFFICIENT_STOCK' })
        }
        const remaining = available - cost.quantity
        if (remaining === 0) delete nextCargo[cargoCode]
        else nextCargo[cargoCode] = remaining
    }
    const ordered = Object.fromEntries(Object.entries(nextCargo).sort(([left], [right]) => left.localeCompare(right)))
    const serialized = JSON.stringify(ordered)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CARGO_JSON_BYTES || !parseShipOperationsCargoJson(serialized)) {
        return commandUnavailable()
    }
    return ordered
}

const loadWorld = async (store: RuntimeDomainStore, worldId: string): Promise<{ row: MmoommDomainRow; name: LocalizedText }> => {
    if (!isUuidV7(worldId)) return commandUnavailable()
    const row = await store.findById(OBJECTS.world, worldId, false)
    return { row, name: parseLocalizedName(readFieldString(row, 'NameEn'), readFieldString(row, 'NameRu')) }
}

const loadRules = async (store: RuntimeDomainStore, worldId: string): Promise<StructurePlacementRules> => {
    const row = await store.findByField(OBJECTS.structurePlacementRules, 'WorldId', worldId, true)
    if (!row || readFieldString(row, 'WorldId').toLowerCase() !== worldId.toLowerCase()) return commandUnavailable()
    const rules = parseWithSchema(parseBoundedJson(requireField(row, 'RulesJson'), MAX_RULES_JSON_BYTES), structurePlacementRulesSchema)
    if (rules.rulesVersion !== readFieldNumber(row, 'RulesVersion')) return commandUnavailable()
    const zoneCodes = new Set(rules.zones.map(({ zoneCode }) => zoneCode))
    const blueprintCodes = new Set(rules.blueprints.map(({ blueprintCode }) => blueprintCode))
    if (zoneCodes.size !== rules.zones.length || blueprintCodes.size !== rules.blueprints.length) return commandUnavailable()
    for (const blueprint of rules.blueprints) {
        const costCodes = new Set(blueprint.costs.map(({ itemCode }) => itemCode))
        const zoneTypes = new Set(blueprint.allowedZoneTypes)
        if (costCodes.size !== blueprint.costs.length || zoneTypes.size !== blueprint.allowedZoneTypes.length) return commandUnavailable()
        if (blueprint.costs.some(({ itemCode }) => !Object.prototype.hasOwnProperty.call(STRUCTURE_ITEM_TO_CARGO_CODE, itemCode))) {
            return commandUnavailable()
        }
    }
    return rules
}

const readLivePosition = async (context: MmoommRuntimeCommandContext): Promise<Position> => {
    const flight = await describeFlightContextForRuntimeScope(
        context.applicationId,
        context.actorId,
        context.workspaceId,
        context.runtimeScopeId
    )
    if (!flight) {
        throw new UpdateFailure(409, {
            error: 'A live ship position is required for structure placement',
            code: 'RUNTIME_STRUCTURE_PLACEMENT_POSITION_UNAVAILABLE'
        })
    }
    const toMillimeters = (meters: number): number => {
        const millimeters = Math.round(meters * 1_000)
        if (!Number.isSafeInteger(millimeters) || Math.abs(millimeters) > MAX_STRUCTURE_COORDINATE_MM) return commandUnavailable()
        return millimeters
    }
    return parseWithSchema(
        {
            x: toMillimeters(flight.position.x),
            y: toMillimeters(flight.position.y),
            z: toMillimeters(flight.position.z)
        },
        positionSchema
    )
}

const parseState = (value: unknown): StructurePlacementState => parseWithSchema(value, structurePlacementStateSchema)

const validateStateThroughPolicy = (
    policy: StructurePlacementPolicy,
    state: StructurePlacementState,
    rules: StructurePlacementRules,
    authorization: StructurePlacementAuthorization,
    inventory: readonly Readonly<{ itemCode: string; quantity: number }>[],
    nowMs: number
): void => {
    const revisionProbe = state.revision < Number.MAX_SAFE_INTEGER ? state.revision + 1 : state.revision - 1
    let result: unknown
    try {
        result = policy.transitionMmoommStructurePlacement({
            state,
            rules,
            operation: {
                type: 'place',
                operationId: generateUuidV7(),
                actorUserId: authorization.actorUserId,
                placementId: generateUuidV7(),
                expectedRevision: revisionProbe,
                nowMs: Math.max(nowMs, state.updatedAtMs),
                blueprintCode: rules.blueprints[0]?.blueprintCode,
                position: { x: 0, y: 0, z: 0 }
            },
            authorization,
            inventory
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result) || result.ok !== false || result.code !== 'REVISION_CONFLICT') return commandUnavailable()
}

const createInitialState = (
    policy: StructurePlacementPolicy,
    worldId: string,
    rules: StructurePlacementRules,
    nowMs: number
): StructurePlacementState => {
    let result: unknown
    try {
        result = policy.createMmoommStructurePlacementState({ worldId, rules, nowMs })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result) || result.ok !== true) return commandUnavailable()
    const state = parseState(result.value)
    if (state.worldId.toLowerCase() !== worldId.toLowerCase()) return commandUnavailable()
    return state
}

const loadRuntime = async (input: {
    store: RuntimeDomainStore
    inventoryContext: RuntimeMmoommInventoryContext
    policy: StructurePlacementPolicy
    context: MmoommRuntimeCommandContext
    nowMs: number
}): Promise<{
    ship: MmoommDomainRow
    worldId: string
    worldName: LocalizedText
    rules: StructurePlacementRules
    itemNames: ItemNames
    cargo: Readonly<Record<string, number>>
    inventory: readonly Readonly<{ itemCode: string; quantity: number }>[]
    needsStateInitialization: boolean
    stateRow: MmoommDomainRow | null
    state: StructurePlacementState
    authorization: StructurePlacementAuthorization
}> => {
    const actorId = input.context.actorId.toLowerCase()
    const ship = await ensureMmoommStarterShip(input.store, input.context)
    const role = resolveStructurePlacementRole(actorId, readFieldString(ship, 'OwnerUserId'))
    if (role === 'denied') {
        throw new UpdateFailure(404, { error: 'Runtime object was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
    }
    const activeTransferId = requireField(ship, 'ActiveTransferId')
    if (activeTransferId !== null && activeTransferId !== undefined && activeTransferId !== '') return commandConflict()
    const worldId = readFieldString(ship, 'WorldId').toLowerCase()
    if (!isUuidV7(worldId)) return commandUnavailable()
    const authorization: StructurePlacementAuthorization = { actorUserId: actorId, worldId, role }
    await input.store.lockAdvisory(
        `mmoomm-structure-placement:${input.context.applicationId}:${input.context.workspaceId ?? 'global'}:${worldId}`
    )
    const world = await loadWorld(input.store, worldId)
    const rules = await loadRules(input.store, worldId)
    const itemNames = await loadItemNames(input.store)
    for (const blueprint of rules.blueprints) {
        if (blueprint.costs.some(({ itemCode }) => !itemNames.has(itemCode))) return commandUnavailable()
    }
    const cargo = await readRuntimeMmoommInventory(input.inventoryContext)
    for (const cargoCode of Object.keys(cargo)) {
        if (!itemNames.has(normalizeItemCode(cargoCode))) return commandUnavailable()
    }
    const inventory = materialInventoryFromCargo(rules, cargo, itemNames)
    const stateRow = await input.store.findByField(OBJECTS.structurePlacementState, 'WorldId', worldId, true)
    let state: StructurePlacementState
    if (stateRow) {
        if (readFieldString(stateRow, 'WorldId').toLowerCase() !== worldId) return commandUnavailable()
        state = parseState(parseBoundedJson(requireField(stateRow, 'StateJson'), MAX_STATE_JSON_BYTES))
        if (
            state.worldId.toLowerCase() !== worldId ||
            state.rulesVersion !== rules.rulesVersion ||
            state.revision !== readFieldNumber(stateRow, 'Revision') ||
            state.updatedAtMs !== readFieldNumber(stateRow, 'UpdatedAtMs')
        ) {
            return commandUnavailable()
        }
    } else {
        state = createInitialState(input.policy, worldId, rules, input.nowMs)
    }
    validateStateThroughPolicy(input.policy, state, rules, authorization, inventory, input.nowMs)
    return {
        ship,
        worldId,
        worldName: world.name,
        rules,
        itemNames,
        cargo,
        inventory,
        needsStateInitialization: stateRow === null,
        stateRow,
        state,
        authorization
    }
}

const placementAvailability = (
    policy: StructurePlacementPolicy,
    input: {
        state: StructurePlacementState
        rules: StructurePlacementRules
        authorization: StructurePlacementAuthorization
        inventory: readonly Readonly<{ itemCode: string; quantity: number }>[]
        nowMs: number
        position: Position
        blueprintCode: string
    }
): boolean => {
    let result: unknown
    try {
        result = policy.transitionMmoommStructurePlacement({
            state: input.state,
            rules: input.rules,
            operation: {
                type: 'place',
                operationId: generateUuidV7(),
                actorUserId: input.authorization.actorUserId,
                placementId: generateUuidV7(),
                expectedRevision: input.state.revision,
                nowMs: Math.max(input.nowMs, input.state.updatedAtMs),
                blueprintCode: input.blueprintCode,
                position: input.position
            },
            authorization: input.authorization,
            inventory: input.inventory
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result)) return commandUnavailable()
    if (result.ok === true) return true
    if (result.code === 'INSUFFICIENT_STOCK') return true
    if (
        result.code === 'ZONE_NOT_ALLOWED' ||
        result.code === 'PLACEMENT_COLLISION' ||
        result.code === 'DUPLICATE_PLACEMENT' ||
        result.code === 'STRUCTURE_LIMIT_REACHED' ||
        result.code === 'OPERATION_LOG_FULL' ||
        result.code === 'REVISION_EXHAUSTED'
    ) {
        return false
    }
    return commandUnavailable()
}

const buildSnapshot = (input: {
    policy: StructurePlacementPolicy
    worldName: LocalizedText
    rules: StructurePlacementRules
    itemNames: ItemNames
    state: StructurePlacementState
    authorization: StructurePlacementAuthorization
    inventory: readonly Readonly<{ itemCode: string; quantity: number }>[]
    position: Position
    nowMs: number
}): PlainRecord => {
    const inventory = new Map(input.inventory.map(({ itemCode, quantity }) => [itemCode, quantity]))
    const placements = input.state.placements
        .slice(-MAX_STRUCTURE_PLACEMENTS)
        .reverse()
        .map((placement) => {
            const blueprint = input.rules.blueprints.find(({ blueprintCode }) => blueprintCode === placement.blueprintCode)
            if (!blueprint) return commandUnavailable()
            return {
                placementId: placement.placementId,
                blueprintCode: placement.blueprintCode,
                zoneCode: placement.zoneCode,
                position: placement.position,
                collisionRadiusMm: placement.collisionRadiusMm,
                name: blueprint.name,
                placedAtMs: placement.placedAtMs
            }
        })
    const snapshot = parseWithSchema(
        {
            revision: input.state.revision,
            serverNowMs: input.nowMs,
            worldName: input.worldName,
            blueprints: input.rules.blueprints.map((blueprint) => ({
                blueprintCode: blueprint.blueprintCode,
                name: blueprint.name,
                description: blueprint.description,
                availableAtCurrentPosition: placementAvailability(input.policy, {
                    state: input.state,
                    rules: input.rules,
                    authorization: input.authorization,
                    inventory: input.inventory,
                    nowMs: input.nowMs,
                    position: input.position,
                    blueprintCode: blueprint.blueprintCode
                }),
                costs: blueprint.costs.map((cost) => {
                    const itemName = input.itemNames.get(cost.itemCode)
                    if (!itemName) return commandUnavailable()
                    return {
                        itemName,
                        requiredQuantity: cost.quantity,
                        availableQuantity: inventory.get(cost.itemCode) ?? 0
                    }
                })
            })),
            placements
        },
        mmoommStructurePlacementSnapshotSchema
    )
    return snapshot as unknown as PlainRecord
}

const writeState = async (input: {
    store: RuntimeDomainStore
    stateRow: MmoommDomainRow | null
    worldId: string
    state: StructurePlacementState
}): Promise<void> => {
    const serialized = JSON.stringify(input.state)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_JSON_BYTES) return commandUnavailable()
    const values = {
        WorldId: input.worldId,
        Revision: input.state.revision,
        StateJson: serialized,
        UpdatedAtMs: input.state.updatedAtMs
    }
    const row = input.stateRow
        ? await input.store.update({
              codename: OBJECTS.structurePlacementState,
              rowId: input.stateRow.id,
              expectedVersion: input.stateRow.version,
              values
          })
        : await input.store.insert({ codename: OBJECTS.structurePlacementState, values })
    if (
        readFieldString(row, 'WorldId').toLowerCase() !== input.worldId ||
        readFieldNumber(row, 'Revision') !== input.state.revision ||
        readFieldNumber(row, 'UpdatedAtMs') !== input.state.updatedAtMs
    ) {
        return commandUnavailable()
    }
}

const appendInventoryDebitsAfterPlacement = async (input: {
    store: RuntimeDomainStore
    inventoryContext: RuntimeMmoommInventoryContext
    runtime: Awaited<ReturnType<typeof loadRuntime>>
    inventoryDebits: readonly Readonly<{ itemCode: string; quantity: number }>[]
    operationId: string
    nowMs: number
}): Promise<void> => {
    cargoAfterPlacement({
        cargo: input.runtime.cargo,
        inventoryDebits: input.inventoryDebits
    })
    const quantities = new Map<string, number>()
    for (const debit of input.inventoryDebits) {
        const itemCode = STRUCTURE_ITEM_TO_CARGO_CODE[debit.itemCode]
        if (!itemCode) return commandUnavailable()
        quantities.set(itemCode, (quantities.get(itemCode) ?? 0) + debit.quantity)
    }
    if (quantities.size === 0) return commandUnavailable()
    const sourceObjectId = (await input.store.resolveObject(OBJECTS.structurePlacementState)).id
    await appendRuntimeMmoommInventoryMovements(
        input.inventoryContext,
        [...quantities.entries()].map(([itemCode, quantity]) => ({
            itemCode,
            quantityDelta: -quantity,
            stationCode: `WORLD:${input.runtime.worldId}`,
            sourceObjectId,
            sourceRowId: input.operationId,
            sourceLineId: `structure-place:${itemCode}`,
            occurredAtMs: input.nowMs
        }))
    )
}

const executeSnapshot = async (input: {
    store: RuntimeDomainStore
    inventoryContext: RuntimeMmoommInventoryContext
    policy: StructurePlacementPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const runtime = await loadRuntime(input)
    const position = await readLivePosition(input.context)
    if (runtime.needsStateInitialization) {
        await writeState({
            store: input.store,
            stateRow: runtime.stateRow,
            worldId: runtime.worldId,
            state: runtime.state
        })
    }
    return {
        response: commandResponse(
            input.command.operationId,
            buildSnapshot({
                policy: input.policy,
                worldName: runtime.worldName,
                rules: runtime.rules,
                itemNames: runtime.itemNames,
                state: runtime.state,
                authorization: runtime.authorization,
                inventory: runtime.inventory,
                position,
                nowMs: input.nowMs
            })
        )
    }
}

const parseTransition = (input: {
    policy: StructurePlacementPolicy
    runtime: Awaited<ReturnType<typeof loadRuntime>>
    command: ParsedMmoommRuntimeCommand
    blueprintCode: string
    position: Position | undefined
    nowMs: number
}): {
    state: StructurePlacementState
    replayed: boolean
    placement: z.infer<typeof placementSchema>
    inventoryDebits: Array<z.infer<typeof costSchema>>
} => {
    const actorUserId = input.runtime.authorization.actorUserId
    const priorReceipt = input.runtime.state.operations.find(({ operationId }) => operationId === input.command.operationId)
    const priorPlacement = priorReceipt
        ? input.runtime.state.placements.find(({ placementId }) => placementId === priorReceipt.placementId)
        : undefined
    if (
        priorReceipt &&
        (priorReceipt.actorUserId !== actorUserId ||
            !priorPlacement ||
            priorPlacement.ownerUserId !== actorUserId ||
            priorPlacement.blueprintCode !== input.blueprintCode)
    ) {
        throw new UpdateFailure(409, { error: 'Operation id was reused with a different placement', code: 'OPERATION_ID_CONFLICT' })
    }
    const position = priorPlacement?.position ?? input.position
    if (!position) return commandUnavailable()
    const operation = {
        type: 'place',
        operationId: input.command.operationId,
        actorUserId,
        placementId: input.command.operationId,
        expectedRevision: priorReceipt ? priorReceipt.revision - 1 : input.runtime.state.revision,
        nowMs: input.nowMs,
        blueprintCode: input.blueprintCode,
        position
    }
    let result: unknown
    try {
        result = input.policy.transitionMmoommStructurePlacement({
            state: input.runtime.state,
            rules: input.runtime.rules,
            operation,
            inventory: input.runtime.inventory,
            authorization: input.runtime.authorization
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result)) return commandUnavailable()
    if (result.ok !== true) {
        const code = typeof result.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(result.code) ? result.code : 'REJECTED'
        throw new UpdateFailure(409, { error: 'Structure placement conflicts with the current state', code })
    }
    if (typeof result.changed !== 'boolean' || typeof result.replayed !== 'boolean' || !Array.isArray(result.hostCommands)) {
        return commandUnavailable()
    }
    let inventoryDebits: Array<z.infer<typeof costSchema>> = []
    const state = parseState(result.state)
    const placement = parseWithSchema(result.placement, placementSchema)
    if (
        state.worldId.toLowerCase() !== input.runtime.worldId ||
        state.rulesVersion !== input.runtime.rules.rulesVersion ||
        placement.ownerUserId !== actorUserId ||
        placement.placementId !== input.command.operationId ||
        placement.blueprintCode !== input.blueprintCode ||
        JSON.stringify(state.placements.find(({ placementId }) => placementId === placement.placementId)) !== JSON.stringify(placement)
    ) {
        return commandUnavailable()
    }
    if (result.changed) {
        const hostCommand = result.hostCommands[0]
        const expectedCosts = input.runtime.rules.blueprints.find(({ blueprintCode }) => blueprintCode === input.blueprintCode)?.costs
        const debitResult = isPlainRecord(hostCommand) ? z.array(costSchema).max(32).safeParse(hostCommand.inventoryDebits) : null
        if (
            result.replayed ||
            result.hostCommands.length !== 1 ||
            !isPlainRecord(hostCommand) ||
            hostCommand.type !== 'compare_and_set_structure_placement_state' ||
            !expectedCosts ||
            !debitResult?.success ||
            JSON.stringify(debitResult.data) !== JSON.stringify(expectedCosts) ||
            hostCommand.expectedRevision !== input.runtime.state.revision ||
            JSON.stringify(parseState(hostCommand.nextState)) !== JSON.stringify(state) ||
            state.revision !== input.runtime.state.revision + 1 ||
            state.operations.at(-1)?.operationId !== input.command.operationId
        ) {
            return commandUnavailable()
        }
        inventoryDebits = debitResult.data
    } else if (
        !result.replayed ||
        result.hostCommands.length !== 0 ||
        state.revision !== input.runtime.state.revision ||
        !state.operations.some(
            ({ operationId, actorUserId, placementId }) =>
                operationId === input.command.operationId &&
                actorUserId === input.runtime.authorization.actorUserId &&
                placementId === placement.placementId
        )
    ) {
        return commandUnavailable()
    }
    return { state, replayed: result.replayed, placement, inventoryDebits }
}

const executePlace = async (input: {
    store: RuntimeDomainStore
    inventoryContext: RuntimeMmoommInventoryContext
    policy: StructurePlacementPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    await lockRuntimeMmoommInventory(input.inventoryContext)
    const runtime = await loadRuntime(input)
    const blueprintCode = input.payload.blueprintCode
    if (typeof blueprintCode !== 'string' || !runtime.rules.blueprints.some((blueprint) => blueprint.blueprintCode === blueprintCode)) {
        throw new UpdateFailure(409, { error: 'Structure blueprint is unavailable', code: 'BLUEPRINT_UNAVAILABLE' })
    }
    const isReplay = runtime.state.operations.some(({ operationId }) => operationId === input.command.operationId)
    const position = isReplay ? undefined : await readLivePosition(input.context)
    const transition = parseTransition({
        policy: input.policy,
        runtime,
        command: input.command,
        blueprintCode,
        position,
        nowMs: input.nowMs
    })
    if (!transition.replayed) {
        await appendInventoryDebitsAfterPlacement({
            store: input.store,
            inventoryContext: input.inventoryContext,
            runtime,
            inventoryDebits: transition.inventoryDebits,
            operationId: input.command.operationId,
            nowMs: input.nowMs
        })
    }
    if (!transition.replayed) {
        await writeState({
            store: input.store,
            stateRow: runtime.stateRow,
            worldId: runtime.worldId,
            state: transition.state
        })
    }
    const response = commandResponse(input.command.operationId, {
        kind: 'placed',
        revision: transition.state.revision,
        replayed: transition.replayed
    })
    if (transition.replayed) return { response }

    const productPayload = mmoommStructurePlacementUpdatedProductPayloadSchema.parse({
        revision: transition.state.revision,
        placement: {
            placementId: transition.placement.placementId,
            blueprintCode: transition.placement.blueprintCode,
            zoneCode: transition.placement.zoneCode,
            position: transition.placement.position,
            collisionRadiusMm: transition.placement.collisionRadiusMm,
            placedAtMs: transition.placement.placedAtMs
        }
    })
    return {
        response,
        outboxEvent: {
            operationId: input.command.operationId,
            applicationId: input.context.applicationId,
            workspaceId: input.context.workspaceId,
            aggregateType: 'world',
            aggregateId: runtime.worldId,
            eventType: 'mmoomm.structure-placement.updated',
            payload: {
                runtimeScopeId: input.context.runtimeScopeId,
                revision: productPayload.revision,
                placement: {
                    placementId: productPayload.placement.placementId,
                    blueprintCode: productPayload.placement.blueprintCode,
                    zoneCode: productPayload.placement.zoneCode,
                    position: {
                        x: productPayload.placement.position.x,
                        y: productPayload.placement.position.y,
                        z: productPayload.placement.position.z
                    },
                    collisionRadiusMm: productPayload.placement.collisionRadiusMm,
                    placedAtMs: productPayload.placement.placedAtMs
                }
            }
        }
    }
}

export const executeMmoommStructurePlacementCommand = async (input: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const commandName = input.command.commandName
    if (
        (commandName !== 'mmoomm.structure-placement.snapshot' && commandName !== 'mmoomm.structure-placement.place') ||
        !isUuidV7(input.command.operationId) ||
        !isUuidV7(input.context.applicationId) ||
        !isValidUuid(input.context.actorId) ||
        (input.context.workspaceId !== null && !isUuidV7(input.context.workspaceId)) ||
        (input.context.workspacesEnabled && !input.context.workspaceId) ||
        typeof input.context.schemaName !== 'string' ||
        input.context.schemaName.length < 1 ||
        typeof input.context.runtimeScopeId !== 'string' ||
        input.context.runtimeScopeId.length < 1 ||
        input.context.runtimeScopeId.length > 256 ||
        !Number.isSafeInteger(input.nowMs) ||
        input.nowMs < 0
    ) {
        throw new UpdateFailure(403, { error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }
    const parsedPayload = structurePlacementPayloadSchemas[commandName].safeParse(input.payload)
    if (!parsedPayload.success) {
        throw new UpdateFailure(400, { error: 'Runtime command payload is invalid', code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' })
    }
    const policy = requireStructurePolicy(input.policy)
    const store = createMmoommDomainStore({
        executor: input.executor,
        schemaName: input.context.schemaName,
        workspaceId: input.context.workspaceId,
        workspacesEnabled: input.context.workspacesEnabled,
        actorId: input.context.actorId
    })
    const inventoryContext: RuntimeMmoommInventoryContext = {
        executor: input.executor,
        applicationId: input.context.applicationId,
        schemaName: input.context.schemaName,
        actorId: input.context.actorId,
        workspaceId: input.context.workspaceId
    }
    try {
        await assertDomainSchema(store)
        if (commandName === 'mmoomm.structure-placement.snapshot') {
            return await executeSnapshot({
                store,
                inventoryContext,
                policy,
                context: input.context,
                command: input.command,
                nowMs: input.nowMs
            })
        }
        return await executePlace({
            store,
            inventoryContext,
            policy,
            context: input.context,
            command: input.command,
            payload: parsedPayload.data as PlainRecord,
            nowMs: input.nowMs
        })
    } catch (error) {
        return mapStoreError(error)
    }
}
