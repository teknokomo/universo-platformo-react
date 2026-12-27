import type { DbExecutor } from '@universo-react/utils'
import { MmoommDomainStoreError, createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import {
    executeMmoommRuntimeCommand,
    parseMmoommRuntimeCommandPayload,
    type MmoommRuntimeCommandName,
    type ParsedMmoommRuntimeCommand
} from '../../services/runtimeMmoommCommandService'
import { executeMmoommOnboardingCommand } from '../../services/runtimeMmoommOnboardingCommandService'
import { executeMmoommOrganizationCommand } from '../../services/runtimeMmoommOrganizationCommandService'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})

jest.mock('../../services/runtimeMmoommOrganizationCommandService', () => ({
    executeMmoommOrganizationCommand: jest.fn(async (params: { operationId: string; commandName: string; payload: unknown }) => ({
        response: { operationId: params.operationId, commandName: params.commandName, payload: params.payload }
    }))
}))

jest.mock('../../services/runtimeMmoommOnboardingCommandService', () => ({
    ...jest.requireActual('../../services/runtimeMmoommOnboardingCommandService'),
    executeMmoommOnboardingCommand: jest.fn()
}))

jest.mock('../../services/runtimeFlightRoomBridge', () => ({
    ...jest.requireActual('../../services/runtimeFlightRoomBridge'),
    describeFlightContextForRuntimeScope: jest.fn()
}))

const mockedCreateDomainStore = createMmoommDomainStore as jest.MockedFunction<typeof createMmoommDomainStore>
const mockedExecuteOnboardingCommand = executeMmoommOnboardingCommand as jest.MockedFunction<typeof executeMmoommOnboardingCommand>
const mockedDescribeFlightContext = jest.mocked(
    require('../../services/runtimeFlightRoomBridge').describeFlightContextForRuntimeScope
) as jest.MockedFunction<(...args: unknown[]) => Promise<unknown>>

const ids = {
    application: '019b0000-0000-7000-8000-000000000001',
    owner: '019b0000-0000-7000-8000-000000000002',
    otherOwner: '019b0000-0000-7000-8000-000000000003',
    workspace: '019b0000-0000-7000-8000-000000000004',
    runtimeScope: '019b0000-0000-7000-8000-000000000005',
    worldA: '019b0000-0000-7000-8000-000000000006',
    worldB: '019b0000-0000-7000-8000-000000000007',
    gateA: '019b0000-0000-7000-8000-000000000008',
    gateB: '019b0000-0000-7000-8000-000000000009',
    ship: '019b0000-0000-7000-8000-000000000010',
    starterShip: '019b0000-0000-7000-8000-000000000011',
    acquire: '019b0000-0000-7000-8000-000000000012',
    renew: '019b0000-0000-7000-8000-000000000013',
    staleRenew: '019b0000-0000-7000-8000-000000000014',
    revoke: '019b0000-0000-7000-8000-000000000015',
    transfer: '019b0000-0000-7000-8000-000000000016',
    commit: '019b0000-0000-7000-8000-000000000017',
    arrive: '019b0000-0000-7000-8000-000000000018',
    facility: '019b0000-0000-7000-8000-000000000019',
    productionState: '019b0000-0000-7000-8000-000000000020',
    productionJob: '019b0000-0000-7000-8000-000000000021',
    productionReserve: '019b0000-0000-7000-8000-000000000022',
    productionStart: '019b0000-0000-7000-8000-000000000023',
    productionCatalog: '019b0000-0000-7000-8000-000000000024',
    productionInitialize: '019b0000-0000-7000-8000-000000000025',
    shipIntegrityPolicy: '019b0000-0000-7000-8000-000000000026',
    shipIntegrityState: '019b0000-0000-7000-8000-000000000027',
    shipIntegrityHazard: '019b0000-0000-7000-8000-000000000028',
    organization: '019b0000-0000-7000-8000-000000000029'
} as const

const context = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.owner,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: ids.runtimeScope
}

const executor = { query: jest.fn() } as unknown as DbExecutor

const fieldTypes = {
    GameWorld: { IsDefault: 'BOOLEAN', Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING' },
    FlightGate: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        RouteCode: 'STRING',
        WorldId: 'REF',
        DestinationWorldId: 'REF',
        PositionX: 'NUMBER',
        PositionY: 'NUMBER',
        PositionZ: 'NUMBER',
        InteractionRange: 'NUMBER'
    },
    FlightShip: {
        NameEn: 'STRING',
        NameRu: 'STRING',
        OwnerUserId: 'STRING',
        WorldId: 'REF',
        PositionX: 'NUMBER',
        PositionY: 'NUMBER',
        PositionZ: 'NUMBER',
        ActiveTransferId: 'STRING',
        ControllerId: 'STRING',
        ControllerFencingToken: 'NUMBER',
        ControllerAcquiredAtMs: 'NUMBER',
        ControllerExpiresAtMs: 'NUMBER',
        ControllerRenewedAtMs: 'NUMBER'
    },
    FlightGateTransfer: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        SourceWorldId: 'REF',
        SourceGateId: 'REF',
        DestinationWorldId: 'REF',
        DestinationGateId: 'REF',
        Status: 'STRING',
        ReservedAtMs: 'NUMBER',
        CommittedAtMs: 'NUMBER',
        RecoveringAtMs: 'NUMBER',
        ArrivedAtMs: 'NUMBER',
        CancelledAtMs: 'NUMBER'
    },
    ProductionFacility: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING', OwnerUserId: 'STRING', WorldId: 'REF' },
    ProductionCatalog: { Code: 'STRING', RecipeCatalogJson: 'STRING', StarterInventoryJson: 'STRING' },
    ProductionState: {
        OwnerUserId: 'STRING',
        FacilityId: 'REF',
        WorldId: 'REF',
        Revision: 'NUMBER',
        StateJson: 'STRING'
    },
    MmoommShipIntegrityPolicy: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        MaxIntegrity: 'NUMBER',
        InitialIntegrity: 'NUMBER',
        DefenseRating: 'NUMBER',
        HazardNameEn: 'STRING',
        HazardNameRu: 'STRING',
        HazardDescriptionEn: 'STRING',
        HazardDescriptionRu: 'STRING',
        TestHazardJson: 'STRING',
        RepairNameEn: 'STRING',
        RepairNameRu: 'STRING',
        RepairDescriptionEn: 'STRING',
        RepairDescriptionRu: 'STRING',
        RepairPolicyJson: 'STRING'
    },
    MmoommShipIntegrityState: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        Revision: 'NUMBER',
        StateJson: 'STRING'
    },
    MmoommShipRepairService: { Code: 'STRING', StationId: 'REF', NameEn: 'STRING', NameRu: 'STRING', IsEnabled: 'BOOLEAN' },
    MmoommOperationsStation: {
        NameEn: 'STRING',
        NameRu: 'STRING',
        WorldId: 'REF',
        PositionX: 'NUMBER',
        PositionY: 'NUMBER',
        PositionZ: 'NUMBER',
        DockingRangeMeters: 'NUMBER',
        IsPublic: 'BOOLEAN'
    },
    MmoommShipOperationsState: { ShipId: 'REF', OwnerUserId: 'STRING', CargoJson: 'STRING', UpdatedAtMs: 'NUMBER' },
    MmoommItemDefinition: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING' }
} as const

type TestRow = { id: string; version: number; fields: Record<string, unknown> }
type MockStore = {
    list: jest.Mock
    resolveObject: jest.Mock
    findById: jest.Mock
    findByField: jest.Mock
    insert: jest.Mock
    update: jest.Mock
    lockAdvisory: jest.Mock
}

const makeWorld = (id: string, isDefault: boolean, code: string): TestRow => ({
    id,
    version: 1,
    fields: { IsDefault: isDefault, Code: code, NameEn: code, NameRu: code }
})

const makeProductionSnapshot = (ownerUserId = ids.owner, facilityId = ids.facility, worldId = ids.worldA, revision = 0) => ({
    ownerUserId,
    facilityId,
    worldId,
    revision,
    recipes: [
        {
            recipeId: 'basic-alloy',
            ownerUserId,
            facilityId,
            worldId,
            durationMsPerBatch: 500,
            inputs: [{ itemId: 'ore', unitId: 'kg', quantity: 2 }],
            outputs: [{ itemId: 'alloy', unitId: 'kg', quantity: 1 }]
        }
    ],
    inventory: [{ itemId: 'ore', unitId: 'kg', quantity: 10 }],
    jobs: [],
    operations: []
})

const makeProductionFacility = (ownerUserId = ids.owner): TestRow => ({
    id: ids.facility,
    version: 1,
    fields: { Code: 'USER-OWNER', NameEn: 'Rookie Factory', NameRu: 'Стартовая фабрика', OwnerUserId: ownerUserId, WorldId: ids.worldA }
})

const makeProductionCatalog = (): TestRow => ({
    id: ids.productionCatalog,
    version: 1,
    fields: {
        Code: 'starter',
        RecipeCatalogJson: JSON.stringify([
            {
                recipeId: 'basic-alloy',
                durationMsPerBatch: 500,
                inputs: [{ itemId: 'ore', unitId: 'kg', quantity: 2 }],
                outputs: [{ itemId: 'alloy', unitId: 'kg', quantity: 1 }]
            }
        ]),
        StarterInventoryJson: JSON.stringify([{ itemId: 'ore', unitId: 'kg', quantity: 10 }])
    }
})

const makeProductionState = (ownerUserId = ids.owner, revision = 0): TestRow => ({
    id: ids.productionState,
    version: 1,
    fields: {
        OwnerUserId: ownerUserId,
        FacilityId: ids.facility,
        WorldId: ids.worldA,
        Revision: revision,
        StateJson: JSON.stringify(makeProductionSnapshot(ownerUserId, ids.facility, ids.worldA, revision))
    }
})

const makeShip = (ownerUserId = ids.owner): TestRow => ({
    id: ids.ship,
    version: 1,
    fields: {
        NameEn: 'Test Ship',
        NameRu: 'Тестовый корабль',
        OwnerUserId: ownerUserId,
        WorldId: ids.worldA,
        PositionX: 0,
        PositionY: 0,
        PositionZ: 0,
        ActiveTransferId: null,
        ControllerId: null,
        ControllerFencingToken: 0,
        ControllerAcquiredAtMs: null,
        ControllerExpiresAtMs: null,
        ControllerRenewedAtMs: null
    }
})

const makeGate = (params: {
    id: string
    code: string
    worldId: string
    destinationWorldId: string
    position: [number, number, number]
}): TestRow => ({
    id: params.id,
    version: 1,
    fields: {
        Code: params.code,
        NameEn: params.code,
        NameRu: params.code,
        RouteCode: 'ROUTE-1',
        WorldId: params.worldId,
        DestinationWorldId: params.destinationWorldId,
        PositionX: params.position[0],
        PositionY: params.position[1],
        PositionZ: params.position[2],
        InteractionRange: 100
    }
})

const createStoreHarness = (ship?: TestRow): { store: MockStore; rows: Map<string, Map<string, TestRow>> } => {
    const rows = new Map<string, Map<string, TestRow>>()
    const addRow = (codename: string, row: TestRow) => {
        const byId = rows.get(codename) ?? new Map<string, TestRow>()
        byId.set(row.id, row)
        rows.set(codename, byId)
    }
    addRow('GameWorld', makeWorld(ids.worldA, true, 'WORLD-A'))
    addRow('GameWorld', makeWorld(ids.worldB, false, 'WORLD-B'))
    addRow('ProductionFacility', makeProductionFacility())
    addRow('ProductionCatalog', makeProductionCatalog())
    addRow('ProductionState', makeProductionState())
    addRow('MmoommShipIntegrityPolicy', {
        id: ids.shipIntegrityPolicy,
        version: 1,
        fields: {
            Code: 'standard',
            NameEn: 'Standard ship',
            NameRu: 'Стандартный корабль',
            MaxIntegrity: 100_000,
            InitialIntegrity: 100_000,
            DefenseRating: 0,
            HazardNameEn: 'Test hazard',
            HazardNameRu: 'Тестовая опасность',
            HazardDescriptionEn: 'A controlled test hazard.',
            HazardDescriptionRu: 'Контролируемая тестовая опасность.',
            TestHazardJson: JSON.stringify({ hazardId: ids.shipIntegrityHazard, damagePerActivation: 1_000, cooldownMs: 1_000 }),
            RepairNameEn: 'Station repair',
            RepairNameRu: 'Ремонт на станции',
            RepairDescriptionEn: 'Repair the ship at a station.',
            RepairDescriptionRu: 'Отремонтируйте корабль на станции.',
            RepairPolicyJson: JSON.stringify({ resourceCostPerIntegrity: { alloy: 1 } })
        }
    })
    addRow(
        'FlightGate',
        makeGate({ id: ids.gateA, code: 'GATE-A', worldId: ids.worldA, destinationWorldId: ids.worldB, position: [1, 2, 3] })
    )
    addRow(
        'FlightGate',
        makeGate({ id: ids.gateB, code: 'GATE-B', worldId: ids.worldB, destinationWorldId: ids.worldA, position: [4, 5, 6] })
    )
    if (ship) addRow('FlightShip', ship)

    const objects = Object.fromEntries(
        Object.entries(fieldTypes).map(([codename, fields]) => [
            codename,
            { fields: new Map(Object.entries(fields).map(([name, dataType]) => [name, { dataType }])) }
        ])
    )
    const store: MockStore = {
        list: jest.fn(async ({ codename }: { codename: string }) => [...(rows.get(codename)?.values() ?? [])]),
        resolveObject: jest.fn(async (codename: string) => {
            const object = objects[codename]
            if (!object) throw new MmoommDomainStoreError('OBJECT_UNAVAILABLE')
            return object
        }),
        findById: jest.fn(async (codename: string, rowId: string) => {
            const row = rows.get(codename)?.get(rowId)
            if (!row) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
            return row
        }),
        findByField: jest.fn(async (codename: string, field: string, value: unknown) => {
            return [...(rows.get(codename)?.values() ?? [])].find((row) => row.fields[field] === value) ?? null
        }),
        insert: jest.fn(async (input: { codename: string; rowId?: string; values: Record<string, unknown> }) => {
            const row: TestRow = {
                id:
                    input.rowId ??
                    (input.codename === 'ProductionFacility'
                        ? ids.facility
                        : input.codename === 'ProductionState'
                        ? ids.productionState
                        : input.codename === 'MmoommShipIntegrityState'
                        ? ids.shipIntegrityState
                        : ids.starterShip),
                version: 1,
                fields: { ...input.values }
            }
            addRow(input.codename, row)
            return row
        }),
        update: jest.fn(async (input: { codename: string; rowId: string; expectedVersion: number; values: Record<string, unknown> }) => {
            const row = rows.get(input.codename)?.get(input.rowId)
            if (!row || row.version !== input.expectedVersion) throw new Error('Expected-version CAS failed')
            const updated = { ...row, version: row.version + 1, fields: { ...row.fields, ...input.values } }
            addRow(input.codename, updated)
            return updated
        }),
        lockAdvisory: jest.fn().mockResolvedValue(undefined)
    }
    mockedCreateDomainStore.mockReturnValue(store as unknown as ReturnType<typeof createMmoommDomainStore>)
    return { store, rows }
}

type ControllerLease = {
    controllerId: string
    acquiredAtMs: number
    expiresAtMs: number
    lastRenewedAtMs?: number
}
type ControllerState = { shipId: string; ownerUserId: string; fencingToken: number; lease: ControllerLease | null }
type ControllerInput = {
    type: 'acquire' | 'renew' | 'revoke'
    actorUserId: string
    controllerId: string
    fencingToken?: number
    nowMs: number
    leaseDurationMs?: number
}
type GateTransfer = {
    transferId: string
    shipId: string
    ownerUserId: string
    sourceWorldId: string
    sourceGateId: string
    destinationWorldId: string
    destinationGateId: string
    status: 'reserved' | 'committed' | 'recovering' | 'arrived' | 'cancelled'
    reservedAtMs: number
    committedAtMs?: number
    recoveringAtMs?: number
    arrivedAtMs?: number
    cancelledAtMs?: number
}
type GateInput = {
    type: 'reserve' | 'commit' | 'recover' | 'arrive' | 'cancel'
    transferId: string
    actorUserId: string
    ship: { shipId: string; ownerUserId: string; worldId: string }
    nowMs: number
    sourceWorldId?: string
    sourceGate?: { gateId: string; worldId: string }
    destinationWorldId?: string
    destinationGate?: { gateId: string; worldId: string }
}

const createTrustedPolicy = (): MmoommCommandPolicy => ({
    createMmoommGateTransferState: jest.fn(() => ({ transfers: [] })),
    transitionMmoommGateTransfer: jest.fn((rawState: unknown, rawInput: unknown) => {
        const state = rawState as { transfers?: GateTransfer[] }
        const input = rawInput as GateInput
        const current = state.transfers?.find((transfer) => transfer.transferId === input.transferId)
        if (input.type === 'reserve' && !current && input.sourceGate && input.destinationGate) {
            const transfer: GateTransfer = {
                transferId: input.transferId,
                shipId: input.ship.shipId,
                ownerUserId: input.actorUserId,
                sourceWorldId: input.sourceWorldId as string,
                sourceGateId: input.sourceGate.gateId,
                destinationWorldId: input.destinationWorldId as string,
                destinationGateId: input.destinationGate.gateId,
                status: 'reserved',
                reservedAtMs: input.nowMs
            }
            return {
                ok: true,
                changed: true,
                hostCommands: [{ type: 'compare_and_set_transfer', expectedStatus: null, transfer }],
                state: { transfers: [transfer] },
                transfer
            }
        }
        if (!current || current.shipId !== input.ship.shipId || current.ownerUserId !== input.actorUserId) return { ok: false }
        if (input.type === 'arrive' && current.status === 'arrived') {
            return { ok: true, changed: false, hostCommands: [], state, transfer: current }
        }
        const nextStatus =
            input.type === 'commit' && current.status === 'reserved'
                ? 'committed'
                : input.type === 'arrive' && current.status === 'committed'
                ? 'arrived'
                : null
        if (!nextStatus) return { ok: false }
        const transfer: GateTransfer = {
            ...current,
            status: nextStatus,
            ...(nextStatus === 'committed' ? { committedAtMs: input.nowMs } : { arrivedAtMs: input.nowMs })
        }
        return {
            ok: true,
            changed: true,
            hostCommands: [{ type: 'compare_and_set_transfer', expectedStatus: current.status, transfer }],
            state: { transfers: [transfer] },
            transfer
        }
    }),
    createMmoommControllerLeaseState: jest.fn((state: unknown) => state),
    createMmoommShipIntegrityState: jest.fn((rawSnapshot: unknown) => {
        const snapshot = rawSnapshot as {
            shipId: string
            ownerUserId: string
            initialIntegrity: number
            maxIntegrity: number
            defenseRating: number
        }
        return {
            ok: true,
            state: {
                shipId: snapshot.shipId,
                ownerUserId: snapshot.ownerUserId,
                revision: 0,
                integrity: snapshot.initialIntegrity,
                maxIntegrity: snapshot.maxIntegrity,
                defenseRating: snapshot.defenseRating,
                testHazard: snapshot.testHazard,
                repairPolicy: snapshot.repairPolicy,
                events: [],
                operations: []
            }
        }
    }),
    parseMmoommShipIntegrityState: jest.fn((state: unknown) => state),
    transitionMmoommShipIntegrity: jest.fn(() => ({ ok: false, hostCommands: [] })),
    transitionMmoommControllerLease: jest.fn((rawState: unknown, rawInput: unknown) => {
        const state = rawState as ControllerState
        const input = rawInput as ControllerInput
        const lease = state.lease
        const matchingLease =
            lease !== null &&
            lease.controllerId === input.controllerId &&
            state.fencingToken === input.fencingToken &&
            lease.expiresAtMs > input.nowMs &&
            input.actorUserId === state.ownerUserId
        if (input.type === 'acquire') {
            if (input.actorUserId !== state.ownerUserId) return { ok: false }
            if (lease && lease.expiresAtMs > input.nowMs) {
                return lease.controllerId === input.controllerId ? { ok: true, changed: false, hostCommands: [], state } : { ok: false }
            }
            const fencingToken = state.fencingToken + 1
            const nextLease = {
                controllerId: input.controllerId,
                acquiredAtMs: input.nowMs,
                expiresAtMs: input.nowMs + (input.leaseDurationMs as number)
            }
            const nextState = { ...state, fencingToken, lease: nextLease }
            return {
                ok: true,
                changed: true,
                hostCommands: [
                    {
                        type: 'compare_and_set_controller_lease',
                        expectedState: { shipId: state.shipId, ownerUserId: state.ownerUserId, fencingToken: state.fencingToken },
                        nextState
                    }
                ],
                state: nextState
            }
        }
        if (!matchingLease || !lease) return { ok: false }
        const nextState: ControllerState = {
            ...state,
            lease:
                input.type === 'revoke'
                    ? null
                    : { ...lease, expiresAtMs: input.nowMs + (input.leaseDurationMs as number), lastRenewedAtMs: input.nowMs }
        }
        return {
            ok: true,
            changed: true,
            hostCommands: [
                {
                    type: 'compare_and_set_controller_lease',
                    expectedState: { shipId: state.shipId, ownerUserId: state.ownerUserId, fencingToken: state.fencingToken },
                    nextState
                }
            ],
            state: nextState
        }
    }),
    authorizeMmoommControllerWrite: jest.fn(() => true),
    createMmoommProductionState: jest.fn((snapshot: unknown) => snapshot),
    transitionMmoommProductionJob: jest.fn((rawState: unknown, rawCommand: unknown) => {
        const state = rawState as {
            ownerUserId: string
            facilityId: string
            worldId: string
            revision: number
            recipes: unknown[]
            inventory: unknown[]
            jobs: Array<Record<string, unknown>>
            operations: Array<Record<string, unknown>>
        }
        const input = rawCommand as {
            type: 'reserve' | 'start' | 'complete' | 'cancel' | 'recover'
            operationId: string
            actorUserId: string
            facilityId: string
            worldId: string
            expectedRevision: number
            nowMs: number
            jobId: string
            plan?: { steps: unknown[] }
        }
        if (input.expectedRevision !== state.revision) return { ok: false, code: 'STALE_REVISION' }

        const existing = state.jobs.find((candidate) => candidate.jobId === input.jobId) as Record<string, unknown> | undefined
        const status: 'reserved' | 'running' | 'recovering' | 'completed' | 'cancelled' =
            input.type === 'reserve'
                ? 'reserved'
                : input.type === 'start'
                ? 'running'
                : input.type === 'complete'
                ? 'completed'
                : input.type === 'recover'
                ? 'recovering'
                : 'cancelled'
        const job = {
            ...(existing ?? {}),
            jobId: input.jobId,
            ownerUserId: input.actorUserId,
            facilityId: input.facilityId,
            worldId: input.worldId,
            status,
            ...(input.type === 'reserve' ? { plan: input.plan } : {})
        }
        const nextState = {
            ...state,
            revision: state.revision + 1,
            jobs: existing ? state.jobs.map((candidate) => (candidate.jobId === input.jobId ? job : candidate)) : [...state.jobs, job],
            operations: [
                ...state.operations,
                { operationId: input.operationId, requestFingerprint: 'test-fingerprint', jobId: input.jobId, revision: state.revision + 1 }
            ]
        }
        return {
            ok: true,
            state: nextState,
            job,
            changed: true,
            replayed: false,
            hostCommands: [{ type: 'compare_and_set_production_state', expectedRevision: state.revision, nextState }]
        }
    }),
    calculateMmoommShipOperationsCargo: jest.fn(),
    transferMmoommShipInventory: jest.fn(),
    validateMmoommShipFitting: jest.fn(),
    saveMmoommShipFittingPreset: jest.fn(),
    applyMmoommShipFittingPreset: jest.fn(),
    createMmoommOrganizationState: jest.fn(),
    transitionMmoommOrganizationState: jest.fn()
})

const makeCommand = (commandName: MmoommRuntimeCommandName, operationId: string): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId,
    scope: 'runtime',
    commandName,
    payload: {}
})

const runCommand = (
    policy: MmoommCommandPolicy,
    commandName: MmoommRuntimeCommandName,
    operationId: string,
    payload: Record<string, unknown>,
    nowMs: number
) =>
    executeMmoommRuntimeCommand({
        executor,
        context,
        policy,
        command: makeCommand(commandName, operationId),
        payload,
        nowMs
    })

const captureError = (work: () => unknown): unknown => {
    try {
        work()
    } catch (error) {
        return error
    }
    throw new Error('Expected the operation to fail')
}

describe('MMOOMM runtime command service', () => {
    beforeEach(() => {
        mockedCreateDomainStore.mockReset()
        mockedExecuteOnboardingCommand.mockReset()
        mockedDescribeFlightContext.mockReset().mockResolvedValue(null)
        jest.mocked(executeMmoommOrganizationCommand).mockClear()
    })

    it('routes organization commands before flight-domain schema checks', async () => {
        const policy = createTrustedPolicy()
        const result = await runCommand(policy, 'mmoomm.organization.list', ids.acquire, {}, 100)

        expect(executeMmoommOrganizationCommand).toHaveBeenCalledWith({
            executor,
            context,
            policy,
            commandName: 'mmoomm.organization.list',
            operationId: ids.acquire,
            payload: {},
            nowMs: 100
        })
        expect(mockedCreateDomainStore).not.toHaveBeenCalled()
        expect(result.response).toMatchObject({ commandName: 'mmoomm.organization.list' })
    })

    describe('parseMmoommRuntimeCommandPayload', () => {
        it('accepts the supported payload shape and rejects extra or malformed values', () => {
            expect(parseMmoommRuntimeCommandPayload('mmoomm.production.initialize', {})).toEqual({})
            expect(parseMmoommRuntimeCommandPayload('mmoomm.control.acquire', { controllerId: 'pilot-1' })).toEqual({
                controllerId: 'pilot-1'
            })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.gate.reserve', {
                    sourceGateId: ids.gateA,
                    destinationGateId: ids.gateB
                })
            ).toEqual({ sourceGateId: ids.gateA, destinationGateId: ids.gateB })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.production.reserve', {
                    productionStateId: ids.productionState,
                    facilityId: ids.facility,
                    worldId: ids.worldA,
                    expectedRevision: 0,
                    jobId: ids.productionJob,
                    plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                })
            ).toMatchObject({ productionStateId: ids.productionState, jobId: ids.productionJob })
            expect(parseMmoommRuntimeCommandPayload('mmoomm.ship.operations.snapshot', {})).toEqual({})
            expect(parseMmoommRuntimeCommandPayload('mmoomm.organization.list', {})).toEqual({})
            expect(parseMmoommRuntimeCommandPayload('mmoomm.market.orderbook.snapshot', { accountType: 'player' })).toEqual({
                accountType: 'player'
            })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.market.orderbook.snapshot', {
                    accountType: 'organization',
                    organizationId: ids.organization,
                    itemCode: 'ORE'
                })
            ).toEqual({ accountType: 'organization', organizationId: ids.organization, itemCode: 'ORE' })
            expect(() =>
                parseMmoommRuntimeCommandPayload('mmoomm.market.orderbook.snapshot', {
                    accountType: 'player',
                    organizationId: ids.organization
                })
            ).toThrow()
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.market.order.place', {
                    accountType: 'player',
                    side: 'buy',
                    itemCode: 'ORE',
                    quantity: 2,
                    limitPriceUnits: 1250
                })
            ).toEqual({
                accountType: 'player',
                side: 'buy',
                itemCode: 'ORE',
                quantity: 2,
                limitPriceUnits: 1250
            })
            expect(() =>
                parseMmoommRuntimeCommandPayload('mmoomm.market.order.place', {
                    accountType: 'player',
                    organizationId: ids.organization,
                    side: 'buy',
                    itemCode: 'ORE',
                    quantity: 2,
                    limitPriceUnits: 1250
                })
            ).toThrow()
            expect(parseMmoommRuntimeCommandPayload('mmoomm.market.order.cancel', { orderId: ids.productionJob })).toEqual({
                orderId: ids.productionJob
            })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.organization.directory.search', {
                    organizationId: ids.application,
                    search: 'pilot',
                    locale: 'en'
                })
            ).toEqual({ organizationId: ids.application, search: 'pilot', locale: 'en' })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.organization.create', {
                    name: 'Orbital Union',
                    description: 'Shared operations'
                })
            ).toEqual({ name: 'Orbital Union', description: 'Shared operations' })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.ship.inventory.transfer', {
                    stationId: ids.facility,
                    direction: 'to_ship',
                    itemCode: 'ore',
                    quantity: 1
                })
            ).toMatchObject({ stationId: ids.facility, direction: 'to_ship', itemCode: 'ore', quantity: 1 })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.ship.fitting.preview', {
                    assignments: [{ slotCode: 'high-1', itemCode: null }]
                })
            ).toEqual({ assignments: [{ slotCode: 'high-1', itemCode: null }] })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.ship.fitting.apply', {
                    assignments: [{ slotCode: 'high-1', itemCode: 'laser' }]
                })
            ).toEqual({ assignments: [{ slotCode: 'high-1', itemCode: 'laser' }] })
            expect(
                parseMmoommRuntimeCommandPayload('mmoomm.ship.fitting.preset.save', {
                    name: 'Scout fit',
                    assignments: [{ slotCode: 'high-1', itemCode: 'laser' }]
                })
            ).toMatchObject({ name: 'Scout fit' })
            expect(parseMmoommRuntimeCommandPayload('mmoomm.ship.fitting.preset.apply', { presetId: ids.productionJob })).toEqual({
                presetId: ids.productionJob
            })

            const invalidPayloads: Array<[MmoommRuntimeCommandName, unknown]> = [
                ['mmoomm.control.acquire', { controllerId: 'pilot-1', extra: true }],
                ['mmoomm.control.acquire', { controllerId: 'pilot one' }],
                ['mmoomm.production.initialize', { worldId: ids.worldA }],
                ['mmoomm.control.renew', { controllerId: 'pilot-1', fencingToken: -1 }],
                ['mmoomm.control.renew', { controllerId: 'pilot-1', fencingToken: 1.5 }],
                ['mmoomm.gate.reserve', { sourceGateId: ids.gateA, destinationGateId: ids.gateA }],
                ['mmoomm.gate.commit', { transferId: '123e4567-e89b-42d3-a456-426614174000' }],
                ['mmoomm.gate.arrive', { transferId: ids.transfer, unexpected: 'field' }],
                ['mmoomm.organization.create', { name: 'A', ownerUserId: ids.owner }],
                [
                    'mmoomm.organization.directory.search',
                    { organizationId: ids.application, search: 'x', locale: 'en', ownerUserId: ids.owner }
                ],
                [
                    'mmoomm.organization.invite',
                    { organizationId: ids.application, invitedUserId: ids.owner, role: 'owner', expectedRevision: 0 }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: '123e4567-e89b-42d3-a456-426614174000',
                        facilityId: ids.facility,
                        worldId: ids.worldA,
                        expectedRevision: 0,
                        jobId: ids.productionJob,
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: ids.productionState,
                        facilityId: '123e4567-e89b-42d3-a456-426614174000',
                        worldId: ids.worldA,
                        expectedRevision: 0,
                        jobId: ids.productionJob,
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: ids.productionState,
                        facilityId: ids.facility,
                        worldId: '123e4567-e89b-42d3-a456-426614174000',
                        expectedRevision: 0,
                        jobId: ids.productionJob,
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: ids.productionState,
                        facilityId: ids.facility,
                        worldId: ids.worldA,
                        expectedRevision: 0,
                        jobId: '123e4567-e89b-42d3-a456-426614174000',
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: ids.productionState,
                        facilityId: ids.facility,
                        worldId: ids.worldA,
                        expectedRevision: -1,
                        jobId: ids.productionJob,
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: ids.productionState,
                        facilityId: ids.facility,
                        worldId: ids.worldA,
                        expectedRevision: 0,
                        jobId: ids.productionJob,
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 0, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.reserve',
                    {
                        productionStateId: ids.productionState,
                        facilityId: ids.facility,
                        worldId: ids.worldA,
                        expectedRevision: 0,
                        jobId: ids.productionJob,
                        plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1_000_001, dependsOnStepIds: [] }] }
                    }
                ],
                [
                    'mmoomm.production.start',
                    {
                        productionStateId: ids.productionState,
                        facilityId: ids.facility,
                        worldId: ids.worldA,
                        expectedRevision: 0,
                        jobId: ids.productionJob,
                        extra: true
                    }
                ],
                ['mmoomm.ship.operations.snapshot', { shipId: 'not-a-uuid' }],
                ['mmoomm.ship.operations.snapshot', { unexpected: true }],
                [
                    'mmoomm.ship.inventory.transfer',
                    { stationId: ids.facility, direction: 'to_ship', itemCode: 'ore', quantity: 1, extra: true }
                ],
                [
                    'mmoomm.ship.fitting.preview',
                    {
                        assignments: [
                            { slotCode: 'high-1', itemCode: null },
                            { slotCode: 'high-1', itemCode: 'laser' }
                        ]
                    }
                ],
                ['mmoomm.ship.fitting.apply', { assignments: [] }],
                ['mmoomm.ship.fitting.preset.save', { name: '   ', assignments: [{ slotCode: 'high-1', itemCode: null }] }],
                ['mmoomm.ship.fitting.preset.apply', { presetId: ids.productionJob, shipId: 'bad-id' }]
            ]
            for (const [commandName, payload] of invalidPayloads) {
                expect(captureError(() => parseMmoommRuntimeCommandPayload(commandName, payload))).toMatchObject({
                    statusCode: 400,
                    body: { code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' }
                })
            }
        })
    })

    it('requires a UUID v7 operation identity before accessing domain records', async () => {
        await expect(
            runCommand(
                createTrustedPolicy(),
                'mmoomm.control.acquire',
                '123e4567-e89b-42d3-a456-426614174000',
                { controllerId: 'pilot-1' },
                1_000
            )
        ).rejects.toMatchObject({ statusCode: 400, body: { code: 'RUNTIME_COMMAND_INVALID' } })

        expect(mockedCreateDomainStore).not.toHaveBeenCalled()
    })

    it('keeps legacy trusted policies available while failing production commands closed without production methods', async () => {
        const { store } = createStoreHarness()
        const legacyPolicy = {
            ...createTrustedPolicy(),
            createMmoommProductionState: undefined,
            transitionMmoommProductionJob: undefined
        }

        await expect(
            runCommand(
                legacyPolicy,
                'mmoomm.production.reserve',
                ids.productionReserve,
                {
                    productionStateId: ids.productionState,
                    facilityId: ids.facility,
                    worldId: ids.worldA,
                    expectedRevision: 0,
                    jobId: ids.productionJob,
                    plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                },
                1_000
            )
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })

        expect(store.update).not.toHaveBeenCalled()
    })

    it('isolates an explicitly requested ship from another owner', async () => {
        const { store } = createStoreHarness(makeShip(ids.otherOwner))
        const policy = createTrustedPolicy()

        await expect(
            runCommand(policy, 'mmoomm.control.acquire', ids.acquire, { shipId: ids.ship, controllerId: 'pilot-1' }, 1_000)
        ).rejects.toMatchObject({ statusCode: 404, body: { code: 'RUNTIME_COMMAND_NOT_FOUND' } })

        expect(store.update).not.toHaveBeenCalled()
        expect(store.insert).not.toHaveBeenCalled()
        expect(store.lockAdvisory).not.toHaveBeenCalled()
    })

    it('creates one starter ship per owner under the owner-scoped advisory lock', async () => {
        const { store } = createStoreHarness()
        const policy = createTrustedPolicy()

        const first = await runCommand(policy, 'mmoomm.control.acquire', ids.acquire, { controllerId: 'pilot-1' }, 1_000)
        const second = await runCommand(policy, 'mmoomm.control.acquire', ids.renew, { controllerId: 'pilot-1' }, 1_100)

        expect(store.lockAdvisory).toHaveBeenCalledTimes(4)
        expect(store.lockAdvisory).toHaveBeenCalledWith('mmoomm-starter-ship:' + ids.application + ':' + ids.workspace + ':' + ids.owner)
        expect(store.lockAdvisory).toHaveBeenCalledWith(`mmoomm-ship-integrity:${ids.application}:${ids.workspace}:${ids.starterShip}`)
        expect(store.insert).toHaveBeenCalledTimes(2)
        expect(store.insert).toHaveBeenCalledWith({
            codename: 'FlightShip',
            values: expect.objectContaining({
                NameEn: 'Rookie Ship',
                NameRu: 'Стартовый корабль',
                OwnerUserId: ids.owner,
                WorldId: ids.worldA,
                ControllerFencingToken: 0
            })
        })
        expect(first.response).toMatchObject({ result: { shipId: ids.starterShip, controllerId: 'pilot-1', fencingToken: 1 } })
        expect(second.response).toMatchObject({ result: { shipId: ids.starterShip, controllerId: 'pilot-1', fencingToken: 1 } })
    })

    it('re-emits the persisted ship snapshot from a selected onboarding snapshot for cold rooms', async () => {
        const defaultShip = makeShip()
        const { store } = createStoreHarness({
            ...defaultShip,
            id: ids.starterShip,
            fields: { ...defaultShip.fields, WorldId: ids.worldB }
        })
        const policy = createTrustedPolicy()
        mockedExecuteOnboardingCommand.mockResolvedValueOnce({
            response: {
                contractVersion: 1,
                operationId: ids.acquire,
                status: 'completed',
                result: {
                    kind: 'snapshot',
                    selection: { avatarCode: 'ROBOT_PILOT', shipModelCode: 'STARTER_SCOUT', worldCode: 'WORLD-B' }
                }
            }
        })

        const result = await runCommand(policy, 'mmoomm.onboarding.snapshot', ids.acquire, {}, 1_000)

        expect(result.outboxEvent).toMatchObject({
            operationId: ids.acquire,
            aggregateId: ids.starterShip,
            eventType: 'mmoomm.ship-integrity.updated',
            payload: {
                runtimeScopeId: ids.runtimeScope,
                shipId: ids.starterShip,
                position: { x: 0, y: 0, z: 0 }
            }
        })
        expect(store.insert).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommShipIntegrityState',
                values: expect.objectContaining({ ShipId: ids.starterShip, OwnerUserId: ids.owner })
            })
        )
    })

    it('acquires, renews, fences stale lease commands, and revokes with versioned writes and outbox payloads', async () => {
        const { store } = createStoreHarness(makeShip())
        const policy = createTrustedPolicy()

        const acquired = await runCommand(
            policy,
            'mmoomm.control.acquire',
            ids.acquire,
            { shipId: ids.ship, controllerId: 'pilot-1' },
            1_000
        )
        const renewed = await runCommand(
            policy,
            'mmoomm.control.renew',
            ids.renew,
            { shipId: ids.ship, controllerId: 'pilot-1', fencingToken: 1 },
            2_000
        )
        await expect(
            runCommand(
                policy,
                'mmoomm.control.renew',
                ids.staleRenew,
                { shipId: ids.ship, controllerId: 'pilot-1', fencingToken: 0 },
                3_000
            )
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_CONFLICT' } })
        const revoked = await runCommand(
            policy,
            'mmoomm.control.revoke',
            ids.revoke,
            { shipId: ids.ship, controllerId: 'pilot-1', fencingToken: 1 },
            4_000
        )

        expect(store.update.mock.calls.map(([input]) => [input.codename, input.expectedVersion])).toEqual([
            ['FlightShip', 1],
            ['FlightShip', 2],
            ['FlightShip', 3]
        ])
        expect(acquired.outboxEvent).toMatchObject({
            operationId: ids.acquire,
            applicationId: ids.application,
            workspaceId: ids.workspace,
            aggregateType: 'flight_ship',
            aggregateId: ids.ship,
            eventType: 'mmoomm.controller-lease.changed',
            payload: {
                shipId: ids.ship,
                shipStateVersion: 2,
                controllerId: 'pilot-1',
                fencingToken: 1,
                expiresAtMs: 16_000,
                position: { x: 0, y: 0, z: 0 },
                runtimeScopeId: ids.runtimeScope
            }
        })
        expect(acquired.outboxEvent?.payload).not.toHaveProperty('ownerUserId')
        expect(renewed.outboxEvent?.payload).toMatchObject({
            shipStateVersion: 3,
            controllerId: 'pilot-1',
            fencingToken: 1,
            expiresAtMs: 17_000,
            runtimeScopeId: ids.runtimeScope
        })
        expect(revoked.outboxEvent?.payload).toMatchObject({
            shipId: ids.ship,
            shipStateVersion: 4,
            controllerId: null,
            fencingToken: 1,
            expiresAtMs: null,
            runtimeScopeId: ids.runtimeScope
        })
        expect(store.update).toHaveBeenCalledTimes(3)
    })

    it('returns a retry delay when another controller holds a live ship lease', async () => {
        const ship = makeShip()
        Object.assign(ship.fields, {
            ControllerId: 'active-controller',
            ControllerFencingToken: 7,
            ControllerAcquiredAtMs: 900,
            ControllerExpiresAtMs: 16_000,
            ControllerRenewedAtMs: 900
        })
        const { store } = createStoreHarness(ship)
        const policy = createTrustedPolicy()
        jest.mocked(policy.transitionMmoommControllerLease).mockImplementation((state) => ({
            ok: false,
            code: 'LEASE_HELD',
            state,
            hostCommands: []
        }))

        await expect(
            runCommand(policy, 'mmoomm.control.acquire', ids.acquire, { shipId: ids.ship, controllerId: 'new-controller' }, 1_000)
        ).rejects.toMatchObject({
            statusCode: 409,
            body: {
                code: 'RUNTIME_MMOOMM_CONTROL_LEASE_HELD',
                details: { retryAfterMs: 15_000 }
            }
        })
        expect(store.update).not.toHaveBeenCalled()
    })

    it('reserves, commits, arrives, and replays a gate transfer with expected-version CAS and scoped events', async () => {
        const { store, rows } = createStoreHarness(makeShip())
        const policy = createTrustedPolicy()
        mockedDescribeFlightContext.mockResolvedValue({ position: { x: 1, y: 2, z: 3 }, stations: [] })

        const acquired = await runCommand(
            policy,
            'mmoomm.control.acquire',
            ids.acquire,
            { shipId: ids.ship, controllerId: 'pilot-1' },
            9_000
        )
        const reserved = await runCommand(
            policy,
            'mmoomm.gate.reserve',
            ids.transfer,
            { shipId: ids.ship, sourceGateId: ids.gateA, destinationGateId: ids.gateB },
            10_000
        )
        const committed = await runCommand(policy, 'mmoomm.gate.commit', ids.commit, { shipId: ids.ship, transferId: ids.transfer }, 11_000)
        const arrived = await runCommand(policy, 'mmoomm.gate.arrive', ids.arrive, { shipId: ids.ship, transferId: ids.transfer }, 12_000)
        const replayedArrival = await runCommand(
            policy,
            'mmoomm.gate.arrive',
            ids.arrive,
            { shipId: ids.ship, transferId: ids.transfer },
            12_100
        )

        expect(store.update.mock.calls.map(([input]) => [input.codename, input.expectedVersion])).toEqual([
            ['FlightShip', 1],
            ['FlightShip', 2],
            ['FlightGateTransfer', 1],
            ['FlightGateTransfer', 2],
            ['FlightShip', 3]
        ])
        expect(store.insert).toHaveBeenCalledWith({
            codename: 'FlightGateTransfer',
            rowId: ids.transfer,
            values: expect.objectContaining({
                ShipId: ids.ship,
                OwnerUserId: ids.owner,
                SourceWorldId: ids.worldA,
                SourceGateId: ids.gateA,
                DestinationWorldId: ids.worldB,
                DestinationGateId: ids.gateB,
                Status: 'reserved'
            })
        })
        expect(reserved.outboxEvent).toMatchObject({
            operationId: ids.transfer,
            aggregateId: ids.ship,
            eventType: 'mmoomm.gate-transfer.reserved',
            payload: {
                transferId: ids.transfer,
                shipId: ids.ship,
                shipStateVersion: 3,
                transferVersion: 1,
                status: 'reserved',
                shipWorldId: ids.worldA,
                positionX: 0,
                runtimeScopeId: ids.runtimeScope
            }
        })
        expect(reserved.outboxEvent?.payload).not.toHaveProperty('ownerUserId')
        expect(committed.outboxEvent).toMatchObject({
            eventType: 'mmoomm.gate-transfer.committed',
            payload: {
                transferId: ids.transfer,
                status: 'committed',
                shipStateVersion: 3,
                transferVersion: 2,
                runtimeScopeId: ids.runtimeScope
            }
        })
        expect(arrived.outboxEvent).toMatchObject({
            operationId: ids.arrive,
            aggregateType: 'flight_ship',
            aggregateId: ids.ship,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                transferId: ids.transfer,
                shipId: ids.ship,
                shipStateVersion: 4,
                transferVersion: 3,
                status: 'arrived',
                shipWorldId: ids.worldB,
                positionX: 4,
                positionY: 5,
                positionZ: 6,
                controllerLeaseRevocation: { fencingToken: 2 },
                runtimeScopeId: ids.runtimeScope
            }
        })
        expect(policy.transitionMmoommGateTransfer).toHaveBeenNthCalledWith(
            3,
            expect.anything(),
            expect.objectContaining({
                type: 'arrive',
                ship: expect.objectContaining({ worldId: ids.worldB })
            })
        )
        expect(arrived.outboxEvent?.payload).not.toHaveProperty('ownerUserId')
        expect(rows.get('FlightShip')?.get(ids.ship)).toMatchObject({
            version: 4,
            fields: {
                WorldId: ids.worldB,
                ActiveTransferId: null,
                ControllerId: null,
                ControllerFencingToken: 2,
                ControllerAcquiredAtMs: null,
                ControllerExpiresAtMs: null,
                ControllerRenewedAtMs: null
            }
        })
        expect(acquired.outboxEvent?.payload).toMatchObject({ controllerId: 'pilot-1', fencingToken: 1 })
        expect(replayedArrival.response).toMatchObject({
            contractVersion: 1,
            operationId: ids.arrive,
            status: 'completed',
            result: { transferId: ids.transfer, shipId: ids.ship, status: 'arrived' }
        })
        expect(replayedArrival.outboxEvent).toBeUndefined()
        expect(store.update).toHaveBeenCalledTimes(5)
    })

    it('revalidates production ownership and scope, applies the pure policy, CAS-writes state, and emits a scoped event', async () => {
        const { store, rows } = createStoreHarness()
        const policy = createTrustedPolicy()
        const payload = {
            productionStateId: ids.productionState,
            facilityId: ids.facility,
            worldId: ids.worldA,
            expectedRevision: 0,
            jobId: ids.productionJob,
            plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
        }

        const result = await runCommand(policy, 'mmoomm.production.reserve', ids.productionReserve, payload, 1_000)

        expect(store.findById).toHaveBeenCalledWith('GameWorld', ids.worldA, false)
        expect(store.findById).toHaveBeenCalledWith('ProductionFacility', ids.facility)
        expect(store.findById).toHaveBeenCalledWith('ProductionState', ids.productionState)
        expect(policy.createMmoommProductionState).toHaveBeenCalledWith(
            expect.objectContaining({
                ownerUserId: ids.owner,
                facilityId: ids.facility,
                worldId: ids.worldA,
                revision: 0
            })
        )
        expect(policy.transitionMmoommProductionJob).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                type: 'reserve',
                operationId: ids.productionReserve,
                actorUserId: ids.owner,
                facilityId: ids.facility,
                worldId: ids.worldA,
                expectedRevision: 0,
                nowMs: 1_000,
                jobId: ids.productionJob,
                plan: payload.plan
            }),
            undefined
        )
        const policyCommand = policy.transitionMmoommProductionJob.mock.calls[0]?.[1] as Record<string, unknown>
        expect(policyCommand).not.toHaveProperty('executor')
        expect(store.update).toHaveBeenCalledWith({
            codename: 'ProductionState',
            rowId: ids.productionState,
            expectedVersion: 1,
            values: expect.objectContaining({ Revision: 1, StateJson: expect.any(String) })
        })
        const persistedState = JSON.parse(String(rows.get('ProductionState')?.get(ids.productionState)?.fields.StateJson)) as Record<
            string,
            unknown
        >
        expect(persistedState).toMatchObject({ ownerUserId: ids.owner, facilityId: ids.facility, worldId: ids.worldA, revision: 1 })
        expect(result.response).toMatchObject({
            result: {
                productionStateId: ids.productionState,
                facilityId: ids.facility,
                worldId: ids.worldA,
                jobId: ids.productionJob,
                status: 'reserved',
                revision: 1
            }
        })
        expect(result.outboxEvent).toMatchObject({
            operationId: ids.productionReserve,
            applicationId: ids.application,
            workspaceId: ids.workspace,
            aggregateType: 'production_state',
            aggregateId: ids.productionState,
            eventType: 'mmoomm.production.job.updated',
            payload: {
                productionStateId: ids.productionState,
                facilityId: ids.facility,
                worldId: ids.worldA,
                jobId: ids.productionJob,
                status: 'reserved',
                revision: 1,
                runtimeScopeId: ids.runtimeScope
            }
        })

        const facility = rows.get('ProductionFacility')?.get(ids.facility)
        if (!facility) throw new Error('Missing production facility fixture')
        rows.get('ProductionFacility')?.set(ids.facility, { ...facility, fields: { ...facility.fields, OwnerUserId: ids.otherOwner } })
        await expect(runCommand(policy, 'mmoomm.production.reserve', ids.productionStart, payload, 1_100)).rejects.toMatchObject({
            statusCode: 404,
            body: { code: 'RUNTIME_PRODUCTION_NOT_FOUND' }
        })
        expect(store.update).toHaveBeenCalledTimes(1)
    })

    it('fails stale production revisions and replays policy-ledger operations without another write or outbox event', async () => {
        const { store, rows } = createStoreHarness()
        const policy = createTrustedPolicy()
        const payload = {
            productionStateId: ids.productionState,
            facilityId: ids.facility,
            worldId: ids.worldA,
            expectedRevision: 0,
            jobId: ids.productionJob,
            plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
        }
        policy.transitionMmoommProductionJob.mockReturnValueOnce({ ok: false, code: 'STALE_REVISION', hostCommands: [] })
        await expect(runCommand(policy, 'mmoomm.production.reserve', ids.productionReserve, payload, 1_000)).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'RUNTIME_PRODUCTION_STALE_REVISION' }
        })
        expect(store.update).not.toHaveBeenCalled()

        const replayJob = {
            jobId: ids.productionJob,
            ownerUserId: ids.owner,
            facilityId: ids.facility,
            worldId: ids.worldA,
            status: 'reserved'
        }
        const replayState = {
            ...makeProductionSnapshot(ids.owner, ids.facility, ids.worldA, 1),
            jobs: [replayJob],
            operations: [
                {
                    operationId: ids.productionReserve,
                    requestFingerprint: JSON.stringify({
                        operationId: ids.productionReserve,
                        type: 'reserve',
                        productionSpeedBonusBps: 0
                    }),
                    jobId: ids.productionJob,
                    revision: 1
                }
            ]
        }
        const stateRow = rows.get('ProductionState')?.get(ids.productionState)
        if (!stateRow) throw new Error('Missing production state fixture')
        rows.get('ProductionState')?.set(ids.productionState, {
            ...stateRow,
            fields: { ...stateRow.fields, Revision: 1, StateJson: JSON.stringify(replayState) }
        })
        policy.transitionMmoommProductionJob.mockReturnValueOnce({
            ok: true,
            state: replayState,
            job: replayJob,
            changed: false,
            replayed: true,
            hostCommands: []
        })

        const replayed = await runCommand(policy, 'mmoomm.production.reserve', ids.productionReserve, payload, 1_000)

        expect(replayed.response).toMatchObject({
            result: { jobId: ids.productionJob, status: 'reserved', revision: 1, changed: false, replayed: true }
        })
        expect(replayed.outboxEvent).toBeUndefined()
        expect(store.update).not.toHaveBeenCalled()
    })

    it('bounds persisted production state before parsing or invoking the policy', async () => {
        const { store, rows } = createStoreHarness()
        const policy = createTrustedPolicy()
        const stateRow = rows.get('ProductionState')?.get(ids.productionState)
        if (!stateRow) throw new Error('Missing production state fixture')
        rows.get('ProductionState')?.set(ids.productionState, {
            ...stateRow,
            fields: { ...stateRow.fields, StateJson: ' '.repeat(8 * 1024 * 1024 + 1) }
        })

        await expect(
            runCommand(
                policy,
                'mmoomm.production.reserve',
                ids.productionReserve,
                {
                    productionStateId: ids.productionState,
                    facilityId: ids.facility,
                    worldId: ids.worldA,
                    expectedRevision: 0,
                    jobId: ids.productionJob,
                    plan: { steps: [{ stepId: 'alloy', recipeId: 'basic-alloy', batches: 1, dependsOnStepIds: [] }] }
                },
                1_000
            )
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })
        expect(policy.createMmoommProductionState).not.toHaveBeenCalled()
        expect(store.update).not.toHaveBeenCalled()
    })

    it('initializes one user-owned production facility and state from the published starter catalog', async () => {
        const { store, rows } = createStoreHarness()
        rows.set('ProductionFacility', new Map())
        rows.set('ProductionState', new Map())
        const policy = createTrustedPolicy()

        const initialized = await runCommand(policy, 'mmoomm.production.initialize', ids.productionInitialize, {}, 1_000)

        expect(store.lockAdvisory).toHaveBeenCalledWith(`mmoomm-production-bootstrap:${ids.application}:${ids.workspace}:${ids.owner}`)
        expect(store.insert).toHaveBeenNthCalledWith(1, {
            codename: 'ProductionFacility',
            values: {
                Code: `USER-${ids.owner}`,
                NameEn: 'Rookie Factory',
                NameRu: 'Стартовая фабрика',
                OwnerUserId: ids.owner,
                WorldId: ids.worldA
            }
        })
        expect(store.insert).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ codename: 'ProductionState', values: expect.objectContaining({ Revision: 0 }) })
        )
        expect(initialized.response).toMatchObject({
            result: { facilityId: ids.facility, productionStateId: ids.productionState, worldId: ids.worldA, revision: 0, created: true }
        })
        const storedState = JSON.parse(String(rows.get('ProductionState')?.get(ids.productionState)?.fields.StateJson)) as Record<
            string,
            unknown
        >
        expect(storedState).toMatchObject({
            ownerUserId: ids.owner,
            facilityId: ids.facility,
            worldId: ids.worldA,
            revision: 0,
            recipes: [{ recipeId: 'basic-alloy' }],
            inventory: [{ itemId: 'ore', unitId: 'kg', quantity: 10 }]
        })

        const repeated = await runCommand(policy, 'mmoomm.production.initialize', ids.productionReserve, {}, 1_001)
        expect(repeated.response).toMatchObject({
            result: { facilityId: ids.facility, productionStateId: ids.productionState, created: false }
        })
        expect(store.insert).toHaveBeenCalledTimes(2)
    })
})
