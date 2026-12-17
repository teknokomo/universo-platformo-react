import { executeMmoommMissionCommand, missionPayloadSchemas } from '../../services/runtimeMmoommMissionCommandService'
import type { DbExecutor } from '@universo-react/utils'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import { OBJECTS } from '../../services/runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'

const createEventExecutor = (): DbExecutor => {
    const executor: DbExecutor = {
        query: async <T = unknown>() => [] as T[],
        transaction: async <T>(callback: (transaction: DbExecutor) => Promise<T>) => callback(executor),
        isReleased: () => false
    }
    return executor
}

describe('MMOOMM mission command payloads', () => {
    it('accepts only server-selected mission actions and codes', () => {
        expect(missionPayloadSchemas['mmoomm.mission.list'].safeParse({}).success).toBe(true)
        expect(missionPayloadSchemas['mmoomm.mission.refresh'].safeParse({ missionCode: 'visit-frontier' }).success).toBe(true)
        expect(missionPayloadSchemas['mmoomm.mission.accept'].safeParse({ missionCode: 'visit-frontier' }).success).toBe(true)
        expect(
            missionPayloadSchemas['mmoomm.mission.decline'].safeParse({ missionCode: 'visit-frontier', expectedRevision: 0 }).success
        ).toBe(true)
        expect(missionPayloadSchemas['mmoomm.mission.claim'].safeParse({ missionCode: 'visit-frontier' }).success).toBe(true)
        expect(
            missionPayloadSchemas['mmoomm.mission.abandon'].safeParse({ missionCode: 'visit-frontier', expectedRevision: 3 }).success
        ).toBe(true)
        expect(missionPayloadSchemas['mmoomm.mission.refresh'].safeParse({}).success).toBe(false)
        for (const payload of [
            { missionCode: 'visit-frontier' },
            { missionCode: 'visit-frontier', expectedRevision: -1 },
            { missionCode: 'visit-frontier', expectedRevision: 1.5 },
            { missionCode: 'visit-frontier', expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
            { missionCode: 'visit-frontier', expectedRevision: 0, actorId: 'attacker' }
        ]) {
            expect(missionPayloadSchemas['mmoomm.mission.decline'].safeParse(payload).success).toBe(false)
            expect(missionPayloadSchemas['mmoomm.mission.abandon'].safeParse(payload).success).toBe(false)
        }
    })

    it('rejects client supplied progress, identity, and reward values', () => {
        for (const payload of [
            { missionCode: 'visit-frontier', ownerUserId: 'attacker' },
            { missionCode: 'visit-frontier', current: 1 },
            { missionCode: 'visit-frontier', rewardCredits: 1_000_000 },
            { missionCode: 'visit-frontier', progress: { current: 1, target: 1 } }
        ]) {
            expect(missionPayloadSchemas['mmoomm.mission.claim'].safeParse(payload).success).toBe(false)
        }
        expect(missionPayloadSchemas['mmoomm.mission.list'].safeParse({ actorId: 'attacker' }).success).toBe(false)
    })

    it.each([
        { action: 'decline' as const, initialStatus: 'available', rowRevision: 0, expectedRevision: 0, finalStatus: 'declined' },
        { action: 'abandon' as const, initialStatus: 'accepted', rowRevision: 2, expectedRevision: 2, finalStatus: 'abandoned' },
        {
            action: 'decline' as const,
            initialStatus: 'available',
            rowRevision: 1,
            expectedRevision: 0,
            finalStatus: 'declined',
            stale: true
        }
    ])(
        'handles $action with strict domain revision checks and mission journal persistence',
        async ({ action, initialStatus, rowRevision, expectedRevision, finalStatus, stale }) => {
            const actorId = '018f0000-0000-7000-8000-000000000201'
            const applicationId = '018f0000-0000-7000-8000-000000000202'
            const missionId = '018f0000-0000-7000-8000-000000000203'
            const playerMissionId = '018f0000-0000-7000-8000-000000000204'
            const operationId = '018f0000-0000-7000-8000-000000000205'
            const nowMs = 1_800_000_000_000
            const fieldTypes = new Map<string, { dataType: string }>([
                ...['Code', 'TitleEn', 'TitleRu', 'DescriptionEn', 'DescriptionRu', 'ObjectivesJson', 'RewardsJson'].map(
                    (field) => [field, { dataType: 'STRING' }] as const
                ),
                ['WorldId', { dataType: 'REF' }],
                ['SortOrder', { dataType: 'NUMBER' }],
                ['OwnerUserId', { dataType: 'STRING' }],
                ['MissionCatalogId', { dataType: 'REF' }],
                ['Status', { dataType: 'STRING' }],
                ['ProgressJson', { dataType: 'STRING' }],
                ['Revision', { dataType: 'NUMBER' }],
                ['AcceptedAtMs', { dataType: 'NUMBER' }],
                ['CompletedAtMs', { dataType: 'NUMBER' }],
                ['ClaimedAtMs', { dataType: 'NUMBER' }],
                ['EventType', { dataType: 'STRING' }],
                ['MessageEn', { dataType: 'STRING' }],
                ['MessageRu', { dataType: 'STRING' }],
                ['MetadataJson', { dataType: 'STRING' }],
                ['OccurredAtMs', { dataType: 'NUMBER' }]
            ])
            const catalogRow = {
                id: missionId,
                version: 1,
                fields: {
                    Code: 'visit-frontier',
                    TitleEn: 'Visit the frontier',
                    TitleRu: 'Посетить рубеж',
                    DescriptionEn: 'Visit the frontier system.',
                    DescriptionRu: 'Посетите пограничную систему.',
                    WorldId: '018f0000-0000-7000-8000-000000000206',
                    ObjectivesJson: JSON.stringify([{ id: 'visit-frontier', type: 'visit-world', worldCode: 'FRONTIER', target: 1 }]),
                    RewardsJson: JSON.stringify({ credits: 100 }),
                    SortOrder: 0
                }
            }
            let playerRow = {
                id: playerMissionId,
                version: 1,
                fields: {
                    OwnerUserId: actorId,
                    MissionCatalogId: missionId,
                    Status: initialStatus,
                    ProgressJson: JSON.stringify({ current: 0, target: 1 }),
                    Revision: rowRevision,
                    ...(initialStatus === 'accepted' ? { AcceptedAtMs: nowMs - 1_000 } : {})
                } as Record<string, unknown>
            }
            const journalRows: Array<{ id: string; version: number; fields: Record<string, unknown> }> = []
            const updates: Array<{ values: Record<string, unknown>; expectedVersion: number }> = []
            const store = {
                resolveObject: async (codename: string) => ({ id: missionId, codename, tableName: codename, fields: fieldTypes }),
                lockAdvisory: async () => undefined,
                list: async () => [catalogRow],
                listByField: async ({ codename }: { codename: string }) => (codename === OBJECTS.playerMission ? [playerRow] : journalRows),
                findByField: async () => null,
                update: async ({ values, expectedVersion }: { values: Record<string, unknown>; expectedVersion: number }) => {
                    updates.push({ values, expectedVersion })
                    playerRow = { ...playerRow, version: playerRow.version + 1, fields: { ...playerRow.fields, ...values } }
                    return playerRow
                },
                insert: async ({ values }: { values: Record<string, unknown> }) => {
                    const entry = { id: '018f0000-0000-7000-8000-000000000207', version: 1, fields: values }
                    journalRows.push(entry)
                    return entry
                }
            } as never
            const context: MmoommRuntimeCommandContext = {
                applicationId,
                schemaName: 'app_runtime',
                actorId,
                workspaceId: null,
                workspacesEnabled: false,
                runtimeScopeId: applicationId
            }
            let policyCalled = false
            const policy = {
                transitionMmoommMissionProgression: (_definition: unknown, state: unknown, command: unknown) => {
                    policyCalled = true
                    expect(state).toMatchObject({ status: initialStatus, revision: 0, subjectUserId: actorId })
                    expect(command).toMatchObject({ type: action, expectedRevision: 0, operationId })
                    return { ok: true, changed: true, replayed: false, state: { status: finalStatus, revision: 1 } }
                }
            } as unknown as MmoommCommandPolicy

            const execution = executeMmoommMissionCommand({
                store,
                context,
                executor: {} as never,
                policy,
                commandName: `mmoomm.mission.${action}` as 'mmoomm.mission.decline' | 'mmoomm.mission.abandon',
                operationId,
                payload: { missionCode: 'visit-frontier', expectedRevision },
                nowMs
            })

            if (stale) {
                await expect(execution).rejects.toBeDefined()
                expect(policyCalled).toBe(false)
                expect(updates).toHaveLength(0)
                expect(journalRows).toHaveLength(0)
                return
            }

            const result = await execution

            expect(result.response).toMatchObject({
                operationId,
                result: {
                    mission: { status: finalStatus, revision: expectedRevision + 1 },
                    [action === 'decline' ? 'declined' : 'abandoned']: true
                }
            })
            expect(updates).toEqual([
                { expectedVersion: 1, values: expect.objectContaining({ Status: finalStatus, Revision: expectedRevision + 1 }) }
            ])
            expect(journalRows[0]?.fields).toMatchObject({
                OwnerUserId: actorId,
                MissionCatalogId: missionId,
                EventType: finalStatus,
                MessageEn: action === 'decline' ? 'Mission declined' : 'Mission abandoned',
                MessageRu: action === 'decline' ? 'Миссия отклонена' : 'Миссия заброшена',
                OccurredAtMs: nowMs
            })
        }
    )

    it.each([
        { catalogRecipeId: 'smelt-ore', stepRecipeId: 'smelt-ore', expectedStatus: 'completed', expectedProgress: 2 },
        { catalogRecipeId: 'craft-module', stepRecipeId: 'smelt-ore', expectedStatus: 'accepted', expectedProgress: 0 }
    ])(
        'counts completed batches only after resolving mission recipeCode against the production catalog ($catalogRecipeId)',
        async ({ catalogRecipeId, stepRecipeId, expectedStatus, expectedProgress }) => {
            const actorId = '018f0000-0000-7000-8000-000000000301'
            const applicationId = '018f0000-0000-7000-8000-000000000302'
            const missionId = '018f0000-0000-7000-8000-000000000303'
            const playerMissionId = '018f0000-0000-7000-8000-000000000304'
            const operationId = '018f0000-0000-7000-8000-000000000305'
            const facilityId = '018f0000-0000-7000-8000-000000000306'
            const worldId = '018f0000-0000-7000-8000-000000000307'
            const productionStateId = '018f0000-0000-7000-8000-000000000308'
            const jobId = '018f0000-0000-7000-8000-000000000309'
            const nowMs = 1_800_000_000_000
            const fieldTypes = new Map<string, { dataType: string }>([
                ...['Code', 'TitleEn', 'TitleRu', 'DescriptionEn', 'DescriptionRu', 'ObjectivesJson', 'RewardsJson'].map(
                    (field) => [field, { dataType: 'STRING' }] as const
                ),
                ['WorldId', { dataType: 'REF' }],
                ['SortOrder', { dataType: 'NUMBER' }],
                ['OwnerUserId', { dataType: 'STRING' }],
                ['MissionCatalogId', { dataType: 'REF' }],
                ['Status', { dataType: 'STRING' }],
                ['ProgressJson', { dataType: 'STRING' }],
                ['Revision', { dataType: 'NUMBER' }],
                ['AcceptedAtMs', { dataType: 'NUMBER' }],
                ['CompletedAtMs', { dataType: 'NUMBER' }],
                ['ClaimedAtMs', { dataType: 'NUMBER' }],
                ['EventType', { dataType: 'STRING' }],
                ['MessageEn', { dataType: 'STRING' }],
                ['MessageRu', { dataType: 'STRING' }],
                ['MetadataJson', { dataType: 'STRING' }],
                ['OccurredAtMs', { dataType: 'NUMBER' }]
            ])
            const catalogRow = {
                id: missionId,
                version: 1,
                fields: {
                    Code: 'smelt-alloy',
                    TitleEn: 'A Working Supply Line',
                    TitleRu: 'Рабочая цепочка поставок',
                    DescriptionEn: 'Complete one smelting batch.',
                    DescriptionRu: 'Завершите одну плавильную партию.',
                    WorldId: worldId,
                    ObjectivesJson: JSON.stringify([{ id: 'smelt-alloy', type: 'complete-recipe', recipeCode: 'smelt-ore', target: 2 }]),
                    RewardsJson: JSON.stringify({ credits: 100 }),
                    SortOrder: 0
                }
            }
            let playerRow = {
                id: playerMissionId,
                version: 1,
                fields: {
                    OwnerUserId: actorId,
                    MissionCatalogId: missionId,
                    Status: 'accepted',
                    ProgressJson: JSON.stringify({ current: 0, target: 2 }),
                    Revision: 0,
                    AcceptedAtMs: nowMs - 1_000
                } as Record<string, unknown>
            }
            const productionStateRow = {
                id: productionStateId,
                version: 1,
                fields: {
                    StateJson: JSON.stringify({
                        ownerUserId: actorId,
                        facilityId,
                        worldId,
                        revision: 1,
                        recipes: [{ recipeId: catalogRecipeId }],
                        jobs: [
                            {
                                jobId,
                                ownerUserId: actorId,
                                facilityId,
                                worldId,
                                status: 'completed',
                                plan: { steps: [{ recipeId: stepRecipeId, batches: 2 }] }
                            }
                        ]
                    })
                }
            }
            const updates: Array<{ values: Record<string, unknown>; expectedVersion: number }> = []
            const store = {
                resolveObject: async (codename: string) => ({ id: missionId, codename, tableName: codename, fields: fieldTypes }),
                lockAdvisory: async () => undefined,
                list: async () => [catalogRow],
                listByField: async () => [playerRow],
                findByField: async (codename: string) => (codename === OBJECTS.productionState ? productionStateRow : null),
                update: async ({ values, expectedVersion }: { values: Record<string, unknown>; expectedVersion: number }) => {
                    updates.push({ values, expectedVersion })
                    playerRow = { ...playerRow, version: playerRow.version + 1, fields: { ...playerRow.fields, ...values } }
                    return playerRow
                },
                insert: jest.fn()
            } as never
            const context: MmoommRuntimeCommandContext = {
                applicationId,
                schemaName: 'app_runtime',
                actorId,
                workspaceId: null,
                workspacesEnabled: false,
                runtimeScopeId: applicationId
            }

            const execution = await executeMmoommMissionCommand({
                store,
                context,
                executor: createEventExecutor(),
                policy: {} as MmoommCommandPolicy,
                commandName: 'mmoomm.mission.refresh',
                operationId,
                payload: { missionCode: 'smelt-alloy' },
                nowMs
            })

            expect(execution.response.result).toMatchObject({
                mission: { status: expectedStatus, progress: { current: expectedProgress, target: 2 } }
            })
            expect(updates).toHaveLength(expectedStatus === 'completed' ? 1 : 0)
        }
    )
})
