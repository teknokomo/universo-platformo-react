import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRingoProviderMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRingoProvider1800000000410',
    version: '1800000000410',
    summary: 'Persist shared provider links, conversation participation, and ordered idempotent Ringo messages',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.rel_ringo_provider_links (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    consumer_application_id UUID NOT NULL,
                    provider_application_id UUID NOT NULL,
                    capability VARCHAR(80) NOT NULL,
                    contract_version VARCHAR(32) NOT NULL,
                    consumer_workspace_id UUID,
                    provider_workspace_id UUID,
                    access_state VARCHAR(16) NOT NULL DEFAULT 'active',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    created_by UUID NOT NULL,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_by UUID NOT NULL,
                    CONSTRAINT ringo_provider_links_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_provider_links_consumer_workspace_uuid_v7_ck CHECK (
                        consumer_workspace_id IS NULL OR (
                            substring(consumer_workspace_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(consumer_workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        )
                    ),
                    CONSTRAINT ringo_provider_links_provider_workspace_uuid_v7_ck CHECK (
                        provider_workspace_id IS NULL OR (
                            substring(provider_workspace_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(provider_workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        )
                    ),
                    CONSTRAINT ringo_provider_links_not_self_ck CHECK (consumer_application_id <> provider_application_id),
                    CONSTRAINT ringo_provider_links_state_ck CHECK (access_state IN ('active', 'disabled', 'revoked')),
                    CONSTRAINT ringo_provider_links_consumer_fk FOREIGN KEY (consumer_application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE,
                    CONSTRAINT ringo_provider_links_provider_fk FOREIGN KEY (provider_application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_ringo_conversations (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    provider_application_id UUID NOT NULL,
                    workspace_id UUID,
                    created_by UUID NOT NULL,
                    last_sequence BIGINT NOT NULL DEFAULT 0,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ringo_conversations_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_conversations_workspace_uuid_v7_ck CHECK (
                        workspace_id IS NULL OR (
                            substring(workspace_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        )
                    ),
                    CONSTRAINT ringo_conversations_last_sequence_ck CHECK (last_sequence >= 0),
                    CONSTRAINT ringo_conversations_provider_fk FOREIGN KEY (provider_application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.rel_ringo_conversation_participants (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    conversation_id UUID NOT NULL,
                    user_id UUID NOT NULL,
                    joined_by UUID NOT NULL,
                    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    last_read_sequence BIGINT NOT NULL DEFAULT 0,
                    revoked_by UUID,
                    revoked_at TIMESTAMPTZ,
                    CONSTRAINT ringo_conversation_participants_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_conversation_participants_last_read_sequence_ck CHECK (last_read_sequence >= 0),
                    CONSTRAINT ringo_conversation_participants_revocation_ck CHECK (
                        (revoked_by IS NULL AND revoked_at IS NULL)
                        OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL)
                    ),
                    CONSTRAINT ringo_conversation_participants_conversation_fk FOREIGN KEY (conversation_id)
                        REFERENCES applications.obj_ringo_conversations(id) ON DELETE CASCADE,
                    CONSTRAINT ringo_conversation_participants_conversation_user_uk UNIQUE (conversation_id, user_id)
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_ringo_messages (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    conversation_id UUID NOT NULL,
                    sequence BIGINT NOT NULL,
                    sender_id UUID,
                    message_body TEXT NOT NULL,
                    message_type VARCHAR(16) NOT NULL DEFAULT 'user',
                    system_event JSONB,
                    system_event_key_hash VARCHAR(64),
                    idempotency_key_hash VARCHAR(64) NOT NULL,
                    request_fingerprint VARCHAR(64),
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ringo_messages_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_messages_sequence_ck CHECK (sequence > 0),
                    CONSTRAINT ringo_messages_body_ck CHECK (length(message_body) BETWEEN 0 AND 20000),
                    CONSTRAINT ringo_messages_message_type_ck CHECK (message_type IN ('user', 'system')),
                    CONSTRAINT ringo_messages_system_event_hash_ck CHECK (
                        system_event_key_hash IS NULL OR system_event_key_hash ~ '^[a-f0-9]{64}$'
                    ),
                    CONSTRAINT ringo_messages_idempotency_hash_ck CHECK (idempotency_key_hash ~ '^[a-f0-9]{64}$'),
                    CONSTRAINT ringo_messages_fingerprint_ck CHECK (request_fingerprint IS NULL OR request_fingerprint ~ '^[a-f0-9]{64}$'),
                    CONSTRAINT ringo_messages_conversation_fk FOREIGN KEY (conversation_id)
                        REFERENCES applications.obj_ringo_conversations(id) ON DELETE CASCADE,
                    CONSTRAINT ringo_messages_conversation_sequence_uk UNIQUE (conversation_id, sequence),
                    CONSTRAINT ringo_messages_idempotency_uk UNIQUE (conversation_id, sender_id, idempotency_key_hash)
                )
            `
        },
        {
            sql: `CREATE UNIQUE INDEX IF NOT EXISTS ringo_provider_links_global_scope_uk ON applications.rel_ringo_provider_links (consumer_application_id, provider_application_id, capability, contract_version) WHERE consumer_workspace_id IS NULL`
        },
        {
            sql: `CREATE UNIQUE INDEX IF NOT EXISTS ringo_provider_links_workspace_scope_uk ON applications.rel_ringo_provider_links (consumer_application_id, provider_application_id, capability, contract_version, consumer_workspace_id) WHERE consumer_workspace_id IS NOT NULL`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS ringo_provider_links_consumer_state_idx ON applications.rel_ringo_provider_links (consumer_application_id, access_state, consumer_workspace_id)`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS ringo_provider_links_provider_idx ON applications.rel_ringo_provider_links (provider_application_id, access_state, provider_workspace_id)`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS ringo_conversations_provider_workspace_created_idx ON applications.obj_ringo_conversations (provider_application_id, workspace_id, created_at DESC, id DESC)`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS ringo_conversation_participants_user_idx ON applications.rel_ringo_conversation_participants (user_id, conversation_id)`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS ringo_messages_conversation_sequence_idx ON applications.obj_ringo_messages (conversation_id, sequence DESC)`
        },
        {
            sql: `ALTER TABLE applications.rel_ringo_provider_links ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `ALTER TABLE applications.obj_ringo_conversations ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `ALTER TABLE applications.rel_ringo_conversation_participants ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `ALTER TABLE applications.obj_ringo_messages ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `REVOKE ALL ON TABLE applications.rel_ringo_provider_links, applications.obj_ringo_conversations, applications.rel_ringo_conversation_participants, applications.obj_ringo_messages FROM PUBLIC, anon, authenticated`
        },
        {
            sql: `GRANT ALL ON TABLE applications.rel_ringo_provider_links, applications.obj_ringo_conversations, applications.rel_ringo_conversation_participants, applications.obj_ringo_messages TO service_role`
        }
    ],
    down: [
        {
            sql: `DROP TABLE IF EXISTS applications.obj_ringo_messages`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.rel_ringo_conversation_participants`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.obj_ringo_conversations`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.rel_ringo_provider_links`
        }
    ]
}
