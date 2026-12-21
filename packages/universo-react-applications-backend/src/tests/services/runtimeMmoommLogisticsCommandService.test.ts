jest.mock('../../services/runtimeMmoommStarterShip', () => ({ ensureMmoommStarterShip: jest.fn() }))
jest.mock('../../services/runtimeFlightRoomBridge', () => ({ describeFlightContextForRuntimeScope: jest.fn() }))
jest.mock('../../services/runtimeMmoommShipOperationsData', () => ({
    parseShipOperationsItems: jest.fn(),
    parseShipOperationsModels: jest.fn(),
    parseShipOperationsState: jest.fn()
}))
jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({
    appendRuntimeMmoommWarehouseMovement: jest.fn().mockResolvedValue({ factId: 'ledger-fact', idempotent: false }),
    appendRuntimeMmoommWarehouseTransfer: jest.fn().mockResolvedValue([
        { factId: 'source-fact', idempotent: false },
        { factId: 'destination-fact', idempotent: false }
    ]),
    lockRuntimeMmoommInventory: jest.fn().mockResolvedValue(undefined),
    readRuntimeMmoommWarehouseInventory: jest.fn().mockResolvedValue({ ORE: 10 })
}))

import type { DbExecutor } from '@universo-react/utils'
import { describeFlightContextForRuntimeScope } from '../../services/runtimeFlightRoomBridge'
import { UpdateFailure } from '../../shared/runtimeHelpers'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'
import { executeMmoommLogisticsCommand, logisticsPayloadSchemas } from '../../services/runtimeMmoommLogisticsCommandService'
import { MMOOMM_RUNTIME_COMMAND_NAMES, parseMmoommRuntimeCommandPayload } from '../../services/runtimeMmoommCommandService'
import { createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import { ensureMmoommStarterShip } from '../../services/runtimeMmoommStarterShip'
import { parseShipOperationsItems, parseShipOperationsModels } from '../../services/runtimeMmoommShipOperationsData'
import { appendRuntimeMmoommWarehouseMovement, readRuntimeMmoommWarehouseInventory } from '../../services/runtimeMmoommInventoryLedger'

const ids = {
    application: '018f0000-0000-7000-8000-000000000501',
    actor: '018f0000-0000-7000-8000-000000000502',
    workspace: '018f0000-0000-7000-8000-000000000503',
    operation: '018f0000-0000-7000-8000-000000000504',
    destination: '018f0000-0000-7000-8000-000000000505'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: `${ids.application}:member:${ids.workspace}:runtime`
}

const policy = {
    createMmoommLogisticsState: jest.fn(),
    transitionMmoommLogisticsShipment: jest.fn(),
    parseMmoommLogisticsState: jest.fn(),
    calculateMmoommShipOperationsCargo: jest.fn()
} as unknown as MmoommCommandPolicy

const store = {} as ReturnType<typeof createMmoommDomainStore>
const executor = { query: jest.fn().mockResolvedValue({ rows: [] }) } as unknown as DbExecutor
const updateCommand: ParsedMmoommRuntimeCommand = {
    contractVersion: 1,
    operationId: ids.operation,
    scope: 'runtime',
    commandName: 'mmoomm.logistics.update',
    payload: {}
}

const fieldTypesByObject: Record<string, Record<string, string>> = {
    GameWorld: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING', IsDefault: 'BOOLEAN' },
    FlightShip: {
        NameEn: 'STRING',
        NameRu: 'STRING',
        OwnerUserId: 'STRING',
        WorldId: 'REF',
        ShipModelCode: 'STRING'
    },
    MmoommItemDefinition: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        UnitCode: 'STRING',
        MassGrams: 'NUMBER',
        IsStackable: 'BOOLEAN'
    },
    MmoommShipModel: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        CargoMassCapacityGrams: 'NUMBER',
        CargoVolumeCapacityMilliliters: 'NUMBER',
        PowerCapacity: 'NUMBER',
        SlotsJson: 'STRING',
        IsDefault: 'BOOLEAN'
    },
    MmoommShipOperationsState: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        ModelCode: 'STRING',
        CargoJson: 'STRING',
        FittingJson: 'STRING',
        PresetsJson: 'STRING'
    },
    ProductionCatalog: { Code: 'STRING', StarterInventoryJson: 'STRING' },
    MmoommLogisticsState: {
        OwnerUserId: 'STRING',
        CarrierId: 'REF',
        SourceLocationId: 'REF',
        Revision: 'NUMBER',
        StateJson: 'STRING'
    },
    MmoommLogisticsInventoryState: {
        OwnerUserId: 'STRING',
        LocationId: 'REF',
        StockJson: 'STRING',
        UpdatedAtMs: 'NUMBER'
    }
}

const makeObject = (codename: string) => ({
    id: ids.application,
    codename,
    tableName: `obj_${codename.toLowerCase()}`,
    fields: new Map(
        Object.entries(fieldTypesByObject[codename] ?? {}).map(([field, dataType]) => [
            field,
            { codename: field, columnName: field, dataType }
        ])
    )
})

const makeRow = (id: string, fields: Record<string, unknown>) => ({ id, version: 1, fields })

const worldA = makeRow('018f0000-0000-7000-8000-000000000506', {
    Code: 'SOL',
    NameEn: 'Sol',
    NameRu: 'Солнце',
    IsDefault: true
})
const worldB = makeRow(ids.destination, {
    Code: 'FRONTIER',
    NameEn: 'Frontier',
    NameRu: 'Пограничье',
    IsDefault: false
})
const ship = makeRow('018f0000-0000-7000-8000-000000000507', {
    NameEn: 'Starter Ship',
    NameRu: 'Стартовый корабль',
    OwnerUserId: ids.actor,
    WorldId: worldA.id,
    ShipModelCode: 'STARTER'
})
const catalog = makeRow('018f0000-0000-7000-8000-000000000508', {
    Code: 'starter',
    StarterInventoryJson: JSON.stringify([{ itemId: 'ORE', unitId: 'Kg', quantity: 10 }])
})

const createLogisticsPolicy = (
    currentCapacityUnits = 10_000,
    allowCapacityRebase = true,
    shipments: Array<Record<string, unknown>> = []
) => {
    const policyState = {
        ownerUserId: ids.actor,
        sourceLocationId: worldA.id,
        carrierId: ship.id,
        revision: 0,
        lastUpdatedAtMs: 1_000,
        carrierCapacityUnits: 10_000,
        itemCatalog: [{ itemId: 'ORE', unitId: 'Kg', capacityUnitsPerUnit: 1_000 }],
        inventory: [{ itemId: 'ORE', unitId: 'Kg', quantity: 10 }],
        shipments,
        operations: [] as Array<{
            operationId: string
            requestFingerprint: string
            shipmentId: string
            revision: number
        }>
    }
    const transitionMmoommLogisticsShipment = jest.fn(
        (state: typeof policyState, command: Record<string, unknown>, policyConfiguration?: unknown) => {
            const change = command as typeof command & { cargo?: Array<{ itemId: string; unitId: string; quantity: number }> }
            let shipment: Record<string, unknown>
            let intent: Record<string, unknown> | null = null
            if (change.type === 'reserve') {
                const cargo = (change.cargo ?? []).map((line) => ({
                    ...line,
                    capacityUnitsPerUnit: state.itemCatalog[0]!.capacityUnitsPerUnit
                }))
                shipment = {
                    shipmentId: change.shipmentId as string,
                    sourceLocationId: state.sourceLocationId,
                    destinationLocationId: ids.destination,
                    cargo,
                    capacityUnits: cargo.reduce((total, line) => total + line.quantity * line.capacityUnitsPerUnit, 0),
                    status: 'reserved',
                    reservedAtMs: change.nowMs as number,
                    reservationExpiresAtMs: (change.nowMs as number) + 86_400_000
                }
            } else if (change.type === 'dispatch') {
                const previousShipment = state.shipments.find((entry) => entry.shipmentId === change.shipmentId)
                if (!previousShipment) return { ok: false, code: 'SHIPMENT_NOT_FOUND', hostCommands: [] }
                shipment = {
                    ...previousShipment,
                    status: 'in_transit',
                    dispatchedAtMs: change.nowMs as number
                }
                intent = {
                    type: 'dispatch_logistics_shipment',
                    operationId: change.operationId,
                    shipmentId: change.shipmentId,
                    occurredAtMs: change.nowMs,
                    ownerUserId: state.ownerUserId,
                    carrierId: state.carrierId,
                    sourceLocationId: state.sourceLocationId,
                    destinationLocationId: previousShipment.destinationLocationId,
                    cargo: previousShipment.cargo,
                    capacityUnits: previousShipment.capacityUnits
                }
            } else if (change.type === 'deliver') {
                const previousShipment = state.shipments.find((entry) => entry.shipmentId === change.shipmentId)
                const configuredTransitDurationMs =
                    typeof policyConfiguration === 'object' && policyConfiguration !== null && 'transitDurationMs' in policyConfiguration
                        ? (policyConfiguration.transitDurationMs as number)
                        : 60_000
                let recordedTransitDurationMs: number | undefined
                for (let index = state.operations.length - 1; index >= 0; index -= 1) {
                    const operation = state.operations[index]
                    if (!operation || operation.shipmentId !== change.shipmentId) continue
                    let fingerprint: unknown
                    try {
                        fingerprint = JSON.parse(operation.requestFingerprint)
                    } catch {
                        continue
                    }
                    if (
                        typeof fingerprint === 'object' &&
                        fingerprint !== null &&
                        !Array.isArray(fingerprint) &&
                        (fingerprint as Record<string, unknown>).type === 'dispatch' &&
                        (fingerprint as Record<string, unknown>).shipmentId === change.shipmentId &&
                        typeof (fingerprint as Record<string, unknown>).transitDurationMs === 'number'
                    ) {
                        recordedTransitDurationMs = (fingerprint as Record<string, number>).transitDurationMs
                        break
                    }
                }
                const transitDurationMs = recordedTransitDurationMs ?? configuredTransitDurationMs
                if (!previousShipment || typeof previousShipment.dispatchedAtMs !== 'number') {
                    return { ok: false, code: 'SHIPMENT_NOT_FOUND', hostCommands: [] }
                }
                if ((change.nowMs as number) < previousShipment.dispatchedAtMs + transitDurationMs) {
                    return { ok: false, code: 'TRANSIT_NOT_COMPLETE', hostCommands: [] }
                }
                shipment = {
                    ...previousShipment,
                    status: 'delivered',
                    deliveredAtMs: change.nowMs
                }
                intent = {
                    type: 'deliver_logistics_shipment',
                    operationId: change.operationId,
                    shipmentId: change.shipmentId,
                    occurredAtMs: change.nowMs,
                    ownerUserId: state.ownerUserId,
                    carrierId: state.carrierId,
                    sourceLocationId: state.sourceLocationId,
                    destinationLocationId: previousShipment.destinationLocationId,
                    cargo: previousShipment.cargo,
                    capacityUnits: previousShipment.capacityUnits
                }
            } else {
                return { ok: false, code: 'INVALID_TRANSITION', hostCommands: [] }
            }
            const shipments =
                change.type === 'reserve'
                    ? [...state.shipments, shipment]
                    : state.shipments.map((entry) => (entry.shipmentId === shipment.shipmentId ? shipment : entry))
            const inventory =
                change.type !== 'deliver'
                    ? state.inventory
                    : state.inventory.flatMap((line) => {
                          const deliveredQuantity = (shipment.cargo as Array<{ itemId: string; quantity: number }>).find(
                              (cargoLine) => cargoLine.itemId === line.itemId
                          )?.quantity
                          const remainingQuantity = line.quantity - (deliveredQuantity ?? 0)
                          return remainingQuantity > 0 ? [{ ...line, quantity: remainingQuantity }] : []
                      })
            const nextState = {
                ...state,
                revision: state.revision + 1,
                lastUpdatedAtMs: change.nowMs as number,
                shipments,
                inventory,
                operations: [
                    ...state.operations,
                    {
                        operationId: change.operationId as string,
                        requestFingerprint: JSON.stringify({
                            type: change.type,
                            shipmentId: shipment.shipmentId,
                            ...(change.type === 'dispatch'
                                ? {
                                      transitDurationMs:
                                          typeof policyConfiguration === 'object' &&
                                          policyConfiguration !== null &&
                                          'transitDurationMs' in policyConfiguration
                                              ? policyConfiguration.transitDurationMs
                                              : 60_000
                                  }
                                : {})
                        }),
                        shipmentId: shipment.shipmentId as string,
                        revision: state.revision + 1
                    }
                ]
            }
            return {
                ok: true,
                state: nextState,
                shipment,
                changed: true,
                replayed: false,
                hostCommands: [
                    ...(intent ? [intent] : []),
                    { type: 'compare_and_set_logistics_state', expectedRevision: state.revision, nextState }
                ]
            }
        }
    )
    const policy = {
        createMmoommLogisticsState: jest.fn((input: unknown) => {
            if (typeof input === 'object' && input !== null && Object.prototype.hasOwnProperty.call(input, 'nowMs')) {
                return { ok: false, code: 'INVALID_SNAPSHOT' }
            }
            if (
                !allowCapacityRebase &&
                typeof input === 'object' &&
                input !== null &&
                'carrierCapacityUnits' in input &&
                input.carrierCapacityUnits !== policyState.carrierCapacityUnits
            ) {
                return { ok: false, code: 'CAPACITY_EXCEEDED' }
            }
            return { ok: true, state: input }
        }),
        transitionMmoommLogisticsShipment,
        parseMmoommLogisticsState: jest.fn((input: unknown) => ({ success: true, data: input })),
        calculateMmoommShipOperationsCargo: jest.fn(() => ({ ok: true, value: { massCapacityGrams: currentCapacityUnits } }))
    } as unknown as MmoommCommandPolicy
    return { policy, state: policyState, transitionMmoommLogisticsShipment }
}

describe('MMOOMM logistics runtime commands', () => {
    beforeEach(() => {
        jest.clearAllMocks()
    })

    it('registers strict snapshot and reserve/dispatch/deliver/cancel payloads', () => {
        expect(MMOOMM_RUNTIME_COMMAND_NAMES).toEqual(expect.arrayContaining(['mmoomm.logistics.snapshot', 'mmoomm.logistics.update']))
        expect(parseMmoommRuntimeCommandPayload('mmoomm.logistics.snapshot', {})).toEqual({})
        expect(
            parseMmoommRuntimeCommandPayload('mmoomm.logistics.update', {
                expectedRevision: 0,
                change: {
                    type: 'reserve',
                    destinationLocationId: ids.destination,
                    cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1 }]
                }
            })
        ).toEqual({
            expectedRevision: 0,
            change: {
                type: 'reserve',
                destinationLocationId: ids.destination,
                cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1 }]
            }
        })

        for (const type of ['dispatch', 'deliver', 'cancel'] as const) {
            expect(
                logisticsPayloadSchemas['mmoomm.logistics.update'].safeParse({
                    expectedRevision: 1,
                    change: { type, shipmentId: ids.operation }
                }).success
            ).toBe(true)
        }
        expect(() =>
            parseMmoommRuntimeCommandPayload('mmoomm.logistics.update', {
                expectedRevision: 0,
                actorId: ids.actor,
                change: { type: 'cancel', shipmentId: ids.operation }
            })
        ).toThrow(UpdateFailure)
    })

    it('rejects invalid actor or workspace scope before touching runtime storage', async () => {
        await expect(
            executeMmoommLogisticsCommand({
                store,
                executor,
                policy,
                context: { ...context, actorId: 'not-a-uuid' },
                command: updateCommand,
                payload: { expectedRevision: 0, change: { type: 'cancel', shipmentId: ids.operation } },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 403, body: { code: 'RUNTIME_COMMAND_SCOPE_DENIED' } })

        await expect(
            executeMmoommLogisticsCommand({
                store,
                executor,
                policy,
                context: { ...context, workspaceId: null },
                command: updateCommand,
                payload: { expectedRevision: 0, change: { type: 'cancel', shipmentId: ids.operation } },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 403, body: { code: 'RUNTIME_COMMAND_SCOPE_DENIED' } })
        expect(policy.createMmoommLogisticsState).not.toHaveBeenCalled()
        expect(policy.transitionMmoommLogisticsShipment).not.toHaveBeenCalled()
    })

    it('uses the ledger as the warehouse stock source without importing or mirroring StockJson', async () => {
        const { policy, state } = createLogisticsPolicy()
        const stateRowId = '018f0000-0000-7000-8000-000000000530'
        const inventoryRowId = '018f0000-0000-7000-8000-000000000531'
        const stateRow = makeRow(stateRowId, {
            OwnerUserId: ids.actor,
            CarrierId: ship.id,
            SourceLocationId: worldA.id,
            Revision: 0,
            StateJson: JSON.stringify(state)
        })
        const inventoryRow = makeRow(inventoryRowId, {
            OwnerUserId: ids.actor,
            LocationId: worldA.id,
            StockJson: JSON.stringify({ ORE: 10 }),
            UpdatedAtMs: 900
        })
        const item = {
            itemCode: 'ORE',
            category: 'resource',
            unitCode: 'Kg',
            massGrams: 1_000,
            volumeMilliliters: 1_000,
            isStackable: true,
            compatibleSlotKinds: [],
            allowedShipModelCodes: [],
            powerDraw: 0,
            cargoMassBonusGrams: 0,
            cargoVolumeBonusMilliliters: 0,
            name: { en: 'Ore', ru: 'Руда' }
        }
        const model = {
            modelCode: 'STARTER',
            cargoMassCapacityGrams: 10_000,
            cargoVolumeCapacityMilliliters: 10_000,
            powerCapacity: 10,
            slots: []
        }
        ;(parseShipOperationsItems as jest.Mock).mockReturnValue([item])
        ;(parseShipOperationsModels as jest.Mock).mockReturnValue([model])
        ;(ensureMmoommStarterShip as jest.Mock).mockResolvedValue(ship)
        ;(describeFlightContextForRuntimeScope as jest.Mock).mockResolvedValue({ position: { x: 0, y: 0, z: 0 }, stations: [] })
        jest.mocked(readRuntimeMmoommWarehouseInventory).mockResolvedValueOnce({ ORE: 3 }).mockResolvedValueOnce({ ORE: 13 })

        const domainStore = {
            resolveObject: jest.fn(async (codename: string) => makeObject(codename)),
            findByField: jest.fn(async (codename: string, field: string) => {
                if (codename === 'MmoommLogisticsState' && field === 'OwnerUserId') return stateRow
                if (codename === 'ProductionCatalog' && field === 'Code') return catalog
                return null
            }),
            findById: jest.fn(),
            list: jest.fn(async ({ codename }: { codename: string }) => {
                if (codename === 'GameWorld') return [worldA, worldB]
                if (codename === 'MmoommItemDefinition') return [makeRow('018f0000-0000-7000-8000-000000000532', {})]
                if (codename === 'MmoommShipModel') {
                    return [makeRow('018f0000-0000-7000-8000-000000000533', { Code: 'STARTER', IsDefault: true })]
                }
                return []
            }),
            listByField: jest.fn(async () => [inventoryRow]),
            lockAdvisory: jest.fn(async () => undefined),
            insert: jest.fn(),
            update: jest.fn()
        } as unknown as ReturnType<typeof createMmoommDomainStore>
        const command: ParsedMmoommRuntimeCommand = {
            ...updateCommand,
            commandName: 'mmoomm.logistics.snapshot',
            payload: {}
        }

        const result = await executeMmoommLogisticsCommand({
            store: domainStore,
            executor,
            policy,
            context,
            command,
            payload: {},
            nowMs: 1_000
        })

        expect(appendRuntimeMmoommWarehouseMovement).not.toHaveBeenCalled()
        expect(domainStore.insert).not.toHaveBeenCalled()
        expect(domainStore.update).not.toHaveBeenCalled()
        expect(result.response).toMatchObject({ result: { inventory: [{ itemId: 'ORE', quantity: 3 }] } })
    })

    it('rejects unrecognized or over-broad logistics updates before policy execution', async () => {
        const validChange = { type: 'cancel', shipmentId: ids.operation }
        const payloads = [
            { expectedRevision: 0, change: validChange, ownerUserId: ids.actor },
            { expectedRevision: 0, nowMs: 1_000, change: validChange },
            { expectedRevision: 0, transitDurationMs: 5_000, change: validChange },
            { expectedRevision: 0, change: { ...validChange, nowMs: 1_000 } },
            { expectedRevision: 0, change: { ...validChange, transitDurationMs: 5_000 } }
        ]
        for (const payload of payloads) {
            await expect(
                executeMmoommLogisticsCommand({ store, executor, policy, context, command: updateCommand, payload, nowMs: 1_000 })
            ).rejects.toMatchObject({ statusCode: 400, body: { code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' } })
        }
        expect(policy.transitionMmoommLogisticsShipment).not.toHaveBeenCalled()
    })

    it('applies server-configured transit timing and blocks early delivery from persisted state', async () => {
        const shipment = {
            shipmentId: ids.operation,
            sourceLocationId: worldA.id,
            destinationLocationId: ids.destination,
            cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1, capacityUnitsPerUnit: 1_000 }],
            capacityUnits: 1_000,
            status: 'reserved' as const,
            reservedAtMs: 900,
            reservationExpiresAtMs: 86_400_900
        }
        const { policy, state, transitionMmoommLogisticsShipment } = createLogisticsPolicy(10_000, true, [shipment])
        const storedState = {
            ...state,
            revision: 1,
            lastUpdatedAtMs: 900,
            operations: [
                {
                    operationId: '018f0000-0000-7000-8000-000000000523',
                    requestFingerprint: 'reserve-receipt',
                    shipmentId: shipment.shipmentId,
                    revision: 1
                }
            ]
        }
        const stateRowId = '018f0000-0000-7000-8000-000000000524'
        let storedStateRow = makeRow(stateRowId, {
            OwnerUserId: ids.actor,
            CarrierId: ship.id,
            SourceLocationId: worldA.id,
            Revision: 1,
            StateJson: JSON.stringify(storedState)
        })
        const inventoryRowId = '018f0000-0000-7000-8000-000000000525'
        const item = {
            itemCode: 'ORE',
            category: 'resource',
            unitCode: 'Kg',
            massGrams: 1_000,
            volumeMilliliters: 1_000,
            isStackable: true,
            compatibleSlotKinds: [],
            allowedShipModelCodes: [],
            powerDraw: 0,
            cargoMassBonusGrams: 0,
            cargoVolumeBonusMilliliters: 0,
            name: { en: 'Ore', ru: 'Руда' }
        }
        const model = {
            modelCode: 'STARTER',
            cargoMassCapacityGrams: 10_000,
            cargoVolumeCapacityMilliliters: 10_000,
            powerCapacity: 10,
            slots: []
        }
        ;(parseShipOperationsItems as jest.Mock).mockReturnValue([item])
        ;(parseShipOperationsModels as jest.Mock).mockReturnValue([model])
        ;(ensureMmoommStarterShip as jest.Mock).mockResolvedValue(ship)
        ;(describeFlightContextForRuntimeScope as jest.Mock).mockResolvedValue({ position: { x: 0, y: 0, z: 0 }, stations: [] })

        const domainStore = {
            resolveObject: jest.fn(async (codename: string) => makeObject(codename)),
            findByField: jest.fn(async (codename: string, field: string) => {
                if (codename === 'MmoommLogisticsState' && field === 'OwnerUserId') return storedStateRow
                if (codename === 'ProductionCatalog' && field === 'Code') return catalog
                return null
            }),
            findById: jest.fn(),
            list: jest.fn(async ({ codename }: { codename: string }) => {
                if (codename === 'GameWorld') return [worldA, worldB]
                if (codename === 'MmoommItemDefinition') return [makeRow('018f0000-0000-7000-8000-000000000526', {})]
                if (codename === 'MmoommShipModel') {
                    return [makeRow('018f0000-0000-7000-8000-000000000527', { Code: 'STARTER', IsDefault: true })]
                }
                return []
            }),
            listByField: jest.fn(async () => []),
            lockAdvisory: jest.fn(async () => undefined),
            insert: jest.fn(async ({ values }: { codename: string; values: Record<string, unknown> }) => makeRow(inventoryRowId, values)),
            update: jest.fn(async ({ values }: { codename: string; values: Record<string, unknown> }) => {
                storedStateRow = makeRow(stateRowId, {
                    OwnerUserId: ids.actor,
                    CarrierId: ship.id,
                    SourceLocationId: worldA.id,
                    ...values
                })
                return storedStateRow
            })
        } as unknown as ReturnType<typeof createMmoommDomainStore>
        const previousDuration = process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS
        process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS = '5000'
        try {
            const dispatchCommand: ParsedMmoommRuntimeCommand = {
                ...updateCommand,
                operationId: '018f0000-0000-7000-8000-000000000528',
                payload: { expectedRevision: 1, change: { type: 'dispatch', shipmentId: ids.operation } }
            }
            const dispatchResult = await executeMmoommLogisticsCommand({
                store: domainStore,
                executor,
                policy,
                context,
                command: dispatchCommand,
                payload: dispatchCommand.payload as Record<string, unknown>,
                nowMs: 1_000
            })

            expect(dispatchResult.response).toMatchObject({ result: { status: 'in_transit', revision: 2 } })
            expect(transitionMmoommLogisticsShipment).toHaveBeenCalledTimes(1)
            expect(transitionMmoommLogisticsShipment.mock.calls[0]?.[1]).toMatchObject({ nowMs: 1_000 })
            expect(transitionMmoommLogisticsShipment.mock.calls[0]?.[1]).not.toHaveProperty('transitDurationMs')
            expect(transitionMmoommLogisticsShipment.mock.calls[0]?.[2]).toEqual({ transitDurationMs: 5_000 })
            const persistedState = JSON.parse(String(storedStateRow.fields.StateJson)) as {
                shipments: Array<{ shipmentId: string; dispatchedAtMs?: number }>
                operations: Array<{ operationId: string; shipmentId: string; requestFingerprint: string }>
            }
            expect(persistedState.shipments.find((entry) => entry.shipmentId === ids.operation)).toMatchObject({
                status: 'in_transit',
                dispatchedAtMs: 1_000
            })
            expect(
                JSON.parse(persistedState.operations.find((entry) => entry.operationId === dispatchCommand.operationId)!.requestFingerprint)
            ).toMatchObject({ type: 'dispatch', transitDurationMs: 5_000 })
            process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS = 'invalid-after-dispatch'

            const deliverCommand: ParsedMmoommRuntimeCommand = {
                ...updateCommand,
                operationId: '018f0000-0000-7000-8000-000000000529',
                payload: { expectedRevision: 2, change: { type: 'deliver', shipmentId: ids.operation } }
            }
            await expect(
                executeMmoommLogisticsCommand({
                    store: domainStore,
                    executor,
                    policy,
                    context,
                    command: deliverCommand,
                    payload: deliverCommand.payload as Record<string, unknown>,
                    nowMs: 5_999
                })
            ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_LOGISTICS_TRANSIT_NOT_COMPLETE' } })
            expect(transitionMmoommLogisticsShipment).toHaveBeenCalledTimes(2)
            expect(transitionMmoommLogisticsShipment.mock.calls[1]?.[2]).toBeUndefined()
            expect(domainStore.update).toHaveBeenCalledTimes(1)

            const deliveryAtDeadline = await executeMmoommLogisticsCommand({
                store: domainStore,
                executor,
                policy,
                context,
                command: deliverCommand,
                payload: deliverCommand.payload as Record<string, unknown>,
                nowMs: 6_000
            })
            expect(deliveryAtDeadline.response).toMatchObject({ result: { status: 'delivered', revision: 3 } })
            expect(transitionMmoommLogisticsShipment.mock.calls[2]?.[2]).toBeUndefined()
            expect(deliveryAtDeadline.outboxEvent).toMatchObject({
                eventType: 'mmoomm.logistics.shipment.updated',
                payload: { shipmentId: ids.operation, status: 'delivered' }
            })
            const deliveredState = JSON.parse(String(storedStateRow.fields.StateJson)) as {
                shipments: Array<{ shipmentId: string; status: string; dispatchedAtMs?: number; deliveredAtMs?: number }>
            }
            expect(deliveredState.shipments.find((entry) => entry.shipmentId === ids.operation)).toMatchObject({
                status: 'delivered',
                dispatchedAtMs: 1_000,
                deliveredAtMs: 6_000
            })
            expect(transitionMmoommLogisticsShipment).toHaveBeenCalledTimes(3)
            expect(domainStore.update).toHaveBeenCalledTimes(2)
        } finally {
            if (previousDuration === undefined) delete process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS
            else process.env.MMOOMM_LOGISTICS_TRANSIT_DURATION_MS = previousDuration
        }
    })

    it('applies reserve through the pure policy, persists state, and returns a PII-free outbox event', async () => {
        const { policy, transitionMmoommLogisticsShipment } = createLogisticsPolicy()
        const item = {
            itemCode: 'ORE',
            category: 'resource',
            unitCode: 'Kg',
            massGrams: 1_000,
            volumeMilliliters: 1_000,
            isStackable: true,
            compatibleSlotKinds: [],
            allowedShipModelCodes: [],
            powerDraw: 0,
            cargoMassBonusGrams: 0,
            cargoVolumeBonusMilliliters: 0,
            name: { en: 'Ore', ru: 'Руда' }
        }
        const model = {
            modelCode: 'STARTER',
            cargoMassCapacityGrams: 10_000,
            cargoVolumeCapacityMilliliters: 10_000,
            powerCapacity: 10,
            slots: []
        }
        ;(parseShipOperationsItems as jest.Mock).mockReturnValue([item])
        ;(parseShipOperationsModels as jest.Mock).mockReturnValue([model])
        ;(ensureMmoommStarterShip as jest.Mock).mockResolvedValue(ship)
        ;(describeFlightContextForRuntimeScope as jest.Mock).mockResolvedValue({ position: { x: 0, y: 0, z: 0 }, stations: [] })

        const stateRowId = '018f0000-0000-7000-8000-000000000509'
        const inventoryRowId = '018f0000-0000-7000-8000-000000000510'
        const domainStore = {
            resolveObject: jest.fn(async (codename: string) => makeObject(codename)),
            findByField: jest.fn(async (codename: string, field: string) =>
                codename === 'ProductionCatalog' && field === 'Code' ? catalog : null
            ),
            findById: jest.fn(),
            list: jest.fn(async ({ codename }: { codename: string }) => {
                if (codename === 'GameWorld') return [worldA, worldB]
                if (codename === 'MmoommItemDefinition') return [makeRow('018f0000-0000-7000-8000-000000000511', {})]
                if (codename === 'MmoommShipModel') {
                    return [makeRow('018f0000-0000-7000-8000-000000000512', { Code: 'STARTER', IsDefault: true })]
                }
                return []
            }),
            listByField: jest.fn(async () => []),
            lockAdvisory: jest.fn(async () => undefined),
            insert: jest.fn(async ({ codename, values }: { codename: string; values: Record<string, unknown> }) =>
                makeRow(codename === 'MmoommLogisticsState' ? stateRowId : inventoryRowId, values)
            ),
            update: jest.fn()
        } as unknown as ReturnType<typeof createMmoommDomainStore>
        const command: ParsedMmoommRuntimeCommand = {
            ...updateCommand,
            payload: {
                expectedRevision: 0,
                change: {
                    type: 'reserve',
                    destinationLocationId: ids.destination,
                    cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1 }]
                }
            }
        }

        const result = await executeMmoommLogisticsCommand({
            store: domainStore,
            executor,
            policy,
            context,
            command,
            payload: command.payload as Record<string, unknown>,
            nowMs: 1_000
        })

        const initialStateInput = (policy.createMmoommLogisticsState as jest.Mock).mock.calls[0]?.[0]
        expect(initialStateInput).toMatchObject({
            ownerUserId: ids.actor,
            sourceLocationId: worldA.id,
            carrierId: ship.id,
            revision: 0,
            lastUpdatedAtMs: 1_000
        })
        expect(initialStateInput).not.toHaveProperty('nowMs')
        expect(transitionMmoommLogisticsShipment).toHaveBeenCalledWith(
            expect.objectContaining({ ownerUserId: ids.actor, revision: 0 }),
            expect.objectContaining({ type: 'reserve', expectedRevision: 0, shipmentId: ids.operation })
        )
        expect(domainStore.insert).toHaveBeenCalledTimes(1)
        expect(result.response).toMatchObject({
            operationId: ids.operation,
            result: { kind: 'updated', shipmentId: ids.operation, status: 'reserved', revision: 1, changed: true }
        })
        expect(result.outboxEvent).toMatchObject({
            operationId: ids.operation,
            aggregateType: 'logistics_state',
            aggregateId: stateRowId,
            eventType: 'mmoomm.logistics.shipment.updated',
            payload: {
                shipmentId: ids.operation,
                revision: 1,
                status: 'reserved',
                runtimeScopeId: context.runtimeScopeId
            }
        })
        expect(JSON.stringify(result.outboxEvent)).not.toContain(ids.actor)
        expect(JSON.stringify(result.outboxEvent)).not.toContain('ownerUserId')
    })

    it('uses the current fitted capacity when persisted logistics state has an older capacity', async () => {
        const { policy, state, transitionMmoommLogisticsShipment } = createLogisticsPolicy(12_000)
        const stateRowId = '018f0000-0000-7000-8000-000000000513'
        const storedStateRow = makeRow(stateRowId, {
            OwnerUserId: ids.actor,
            CarrierId: ship.id,
            SourceLocationId: worldA.id,
            Revision: 0,
            StateJson: JSON.stringify(state)
        })
        const item = {
            itemCode: 'ORE',
            category: 'resource',
            unitCode: 'Kg',
            massGrams: 1_000,
            volumeMilliliters: 1_000,
            isStackable: true,
            compatibleSlotKinds: [],
            allowedShipModelCodes: [],
            powerDraw: 0,
            cargoMassBonusGrams: 0,
            cargoVolumeBonusMilliliters: 0,
            name: { en: 'Ore', ru: 'Руда' }
        }
        const model = {
            modelCode: 'STARTER',
            cargoMassCapacityGrams: 12_000,
            cargoVolumeCapacityMilliliters: 10_000,
            powerCapacity: 10,
            slots: []
        }
        ;(parseShipOperationsItems as jest.Mock).mockReturnValue([item])
        ;(parseShipOperationsModels as jest.Mock).mockReturnValue([model])
        ;(ensureMmoommStarterShip as jest.Mock).mockResolvedValue(ship)
        ;(describeFlightContextForRuntimeScope as jest.Mock).mockResolvedValue({ position: { x: 0, y: 0, z: 0 }, stations: [] })

        const domainStore = {
            resolveObject: jest.fn(async (codename: string) => makeObject(codename)),
            findByField: jest.fn(async (codename: string) => (codename === 'MmoommLogisticsState' ? storedStateRow : null)),
            findById: jest.fn(),
            list: jest.fn(async ({ codename }: { codename: string }) => {
                if (codename === 'GameWorld') return [worldA, worldB]
                if (codename === 'MmoommItemDefinition') return [makeRow('018f0000-0000-7000-8000-000000000514', {})]
                if (codename === 'MmoommShipModel') {
                    return [makeRow('018f0000-0000-7000-8000-000000000515', { Code: 'STARTER', IsDefault: true })]
                }
                return []
            }),
            listByField: jest.fn(async () => []),
            lockAdvisory: jest.fn(async () => undefined),
            insert: jest.fn(async ({ codename: _codename, values }: { codename: string; values: Record<string, unknown> }) =>
                makeRow('018f0000-0000-7000-8000-000000000516', values)
            ),
            update: jest.fn(async ({ values }: { values: Record<string, unknown> }) =>
                makeRow(stateRowId, { ...storedStateRow.fields, ...values })
            )
        } as unknown as ReturnType<typeof createMmoommDomainStore>
        const command: ParsedMmoommRuntimeCommand = {
            ...updateCommand,
            payload: {
                expectedRevision: 0,
                change: {
                    type: 'reserve',
                    destinationLocationId: ids.destination,
                    cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1 }]
                }
            }
        }

        const result = await executeMmoommLogisticsCommand({
            store: domainStore,
            executor,
            policy,
            context,
            command,
            payload: command.payload as Record<string, unknown>,
            nowMs: 1_000
        })

        expect(transitionMmoommLogisticsShipment).toHaveBeenCalledWith(
            expect.objectContaining({ carrierCapacityUnits: 12_000, revision: 0 }),
            expect.objectContaining({ expectedRevision: 0, type: 'reserve' })
        )
        expect(result.response).toMatchObject({ result: { kind: 'updated', revision: 1 } })
        expect(domainStore.update).toHaveBeenCalledWith(expect.objectContaining({ values: expect.objectContaining({ Revision: 1 }) }))
    })

    it('blocks dispatch when a fitting change makes an active reservation exceed current carrier capacity', async () => {
        const shipment = {
            shipmentId: ids.operation,
            sourceLocationId: worldA.id,
            destinationLocationId: ids.destination,
            cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1, capacityUnitsPerUnit: 1_000 }],
            capacityUnits: 1_000,
            status: 'reserved' as const,
            reservedAtMs: 900,
            reservationExpiresAtMs: 86_400_900
        }
        const { policy, state, transitionMmoommLogisticsShipment } = createLogisticsPolicy(8_000, false, [shipment])
        const storedState = { ...state, revision: 1 }
        const stateRowId = '018f0000-0000-7000-8000-000000000517'
        const storedStateRow = makeRow(stateRowId, {
            OwnerUserId: ids.actor,
            CarrierId: ship.id,
            SourceLocationId: worldA.id,
            Revision: 1,
            StateJson: JSON.stringify(storedState)
        })
        const item = {
            itemCode: 'ORE',
            category: 'resource',
            unitCode: 'Kg',
            massGrams: 1_000,
            volumeMilliliters: 1_000,
            isStackable: true,
            compatibleSlotKinds: [],
            allowedShipModelCodes: [],
            powerDraw: 0,
            cargoMassBonusGrams: 0,
            cargoVolumeBonusMilliliters: 0,
            name: { en: 'Ore', ru: 'Руда' }
        }
        const model = {
            modelCode: 'STARTER',
            cargoMassCapacityGrams: 8_000,
            cargoVolumeCapacityMilliliters: 10_000,
            powerCapacity: 10,
            slots: []
        }
        ;(parseShipOperationsItems as jest.Mock).mockReturnValue([item])
        ;(parseShipOperationsModels as jest.Mock).mockReturnValue([model])
        ;(ensureMmoommStarterShip as jest.Mock).mockResolvedValue(ship)
        ;(describeFlightContextForRuntimeScope as jest.Mock).mockResolvedValue({ position: { x: 0, y: 0, z: 0 }, stations: [] })

        const domainStore = {
            resolveObject: jest.fn(async (codename: string) => makeObject(codename)),
            findByField: jest.fn(async (codename: string) => (codename === 'MmoommLogisticsState' ? storedStateRow : null)),
            findById: jest.fn(),
            list: jest.fn(async ({ codename }: { codename: string }) => {
                if (codename === 'GameWorld') return [worldA, worldB]
                if (codename === 'MmoommItemDefinition') return [makeRow('018f0000-0000-7000-8000-000000000518', {})]
                if (codename === 'MmoommShipModel') {
                    return [makeRow('018f0000-0000-7000-8000-000000000519', { Code: 'STARTER', IsDefault: true })]
                }
                return []
            }),
            listByField: jest.fn(async () => []),
            lockAdvisory: jest.fn(async () => undefined),
            insert: jest.fn(),
            update: jest.fn()
        } as unknown as ReturnType<typeof createMmoommDomainStore>
        const command: ParsedMmoommRuntimeCommand = {
            ...updateCommand,
            operationId: '018f0000-0000-7000-8000-000000000520',
            payload: { expectedRevision: 1, change: { type: 'dispatch', shipmentId: ids.operation } }
        }

        await expect(
            executeMmoommLogisticsCommand({
                store: domainStore,
                executor,
                policy,
                context,
                command,
                payload: command.payload as Record<string, unknown>,
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409 })
        expect(transitionMmoommLogisticsShipment).not.toHaveBeenCalled()
        expect(domainStore.update).not.toHaveBeenCalled()
        expect(domainStore.insert).not.toHaveBeenCalled()
    })
})
