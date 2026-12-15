import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRingoPolicyAndRetentionMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRingoPolicyAndRetention1800000000450',
    version: '1800000000450',
    summary: 'Configure Ringo message retention and provider-scoped message quotas',
    up: [
        {
            sql: `
                ALTER TABLE applications.obj_ringo_messages
                    ADD COLUMN IF NOT EXISTS retention_redacted_at TIMESTAMPTZ
            `
        },
        {
            sql: `
                ALTER TABLE applications.obj_ringo_messages
                    DROP CONSTRAINT IF EXISTS ringo_messages_body_ck,
                    ADD CONSTRAINT ringo_messages_content_type_ck CHECK (
                        (
                            message_type = 'user'
                            AND sender_id IS NOT NULL
                            AND system_event IS NULL
                            AND (
                                (length(message_body) BETWEEN 1 AND 20000 AND retention_redacted_at IS NULL)
                                OR (message_body = '[expired]' AND retention_redacted_at IS NOT NULL)
                            )
                        )
                        OR (
                            message_type = 'system'
                            AND sender_id IS NULL
                            AND (
                                (message_body = '' AND system_event IS NOT NULL AND retention_redacted_at IS NULL)
                                OR (message_body = '[expired]' AND system_event IS NULL AND retention_redacted_at IS NOT NULL)
                            )
                        )
                    )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_ringo_provider_policies (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    provider_application_id UUID NOT NULL,
                    provider_workspace_id UUID,
                    retention_days INTEGER NOT NULL DEFAULT 90,
                    max_messages_per_minute INTEGER NOT NULL DEFAULT 20,
                    max_messages_per_day INTEGER NOT NULL DEFAULT 1000,
                    max_messages_per_conversation INTEGER NOT NULL DEFAULT 5000,
                    max_message_characters INTEGER NOT NULL DEFAULT 20000,
                    max_reads_per_minute INTEGER NOT NULL DEFAULT 60,
                    created_by UUID NOT NULL,
                    updated_by UUID NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ringo_provider_policies_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_provider_policies_workspace_uuid_v7_ck CHECK (
                        provider_workspace_id IS NULL OR (
                            substring(provider_workspace_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(provider_workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        )
                    ),
                    CONSTRAINT ringo_provider_policies_retention_days_ck CHECK (retention_days BETWEEN 1 AND 3650),
                    CONSTRAINT ringo_provider_policies_messages_per_minute_ck CHECK (max_messages_per_minute BETWEEN 1 AND 600),
                    CONSTRAINT ringo_provider_policies_messages_per_day_ck CHECK (max_messages_per_day BETWEEN 1 AND 100000),
                    CONSTRAINT ringo_provider_policies_messages_per_conversation_ck CHECK (
                        max_messages_per_conversation BETWEEN 1 AND 100000
                    ),
                    CONSTRAINT ringo_provider_policies_message_characters_ck CHECK (max_message_characters BETWEEN 1 AND 20000),
                    CONSTRAINT ringo_provider_policies_reads_per_minute_ck CHECK (max_reads_per_minute BETWEEN 1 AND 1200),
                    CONSTRAINT ringo_provider_policies_application_fk FOREIGN KEY (provider_application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_ringo_read_buckets (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    provider_application_id UUID NOT NULL,
                    provider_workspace_id UUID,
                    actor_id UUID NOT NULL,
                    window_started_at TIMESTAMPTZ NOT NULL,
                    request_count INTEGER NOT NULL DEFAULT 1,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ringo_read_buckets_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_read_buckets_workspace_uuid_v7_ck CHECK (
                        provider_workspace_id IS NULL OR (
                            substring(provider_workspace_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(provider_workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        )
                    ),
                    CONSTRAINT ringo_read_buckets_request_count_ck CHECK (request_count BETWEEN 1 AND 1200),
                    CONSTRAINT ringo_read_buckets_application_fk FOREIGN KEY (provider_application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_ringo_attachments (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    message_id UUID NOT NULL,
                    file_name VARCHAR(180) NOT NULL,
                    media_type VARCHAR(64) NOT NULL,
                    byte_size INTEGER NOT NULL,
                    sha256 VARCHAR(64) NOT NULL,
                    content_bytes BYTEA NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ringo_attachments_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_attachments_file_name_ck CHECK (length(btrim(file_name)) BETWEEN 1 AND 180),
                    CONSTRAINT ringo_attachments_media_type_ck CHECK (
                        media_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain')
                    ),
                    CONSTRAINT ringo_attachments_byte_size_ck CHECK (
                        byte_size BETWEEN 1 AND 5242880 AND octet_length(content_bytes) = byte_size
                    ),
                    CONSTRAINT ringo_attachments_sha256_ck CHECK (sha256 ~ '^[a-f0-9]{64}$'),
                    CONSTRAINT ringo_attachments_message_fk FOREIGN KEY (message_id)
                        REFERENCES applications.obj_ringo_messages(id) ON DELETE CASCADE,
                    CONSTRAINT ringo_attachments_message_uk UNIQUE (message_id)
                )
            `
        },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_messages_system_event_key_uk
                ON applications.obj_ringo_messages (conversation_id, system_event_key_hash)
                WHERE system_event_key_hash IS NOT NULL
            `
        },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_provider_policies_global_scope_uk
                ON applications.obj_ringo_provider_policies (provider_application_id)
                WHERE provider_workspace_id IS NULL
            `
        },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_provider_policies_workspace_scope_uk
                ON applications.obj_ringo_provider_policies (provider_application_id, provider_workspace_id)
                WHERE provider_workspace_id IS NOT NULL
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS ringo_messages_retention_idx
                ON applications.obj_ringo_messages (created_at, id)
                WHERE retention_redacted_at IS NULL
            `
        },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_read_buckets_global_scope_uk
                ON applications.obj_ringo_read_buckets (provider_application_id, actor_id, window_started_at)
                WHERE provider_workspace_id IS NULL
            `
        },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_read_buckets_workspace_scope_uk
                ON applications.obj_ringo_read_buckets (provider_application_id, provider_workspace_id, actor_id, window_started_at)
                WHERE provider_workspace_id IS NOT NULL
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS ringo_read_buckets_cleanup_idx
                ON applications.obj_ringo_read_buckets (window_started_at, id)
            `
        },
        { sql: `ALTER TABLE applications.obj_ringo_provider_policies ENABLE ROW LEVEL SECURITY` },
        { sql: `ALTER TABLE applications.obj_ringo_read_buckets ENABLE ROW LEVEL SECURITY` },
        { sql: `ALTER TABLE applications.obj_ringo_attachments ENABLE ROW LEVEL SECURITY` },
        {
            sql: `REVOKE ALL ON TABLE applications.obj_ringo_provider_policies FROM PUBLIC, anon, authenticated`
        },
        {
            sql: `REVOKE ALL ON TABLE applications.obj_ringo_read_buckets FROM PUBLIC, anon, authenticated`
        },
        {
            sql: `REVOKE ALL ON TABLE applications.obj_ringo_attachments FROM PUBLIC, anon, authenticated`
        },
        {
            sql: `GRANT ALL ON TABLE applications.obj_ringo_provider_policies TO service_role`
        },
        {
            sql: `GRANT ALL ON TABLE applications.obj_ringo_read_buckets TO service_role`
        },
        {
            sql: `GRANT ALL ON TABLE applications.obj_ringo_attachments TO service_role`
        }
    ],
    down: [
        { sql: `DROP INDEX IF EXISTS applications.ringo_messages_system_event_key_uk` },
        { sql: `DROP TABLE IF EXISTS applications.obj_ringo_attachments` },
        { sql: `DROP TABLE IF EXISTS applications.obj_ringo_read_buckets` },
        { sql: `DROP TABLE IF EXISTS applications.obj_ringo_provider_policies` },
        { sql: `ALTER TABLE applications.obj_ringo_messages DROP CONSTRAINT IF EXISTS ringo_messages_content_type_ck` },
        {
            sql: `ALTER TABLE applications.obj_ringo_messages ADD CONSTRAINT ringo_messages_body_ck CHECK (length(message_body) BETWEEN 0 AND 20000)`
        },
        { sql: `DROP INDEX IF EXISTS applications.ringo_messages_retention_idx` },
        { sql: `ALTER TABLE applications.obj_ringo_messages DROP COLUMN IF EXISTS retention_redacted_at` }
    ]
}
