import { z } from 'zod'
import type { DbExecutor } from '@universo-react/utils'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { createRuntimeMmoommShipOperationsStore, MMOOMM_SHIP_OPERATIONS_OBJECTS } from '../persistence/runtimeMmoommShipOperationsStore'
import {
    appendRuntimeMmoommInventoryMovement,
    appendRuntimeMmoommWarehouseMovement,
    readRuntimeMmoommInventory
} from './runtimeMmoommInventoryLedger'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import {
    parseShipOperationsItems,
    parseShipOperationsModels,
    parseShipOperationsState,
    normalizeShipOperationsCargoQuantity,
    readShipOperationsBoolean,
    readShipOperationsString,
    type MmoommShipOperationsPersistedState
} from './runtimeMmoommShipOperationsData'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import { isPlainRecord, OBJECTS, readString, type PlainRecord } from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext } from './runtimeMmoommCommandTypes'

const MAX_SHIP_STATE_JSON_BYTES = 64 * 1024
const cargoCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u)
const cargoSchema = z.record(
    cargoCodeSchema,
    z
        .number()
        .min(0.001)
        .max(1_000_000)
        .refine((quantity) => normalizeShipOperationsCargoQuantity(quantity) !== null)
        .transform((quantity) => normalizeShipOperationsCargoQuantity(quantity) as number)
)
const resourceAmountsSchema = z.record(cargoCodeSchema, z.number().int().min(0).max(1_000_000))

type DomainStore = ReturnType<typeof createMmoommDomainStore>
type ShipRuntime = Readonly<{
    ship: MmoommDomainRow
    stateRow: MmoommDomainRow | null
    state: MmoommShipOperationsPersistedState & Readonly<{ cargo: Record<string, number> }>
    items: NonNullable<ReturnType<typeof parseShipOperationsItems>>
    model: NonNullable<ReturnType<typeof parseShipOperationsModels>>[number]
}>

const inventoryFailure = (code: string, statusCode = 409): never => {
    throw new UpdateFailure(statusCode, {
        error:
            code === 'REMOTE_FACTORY_SHIP_WORLD_MISMATCH'
                ? 'Ship and factory must be in the same world'
                : 'Factory inventory transfer is unavailable',
        code: `RUNTIME_${code}`
    })
}

const serializeState = (value: unknown): string => {
    const serialized = JSON.stringify(value)
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_SHIP_STATE_JSON_BYTES) {
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    }
    return serialized
}

const mapStoreFailure = (error: unknown): never => {
    if (error instanceof MmoommDomainStoreError) {
        if (error.code === 'ROW_NOT_FOUND' || error.code === 'OBJECT_UNAVAILABLE') {
            throw new UpdateFailure(404, { error: 'Runtime object or row was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
        }
        if (error.code === 'ROW_AMBIGUOUS' || error.code === 'ROW_CONFLICT') {
            return inventoryFailure('REMOTE_FACTORY_INVENTORY_CONFLICT')
        }
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    }
    throw error
}

const buildEmptyState = (model: NonNullable<ReturnType<typeof parseShipOperationsModels>>[number]): MmoommShipOperationsPersistedState => ({
    fitting: Object.fromEntries(model.slots.map((slot) => [slot.code, null])),
    presets: []
})

const loadShipRuntime = async (input: {
    domain: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    siteWorldId: string
    nowMs: number
    createIfMissing: boolean
}): Promise<ShipRuntime> => {
    const { domain, executor, context, siteWorldId, nowMs, createIfMissing } = input
    let ship: MmoommDomainRow
    try {
        if (createIfMissing) {
            ship = await ensureMmoommStarterShip(domain, context)
        } else {
            const existing = await domain.findByField('FlightShip', 'OwnerUserId', context.actorId, false)
            ship = existing ?? inventoryFailure('REMOTE_FACTORY_SHIP_UNAVAILABLE')
        }
    } catch (error) {
        return mapStoreFailure(error)
    }

    if (readString(ship.fields.OwnerUserId) !== context.actorId) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    if (readString(ship.fields.ActiveTransferId)) return inventoryFailure('REMOTE_FACTORY_SHIP_IN_TRANSIT')
    const shipWorldId = readString(ship.fields.WorldId)
    if (!shipWorldId || shipWorldId !== siteWorldId) return inventoryFailure('REMOTE_FACTORY_SHIP_WORLD_MISMATCH')

    const shipStore = createRuntimeMmoommShipOperationsStore(domain)
    let [itemRows, modelRows, stateRow] = await Promise.all([
        shipStore.listItems(),
        shipStore.listModels(),
        shipStore.getShipState(ship.id)
    ])
    if (itemRows.length > 500 || modelRows.length > 100) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    const items = parseShipOperationsItems(itemRows)
    const models = parseShipOperationsModels(modelRows)
    if (!items || !models) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)

    const requestedModelCode = stateRow ? readShipOperationsString(stateRow, 'ModelCode') : readString(ship.fields.ShipModelCode)
    if (stateRow && readShipOperationsString(stateRow, 'OwnerUserId') !== context.actorId) {
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    }
    const defaultModels = modelRows.filter((row) => readShipOperationsBoolean(row, 'IsDefault') === true)
    const modelCode = requestedModelCode ?? (defaultModels.length === 1 ? readShipOperationsString(defaultModels[0]!, 'Code') : null)
    const model = modelCode ? models.find((candidate) => candidate.modelCode === modelCode) : undefined
    if (!model || (stateRow && readShipOperationsString(stateRow, 'ModelCode') !== model.modelCode)) {
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    }

    let state = stateRow ? parseShipOperationsState(stateRow) : null
    if (stateRow && !state) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    state ??= buildEmptyState(model)
    if (!stateRow && createIfMissing) {
        stateRow = await shipStore.insertShipState({
            ShipId: ship.id,
            OwnerUserId: context.actorId,
            ModelCode: model.modelCode,
            FittingJson: serializeState(state.fitting),
            PresetsJson: serializeState(state.presets),
            UpdatedAtMs: nowMs
        })
    }
    const cargo = await readRuntimeMmoommInventory({ executor, ...context })
    return { ship, stateRow, state: { ...state, cargo }, items, model }
}

const assertCargoWithinModel = (
    policy: MmoommCommandPolicy,
    runtime: ShipRuntime,
    cargo: Readonly<Record<string, number>>
): Record<string, number> => {
    const calculateCargo = policy.calculateMmoommShipOperationsCargo
    if (typeof calculateCargo !== 'function') return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    const result = calculateCargo({
        cargo,
        fitting: runtime.state.fitting,
        model: {
            modelCode: runtime.model.modelCode,
            cargoMassCapacityGrams: runtime.model.cargoMassCapacityGrams,
            cargoVolumeCapacityMilliliters: runtime.model.cargoVolumeCapacityMilliliters,
            powerCapacity: runtime.model.powerCapacity,
            slots: runtime.model.slots.map(({ code, kind, maxPowerDraw }) => ({ code, kind, maxPowerDraw }))
        },
        items: runtime.items.map(({ name: _name, ...item }) => item)
    })
    if (!isPlainRecord(result)) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    if (result.ok !== true) {
        const code = readString(result.code)
        return inventoryFailure(
            code === 'CARGO_MASS_LIMIT'
                ? 'REMOTE_FACTORY_CARGO_MASS_LIMIT'
                : code === 'CARGO_VOLUME_LIMIT'
                ? 'REMOTE_FACTORY_CARGO_VOLUME_LIMIT'
                : 'REMOTE_FACTORY_INVENTORY_UNAVAILABLE'
        )
    }
    if (!isPlainRecord(result.value) || !isPlainRecord(result.value.cargo))
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    const parsed = cargoSchema.safeParse(result.value.cargo)
    if (!parsed.success) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    return parsed.data
}

const toNextCargo = (
    runtime: ShipRuntime,
    changes: Readonly<Record<string, number>>,
    direction: 'debit' | 'credit'
): Record<string, number> => {
    const items = new Map(runtime.items.map((item) => [item.itemCode, item]))
    const next = { ...runtime.state.cargo }
    for (const [itemCode, quantity] of Object.entries(changes)) {
        const item = items.get(itemCode)
        if (!item || !Number.isSafeInteger(quantity) || quantity < 0 || (!item.isStackable && quantity > 1)) {
            return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
        }
        if (quantity === 0) continue
        const current = next[itemCode] ?? 0
        if (direction === 'debit') {
            if (current < quantity) return inventoryFailure('REMOTE_FACTORY_INSUFFICIENT_SUPPLIES')
            const remaining = current - quantity
            if (remaining === 0) delete next[itemCode]
            else next[itemCode] = remaining
        } else {
            const updated = current + quantity
            if (!Number.isSafeInteger(updated) || updated > 1_000_000) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE')
            next[itemCode] = updated
        }
    }
    return next
}

export const applyRemoteFactoryInventoryCommand = async (input: {
    domain: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: PlainRecord
    operationId: string
    factoryId: string
    siteWorldId: string
    siteCode: string
    warehouseLocationCode: string
    nowMs: number
}): Promise<void> => {
    const { domain, executor, context, policy, command, operationId, factoryId, siteWorldId, siteCode, warehouseLocationCode, nowMs } =
        input
    if (command.operationId !== operationId || command.factoryId !== factoryId || command.ownerUserId !== context.actorId) {
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    }

    let changes: Record<string, number>
    let direction: 'debit' | 'credit'
    let eventType: string
    if (command.type === 'debit_owner_factory_supplies') {
        const resourcesResult = resourceAmountsSchema.safeParse(command.resources)
        const powerUnits = command.powerUnits
        const fuelUnits = command.fuelUnits
        if (
            !resourcesResult.success ||
            !Number.isSafeInteger(powerUnits) ||
            !Number.isSafeInteger(fuelUnits) ||
            (powerUnits as number) < 0 ||
            (fuelUnits as number) < 0
        ) {
            return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
        }
        changes = { ...resourcesResult.data }
        if ((powerUnits as number) > 0) changes.POWER_CELL = (changes.POWER_CELL ?? 0) + (powerUnits as number)
        if ((fuelUnits as number) > 0) changes.FUEL = (changes.FUEL ?? 0) + (fuelUnits as number)
        if (
            Object.keys(changes).length === 0 ||
            Object.values(changes).some((quantity) => !Number.isSafeInteger(quantity) || quantity < 1)
        ) {
            return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
        }
        direction = 'debit'
        eventType = 'remote_factory_supplies_sent'
    } else if (command.type === 'credit_owner_factory_output') {
        const resourceId = typeof command.resourceId === 'string' ? command.resourceId : null
        const units = typeof command.units === 'number' ? command.units : null
        if (
            resourceId === null ||
            !cargoCodeSchema.safeParse(resourceId).success ||
            units === null ||
            !Number.isSafeInteger(units) ||
            units < 1
        ) {
            return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
        }
        changes = { [resourceId]: units }
        direction = 'credit'
        eventType = 'remote_factory_output_received'
    } else {
        return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    }

    if (command.type === 'credit_owner_factory_output') {
        const itemRows = await createRuntimeMmoommShipOperationsStore(domain).listItems()
        const items = parseShipOperationsItems(itemRows)
        const item = items?.find((candidate) => candidate.itemCode === command.resourceId)
        if (!item || !item.isStackable) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
        const factoryStateObject = await domain.resolveObject(OBJECTS.remoteFactoryState)
        await appendRuntimeMmoommWarehouseMovement(
            { executor, ...context },
            {
                itemCode: command.resourceId as string,
                quantityDelta: command.units as number,
                locationCode: warehouseLocationCode,
                sourceObjectId: factoryStateObject.id,
                sourceRowId: operationId,
                sourceLineId: `remote-factory:${factoryId}:${command.resourceId}`,
                occurredAtMs: nowMs
            }
        )
        return
    }

    const runtime = await loadShipRuntime({ domain, executor, context, siteWorldId, nowMs, createIfMissing: true })
    const cargo = toNextCargo(runtime, changes, direction)
    assertCargoWithinModel(policy, runtime, cargo)
    if (!runtime.stateRow) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    const shipStore = createRuntimeMmoommShipOperationsStore(domain)
    const journalObject = await domain.resolveObject(MMOOMM_SHIP_OPERATIONS_OBJECTS.journal)
    await shipStore.appendJournal(operationId, {
        OperationId: operationId,
        ActorUserId: context.actorId,
        ShipId: runtime.ship.id,
        StationId: null,
        EventType: eventType,
        DetailsJson: serializeState({ factoryId, items: changes, modelCode: runtime.model.modelCode }),
        OccurredAtMs: nowMs
    })
    for (const [itemCode, quantity] of Object.entries(changes).sort(([left], [right]) => left.localeCompare(right))) {
        if (quantity === 0) continue
        await appendRuntimeMmoommInventoryMovement(
            { executor, ...context },
            {
                itemCode,
                quantityDelta: direction === 'debit' ? -quantity : quantity,
                stationCode: siteCode,
                sourceObjectId: journalObject.id,
                sourceRowId: operationId,
                sourceLineId: `remote-factory:${itemCode}`,
                occurredAtMs: nowMs
            }
        )
    }
    await shipStore.updateShipState(runtime.stateRow, {
        FittingJson: serializeState(runtime.state.fitting),
        PresetsJson: serializeState(runtime.state.presets),
        UpdatedAtMs: nowMs
    })
}

export const readRemoteFactoryOwnerInventory = async (input: {
    domain: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
}): Promise<ReadonlyArray<{ itemCode: string; name: { en: string; ru: string }; quantity: number }>> => {
    const { domain, executor, context } = input
    const [itemRows, cargo] = await Promise.all([
        createRuntimeMmoommShipOperationsStore(domain).listItems(),
        readRuntimeMmoommInventory({ executor, ...context })
    ])
    const items = parseShipOperationsItems(itemRows)
    if (!items) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    const itemsByCode = new Map(items.map((item) => [item.itemCode, item]))
    return Object.entries(cargo)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([itemCode, quantity]) => {
            const item = itemsByCode.get(itemCode)
            if (!item) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
            return { itemCode, name: item.name, quantity }
        })
}

export const readRemoteFactoryItemCatalog = async (
    domain: DomainStore
): Promise<ReadonlyArray<{ itemCode: string; name: { en: string; ru: string } }>> => {
    const rows = await createRuntimeMmoommShipOperationsStore(domain).listItems()
    const items = parseShipOperationsItems(rows)
    if (!items) return inventoryFailure('REMOTE_FACTORY_INVENTORY_UNAVAILABLE', 503)
    return items.map(({ itemCode, name }) => ({ itemCode, name }))
}
