import type { DbExecutor } from '@universo-react/utils'
import { decodeMmoommActivityCursor, mmoommActivityCommandNames } from '../../services/runtimeMmoommActivity'
import { createRuntimeMmoommActivityStore, MMOOMM_ACTIVITY_PAGE_SIZE } from '../../persistence/runtimeMmoommActivityStore'

const APPLICATION_ID = '019b0000-0000-7000-8000-000000000001'
const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001'
const WORKSPACE_ID = '019b0000-0000-7000-8000-000000000003'

const receiptRows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
        commandName: 'mmoomm.mission.accept',
        completedAt: `2026-12-05T14:00:${String(index).padStart(2, '0')}.123456Z`,
        operationId: `019b0000-0000-7000-8000-${String(index + 10).padStart(12, '0')}`
    }))

describe('runtime MMOOMM activity store', () => {
    it('queries only completed allowlisted receipts inside the exact app, actor and workspace scope', async () => {
        const rows = receiptRows(1)
        const query = jest.fn(async () => rows)
        const executor = { query } as unknown as DbExecutor

        const page = await createRuntimeMmoommActivityStore(executor).listPage({
            scope: { applicationId: APPLICATION_ID, actorId: ACTOR_ID, workspaceId: WORKSPACE_ID },
            filter: 'missions',
            cursor: null
        })

        const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
        expect(sql).toContain('application_id = $1::uuid')
        expect(sql).toContain('actor_id = $2::uuid')
        expect(sql).toContain('workspace_id IS NOT DISTINCT FROM $3::uuid')
        expect(sql).toContain("status = 'completed'")
        expect(sql).toContain('ORDER BY completed_at DESC, operation_id DESC')
        expect(sql).not.toContain('SELECT result')
        expect(params.slice(0, 3)).toEqual([APPLICATION_ID, ACTOR_ID, WORKSPACE_ID])
        expect(params[3]).toEqual(mmoommActivityCommandNames('missions'))
        expect(page.items).toHaveLength(1)
        expect(page.nextCursor).toBeNull()
    })

    it('uses stable timestamp plus UUIDv7 keyset cursors and caps every page', async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce(receiptRows(MMOOMM_ACTIVITY_PAGE_SIZE + 1))
            .mockResolvedValueOnce([])
        const executor = { query } as unknown as DbExecutor
        const store = createRuntimeMmoommActivityStore(executor)
        const scope = { applicationId: APPLICATION_ID, actorId: ACTOR_ID, workspaceId: null }

        const firstPage = await store.listPage({ scope, filter: 'missions', cursor: null })
        expect(firstPage.items).toHaveLength(MMOOMM_ACTIVITY_PAGE_SIZE)
        expect(firstPage.nextCursor).not.toBeNull()
        const cursor = decodeMmoommActivityCursor(firstPage.nextCursor!, 'missions')

        await store.listPage({ scope, filter: 'missions', cursor })

        const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]]
        expect(sql).toContain('(completed_at, operation_id) < ($5::timestamptz, $6::uuid)')
        expect(sql).toContain('ORDER BY completed_at DESC, operation_id DESC')
        expect(params.slice(0, 3)).toEqual([APPLICATION_ID, ACTOR_ID, null])
        expect(params[4]).toBe(cursor.completedAt)
        expect(params[5]).toBe(cursor.operationId)
        expect(params[6]).toBe(MMOOMM_ACTIVITY_PAGE_SIZE + 1)
    })
})
