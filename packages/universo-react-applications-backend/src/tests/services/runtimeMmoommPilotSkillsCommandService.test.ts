import type { DbExecutor } from '@universo-react/utils'
import {
    createMmoommDomainStore,
    MmoommDomainStoreError,
    type MmoommDomainField,
    type MmoommDomainObject,
    type MmoommDomainRow
} from '../../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../../shared/runtimeHelpers'
import { executeMmoommPilotSkillsCommand } from '../../services/runtimeMmoommPilotSkillsCommandService'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeMmoommDomainStore')
    return { ...actual, createMmoommDomainStore: jest.fn() }
})

const ids = {
    application: '019b0000-0000-7000-8000-000000000401',
    actor: '019b0000-0000-7000-8000-000000000402',
    attacker: '019b0000-0000-7000-8000-000000000403',
    workspace: '019b0000-0000-7000-8000-000000000404',
    operation: '019b0000-0000-7000-8000-000000000405',
    profile: '019b0000-0000-7000-8000-000000000406',
    catalog: '019b0000-0000-7000-8000-000000000407',
    skillsState: '019b0000-0000-7000-8000-000000000408'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_runtime',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: `${ids.application}:member:${ids.workspace}:main-widget`
}

const executor = { query: jest.fn() } as unknown as DbExecutor
const createDomainStoreMock = createMmoommDomainStore as jest.MockedFunction<typeof createMmoommDomainStore>

type PilotSkillStateFixture = {
    pilotId: string
    catalogVersion: number
    revision: number
    updatedAtMs: number
    skills: Array<{ skillCode: string; level: number }>
    training: null | { skillCode: string; targetLevel: number; startedAtMs: number; completesAtMs: number }
    operations: Array<{ operationId: string; requestFingerprint: string; revision: number }>
}

type PilotSkillOperationFixture = {
    operationId: string
    expectedRevision: number
    nowMs: number
    type: 'start' | 'complete' | 'cancel'
    skillCode?: string
}

const catalog = {
    catalogVersion: 1,
    skills: [
        {
            skillCode: 'survey-basics',
            name: { en: 'Survey Basics', ru: 'Основы разведки' },
            description: { en: 'Improves scans.', ru: 'Улучшает сканирование.' },
            trainingMsByLevel: [60_000, 300_000, 900_000, 1_800_000, 3_600_000],
            prerequisites: [],
            miningYieldBonusBpsPerLevel: 200,
            productionSpeedBonusBpsPerLevel: 0
        }
    ]
} as const

const stateFor = (pilotId = ids.profile): PilotSkillStateFixture => ({
    pilotId,
    catalogVersion: 1,
    revision: 0,
    updatedAtMs: 1_000,
    skills: [{ skillCode: 'survey-basics', level: 0 }],
    training: null,
    operations: []
})

const makeRow = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, version, fields })

const objectFor = (codename: string): MmoommDomainObject => {
    const fieldsByObject: Record<string, Record<string, string>> = {
        MmoommPlayerProfile: { OwnerUserId: 'STRING', Revision: 'NUMBER', StateJson: 'STRING' },
        MmoommPilotSkillCatalog: { Code: 'STRING', CatalogVersion: 'NUMBER', SkillsJson: 'STRING' },
        MmoommPilotSkillsState: {
            PlayerProfileId: 'REF',
            OwnerUserId: 'STRING',
            Revision: 'NUMBER',
            StateJson: 'STRING',
            UpdatedAtMs: 'NUMBER'
        }
    }
    const fields = new Map<string, MmoommDomainField>()
    for (const [field, dataType] of Object.entries(fieldsByObject[codename] ?? {})) {
        fields.set(field, { codename: field, columnName: field, dataType })
    }
    return { id: ids.catalog, codename, tableName: `obj_${codename.toLowerCase()}`, fields }
}

const profileRow = (): MmoommDomainRow =>
    makeRow(ids.profile, {
        OwnerUserId: ids.actor,
        Revision: 0,
        StateJson: JSON.stringify({ ownerUserId: ids.actor, revision: 0 })
    })

const catalogRow = (): MmoommDomainRow =>
    makeRow(ids.catalog, {
        Code: 'starter',
        CatalogVersion: 1,
        SkillsJson: JSON.stringify(catalog)
    })

const stateRowFor = (state: PilotSkillStateFixture, ownerUserId = ids.actor, version = 3): MmoommDomainRow =>
    makeRow(
        ids.skillsState,
        {
            PlayerProfileId: ids.profile,
            OwnerUserId: ownerUserId,
            Revision: state.revision,
            StateJson: JSON.stringify(state),
            UpdatedAtMs: state.updatedAtMs
        },
        version
    )

describe('MMOOMM pilot skills runtime command service', () => {
    let stateRow: MmoommDomainRow | null
    let store: ReturnType<typeof createMmoommDomainStore>
    let transitionPilotSkills: jest.Mock
    let insert: jest.Mock
    let update: jest.Mock
    let findByField: jest.Mock
    let policy: MmoommCommandPolicy

    const run = async (
        commandName: ParsedMmoommRuntimeCommand['commandName'],
        payload: Record<string, unknown> = {},
        operationId = ids.operation
    ) =>
        executeMmoommPilotSkillsCommand({
            executor,
            context,
            policy,
            command: {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName,
                payload
            } as ParsedMmoommRuntimeCommand,
            payload,
            nowMs: 2_000
        })

    beforeEach(() => {
        jest.clearAllMocks()
        stateRow = null
        const resolveObject = jest.fn(async (codename: string) => objectFor(codename))
        findByField = jest.fn(async (codename: string) => {
            if (codename === 'MmoommPlayerProfile') return profileRow()
            if (codename === 'MmoommPilotSkillCatalog') return catalogRow()
            if (codename === 'MmoommPilotSkillsState') return stateRow
            return null
        })
        insert = jest.fn(async ({ values }: { values: Record<string, unknown> }) => {
            stateRow = makeRow(ids.skillsState, values)
            return stateRow
        })
        update = jest.fn(async ({ values, expectedVersion }: { values: Record<string, unknown>; expectedVersion: number }) => {
            stateRow = makeRow(ids.skillsState, values, expectedVersion + 1)
            return stateRow
        })
        store = {
            resolveObject,
            findByField,
            insert,
            update,
            lockAdvisory: jest.fn(async () => undefined)
        } as unknown as ReturnType<typeof createMmoommDomainStore>
        createDomainStoreMock.mockReturnValue(store)

        transitionPilotSkills = jest.fn(
            ({ state: rawState, operation: rawOperation }: { state: PilotSkillStateFixture; operation: PilotSkillOperationFixture }) => {
                const current = rawState
                const operation = rawOperation
                const revision = current.revision + 1
                let training = current.training
                const skills = current.skills.map((skill) => ({ ...skill }))
                if (operation.type === 'start' && operation.skillCode) {
                    training = {
                        skillCode: operation.skillCode,
                        targetLevel: 1,
                        startedAtMs: operation.nowMs,
                        completesAtMs: operation.nowMs + 60_000
                    }
                } else if (operation.type === 'complete' && training) {
                    const rank = skills.find((skill) => skill.skillCode === training?.skillCode)
                    if (rank) rank.level = training.targetLevel
                    training = null
                } else if (operation.type === 'cancel') {
                    training = null
                }
                const nextState: PilotSkillStateFixture = {
                    ...current,
                    revision,
                    updatedAtMs: operation.nowMs,
                    skills,
                    training,
                    operations: [
                        ...current.operations,
                        {
                            operationId: operation.operationId,
                            requestFingerprint:
                                operation.type === 'start'
                                    ? `start|${operation.expectedRevision}|${operation.skillCode}`
                                    : `${operation.type}|${operation.expectedRevision}`,
                            revision
                        }
                    ]
                }
                return {
                    ok: true,
                    state: nextState,
                    changed: true,
                    replayed: false,
                    hostCommands: [
                        {
                            type: 'compare_and_set_pilot_skills_state',
                            expectedRevision: current.revision,
                            nextState
                        }
                    ]
                }
            }
        )
        const createPilotSkillsState = jest.fn(({ pilotId, nowMs }: { pilotId: string; catalog: unknown; nowMs: number }) => ({
            ok: true,
            value: { ...stateFor(pilotId), updatedAtMs: nowMs }
        }))
        const calculateEffects = jest.fn(({ state: rawState }: { state: PilotSkillStateFixture; catalog: unknown }) => ({
            ok: true,
            value: {
                catalogVersion: 1,
                stateRevision: rawState.revision,
                miningYieldBonusBps: rawState.skills[0].level * 200,
                productionSpeedBonusBps: 0
            }
        }))
        policy = {
            createMmoommOnboardingState: jest.fn(({ ownerUserId }: { ownerUserId: string }) => ({ ownerUserId, revision: 0 })),
            parseMmoommOnboardingState: jest.fn((value: unknown) => ({ success: true, data: value })),
            createMmoommPilotSkillsState: createPilotSkillsState,
            transitionMmoommPilotSkills: transitionPilotSkills,
            calculateMmoommPilotSkillEffects: calculateEffects
        } as unknown as MmoommCommandPolicy
    })

    it('creates an owned state on the first snapshot and returns localized catalog labels without identity fields', async () => {
        const execution = await run('mmoomm.pilot-skills.snapshot')
        const response = execution.response as { result: Record<string, unknown> }
        const result = response.result as { skills: Array<Record<string, unknown>>; revision: number }

        expect(createDomainStoreMock).toHaveBeenCalledWith({
            executor,
            schemaName: context.schemaName,
            workspaceId: context.workspaceId,
            workspacesEnabled: context.workspacesEnabled,
            actorId: context.actorId
        })
        expect(result.revision).toBe(0)
        expect(result.skills[0]).toMatchObject({
            skillCode: 'survey-basics',
            name: { en: 'Survey Basics', ru: 'Основы разведки' },
            level: 0,
            maxLevel: 5
        })
        expect(insert).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommPilotSkillsState',
                values: expect.objectContaining({
                    PlayerProfileId: ids.profile,
                    OwnerUserId: ids.actor,
                    Revision: 0
                })
            })
        )
        expect(JSON.stringify(execution.response)).not.toContain(ids.actor)
        expect(JSON.stringify(execution.response)).not.toContain(ids.profile)
    })

    it('starts training through the trusted policy and persists the locked row with version CAS', async () => {
        stateRow = stateRowFor(stateFor())
        const execution = await run('mmoomm.pilot-skills.training.start', { skillCode: 'survey-basics' })

        expect(transitionPilotSkills).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: {
                    operationId: ids.operation,
                    expectedRevision: 0,
                    nowMs: 2_000,
                    type: 'start',
                    skillCode: 'survey-basics'
                }
            })
        )
        expect(update).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommPilotSkillsState',
                rowId: ids.skillsState,
                expectedVersion: 3,
                values: expect.objectContaining({ Revision: 1, OwnerUserId: ids.actor, PlayerProfileId: ids.profile })
            })
        )
        expect(execution.response).toMatchObject({ result: { kind: 'training-started', revision: 1 } })
    })

    it.each([
        { commandName: 'mmoomm.pilot-skills.training.complete', kind: 'training-completed' },
        { commandName: 'mmoomm.pilot-skills.training.cancel', kind: 'training-cancelled' }
    ] as const)('handles the $commandName transition', async ({ commandName, kind }) => {
        const activeState = stateFor()
        activeState.training = {
            skillCode: 'survey-basics',
            targetLevel: 1,
            startedAtMs: 1_000,
            completesAtMs: 1_500
        }
        stateRow = stateRowFor(activeState)

        const execution = await run(commandName)

        expect(transitionPilotSkills).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: expect.objectContaining({
                    type: commandName.endsWith('.complete') ? 'complete' : 'cancel',
                    expectedRevision: 0
                })
            })
        )
        expect(execution.response).toMatchObject({ result: { kind, revision: 1 } })
        expect(update).toHaveBeenCalledTimes(1)
    })

    it('replays a policy receipt using the revision that originally accepted the operation', async () => {
        const replayState = stateFor()
        replayState.revision = 1
        replayState.updatedAtMs = 2_000
        replayState.training = {
            skillCode: 'survey-basics',
            targetLevel: 1,
            startedAtMs: 2_000,
            completesAtMs: 62_000
        }
        replayState.operations = [
            {
                operationId: ids.operation,
                requestFingerprint: 'start|0|survey-basics',
                revision: 1
            }
        ]
        stateRow = stateRowFor(replayState)
        transitionPilotSkills.mockReturnValue({
            ok: true,
            state: replayState,
            changed: false,
            replayed: true,
            hostCommands: []
        })

        await run('mmoomm.pilot-skills.training.start', { skillCode: 'survey-basics' })

        expect(transitionPilotSkills).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: expect.objectContaining({ expectedRevision: 0 })
            })
        )
        expect(update).not.toHaveBeenCalled()
    })

    it('rejects client supplied actor or profile identity fields before runtime storage access', async () => {
        await expect(
            run('mmoomm.pilot-skills.training.start', {
                skillCode: 'survey-basics',
                actorId: ids.attacker,
                profileId: ids.profile
            })
        ).rejects.toThrow(UpdateFailure)

        expect(createDomainStoreMock).not.toHaveBeenCalled()
    })

    it('fails closed when the state row ownership differs from the authenticated actor', async () => {
        stateRow = stateRowFor(stateFor(), ids.attacker)

        await expect(run('mmoomm.pilot-skills.training.start', { skillCode: 'survey-basics' })).rejects.toThrow(UpdateFailure)

        expect(transitionPilotSkills).not.toHaveBeenCalled()
        expect(update).not.toHaveBeenCalled()
    })

    it('rejects catalog JSON above the bounded storage limit before invoking product policy', async () => {
        findByField.mockImplementation(async (codename: string) => {
            if (codename === 'MmoommPlayerProfile') return profileRow()
            if (codename === 'MmoommPilotSkillCatalog') {
                return makeRow(ids.catalog, {
                    Code: 'starter',
                    CatalogVersion: 1,
                    SkillsJson: 'x'.repeat(32 * 1024 + 1)
                })
            }
            return null
        })

        await expect(run('mmoomm.pilot-skills.snapshot')).rejects.toThrow(UpdateFailure)

        expect(transitionPilotSkills).not.toHaveBeenCalled()
        expect(policy.createMmoommPilotSkillsState).not.toHaveBeenCalled()
        expect(policy.calculateMmoommPilotSkillEffects).not.toHaveBeenCalled()
    })

    it('returns the localized revision conflict when the row version CAS fails', async () => {
        stateRow = stateRowFor(stateFor())
        update.mockRejectedValue(new MmoommDomainStoreError('ROW_CONFLICT'))

        await expect(run('mmoomm.pilot-skills.training.start', { skillCode: 'survey-basics' })).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'REVISION_CONFLICT' }
        })
    })
})
