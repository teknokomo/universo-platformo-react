import type { MmoommDomainField, MmoommDomainObject, MmoommDomainRow } from '../../persistence/runtimeMmoommDomainStore'
import { lockRuntimeMmoommInventory, readRuntimeMmoommInventory } from '../../services/runtimeMmoommInventoryLedger'
import { executeMmoommOnboardingCommand as executeMmoommOnboardingCommandImplementation } from '../../services/runtimeMmoommOnboardingCommandService'
import { hasCompletedMmoommStartSelection } from '../../services/runtimeMmoommOnboardingState'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'

jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({
    lockRuntimeMmoommInventory: jest.fn(),
    readRuntimeMmoommInventory: jest.fn()
}))

const ids = {
    actor: '550e8400-e29b-41d4-a716-446655440002',
    application: '019b0000-0000-7000-8000-000000000002',
    workspace: '019b0000-0000-7000-8000-000000000003',
    operation: '019b0000-0000-7000-8000-000000000004',
    sol: '019b0000-0000-7000-8000-000000000005',
    frontier: '019b0000-0000-7000-8000-000000000006',
    scout: '019b0000-0000-7000-8000-000000000007',
    cargoSkiff: '019b0000-0000-7000-8000-000000000008',
    ship: '019b0000-0000-7000-8000-000000000009',
    profile: '019b0000-0000-7000-8000-000000000010',
    state: '019b0000-0000-7000-8000-000000000011',
    otherShip: '019b0000-0000-7000-8000-000000000012',
    otherActor: '550e8400-e29b-41d4-a716-446655440003'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'mmoomm-runtime-scope'
}

const inventoryContext = {
    executor: {} as Parameters<typeof executeMmoommOnboardingCommandImplementation>[0]['inventoryContext']['executor'],
    applicationId: ids.application,
    schemaName: context.schemaName,
    actorId: ids.actor,
    workspaceId: ids.workspace
}

const executeMmoommOnboardingCommand = (
    input: Omit<Parameters<typeof executeMmoommOnboardingCommandImplementation>[0], 'inventoryContext'>
) => executeMmoommOnboardingCommandImplementation({ ...input, inventoryContext })

const objectColumns: Record<string, Record<string, string>> = {
    MmoommPlayerProfile: { OwnerUserId: 'STRING', Revision: 'NUMBER', StateJson: 'STRING' },
    MmoommOnboardingCatalog: { Code: 'STRING', AvatarCatalogJson: 'STRING', ShipModelCatalogJson: 'STRING', TrainingStepsJson: 'STRING' },
    MmoommShipModel: {
        Code: 'STRING',
        NameEn: 'STRING',
        NameRu: 'STRING',
        CargoMassCapacityGrams: 'NUMBER',
        CargoVolumeCapacityMilliliters: 'NUMBER',
        PowerCapacity: 'NUMBER',
        SlotsJson: 'STRING'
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
        ControllerFencingToken: 'NUMBER',
        ControllerExpiresAtMs: 'NUMBER',
        ShipModelCode: 'STRING'
    },
    MmoommShipOperationsState: {
        ShipId: 'REF',
        OwnerUserId: 'STRING',
        ModelCode: 'STRING',
        FittingJson: 'STRING',
        PresetsJson: 'STRING',
        UpdatedAtMs: 'NUMBER'
    },
    GameWorld: { Code: 'STRING', NameEn: 'STRING', NameRu: 'STRING', IsDefault: 'BOOLEAN' }
}

const objectFor = (codename: string): MmoommDomainObject => {
    const fields = new Map<string, MmoommDomainField>()
    for (const [name, dataType] of Object.entries(objectColumns[codename] ?? {})) {
        fields.set(name, { codename: name, columnName: name, dataType })
    }
    return { id: ids.sol, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

const row = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, fields, version })

const worlds = [
    row(ids.sol, { Code: 'SOL', NameEn: 'Sol System', NameRu: 'Система Солнца', IsDefault: true }),
    row(ids.frontier, { Code: 'FRONTIER', NameEn: 'Frontier Reach', NameRu: 'Пограничье', IsDefault: false })
]
const shipModels = [
    row(ids.scout, {
        Code: 'scout',
        NameEn: 'Scout',
        NameRu: 'Разведчик',
        CargoMassCapacityGrams: 100_000,
        CargoVolumeCapacityMilliliters: 200_000,
        PowerCapacity: 20,
        SlotsJson: JSON.stringify([
            { code: 'high-1', kind: 'high', nameEn: 'High slot 1', nameRu: 'Слот высокой мощности 1', maxPowerDraw: 10 },
            { code: 'utility-1', kind: 'utility', nameEn: 'Utility slot 1', nameRu: 'Универсальный слот 1', maxPowerDraw: 5 },
            { code: 'utility-2', kind: 'utility', nameEn: 'Utility slot 2', nameRu: 'Универсальный слот 2', maxPowerDraw: 5 }
        ])
    }),
    row(ids.cargoSkiff, {
        Code: 'cargo-skiff',
        NameEn: 'Cargo Skiff',
        NameRu: 'Грузовой бот',
        CargoMassCapacityGrams: 400_000,
        CargoVolumeCapacityMilliliters: 800_000,
        PowerCapacity: 12,
        SlotsJson: JSON.stringify([
            { code: 'utility-1', kind: 'utility', nameEn: 'Utility slot 1', nameRu: 'Универсальный слот 1', maxPowerDraw: 5 },
            { code: 'utility-2', kind: 'utility', nameEn: 'Utility slot 2', nameRu: 'Универсальный слот 2', maxPowerDraw: 5 }
        ])
    })
]
const catalog = row(ids.operation, {
    Code: 'starter',
    AvatarCatalogJson: JSON.stringify([
        {
            code: 'robot-amber',
            displayName: { en: 'Amber', ru: 'Янтарь' },
            description: { en: 'A steady survey robot.', ru: 'Надёжный робот-разведчик.' },
            accentColor: '#f2a93b'
        }
    ]),
    ShipModelCatalogJson: JSON.stringify([
        { modelCode: 'scout', name: { en: 'Scout', ru: 'Разведчик' }, description: { en: 'A starter ship.', ru: 'Стартовый корабль.' } },
        {
            modelCode: 'cargo-skiff',
            name: { en: 'Cargo Skiff', ru: 'Грузовой бот' },
            description: { en: 'A cargo ship.', ru: 'Грузовой корабль.' }
        }
    ]),
    TrainingStepsJson: JSON.stringify([
        {
            sequence: 1,
            code: 'pilot-profile',
            title: { en: 'Set up your pilot', ru: 'Настройте пилота' },
            description: { en: 'Choose your avatar.', ru: 'Выберите аватара.' }
        }
    ])
})

const ship = row(ids.ship, {
    OwnerUserId: ids.actor,
    WorldId: ids.sol,
    ShipModelCode: null,
    PositionX: 0,
    PositionY: 0,
    PositionZ: 0,
    ActiveTransferId: null,
    ControllerExpiresAtMs: null
})

const makeShipOperationsState = (fittingJson: string, fieldOverrides: Record<string, unknown> = {}): MmoommDomainRow =>
    row(ids.state, {
        ShipId: ids.ship,
        OwnerUserId: ids.actor,
        ModelCode: 'scout',
        FittingJson: fittingJson,
        PresetsJson: '[]',
        UpdatedAtMs: 0,
        ...fieldOverrides
    })

const makeStore = (
    options: {
        activeLease?: unknown
        missingShipField?: string
        shipModelRows?: MmoommDomainRow[]
        shipFields?: Record<string, unknown>
        shipOperationsState?: MmoommDomainRow
        withoutShip?: boolean
    } = {}
) => {
    const profileRows: MmoommDomainRow[] = []
    const mutableShip = row(ship.id, {
        ...ship.fields,
        ControllerExpiresAtMs: options.activeLease ?? null,
        ...options.shipFields,
        ...(options.activeLease !== undefined ? { ControllerExpiresAtMs: options.activeLease } : {})
    })
    const mutableShipOperationsState = options.shipOperationsState
        ? row(options.shipOperationsState.id, { ...options.shipOperationsState.fields }, options.shipOperationsState.version)
        : null
    let hasShip = !options.withoutShip
    const store = {
        resolveObject: jest.fn(async (codename: string) => {
            const resolved = objectFor(codename)
            if (codename === 'FlightShip' && options.missingShipField) resolved.fields.delete(options.missingShipField)
            return resolved
        }),
        list: jest.fn(async ({ codename, limit }: { codename: string; limit?: number }) => {
            const rows = codename === 'MmoommShipModel' ? options.shipModelRows ?? shipModels : codename === 'GameWorld' ? worlds : []
            return rows.slice(0, limit)
        }),
        findByField: jest.fn(async (codename: string, field: string, value: unknown) => {
            if (codename === 'MmoommOnboardingCatalog' && field === 'Code' && value === 'starter') return catalog
            if (codename === 'MmoommPlayerProfile' && field === 'OwnerUserId')
                return profileRows.find((candidate) => candidate.fields.OwnerUserId === value) ?? null
            if (codename === 'FlightShip' && field === 'OwnerUserId') return value === ids.actor && hasShip ? mutableShip : null
            if (codename === 'GameWorld' && field === 'IsDefault')
                return worlds.find((candidate) => candidate.fields.IsDefault === value) ?? null
            if (codename === 'MmoommShipOperationsState' && field === 'ShipId') return mutableShipOperationsState
            return null
        }),
        lockAdvisory: jest.fn().mockResolvedValue(undefined),
        insert: jest.fn(async ({ codename, values }: { codename: string; values: Record<string, unknown> }) => {
            if (codename === 'FlightShip') {
                hasShip = true
                Object.assign(mutableShip.fields, values)
                return mutableShip
            }
            const inserted = row(ids.profile, values)
            if (codename === 'MmoommPlayerProfile') profileRows.push(inserted)
            return inserted
        }),
        update: jest.fn(async ({ codename, rowId, values }: { codename: string; rowId: string; values: Record<string, unknown> }) => {
            if (codename === 'FlightShip' && rowId === mutableShip.id) Object.assign(mutableShip.fields, values)
            if (codename === 'MmoommShipOperationsState' && rowId === mutableShipOperationsState?.id && mutableShipOperationsState) {
                Object.assign(mutableShipOperationsState.fields, values)
                mutableShipOperationsState.version += 1
            }
            if (codename === 'MmoommPlayerProfile') {
                const current = profileRows.find((candidate) => candidate.id === rowId)
                if (current) Object.assign(current.fields, values)
            }
            return row(rowId, values, 2)
        })
    }
    return { store, profileRows, mutableShip, mutableShipOperationsState }
}

const makeState = (ownerUserId: string) => ({
    ownerUserId,
    revision: 0,
    selection: { avatarCode: null, shipModelCode: null, worldCode: null },
    training: { status: 'not_started', currentStepId: null, completedStepIds: [] },
    settingsConfigured: false,
    settings: { locale: 'en', theme: 'system', cameraSensitivity: 100 },
    operations: []
})

const policy = (): MmoommCommandPolicy =>
    ({
        createMmoommOnboardingState: jest.fn(({ ownerUserId }: { ownerUserId: string }) => makeState(ownerUserId)),
        parseMmoommOnboardingState: jest.fn((input: unknown) => ({ success: true, data: input })),
        transitionMmoommOnboarding: jest.fn(
            ({
                state,
                actorUserId,
                operation
            }: {
                state: ReturnType<typeof makeState>
                actorUserId: string
                operation: Record<string, unknown>
            }) => {
                const fingerprint = JSON.stringify({ actorUserId, expectedRevision: operation.expectedRevision, ...operation })
                const previous = state.operations.find(({ operationId }) => operationId === operation.operationId)
                if (previous) {
                    return previous.requestFingerprint === fingerprint
                        ? { ok: true, changed: false, state, hostCommands: [] }
                        : { ok: false, reason: 'conflict' }
                }
                if (actorUserId !== state.ownerUserId || operation.expectedRevision !== state.revision)
                    return { ok: false, reason: 'conflict' }
                const nextState = {
                    ...state,
                    revision: state.revision + 1,
                    ...(operation.type === 'settings-update'
                        ? { settingsConfigured: true, settings: operation.settings }
                        : {
                              selection: {
                                  avatarCode: operation.avatarCode,
                                  shipModelCode: operation.shipModelCode,
                                  worldCode: operation.worldCode
                              }
                          }),
                    operations: [
                        ...state.operations,
                        { operationId: operation.operationId, requestFingerprint: fingerprint, revision: state.revision + 1 }
                    ]
                }
                return {
                    ok: true,
                    changed: true,
                    state: nextState,
                    hostCommands: [{ type: 'compare_and_set_onboarding_state', expectedRevision: state.revision, nextState }]
                }
            }
        )
    } as unknown as MmoommCommandPolicy)

const command = (payload: Record<string, unknown>): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId: ids.operation,
    scope: 'runtime',
    commandName: 'mmoomm.onboarding.update',
    payload
})

describe('hasCompletedMmoommStartSelection', () => {
    it('requires a valid owner-scoped profile with a complete persisted start selection', () => {
        const state = {
            ...makeState(ids.actor),
            revision: 1,
            selection: { avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
        }
        const profile = row(ids.profile, { OwnerUserId: ids.actor, Revision: 1, StateJson: JSON.stringify(state) })

        expect(hasCompletedMmoommStartSelection(profile, ids.actor)).toBe(true)
        expect(hasCompletedMmoommStartSelection(profile, ids.otherActor)).toBe(false)
        expect(hasCompletedMmoommStartSelection(row(ids.profile, { ...profile.fields, Revision: 2 }), ids.actor)).toBe(false)
        expect(
            hasCompletedMmoommStartSelection(
                row(ids.profile, {
                    OwnerUserId: ids.actor,
                    Revision: 0,
                    StateJson: JSON.stringify(makeState(ids.actor))
                }),
                ids.actor
            )
        ).toBe(false)
        expect(hasCompletedMmoommStartSelection(null, ids.actor)).toBe(false)
    })
})

describe('MMOOMM onboarding command persistence', () => {
    beforeEach(() => {
        jest.mocked(lockRuntimeMmoommInventory).mockReset().mockResolvedValue(undefined)
        jest.mocked(readRuntimeMmoommInventory).mockReset().mockResolvedValue({})
    })

    it('holds the shared inventory lock while rejecting a start change after a ledger grant', async () => {
        const events: string[] = []
        jest.mocked(lockRuntimeMmoommInventory).mockImplementation(async () => {
            events.push('lock')
        })
        jest.mocked(readRuntimeMmoommInventory).mockImplementation(async () => {
            events.push('read')
            return { ORE: 1 }
        })
        const { store } = makeStore()

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'RUNTIME_ONBOARDING_START_LOCKED' }
        })

        expect(events).toEqual(['lock', 'read'])
        expect(lockRuntimeMmoommInventory).toHaveBeenCalledWith(inventoryContext)
    })

    it('serves onboarding snapshots with ledger-backed ship inventory metadata', async () => {
        const { store, mutableShipOperationsState } = makeStore({ shipOperationsState: makeShipOperationsState('{}') })
        const result = await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: policy(),
            command: { ...command({}), commandName: 'mmoomm.onboarding.snapshot' },
            payload: {},
            nowMs: 1_000
        })

        expect(result.response).toMatchObject({ result: { kind: 'snapshot', choices: { shipModels: expect.any(Array) } } })
        expect(readRuntimeMmoommInventory).not.toHaveBeenCalled()
        expect(mutableShipOperationsState?.fields).not.toHaveProperty('CargoJson')
    })

    it('creates the selected starter ship for a new player before saving the start choice', async () => {
        const { store, profileRows, mutableShip } = makeStore({ withoutShip: true })
        const result = await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: policy(),
            command: command({}),
            payload: {
                expectedRevision: 0,
                change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
            },
            nowMs: 1_000
        })

        expect(store.lockAdvisory).toHaveBeenCalledWith(`mmoomm-starter-ship:${ids.application}:${ids.workspace}:${ids.actor}`)
        expect(store.insert).toHaveBeenCalledWith({
            codename: 'FlightShip',
            values: {
                NameEn: 'Rookie Ship',
                NameRu: 'Стартовый корабль',
                OwnerUserId: ids.actor,
                WorldId: ids.sol,
                PositionX: 0,
                PositionY: 0,
                PositionZ: 0,
                ControllerFencingToken: 0
            }
        })
        expect(store.update).toHaveBeenCalledWith({
            codename: 'FlightShip',
            rowId: ids.ship,
            expectedVersion: 1,
            values: { WorldId: ids.frontier, ShipModelCode: 'cargo-skiff' }
        })
        expect(mutableShip.fields).toMatchObject({ OwnerUserId: ids.actor, WorldId: ids.frontier, ShipModelCode: 'cargo-skiff' })
        expect(profileRows).toHaveLength(1)
        expect(result.response).toMatchObject({ result: { reconnectRequired: true, selection: { worldCode: 'FRONTIER' } } })
    })

    it('validates the host catalog and atomically applies a selected starter ship and world for an unused ship', async () => {
        const { store, profileRows, mutableShip } = makeStore()
        const result = await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: policy(),
            command: command({}),
            payload: {
                expectedRevision: 0,
                change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
            },
            nowMs: 1_000
        })

        expect(store.lockAdvisory).toHaveBeenCalledWith(`mmoomm-onboarding:${ids.application}:${ids.workspace}:${ids.actor}`)
        expect(store.update).toHaveBeenCalledWith({
            codename: 'FlightShip',
            rowId: ids.ship,
            expectedVersion: 1,
            values: { WorldId: ids.frontier, ShipModelCode: 'cargo-skiff' }
        })
        expect(profileRows).toHaveLength(1)
        expect(profileRows[0]?.fields).toMatchObject({ OwnerUserId: ids.actor, Revision: 1 })
        expect(mutableShip.fields).toMatchObject({ WorldId: ids.frontier, ShipModelCode: 'cargo-skiff' })
        expect(result.response).toMatchObject({
            result: {
                kind: 'snapshot',
                revision: 1,
                reconnectRequired: true,
                settingsConfigured: false,
                selection: { avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' },
                choices: { avatars: [{ code: 'robot-amber', name: { en: 'Amber', ru: 'Янтарь' } }] }
            }
        })
        expect(JSON.stringify(result.response)).not.toContain(ids.actor)
    })

    it('returns and persists the configured preference state in runtime snapshots', async () => {
        const { store, profileRows } = makeStore()
        const result = await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: policy(),
            command: command({}),
            payload: {
                expectedRevision: 0,
                change: { type: 'settings-update', settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 140 } }
            },
            nowMs: 1_000
        })

        expect(result.response).toMatchObject({
            result: {
                kind: 'snapshot',
                revision: 1,
                settingsConfigured: true,
                settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 140 }
            }
        })
        const persistedState = JSON.parse(String(profileRows[0]?.fields.StateJson)) as Record<string, unknown>
        expect(persistedState).toMatchObject({
            settingsConfigured: true,
            settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 140 }
        })
    })

    it('rejects ship catalogs over the supported choice limit instead of accepting a truncated list', async () => {
        const extraModels = Array.from({ length: 63 }, (_, index) => {
            const sequence = (100 + index).toString(16).padStart(12, '0')
            return row(`019b0000-0000-7000-8000-${sequence}`, { ...shipModels[0]!.fields, Code: `ship-${index}` })
        })
        const { store, profileRows } = makeStore({ shipModelRows: [...shipModels, ...extraModels] })

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'settings-update', settings: { locale: 'en', theme: 'system', cameraSensitivity: 100 } }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })

        expect(store.list).toHaveBeenCalledWith({ codename: 'MmoommShipModel', limit: 65, orderBy: 'Code' })
        expect(profileRows).toHaveLength(0)
    })

    it('allows first-flight choices when a read has only materialized an empty ship operations state', async () => {
        const { store, profileRows, mutableShip, mutableShipOperationsState } = makeStore({
            shipOperationsState: makeShipOperationsState('{"high-1":null}')
        })
        const result = await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: policy(),
            command: command({}),
            payload: {
                expectedRevision: 0,
                change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
            },
            nowMs: 1_000
        })

        expect(mutableShip.fields).toMatchObject({ WorldId: ids.frontier, ShipModelCode: 'cargo-skiff' })
        expect(mutableShipOperationsState?.fields).toMatchObject({
            ModelCode: 'cargo-skiff',
            FittingJson: '{"utility-1":null,"utility-2":null}',
            UpdatedAtMs: 1_000
        })
        expect(store.update).toHaveBeenCalledWith({
            codename: 'MmoommShipOperationsState',
            rowId: ids.state,
            expectedVersion: 1,
            values: {
                ModelCode: 'cargo-skiff',
                FittingJson: '{"utility-1":null,"utility-2":null}',
                UpdatedAtMs: 1_000
            }
        })
        expect(profileRows).toHaveLength(1)
        expect(result.response).toMatchObject({ result: { reconnectRequired: true, selection: { worldCode: 'FRONTIER' } } })
    })

    it('does not apply a new start choice while control is active or ship operations are configured', async () => {
        for (const storeOptions of [
            { activeLease: '2000' },
            { shipOperationsState: makeShipOperationsState('{"high-1":"mining-laser"}') },
            {
                shipOperationsState: makeShipOperationsState('{}', {
                    PresetsJson: JSON.stringify([
                        {
                            presetId: '019b0000-0000-7000-8000-000000000013',
                            name: 'Default fit',
                            assignments: {},
                            updatedAtMs: 0
                        }
                    ])
                })
            }
        ]) {
            const { store, profileRows } = makeStore(storeOptions)
            await expect(
                executeMmoommOnboardingCommand({
                    store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                    context,
                    policy: policy(),
                    command: command({}),
                    payload: {
                        expectedRevision: 0,
                        change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'scout', worldCode: 'FRONTIER' }
                    },
                    nowMs: 1_000
                })
            ).rejects.toMatchObject({ statusCode: 409 })
            expect(profileRows).toHaveLength(0)
        }
    })

    it('locks first-flight choices while ledger-backed cargo is present', async () => {
        jest.mocked(readRuntimeMmoommInventory).mockResolvedValueOnce({ ORE: 1 })
        const { store, profileRows, mutableShip } = makeStore({ shipOperationsState: makeShipOperationsState('{}') })
        const originalShipFields = { ...mutableShip.fields }

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'scout', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_ONBOARDING_START_LOCKED' } })

        expect(profileRows).toHaveLength(0)
        expect(store.update).not.toHaveBeenCalled()
        expect(mutableShip.fields).toEqual(originalShipFields)
    })

    it('fails closed without mutating the ship when the inventory ledger is unavailable', async () => {
        jest.mocked(readRuntimeMmoommInventory).mockRejectedValueOnce(new Error('inventory ledger unavailable'))
        const { store, profileRows, mutableShip } = makeStore()
        const originalShipFields = { ...mutableShip.fields }

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'scout', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toThrow('inventory ledger unavailable')

        expect(profileRows).toHaveLength(0)
        expect(store.update).not.toHaveBeenCalled()
        expect(mutableShip.fields).toEqual(originalShipFields)
    })

    it('does not normalize ship operations after the ship has left its initial location', async () => {
        const { store, mutableShipOperationsState } = makeStore({
            shipFields: { WorldId: ids.frontier, ShipModelCode: 'scout', PositionX: 10 },
            shipOperationsState: makeShipOperationsState('{}')
        })

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_ONBOARDING_START_LOCKED' } })

        expect(store.update).not.toHaveBeenCalled()
        expect(mutableShipOperationsState?.fields).toMatchObject({ ModelCode: 'scout', FittingJson: '{}' })
    })

    it.each(['ActiveTransferId', 'ControllerExpiresAtMs'])(
        'requires the %s metadata before permitting a start choice',
        async (missingShipField) => {
            const { store, profileRows } = makeStore({ missingShipField })

            await expect(
                executeMmoommOnboardingCommand({
                    store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                    context,
                    policy: policy(),
                    command: command({}),
                    payload: {
                        expectedRevision: 0,
                        change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
                    },
                    nowMs: 1_000
                })
            ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })

            expect(store.update).not.toHaveBeenCalled()
            expect(profileRows).toHaveLength(0)
        }
    )

    it.each([
        ['an absent active-transfer value', { ActiveTransferId: undefined }],
        ['an invalid controller expiry', { ControllerExpiresAtMs: 'not-a-number' }]
    ])('fails closed for %s', async (_caseName, shipFields) => {
        const { store, profileRows } = makeStore({ shipFields })

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })

        expect(store.update).not.toHaveBeenCalled()
        expect(profileRows).toHaveLength(0)
    })

    it('locks changed start choices after flight even when the current world and ship model already match', async () => {
        const { store, profileRows, mutableShipOperationsState } = makeStore({
            shipFields: { WorldId: ids.frontier, ShipModelCode: 'cargo-skiff', PositionX: 10 },
            shipOperationsState: makeShipOperationsState('{"utility-1":null,"utility-2":null}', {
                ModelCode: 'cargo-skiff'
            })
        })

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_ONBOARDING_START_LOCKED' } })

        expect(store.update).not.toHaveBeenCalled()
        expect(store.insert).not.toHaveBeenCalled()
        expect(profileRows).toHaveLength(0)
        expect(mutableShipOperationsState?.version).toBe(1)
    })

    it.each([
        ['malformed fitting data', makeShipOperationsState('{')],
        ['a state owned by another player', makeShipOperationsState('{}', { OwnerUserId: ids.otherActor })],
        ['a state linked to another ship', makeShipOperationsState('{}', { ShipId: ids.otherShip })]
    ])('fails closed for %s without changing the ship or profile', async (_caseName, shipOperationsState) => {
        const { store, profileRows, mutableShip, mutableShipOperationsState } = makeStore({ shipOperationsState })

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: command({}),
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
                },
                nowMs: 1_000
            })
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_STORAGE_UNAVAILABLE' } })

        expect(store.update).not.toHaveBeenCalled()
        expect(store.insert).not.toHaveBeenCalled()
        expect(profileRows).toHaveLength(0)
        expect(mutableShip.fields).toMatchObject({ WorldId: ids.sol, ShipModelCode: null })
        expect(mutableShipOperationsState?.version).toBe(1)
    })

    it('replays a committed start choice without repeating the ship or profile mutation and retains the reconnect action', async () => {
        const { store, profileRows, mutableShip } = makeStore()
        const currentPolicy = policy()
        const payload = {
            expectedRevision: 0,
            change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
        }
        const input = {
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: currentPolicy,
            command: command(payload),
            payload,
            nowMs: 1_000
        }
        await executeMmoommOnboardingCommand(input)
        Object.assign(mutableShip.fields, { ActiveTransferId: 'active-transfer', ControllerExpiresAtMs: 2_000 })
        const replay = await executeMmoommOnboardingCommand(input)

        expect(store.insert).toHaveBeenCalledTimes(1)
        expect(store.update).toHaveBeenCalledTimes(1)
        expect(profileRows).toHaveLength(1)
        expect(replay.response).toMatchObject({ result: { revision: 1, reconnectRequired: true } })
    })

    it('accepts the same persisted start choice after starter inventory is granted', async () => {
        const { store, profileRows, mutableShip } = makeStore()
        const currentPolicy = policy()
        const selection = { avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'FRONTIER' }
        const change = { type: 'select-start', ...selection }
        const firstPayload = { expectedRevision: 0, change }
        await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: currentPolicy,
            command: command(firstPayload),
            payload: firstPayload,
            nowMs: 1_000
        })
        jest.mocked(readRuntimeMmoommInventory).mockResolvedValueOnce({ FUEL: 5 })

        const repeatedPayload = { expectedRevision: 1, change }
        const repeated = await executeMmoommOnboardingCommand({
            store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
            context,
            policy: currentPolicy,
            command: { ...command(repeatedPayload), operationId: '019b0000-0000-7000-8000-000000000013' },
            payload: repeatedPayload,
            nowMs: 2_000
        })

        expect(repeated.response).toMatchObject({ result: { revision: 2, reconnectRequired: true, selection } })
        expect(profileRows).toHaveLength(1)
        expect(profileRows[0]?.fields.Revision).toBe(2)
        expect(lockRuntimeMmoommInventory).toHaveBeenCalledTimes(1)
        expect(readRuntimeMmoommInventory).toHaveBeenCalledTimes(1)
        expect(store.update.mock.calls.map(([input]) => input.codename)).toEqual(['FlightShip', 'MmoommPlayerProfile'])
        expect(mutableShip.fields).toMatchObject({ WorldId: ids.frontier, ShipModelCode: 'cargo-skiff' })
    })

    it('fails closed when a persisted profile references a choice removed from the trusted catalog', async () => {
        const { store, profileRows } = makeStore()
        profileRows.push(
            row(ids.profile, {
                OwnerUserId: ids.actor,
                Revision: 1,
                StateJson: JSON.stringify({
                    ...makeState(ids.actor),
                    revision: 1,
                    selection: { avatarCode: 'removed-avatar', shipModelCode: 'scout', worldCode: 'SOL' }
                })
            })
        )

        await expect(
            executeMmoommOnboardingCommand({
                store: store as unknown as Parameters<typeof executeMmoommOnboardingCommand>[0]['store'],
                context,
                policy: policy(),
                command: {
                    contractVersion: 1,
                    operationId: ids.operation,
                    scope: 'runtime',
                    commandName: 'mmoomm.onboarding.snapshot',
                    payload: {}
                },
                payload: {},
                nowMs: 1_000
            })
        ).rejects.toThrow()
    })
})
