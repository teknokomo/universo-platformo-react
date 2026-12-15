import type { DbExecutor } from '@universo-react/utils'
import {
    MmoommDomainStoreError,
    createMmoommDomainStore,
    type MmoommDomainField,
    type MmoommDomainObject,
    type MmoommDomainRow
} from '../../persistence/runtimeMmoommDomainStore'
import { createRuntimeMmoommShipOperationsStore } from '../../persistence/runtimeMmoommShipOperationsStore'
import { describeFlightContextForRuntimeScope } from '../../services/runtimeFlightRoomBridge'
import { executeMmoommShipOperationsCommand } from '../../services/runtimeMmoommShipOperationsCommandService'
import {
    appendRuntimeMmoommInventoryMovements,
    appendRuntimeMmoommInventoryMovement,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory
} from '../../services/runtimeMmoommInventoryLedger'
import type {
    MmoommShipOperationsPolicy,
    RuntimeMmoommShipOperationsCommandContext
} from '../../services/runtimeMmoommShipOperationsContract'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})
jest.mock('../../persistence/runtimeMmoommShipOperationsStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommShipOperationsStore')
    return { ...actual, createRuntimeMmoommShipOperationsStore: jest.fn() }
})
jest.mock('../../services/runtimeFlightRoomBridge', () => ({ describeFlightContextForRuntimeScope: jest.fn() }))
jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({
    appendRuntimeMmoommInventoryMovements: jest.fn(),
    appendRuntimeMmoommInventoryMovement: jest.fn(),
    lockRuntimeMmoommInventory: jest.fn(),
    readRuntimeMmoommInventory: jest.fn()
}))

const ids = {
    actor: '019b0000-0000-7000-8000-000000000001',
    otherActor: '019b0000-0000-7000-8000-000000000002',
    workspace: '019b0000-0000-7000-8000-000000000003',
    operation: '019b0000-0000-7000-8000-000000000004',
    fitOperation: '019b0000-0000-7000-8000-000000000013',
    unfitOperation: '019b0000-0000-7000-8000-000000000014',
    world: '019b0000-0000-7000-8000-000000000005',
    ship: '019b0000-0000-7000-8000-000000000006',
    otherShip: '019b0000-0000-7000-8000-000000000016',
    station: '019b0000-0000-7000-8000-000000000007',
    state: '019b0000-0000-7000-8000-000000000008'
} as const

const context: RuntimeMmoommShipOperationsCommandContext = {
    applicationId: '019b0000-0000-7000-8000-000000000009',
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: '019b0000-0000-7000-8000-000000000009:member:019b0000-0000-7000-8000-000000000003'
}
const executor = { query: jest.fn() } as unknown as DbExecutor

const fieldsByObject: Record<string, Record<string, string>> = {
    GameWorld: { IsDefault: 'BOOLEAN' },
    FlightShip: {
        OwnerUserId: 'STRING',
        WorldId: 'REF',
        PositionX: 'NUMBER',
        PositionY: 'NUMBER',
        PositionZ: 'NUMBER',
        NameEn: 'STRING',
        NameRu: 'STRING',
        ActiveTransferId: 'STRING',
        ShipModelCode: 'STRING',
        ControllerFencingToken: 'NUMBER'
    },
    MmoommItemDefinition: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        Category: 'STRING',
        UnitCode: 'STRING',
        MassGrams: 'NUMBER',
        VolumeMilliliters: 'NUMBER',
        IsStackable: 'BOOLEAN',
        CompatibleSlotKindsJson: 'STRING',
        AllowedShipModelCodesJson: 'STRING',
        PowerDraw: 'NUMBER',
        CargoMassBonusGrams: 'NUMBER',
        CargoVolumeBonusMilliliters: 'NUMBER'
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
    MmoommOperationsStation: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        WorldId: 'REF',
        PositionX: 'NUMBER',
        PositionY: 'NUMBER',
        PositionZ: 'NUMBER',
        DockingRangeMeters: 'NUMBER',
        IsPublic: 'BOOLEAN',
        InitialInventoryJson: 'STRING'
    },
    MmoommShipOperationsState: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        ModelCode: 'STRING',
        FittingJson: 'STRING',
        PresetsJson: 'STRING',
        UpdatedAtMs: 'NUMBER'
    },
    MmoommStationInventoryState: { StationId: 'REF', StockJson: 'STRING', UpdatedAtMs: 'NUMBER' },
    MmoommShipOperationJournal: {
        OperationId: 'STRING',
        ActorUserId: 'STRING',
        ShipId: 'REF',
        StationId: 'REF',
        EventType: 'STRING',
        DetailsJson: 'STRING',
        OccurredAtMs: 'NUMBER'
    }
}

const objectFor = (codename: string): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [name, dataType] of Object.entries(fieldsByObject[codename] ?? {}))
        fields.set(name, { codename: name, columnName: name, dataType })
    return { id: ids.world, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}
const domain = {
    resolveObject: jest.fn(async (codename: string) => objectFor(codename)),
    findByField: jest.fn(),
    insert: jest.fn(),
    lockAdvisory: jest.fn()
} as unknown as ReturnType<typeof createMmoommDomainStore>
const mockedCreateDomain = createMmoommDomainStore as jest.MockedFunction<typeof createMmoommDomainStore>
const mockedCreateStore = createRuntimeMmoommShipOperationsStore as jest.MockedFunction<typeof createRuntimeMmoommShipOperationsStore>
const mockedDescribeFlight = describeFlightContextForRuntimeScope as jest.MockedFunction<typeof describeFlightContextForRuntimeScope>

const row = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, fields, version })
const shipRow = (owner = ids.actor) =>
    row(ids.ship, {
        OwnerUserId: owner,
        WorldId: ids.world,
        PositionX: 0,
        PositionY: 0,
        PositionZ: 0,
        NameEn: 'Scout',
        NameRu: 'Разведчик',
        ActiveTransferId: null,
        ShipModelCode: 'scout'
    })
const itemRows = [
    row('019b0000-0000-7000-8000-000000000010', {
        Code: 'ORE',
        NameEn: 'Raw ore',
        NameRu: 'Руда',
        Category: 'ore',
        UnitCode: 'Kg',
        MassGrams: 1000,
        VolumeMilliliters: 400,
        IsStackable: true,
        CompatibleSlotKindsJson: '[]',
        AllowedShipModelCodesJson: '[]',
        PowerDraw: 0,
        CargoMassBonusGrams: 0,
        CargoVolumeBonusMilliliters: 0
    }),
    row('019b0000-0000-7000-8000-000000000015', {
        Code: 'MINING_LASER',
        NameEn: 'Mining laser',
        NameRu: 'Буровой лазер',
        Category: 'equipment',
        UnitCode: 'Unit',
        MassGrams: 25000,
        VolumeMilliliters: 30000,
        IsStackable: false,
        CompatibleSlotKindsJson: '["high"]',
        AllowedShipModelCodesJson: '["scout"]',
        PowerDraw: 5,
        CargoMassBonusGrams: 0,
        CargoVolumeBonusMilliliters: 0
    })
]
const modelRows = [
    row('019b0000-0000-7000-8000-000000000011', {
        Code: 'scout',
        NameEn: 'Scout',
        NameRu: 'Разведчик',
        CargoMassCapacityGrams: 100000,
        CargoVolumeCapacityMilliliters: 200000,
        PowerCapacity: 20,
        SlotsJson: '[{"code":"high-1","kind":"high","nameEn":"High slot","nameRu":"Верхний слот","maxPowerDraw":10}]',
        IsDefault: true
    })
]
const stationRow = row(ids.station, {
    Code: 'SOL_STATION',
    NameEn: 'Sol Station',
    NameRu: 'Станция Солнца',
    WorldId: ids.world,
    PositionX: 0,
    PositionY: 0,
    PositionZ: 0,
    DockingRangeMeters: 100,
    IsPublic: true,
    InitialInventoryJson: '{"ORE":10}'
})
const calculation = {
    cargo: { ORE: 1 },
    fitting: { 'high-1': null },
    massGrams: 1000,
    massCapacityGrams: 100000,
    volumeMilliliters: 400,
    volumeCapacityMilliliters: 200000,
    powerUsed: 0,
    powerCapacity: 20
}

const operationsStore = {
    getShip: jest.fn(),
    findShipByOwner: jest.fn(),
    listItems: jest.fn(),
    listModels: jest.fn(),
    getShipState: jest.fn(),
    insertShipState: jest.fn(),
    updateShipState: jest.fn(),
    getStation: jest.fn(),
    listStationsForWorld: jest.fn(),
    getStationState: jest.fn(),
    insertStationState: jest.fn(),
    updateStationState: jest.fn(),
    appendJournal: jest.fn()
} as unknown as ReturnType<typeof createRuntimeMmoommShipOperationsStore>
let persistedStationState: MmoommDomainRow | null = null
const policy = {
    calculateMmoommShipOperationsCargo: jest.fn().mockReturnValue({ ok: true, value: calculation }),
    transferMmoommShipInventory: jest
        .fn()
        .mockReturnValue({ ok: true, value: { shipCargo: { ORE: 1 }, stationStock: { ORE: 9 }, calculation } }),
    validateMmoommShipFitting: jest.fn(),
    saveMmoommShipFittingPreset: jest.fn(),
    applyMmoommShipFittingPreset: jest.fn()
} as unknown as MmoommShipOperationsPolicy

const run = (
    commandName:
        | 'mmoomm.ship.operations.snapshot'
        | 'mmoomm.ship.inventory.transfer'
        | 'mmoomm.ship.fitting.preview'
        | 'mmoomm.ship.fitting.apply'
        | 'mmoomm.ship.fitting.preset.save'
        | 'mmoomm.ship.fitting.preset.apply',
    payload: Record<string, unknown>,
    operationId = ids.operation
) => executeMmoommShipOperationsCommand({ executor, context, policy, commandName, operationId, payload, nowMs: 5_000 })

describe('MMOOMM ship inventory and fitting commands', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        persistedStationState = null
        mockedCreateDomain.mockReturnValue(domain)
        mockedCreateStore.mockReturnValue(operationsStore)
        mockedDescribeFlight.mockResolvedValue({ shipId: ids.ship, position: { x: 0, y: 0, z: 0 }, stations: [] })
        ;(domain.findByField as jest.Mock).mockReset()
        ;(domain.insert as jest.Mock).mockReset()
        ;(domain.lockAdvisory as jest.Mock).mockReset().mockResolvedValue(undefined)
        ;(operationsStore.getShip as jest.Mock).mockResolvedValue(shipRow())
        ;(operationsStore.findShipByOwner as jest.Mock).mockResolvedValue(shipRow())
        ;(operationsStore.listItems as jest.Mock).mockResolvedValue(itemRows)
        ;(operationsStore.listModels as jest.Mock).mockResolvedValue(modelRows)
        ;(operationsStore.getShipState as jest.Mock).mockResolvedValue(null)
        ;(operationsStore.insertShipState as jest.Mock).mockImplementation(async (values: Record<string, unknown>) =>
            row(ids.state, values)
        )
        ;(operationsStore.updateShipState as jest.Mock).mockImplementation(
            async (_existing: MmoommDomainRow, values: Record<string, unknown>) => row(ids.state, values, 2)
        )
        ;(operationsStore.getStation as jest.Mock).mockResolvedValue(stationRow)
        ;(operationsStore.listStationsForWorld as jest.Mock).mockResolvedValue([stationRow])
        ;(operationsStore.getStationState as jest.Mock).mockImplementation(async () => persistedStationState)
        ;(operationsStore.insertStationState as jest.Mock).mockImplementation(async (values: Record<string, unknown>) => {
            persistedStationState = row('019b0000-0000-7000-8000-000000000012', values)
            return persistedStationState
        })
        ;(operationsStore.updateStationState as jest.Mock).mockImplementation(
            async (_existing: MmoommDomainRow, values: Record<string, unknown>) => {
                persistedStationState = row('019b0000-0000-7000-8000-000000000012', values, 2)
                return persistedStationState
            }
        )
        ;(operationsStore.appendJournal as jest.Mock).mockResolvedValue(row(ids.operation, { EventType: 'inventory_transferred' }))
        ;(lockRuntimeMmoommInventory as jest.Mock).mockResolvedValue(undefined)
        ;(readRuntimeMmoommInventory as jest.Mock).mockResolvedValue({})
        ;(appendRuntimeMmoommInventoryMovements as jest.Mock).mockResolvedValue([])
        ;(appendRuntimeMmoommInventoryMovement as jest.Mock).mockResolvedValue({ factId: ids.operation, idempotent: false })
        ;(policy.validateMmoommShipFitting as jest.Mock).mockReturnValue({ ok: true, value: calculation })
    })

    it('creates the starter ship and persistent state from an ID-free snapshot without taking pilot control', async () => {
        const defaultWorld = row(ids.world, { IsDefault: true })
        ;(domain.findByField as jest.Mock).mockImplementation(async (codename: string) => {
            if (codename === 'FlightShip') return null
            if (codename === 'GameWorld') return defaultWorld
            return null
        })
        ;(domain.insert as jest.Mock).mockResolvedValue(shipRow())

        const result = await run('mmoomm.ship.operations.snapshot', {})

        expect(domain.lockAdvisory).toHaveBeenCalledWith(
            `mmoomm-starter-ship:${context.applicationId}:${context.workspaceId}:${context.actorId}`
        )
        expect(domain.insert).toHaveBeenCalledWith({
            codename: 'FlightShip',
            values: expect.objectContaining({
                NameEn: 'Rookie Ship',
                NameRu: 'Стартовый корабль',
                OwnerUserId: context.actorId,
                WorldId: ids.world,
                ControllerFencingToken: 0
            })
        })
        const starterValues = (domain.insert as jest.Mock).mock.calls[0]?.[0].values as Record<string, unknown>
        expect(starterValues).not.toHaveProperty('ControllerId')
        expect(result.response).toMatchObject({ result: { kind: 'snapshot', snapshot: { shipId: ids.ship } } })
        expect(operationsStore.insertShipState).toHaveBeenCalledWith(
            expect.objectContaining({ ShipId: ids.ship, OwnerUserId: context.actorId })
        )
        expect(operationsStore.appendJournal).toHaveBeenCalledWith(
            ids.operation,
            expect.objectContaining({ EventType: 'state_initialized', ShipId: ids.ship })
        )
    })

    it('reuses the unique actor-owned ship on later ID-free snapshots', async () => {
        ;(domain.findByField as jest.Mock).mockResolvedValue(shipRow())

        const result = await run('mmoomm.ship.operations.snapshot', {})

        expect(domain.lockAdvisory).toHaveBeenCalled()
        expect(domain.insert).not.toHaveBeenCalled()
        expect(result.response).toMatchObject({ result: { kind: 'snapshot', snapshot: { shipId: ids.ship } } })
    })

    it('uses live room position for station access and fails closed without an active flight room', async () => {
        const stationAtLivePosition = row(ids.station, {
            ...stationRow.fields,
            PositionX: 50,
            PositionY: 0,
            PositionZ: 0
        })
        ;(operationsStore.listStationsForWorld as jest.Mock).mockResolvedValue([stationAtLivePosition])
        mockedDescribeFlight.mockResolvedValue({ shipId: ids.ship, position: { x: 50, y: 0, z: 0 }, stations: [] })

        const liveSnapshot = await run('mmoomm.ship.operations.snapshot', { shipId: ids.ship })
        expect(liveSnapshot.response).toMatchObject({
            result: { kind: 'snapshot', snapshot: { nearbyStations: [{ stationId: ids.station.toLowerCase() }] } }
        })

        mockedDescribeFlight.mockResolvedValue(null)
        const disconnectedSnapshot = await run('mmoomm.ship.operations.snapshot', { shipId: ids.ship })
        expect(disconnectedSnapshot.response).toMatchObject({ result: { kind: 'snapshot', snapshot: { nearbyStations: [] } } })
        await expect(
            run('mmoomm.ship.inventory.transfer', {
                shipId: ids.ship,
                stationId: ids.station,
                direction: 'to_ship',
                itemCode: 'ORE',
                quantity: 1
            })
        ).rejects.toMatchObject({ body: { code: 'RUNTIME_SHIP_OPERATIONS_STATION_OUT_OF_RANGE' } })
        expect(operationsStore.updateShipState).not.toHaveBeenCalled()
    })

    it('does not use another controlled ship position to authorize station access', async () => {
        const stationAtLivePosition = row(ids.station, {
            ...stationRow.fields,
            PositionX: 50,
            PositionY: 0,
            PositionZ: 0
        })
        ;(operationsStore.listStationsForWorld as jest.Mock).mockResolvedValue([stationAtLivePosition])
        mockedDescribeFlight.mockResolvedValue({ shipId: ids.otherShip, position: { x: 50, y: 0, z: 0 }, stations: [] })

        const snapshot = await run('mmoomm.ship.operations.snapshot', { shipId: ids.ship })
        expect(snapshot.response).toMatchObject({ result: { kind: 'snapshot', snapshot: { nearbyStations: [] } } })
        ;(operationsStore.updateShipState as jest.Mock).mockClear()
        ;(operationsStore.appendJournal as jest.Mock).mockClear()
        ;(operationsStore.insertStationState as jest.Mock).mockClear()
        ;(operationsStore.updateStationState as jest.Mock).mockClear()

        const stationMutations = [
            {
                command: 'mmoomm.ship.inventory.transfer' as const,
                payload: { shipId: ids.ship, stationId: ids.station, direction: 'to_ship', itemCode: 'ORE', quantity: 1 }
            },
            {
                command: 'mmoomm.ship.fitting.apply' as const,
                payload: { shipId: ids.ship, assignments: [{ slotCode: 'high-1', itemCode: null }] }
            },
            { command: 'mmoomm.ship.fitting.preset.apply' as const, payload: { shipId: ids.ship, presetId: ids.operation } }
        ]
        for (const { command, payload } of stationMutations) {
            await expect(run(command, payload)).rejects.toMatchObject({
                body: { code: 'RUNTIME_SHIP_OPERATIONS_STATION_OUT_OF_RANGE' }
            })
        }

        expect(operationsStore.updateShipState).not.toHaveBeenCalled()
        expect(operationsStore.appendJournal).not.toHaveBeenCalled()
        expect(operationsStore.insertStationState).not.toHaveBeenCalled()
        expect(operationsStore.updateStationState).not.toHaveBeenCalled()
        expect(appendRuntimeMmoommInventoryMovement).not.toHaveBeenCalled()
    })

    it('resolves an omitted ship ID from the authenticated actor and does not bootstrap a ship for mutations', async () => {
        await run('mmoomm.ship.fitting.preview', { assignments: [{ slotCode: 'high-1', itemCode: null }] })

        expect(operationsStore.findShipByOwner).toHaveBeenCalledWith(context.actorId)
        expect(domain.lockAdvisory).not.toHaveBeenCalled()
        expect(domain.insert).not.toHaveBeenCalled()
    })

    it('fails closed when an ID-free mutation has no unique actor-owned ship', async () => {
        ;(operationsStore.findShipByOwner as jest.Mock).mockRejectedValue(new MmoommDomainStoreError('ROW_AMBIGUOUS'))

        await expect(run('mmoomm.ship.fitting.preview', { assignments: [{ slotCode: 'high-1', itemCode: null }] })).rejects.toMatchObject({
            body: { code: 'RUNTIME_SHIP_OPERATIONS_SHIP_STATE_CONFLICT' }
        })
        expect(operationsStore.getShipState).not.toHaveBeenCalled()
        expect(operationsStore.appendJournal).not.toHaveBeenCalled()
    })

    it('does not create a starter ship for an ID-free mutation when the actor has no ship', async () => {
        ;(operationsStore.findShipByOwner as jest.Mock).mockResolvedValue(null)

        await expect(run('mmoomm.ship.fitting.preview', { assignments: [{ slotCode: 'high-1', itemCode: null }] })).rejects.toMatchObject({
            body: { code: 'RUNTIME_SHIP_OPERATIONS_SHIP_NOT_FOUND' }
        })
        expect(domain.lockAdvisory).not.toHaveBeenCalled()
        expect(domain.insert).not.toHaveBeenCalled()
    })

    it('rejects a ship owner mismatch before creating persistent ship state', async () => {
        ;(operationsStore.getShip as jest.Mock).mockResolvedValue(shipRow(ids.otherActor))

        await expect(
            run('mmoomm.ship.inventory.transfer', {
                shipId: ids.ship,
                stationId: ids.station,
                direction: 'to_ship',
                itemCode: 'ORE',
                quantity: 1
            })
        ).rejects.toBeTruthy()

        expect(operationsStore.getShipState).not.toHaveBeenCalled()
        expect(operationsStore.updateShipState).not.toHaveBeenCalled()
        expect(operationsStore.appendJournal).not.toHaveBeenCalled()
    })

    it('records ship cargo in the canonical ledger with station stock and journal in one command execution', async () => {
        const state = {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":null}',
            PresetsJson: '[]',
            UpdatedAtMs: 1
        }
        ;(operationsStore.insertShipState as jest.Mock).mockResolvedValue(row(ids.state, state))

        const result = await run('mmoomm.ship.inventory.transfer', {
            shipId: ids.ship,
            stationId: ids.station,
            direction: 'to_ship',
            itemCode: 'ORE',
            quantity: 1
        })

        expect(result.response).toMatchObject({
            result: {
                kind: 'transfer',
                snapshot: {
                    cargo: [{ itemCode: 'ORE', quantity: 1 }],
                    nearbyStations: [{ inventory: [{ itemCode: 'ORE', quantity: 9 }] }]
                }
            }
        })
        expect(appendRuntimeMmoommInventoryMovement).toHaveBeenCalledWith(
            expect.objectContaining({ actorId: ids.actor, applicationId: context.applicationId }),
            expect.objectContaining({ itemCode: 'ORE', quantityDelta: 1 })
        )
        expect(operationsStore.updateShipState).not.toHaveBeenCalled()
        expect((operationsStore.insertShipState as jest.Mock).mock.calls[0]?.[0]).not.toHaveProperty('CargoJson')
        expect(operationsStore.updateShipState).not.toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ CargoJson: expect.anything() })
        )
        expect(operationsStore.insertStationState).toHaveBeenCalledWith(expect.objectContaining({ StockJson: '{"ORE":9}' }))
        expect(operationsStore.appendJournal).toHaveBeenCalledWith(
            ids.operation,
            expect.objectContaining({ EventType: 'inventory_transferred' })
        )
    })

    it('reads canonical ledger cargo and restores named presets from ship state on a snapshot request', async () => {
        const state = row(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":null}',
            PresetsJson:
                '[{"presetId":"019b0000-0000-7000-8000-000000000013","name":"Mining","assignments":{"high-1":null},"updatedAtMs":4000}]',
            UpdatedAtMs: 4_000
        })
        ;(operationsStore.getShipState as jest.Mock).mockResolvedValue(state)
        ;(readRuntimeMmoommInventory as jest.Mock).mockResolvedValue({ ORE: 2 })

        const result = await run('mmoomm.ship.operations.snapshot', { shipId: ids.ship })

        expect(result.response).toMatchObject({
            result: {
                kind: 'snapshot',
                snapshot: {
                    cargo: [{ itemCode: 'ORE', quantity: 2 }],
                    presets: [{ presetId: '019b0000-0000-7000-8000-000000000013', name: 'Mining' }]
                }
            }
        })
        expect(operationsStore.insertShipState).not.toHaveBeenCalled()
    })

    it('does not persist an invalid fitting draft', async () => {
        const state = row(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":null}',
            PresetsJson: '[]',
            UpdatedAtMs: 1
        })
        ;(operationsStore.getShipState as jest.Mock).mockResolvedValue(state)
        ;(policy.validateMmoommShipFitting as jest.Mock).mockReturnValue({ ok: false, code: 'INCOMPATIBLE_ITEM' })

        await expect(
            run('mmoomm.ship.fitting.apply', {
                shipId: ids.ship,
                assignments: [{ slotCode: 'high-1', itemCode: 'ORE' }]
            })
        ).rejects.toBeTruthy()

        expect(operationsStore.updateShipState).not.toHaveBeenCalled()
        expect(operationsStore.appendJournal).not.toHaveBeenCalled()
    })

    it('moves fitted equipment out of canonical cargo and restores it when unfitted', async () => {
        const cargoState = row(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":null}',
            PresetsJson: '[]',
            UpdatedAtMs: 1
        })
        const fittedState = row(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":"MINING_LASER"}',
            PresetsJson: '[]',
            UpdatedAtMs: 5_000
        })
        ;(operationsStore.getShipState as jest.Mock).mockResolvedValueOnce(cargoState).mockResolvedValueOnce(fittedState)
        ;(readRuntimeMmoommInventory as jest.Mock).mockResolvedValueOnce({ MINING_LASER: 1 }).mockResolvedValueOnce({})
        ;(policy.validateMmoommShipFitting as jest.Mock)
            .mockReturnValueOnce({
                ok: true,
                value: { ...calculation, cargo: {}, fitting: { 'high-1': 'MINING_LASER' } }
            })
            .mockReturnValueOnce({
                ok: true,
                value: { ...calculation, cargo: { MINING_LASER: 1 }, fitting: { 'high-1': null } }
            })

        const fitted = await run(
            'mmoomm.ship.fitting.apply',
            { shipId: ids.ship, assignments: [{ slotCode: 'high-1', itemCode: 'MINING_LASER' }] },
            ids.fitOperation
        )
        expect(fitted.response).toMatchObject({ result: { kind: 'fit-applied', snapshot: { cargo: [] } } })

        const unfitted = await run(
            'mmoomm.ship.fitting.apply',
            { shipId: ids.ship, assignments: [{ slotCode: 'high-1', itemCode: null }] },
            ids.unfitOperation
        )
        expect(unfitted.response).toMatchObject({
            result: { kind: 'fit-applied', snapshot: { cargo: [{ itemCode: 'MINING_LASER', quantity: 1 }] } }
        })
        expect(appendRuntimeMmoommInventoryMovements).toHaveBeenNthCalledWith(1, expect.objectContaining({ actorId: ids.actor }), [
            expect.objectContaining({
                itemCode: 'MINING_LASER',
                quantityDelta: -1,
                stationCode: 'SOL_STATION',
                sourceRowId: ids.fitOperation,
                sourceLineId: 'fitting:equip:MINING_LASER',
                occurredAtMs: 5_000
            })
        ])
        expect(appendRuntimeMmoommInventoryMovements).toHaveBeenNthCalledWith(2, expect.objectContaining({ actorId: ids.actor }), [
            expect.objectContaining({
                itemCode: 'MINING_LASER',
                quantityDelta: 1,
                stationCode: 'SOL_STATION',
                sourceRowId: ids.unfitOperation,
                sourceLineId: 'fitting:unequip:MINING_LASER',
                occurredAtMs: 5_000
            })
        ])
    })

    it('moves canonical cargo when applying a saved fitting preset', async () => {
        const state = row(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":null}',
            PresetsJson:
                '[{"presetId":"019b0000-0000-7000-8000-000000000013","name":"Mining","assignments":{"high-1":"MINING_LASER"},"updatedAtMs":4000}]',
            UpdatedAtMs: 4_000
        })
        ;(operationsStore.getShipState as jest.Mock).mockResolvedValue(state)
        ;(readRuntimeMmoommInventory as jest.Mock).mockResolvedValueOnce({ MINING_LASER: 1 }).mockResolvedValueOnce({})
        ;(policy.applyMmoommShipFittingPreset as jest.Mock).mockReturnValue({
            ok: true,
            value: { ...calculation, cargo: {}, fitting: { 'high-1': 'MINING_LASER' } }
        })

        const result = await run(
            'mmoomm.ship.fitting.preset.apply',
            { shipId: ids.ship, presetId: '019b0000-0000-7000-8000-000000000013' },
            ids.fitOperation
        )

        expect(result.response).toMatchObject({
            result: {
                kind: 'preset-applied',
                snapshot: { cargo: [], fitting: [{ slotCode: 'high-1', itemCode: 'MINING_LASER' }] }
            }
        })
        expect(appendRuntimeMmoommInventoryMovements).toHaveBeenCalledWith(
            expect.objectContaining({ actorId: ids.actor, workspaceId: ids.workspace }),
            [
                expect.objectContaining({
                    itemCode: 'MINING_LASER',
                    quantityDelta: -1,
                    stationCode: 'SOL_STATION',
                    sourceRowId: ids.fitOperation,
                    sourceLineId: 'fitting:equip:MINING_LASER',
                    occurredAtMs: 5_000
                })
            ]
        )
        expect(operationsStore.updateShipState).toHaveBeenCalledWith(
            state,
            expect.objectContaining({ FittingJson: '{"high-1":"MINING_LASER"}', UpdatedAtMs: 5_000 })
        )
        expect(operationsStore.appendJournal).toHaveBeenCalledWith(
            ids.fitOperation,
            expect.objectContaining({ EventType: 'fitting_preset_applied', StationId: ids.station })
        )
    })

    it('revalidates saved presets against current inventory before applying them', async () => {
        const state = row(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{"high-1":null}',
            PresetsJson:
                '[{"presetId":"019b0000-0000-7000-8000-000000000013","name":"Mining","assignments":{"high-1":"LASER"},"updatedAtMs":4000}]',
            UpdatedAtMs: 4_000
        })
        ;(operationsStore.getShipState as jest.Mock).mockResolvedValue(state)
        ;(policy.applyMmoommShipFittingPreset as jest.Mock).mockReturnValue({ ok: false, code: 'INSUFFICIENT_STOCK' })

        await expect(
            run('mmoomm.ship.fitting.preset.apply', {
                shipId: ids.ship,
                presetId: '019b0000-0000-7000-8000-000000000013'
            })
        ).rejects.toBeTruthy()

        expect(policy.applyMmoommShipFittingPreset).toHaveBeenCalledWith(
            expect.objectContaining({ preset: expect.objectContaining({ name: 'Mining' }) })
        )
        expect(operationsStore.updateShipState).not.toHaveBeenCalled()
        expect(operationsStore.appendJournal).not.toHaveBeenCalled()
    })
})
