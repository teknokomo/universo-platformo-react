import { createRingoProviderMigrationDefinition } from '../../platform/migrations/1800000000410-CreateRingoProvider.sql'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('Ringo provider platform migration', () => {
    it('registers provider links, conversation participation and ordered idempotent messages', () => {
        const statements = createRingoProviderMigrationDefinition.up.map((step) => step.sql).join('\n')
        const conversationStart = statements.indexOf('CREATE TABLE IF NOT EXISTS applications.obj_ringo_conversations')
        const participantsStart = statements.indexOf('CREATE TABLE IF NOT EXISTS applications.rel_ringo_conversation_participants')
        const conversationSql = statements.slice(conversationStart, participantsStart)

        expect(createRingoProviderMigrationDefinition.version).toBe('1800000000410')
        expect(statements).toContain('applications.rel_ringo_provider_links')
        expect(statements).toContain('applications.obj_ringo_conversations')
        expect(statements).toContain('applications.rel_ringo_conversation_participants')
        expect(statements).toContain('applications.obj_ringo_messages')
        expect(statements).toContain('request_fingerprint VARCHAR(64),')
        expect(statements).toContain('request_fingerprint IS NULL OR request_fingerprint ~')
        expect(statements).toContain('consumer_workspace_id UUID')
        expect(statements).toContain('provider_workspace_id UUID')
        expect(statements).not.toContain(
            'rel_ringo_provider_links (consumer_application_id, provider_application_id, capability, contract_version, workspace_id)'
        )
        expect(conversationSql).toContain('provider_application_id UUID NOT NULL')
        expect(conversationSql).not.toContain('consumer_application_id')
        expect(conversationSql).not.toContain('provider_link_id')
        expect(statements).toContain('joined_by UUID NOT NULL')
        expect(statements).toContain('revoked_by UUID')
        expect(statements).toContain('revoked_at TIMESTAMPTZ')
        expect(statements).toContain('last_read_sequence BIGINT NOT NULL DEFAULT 0')
        expect(statements).toContain('ringo_conversation_participants_last_read_sequence_ck')
        expect(statements).toContain('ringo_conversation_participants_revocation_ck')
        expect(statements).toContain('ringo_conversations_provider_workspace_created_idx')
        expect(statements).toContain('UNIQUE (conversation_id, sender_id, idempotency_key_hash)')
        expect(statements).toContain('ENABLE ROW LEVEL SECURITY')
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (migration) => migration.kind === 'sql' && migration.definition.id === createRingoProviderMigrationDefinition.id
            )
        ).toBe(true)
    })
})
