import type { DbExecutor } from '@universo-react/utils'
import {
    createMmoommDomainStore,
    type MmoommDomainField,
    type MmoommDomainObject,
    type MmoommDomainRow
} from '../../persistence/runtimeMmoommDomainStore'
import { createRuntimeCommandTransactionService } from '../../services/runtimeCommandTransaction'
import { describeFlightContextForRuntimeScope } from '../../services/runtimeFlightRoomBridge'
import { ensureMmoommStarterShip } from '../../services/runtimeMmoommStarterShip'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'
import { executeMmoommStructurePlacementCommand } from '../../services/runtimeMmoommStructurePlacementCommandService'
import { mmoommStructurePlacementUpdatedProductPayloadSchema } from '../../services/runtimeMmoommStructurePlacementContract'
import {
    appendRuntimeMmoommInventoryMovements,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory
} from '../../services/runtimeMmoommInventoryLedger'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})
jest.mock('../../services/runtimeFlightRoomBridge', () => ({ describeFlightContextForRuntimeScope: jest.fn() }))
jest.mock('../../services/runtimeMmoommStarterShip', () => ({ ensureMmoommStarterShip: jest.fn() }))
jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({
    appendRuntimeMmoommInventoryMovements: jest.fn(),
    lockRuntimeMmoommInventory: jest.fn(),
    readRuntimeMmoommInventory: jest.fn()
}))

const ids = {
    application: '019b0000-0000-7000-8000-000000000401',
    actor: '019b0000-0000-7000-8000-000000000402',
    workspace: '019b0000-0000-7000-8000-000000000403',
    operation: '019b0000-0000-7000-8000-000000000404',
    ship: '019b0000-0000-7000-8000-000000000405',
    world: '019b0000-0000-7000-8000-000000000406',
    state: '019b0000-0000-7000-8000-000000000408',
    otherActor: '019b0000-0000-7000-8000-000000000413',
    otherShip: '019b0000-0000-7000-8000-000000000414',
    otherOperation: '019b0000-0000-7000-8000-000000000415'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: `${ids.application}:member:${ids.workspace}:${'a'.repeat(32)}:product:${'b'.repeat(16)}`
}

const executor = { query: jest.fn() } as unknown as DbExecutor
const mockedCreateDomainStore = createMmoommDomainStore as jest.MockedFunction<typeof createMmoommDomainStore>
const mockedDescribeFlight = describeFlightContextForRuntimeScope as jest.MockedFunction<typeof describeFlightContextForRuntimeScope>
const mockedEnsureShip = ensureMmoommStarterShip as jest.MockedFunction<typeof ensureMmoommStarterShip>

const placementRules = {
    rulesVersion: 1,
    zones: [{ zoneCode: 'starter-zone', zoneType: 'surface', center: { x: 0, y: 0, z: 0 }, radiusMm: 20_000 }],
    blueprints: [
        {
            blueprintCode: 'habitat',
            name: { en: 'Habitat', ru: 'Жилой модуль' },
            description: { en: 'A small habitat', ru: 'Небольшой жилой модуль' },
            allowedZoneTypes: ['surface'],
            collisionRadiusMm: 1_000,
            costs: [
                { itemCode: 'alloy', quantity: 1 },
                { itemCode: 'power-cell', quantity: 1 }
            ]
        }
    ]
} as const

type Placement = {
    placementId: string
    ownerUserId: string
    blueprintCode: string
    zoneCode: string
    position: { x: number; y: number; z: number }
    collisionRadiusMm: number
    placedAtMs: number
}

type PlacementState = {
    worldId: string
    rulesVersion: number
    revision: number
    updatedAtMs: number
    placements: Placement[]
    operations: Array<{
        operationId: string
        actorUserId: string
        placementId: string
        requestFingerprint: string
        revision: number
    }>
}

type PolicyOperation = {
    type: 'place'
    operationId: string
    actorUserId: string
    placementId: string
    expectedRevision: number
    nowMs: number
    blueprintCode: string
    position: { x: number; y: number; z: number }
}

type PolicyTransitionInput = {
    state: PlacementState
    rules: typeof placementRules
    operation: PolicyOperation
    authorization: { actorUserId: string; worldId: string; role: 'operator' | 'denied' }
    inventory: Array<{ itemCode: string; quantity: number }>
}

const object = (codename: string, fieldTypes: Record<string, string>): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [field, dataType] of Object.entries(fieldTypes)) {
        fields.set(field, { codename: field, columnName: field, dataType })
    }
    return { id: ids.world, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

const makeRow = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, version, fields })

const fieldTypesByObject: Record<string, Record<string, string>> = {
    GameWorld: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING' },
    FlightShip: { OwnerUserId: 'STRING', WorldId: 'REF', ActiveTransferId: 'STRING' },
    MmoommStructurePlacementRules: { Code: 'STRING', WorldId: 'REF', RulesVersion: 'NUMBER', RulesJson: 'STRING' },
    MmoommStructurePlacementState: {
        WorldId: 'REF',
        Revision: 'NUMBER',
        StateJson: 'STRING',
        UpdatedAtMs: 'NUMBER'
    },
    MmoommShipOperationsState: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        ModelCode: 'STRING',
        FittingJson: 'STRING',
        PresetsJson: 'STRING',
        UpdatedAtMs: 'NUMBER'
    },
    MmoommItemDefinition: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING' }
}

const initialState = (): PlacementState => ({
    worldId: ids.world,
    rulesVersion: 1,
    revision: 0,
    updatedAtMs: 1_000,
    placements: [],
    operations: []
})

let placementStateRow: MmoommDomainRow
let shipStateRow: MmoommDomainRow
let otherShipStateRow: MmoommDomainRow

const domainStore = {
    resolveObject: jest.fn(async (codename: string) => object(codename, fieldTypesByObject[codename] ?? {})),
    findByField: jest.fn(),
    findById: jest.fn(),
    listByField: jest.fn(),
    list: jest.fn(),
    lockAdvisory: jest.fn(),
    update: jest.fn(),
    insert: jest.fn()
} as unknown as ReturnType<typeof createMmoommDomainStore>

type StructurePlacementPolicyMock = MmoommCommandPolicy & {
    createMmoommStructurePlacementState: jest.Mock
    transitionMmoommStructurePlacement: jest.Mock
}

const createPolicy = (): StructurePlacementPolicyMock => {
    const createState = jest.fn((input: { worldId: string; rules: typeof placementRules; nowMs: number }) => ({
        ok: true,
        value: {
            ...initialState(),
            worldId: input.worldId,
            rulesVersion: input.rules.rulesVersion,
            revision: 0,
            updatedAtMs: input.nowMs,
            placements: [],
            operations: []
        }
    }))
    const transition = jest.fn((rawInput: unknown): unknown => {
        const input = rawInput as PolicyTransitionInput
        const { state, operation, authorization, inventory } = input
        if (
            authorization.role !== 'operator' ||
            authorization.worldId !== state.worldId ||
            authorization.actorUserId !== operation.actorUserId
        ) {
            return { ok: false, code: 'UNAUTHORIZED' }
        }
        const operationFingerprint = JSON.stringify({
            type: operation.type,
            operationId: operation.operationId,
            actorUserId: operation.actorUserId,
            placementId: operation.placementId,
            expectedRevision: operation.expectedRevision,
            blueprintCode: operation.blueprintCode,
            position: operation.position
        })
        const prior = state.operations.find(({ operationId }) => operationId === operation.operationId)
        if (prior) {
            if (prior.requestFingerprint !== operationFingerprint) return { ok: false, code: 'OPERATION_ID_CONFLICT' }
            const placement = state.placements.find(({ placementId }) => placementId === operation.placementId)
            return placement?.ownerUserId === operation.actorUserId
                ? { ok: true, state, placement, changed: false, replayed: true, hostCommands: [] }
                : { ok: false, code: 'INVALID_STATE' }
        }
        if (operation.expectedRevision !== state.revision) return { ok: false, code: 'REVISION_CONFLICT' }

        const blueprint = input.rules.blueprints.find(({ blueprintCode }) => blueprintCode === operation.blueprintCode)
        if (!blueprint) return { ok: false, code: 'BLUEPRINT_UNAVAILABLE' }
        if (
            state.placements.some((existing) => {
                const dx = BigInt(existing.position.x) - BigInt(operation.position.x)
                const dy = BigInt(existing.position.y) - BigInt(operation.position.y)
                const dz = BigInt(existing.position.z) - BigInt(operation.position.z)
                const minimumDistance = BigInt(existing.collisionRadiusMm + blueprint.collisionRadiusMm)
                return dx * dx + dy * dy + dz * dz < minimumDistance * minimumDistance
            })
        ) {
            return { ok: false, code: 'PLACEMENT_COLLISION' }
        }
        const availableInventory = new Map(inventory.map(({ itemCode, quantity }) => [itemCode, quantity]))
        if (blueprint.costs.some(({ itemCode, quantity }) => (availableInventory.get(itemCode) ?? 0) < quantity)) {
            return { ok: false, code: 'INSUFFICIENT_STOCK' }
        }

        const placement: Placement = {
            placementId: operation.placementId,
            ownerUserId: operation.actorUserId,
            blueprintCode: operation.blueprintCode,
            zoneCode: 'starter-zone',
            position: operation.position,
            collisionRadiusMm: 1_000,
            placedAtMs: operation.nowMs
        }
        const nextState: PlacementState = {
            ...state,
            revision: state.revision + 1,
            updatedAtMs: operation.nowMs,
            placements: [...state.placements, placement],
            operations: [
                ...state.operations,
                {
                    operationId: operation.operationId,
                    actorUserId: operation.actorUserId,
                    placementId: operation.placementId,
                    requestFingerprint: operationFingerprint,
                    revision: state.revision + 1
                }
            ]
        }
        return {
            ok: true,
            state: nextState,
            placement,
            changed: true,
            replayed: false,
            hostCommands: [
                {
                    type: 'compare_and_set_structure_placement_state',
                    expectedRevision: state.revision,
                    nextState,
                    inventoryDebits: blueprint.costs.map((cost) => ({ ...cost }))
                }
            ]
        }
    })
    return {
        createMmoommStructurePlacementState: createState,
        transitionMmoommStructurePlacement: transition
    } as unknown as StructurePlacementPolicyMock
}

const command = (operationId: string, commandName: ParsedMmoommRuntimeCommand['commandName'] = 'mmoomm.structure-placement.place') =>
    ({
        contractVersion: 1,
        operationId,
        scope: 'runtime',
        commandName,
        payload: commandName === 'mmoomm.structure-placement.place' ? { blueprintCode: 'habitat' } : {}
    } as ParsedMmoommRuntimeCommand)

const runPlace = (
    policy: MmoommCommandPolicy,
    operationId = ids.operation,
    payload: Record<string, unknown> = { blueprintCode: 'habitat' },
    commandContext: MmoommRuntimeCommandContext = context
) =>
    executeMmoommStructurePlacementCommand({
        executor,
        context: commandContext,
        policy,
        command: command(operationId),
        payload,
        nowMs: 5_000
    })

const updateCalls = (): Array<{ codename: string; values: Record<string, unknown> }> =>
    (domainStore.update as jest.Mock).mock.calls.map(([input]) => input as { codename: string; values: Record<string, unknown> })

describe('MMOOMM structure placement runtime command', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        placementStateRow = makeRow(ids.state, {
            WorldId: ids.world,
            Revision: 0,
            StateJson: JSON.stringify(initialState()),
            UpdatedAtMs: 1_000
        })
        shipStateRow = makeRow(ids.state, {
            ShipId: ids.ship,
            OwnerUserId: ids.actor,
            ModelCode: 'scout',
            FittingJson: '{}',
            PresetsJson: '[]',
            UpdatedAtMs: 1_000
        })
        otherShipStateRow = makeRow(ids.otherShip, {
            ShipId: ids.otherShip,
            OwnerUserId: ids.otherActor,
            ModelCode: 'scout',
            FittingJson: '{}',
            PresetsJson: '[]',
            UpdatedAtMs: 1_000
        })
        mockedCreateDomainStore.mockReturnValue(domainStore)
        mockedEnsureShip.mockResolvedValue(
            makeRow(ids.ship, {
                OwnerUserId: ids.actor,
                WorldId: ids.world,
                ActiveTransferId: null
            })
        )
        mockedDescribeFlight.mockResolvedValue({ position: { x: 1.234, y: 0, z: -2 }, stations: [] })
        ;(domainStore.findByField as jest.Mock).mockImplementation(async (codename: string, fieldCodename: string, fieldValue: unknown) => {
            if (codename === 'MmoommStructurePlacementRules') {
                return makeRow('019b0000-0000-7000-8000-000000000409', {
                    Code: 'DEFAULT',
                    WorldId: ids.world,
                    RulesVersion: 1,
                    RulesJson: JSON.stringify(placementRules)
                })
            }
            if (codename === 'MmoommShipOperationsState') {
                return fieldValue === ids.otherShip ? otherShipStateRow : shipStateRow
            }
            if (codename === 'MmoommStructurePlacementState' && fieldCodename === 'WorldId' && fieldValue === ids.world) {
                return placementStateRow
            }
            return null
        })
        ;(domainStore.findById as jest.Mock).mockImplementation(async (codename: string, rowId: string) => {
            if (codename === 'GameWorld' && rowId === ids.world) {
                return makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
            }
            if (codename === 'MmoommStructurePlacementState' && rowId === ids.state) return placementStateRow
            return null
        })
        ;(domainStore.listByField as jest.Mock).mockResolvedValue([])
        ;(domainStore.list as jest.Mock).mockImplementation(async ({ codename }: { codename: string }) =>
            codename === 'MmoommItemDefinition'
                ? [
                      makeRow('019b0000-0000-7000-8000-000000000410', { Code: 'ALLOY', NameEn: 'Alloy', NameRu: 'Сплав' }),
                      makeRow('019b0000-0000-7000-8000-000000000411', { Code: 'POWER_CELL', NameEn: 'Power cell', NameRu: 'Энергоячейка' }),
                      makeRow('019b0000-0000-7000-8000-000000000412', { Code: 'ORE', NameEn: 'Ore', NameRu: 'Руда' })
                  ]
                : []
        )
        ;(domainStore.lockAdvisory as jest.Mock).mockResolvedValue(undefined)
        ;(lockRuntimeMmoommInventory as jest.Mock).mockResolvedValue(undefined)
        ;(appendRuntimeMmoommInventoryMovements as jest.Mock).mockResolvedValue([
            { factId: ids.operation, idempotent: false },
            { factId: ids.otherOperation, idempotent: false }
        ])
        ;(readRuntimeMmoommInventory as jest.Mock).mockImplementation(async (inventoryContext: { actorId: string }) =>
            inventoryContext.actorId === ids.actor ? { ALLOY: 3, ORE: 4, POWER_CELL: 2 } : { ALLOY: 7, ORE: 1, POWER_CELL: 6 }
        )
        ;(domainStore.update as jest.Mock).mockImplementation(
            async ({
                rowId,
                expectedVersion,
                values
            }: {
                codename: string
                rowId: string
                expectedVersion: number
                values: Record<string, unknown>
            }) => {
                const current = placementStateRow
                if (current.id !== rowId || current.version !== expectedVersion) throw new Error('CAS conflict')
                const updated = makeRow(current.id, { ...current.fields, ...values }, current.version + 1)
                placementStateRow = updated
                return updated
            }
        )
        ;(domainStore.insert as jest.Mock).mockImplementation(
            async ({ codename, values }: { codename: string; values: Record<string, unknown> }) => {
                const inserted = makeRow(ids.state, values)
                if (codename === 'MmoommStructurePlacementState') placementStateRow = inserted
                return inserted
            }
        )
    })

    it('rejects extra client fields and invalid authenticated actor scope before storage access', async () => {
        const policy = createPolicy()

        await expect(runPlace(policy, ids.operation, { blueprintCode: 'habitat', worldId: ids.world })).rejects.toMatchObject({
            body: { code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' }
        })
        expect(mockedCreateDomainStore).not.toHaveBeenCalled()

        await expect(
            executeMmoommStructurePlacementCommand({
                executor,
                context: { ...context, actorId: 'not-an-actor-id' },
                policy,
                command: command(ids.operation),
                payload: { blueprintCode: 'habitat' },
                nowMs: 5_000
            })
        ).rejects.toMatchObject({ body: { code: 'RUNTIME_COMMAND_SCOPE_DENIED' } })
        expect(mockedCreateDomainStore).not.toHaveBeenCalled()
    })

    it('rejects an actor whose authenticated identity does not own the persisted ship', async () => {
        const policy = createPolicy()

        await expect(
            executeMmoommStructurePlacementCommand({
                executor,
                context: { ...context, actorId: ids.otherActor },
                policy,
                command: command(ids.operation),
                payload: { blueprintCode: 'habitat' },
                nowMs: 5_000
            })
        ).rejects.toMatchObject({ body: { code: 'RUNTIME_COMMAND_NOT_FOUND' } })

        expect(policy.transitionMmoommStructurePlacement).not.toHaveBeenCalled()
        expect(mockedDescribeFlight).not.toHaveBeenCalled()
        expect(domainStore.findByField).not.toHaveBeenCalled()
        expect(domainStore.update).not.toHaveBeenCalled()
    })

    it('fails closed without a live room position and does not fall back to persisted ship coordinates', async () => {
        mockedDescribeFlight.mockResolvedValue(null)

        await expect(runPlace(createPolicy())).rejects.toMatchObject({
            body: { code: 'RUNTIME_STRUCTURE_PLACEMENT_POSITION_UNAVAILABLE' }
        })

        expect(mockedDescribeFlight).toHaveBeenCalledWith(ids.application, ids.actor, ids.workspace, context.runtimeScopeId)
        expect(domainStore.update).not.toHaveBeenCalled()
        expect(placementStateRow.fields.StateJson).toBe(JSON.stringify(initialState()))
        expect(appendRuntimeMmoommInventoryMovements).not.toHaveBeenCalled()
    })

    it('reads canonical cargo, appends material debits, and writes placement state before returning the primitive event', async () => {
        const policy = createPolicy()
        const result = await runPlace(policy)

        expect(updateCalls().map(({ codename }) => codename)).toEqual(['MmoommStructurePlacementState'])
        expect(appendRuntimeMmoommInventoryMovements).toHaveBeenCalledWith(
            expect.objectContaining({ actorId: ids.actor, applicationId: ids.application }),
            expect.arrayContaining([
                expect.objectContaining({ itemCode: 'ALLOY', quantityDelta: -1 }),
                expect.objectContaining({ itemCode: 'POWER_CELL', quantityDelta: -1 })
            ])
        )
        const storedState = JSON.parse(String(placementStateRow.fields.StateJson)) as PlacementState
        expect(storedState.revision).toBe(1)
        expect(Object.keys(storedState).sort()).toEqual(['operations', 'placements', 'revision', 'rulesVersion', 'updatedAtMs', 'worldId'])
        expect(storedState).not.toHaveProperty('ownerUserId')
        expect(storedState).not.toHaveProperty('inventory')
        expect(Object.keys(placementStateRow.fields).sort()).toEqual(['Revision', 'StateJson', 'UpdatedAtMs', 'WorldId'])
        expect(storedState.placements).toContainEqual(
            expect.objectContaining({
                placementId: ids.operation,
                ownerUserId: ids.actor
            })
        )
        expect(storedState.operations).toContainEqual(
            expect.objectContaining({
                operationId: ids.operation,
                actorUserId: ids.actor,
                placementId: ids.operation,
                revision: 1
            })
        )
        const placementTransition = policy.transitionMmoommStructurePlacement.mock.calls
            .map(([input]) => input as PolicyTransitionInput)
            .find(({ operation }) => operation.operationId === ids.operation)
        expect(placementTransition).toMatchObject({
            authorization: { actorUserId: ids.actor, role: 'operator' },
            inventory: [
                { itemCode: 'alloy', quantity: 3 },
                { itemCode: 'power-cell', quantity: 2 }
            ]
        })
        expect(result.outboxEvent).toMatchObject({
            aggregateType: 'world',
            aggregateId: ids.world,
            eventType: 'mmoomm.structure-placement.updated',
            payload: {
                runtimeScopeId: context.runtimeScopeId,
                revision: 1,
                placement: {
                    placementId: ids.operation,
                    blueprintCode: 'habitat',
                    zoneCode: 'starter-zone',
                    position: { x: 1_234, y: 0, z: -2_000 },
                    collisionRadiusMm: 1_000,
                    placedAtMs: 5_000
                }
            }
        })
        const storedPayload = result.outboxEvent?.payload
        if (!storedPayload) throw new Error('Expected the new placement event')
        const { runtimeScopeId, ...productJson } = storedPayload
        expect(runtimeScopeId).toBe(context.runtimeScopeId)
        expect(productJson).toEqual({
            revision: 1,
            placement: {
                placementId: ids.operation,
                blueprintCode: 'habitat',
                zoneCode: 'starter-zone',
                position: { x: 1_234, y: 0, z: -2_000 },
                collisionRadiusMm: 1_000,
                placedAtMs: 5_000
            }
        })
        expect(mmoommStructurePlacementUpdatedProductPayloadSchema.safeParse(productJson).success).toBe(true)
        expect(JSON.stringify(productJson)).not.toContain(ids.actor)
    })

    it('shares placement visibility and collision checks across actors in the same world', async () => {
        const policy = createPolicy()
        await runPlace(policy)

        const otherContext = { ...context, actorId: ids.otherActor }
        mockedEnsureShip.mockResolvedValue(
            makeRow(ids.otherShip, {
                OwnerUserId: ids.otherActor,
                WorldId: ids.world,
                ActiveTransferId: null
            })
        )
        mockedDescribeFlight.mockResolvedValue({ position: { x: 2.234, y: 0, z: -2 }, stations: [] })

        await expect(runPlace(policy, ids.otherOperation, { blueprintCode: 'habitat' }, otherContext)).rejects.toMatchObject({
            body: { code: 'PLACEMENT_COLLISION' }
        })

        const otherActorTransition = policy.transitionMmoommStructurePlacement.mock.calls
            .map(([input]) => input as PolicyTransitionInput)
            .find(({ operation }) => operation.operationId === ids.otherOperation)
        expect(otherActorTransition).toMatchObject({
            operation: { actorUserId: ids.otherActor },
            authorization: { actorUserId: ids.otherActor, role: 'operator' },
            inventory: [
                { itemCode: 'alloy', quantity: 7 },
                { itemCode: 'power-cell', quantity: 6 }
            ]
        })
        expect(otherActorTransition?.state.placements).toContainEqual(
            expect.objectContaining({
                placementId: ids.operation,
                ownerUserId: ids.actor,
                position: { x: 1_234, y: 0, z: -2_000 }
            })
        )
        expect(domainStore.findByField).toHaveBeenCalledWith('MmoommStructurePlacementState', 'WorldId', ids.world, true)
        expect(JSON.parse(String(placementStateRow.fields.StateJson))).toMatchObject({ revision: 1 })
        expect(updateCalls()).toHaveLength(1)
    })

    it('replays the same operation without another debit, state write, live position lookup, or outbox event', async () => {
        const policy = createPolicy()
        const first = await runPlace(policy)
        const second = await runPlace(policy)

        expect(first.outboxEvent).toBeDefined()
        expect(second.response).toMatchObject({ result: { revision: 1, replayed: true } })
        expect(second.outboxEvent).toBeUndefined()
        expect(updateCalls().filter(({ codename }) => codename === 'MmoommStructurePlacementState')).toHaveLength(1)
        expect(appendRuntimeMmoommInventoryMovements).toHaveBeenCalledTimes(1)
        expect(mockedDescribeFlight).toHaveBeenCalledTimes(1)
    })

    it('aborts after the inventory ledger debit and suppresses event/receipt completion when placement state CAS fails', async () => {
        const originalState = placementStateRow
        const enqueue = jest.fn(async () => {
            throw new Error('unexpected outbox enqueue')
        })
        const complete = jest.fn().mockResolvedValue(undefined)
        const transaction = createRuntimeCommandTransactionService({
            acquireLock: jest.fn().mockResolvedValue(undefined),
            withSavepoint: async <T>(_tx: DbExecutor, work: (tx: DbExecutor) => Promise<T>): Promise<T> => {
                const stateBefore = placementStateRow
                try {
                    return await work(executor)
                } catch (error) {
                    placementStateRow = stateBefore
                    throw error
                }
            },
            createReceiptStore: () => ({
                claim: jest.fn().mockResolvedValue({ kind: 'claimed' as const }),
                complete
            }),
            createOutboxStore: () => ({ enqueue })
        })
        ;(domainStore.update as jest.Mock).mockImplementation(
            async ({
                codename,
                rowId,
                expectedVersion,
                values
            }: {
                codename: string
                rowId: string
                expectedVersion: number
                values: Record<string, unknown>
            }) => {
                if (codename === 'MmoommStructurePlacementState') throw new Error('placement state CAS failed')
                throw new Error(`Unexpected mutation for ${codename}:${rowId}:${expectedVersion}:${Object.keys(values).join(',')}`)
            }
        )
        const policy = createPolicy()
        const receiptScope = {
            operationId: ids.operation,
            applicationId: ids.application,
            actorId: ids.actor,
            workspaceId: ids.workspace,
            commandName: 'mmoomm.structure-placement.place',
            requestFingerprint: 'f'.repeat(64)
        }

        await expect(
            transaction.execute(executor, receiptScope, (tx) =>
                executeMmoommStructurePlacementCommand({
                    executor: tx,
                    context,
                    policy,
                    command: command(ids.operation),
                    payload: { blueprintCode: 'habitat' },
                    nowMs: 5_000
                })
            )
        ).rejects.toThrow('placement state CAS failed')

        expect(placementStateRow).toEqual(originalState)
        expect(appendRuntimeMmoommInventoryMovements).toHaveBeenCalledTimes(1)
        expect(enqueue).not.toHaveBeenCalled()
        expect(complete).not.toHaveBeenCalled()
    })
})
