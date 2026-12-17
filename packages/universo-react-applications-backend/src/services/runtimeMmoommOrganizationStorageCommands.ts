import { Buffer } from 'node:buffer'
import { generateUuidV7, type DbExecutor } from '@universo-react/utils'
import { MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import { createRuntimeMmoommShipOperationsStore } from '../persistence/runtimeMmoommShipOperationsStore'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import {
    parseShipOperationsItems,
    parseShipOperationsModels,
    parseShipOperationsState,
    readShipOperationsBoolean,
    readShipOperationsString,
    type MmoommShipOperationsPersistedState
} from './runtimeMmoommShipOperationsData'
import type { DomainStore, ItemDefinition } from './runtimeMmoommOrganizationData'
import { loadOrganizationAggregate, MMOOMM_ORGANIZATION_OBJECTS, readItemCatalog, shipCargoSchema } from './runtimeMmoommOrganizationData'
import { persistSnapshot } from './runtimeMmoommOrganizationPersistence'
import type { MmoommOrganizationCommandName, MmoommOrganizationPolicyBridge } from './runtimeMmoommOrganizationCommandContract'
import { executeMutation } from './runtimeMmoommOrganizationJournal'
import { organizationFailure, policyCall, storeFailure } from './runtimeMmoommOrganizationCommandSupport'
import {
    appendRuntimeMmoommInventoryMovement,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory,
    type RuntimeMmoommInventoryContext
} from './runtimeMmoommInventoryLedger'

const MAX_SHIP_STATE_JSON_BYTES = 64 * 1024

const serializeShipState = (value: unknown): string => {
    const serialized = JSON.stringify(value)
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_SHIP_STATE_JSON_BYTES) {
        return organizationFailure('unavailable', 503, 'SHIP_STATE_INVALID')
    }
    return serialized
}

const transferShipCargoForOrganizationStorage = async (params: {
    domain: DomainStore
    inventoryContext: RuntimeMmoommInventoryContext
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    organizationId: string
    shipCargo: Record<string, number>
    item: ItemDefinition
    quantity: number
    direction: 'deposit' | 'withdraw'
    currentOrganizationQuantity: number
    nextOrganizationQuantity: number
    nowMs: number
}): Promise<void> => {
    const shipStore = createRuntimeMmoommShipOperationsStore(params.domain)
    let ship: MmoommDomainRow
    try {
        ship = await ensureMmoommStarterShip(params.domain, params.context)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'ROW_NOT_FOUND') {
            organizationFailure('unavailable', 409, 'SHIP_NOT_FOUND')
        }
        if (error instanceof UpdateFailure) throw error
        return storeFailure(error)
    }
    if (readShipOperationsString(ship, 'OwnerUserId') !== params.context.actorId) {
        organizationFailure('permission_denied', 403, 'SHIP_NOT_OWNED')
    }
    if (readShipOperationsString(ship, 'ActiveTransferId')) {
        organizationFailure('conflict', 409, 'SHIP_IN_TRANSIT')
    }

    const [itemRows, modelRows, stateRow] = await Promise.all([
        shipStore.listItems(),
        shipStore.listModels(),
        shipStore.getShipState(ship.id)
    ])
    const items = parseShipOperationsItems(itemRows)
    const models = parseShipOperationsModels(modelRows)
    if (!items || !models) return organizationFailure('unavailable', 503, 'SHIP_CATALOG_INVALID')
    const selectedItem = items.find((entry) => entry.itemCode === params.item.code)
    if (!selectedItem || selectedItem.unitCode !== params.item.unitCode) {
        return organizationFailure('unavailable', 503, 'ITEM_CATALOG_MISMATCH')
    }

    let modelCode = stateRow ? readShipOperationsString(stateRow, 'ModelCode') : readShipOperationsString(ship, 'ShipModelCode')
    if (stateRow && readShipOperationsString(stateRow, 'OwnerUserId') !== params.context.actorId) {
        organizationFailure('unavailable', 503, 'SHIP_STATE_INVALID')
    }
    if (stateRow && readShipOperationsString(ship, 'ShipModelCode') && readShipOperationsString(ship, 'ShipModelCode') !== modelCode) {
        organizationFailure('unavailable', 503, 'SHIP_CATALOG_MISMATCH')
    }
    if (!modelCode) {
        const defaults = modelRows.filter((row) => readShipOperationsBoolean(row, 'IsDefault') === true)
        const defaultModel = defaults[0]
        if (defaults.length !== 1 || !defaultModel) return organizationFailure('unavailable', 503, 'SHIP_MODEL_UNAVAILABLE')
        modelCode = readShipOperationsString(defaultModel, 'Code')
    }
    const model = models.find((candidate) => candidate.modelCode === modelCode)
    if (!model) return organizationFailure('unavailable', 503, 'SHIP_MODEL_UNAVAILABLE')

    let state: MmoommShipOperationsPersistedState
    if (stateRow) {
        const parsedState = parseShipOperationsState(stateRow)
        if (!parsedState) return organizationFailure('unavailable', 503, 'SHIP_STATE_INVALID')
        state = parsedState
    } else {
        state = {
            fitting: Object.fromEntries(model.slots.map((slot) => [slot.code, null])),
            presets: []
        }
    }

    const parsedShipCargo = shipCargoSchema.safeParse(params.shipCargo)
    if (!parsedShipCargo.success) return organizationFailure('unavailable', 503, 'SHIP_CARGO_INVALID')
    const shipCargo = { ...parsedShipCargo.data }
    if (Object.keys(shipCargo).some((itemCode) => !items.some((entry) => entry.itemCode === itemCode))) {
        return organizationFailure('unavailable', 503, 'SHIP_CARGO_INVALID')
    }
    const organizationStock = params.currentOrganizationQuantity > 0 ? { [params.item.code]: params.currentOrganizationQuantity } : {}
    const policyItems = items.map(({ name: _name, ...item }) => item)
    const policyModel = {
        modelCode: model.modelCode,
        cargoMassCapacityGrams: model.cargoMassCapacityGrams,
        cargoVolumeCapacityMilliliters: model.cargoVolumeCapacityMilliliters,
        powerCapacity: model.powerCapacity,
        slots: model.slots.map(({ code, kind, maxPowerDraw }) => ({ code, kind, maxPowerDraw }))
    }
    const transfer = params.policy.transferMmoommShipInventory({
        shipCargo,
        stationStock: organizationStock,
        itemCode: params.item.code,
        quantity: params.quantity,
        direction: params.direction === 'deposit' ? 'to_station' : 'to_ship',
        fitting: state.fitting,
        model: policyModel,
        items: policyItems
    })
    if (transfer.ok === false) {
        if (transfer.code === 'INSUFFICIENT_STOCK') return organizationFailure('insufficient_cargo', 409, 'INSUFFICIENT_CARGO')
        if (transfer.code === 'CARGO_MASS_LIMIT' || transfer.code === 'CARGO_VOLUME_LIMIT') {
            return organizationFailure('ship_cargo_capacity', 409, 'SHIP_CARGO_CAPACITY')
        }
        return organizationFailure('unavailable', 503, 'SHIP_TRANSFER_UNAVAILABLE')
    }
    const nextCargo = shipCargoSchema.safeParse(transfer.value.shipCargo)
    const nextOrganizationStock = shipCargoSchema.safeParse(transfer.value.stationStock)
    if (!nextCargo.success) return organizationFailure('unavailable', 503, 'SHIP_TRANSFER_INVALID')
    if (!nextOrganizationStock.success) return organizationFailure('unavailable', 503, 'SHIP_TRANSFER_INVALID')
    const expectedShipQuantity =
        params.direction === 'deposit'
            ? (shipCargo[params.item.code] ?? 0) - params.quantity
            : (shipCargo[params.item.code] ?? 0) + params.quantity
    const expectedOrganizationQuantity =
        params.direction === 'deposit'
            ? params.currentOrganizationQuantity + params.quantity
            : params.currentOrganizationQuantity - params.quantity
    if (
        expectedShipQuantity < 0 ||
        (nextCargo.data[params.item.code] ?? 0) !== expectedShipQuantity ||
        (nextOrganizationStock.data[params.item.code] ?? 0) !== expectedOrganizationQuantity ||
        params.nextOrganizationQuantity !== expectedOrganizationQuantity
    ) {
        return organizationFailure('unavailable', 503, 'SHIP_TRANSFER_INVALID')
    }
    const calculated = params.policy.calculateMmoommShipOperationsCargo({
        cargo: nextCargo.data,
        fitting: state.fitting,
        model: policyModel,
        items: policyItems
    })
    if (!calculated.ok) {
        if (calculated.code === 'CARGO_MASS_LIMIT' || calculated.code === 'CARGO_VOLUME_LIMIT') {
            organizationFailure('ship_cargo_capacity', 409, 'SHIP_CARGO_CAPACITY')
        }
        return organizationFailure('unavailable', 503, 'SHIP_CARGO_INVALID')
    }

    const stateValues = {
        FittingJson: serializeShipState(state.fitting),
        PresetsJson: serializeShipState(state.presets),
        UpdatedAtMs: params.nowMs
    }
    if (stateRow) await shipStore.updateShipState(stateRow, stateValues)
    else {
        await shipStore.insertShipState({
            ShipId: ship.id,
            OwnerUserId: params.context.actorId,
            ModelCode: model.modelCode,
            ...stateValues
        })
    }
    const organizationJournal = await params.domain.resolveObject(MMOOMM_ORGANIZATION_OBJECTS.journal)
    await appendRuntimeMmoommInventoryMovement(params.inventoryContext, {
        itemCode: params.item.code,
        quantityDelta: params.direction === 'deposit' ? -params.quantity : params.quantity,
        stationCode: `ORG:${params.organizationId}`,
        sourceObjectId: organizationJournal.id,
        sourceRowId: params.operationId,
        sourceLineId: `organization-storage:${params.direction}:${params.item.code}`,
        occurredAtMs: params.nowMs
    })
    await shipStore.appendJournal(params.operationId, {
        OperationId: params.operationId,
        ActorUserId: params.context.actorId,
        ShipId: ship.id,
        StationId: null,
        EventType: params.direction === 'deposit' ? 'organization_storage_deposited' : 'organization_storage_withdrawn',
        DetailsJson: serializeShipState({ itemCode: params.item.code, quantity: params.quantity }),
        OccurredAtMs: params.nowMs
    })
}
export const executeStorageMutation = async (params: {
    store: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    organizationId: string
    resourceCode: string
    quantity: number
    expectedRevision: number
    nowMs: number
    direction: 'deposit' | 'withdraw'
}): Promise<MmoommRuntimeCommandExecution> =>
    executeMutation({
        ...params,
        work: async () => {
            const inventoryContext: RuntimeMmoommInventoryContext = {
                executor: params.executor,
                applicationId: params.context.applicationId,
                schemaName: params.context.schemaName,
                actorId: params.context.actorId,
                workspaceId: params.context.workspaceId
            }
            await lockRuntimeMmoommInventory(inventoryContext)
            const shipCargo = await readRuntimeMmoommInventory(inventoryContext)
            await params.store.lockAdvisory(
                `mmoomm-organization:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${params.organizationId}`
            )
            const aggregate = await loadOrganizationAggregate(params.store, params.organizationId, true)
            const catalog = await readItemCatalog(params.store)
            const item = catalog.find((definition) => definition.code === params.resourceCode)
            if (!item) return organizationFailure('invalid_input', 400, 'ITEM_NOT_FOUND')
            const command = {
                type: params.direction === 'deposit' ? 'storage-deposit' : 'storage-withdraw',
                actorUserId: params.context.actorId,
                expectedRevision: params.expectedRevision,
                ...(params.direction === 'deposit' ? { storageEntryId: generateUuidV7() } : {}),
                itemDefinitionId: item.id,
                resourceCode: item.code,
                unitCode: item.unitCode,
                quantity: params.quantity
            }
            const result = policyCall(() => params.policy.transitionMmoommOrganizationState({ snapshot: aggregate.snapshot, command }))
            if (result.ok === false) return organizationFailure('unavailable', 503, 'POLICY_TRANSITION_FAILED')
            await transferShipCargoForOrganizationStorage({
                domain: params.store,
                inventoryContext,
                context: params.context,
                policy: params.policy,
                operationId: params.operationId,
                shipCargo,
                organizationId: params.organizationId,
                item,
                quantity: params.quantity,
                direction: params.direction,
                currentOrganizationQuantity: aggregate.snapshot.storage.find((entry) => entry.itemDefinitionId === item.id)?.quantity ?? 0,
                nextOrganizationQuantity: result.snapshot.storage.find((entry) => entry.itemDefinitionId === item.id)?.quantity ?? 0,
                nowMs: params.nowMs
            })
            await persistSnapshot(params.store, aggregate, result.snapshot, params.nowMs)
            const itemState = result.snapshot.storage.find((entry) => entry.itemDefinitionId === item.id)
            const usedUnits = result.snapshot.storage.reduce((total, entry) => total + entry.quantity, 0)
            const resultData = {
                organizationId: params.organizationId,
                revision: result.snapshot.revision,
                eventType: result.eventType,
                resourceCode: item.code,
                unitCode: item.unitCode,
                itemName: { en: item.nameEn, ru: item.nameRu },
                quantity: params.quantity,
                resultingQuantity: itemState?.quantity ?? 0,
                storageUsedUnits: usedUnits,
                storageCapacityUnits: result.snapshot.storageCapacityUnits
            }
            return {
                organizationId: params.organizationId,
                eventType: result.eventType,
                occurredAtMs: params.nowMs,
                result: resultData,
                eventData: {
                    ...result.eventData,
                    itemDefinitionId: item.id,
                    unitCode: item.unitCode
                }
            }
        }
    })

export const executeOrganizationStorageCommand = async (params: {
    store: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution | null> => {
    if (params.commandName !== 'mmoomm.organization.storage.deposit' && params.commandName !== 'mmoomm.organization.storage.withdraw') {
        return null
    }
    if (
        typeof params.policy.transferMmoommShipInventory !== 'function' ||
        typeof params.policy.calculateMmoommShipOperationsCargo !== 'function'
    ) {
        return organizationFailure('unavailable', 503, 'SHIP_POLICY_UNAVAILABLE')
    }
    const { organizationId, resourceCode, quantity, expectedRevision } = params.payload
    if (
        typeof organizationId !== 'string' ||
        typeof resourceCode !== 'string' ||
        typeof quantity !== 'number' ||
        typeof expectedRevision !== 'number'
    ) {
        return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
    }
    return executeStorageMutation({
        ...params,
        organizationId,
        resourceCode,
        quantity,
        expectedRevision,
        direction: params.commandName.endsWith('.deposit') ? 'deposit' : 'withdraw'
    })
}
