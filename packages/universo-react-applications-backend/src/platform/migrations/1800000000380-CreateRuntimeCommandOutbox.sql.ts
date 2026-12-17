import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

/**
 * Phase 6+ commits durable game mutations in Platformo and then applies the
 * result to a realtime room. This host-owned table closes that delivery gap
 * without giving product policy a database executor or changing template
 * versions.
 */
export const createRuntimeCommandOutboxMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRuntimeCommandOutbox1800000000380',
    version: '1800000000380',
    summary: 'Create the host-owned outbox required for Phase 6+ durable command delivery',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_command_outbox (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    operation_id UUID NOT NULL,
                    application_id UUID NOT NULL,
                    workspace_id UUID,
                    aggregate_type VARCHAR(64) NOT NULL,
                    aggregate_id VARCHAR(128) NOT NULL,
                    event_type VARCHAR(128) NOT NULL,
                    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
                    status VARCHAR(16) NOT NULL DEFAULT 'pending',
                    attempt_count INTEGER NOT NULL DEFAULT 0,
                    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    lease_token UUID,
                    lease_expires_at TIMESTAMPTZ,
                    last_error_code VARCHAR(64),
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    delivered_at TIMESTAMPTZ,
                    _upl_created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    _upl_created_by UUID,
                    _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    _upl_updated_by UUID,
                    _upl_version INTEGER NOT NULL DEFAULT 1,
                    _upl_archived BOOLEAN NOT NULL DEFAULT false,
                    _upl_archived_at TIMESTAMPTZ,
                    _upl_archived_by UUID,
                    _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                    _upl_deleted_at TIMESTAMPTZ,
                    _upl_deleted_by UUID,
                    _upl_purge_after TIMESTAMPTZ,
                    CONSTRAINT runtime_command_outbox_operation_uk UNIQUE (operation_id),
                    CONSTRAINT runtime_command_outbox_application_fk
                        FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id)
                        ON DELETE CASCADE,
                    CONSTRAINT runtime_command_outbox_id_uuid_v7_ck
                        CHECK (
                            substring(id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        ),
                    CONSTRAINT runtime_command_outbox_operation_uuid_v7_ck
                        CHECK (
                            substring(operation_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(operation_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        ),
                    CONSTRAINT runtime_command_outbox_workspace_uuid_v7_ck
                        CHECK (
                            workspace_id IS NULL OR (
                                substring(workspace_id::text FROM 15 FOR 1) = '7'
                                AND lower(substring(workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                            )
                        ),
                    CONSTRAINT runtime_command_outbox_aggregate_type_ck
                        CHECK (aggregate_type ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
                    CONSTRAINT runtime_command_outbox_aggregate_id_ck
                        CHECK (char_length(aggregate_id) BETWEEN 1 AND 128),
                    CONSTRAINT runtime_command_outbox_event_type_ck
                        CHECK (event_type ~ '^[a-z][a-z0-9_.:-]{0,127}$'),
                    CONSTRAINT runtime_command_outbox_payload_object_ck
                        CHECK (jsonb_typeof(payload) = 'object'),
                    CONSTRAINT runtime_command_outbox_status_ck
                        CHECK (status IN ('pending', 'claimed', 'delivered', 'dead')),
                    CONSTRAINT runtime_command_outbox_attempt_count_ck
                        CHECK (attempt_count >= 0),
                    CONSTRAINT runtime_command_outbox_lease_ck
                        CHECK ((status = 'claimed') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
                    CONSTRAINT runtime_command_outbox_delivered_ck
                        CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
                    CONSTRAINT runtime_command_outbox_safe_error_code_ck
                        CHECK (last_error_code IS NULL OR last_error_code IN ('ROOM_APPLY_FAILED', 'ATTEMPTS_EXHAUSTED'))
                )
            `
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_command_outbox_pending_idx ON applications.obj_runtime_command_outbox (next_attempt_at, created_at, id) WHERE status = 'pending'`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_command_outbox_lease_idx ON applications.obj_runtime_command_outbox (lease_expires_at, id) WHERE status = 'claimed'`
        },
        {
            sql: `
                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_operation_uk'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_operation_uk UNIQUE (operation_id);
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_application_fk'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_application_fk
                            FOREIGN KEY (application_id)
                            REFERENCES applications.obj_applications(id) ON DELETE CASCADE;
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_id_uuid_v7_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_id_uuid_v7_ck
                            CHECK (
                                substring(id::text FROM 15 FOR 1) = '7'
                                AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_operation_uuid_v7_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_operation_uuid_v7_ck
                            CHECK (
                                substring(operation_id::text FROM 15 FOR 1) = '7'
                                AND lower(substring(operation_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_workspace_uuid_v7_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_workspace_uuid_v7_ck
                            CHECK (
                                workspace_id IS NULL OR (
                                    substring(workspace_id::text FROM 15 FOR 1) = '7'
                                    AND lower(substring(workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                                )
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_aggregate_type_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_aggregate_type_ck
                            CHECK (aggregate_type ~ '^[a-z][a-z0-9_.:-]{0,63}$');
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_aggregate_id_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_aggregate_id_ck
                            CHECK (char_length(aggregate_id) BETWEEN 1 AND 128);
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_event_type_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_event_type_ck
                            CHECK (event_type ~ '^[a-z][a-z0-9_.:-]{0,127}$');
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_payload_object_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_payload_object_ck
                            CHECK (jsonb_typeof(payload) = 'object');
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_status_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_status_ck
                            CHECK (status IN ('pending', 'claimed', 'delivered', 'dead'));
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_attempt_count_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_attempt_count_ck CHECK (attempt_count >= 0);
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_lease_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_lease_ck
                            CHECK ((status = 'claimed') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL));
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_delivered_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_delivered_ck
                            CHECK ((status = 'delivered') = (delivered_at IS NOT NULL));
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_outbox_safe_error_code_ck'
                          AND conrelid = 'applications.obj_runtime_command_outbox'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_outbox
                            ADD CONSTRAINT runtime_command_outbox_safe_error_code_ck
                            CHECK (last_error_code IS NULL OR last_error_code IN ('ROOM_APPLY_FAILED', 'ATTEMPTS_EXHAUSTED'));
                    END IF;
                END $$
            `
        },
        { sql: 'ALTER TABLE applications.obj_runtime_command_outbox ENABLE ROW LEVEL SECURITY' },
        { sql: 'REVOKE ALL ON TABLE applications.obj_runtime_command_outbox FROM PUBLIC, anon, authenticated' },
        { sql: 'GRANT ALL ON TABLE applications.obj_runtime_command_outbox TO service_role' }
    ],
    down: [{ sql: 'DROP TABLE IF EXISTS applications.obj_runtime_command_outbox' }]
}
