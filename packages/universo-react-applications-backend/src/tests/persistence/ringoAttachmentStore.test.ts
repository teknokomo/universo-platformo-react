import type { DbExecutor } from '@universo-react/utils'
import { listAuthorizedRingoMessageAttachments } from '../../persistence/ringoAttachmentStore'

describe('Ringo attachment metadata retention', () => {
    it('hides attachments outside the effective provider retention window before cleanup runs', async () => {
        const query = jest.fn().mockResolvedValue([])
        const executor = { query } as unknown as DbExecutor

        await listAuthorizedRingoMessageAttachments(executor, {
            conversationId: '019b0000-0000-7000-8000-000000000001',
            actorId: '550e8400-e29b-41d4-a716-446655440000',
            messageIds: ['019b0000-0000-7000-8000-000000000002']
        })

        const sql = query.mock.calls[0]?.[0] as string
        expect(sql).toContain('message.retention_redacted_at IS NULL')
        expect(sql).toContain('message.created_at >= now() - make_interval')
        expect(sql).toContain('FROM applications.obj_ringo_provider_policies policy')
        expect(sql).toContain('policy.provider_workspace_id IS NOT DISTINCT FROM conversation.workspace_id')
        expect(query.mock.calls[0]?.[1]).toEqual([
            '019b0000-0000-7000-8000-000000000001',
            '550e8400-e29b-41d4-a716-446655440000',
            ['019b0000-0000-7000-8000-000000000002']
        ])
    })
})
