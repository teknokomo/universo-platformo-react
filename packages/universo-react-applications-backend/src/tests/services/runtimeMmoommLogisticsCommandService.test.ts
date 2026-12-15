jest.mock('../../services/runtimeMmoommStarterShip', () => ({ ensureMmoommStarterShip: jest.fn() }))
jest.mock('../../services/runtimeFlightRoomBridge', () => ({ describeFlightContextForRuntimeScope: jest.fn() }))
jest.mock('../../services/runtimeMmoommShipOperationsData', () => ({
    parseShipOperationsItems: jest.fn(),
    parseShipOperationsModels: jest.fn(),
    parseShipOperationsState: jest.fn()
}))

import { describeFlightContextForRuntimeScope } from '../../services/runtimeFlightRoomBridge'
import { UpdateFailure } from '../../shared/runtimeHelpers'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'
import { executeMmoommLogisticsCommand, logisticsPayloadSchemas } from '../../services/runtimeMmoommLogisticsCommandService'
import { MMOOMM_RUNTIME_COMMAND_NAMES, parseMmoommRuntimeCommandPayload } from '../../services/runtimeMmoommCommandService'
import { createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import { ensureMmoommStarterShip } from '../../services/runtimeMmoommStarterShip'
import { parseShipOperationsItems, parseShipOperationsModels } from '../../services/runtimeMmoommShipOperationsData'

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
        operations: []
    }
    const transitionMmoommLogisticsShipment = jest.fn((state: typeof policyState, command: Record<string, unknown>) => {
        const change = command as typeof command & { cargo?: Array<{ itemId: string; unitId: string; quantity: number }> }
        const cargo = (change.cargo ?? []).map((line) => ({
            ...line,
            capacityUnitsPerUnit: state.itemCatalog[0]!.capacityUnitsPerUnit
        }))
        const shipment = {
            shipmentId: change.shipmentId as string,
            sourceLocationId: state.sourceLocationId,
            destinationLocationId: ids.destination,
            cargo,
            capacityUnits: cargo.reduce((total, line) => total + line.quantity * line.capacityUnitsPerUnit, 0),
            status: 'reserved' as const,
            reservedAtMs: change.nowMs as number,
            reservationExpiresAtMs: (change.nowMs as number) + 86_400_000
        }
        const nextState = {
            ...state,
            revision: state.revision + 1,
            lastUpdatedAtMs: change.nowMs as number,
            shipments: [...state.shipments, shipment],
            operations: [
                ...state.operations,
                {
                    operationId: change.operationId as string,
                    requestFingerprint: 'test-fingerprint',
                    shipmentId: shipment.shipmentId,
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
            hostCommands: [{ type: 'compare_and_set_logistics_state', expectedRevision: state.revision, nextState }]
        }
    })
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

    it('rejects unrecognized or over-broad logistics updates before policy execution', async () => {
        const payload = {
            expectedRevision: 0,
            change: { type: 'cancel', shipmentId: ids.operation },
            ownerUserId: ids.actor
        }
        await expect(
            executeMmoommLogisticsCommand({ store, policy, context, command: updateCommand, payload, nowMs: 1_000 })
        ).rejects.toMatchObject({ statusCode: 400, body: { code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' } })
        expect(policy.transitionMmoommLogisticsShipment).not.toHaveBeenCalled()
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
        expect(domainStore.insert).toHaveBeenCalledTimes(2)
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
