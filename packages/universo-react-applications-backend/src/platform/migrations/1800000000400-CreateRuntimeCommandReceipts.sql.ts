import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

/** Stores host-owned, scope-bound idempotency receipts for runtime commands. */
export const createRuntimeCommandReceiptsMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRuntimeCommandReceipts1800000000400',
    version: '1800000000400',
    summary: 'Create scope-bound host receipts for replay-safe runtime commands',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_command_receipts (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    operation_id UUID NOT NULL,
                    application_id UUID NOT NULL,
                    actor_id UUID NOT NULL,
                    workspace_id UUID,
                    command_name VARCHAR(80) NOT NULL,
                    request_fingerprint VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'processing',
                    result JSONB,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    completed_at TIMESTAMPTZ,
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
                    _upl_locked BOOLEAN NOT NULL DEFAULT false,
                    _upl_locked_at TIMESTAMPTZ,
                    _upl_locked_by UUID,
                    _upl_locked_reason TEXT,
                    _app_published BOOLEAN NOT NULL DEFAULT true,
                    _app_published_at TIMESTAMPTZ,
                    _app_published_by UUID,
                    _app_archived BOOLEAN NOT NULL DEFAULT false,
                    _app_archived_at TIMESTAMPTZ,
                    _app_archived_by UUID,
                    _app_deleted BOOLEAN NOT NULL DEFAULT false,
                    _upl_delete_cascade_id UUID,
                    _app_deleted_at TIMESTAMPTZ,
                    _app_deleted_by UUID,
                    _app_owner_id UUID,
                    _app_access_level VARCHAR(20) NOT NULL DEFAULT 'private',
                    CONSTRAINT runtime_command_receipts_operation_uk UNIQUE (operation_id),
                    CONSTRAINT runtime_command_receipts_application_fk
                        FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id)
                        ON DELETE CASCADE,
                    CONSTRAINT runtime_command_receipts_id_uuid_v7_ck
                        CHECK (
                            substring(id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        ),
                    CONSTRAINT runtime_command_receipts_operation_uuid_v7_ck
                        CHECK (
                            substring(operation_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(operation_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        ),
                    CONSTRAINT runtime_command_receipts_workspace_uuid_v7_ck
                        CHECK (
                            workspace_id IS NULL OR (
                                substring(workspace_id::text FROM 15 FOR 1) = '7'
                                AND lower(substring(workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                            )
                        ),
                    CONSTRAINT runtime_command_receipts_command_name_ck
                        CHECK (command_name ~ '^[a-z][a-z0-9]*([.-][a-z0-9]+)*$'),
                    CONSTRAINT runtime_command_receipts_request_fingerprint_ck
                        CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
                    CONSTRAINT runtime_command_receipts_status_ck
                        CHECK (status IN ('processing', 'completed')),
                    CONSTRAINT runtime_command_receipts_lifecycle_ck
                        CHECK (
                            (status = 'processing' AND completed_at IS NULL AND result IS NULL)
                            OR (status = 'completed' AND completed_at IS NOT NULL AND result IS NOT NULL)
                        ),
                    CONSTRAINT runtime_command_receipts_completion_time_ck
                        CHECK (completed_at IS NULL OR completed_at >= created_at)
                )
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS idx_obj_runtime_command_receipts_upl_deleted
                ON applications.obj_runtime_command_receipts (_upl_deleted_at)
                WHERE _upl_deleted = true
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS idx_obj_runtime_command_receipts_app_deleted
                ON applications.obj_runtime_command_receipts (_app_deleted_at)
                WHERE _app_deleted = true
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS idx_obj_runtime_command_receipts_app_owner
                ON applications.obj_runtime_command_receipts (_app_owner_id)
                WHERE _app_owner_id IS NOT NULL
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS idx_runtime_command_receipts_activity_scope
                ON applications.obj_runtime_command_receipts (
                    application_id,
                    actor_id,
                    workspace_id,
                    completed_at DESC,
                    operation_id DESC
                )
                WHERE status = 'completed'
                  AND completed_at IS NOT NULL
                  AND _upl_deleted = false
                  AND _app_deleted = false
                  AND _upl_archived = false
                  AND _app_archived = false
            `
        },
        {
            sql: `
                ALTER TABLE applications.obj_runtime_command_receipts
                    ALTER COLUMN operation_id SET NOT NULL,
                    ALTER COLUMN application_id SET NOT NULL,
                    ALTER COLUMN actor_id SET NOT NULL,
                    ALTER COLUMN command_name SET NOT NULL,
                    ALTER COLUMN request_fingerprint SET NOT NULL,
                    ALTER COLUMN status SET NOT NULL,
                    ALTER COLUMN created_at SET NOT NULL
            `
        },
        {
            sql: `
                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_operation_uk'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_operation_uk UNIQUE (operation_id);
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_application_fk'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_application_fk
                            FOREIGN KEY (application_id)
                            REFERENCES applications.obj_applications(id) ON DELETE CASCADE;
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_id_uuid_v7_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_id_uuid_v7_ck
                            CHECK (
                                substring(id::text FROM 15 FOR 1) = '7'
                                AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_operation_uuid_v7_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_operation_uuid_v7_ck
                            CHECK (
                                substring(operation_id::text FROM 15 FOR 1) = '7'
                                AND lower(substring(operation_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_workspace_uuid_v7_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_workspace_uuid_v7_ck
                            CHECK (
                                workspace_id IS NULL OR (
                                    substring(workspace_id::text FROM 15 FOR 1) = '7'
                                    AND lower(substring(workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                                )
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_command_name_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_command_name_ck
                            CHECK (command_name ~ '^[a-z][a-z0-9]*([.-][a-z0-9]+)*$');
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_request_fingerprint_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_request_fingerprint_ck
                            CHECK (request_fingerprint ~ '^[a-f0-9]{64}$');
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_status_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_status_ck
                            CHECK (status IN ('processing', 'completed'));
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_lifecycle_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_lifecycle_ck
                            CHECK (
                                (status = 'processing' AND completed_at IS NULL AND result IS NULL)
                                OR (status = 'completed' AND completed_at IS NOT NULL AND result IS NOT NULL)
                            );
                    END IF;
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conname = 'runtime_command_receipts_completion_time_ck'
                          AND conrelid = 'applications.obj_runtime_command_receipts'::regclass
                    ) THEN
                        ALTER TABLE applications.obj_runtime_command_receipts
                            ADD CONSTRAINT runtime_command_receipts_completion_time_ck
                            CHECK (completed_at IS NULL OR completed_at >= created_at);
                    END IF;
                END $$
            `
        },
        { sql: 'ALTER TABLE applications.obj_runtime_command_receipts ENABLE ROW LEVEL SECURITY' },
        { sql: 'REVOKE ALL ON TABLE applications.obj_runtime_command_receipts FROM PUBLIC, anon, authenticated' },
        { sql: 'GRANT ALL ON TABLE applications.obj_runtime_command_receipts TO service_role' }
    ],
    down: [{ sql: 'DROP TABLE IF EXISTS applications.obj_runtime_command_receipts' }]
}
