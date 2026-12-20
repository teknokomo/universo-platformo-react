import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRuntimeMarketBookStateMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRuntimeMarketBookState1800000000490',
    version: '1800000000490',
    summary: 'Persist revisioned JSON state for each scoped runtime market book',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_market_book_states (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    workspace_scope VARCHAR(36) NOT NULL,
                    market_code VARCHAR(64) NOT NULL,
                    asset_code VARCHAR(64) NOT NULL,
                    currency_code VARCHAR(16) NOT NULL,
                    state JSONB NOT NULL,
                    revision BIGINT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_market_book_states_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_market_book_states_application_uuid_v7_ck CHECK (
                        substring(application_id::text FROM 15 FOR 1) = '7'
                        AND lower(substring(application_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                    ),
                    CONSTRAINT runtime_market_book_states_workspace_scope_ck CHECK (
                        workspace_scope = 'global' OR workspace_scope ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                    ),
                    CONSTRAINT runtime_market_book_states_market_code_ck CHECK (market_code ~ '^[A-Z][A-Z0-9._-]{0,63}$'),
                    CONSTRAINT runtime_market_book_states_asset_code_ck CHECK (asset_code ~ '^[A-Z][A-Z0-9._-]{0,63}$'),
                    CONSTRAINT runtime_market_book_states_currency_code_ck CHECK (currency_code ~ '^[A-Z][A-Z0-9._-]{0,15}$'),
                    CONSTRAINT runtime_market_book_states_state_object_ck CHECK (jsonb_typeof(state) = 'object'),
                    CONSTRAINT runtime_market_book_states_state_revision_ck CHECK (
                        CASE
                            WHEN jsonb_typeof(state->'revision') = 'number' THEN (state->>'revision')::numeric = revision
                            ELSE false
                        END
                    ),
                    CONSTRAINT runtime_market_book_states_revision_ck CHECK (revision >= 0),
                    CONSTRAINT runtime_market_book_states_application_fk
                        FOREIGN KEY (application_id) REFERENCES applications.obj_applications(id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_market_book_states_scope_uk UNIQUE (
                        application_id, workspace_scope, market_code, asset_code, currency_code
                    )
                )
            `
        },
        { sql: 'ALTER TABLE applications.obj_runtime_market_book_states ENABLE ROW LEVEL SECURITY' },
        {
            sql: 'REVOKE ALL ON TABLE applications.obj_runtime_market_book_states FROM PUBLIC, anon, authenticated, service_role'
        },
        {
            sql: 'GRANT SELECT, INSERT, UPDATE ON TABLE applications.obj_runtime_market_book_states TO service_role'
        }
    ],
    down: [{ sql: 'DROP TABLE IF EXISTS applications.obj_runtime_market_book_states' }]
}
