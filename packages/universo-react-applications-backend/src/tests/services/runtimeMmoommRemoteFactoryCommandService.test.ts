import type { MmoommDomainField, MmoommDomainObject, MmoommDomainRow } from '../../persistence/runtimeMmoommDomainStore'
import {
    applyRemoteFactoryInventoryCommand,
    readRemoteFactoryItemCatalog,
    readRemoteFactoryOwnerInventory
} from '../../services/runtimeMmoommRemoteFactoryInventory'
import { executeMmoommRemoteFactoryCommand } from '../../services/runtimeMmoommRemoteFactoryCommandService'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import { parseMmoommRuntimeCommandPayload } from '../../services/runtimeMmoommCommandService'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'
import { lockRuntimeMmoommInventory } from '../../services/runtimeMmoommInventoryLedger'

jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({ lockRuntimeMmoommInventory: jest.fn() }))

jest.mock('../../services/runtimeMmoommRemoteFactoryInventory', () => ({
    applyRemoteFactoryInventoryCommand: jest.fn(),
    readRemoteFactoryItemCatalog: jest.fn(),
    readRemoteFactoryOwnerInventory: jest.fn()
}))

const ids = {
    actor: '019b0000-0000-7000-8000-000000000001',
    otherActor: '019b0000-0000-7000-8000-000000000002',
    workspace: '019b0000-0000-7000-8000-000000000003',
    application: '019b0000-0000-7000-8000-000000000004',
    operation: '019b0000-0000-7000-8000-000000000005',
    world: '019b0000-0000-7000-8000-000000000006',
    site: '019b0000-0000-7000-8000-000000000007',
    factory: '019b0000-0000-7000-8000-000000000008',
    otherFactory: '019b0000-0000-7000-8000-000000000009'
} as const

const nowMs = 1_800_000_000_000
const executor = {} as import('@universo-react/utils').DbExecutor
const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'mmoomm:member:workspace'
}
const config = {
    recipe: {
        inputPerCycle: { ORE: 2 },
        outputResourceId: 'ALLOY',
        outputUnitsPerCycle: 1,
        powerPerCycle: 1,
        fuelPerCycle: 0,
        productionCyclesPerHour: 3_600
    },
    limits: {
        inputBufferCapacityUnits: 100,
        powerCapacityUnits: 100,
        fuelCapacityUnits: 100,
        outputBufferCapacityUnits: 100,
        maxQueuedCycles: 100,
        maxOfflineProgressMs: 604_800_000
    }
}
const itemCatalog = [
    { itemCode: 'ORE', name: { en: 'Ore', ru: 'Руда' } },
    { itemCode: 'ALLOY', name: { en: 'Alloy', ru: 'Сплав' } },
    { itemCode: 'POWER_CELL', name: { en: 'Power cell', ru: 'Энергоячейка' } },
    { itemCode: 'FUEL', name: { en: 'Fuel', ru: 'Топливо' } }
]
const ownerInventory = [
    { itemCode: 'ORE', name: itemCatalog[0]!.name, quantity: 12 },
    { itemCode: 'POWER_CELL', name: itemCatalog[2]!.name, quantity: 8 },
    { itemCode: 'FUEL', name: itemCatalog[3]!.name, quantity: 4 }
]

const objectFields: Record<string, Record<string, string>> = {
    GameWorld: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING' },
    PlanetarySite: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        WorldId: 'REF',
        BlueprintJson: 'STRING',
        StarterSupplyJson: 'STRING'
    },
    RemoteFactoryState: { OwnerUserId: 'STRING', WorldId: 'REF', PlanetarySiteId: 'REF', Revision: 'NUMBER', StateJson: 'STRING' }
}

const objectFor = (codename: string): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [name, dataType] of Object.entries(objectFields[codename] ?? {})) {
        fields.set(name, { codename: name, columnName: name, dataType })
    }
    return { id: ids.world, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

type MockStore = {
    resolveObject: jest.Mock
    list: jest.Mock
    listOwned: jest.Mock
    listByField: jest.Mock
    findById: jest.Mock
    lockAdvisory: jest.Mock
    insert: jest.Mock
    update: jest.Mock
}

const makeRow = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, fields, version })
const makeSite = () =>
    makeRow(ids.site, {
        Code: 'MARS_ORBIT',
        NameEn: 'Mars Orbital Works',
        NameRu: 'Орбитальные мастерские Марса',
        WorldId: ids.world,
        BlueprintJson: JSON.stringify(config),
        StarterSupplyJson: JSON.stringify({ resources: { ORE: 12 }, powerUnits: 8, fuelUnits: 4 })
    })
const makeState = (overrides: Record<string, unknown> = {}) => ({
    factoryId: ids.factory,
    ownerUserId: ids.actor,
    revision: 2,
    status: 'running',
    location: { worldCode: 'SOL', planetCode: 'MARS_ORBIT', mode: 'orbital' },
    config,
    resources: { ORE: 8 },
    powerUnits: 6,
    fuelUnits: 4,
    outputBufferUnits: 0,
    queuedCycles: 3,
    productionRemainder: 0,
    lastAdvancedAtMs: nowMs - 1_000,
    operations: [],
    ...overrides
})
const makeFactoryRow = (state = makeState(), ownerUserId = ids.actor, id = ids.factory, version = 3) =>
    makeRow(
        id,
        {
            OwnerUserId: ownerUserId,
            WorldId: ids.world,
            PlanetarySiteId: ids.site,
            Revision: state.revision,
            StateJson: JSON.stringify(state)
        },
        version
    )

const store = {
    resolveObject: jest.fn(async (codename: string) => objectFor(codename)),
    list: jest.fn(async ({ codename }: { codename: string }) => (codename === 'PlanetarySite' ? [makeSite()] : [])),
    listOwned: jest.fn(),
    listByField: jest.fn(),
    findById: jest.fn(),
    lockAdvisory: jest.fn().mockResolvedValue(undefined),
    insert: jest.fn(),
    update: jest.fn()
} satisfies MockStore

const policyFns = {
    parseRemoteFactoryConfig: jest.fn((value: unknown) => ({ success: true, data: value })),
    parseRemoteFactoryState: jest.fn((value: unknown) => ({ success: true, data: value })),
    createRemoteFactoryState: jest.fn((input: Record<string, unknown>) => ({
        ok: true,
        state: {
            factoryId: input.factoryId,
            ownerUserId: input.ownerUserId,
            revision: 0,
            status: 'configured',
            location: input.location,
            config: input.config,
            resources: input.initialResources,
            powerUnits: input.initialPowerUnits,
            fuelUnits: input.initialFuelUnits,
            outputBufferUnits: 0,
            queuedCycles: 0,
            productionRemainder: 0,
            lastAdvancedAtMs: input.nowMs,
            operations: []
        }
    })),
    advanceRemoteFactory: jest.fn((state: ReturnType<typeof makeState>, options: { nowMs: number }) => ({
        ok: true,
        changed: false,
        state,
        hostCommands: [],
        observedNowMs: options.nowMs
    })),
    applyRemoteFactoryOperation: jest.fn()
}
const policy = policyFns as unknown as MmoommCommandPolicy
const command = (commandName: ParsedMmoommRuntimeCommand['commandName']): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId: ids.operation,
    scope: 'runtime',
    commandName,
    payload: {}
})

const run = (commandName: ParsedMmoommRuntimeCommand['commandName'], payload: Record<string, unknown>) =>
    executeMmoommRemoteFactoryCommand({
        executor,
        store: store as unknown as ReturnType<typeof import('../../persistence/runtimeMmoommDomainStore').createMmoommDomainStore>,
        context,
        policy,
        command: command(commandName),
        payload,
        nowMs
    })

describe('MMOOMM remote factory runtime commands', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        ;(lockRuntimeMmoommInventory as jest.Mock).mockResolvedValue(undefined)
        store.resolveObject.mockImplementation(async (codename: string) => objectFor(codename))
        store.list.mockImplementation(async ({ codename }: { codename: string }) => (codename === 'PlanetarySite' ? [makeSite()] : []))
        store.listOwned.mockResolvedValue([])
        store.listByField.mockResolvedValue([])
        store.findById.mockImplementation(async (codename: string, rowId: string) =>
            codename === 'GameWorld' && rowId === ids.world
                ? makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
                : makeFactoryRow()
        )
        store.lockAdvisory.mockResolvedValue(undefined)
        store.insert.mockImplementation(async ({ rowId, values }: { rowId: string; values: Record<string, unknown> }) =>
            makeRow(rowId, values)
        )
        store.update.mockImplementation(
            async ({ rowId, values, expectedVersion }: { rowId: string; values: Record<string, unknown>; expectedVersion: number }) =>
                makeRow(rowId, { ...makeFactoryRow().fields, ...values }, expectedVersion + 1)
        )
        policyFns.parseRemoteFactoryConfig.mockImplementation((value: unknown) => ({ success: true, data: value }))
        policyFns.parseRemoteFactoryState.mockImplementation((value: unknown) => ({ success: true, data: value }))
        policyFns.createRemoteFactoryState.mockImplementation((input: Record<string, unknown>) => ({
            ok: true,
            state: {
                factoryId: input.factoryId,
                ownerUserId: input.ownerUserId,
                revision: 0,
                status: 'configured',
                location: input.location,
                config: input.config,
                resources: input.initialResources,
                powerUnits: input.initialPowerUnits,
                fuelUnits: input.initialFuelUnits,
                outputBufferUnits: 0,
                queuedCycles: 0,
                productionRemainder: 0,
                lastAdvancedAtMs: input.nowMs,
                operations: []
            }
        }))
        policyFns.advanceRemoteFactory.mockImplementation((state: ReturnType<typeof makeState>, options: { nowMs: number }) => ({
            ok: true,
            changed: false,
            state,
            hostCommands: [],
            observedNowMs: options.nowMs
        }))
        policyFns.applyRemoteFactoryOperation.mockReset()
        ;(applyRemoteFactoryInventoryCommand as jest.Mock).mockReset().mockResolvedValue(undefined)
        ;(readRemoteFactoryItemCatalog as jest.Mock).mockReset().mockResolvedValue(itemCatalog)
        ;(readRemoteFactoryOwnerInventory as jest.Mock).mockReset().mockResolvedValue(ownerInventory)
    })

    it('rejects client owner, authorization, and clock fields at the command payload boundary', () => {
        expect(parseMmoommRuntimeCommandPayload('mmoomm.remote-factory.snapshot', {})).toEqual({})
        expect(parseMmoommRuntimeCommandPayload('mmoomm.remote-factory.initialize', { siteId: ids.site })).toEqual({ siteId: ids.site })
        expect(
            parseMmoommRuntimeCommandPayload('mmoomm.remote-factory.operate', {
                factoryId: ids.factory,
                expectedRevision: 2,
                type: 'start'
            })
        ).toEqual({ factoryId: ids.factory, expectedRevision: 2, type: 'start' })

        const forbiddenFields = { ownerUserId: ids.otherActor, authorization: { role: 'owner' }, nowMs }
        expect(() => parseMmoommRuntimeCommandPayload('mmoomm.remote-factory.snapshot', forbiddenFields)).toThrow()
        expect(() =>
            parseMmoommRuntimeCommandPayload('mmoomm.remote-factory.initialize', {
                siteId: ids.site,
                ...forbiddenFields
            })
        ).toThrow()
        expect(() =>
            parseMmoommRuntimeCommandPayload('mmoomm.remote-factory.operate', {
                factoryId: ids.factory,
                expectedRevision: 2,
                type: 'start',
                ...forbiddenFields
            })
        ).toThrow()
    })

    it('initializes one factory from the seeded published orbital site for the authenticated actor', async () => {
        const result = await run('mmoomm.remote-factory.initialize', { siteId: ids.site })

        expect(store.list).toHaveBeenCalledWith({ codename: 'PlanetarySite', limit: 100, orderBy: 'Code' })
        expect(store.lockAdvisory).toHaveBeenCalledWith(
            `mmoomm-remote-factory:${ids.application}:${ids.workspace}:${ids.actor}:${ids.site}`
        )
        expect(policyFns.createRemoteFactoryState).toHaveBeenCalledWith(
            expect.objectContaining({
                ownerUserId: ids.actor,
                location: { worldCode: 'SOL', planetCode: 'MARS_ORBIT', mode: 'orbital' },
                config,
                initialResources: { ORE: 12 },
                initialPowerUnits: 8,
                initialFuelUnits: 4,
                nowMs
            })
        )
        expect(store.insert).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'RemoteFactoryState',
                values: expect.objectContaining({ OwnerUserId: ids.actor, WorldId: ids.world, PlanetarySiteId: ids.site, Revision: 0 })
            })
        )
        expect(result.response).toMatchObject({ result: { created: true, factory: { siteId: ids.site, revision: 0 } } })
        expect(readRemoteFactoryItemCatalog).toHaveBeenCalledWith(store)
        expect(readRemoteFactoryOwnerInventory).toHaveBeenCalledWith({ domain: store, executor, context })
    })

    it('rejects a stale expected revision before invoking the product operation policy', async () => {
        store.findById.mockImplementation(async (codename: string, rowId: string) =>
            codename === 'RemoteFactoryState' && rowId === ids.factory
                ? makeFactoryRow()
                : makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
        )

        await expect(
            run('mmoomm.remote-factory.operate', {
                factoryId: ids.factory,
                expectedRevision: 1,
                type: 'start'
            })
        ).rejects.toMatchObject({ body: { code: 'RUNTIME_COMMAND_CONFLICT' } })

        expect(policyFns.applyRemoteFactoryOperation).not.toHaveBeenCalled()
        expect(policyFns.advanceRemoteFactory).not.toHaveBeenCalled()
        expect(applyRemoteFactoryInventoryCommand).not.toHaveBeenCalled()
        expect(store.update).not.toHaveBeenCalled()
    })

    it('does not allow an authenticated actor to operate a factory owned by another actor', async () => {
        store.findById.mockImplementation(async (codename: string, rowId: string) =>
            codename === 'RemoteFactoryState' && rowId === ids.factory
                ? makeFactoryRow(makeState({ ownerUserId: ids.otherActor }), ids.otherActor)
                : makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
        )

        await expect(
            run('mmoomm.remote-factory.operate', {
                factoryId: ids.factory,
                expectedRevision: 2,
                type: 'start'
            })
        ).rejects.toMatchObject({ body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })

        expect(policyFns.applyRemoteFactoryOperation).not.toHaveBeenCalled()
        expect(applyRemoteFactoryInventoryCommand).not.toHaveBeenCalled()
        expect(store.update).not.toHaveBeenCalled()
    })

    it.each([
        {
            label: 'debited supplies',
            payload: {
                factoryId: ids.factory,
                expectedRevision: 2,
                type: 'resume',
                supply: { resources: { ORE: 2 }, powerUnits: 1, fuelUnits: 0 }
            },
            hostCommand: {
                type: 'debit_owner_factory_supplies',
                operationId: ids.operation,
                factoryId: ids.factory,
                ownerUserId: ids.actor,
                resources: { ORE: 2 },
                powerUnits: 1,
                fuelUnits: 0
            }
        },
        {
            label: 'credited output',
            payload: { factoryId: ids.factory, expectedRevision: 2, type: 'collect', units: 3 },
            hostCommand: {
                type: 'credit_owner_factory_output',
                operationId: ids.operation,
                factoryId: ids.factory,
                ownerUserId: ids.actor,
                resourceId: 'ALLOY',
                units: 3
            }
        }
    ])('persists the revision and routes $label through the host inventory helper in command flow', async ({ payload, hostCommand }) => {
        const events: string[] = []
        const initialState =
            payload.type === 'resume'
                ? makeState({ status: 'paused', resources: { ORE: 0 }, powerUnits: 0, lastAdvancedAtMs: nowMs })
                : makeState({ status: 'paused', outputBufferUnits: 3, lastAdvancedAtMs: nowMs })
        store.findById.mockImplementation(async (codename: string, rowId: string) =>
            codename === 'RemoteFactoryState' && rowId === ids.factory
                ? makeFactoryRow(initialState)
                : makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
        )
        ;(applyRemoteFactoryInventoryCommand as jest.Mock).mockImplementation(async (input: { domain: unknown; command: unknown }) => {
            events.push('inventory')
            expect(input.domain).toBe(store)
            expect(input.command).toEqual(hostCommand)
        })
        store.update.mockImplementation(
            async ({ rowId, values, expectedVersion }: { rowId: string; values: Record<string, unknown>; expectedVersion: number }) => {
                events.push('state')
                return makeRow(rowId, { ...makeFactoryRow().fields, ...values }, expectedVersion + 1)
            }
        )
        policyFns.applyRemoteFactoryOperation.mockImplementation(
            (_state: unknown, { operation }: { operation: Record<string, unknown> }) => {
                const nextState = makeState({
                    revision: 3,
                    status: operation.type === 'resume' ? 'running' : 'paused',
                    resources: operation.type === 'resume' ? { ORE: 2 } : initialState.resources,
                    powerUnits: operation.type === 'resume' ? 1 : initialState.powerUnits,
                    outputBufferUnits: operation.type === 'collect' ? 0 : initialState.outputBufferUnits,
                    lastAdvancedAtMs: nowMs,
                    operations: [{ operationId: ids.operation, requestFingerprint: `${String(operation.type)}:fixture`, revision: 3 }]
                })
                return {
                    ok: true,
                    changed: true,
                    replayed: false,
                    state: nextState,
                    hostCommands: [{ type: 'compare_and_set_remote_factory_state', expectedRevision: 2, nextState }, hostCommand]
                }
            }
        )

        const result = await run('mmoomm.remote-factory.operate', payload)

        expect(applyRemoteFactoryInventoryCommand).toHaveBeenCalledWith(
            expect.objectContaining({
                domain: store,
                executor,
                context,
                operationId: ids.operation,
                factoryId: ids.factory,
                siteWorldId: ids.world,
                warehouseLocationCode: 'SOL',
                nowMs
            })
        )
        expect(lockRuntimeMmoommInventory).toHaveBeenCalledWith({ executor, ...context })
        const factoryLockCallIndex = store.findById.mock.calls.findIndex(
            ([codename, rowId]) => codename === 'RemoteFactoryState' && rowId === ids.factory
        )
        expect(factoryLockCallIndex).toBeGreaterThanOrEqual(0)
        expect(lockRuntimeMmoommInventory.mock.invocationCallOrder[0]).toBeLessThan(
            store.findById.mock.invocationCallOrder[factoryLockCallIndex]!
        )
        expect(store.update).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'RemoteFactoryState',
                rowId: ids.factory,
                expectedVersion: 3,
                values: expect.objectContaining({ Revision: 3, StateJson: expect.any(String) })
            })
        )
        expect(JSON.parse((store.update.mock.calls[0]?.[0] as { values: { StateJson: string } }).values.StateJson)).toMatchObject({
            revision: 3,
            ownerUserId: ids.actor,
            productionRemainder: 0,
            operations: [{ operationId: ids.operation, revision: 3 }]
        })
        expect(events).toEqual(['inventory', 'state'])
        expect(result.response).toMatchObject({
            result: { replayed: false, factory: { revision: 3, outputResourceName: itemCatalog[1]!.name } }
        })
    })

    it('replays a previously accepted operation without repeating inventory or state mutations', async () => {
        const priorState = makeState({
            revision: 3,
            status: 'paused',
            lastAdvancedAtMs: nowMs,
            operations: [{ operationId: ids.operation, requestFingerprint: 'start:accepted', revision: 3 }]
        })
        store.findById.mockImplementation(async (codename: string, rowId: string) =>
            codename === 'RemoteFactoryState' && rowId === ids.factory
                ? makeFactoryRow(priorState, ids.actor, ids.factory, 4)
                : makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
        )
        policyFns.applyRemoteFactoryOperation.mockReturnValue({
            ok: true,
            changed: false,
            replayed: true,
            state: priorState,
            hostCommands: []
        })

        const result = await run('mmoomm.remote-factory.operate', {
            factoryId: ids.factory,
            expectedRevision: 3,
            type: 'start'
        })

        expect(result.response).toMatchObject({ result: { replayed: true, factory: { revision: 3 } } })
        expect(applyRemoteFactoryInventoryCommand).not.toHaveBeenCalled()
        expect(store.update).not.toHaveBeenCalled()
    })

    it('lists only actor-owned factories and delegates elapsed-time advancement to bounded product policy', async () => {
        const ownedRow = makeFactoryRow(makeState({ revision: 4, lastAdvancedAtMs: nowMs - 10_000 }))
        const foreignRow = makeFactoryRow(makeState({ ownerUserId: ids.otherActor }), ids.otherActor, ids.otherFactory)
        store.listOwned.mockImplementation(async () => [ownedRow])
        store.findById.mockImplementation(async (codename: string, rowId: string) => {
            if (codename === 'GameWorld') return makeRow(ids.world, { Code: 'SOL', NameEn: 'Sol', NameRu: 'Солнце' })
            return rowId === ids.factory ? ownedRow : foreignRow
        })
        policyFns.advanceRemoteFactory.mockImplementation(
            (state: ReturnType<typeof makeState>, options: { expectedRevision: number; nowMs: number }) => ({
                ok: true,
                changed: true,
                state: makeState({ ...state, revision: state.revision + 1, lastAdvancedAtMs: options.nowMs }),
                hostCommands: []
            })
        )

        const result = await run('mmoomm.remote-factory.snapshot', {})

        expect(store.listOwned).toHaveBeenCalledWith({ codename: 'RemoteFactoryState', limit: 100, orderBy: 'Revision', direction: 'desc' })
        expect(policyFns.advanceRemoteFactory).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }), {
            expectedRevision: 4,
            nowMs
        })
        expect(store.update).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'RemoteFactoryState',
                rowId: ids.factory,
                values: expect.objectContaining({ Revision: 5 })
            })
        )
        expect(result.response).toMatchObject({
            result: {
                kind: 'snapshot',
                factories: [{ factoryId: ids.factory, revision: 5, outputResourceName: itemCatalog[1]!.name }],
                shipInventory: ownerInventory
            }
        })
        const snapshotResult = (result.response as { result: { sites: unknown[]; factories: unknown[]; shipInventory: unknown[] } }).result
        expect(snapshotResult.sites).toEqual([
            {
                siteId: ids.site,
                name: { en: 'Mars Orbital Works', ru: 'Орбитальные мастерские Марса' },
                worldName: { en: 'Sol', ru: 'Солнце' },
                available: false,
                recipe: {
                    inputs: [{ name: { en: 'Ore', ru: 'Руда' }, unitsPerCycle: 2 }],
                    output: { name: { en: 'Alloy', ru: 'Сплав' }, unitsPerCycle: 1 },
                    productionCyclesPerHour: 3_600
                }
            }
        ])
        expect(snapshotResult.factories).toEqual([
            {
                factoryId: ids.factory,
                siteId: ids.site,
                siteName: { en: 'Mars Orbital Works', ru: 'Орбитальные мастерские Марса' },
                worldName: { en: 'Sol', ru: 'Солнце' },
                revision: 5,
                status: 'running',
                resources: [{ resourceId: 'ORE', name: { en: 'Ore', ru: 'Руда' }, units: 8, maxSupplyUnits: 12 }],
                powerUnits: 6,
                fuelUnits: 4,
                outputBufferUnits: 0,
                queuedCycles: 3,
                outputResourceName: { en: 'Alloy', ru: 'Сплав' },
                maxSupplyPowerUnits: 8,
                maxSupplyFuelUnits: 4
            }
        ])
        expect(Object.keys(snapshotResult.sites[0] as object).sort()).toEqual(['available', 'name', 'recipe', 'siteId', 'worldName'])
        expect(Object.keys(snapshotResult.factories[0] as object).sort()).toEqual([
            'factoryId',
            'fuelUnits',
            'maxSupplyFuelUnits',
            'maxSupplyPowerUnits',
            'outputBufferUnits',
            'outputResourceName',
            'powerUnits',
            'queuedCycles',
            'resources',
            'revision',
            'siteId',
            'siteName',
            'status',
            'worldName'
        ])
        expect(JSON.stringify({ sites: snapshotResult.sites, factories: snapshotResult.factories })).not.toMatch(
            /siteCode|worldCode|ownerUserId|NameEn|NameRu/u
        )
        expect(JSON.stringify(result.response)).not.toContain(ids.otherActor)
        expect(JSON.stringify(result.response)).not.toContain(ids.otherFactory)
        expect(readRemoteFactoryOwnerInventory).toHaveBeenCalledWith({ domain: store, executor, context })
    })
})
