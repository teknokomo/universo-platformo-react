import { z } from 'zod'
import { generateUuidV7, isValidUuid, isUuidV7, type DbExecutor } from '@universo-react/utils'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import {
    createRuntimeMmoommShipOperationsStore,
    MMOOMM_SHIP_OPERATIONS_OBJECTS,
    type RuntimeMmoommShipOperationsStore
} from '../persistence/runtimeMmoommShipOperationsStore'
import {
    MMOOMM_SHIP_OPERATIONS_COMMAND_NAMES,
    mmoommShipOperationsPayloadSchemas,
    type MmoommShipOperationsCommandName,
    type MmoommShipOperationsFailureCode,
    type MmoommShipOperationsPolicy,
    type MmoommShipOperationsPolicyCargo,
    type MmoommShipOperationsPolicyFitting,
    type MmoommShipOperationsPolicyItem,
    type MmoommShipOperationsPolicyModel
} from './runtimeMmoommShipOperationsContract'
import {
    parseShipOperationsItems,
    parseShipOperationsModels,
    parseShipOperationsState,
    parseShipOperationsStation,
    parseShipOperationsCargoJson,
    readShipOperationsBoolean,
    readShipOperationsFiniteNumber,
    readShipOperationsString,
    type MmoommShipOperationsItemView,
    type MmoommShipOperationsModelView,
    type MmoommShipOperationsPersistedState,
    type MmoommShipOperationsSlotView,
    type MmoommShipOperationsStation
} from './runtimeMmoommShipOperationsData'
import { describeFlightContextForRuntimeScope } from './runtimeFlightRoomBridge'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import {
    appendRuntimeMmoommInventoryMovements,
    appendRuntimeMmoommInventoryMovement,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory,
    type RuntimeMmoommInventoryContext
} from './runtimeMmoommInventoryLedger'
const MAX_STATE_JSON_BYTES = 64 * 1024
const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u)

export type RuntimeMmoommShipOperationsCommandContext = Readonly<{
    applicationId: string
    schemaName: string
    actorId: string
    workspaceId: string | null
    workspacesEnabled: boolean
    runtimeScopeId: string
}>

type ActiveShip = Readonly<{
    id: string
    worldId: string
    name: Readonly<{ en: string; ru: string }>
    configuredModelCode: string | null
}>
type FlightPosition = Readonly<{ x: number; y: number; z: number }>

type ShipOperationsRuntime = Readonly<{
    store: RuntimeMmoommShipOperationsStore
    ship: ActiveShip
    flightPosition: FlightPosition | null
    stateRow: MmoommDomainRow
    state: MmoommShipOperationsPersistedState & Readonly<{ cargo: MmoommShipOperationsPolicyCargo }>
    model: MmoommShipOperationsModelView
    items: readonly MmoommShipOperationsItemView[]
    policyItems: readonly MmoommShipOperationsPolicyItem[]
    policyModel: MmoommShipOperationsPolicyModel
}>

const failure = (code: MmoommShipOperationsFailureCode, statusCode = 409): never => {
    const errorMessage =
        code === 'SHIP_NOT_FOUND'
            ? 'Ship is unavailable'
            : code === 'SHIP_NOT_OWNED'
            ? 'Ship access is denied'
            : code === 'INVALID_COMMAND'
            ? 'Ship operation is invalid'
            : code === 'STORAGE_UNAVAILABLE' || code === 'CATALOG_UNAVAILABLE'
            ? 'Ship operations are temporarily unavailable'
            : 'Ship operation conflicts with the current state'
    throw new UpdateFailure(statusCode, { error: errorMessage, code: `RUNTIME_SHIP_OPERATIONS_${code}` })
}

const mapPolicyCode = (code: string): MmoommShipOperationsFailureCode => {
    switch (code) {
        case 'ITEM_UNAVAILABLE':
        case 'INSUFFICIENT_STOCK':
        case 'CARGO_MASS_LIMIT':
        case 'CARGO_VOLUME_LIMIT':
        case 'INVALID_SLOT':
        case 'INCOMPATIBLE_ITEM':
        case 'INSUFFICIENT_POWER':
        case 'INSUFFICIENT_SLOT_POWER':
        case 'PRESET_NAME_TAKEN':
        case 'INVALID_QUANTITY':
            return code
        case 'INVALID_PRESET':
            return 'INVALID_PRESET_NAME'
        default:
            return 'CATALOG_UNAVAILABLE'
    }
}

const unwrapPolicy = <T>(value: { ok: true; value: T } | { ok: false; code: string }): T => {
    if (!value.ok) return failure(mapPolicyCode(value.code))
    return value.value
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

const isShipOperationsSlotView = (slot: MmoommShipOperationsPolicyModel['slots'][number]): slot is MmoommShipOperationsSlotView => {
    if (!('name' in slot) || !isRecord(slot.name)) return false
    return typeof slot.name.en === 'string' && typeof slot.name.ru === 'string'
}

const serializeStateValue = (value: unknown): string => {
    const serialized = JSON.stringify(value)
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_STATE_JSON_BYTES) {
        return failure('STORAGE_UNAVAILABLE', 503)
    }
    return serialized
}

const responseEnvelope = (operationId: string, result: Record<string, unknown>) => ({
    contractVersion: 1,
    operationId,
    status: 'completed',
    result
})

const buildPolicyModel = (model: MmoommShipOperationsModelView): MmoommShipOperationsPolicyModel => ({
    modelCode: model.modelCode,
    cargoMassCapacityGrams: model.cargoMassCapacityGrams,
    cargoVolumeCapacityMilliliters: model.cargoVolumeCapacityMilliliters,
    powerCapacity: model.powerCapacity,
    slots: model.slots.map(({ code, kind, maxPowerDraw }) => ({ code, kind, maxPowerDraw }))
})

const itemPolicyValues = (items: readonly MmoommShipOperationsItemView[]): MmoommShipOperationsPolicyItem[] =>
    items.map(({ name: _name, ...item }) => item)

const assertSchema = async (domain: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    const expected: Array<{ object: string; fields: ReadonlyArray<readonly [string, string]> }> = [
        { object: MMOOMM_SHIP_OPERATIONS_OBJECTS.world, fields: [['IsDefault', 'BOOLEAN']] },
        {
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.ship,
            fields: [
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['OwnerUserId', 'STRING'],
                ['WorldId', 'REF'],
                ['PositionX', 'NUMBER'],
                ['PositionY', 'NUMBER'],
                ['PositionZ', 'NUMBER'],
                ['ActiveTransferId', 'STRING'],
                ['ShipModelCode', 'STRING'],
                ['ControllerFencingToken', 'NUMBER']
            ]
        },
        {
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.item,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['Category', 'STRING'],
                ['UnitCode', 'STRING'],
                ['MassGrams', 'NUMBER'],
                ['VolumeMilliliters', 'NUMBER'],
                ['IsStackable', 'BOOLEAN'],
                ['CompatibleSlotKindsJson', 'STRING'],
                ['AllowedShipModelCodesJson', 'STRING'],
                ['PowerDraw', 'NUMBER'],
                ['CargoMassBonusGrams', 'NUMBER'],
                ['CargoVolumeBonusMilliliters', 'NUMBER']
            ]
        },
        {
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.model,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['CargoMassCapacityGrams', 'NUMBER'],
                ['CargoVolumeCapacityMilliliters', 'NUMBER'],
                ['PowerCapacity', 'NUMBER'],
                ['SlotsJson', 'STRING'],
                ['IsDefault', 'BOOLEAN']
            ]
        },
        {
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.station,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['WorldId', 'REF'],
                ['PositionX', 'NUMBER'],
                ['PositionY', 'NUMBER'],
                ['PositionZ', 'NUMBER'],
                ['DockingRangeMeters', 'NUMBER'],
                ['IsPublic', 'BOOLEAN'],
                ['InitialInventoryJson', 'STRING']
            ]
        },
        {
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.shipState,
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
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.stationState,
            fields: [
                ['StationId', 'REF'],
                ['StockJson', 'STRING'],
                ['UpdatedAtMs', 'NUMBER']
            ]
        },
        {
            object: MMOOMM_SHIP_OPERATIONS_OBJECTS.journal,
            fields: [
                ['OperationId', 'STRING'],
                ['ActorUserId', 'STRING'],
                ['ShipId', 'REF'],
                ['StationId', 'REF'],
                ['EventType', 'STRING'],
                ['DetailsJson', 'STRING'],
                ['OccurredAtMs', 'NUMBER']
            ]
        }
    ]
    for (const entry of expected) {
        const object = await domain.resolveObject(entry.object)
        for (const [fieldName, dataType] of entry.fields) {
            if (object.fields.get(fieldName)?.dataType !== dataType) failure('CATALOG_UNAVAILABLE', 503)
        }
    }
}

const readActiveShip = async (store: RuntimeMmoommShipOperationsStore, shipId: string, actorId: string): Promise<ActiveShip> => {
    let row: MmoommDomainRow
    try {
        row = await store.getShip(shipId)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'ROW_NOT_FOUND') return failure('SHIP_NOT_FOUND', 404)
        throw error
    }
    const ownerUserId = readShipOperationsString(row, 'OwnerUserId')
    if (!ownerUserId || ownerUserId.toLowerCase() !== actorId.toLowerCase()) return failure('SHIP_NOT_OWNED', 403)
    if (readShipOperationsString(row, 'ActiveTransferId')) return failure('SHIP_STATE_CONFLICT')
    const worldId = readShipOperationsString(row, 'WorldId')
    const en = readShipOperationsString(row, 'NameEn')
    const ru = readShipOperationsString(row, 'NameRu')
    if (
        !worldId ||
        !isUuidV7(worldId) ||
        readShipOperationsFiniteNumber(row, 'PositionX') === null ||
        readShipOperationsFiniteNumber(row, 'PositionY') === null ||
        readShipOperationsFiniteNumber(row, 'PositionZ') === null ||
        !en ||
        !ru
    ) {
        return failure('CATALOG_UNAVAILABLE', 503)
    }
    const configuredModelCode = readShipOperationsString(row, 'ShipModelCode')
    if (configuredModelCode && !codeSchema.safeParse(configuredModelCode).success) return failure('CATALOG_UNAVAILABLE', 503)
    return {
        id: row.id.toLowerCase(),
        worldId: worldId.toLowerCase(),
        name: { en, ru },
        configuredModelCode
    }
}

const distanceMeters = (left: FlightPosition, right: MmoommShipOperationsStation['position']): number =>
    Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)

const buildRuntime = async (input: {
    store: RuntimeMmoommShipOperationsStore
    inventoryContext: RuntimeMmoommInventoryContext
    shipId: string
    actorId: string
    flightPosition: FlightPosition | null
    operationId: string
    nowMs: number
    initializeJournal: boolean
}): Promise<ShipOperationsRuntime> => {
    const ship = await readActiveShip(input.store, input.shipId, input.actorId)
    const [itemRows, modelRows] = await Promise.all([input.store.listItems(), input.store.listModels()])
    const items = parseShipOperationsItems(itemRows)
    const models = parseShipOperationsModels(modelRows)
    if (!items || !models) return failure('CATALOG_UNAVAILABLE', 503)

    const stateRow = await input.store.getShipState(ship.id)
    let modelCode = stateRow ? readShipOperationsString(stateRow, 'ModelCode') : ship.configuredModelCode
    if (stateRow) {
        const ownerUserId = readShipOperationsString(stateRow, 'OwnerUserId')
        if (!ownerUserId || ownerUserId.toLowerCase() !== input.actorId.toLowerCase()) return failure('SHIP_NOT_OWNED', 403)
        if (ship.configuredModelCode && ship.configuredModelCode !== modelCode) return failure('CATALOG_UNAVAILABLE', 503)
    }
    if (!modelCode) {
        const defaults = modelRows.filter((row) => readShipOperationsBoolean(row, 'IsDefault') === true)
        if (defaults.length !== 1) return failure('CATALOG_UNAVAILABLE', 503)
        modelCode = readShipOperationsString(defaults[0]!, 'Code')
    }
    const model = models.find((candidate) => candidate.modelCode === modelCode)
    if (!model) return failure('CATALOG_UNAVAILABLE', 503)

    let persistedState: MmoommShipOperationsPersistedState
    let activeStateRow: MmoommDomainRow
    if (stateRow) {
        const loadedState = parseShipOperationsState(stateRow)
        if (!loadedState) return failure('STORAGE_UNAVAILABLE', 503)
        persistedState = loadedState
        activeStateRow = stateRow
    } else {
        const emptyFitting = Object.fromEntries(model.slots.map((slot) => [slot.code, null])) as MmoommShipOperationsPolicyFitting
        persistedState = { fitting: emptyFitting, presets: [] }
        activeStateRow = await input.store.insertShipState({
            ShipId: ship.id,
            OwnerUserId: input.actorId,
            ModelCode: model.modelCode,
            FittingJson: serializeStateValue(persistedState.fitting),
            PresetsJson: serializeStateValue(persistedState.presets),
            UpdatedAtMs: input.nowMs
        })
        if (input.initializeJournal) {
            await input.store.appendJournal(input.operationId, {
                OperationId: input.operationId,
                ActorUserId: input.actorId,
                ShipId: ship.id,
                StationId: null,
                EventType: 'state_initialized',
                DetailsJson: serializeStateValue({ modelCode: model.modelCode, source: 'default_ship_model' }),
                OccurredAtMs: input.nowMs
            })
        }
    }
    if (!modelCode || readShipOperationsString(activeStateRow, 'ModelCode') !== model.modelCode) return failure('STORAGE_UNAVAILABLE', 503)

    const cargo = await readRuntimeMmoommInventory(input.inventoryContext)
    const itemCodes = new Set(items.map((item) => item.itemCode))
    if (Object.keys(cargo).some((itemCode) => !itemCodes.has(itemCode))) return failure('CATALOG_UNAVAILABLE', 503)

    const policyItems = itemPolicyValues(items)
    return {
        store: input.store,
        ship,
        flightPosition: input.flightPosition,
        stateRow: activeStateRow,
        state: { ...persistedState, cargo },
        model,
        items,
        policyItems,
        policyModel: buildPolicyModel(model)
    }
}

const validateStockCodes = (stock: MmoommShipOperationsPolicyCargo, items: readonly MmoommShipOperationsItemView[]): void => {
    const itemsByCode = new Map(items.map((item) => [item.itemCode, item]))
    for (const [itemCode, quantity] of Object.entries(stock)) {
        const item = itemsByCode.get(itemCode)
        if (!item || !Number.isSafeInteger(quantity) || quantity < 1 || (!item.isStackable && quantity > 1)) {
            failure('CATALOG_UNAVAILABLE', 503)
        }
    }
}

const ensureStationState = async (
    store: RuntimeMmoommShipOperationsStore,
    station: MmoommShipOperationsStation
): Promise<{ row: MmoommDomainRow | null; stock: MmoommShipOperationsPolicyCargo }> => {
    const row = await store.getStationState(station.id)
    if (!row) return { row: null, stock: station.initialStock }
    if (readShipOperationsString(row, 'StationId')?.toLowerCase() !== station.id.toLowerCase()) return failure('STORAGE_UNAVAILABLE', 503)
    const stock = parseShipOperationsCargoJson(row.fields.StockJson)
    if (!stock) return failure('STORAGE_UNAVAILABLE', 503)
    return { row, stock }
}

const persistShipState = async (
    store: RuntimeMmoommShipOperationsStore,
    runtime: ShipOperationsRuntime,
    state: MmoommShipOperationsPersistedState,
    nowMs: number
): Promise<MmoommDomainRow> =>
    store.updateShipState(runtime.stateRow, {
        FittingJson: serializeStateValue(state.fitting),
        PresetsJson: serializeStateValue(state.presets),
        UpdatedAtMs: nowMs
    })

const fittingInventoryDeltas = (
    currentFitting: MmoommShipOperationsPolicyFitting,
    nextFitting: MmoommShipOperationsPolicyFitting
): Array<{ itemCode: string; quantityDelta: number }> => {
    const countItems = (fitting: MmoommShipOperationsPolicyFitting): Map<string, number> => {
        const counts = new Map<string, number>()
        for (const itemCode of Object.values(fitting)) {
            if (itemCode) counts.set(itemCode, (counts.get(itemCode) ?? 0) + 1)
        }
        return counts
    }
    const currentCounts = countItems(currentFitting)
    const nextCounts = countItems(nextFitting)
    const itemCodes = new Set([...currentCounts.keys(), ...nextCounts.keys()])
    return [...itemCodes]
        .sort((left, right) => left.localeCompare(right))
        .flatMap((itemCode) => {
            const quantityDelta = (currentCounts.get(itemCode) ?? 0) - (nextCounts.get(itemCode) ?? 0)
            return quantityDelta === 0 ? [] : [{ itemCode, quantityDelta }]
        })
}

const appendFittingInventoryMovements = async (input: {
    domain: ReturnType<typeof createMmoommDomainStore>
    inventoryContext: RuntimeMmoommInventoryContext
    currentFitting: MmoommShipOperationsPolicyFitting
    nextFitting: MmoommShipOperationsPolicyFitting
    stationCode: string
    operationId: string
    nowMs: number
}): Promise<void> => {
    const deltas = fittingInventoryDeltas(input.currentFitting, input.nextFitting)
    if (deltas.length === 0) return
    const journal = await input.domain.resolveObject(MMOOMM_SHIP_OPERATIONS_OBJECTS.journal)
    await appendRuntimeMmoommInventoryMovements(
        input.inventoryContext,
        deltas.map(({ itemCode, quantityDelta }) => ({
            itemCode,
            quantityDelta,
            stationCode: input.stationCode,
            sourceObjectId: journal.id,
            sourceRowId: input.operationId,
            sourceLineId: `fitting:${quantityDelta < 0 ? 'equip' : 'unequip'}:${itemCode}`,
            occurredAtMs: input.nowMs
        }))
    )
}

const appendAudit = async (input: {
    store: RuntimeMmoommShipOperationsStore
    operationId: string
    actorId: string
    shipId: string
    stationId?: string
    eventType: string
    details: Record<string, unknown>
    nowMs: number
}): Promise<void> => {
    await input.store.appendJournal(input.operationId, {
        OperationId: input.operationId,
        ActorUserId: input.actorId,
        ShipId: input.shipId,
        StationId: input.stationId ?? null,
        EventType: input.eventType,
        DetailsJson: serializeStateValue(input.details),
        OccurredAtMs: input.nowMs
    })
}

const readNearbyStations = async (input: {
    store: RuntimeMmoommShipOperationsStore
    runtime: ShipOperationsRuntime
}): Promise<Array<{ stationId: string; name: { en: string; ru: string }; inventory: Array<{ itemCode: string; quantity: number }> }>> => {
    const flightPosition = input.runtime.flightPosition
    if (!flightPosition) return []
    const rows = await input.store.listStationsForWorld(input.runtime.ship.worldId)
    if (rows.length > 100) return failure('CATALOG_UNAVAILABLE', 503)
    const result: Array<{ stationId: string; name: { en: string; ru: string }; inventory: Array<{ itemCode: string; quantity: number }> }> =
        []
    for (const row of rows) {
        const station = parseShipOperationsStation(row)
        if (!station) return failure('CATALOG_UNAVAILABLE', 503)
        if (!station.isPublic || station.worldId.toLowerCase() !== input.runtime.ship.worldId) continue
        if (distanceMeters(flightPosition, station.position) > station.dockingRangeMeters) continue
        const state = await ensureStationState(input.store, station)
        const stock = state.row ? state.stock : station.initialStock
        validateStockCodes(stock, input.runtime.items)
        result.push({
            stationId: station.id,
            name: station.name,
            inventory: Object.entries(stock)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([itemCode, quantity]) => ({ itemCode, quantity }))
        })
    }
    return result
}

const buildSnapshot = async (input: {
    runtime: ShipOperationsRuntime
    policy: MmoommShipOperationsPolicy
    actorId: string
}): Promise<Record<string, unknown>> => {
    const calculation = unwrapPolicy(
        input.policy.calculateMmoommShipOperationsCargo({
            cargo: input.runtime.state.cargo,
            fitting: input.runtime.state.fitting,
            model: input.runtime.policyModel,
            items: input.runtime.policyItems
        })
    )
    const itemByCode = new Map(input.runtime.items.map((item) => [item.itemCode, item]))
    const fitting = input.runtime.model.slots.map((slot) => {
        if (!isShipOperationsSlotView(slot)) return failure('CATALOG_UNAVAILABLE', 503)
        const itemCode = input.runtime.state.fitting[slot.code] ?? null
        const item = itemCode ? itemByCode.get(itemCode) : null
        if (itemCode && !item) return failure('CATALOG_UNAVAILABLE', 503)
        return { slotCode: slot.code, slotName: slot.name, itemCode, itemName: item?.name ?? null }
    })
    const nearbyStations = await readNearbyStations({ store: input.runtime.store, runtime: input.runtime })
    return {
        shipId: input.runtime.ship.id,
        shipName: input.runtime.ship.name,
        model: input.runtime.model,
        items: input.runtime.items,
        cargo: Object.entries(input.runtime.state.cargo)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([itemCode, quantity]) => ({ itemCode, quantity })),
        fitting,
        presets: input.runtime.state.presets.map(({ presetId, name }) => ({ presetId, name })),
        capacity: {
            massGrams: calculation.massGrams,
            massCapacityGrams: calculation.massCapacityGrams,
            volumeMilliliters: calculation.volumeMilliliters,
            volumeCapacityMilliliters: calculation.volumeCapacityMilliliters
        },
        power: { used: calculation.powerUsed, capacity: calculation.powerCapacity },
        nearbyStations
    }
}

const requireNearbyStation = async (input: {
    store: RuntimeMmoommShipOperationsStore
    runtime: ShipOperationsRuntime
    stationId?: string
}): Promise<MmoommShipOperationsStation> => {
    const flightPosition = input.runtime.flightPosition
    if (!flightPosition) return failure('STATION_OUT_OF_RANGE')
    const rows = input.stationId
        ? [await getStationRow(input.store, input.stationId)]
        : await input.store.listStationsForWorld(input.runtime.ship.worldId)
    for (const row of rows) {
        const station = parseShipOperationsStation(row)
        if (!station) return failure('STATION_UNAVAILABLE', 503)
        if (!station.isPublic) continue
        if (station.worldId.toLowerCase() !== input.runtime.ship.worldId) continue
        if (distanceMeters(flightPosition, station.position) > station.dockingRangeMeters) continue
        if (input.stationId && station.id.toLowerCase() !== input.stationId.toLowerCase()) continue
        return station
    }
    return failure('STATION_OUT_OF_RANGE')
}

const getStationRow = async (store: RuntimeMmoommShipOperationsStore, stationId: string): Promise<MmoommDomainRow> => {
    try {
        return await store.getStation(stationId)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'ROW_NOT_FOUND') return failure('STATION_UNAVAILABLE', 404)
        throw error
    }
}

const readAssignments = (value: unknown): MmoommShipOperationsPolicyFitting => {
    if (!Array.isArray(value) || value.length > 16) return failure('INVALID_COMMAND', 400)
    const result: Record<string, string | null> = Object.create(null)
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry.slotCode !== 'string' || !(entry.itemCode === null || typeof entry.itemCode === 'string')) {
            return failure('INVALID_COMMAND', 400)
        }
        if (Object.prototype.hasOwnProperty.call(result, entry.slotCode)) return failure('INVALID_COMMAND', 400)
        result[entry.slotCode] = entry.itemCode
    }
    return result
}

const policyFailureCodeForResponse = (code: string): MmoommShipOperationsFailureCode => mapPolicyCode(code)

export const executeMmoommShipOperationsCommand = async (input: {
    executor: DbExecutor
    context: RuntimeMmoommShipOperationsCommandContext
    policy: MmoommShipOperationsPolicy
    commandName: MmoommShipOperationsCommandName
    operationId: string
    payload: unknown
    nowMs?: number
}): Promise<{ response: unknown }> => {
    if (
        !MMOOMM_SHIP_OPERATIONS_COMMAND_NAMES.includes(input.commandName) ||
        !isUuidV7(input.operationId) ||
        !isValidUuid(input.context.actorId) ||
        (input.context.workspacesEnabled && !input.context.workspaceId)
    ) {
        return failure('INVALID_COMMAND', 400)
    }
    const parsedPayload = mmoommShipOperationsPayloadSchemas[input.commandName].safeParse(input.payload)
    if (!parsedPayload.success) return failure('INVALID_COMMAND', 400)
    const payload = parsedPayload.data as Record<string, unknown>
    const nowMs = input.nowMs ?? Date.now()
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) return failure('STORAGE_UNAVAILABLE', 503)

    const domain = createMmoommDomainStore({
        executor: input.executor,
        schemaName: input.context.schemaName,
        workspaceId: input.context.workspaceId,
        workspacesEnabled: input.context.workspacesEnabled,
        actorId: input.context.actorId
    })
    try {
        await assertSchema(domain)
        const store = createRuntimeMmoommShipOperationsStore(domain)
        const inventoryContext: RuntimeMmoommInventoryContext = {
            executor: input.executor,
            applicationId: input.context.applicationId,
            schemaName: input.context.schemaName,
            actorId: input.context.actorId,
            workspaceId: input.context.workspaceId
        }
        if (
            input.commandName === 'mmoomm.ship.inventory.transfer' ||
            input.commandName === 'mmoomm.ship.fitting.apply' ||
            input.commandName === 'mmoomm.ship.fitting.preset.apply'
        ) {
            await lockRuntimeMmoommInventory(inventoryContext)
        }
        const requestedShipId = typeof payload.shipId === 'string' ? payload.shipId.toLowerCase() : undefined
        let shipId = requestedShipId
        if (!shipId && input.commandName === 'mmoomm.ship.operations.snapshot') {
            const ship = await ensureMmoommStarterShip(domain, input.context)
            shipId = ship.id.toLowerCase()
        } else if (!shipId) {
            const ship = await store.findShipByOwner(input.context.actorId)
            if (!ship) return failure('SHIP_NOT_FOUND', 404)
            shipId = ship.id.toLowerCase()
        }
        const flightContext = await describeFlightContextForRuntimeScope(
            input.context.applicationId,
            input.context.actorId,
            input.context.workspaceId,
            input.context.runtimeScopeId
        )
        const flightPositionMatchesShip = flightContext?.shipId?.toLowerCase() === shipId
        if (
            (input.commandName === 'mmoomm.ship.inventory.transfer' ||
                input.commandName === 'mmoomm.ship.fitting.apply' ||
                input.commandName === 'mmoomm.ship.fitting.preset.apply') &&
            !flightPositionMatchesShip
        ) {
            return failure('STATION_OUT_OF_RANGE')
        }
        const runtime = await buildRuntime({
            store,
            inventoryContext,
            shipId,
            actorId: input.context.actorId,
            flightPosition: flightPositionMatchesShip ? flightContext.position : null,
            operationId: input.operationId,
            nowMs,
            initializeJournal:
                input.commandName === 'mmoomm.ship.operations.snapshot' || input.commandName === 'mmoomm.ship.fitting.preview'
        })

        if (input.commandName === 'mmoomm.ship.operations.snapshot') {
            return {
                response: responseEnvelope(input.operationId, {
                    kind: 'snapshot',
                    snapshot: await buildSnapshot({ runtime, policy: input.policy, actorId: input.context.actorId })
                })
            }
        }

        if (input.commandName === 'mmoomm.ship.inventory.transfer') {
            const stationId = typeof payload.stationId === 'string' ? payload.stationId.toLowerCase() : ''
            const station = await requireNearbyStation({ store, runtime, stationId })
            if (!station.isPublic) return failure('STATION_ACCESS_DENIED', 403)
            const stationState = await ensureStationState(store, station)
            validateStockCodes(stationState.stock, runtime.items)
            const transfer = unwrapPolicy(
                input.policy.transferMmoommShipInventory({
                    shipCargo: runtime.state.cargo,
                    stationStock: stationState.stock,
                    itemCode: String(payload.itemCode),
                    quantity: Number(payload.quantity),
                    direction: payload.direction as 'to_ship' | 'to_station',
                    fitting: runtime.state.fitting,
                    model: runtime.policyModel,
                    items: runtime.policyItems
                })
            )
            const journal = await domain.resolveObject(MMOOMM_SHIP_OPERATIONS_OBJECTS.journal)
            await appendRuntimeMmoommInventoryMovement(inventoryContext, {
                itemCode: String(payload.itemCode),
                quantityDelta: payload.direction === 'to_ship' ? Number(payload.quantity) : -Number(payload.quantity),
                stationCode: station.code,
                sourceObjectId: journal.id,
                sourceRowId: input.operationId,
                sourceLineId: `inventory-transfer:${String(payload.itemCode)}:${String(payload.direction)}`,
                occurredAtMs: nowMs
            })
            const stationValues = {
                StationId: station.id,
                StockJson: serializeStateValue(transfer.stationStock),
                UpdatedAtMs: nowMs
            }
            if (stationState.row) await store.updateStationState(stationState.row, stationValues)
            else await store.insertStationState(stationValues)
            await appendAudit({
                store,
                operationId: input.operationId,
                actorId: input.context.actorId,
                shipId: runtime.ship.id,
                stationId: station.id,
                eventType: 'inventory_transferred',
                details: {
                    direction: payload.direction,
                    itemCode: payload.itemCode,
                    quantity: payload.quantity,
                    modelCode: runtime.model.modelCode
                },
                nowMs
            })
            const updatedRuntime = { ...runtime, state: { ...runtime.state, cargo: transfer.shipCargo } }
            return {
                response: responseEnvelope(input.operationId, {
                    kind: 'transfer',
                    snapshot: await buildSnapshot({ runtime: updatedRuntime, policy: input.policy, actorId: input.context.actorId })
                })
            }
        }

        if (input.commandName === 'mmoomm.ship.fitting.preview') {
            const assignments = readAssignments(payload.assignments)
            const currentCalculation = unwrapPolicy(
                input.policy.calculateMmoommShipOperationsCargo({
                    cargo: runtime.state.cargo,
                    fitting: runtime.state.fitting,
                    model: runtime.policyModel,
                    items: runtime.policyItems
                })
            )
            const preview = input.policy.validateMmoommShipFitting({
                cargo: runtime.state.cargo,
                currentFitting: runtime.state.fitting,
                assignments,
                model: runtime.policyModel,
                items: runtime.policyItems
            })
            return {
                response: responseEnvelope(input.operationId, {
                    kind: 'fit-preview',
                    valid: preview.ok,
                    ...(!preview.ok ? { code: policyFailureCodeForResponse(preview.code) } : {}),
                    calculation: preview.ok ? preview.value : currentCalculation
                })
            }
        }

        if (input.commandName === 'mmoomm.ship.fitting.apply') {
            const assignments = readAssignments(payload.assignments)
            const station = await requireNearbyStation({ store, runtime })
            const applied = unwrapPolicy(
                input.policy.validateMmoommShipFitting({
                    cargo: runtime.state.cargo,
                    currentFitting: runtime.state.fitting,
                    assignments,
                    model: runtime.policyModel,
                    items: runtime.policyItems
                })
            )
            await appendFittingInventoryMovements({
                domain,
                inventoryContext,
                currentFitting: runtime.state.fitting,
                nextFitting: applied.fitting,
                stationCode: station.code,
                operationId: input.operationId,
                nowMs
            })
            const nextState: MmoommShipOperationsPersistedState & Readonly<{ cargo: MmoommShipOperationsPolicyCargo }> = {
                ...runtime.state,
                fitting: applied.fitting,
                cargo: applied.cargo
            }
            await persistShipState(store, runtime, nextState, nowMs)
            await appendAudit({
                store,
                operationId: input.operationId,
                actorId: input.context.actorId,
                shipId: runtime.ship.id,
                stationId: station.id,
                eventType: 'fitting_applied',
                details: { modelCode: runtime.model.modelCode, assignments: applied.fitting },
                nowMs
            })
            return {
                response: responseEnvelope(input.operationId, {
                    kind: 'fit-applied',
                    snapshot: await buildSnapshot({
                        runtime: { ...runtime, state: nextState },
                        policy: input.policy,
                        actorId: input.context.actorId
                    })
                })
            }
        }

        if (input.commandName === 'mmoomm.ship.fitting.preset.save') {
            const assignments = readAssignments(payload.assignments)
            const preset = unwrapPolicy(
                input.policy.saveMmoommShipFittingPreset({
                    presetId: generateUuidV7(),
                    name: String(payload.name),
                    assignments,
                    existingPresets: runtime.state.presets,
                    cargo: runtime.state.cargo,
                    currentFitting: runtime.state.fitting,
                    model: runtime.policyModel,
                    items: runtime.policyItems,
                    nowMs
                })
            )
            const nextState: MmoommShipOperationsPersistedState & Readonly<{ cargo: MmoommShipOperationsPolicyCargo }> = {
                ...runtime.state,
                presets: [...runtime.state.presets, preset]
            }
            await persistShipState(store, runtime, nextState, nowMs)
            await appendAudit({
                store,
                operationId: input.operationId,
                actorId: input.context.actorId,
                shipId: runtime.ship.id,
                eventType: 'fitting_preset_saved',
                details: { presetId: preset.presetId, name: preset.name },
                nowMs
            })
            return {
                response: responseEnvelope(input.operationId, {
                    kind: 'preset-saved',
                    snapshot: await buildSnapshot({
                        runtime: { ...runtime, state: nextState },
                        policy: input.policy,
                        actorId: input.context.actorId
                    })
                })
            }
        }

        const presetId = typeof payload.presetId === 'string' ? payload.presetId : ''
        const preset = runtime.state.presets.find((entry) => entry.presetId === presetId)
        if (!preset) return failure('PRESET_NOT_FOUND', 404)
        const station = await requireNearbyStation({ store, runtime })
        const applied = unwrapPolicy(
            input.policy.applyMmoommShipFittingPreset({
                preset,
                cargo: runtime.state.cargo,
                currentFitting: runtime.state.fitting,
                model: runtime.policyModel,
                items: runtime.policyItems
            })
        )
        await appendFittingInventoryMovements({
            domain,
            inventoryContext,
            currentFitting: runtime.state.fitting,
            nextFitting: applied.fitting,
            stationCode: station.code,
            operationId: input.operationId,
            nowMs
        })
        const nextState: MmoommShipOperationsPersistedState & Readonly<{ cargo: MmoommShipOperationsPolicyCargo }> = {
            ...runtime.state,
            fitting: applied.fitting,
            cargo: applied.cargo
        }
        await persistShipState(store, runtime, nextState, nowMs)
        await appendAudit({
            store,
            operationId: input.operationId,
            actorId: input.context.actorId,
            shipId: runtime.ship.id,
            stationId: station.id,
            eventType: 'fitting_preset_applied',
            details: { presetId: preset.presetId, name: preset.name, modelCode: runtime.model.modelCode },
            nowMs
        })
        return {
            response: responseEnvelope(input.operationId, {
                kind: 'preset-applied',
                snapshot: await buildSnapshot({
                    runtime: { ...runtime, state: nextState },
                    policy: input.policy,
                    actorId: input.context.actorId
                })
            })
        }
    } catch (error) {
        if (error instanceof UpdateFailure) throw error
        if (error instanceof MmoommDomainStoreError) {
            if (error.code === 'ROW_NOT_FOUND') return failure('SHIP_NOT_FOUND', 404)
            if (error.code === 'ROW_CONFLICT' || error.code === 'ROW_AMBIGUOUS') return failure('SHIP_STATE_CONFLICT')
            return failure('STORAGE_UNAVAILABLE', 503)
        }
        throw error
    }
}
