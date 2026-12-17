import type { DbExecutor } from '@universo-react/utils'
import { uuidV7Schema } from '@universo-react/utils'
import {
    consumeRingoReadRequest,
    countRingoMessageUsage,
    DEFAULT_RINGO_PROVIDER_POLICY,
    getRingoProviderPolicy,
    lockRingoProviderPolicy,
    redactExpiredRingoMessages,
    updateRingoProviderPolicy
} from '../../persistence/ringoPolicyStore'

const applicationId = '019b0000-0000-7000-8000-000000000004'
const workspaceId = '019b0000-0000-7000-8000-000000000105'
const actorId = '019b0000-0000-7000-8000-000000000001'

const policy = {
    retentionDays: 30,
    maxMessagesPerMinute: 12,
    maxMessagesPerDay: 400,
    maxMessagesPerConversation: 2500,
    maxMessageCharacters: 8000,
    maxReadsPerMinute: 45
}

describe('Ringo provider policy persistence', () => {
    let query: jest.Mock
    let executor: DbExecutor

    beforeEach(() => {
        query = jest.fn()
        executor = { query } as unknown as DbExecutor
    })

    it('reads policy using a parameterized app/workspace scope', async () => {
        query.mockResolvedValueOnce([policy])

        await expect(getRingoProviderPolicy(executor, applicationId, workspaceId)).resolves.toEqual(policy)

        expect(query.mock.calls[0]?.[0]).toContain('provider_workspace_id IS NOT DISTINCT FROM $2::uuid')
        expect(query.mock.calls[0]?.[1]).toEqual([applicationId, workspaceId])
    })

    it('creates and locks the default policy row with a UUID v7 managed ID', async () => {
        query.mockResolvedValueOnce([]).mockResolvedValueOnce([DEFAULT_RINGO_PROVIDER_POLICY])

        await expect(
            lockRingoProviderPolicy(executor, {
                providerApplicationId: applicationId,
                providerWorkspaceId: null,
                actorId
            })
        ).resolves.toEqual(DEFAULT_RINGO_PROVIDER_POLICY)

        const [insertSql, insertParameters] = query.mock.calls[0] as [string, unknown[]]
        expect(insertSql).toContain('ON CONFLICT DO NOTHING')
        expect(uuidV7Schema.safeParse(insertParameters[0]).success).toBe(true)
        expect(insertParameters).toEqual([
            expect.any(String),
            applicationId,
            null,
            DEFAULT_RINGO_PROVIDER_POLICY.retentionDays,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessagesPerMinute,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessagesPerDay,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessagesPerConversation,
            DEFAULT_RINGO_PROVIDER_POLICY.maxMessageCharacters,
            DEFAULT_RINGO_PROVIDER_POLICY.maxReadsPerMinute,
            actorId
        ])
        expect(query.mock.calls[1]?.[0]).toContain('FOR UPDATE')
    })

    it('updates only the selected application/workspace policy through bind parameters', async () => {
        query.mockResolvedValueOnce([]).mockResolvedValueOnce([DEFAULT_RINGO_PROVIDER_POLICY]).mockResolvedValueOnce([policy])

        await expect(
            updateRingoProviderPolicy(executor, {
                providerApplicationId: applicationId,
                providerWorkspaceId: workspaceId,
                actorId,
                ...policy
            })
        ).resolves.toEqual(policy)

        const [updateSql, updateParameters] = query.mock.calls[2] as [string, unknown[]]
        expect(updateSql).toContain('updated_by = $9')
        expect(updateSql).toContain('provider_workspace_id IS NOT DISTINCT FROM $2::uuid')
        expect(updateParameters).toEqual([applicationId, workspaceId, ...Object.values(policy), actorId])
    })

    it('uses the global-scope unique index when atomically consuming a read request', async () => {
        query.mockResolvedValueOnce([{ requestCount: 1 }])

        await expect(
            consumeRingoReadRequest(executor, {
                providerApplicationId: applicationId,
                providerWorkspaceId: null,
                actorId,
                maxReadsPerMinute: 45
            })
        ).resolves.toBe(true)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('ON CONFLICT (provider_application_id, actor_id, window_started_at)')
        expect(sql).toContain('WHERE ringo_bucket.request_count < $4')
        expect(uuidV7Schema.safeParse(parameters[0]).success).toBe(true)
        expect(parameters.slice(1)).toEqual([applicationId, actorId, 45])
    })

    it('uses the workspace-scope unique index and denies an exhausted read window', async () => {
        query.mockResolvedValueOnce([])

        await expect(
            consumeRingoReadRequest(executor, {
                providerApplicationId: applicationId,
                providerWorkspaceId: workspaceId,
                actorId,
                maxReadsPerMinute: 1
            })
        ).resolves.toBe(false)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('ON CONFLICT (provider_application_id, provider_workspace_id, actor_id, window_started_at)')
        expect(sql).toContain('WHERE ringo_bucket.request_count < $5')
        expect(parameters.slice(1)).toEqual([applicationId, workspaceId, actorId, 1])
    })

    it('counts retained user and conversation messages with bound scope values', async () => {
        query.mockResolvedValueOnce([{ messagesLastMinute: '2', messagesToday: '9', messagesInConversation: '15' }])

        await expect(
            countRingoMessageUsage(executor, {
                providerApplicationId: applicationId,
                providerWorkspaceId: workspaceId,
                actorId,
                conversationId: '019b0000-0000-7000-8000-000000000106',
                retentionDays: 30
            })
        ).resolves.toEqual({ messagesLastMinute: '2', messagesToday: '9', messagesInConversation: '15' })

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('message.sender_id = $3')
        expect(sql).toContain('conversation_message.conversation_id = $4')
        expect(sql).toContain('make_interval(days => $5::int)')
        expect(parameters).toEqual([applicationId, workspaceId, actorId, '019b0000-0000-7000-8000-000000000106', 30])
    })

    it('redacts expired text in bounded skip-locked batches', async () => {
        query.mockResolvedValueOnce([{ redactedCount: 8 }])

        await expect(redactExpiredRingoMessages(executor, 100)).resolves.toBe(8)

        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain("SET message_body = '[expired]'")
        expect(sql).toContain('request_fingerprint = NULL')
        expect(sql).toContain('deleted_attachments AS')
        expect(sql).toContain('DELETE FROM applications.obj_ringo_attachments attachment')
        expect(sql).toContain('WHERE attachment.message_id = expired.id')
        expect(sql).toContain('FOR UPDATE OF message SKIP LOCKED')
        expect(sql).toContain('COALESCE(policy.retention_days, $2::int)')
        expect(parameters).toEqual([100, DEFAULT_RINGO_PROVIDER_POLICY.retentionDays])
    })
})
