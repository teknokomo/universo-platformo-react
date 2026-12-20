import { uuidV7Schema } from '@universo-react/types'
import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import { z } from 'zod'
import {
    createMmoommDomainStore,
    MmoommDomainStoreError,
    type MmoommDomainObject,
    type MmoommDomainRow
} from '../persistence/runtimeMmoommDomainStore'
import { describeFlightContextForRuntimeScope } from './runtimeFlightRoomBridge'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import {
    canonicalStockJson,
    compareCode,
    inventoryLinesToStock,
    logisticsCodeSchema,
    logisticsPayloadSchemas,
    parseTransition,
    type LogisticsPolicyIntent,
    localizedNameSchema,
    MAX_LOGISTICS_INVENTORY_ROWS,
    MAX_LOGISTICS_ITEMS,
    MAX_LOGISTICS_QUANTITY,
    MAX_LOGISTICS_SNAPSHOT_CARGO_LINES,
    MAX_LOGISTICS_SNAPSHOT_INVENTORY,
    MAX_LOGISTICS_SNAPSHOT_SHIPMENTS,
    MAX_LOGISTICS_WORLDS,
    MAX_SAFE_INTEGER,
    DEFAULT_LOGISTICS_TRANSIT_DURATION_MS,
    logisticsTransitDurationSchema,
    parseBoundedJson,
    parsePolicyState,
    parseStock,
    parseStoredState,
    positiveQuantitySchema,
    revisionSchema,
    safeLocalizedName,
    serializeState,
    serializeStock,
    stockToInventoryLines,
    type LogisticsChange,
    type LogisticsCommandName,
    type LogisticsInventoryLine,
    type LogisticsItem,
    type LogisticsPolicy,
    type LogisticsShipment,
    type LogisticsState,
    type LocalizedName,
    type WorldView
} from './runtimeMmoommLogisticsState'
import { UpdateFailure } from '../shared/runtimeHelpers'
import type { DbExecutor } from '@universo-react/utils'
import {
    appendRuntimeMmoommWarehouseMovement,
    appendRuntimeMmoommWarehouseTransfer,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommWarehouseInventory
} from './runtimeMmoommInventoryLedger'
import {
    commandConflict,
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readFieldString,
    readString,
    requireField,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import {
    parseShipOperationsItems,
    parseShipOperationsModels,
    parseShipOperationsState,
    type MmoommShipOperationsItemView,
    type MmoommShipOperationsModelView
} from './runtimeMmoommShipOperationsData'
import type {
    MmoommShipOperationsPolicyFitting,
    MmoommShipOperationsPolicyItem,
    MmoommShipOperationsPolicyModel
} from './runtimeMmoommShipOperationsContract'

export { logisticsPayloadSchemas }

type LogisticsRuntime = Readonly<{
    stateRow: MmoommDomainRow | null
    state: LogisticsState
    inventoryRow: MmoommDomainRow | null
    sourceStock: Readonly<Record<string, number>>
    ship: MmoommDomainRow
    source: WorldView
    worlds: readonly WorldView[]
    items: readonly MmoommShipOperationsItemView[]
    currentCarrierCapacityUnits: number
}>
type RuntimeDomainStore = ReturnType<typeof createMmoommDomainStore>
const unitNames: Readonly<Record<string, LocalizedName>> = Object.freeze({
    Kg: { en: 'Kilogram', ru: 'Килограмм' },
    Liter: { en: 'Liter', ru: 'Литр' },
    Unit: { en: 'Unit', ru: 'Штука' },
    M3: { en: 'Cubic meter', ru: 'Кубический метр' }
})

const mapStoreError = (error: unknown): never => {
    if (!(error instanceof MmoommDomainStoreError)) throw error
    if (error.code === 'ROW_NOT_FOUND' || error.code === 'OBJECT_UNAVAILABLE') {
        throw new UpdateFailure(404, { error: 'Runtime object or row was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
    }
    if (error.code === 'ROW_AMBIGUOUS' || error.code === 'ROW_CONFLICT') return commandConflict()
    return commandUnavailable()
}

const requireLogisticsPolicy = (policy: MmoommCommandPolicy): LogisticsPolicy => {
    const candidate = policy as LogisticsPolicy
    if (
        typeof candidate.createMmoommLogisticsState !== 'function' ||
        typeof candidate.transitionMmoommLogisticsShipment !== 'function' ||
        typeof candidate.parseMmoommLogisticsState !== 'function' ||
        typeof candidate.calculateMmoommShipOperationsCargo !== 'function'
    ) {
        return commandUnavailable()
    }
    return candidate
}

const assertScope = (context: MmoommRuntimeCommandContext): void => {
    if (
        !isUuidV7(context.applicationId) ||
        !isValidUuid(context.actorId) ||
        (context.workspaceId !== null && !isUuidV7(context.workspaceId)) ||
        (context.workspacesEnabled && !context.workspaceId) ||
        typeof context.runtimeScopeId !== 'string' ||
        context.runtimeScopeId.length < 1 ||
        context.runtimeScopeId.length > 256
    ) {
        throw new UpdateFailure(403, { error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }
}

const validateField = (object: MmoommDomainObject, codename: string, dataType: string): void => {
    if (object.fields.get(codename)?.dataType !== dataType) commandUnavailable()
}

const assertLogisticsDomainSchema = async (store: RuntimeDomainStore): Promise<void> => {
    const world = await store.resolveObject(OBJECTS.world)
    const ship = await store.resolveObject(OBJECTS.ship)
    const item = await store.resolveObject(OBJECTS.itemDefinition)
    const model = await store.resolveObject(OBJECTS.shipModel)
    const shipOperationsState = await store.resolveObject(OBJECTS.shipOperationsState)
    const productionCatalog = await store.resolveObject(OBJECTS.productionCatalog)
    const logisticsState = await store.resolveObject(OBJECTS.logisticsState)
    const logisticsInventory = await store.resolveObject(OBJECTS.logisticsInventoryState)
    const expected: Array<readonly [MmoommDomainObject, string, string]> = [
        [world, 'Code', 'STRING'],
        [world, 'NameEn', 'STRING'],
        [world, 'NameRu', 'STRING'],
        [world, 'IsDefault', 'BOOLEAN'],
        [ship, 'NameEn', 'STRING'],
        [ship, 'NameRu', 'STRING'],
        [ship, 'OwnerUserId', 'STRING'],
        [ship, 'WorldId', 'REF'],
        [ship, 'ShipModelCode', 'STRING'],
        [item, 'Code', 'STRING'],
        [item, 'NameEn', 'STRING'],
        [item, 'NameRu', 'STRING'],
        [item, 'UnitCode', 'STRING'],
        [item, 'MassGrams', 'NUMBER'],
        [item, 'IsStackable', 'BOOLEAN'],
        [model, 'Code', 'STRING'],
        [model, 'NameEn', 'STRING'],
        [model, 'NameRu', 'STRING'],
        [model, 'CargoMassCapacityGrams', 'NUMBER'],
        [model, 'CargoVolumeCapacityMilliliters', 'NUMBER'],
        [model, 'PowerCapacity', 'NUMBER'],
        [model, 'SlotsJson', 'STRING'],
        [model, 'IsDefault', 'BOOLEAN'],
        [shipOperationsState, 'ShipId', 'REF'],
        [shipOperationsState, 'OwnerUserId', 'STRING'],
        [shipOperationsState, 'ModelCode', 'STRING'],
        [shipOperationsState, 'FittingJson', 'STRING'],
        [shipOperationsState, 'PresetsJson', 'STRING'],
        [productionCatalog, 'Code', 'STRING'],
        [productionCatalog, 'StarterInventoryJson', 'STRING'],
        [logisticsState, 'OwnerUserId', 'STRING'],
        [logisticsState, 'CarrierId', 'REF'],
        [logisticsState, 'SourceLocationId', 'REF'],
        [logisticsState, 'Revision', 'NUMBER'],
        [logisticsState, 'StateJson', 'STRING'],
        [logisticsInventory, 'OwnerUserId', 'STRING'],
        [logisticsInventory, 'LocationId', 'REF'],
        [logisticsInventory, 'StockJson', 'STRING'],
        [logisticsInventory, 'UpdatedAtMs', 'NUMBER']
    ]
    for (const [object, codename, dataType] of expected) validateField(object, codename, dataType)
}

const parseWorlds = async (store: RuntimeDomainStore): Promise<WorldView[]> => {
    const rows = await store.list({ codename: OBJECTS.world, limit: MAX_LOGISTICS_WORLDS + 1, orderBy: 'Code' })
    if (rows.length > MAX_LOGISTICS_WORLDS) return commandUnavailable()
    const worlds: WorldView[] = []
    const ids = new Set<string>()
    const codes = new Set<string>()
    for (const row of rows) {
        const code = readFieldString(row, 'Code')
        if (!isUuidV7(row.id) || !logisticsCodeSchema.safeParse(code).success || ids.has(row.id) || codes.has(code)) {
            return commandUnavailable()
        }
        ids.add(row.id)
        codes.add(code)
        worlds.push({ id: row.id, code, name: safeLocalizedName(row.fields.NameEn, row.fields.NameRu) })
    }
    return worlds
}

const policyItemsForShipOperations = (items: readonly MmoommShipOperationsItemView[]): MmoommShipOperationsPolicyItem[] =>
    items.map((item) => ({
        itemCode: item.itemCode,
        category: item.category,
        unitCode: item.unitCode,
        massGrams: item.massGrams,
        volumeMilliliters: item.volumeMilliliters,
        isStackable: item.isStackable,
        compatibleSlotKinds: item.compatibleSlotKinds,
        allowedShipModelCodes: item.allowedShipModelCodes,
        powerDraw: item.powerDraw,
        cargoMassBonusGrams: item.cargoMassBonusGrams,
        cargoVolumeBonusMilliliters: item.cargoVolumeBonusMilliliters
    }))

const modelForShipPolicy = (model: MmoommShipOperationsModelView): MmoommShipOperationsPolicyModel => ({
    modelCode: model.modelCode,
    cargoMassCapacityGrams: model.cargoMassCapacityGrams,
    cargoVolumeCapacityMilliliters: model.cargoVolumeCapacityMilliliters,
    powerCapacity: model.powerCapacity,
    slots: model.slots.map(({ code, kind, maxPowerDraw }) => ({ code, kind, maxPowerDraw }))
})

const createCarrierProfile = async (input: {
    store: RuntimeDomainStore
    policy: LogisticsPolicy
    ship: MmoommDomainRow
    actorId: string
}): Promise<{
    items: MmoommShipOperationsItemView[]
    itemCatalog: LogisticsItem[]
    capacityUnits: number
}> => {
    const itemRows = await input.store.list({ codename: OBJECTS.itemDefinition, limit: MAX_LOGISTICS_ITEMS + 1, orderBy: 'Code' })
    const modelRows = await input.store.list({ codename: OBJECTS.shipModel, limit: 101, orderBy: 'Code' })
    if (itemRows.length > MAX_LOGISTICS_ITEMS || modelRows.length > 100) return commandUnavailable()
    const items = parseShipOperationsItems(itemRows)
    const models = parseShipOperationsModels(modelRows)
    if (!items || !models) return commandUnavailable()
    const shipStateRow = await input.store.findByField(OBJECTS.shipOperationsState, 'ShipId', input.ship.id, false)
    let modelCode = readString(input.ship.fields.ShipModelCode)
    let fitting: MmoommShipOperationsPolicyFitting | null = null
    if (shipStateRow) {
        if (
            readFieldString(shipStateRow, 'OwnerUserId').toLowerCase() !== input.actorId ||
            readFieldString(shipStateRow, 'ShipId').toLowerCase() !== input.ship.id.toLowerCase()
        ) {
            return commandUnavailable()
        }
        const persistedShipState = parseShipOperationsState(shipStateRow)
        if (!persistedShipState) return commandUnavailable()
        const persistedModelCode = readFieldString(shipStateRow, 'ModelCode')
        if (modelCode && modelCode !== persistedModelCode) return commandUnavailable()
        modelCode = persistedModelCode
        fitting = persistedShipState.fitting
    }
    if (!modelCode) {
        const defaults = modelRows.filter(
            (row) => row.fields.IsDefault === true || row.fields.IsDefault === 't' || row.fields.IsDefault === 1
        )
        if (defaults.length !== 1) return commandUnavailable()
        modelCode = readFieldString(defaults[0]!, 'Code')
    }
    const selectedModel = models.find((model) => model.modelCode === modelCode)
    if (!selectedModel) return commandUnavailable()
    const initialFitting =
        fitting ?? (Object.fromEntries(selectedModel.slots.map((slot) => [slot.code, null])) as MmoommShipOperationsPolicyFitting)
    const calculation = input.policy.calculateMmoommShipOperationsCargo({
        cargo: {},
        fitting: initialFitting,
        model: modelForShipPolicy(selectedModel),
        items: policyItemsForShipOperations(items)
    })
    if (!isPlainRecord(calculation) || calculation.ok !== true || !isPlainRecord(calculation.value)) return commandUnavailable()
    const capacityUnits = calculation.value.massCapacityGrams
    if (!Number.isSafeInteger(capacityUnits) || (capacityUnits as number) < 1) return commandUnavailable()
    const itemCatalog = items
        .filter((item) => item.isStackable)
        .map((item) => {
            if (!unitNames[item.unitCode] || !logisticsCodeSchema.safeParse(item.itemCode).success || item.massGrams < 1) {
                return commandUnavailable()
            }
            return { itemId: item.itemCode, unitId: item.unitCode, capacityUnitsPerUnit: item.massGrams }
        })
        .sort((left, right) => compareCode(left.itemId, right.itemId))
    if (itemCatalog.length === 0 || itemCatalog.length > MAX_LOGISTICS_ITEMS) return commandUnavailable()
    return { items, itemCatalog, capacityUnits: capacityUnits as number }
}

const starterInventory = async (store: RuntimeDomainStore, itemCatalog: readonly LogisticsItem[]): Promise<Record<string, number>> => {
    const catalog = await store.findByField(OBJECTS.productionCatalog, 'Code', 'starter', false)
    if (!catalog) return commandUnavailable()
    const decoded = parseBoundedJson(requireField(catalog, 'StarterInventoryJson'), 256 * 1024)
    const entrySchema = z.object({ itemId: logisticsCodeSchema, unitId: logisticsCodeSchema, quantity: positiveQuantitySchema }).strict()
    const parsed = z.array(entrySchema).max(MAX_LOGISTICS_ITEMS).safeParse(decoded)
    if (!parsed.success) return commandUnavailable()
    const catalogByItem = new Map(itemCatalog.map((item) => [item.itemId, item]))
    const stock: Record<string, number> = Object.create(null) as Record<string, number>
    for (const entry of parsed.data) {
        const item = catalogByItem.get(entry.itemId)
        if (!item || item.unitId !== entry.unitId || Object.prototype.hasOwnProperty.call(stock, entry.itemId)) return commandUnavailable()
        stock[entry.itemId] = entry.quantity
    }
    return stock
}

const listOwnedInventoryRows = async (store: RuntimeDomainStore, actorId: string): Promise<MmoommDomainRow[]> => {
    const rows = await store.listByField({
        codename: OBJECTS.logisticsInventoryState,
        fieldCodename: 'OwnerUserId',
        fieldValue: actorId,
        limit: MAX_LOGISTICS_INVENTORY_ROWS + 1
    })
    if (rows.length > MAX_LOGISTICS_INVENTORY_ROWS) return commandUnavailable()
    return rows
}

const resolveInventoryRow = (rows: readonly MmoommDomainRow[], actorId: string, locationId: string): MmoommDomainRow | null => {
    const matches = rows.filter((row) => readFieldString(row, 'LocationId').toLowerCase() === locationId.toLowerCase())
    if (matches.length > 1) return commandUnavailable()
    const row = matches[0] ?? null
    if (row && readFieldString(row, 'OwnerUserId').toLowerCase() !== actorId) return commandUnavailable()
    return row
}

const buildLogisticsState = (
    policy: LogisticsPolicy,
    input: {
        ownerUserId: string
        sourceLocationId: string
        carrierId: string
        nowMs: number
        carrierCapacityUnits: number
        itemCatalog: readonly LogisticsItem[]
        inventory: readonly LogisticsInventoryLine[]
    }
): LogisticsState => {
    const { nowMs, ...snapshot } = input
    let result: unknown
    try {
        result = policy.createMmoommLogisticsState({
            ...snapshot,
            revision: 0,
            lastUpdatedAtMs: nowMs,
            shipments: [],
            operations: []
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result) || result.ok !== true) return commandUnavailable()
    return parsePolicyState(policy, result.state)
}

const tryRebaseCarrierCapacity = (policy: LogisticsPolicy, state: LogisticsState, capacityUnits: number): LogisticsState | null => {
    if (state.carrierCapacityUnits === capacityUnits) return state
    let result: unknown
    try {
        result = policy.createMmoommLogisticsState({ ...state, carrierCapacityUnits: capacityUnits })
    } catch {
        return null
    }
    if (!isPlainRecord(result) || result.ok !== true) return null
    const rebased = parsePolicyState(policy, result.state)
    if (
        rebased.ownerUserId !== state.ownerUserId ||
        rebased.sourceLocationId !== state.sourceLocationId ||
        rebased.carrierId !== state.carrierId ||
        rebased.revision !== state.revision ||
        rebased.carrierCapacityUnits !== capacityUnits ||
        rebased.lastUpdatedAtMs !== state.lastUpdatedAtMs ||
        JSON.stringify(rebased.itemCatalog) !== JSON.stringify(state.itemCatalog) ||
        JSON.stringify(rebased.inventory) !== JSON.stringify(state.inventory) ||
        JSON.stringify(rebased.shipments) !== JSON.stringify(state.shipments) ||
        JSON.stringify(rebased.operations) !== JSON.stringify(state.operations)
    ) {
        return commandUnavailable()
    }
    return rebased
}

const currentItemCatalogMatches = (left: readonly LogisticsItem[], right: readonly LogisticsItem[]): boolean => {
    const sort = (items: readonly LogisticsItem[]) =>
        [...items]
            .sort((first, second) => compareCode(first.itemId, second.itemId))
            .map(({ itemId, unitId, capacityUnitsPerUnit }) => ({
                itemId,
                unitId,
                capacityUnitsPerUnit
            }))
    return JSON.stringify(sort(left)) === JSON.stringify(sort(right))
}

const parseCanonicalWarehouseStock = (
    stock: Readonly<Record<string, number>>,
    itemCatalog: readonly LogisticsItem[]
): Record<string, number> => parseStock(JSON.stringify(stock), itemCatalog)

const reconcileStateInventory = (
    policy: LogisticsPolicy,
    state: LogisticsState,
    stock: Readonly<Record<string, number>>
): LogisticsState => {
    let result: unknown
    try {
        result = policy.createMmoommLogisticsState({
            ...state,
            inventory: stockToInventoryLines(stock, state.itemCatalog)
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result) || result.ok !== true) return commandUnavailable()
    const reconciled = parsePolicyState(policy, result.state)
    if (
        reconciled.ownerUserId !== state.ownerUserId ||
        reconciled.carrierId !== state.carrierId ||
        reconciled.sourceLocationId !== state.sourceLocationId ||
        reconciled.revision !== state.revision ||
        reconciled.lastUpdatedAtMs !== state.lastUpdatedAtMs ||
        JSON.stringify(reconciled.shipments) !== JSON.stringify(state.shipments) ||
        JSON.stringify(reconciled.operations) !== JSON.stringify(state.operations)
    ) {
        return commandUnavailable()
    }
    return reconciled
}

const loadRuntime = async (input: {
    store: RuntimeDomainStore
    executor: DbExecutor
    policy: LogisticsPolicy
    context: MmoommRuntimeCommandContext
    nowMs: number
}): Promise<LogisticsRuntime> => {
    const { store, executor, policy, context, nowMs } = input
    const actorId = context.actorId.toLowerCase()
    const inventoryContext = {
        executor,
        applicationId: context.applicationId,
        schemaName: context.schemaName,
        actorId,
        workspaceId: context.workspaceId
    }
    await lockRuntimeMmoommInventory(inventoryContext)
    await store.lockAdvisory(`mmoomm-logistics:${context.applicationId}:${context.workspaceId ?? 'global'}:${actorId}`)
    await assertLogisticsDomainSchema(store)

    const stateRow = await store.findByField(OBJECTS.logisticsState, 'OwnerUserId', actorId)
    const carrierId = stateRow ? readFieldString(stateRow, 'CarrierId') : undefined
    const ship = await ensureMmoommStarterShip(store, context, carrierId)
    const shipOwnerId = readFieldString(ship, 'OwnerUserId').toLowerCase()
    if (shipOwnerId !== actorId) return commandUnavailable()
    const sourceLocationId = stateRow ? readFieldString(stateRow, 'SourceLocationId') : readFieldString(ship, 'WorldId')
    if (!isUuidV7(sourceLocationId)) return commandUnavailable()
    const worlds = await parseWorlds(store)
    const source = worlds.find((world) => world.id.toLowerCase() === sourceLocationId.toLowerCase())
    if (!source) return commandUnavailable()
    const profile = await createCarrierProfile({ store, policy, ship, actorId })
    const ownedInventoryRows = await listOwnedInventoryRows(store, actorId)
    const inventoryRow = resolveInventoryRow(ownedInventoryRows, actorId, sourceLocationId)

    let state: LogisticsState
    let sourceStock = parseCanonicalWarehouseStock(
        await readRuntimeMmoommWarehouseInventory(inventoryContext, source.code),
        profile.itemCatalog
    )
    if (inventoryRow) {
        const legacyStock = parseStock(requireField(inventoryRow, 'StockJson'), profile.itemCatalog)
        const legacyEntries = Object.entries(legacyStock).filter(([, quantity]) => quantity > 0)
        if (legacyEntries.length > 0) {
            const sourceObject = await store.resolveObject(OBJECTS.logisticsInventoryState)
            const occurredAtMs = readFieldNumber(inventoryRow, 'UpdatedAtMs')
            for (const [itemCode, quantity] of legacyEntries.sort(([left], [right]) => compareCode(left, right))) {
                await appendRuntimeMmoommWarehouseMovement(inventoryContext, {
                    itemCode,
                    quantityDelta: quantity,
                    locationCode: source.code,
                    sourceObjectId: sourceObject.id,
                    sourceRowId: inventoryRow.id,
                    sourceLineId: `legacy-logistics-inventory:${itemCode}`,
                    occurredAtMs
                })
            }
            sourceStock = parseCanonicalWarehouseStock(
                await readRuntimeMmoommWarehouseInventory(inventoryContext, source.code),
                profile.itemCatalog
            )
        }
    }
    if (stateRow) {
        state = parseStoredState(stateRow, policy, actorId)
        if (
            state.carrierId.toLowerCase() !== ship.id.toLowerCase() ||
            state.sourceLocationId.toLowerCase() !== sourceLocationId.toLowerCase() ||
            !currentItemCatalogMatches(state.itemCatalog, profile.itemCatalog)
        ) {
            return commandUnavailable()
        }
        state = reconcileStateInventory(policy, state, sourceStock)
    } else {
        if (!inventoryRow && Object.keys(sourceStock).length === 0) {
            const starterStock = await starterInventory(store, profile.itemCatalog)
            const sourceObject = await store.resolveObject(OBJECTS.logisticsInventoryState)
            for (const [itemCode, quantity] of Object.entries(starterStock).sort(([left], [right]) => compareCode(left, right))) {
                await appendRuntimeMmoommWarehouseMovement(inventoryContext, {
                    itemCode,
                    quantityDelta: quantity,
                    locationCode: source.code,
                    sourceObjectId: sourceObject.id,
                    sourceRowId: `starter:${context.applicationId}:${actorId}:${sourceLocationId}`,
                    sourceLineId: `starter:${itemCode}`,
                    occurredAtMs: nowMs
                })
            }
            sourceStock = parseCanonicalWarehouseStock(
                await readRuntimeMmoommWarehouseInventory(inventoryContext, source.code),
                profile.itemCatalog
            )
        }
        state = buildLogisticsState(policy, {
            ownerUserId: actorId,
            sourceLocationId,
            carrierId: ship.id,
            nowMs,
            carrierCapacityUnits: profile.capacityUnits,
            itemCatalog: profile.itemCatalog,
            inventory: stockToInventoryLines(sourceStock, profile.itemCatalog)
        })
    }

    return {
        stateRow,
        state,
        inventoryRow,
        sourceStock,
        ship,
        source,
        worlds,
        items: profile.items,
        currentCarrierCapacityUnits: profile.capacityUnits
    }
}

const assertReconnect = async (context: MmoommRuntimeCommandContext): Promise<boolean> => {
    const flightContext = await describeFlightContextForRuntimeScope(
        context.applicationId,
        context.actorId,
        context.workspaceId,
        context.runtimeScopeId
    )
    return flightContext === null
}

const buildSnapshot = (runtime: LogisticsRuntime, reconnectRequired: boolean): PlainRecord => {
    const worldById = new Map(runtime.worlds.map((world) => [world.id.toLowerCase(), world]))
    const itemById = new Map(runtime.items.map((item) => [item.itemCode, item]))
    const unitName = (unitId: string): LocalizedName => {
        const name = unitNames[unitId]
        if (!name) return commandUnavailable()
        return name
    }
    const inventory = runtime.state.inventory
        .filter((line) => line.quantity > 0)
        .slice()
        .sort((left, right) => compareCode(left.itemId, right.itemId))
        .slice(0, MAX_LOGISTICS_SNAPSHOT_INVENTORY)
        .map((line) => {
            const item = itemById.get(line.itemId)
            if (!item || item.unitCode !== line.unitId) return commandUnavailable()
            return {
                itemId: item.itemCode,
                unitId: item.unitCode,
                name: safeLocalizedName(item.name.en, item.name.ru),
                unitName: unitName(item.unitCode),
                quantity: line.quantity,
                capacityUnitsPerUnit: item.massGrams
            }
        })
    const shipments: Array<{
        shipmentId: string
        status: LogisticsShipment['status']
        sourceName: LocalizedName
        destinationName: LocalizedName
        cargo: Array<{ itemId: string; unitId: string; name: LocalizedName; unitName: LocalizedName; quantity: number }>
        capacityUnits: number
    }> = []
    let cargoLineCount = 0
    for (const shipment of runtime.state.shipments.slice(-MAX_LOGISTICS_SNAPSHOT_SHIPMENTS).reverse()) {
        if (cargoLineCount + shipment.cargo.length > MAX_LOGISTICS_SNAPSHOT_CARGO_LINES) break
        const source = worldById.get(shipment.sourceLocationId.toLowerCase())
        const destination = worldById.get(shipment.destinationLocationId.toLowerCase())
        if (!source || !destination) return commandUnavailable()
        const cargo = shipment.cargo.map((line) => {
            const item = itemById.get(line.itemId)
            if (!item || item.unitCode !== line.unitId) return commandUnavailable()
            return {
                itemId: item.itemCode,
                unitId: item.unitCode,
                name: safeLocalizedName(item.name.en, item.name.ru),
                unitName: unitName(item.unitCode),
                quantity: line.quantity
            }
        })
        shipments.push({
            shipmentId: shipment.shipmentId,
            status: shipment.status,
            sourceName: source.name,
            destinationName: destination.name,
            cargo,
            capacityUnits: shipment.capacityUnits
        })
        cargoLineCount += cargo.length
    }
    const destinations = runtime.worlds
        .filter((world) => world.id.toLowerCase() !== runtime.source.id.toLowerCase())
        .map(({ id, code, name }) => ({ locationId: id, code, name }))
    const result = {
        kind: 'snapshot',
        revision: runtime.state.revision,
        reconnectRequired,
        carrier: {
            name: safeLocalizedName(runtime.ship.fields.NameEn, runtime.ship.fields.NameRu),
            capacityUnits: runtime.currentCarrierCapacityUnits
        },
        source: { name: runtime.source.name },
        destinations,
        inventory,
        shipments
    }
    return result
}

const snapshotSchema = z
    .object({
        kind: z.literal('snapshot'),
        revision: revisionSchema,
        reconnectRequired: z.boolean(),
        carrier: z.object({ name: localizedNameSchema, capacityUnits: positiveQuantitySchema }).strict(),
        source: z.object({ name: localizedNameSchema }).strict(),
        destinations: z
            .array(z.object({ locationId: uuidV7Schema, code: logisticsCodeSchema, name: localizedNameSchema }).strict())
            .max(MAX_LOGISTICS_WORLDS),
        inventory: z
            .array(
                z
                    .object({
                        itemId: logisticsCodeSchema,
                        unitId: logisticsCodeSchema,
                        name: localizedNameSchema,
                        unitName: localizedNameSchema,
                        quantity: z.number().int().min(0).max(MAX_LOGISTICS_QUANTITY),
                        capacityUnitsPerUnit: positiveQuantitySchema
                    })
                    .strict()
            )
            .max(MAX_LOGISTICS_SNAPSHOT_INVENTORY),
        shipments: z
            .array(
                z
                    .object({
                        shipmentId: uuidV7Schema,
                        status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
                        sourceName: localizedNameSchema,
                        destinationName: localizedNameSchema,
                        cargo: z
                            .array(
                                z
                                    .object({
                                        itemId: logisticsCodeSchema,
                                        unitId: logisticsCodeSchema,
                                        name: localizedNameSchema,
                                        unitName: localizedNameSchema,
                                        quantity: positiveQuantitySchema
                                    })
                                    .strict()
                            )
                            .min(1)
                            .max(64),
                        capacityUnits: positiveQuantitySchema
                    })
                    .strict()
            )
            .max(MAX_LOGISTICS_SNAPSHOT_SHIPMENTS)
    })
    .strict()

const updateResponseSchema = z.union([
    z
        .object({
            kind: z.literal('updated'),
            shipmentId: uuidV7Schema,
            status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
            revision: z.number().int().min(1).max(MAX_SAFE_INTEGER),
            changed: z.literal(true),
            replayed: z.literal(false)
        })
        .strict(),
    z
        .object({
            kind: z.literal('updated'),
            shipmentId: uuidV7Schema,
            status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
            revision: z.number().int().min(1).max(MAX_SAFE_INTEGER),
            changed: z.literal(false),
            replayed: z.literal(true)
        })
        .strict()
])

const saveInventoryRow = async (input: {
    store: RuntimeDomainStore
    row: MmoommDomainRow | null
    actorId: string
    locationId: string
    stock: Readonly<Record<string, number>>
    nowMs: number
}): Promise<MmoommDomainRow> => {
    const values = {
        OwnerUserId: input.actorId,
        LocationId: input.locationId,
        StockJson: serializeStock(input.stock),
        UpdatedAtMs: input.nowMs
    }
    if (!input.row) return input.store.insert({ codename: OBJECTS.logisticsInventoryState, values })
    if (
        readFieldString(input.row, 'OwnerUserId').toLowerCase() !== input.actorId ||
        readFieldString(input.row, 'LocationId').toLowerCase() !== input.locationId.toLowerCase()
    ) {
        return commandUnavailable()
    }
    return input.store.update({
        codename: OBJECTS.logisticsInventoryState,
        rowId: input.row.id,
        expectedVersion: input.row.version,
        values
    })
}

const applyDeliveredStock = async (input: {
    store: RuntimeDomainStore
    inventoryContext: {
        executor: DbExecutor
        applicationId: string
        schemaName: string
        actorId: string
        workspaceId: string | null
    }
    runtime: LogisticsRuntime
    policyIntent: LogisticsPolicyIntent
    ownedInventoryRows: readonly MmoommDomainRow[]
    itemCatalog: readonly LogisticsItem[]
    actorId: string
    nowMs: number
}): Promise<void> => {
    const source = input.runtime.worlds.find((world) => world.id.toLowerCase() === input.policyIntent.sourceLocationId.toLowerCase())
    const destination = input.runtime.worlds.find(
        (world) => world.id.toLowerCase() === input.policyIntent.destinationLocationId.toLowerCase()
    )
    if (!source || !destination || source.id === destination.id) return commandUnavailable()
    const sourceStock = { ...input.runtime.sourceStock }
    const stock = parseCanonicalWarehouseStock(
        await readRuntimeMmoommWarehouseInventory(input.inventoryContext, destination.code),
        input.itemCatalog
    )
    const row = resolveInventoryRow(input.ownedInventoryRows, input.actorId, destination.id)
    const stateObject = await input.store.resolveObject(OBJECTS.logisticsState)
    for (const cargo of input.policyIntent.cargo) {
        const item = input.itemCatalog.find((candidate) => candidate.itemId === cargo.itemId)
        if (!item || item.unitId !== cargo.unitId || item.capacityUnitsPerUnit !== cargo.capacityUnitsPerUnit) return commandUnavailable()
        const available = sourceStock[cargo.itemId] ?? 0
        if (available < cargo.quantity) return commandConflict()
        const remaining = available - cargo.quantity
        if (remaining === 0) delete sourceStock[cargo.itemId]
        else sourceStock[cargo.itemId] = remaining
        const updated = (stock[cargo.itemId] ?? 0) + cargo.quantity
        if (!Number.isSafeInteger(updated) || updated > MAX_LOGISTICS_QUANTITY) return commandConflict()
        stock[cargo.itemId] = updated
        const transfer = await appendRuntimeMmoommWarehouseTransfer(input.inventoryContext, {
            itemCode: cargo.itemId,
            quantity: cargo.quantity,
            sourceLocationCode: source.code,
            destinationLocationCode: destination.code,
            sourceObjectId: stateObject.id,
            sourceRowId: input.policyIntent.shipmentId,
            occurredAtMs: input.nowMs
        })
        if (transfer.length !== 2) return commandUnavailable()
    }
    await saveInventoryRow({
        store: input.store,
        row,
        actorId: input.actorId,
        locationId: input.policyIntent.destinationLocationId,
        stock,
        nowMs: input.nowMs
    })
}

const executeSnapshot = async (input: {
    store: RuntimeDomainStore
    executor: DbExecutor
    policy: LogisticsPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const runtime = await loadRuntime(input)
    const reconnectRequired = await assertReconnect(input.context)
    const snapshot = snapshotSchema.safeParse(buildSnapshot(runtime, reconnectRequired))
    if (!snapshot.success) return commandUnavailable()
    return { response: commandResponse(input.command.operationId, snapshot.data as unknown as PlainRecord) }
}

const executeUpdate = async (input: {
    store: RuntimeDomainStore
    executor: DbExecutor
    policy: LogisticsPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const parsedPayload = logisticsPayloadSchemas['mmoomm.logistics.update'].safeParse(input.payload)
    if (!parsedPayload.success) {
        throw new UpdateFailure(400, { error: 'Runtime command payload is invalid', code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' })
    }
    if (await assertReconnect(input.context)) {
        throw new UpdateFailure(409, {
            error: 'Reconnect to the MMOOMM runtime before changing logistics',
            code: 'RUNTIME_LOGISTICS_RECONNECT_REQUIRED'
        })
    }

    const runtime = await loadRuntime(input)
    const change = parsedPayload.data.change as LogisticsChange
    if (
        change.type === 'reserve' &&
        !runtime.worlds.some((world) => world.id.toLowerCase() === change.destinationLocationId.toLowerCase())
    ) {
        return commandConflict()
    }
    const rebasedState = tryRebaseCarrierCapacity(input.policy, runtime.state, runtime.currentCarrierCapacityUnits)
    // A lower fitted capacity may invalidate active reservations; allow their cancellation/delivery, but block new reservations and dispatches.
    if ((change.type === 'reserve' || change.type === 'dispatch') && !rebasedState) return commandConflict()
    const transitionState = rebasedState ?? runtime.state
    const shipmentId = change.type === 'reserve' ? input.command.operationId : change.shipmentId
    const previousShipment = transitionState.shipments.find((shipment) => shipment.shipmentId === shipmentId)
    const needsTransitDuration =
        change.type === 'dispatch' ||
        (change.type === 'deliver' && previousShipment?.status === 'in_transit' && previousShipment.deliveryAvailableAtMs === undefined)
    let transitDurationMs: number | undefined
    if (needsTransitDuration) {
        const configuredDuration = process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS
        const durationValue =
            configuredDuration === undefined
                ? DEFAULT_LOGISTICS_TRANSIT_DURATION_MS
                : /^[1-9]\d*$/u.test(configuredDuration)
                ? Number(configuredDuration)
                : Number.NaN
        const parsedDuration = logisticsTransitDurationSchema.safeParse(durationValue)
        if (!parsedDuration.success) {
            throw new UpdateFailure(500, {
                error: 'MMOOMM logistics transit policy is misconfigured',
                code: 'RUNTIME_LOGISTICS_POLICY_CONFIG_INVALID'
            })
        }
        transitDurationMs = parsedDuration.data
    }
    if (change.type === 'deliver' && previousShipment?.status === 'in_transit') {
        const dispatchedAtMs = previousShipment.dispatchedAtMs
        if (!Number.isSafeInteger(dispatchedAtMs) || (dispatchedAtMs as number) < 0) return commandUnavailable()
        const deliveryAvailableAtMs =
            previousShipment.deliveryAvailableAtMs ??
            (transitDurationMs === undefined ? undefined : (dispatchedAtMs as number) + transitDurationMs)
        if (!Number.isSafeInteger(deliveryAvailableAtMs) || (deliveryAvailableAtMs as number) < (dispatchedAtMs as number)) {
            return commandUnavailable()
        }
        if (input.nowMs < (deliveryAvailableAtMs as number)) {
            throw new UpdateFailure(409, {
                error: 'Shipment transit has not completed',
                code: 'RUNTIME_LOGISTICS_TRANSIT_NOT_COMPLETE'
            })
        }
    }
    const policyCommand = {
        type: change.type,
        operationId: input.command.operationId,
        actorUserId: input.context.actorId.toLowerCase(),
        carrierId: transitionState.carrierId,
        expectedRevision: parsedPayload.data.expectedRevision,
        nowMs: input.nowMs,
        shipmentId,
        ...(change.type === 'reserve' ? { destinationLocationId: change.destinationLocationId, cargo: change.cargo } : {})
    }

    let rawTransition: unknown
    try {
        rawTransition =
            transitDurationMs === undefined
                ? input.policy.transitionMmoommLogisticsShipment(transitionState, policyCommand)
                : input.policy.transitionMmoommLogisticsShipment(transitionState, policyCommand, { transitDurationMs })
    } catch {
        return commandUnavailable()
    }
    const transition = parseTransition(input.policy, rawTransition, parsedPayload.data.expectedRevision)
    if (transition.state.ownerUserId.toLowerCase() !== input.context.actorId.toLowerCase()) return commandUnavailable()
    if (
        transition.shipment.shipmentId !== shipmentId ||
        transition.state.carrierId !== runtime.state.carrierId ||
        transition.state.sourceLocationId !== runtime.state.sourceLocationId
    ) {
        return commandUnavailable()
    }
    if (!transition.changed) {
        return {
            response: commandResponse(
                input.command.operationId,
                updateResponseSchema.parse({
                    kind: 'updated',
                    shipmentId: transition.shipment.shipmentId,
                    status: transition.shipment.status,
                    revision: transition.state.revision,
                    changed: false,
                    replayed: true
                }) as unknown as PlainRecord
            )
        }
    }

    if (transition.state.revision !== runtime.state.revision + 1 || transition.shipment.sourceLocationId !== runtime.source.id) {
        return commandUnavailable()
    }
    if (change.type === 'dispatch') {
        const expectedDeliveryAvailableAtMs = transitDurationMs === undefined ? Number.NaN : input.nowMs + transitDurationMs
        if (
            !Number.isSafeInteger(expectedDeliveryAvailableAtMs) ||
            transition.shipment.dispatchedAtMs !== input.nowMs ||
            transition.shipment.deliveryAvailableAtMs !== expectedDeliveryAvailableAtMs
        ) {
            return commandUnavailable()
        }
    }
    if (change.type === 'deliver' && previousShipment?.status === 'in_transit') {
        const dispatchedAtMs = previousShipment.dispatchedAtMs
        const minimumDeliveryTime =
            previousShipment.deliveryAvailableAtMs ??
            (transitDurationMs === undefined || dispatchedAtMs === undefined ? Number.NaN : dispatchedAtMs + transitDurationMs)
        if (
            !Number.isSafeInteger(minimumDeliveryTime) ||
            transition.shipment.deliveredAtMs !== input.nowMs ||
            transition.shipment.deliveredAtMs < minimumDeliveryTime
        ) {
            return commandUnavailable()
        }
    }
    if (
        transition.intent &&
        (transition.intent.operationId !== input.command.operationId ||
            transition.intent.shipmentId !== transition.shipment.shipmentId ||
            transition.intent.ownerUserId.toLowerCase() !== input.context.actorId.toLowerCase() ||
            transition.intent.carrierId !== runtime.state.carrierId ||
            transition.intent.sourceLocationId !== runtime.state.sourceLocationId ||
            transition.intent.destinationLocationId !== transition.shipment.destinationLocationId ||
            transition.intent.capacityUnits !== transition.shipment.capacityUnits ||
            JSON.stringify(transition.intent.cargo) !== JSON.stringify(transition.shipment.cargo))
    ) {
        return commandUnavailable()
    }
    if (
        (change.type === 'reserve' && transition.intent !== null) ||
        (change.type === 'dispatch' && transition.intent?.type !== 'dispatch_logistics_shipment') ||
        (change.type === 'deliver' && transition.intent?.type !== 'deliver_logistics_shipment') ||
        (change.type === 'cancel' && transition.intent && transition.intent.type !== 'cancel_logistics_shipment')
    ) {
        return commandUnavailable()
    }
    if (change.type === 'cancel') {
        const previousShipment = runtime.state.shipments.find((shipment) => shipment.shipmentId === change.shipmentId)
        if (
            (previousShipment?.status === 'in_transit' && transition.intent?.type !== 'cancel_logistics_shipment') ||
            (previousShipment?.status === 'reserved' && transition.intent !== null)
        ) {
            return commandUnavailable()
        }
    }

    const stateJson = serializeState(transition.state)
    const currentSourceStock = inventoryLinesToStock(transition.state.inventory)
    let savedStateRow: MmoommDomainRow
    if (runtime.stateRow) {
        savedStateRow = await input.store.update({
            codename: OBJECTS.logisticsState,
            rowId: runtime.stateRow.id,
            expectedVersion: runtime.stateRow.version,
            values: { Revision: transition.state.revision, StateJson: stateJson }
        })
    } else {
        savedStateRow = await input.store.insert({
            codename: OBJECTS.logisticsState,
            values: {
                OwnerUserId: input.context.actorId.toLowerCase(),
                CarrierId: runtime.state.carrierId,
                SourceLocationId: runtime.state.sourceLocationId,
                Revision: transition.state.revision,
                StateJson: stateJson
            }
        })
    }
    if (!isUuidV7(savedStateRow.id) || readFieldNumber(savedStateRow, 'Revision') !== transition.state.revision) {
        return commandUnavailable()
    }

    const storedSourceStock = runtime.inventoryRow
        ? parseStock(requireField(runtime.inventoryRow, 'StockJson'), runtime.state.itemCatalog)
        : null
    const sourceRow =
        !storedSourceStock || canonicalStockJson(storedSourceStock) !== canonicalStockJson(currentSourceStock)
            ? await saveInventoryRow({
                  store: input.store,
                  row: runtime.inventoryRow,
                  actorId: input.context.actorId.toLowerCase(),
                  locationId: runtime.state.sourceLocationId,
                  stock: currentSourceStock,
                  nowMs: input.nowMs
              })
            : runtime.inventoryRow
    if (!sourceRow) return commandUnavailable()
    if (readFieldString(sourceRow, 'OwnerUserId').toLowerCase() !== input.context.actorId.toLowerCase()) return commandUnavailable()

    if (transition.intent?.type === 'deliver_logistics_shipment') {
        const ownedInventoryRows = await listOwnedInventoryRows(input.store, input.context.actorId.toLowerCase())
        await applyDeliveredStock({
            store: input.store,
            inventoryContext: {
                executor: input.executor,
                applicationId: input.context.applicationId,
                schemaName: input.context.schemaName,
                actorId: input.context.actorId.toLowerCase(),
                workspaceId: input.context.workspaceId
            },
            runtime,
            policyIntent: transition.intent,
            ownedInventoryRows,
            itemCatalog: transition.state.itemCatalog,
            actorId: input.context.actorId.toLowerCase(),
            nowMs: input.nowMs
        })
    }

    const updateResult = updateResponseSchema.parse({
        kind: 'updated',
        shipmentId: transition.shipment.shipmentId,
        status: transition.shipment.status,
        revision: transition.state.revision,
        changed: true,
        replayed: false
    })
    return {
        response: commandResponse(input.command.operationId, updateResult as unknown as PlainRecord),
        outboxEvent: {
            operationId: input.command.operationId,
            applicationId: input.context.applicationId,
            workspaceId: input.context.workspaceId,
            aggregateType: 'logistics_state',
            aggregateId: savedStateRow.id,
            eventType: 'mmoomm.logistics.shipment.updated',
            payload: {
                shipmentId: transition.shipment.shipmentId,
                revision: transition.state.revision,
                status: transition.shipment.status,
                runtimeScopeId: input.context.runtimeScopeId
            }
        }
    }
}

export const executeMmoommLogisticsCommand = async (input: {
    store: RuntimeDomainStore
    executor: DbExecutor
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    if (
        !input.command.commandName.startsWith('mmoomm.logistics.') ||
        !isUuidV7(input.command.operationId) ||
        !Number.isSafeInteger(input.nowMs) ||
        input.nowMs < 0
    ) {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    assertScope(input.context)
    const policy = requireLogisticsPolicy(input.policy)
    const payloadSchema = logisticsPayloadSchemas[input.command.commandName as LogisticsCommandName]
    const parsedPayload = payloadSchema.safeParse(input.payload)
    if (!parsedPayload.success) {
        throw new UpdateFailure(400, { error: 'Runtime command payload is invalid', code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' })
    }

    try {
        if (input.command.commandName === 'mmoomm.logistics.snapshot') {
            return await executeSnapshot({ ...input, policy })
        }
        return await executeUpdate({ ...input, policy, payload: parsedPayload.data as PlainRecord })
    } catch (error) {
        return mapStoreError(error)
    }
}
