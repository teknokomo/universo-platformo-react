import type { DbExecutor } from '@universo-react/utils'
import {
    createRuntimeMmoommExplorationStore,
    type RuntimeMmoommExplorationDiscoveryInput,
    type RuntimeMmoommExplorationScope
} from '../../persistence/runtimeMmoommExplorationStore'

const ids = {
    application: '019b0000-0000-7000-8000-000000000001',
    actor: '019b0000-0000-7000-8000-000000000002',
    workspace: '019b0000-0000-7000-8000-000000000003',
    operation: '019b0000-0000-7000-8000-000000000004',
    journalRow: '019b0000-0000-7000-8000-000000000005'
} as const

const scope: RuntimeMmoommExplorationScope = {
    applicationId: ids.application,
    actorId: ids.actor,
    workspaceId: ids.workspace
}

const discovery: RuntimeMmoommExplorationDiscoveryInput = {
    ...scope,
    operationId: ids.operation,
    worldCode: 'SOL',
    siteCode: 'sol-uncharted-relay',
    nameEn: 'Uncharted relay',
    nameRu: 'Неизвестный ретранслятор',
    rewardExperience: 100,
    occurredAtMs: 4_000
}

const createExecutor = (runQuery: (sql: string, parameters?: unknown[]) => Promise<unknown[]>) => {
    const query = jest.fn(runQuery)
    let executor: DbExecutor
    executor = {
        query: async <T>(sql: string, parameters?: unknown[]) => (await query(sql, parameters)) as T[],
        transaction: jest.fn(async <T>(callback: (transactionExecutor: DbExecutor) => Promise<T>) => callback(executor)),
        isReleased: () => false
    }
    return { executor, query }
}

describe('runtime MMOOMM exploration store', () => {
    it('atomically consumes an attempt in application, actor, and workspace scope', async () => {
        const { executor, query } = createExecutor(async (sql) => (sql.includes('INSERT INTO') ? [{ nextAllowedAtMs: '7000' }] : []))

        await expect(createRuntimeMmoommExplorationStore(executor).consumeScanAttempt(scope, 4_000, 3_000)).resolves.toEqual({
            allowed: true
        })

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('applications')
        expect(sql).toContain('obj_runtime_mmoomm_exploration_scan_limits')
        expect(sql).toContain('ON CONFLICT (application_id, actor_id, workspace_scope) DO UPDATE')
        expect(sql).toContain('WHERE scan_limit.next_allowed_at_ms <= $4::bigint')
        expect(parameters).toEqual([ids.application, ids.actor, ids.workspace, 4_000, 3_000])
        expect(executor.transaction).not.toHaveBeenCalled()
    })

    it('returns the persisted cooldown when an attempt is still rate limited', async () => {
        const { executor, query } = createExecutor(async (sql) => (sql.startsWith('INSERT INTO') ? [] : [{ nextAllowedAtMs: '5500' }]))

        await expect(createRuntimeMmoommExplorationStore(executor).consumeScanAttempt(scope, 4_000, 3_000)).resolves.toEqual({
            allowed: false,
            retryAfterMs: 1_500
        })
        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls[1]?.[1]).toEqual([ids.application, ids.actor, ids.workspace])
    })

    it('persists a first discovery and its reward with parameterized SQL', async () => {
        const { executor, query } = createExecutor(async () => [{ id: ids.journalRow }])

        await expect(createRuntimeMmoommExplorationStore(executor).recordDiscovery(discovery)).resolves.toBe(true)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('applications')
        expect(sql).toContain('obj_runtime_mmoomm_exploration_journal')
        expect(sql).toContain('ON CONFLICT DO NOTHING')
        expect(sql).toContain('RETURNING id::text AS id')
        expect(sql).not.toContain(discovery.siteCode)
        expect(parameters).toEqual([
            ids.application,
            ids.actor,
            ids.workspace,
            ids.operation,
            'SOL',
            'sol-uncharted-relay',
            'Uncharted relay',
            'Неизвестный ретранслятор',
            100,
            4_000
        ])
    })

    it('treats an existing discovery as already rewarded', async () => {
        const { executor } = createExecutor(async () => [])

        await expect(
            createRuntimeMmoommExplorationStore(executor).recordDiscovery({
                ...discovery,
                operationId: '019b0000-0000-7000-8000-000000000006'
            })
        ).resolves.toBe(false)
    })

    it('lists only localized journal values for the requesting actor and scope', async () => {
        const { executor, query } = createExecutor(async () => [
            { nameEn: 'Uncharted relay', nameRu: 'Неизвестный ретранслятор', rewardExperience: 100, occurredAtMs: '4000' }
        ])

        await expect(createRuntimeMmoommExplorationStore(executor).listDiscoveries(scope, 25)).resolves.toEqual([
            {
                name: { en: 'Uncharted relay', ru: 'Неизвестный ретранслятор' },
                rewardExperience: 100,
                occurredAtMs: 4_000
            }
        ])
        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('WHERE application_id = $1::uuid')
        expect(sql).toContain('AND actor_id = $2::uuid')
        expect(sql).toContain('AND workspace_scope = $3')
        expect(sql).not.toContain('site_code')
        expect(sql).not.toContain('world_code')
        expect(parameters).toEqual([ids.application, ids.actor, ids.workspace, 25])
    })
})
