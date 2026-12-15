import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRuntimeMmoommExplorationJournalMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRuntimeMmoommExplorationJournal1800000000420',
    version: '1800000000420',
    summary: 'Persist scoped MMOOMM exploration scan limits and exact-once discovery journal rewards',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_mmoomm_exploration_scan_limits (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    actor_id UUID NOT NULL,
                    workspace_scope VARCHAR(36) NOT NULL,
                    next_allowed_at_ms BIGINT NOT NULL,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_mmoomm_exploration_scan_limits_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_mmoomm_exploration_scan_limits_scope_ck CHECK (
                        workspace_scope = 'global' OR workspace_scope ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    ),
                    CONSTRAINT runtime_mmoomm_exploration_scan_limits_next_allowed_ck CHECK (next_allowed_at_ms >= 0),
                    CONSTRAINT runtime_mmoomm_exploration_scan_limits_application_fk FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE,
                    CONSTRAINT runtime_mmoomm_exploration_scan_limits_scope_uk UNIQUE (application_id, actor_id, workspace_scope)
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_mmoomm_exploration_journal (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    actor_id UUID NOT NULL,
                    workspace_scope VARCHAR(36) NOT NULL,
                    operation_id UUID NOT NULL,
                    world_code VARCHAR(64) NOT NULL,
                    site_code VARCHAR(128) NOT NULL,
                    name_en VARCHAR(256) NOT NULL,
                    name_ru VARCHAR(256) NOT NULL,
                    reward_experience INTEGER NOT NULL,
                    occurred_at_ms BIGINT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_mmoomm_exploration_journal_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_mmoomm_exploration_journal_operation_uuid_v7_ck CHECK (
                        substring(operation_id::text FROM 15 FOR 1) = '7'
                        AND lower(substring(operation_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                    ),
                    CONSTRAINT runtime_mmoomm_exploration_journal_scope_ck CHECK (
                        workspace_scope = 'global' OR workspace_scope ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    ),
                    CONSTRAINT runtime_mmoomm_exploration_journal_world_code_ck CHECK (world_code ~ '^[A-Z][A-Z0-9_-]{0,63}$'),
                    CONSTRAINT runtime_mmoomm_exploration_journal_site_code_ck CHECK (site_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
                    CONSTRAINT runtime_mmoomm_exploration_journal_names_ck CHECK (
                        length(btrim(name_en)) BETWEEN 1 AND 256 AND length(btrim(name_ru)) BETWEEN 1 AND 256
                    ),
                    CONSTRAINT runtime_mmoomm_exploration_journal_reward_ck CHECK (reward_experience BETWEEN 0 AND 1000000),
                    CONSTRAINT runtime_mmoomm_exploration_journal_occurred_at_ck CHECK (occurred_at_ms >= 0),
                    CONSTRAINT runtime_mmoomm_exploration_journal_application_fk FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE,
                    CONSTRAINT runtime_mmoomm_exploration_journal_discovery_uk UNIQUE (
                        application_id, actor_id, workspace_scope, world_code, site_code
                    ),
                    CONSTRAINT runtime_mmoomm_exploration_journal_operation_uk UNIQUE (operation_id)
                )
            `
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_mmoomm_exploration_journal_actor_idx ON applications.obj_runtime_mmoomm_exploration_journal (application_id, actor_id, workspace_scope, occurred_at_ms DESC, id DESC)`
        },
        {
            sql: `ALTER TABLE applications.obj_runtime_mmoomm_exploration_scan_limits ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `ALTER TABLE applications.obj_runtime_mmoomm_exploration_journal ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `REVOKE ALL ON TABLE applications.obj_runtime_mmoomm_exploration_scan_limits, applications.obj_runtime_mmoomm_exploration_journal FROM PUBLIC, anon, authenticated`
        },
        {
            sql: `GRANT ALL ON TABLE applications.obj_runtime_mmoomm_exploration_scan_limits, applications.obj_runtime_mmoomm_exploration_journal TO service_role`
        }
    ],
    down: [
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_mmoomm_exploration_journal`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_mmoomm_exploration_scan_limits`
        }
    ]
}
