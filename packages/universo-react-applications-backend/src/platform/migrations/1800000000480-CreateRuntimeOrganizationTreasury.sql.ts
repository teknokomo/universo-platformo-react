import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

const UUID_V7_SCOPE_CHECK = `
    workspace_scope = 'global' OR workspace_scope ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
`

const UUID_V7_COLUMN_CHECK = (column: string): string => `
    substring(${column}::text FROM 15 FOR 1) = '7'
    AND lower(substring(${column}::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRuntimeOrganizationTreasuryMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRuntimeOrganizationTreasury1800000000480',
    version: '1800000000480',
    summary: 'Create zero-opening organization treasury accounts and immutable idempotent movements',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_organization_treasury_accounts (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    workspace_scope VARCHAR(36) NOT NULL,
                    organization_id UUID NOT NULL,
                    currency_code VARCHAR(16) NOT NULL,
                    balance_minor_units BIGINT NOT NULL DEFAULT 0,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_org_treasury_accounts_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_org_treasury_accounts_application_uuid_v7_ck CHECK (${UUID_V7_COLUMN_CHECK('application_id')}),
                    CONSTRAINT runtime_org_treasury_accounts_organization_uuid_v7_ck CHECK (${UUID_V7_COLUMN_CHECK('organization_id')}),
                    CONSTRAINT runtime_org_treasury_accounts_workspace_scope_ck CHECK (${UUID_V7_SCOPE_CHECK}),
                    CONSTRAINT runtime_org_treasury_accounts_currency_ck CHECK (currency_code ~ '^[A-Z][A-Z0-9._-]{0,15}$'),
                    CONSTRAINT runtime_org_treasury_accounts_balance_nonnegative_ck CHECK (balance_minor_units >= 0),
                    CONSTRAINT runtime_org_treasury_accounts_application_fk
                        FOREIGN KEY (application_id) REFERENCES applications.obj_applications(id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_org_treasury_accounts_scope_uk
                        UNIQUE (application_id, workspace_scope, organization_id, currency_code),
                    CONSTRAINT runtime_org_treasury_accounts_scope_id_uk
                        UNIQUE (application_id, id, workspace_scope, organization_id, currency_code)
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_organization_treasury_movements (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    account_id UUID NOT NULL,
                    application_id UUID NOT NULL,
                    workspace_scope VARCHAR(36) NOT NULL,
                    organization_id UUID NOT NULL,
                    currency_code VARCHAR(16) NOT NULL,
                    operation_id UUID NOT NULL,
                    actor_user_id UUID NOT NULL,
                    kind VARCHAR(8) NOT NULL,
                    amount_minor_units BIGINT NOT NULL,
                    balance_after_minor_units BIGINT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_org_treasury_movements_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_org_treasury_movements_application_uuid_v7_ck CHECK (${UUID_V7_COLUMN_CHECK('application_id')}),
                    CONSTRAINT runtime_org_treasury_movements_organization_uuid_v7_ck CHECK (${UUID_V7_COLUMN_CHECK('organization_id')}),
                    CONSTRAINT runtime_org_treasury_movements_operation_uuid_v7_ck CHECK (${UUID_V7_COLUMN_CHECK('operation_id')}),
                    CONSTRAINT runtime_org_treasury_movements_workspace_scope_ck CHECK (${UUID_V7_SCOPE_CHECK}),
                    CONSTRAINT runtime_org_treasury_movements_currency_ck CHECK (currency_code ~ '^[A-Z][A-Z0-9._-]{0,15}$'),
                    CONSTRAINT runtime_org_treasury_movements_kind_ck CHECK (kind IN ('credit', 'debit')),
                    CONSTRAINT runtime_org_treasury_movements_amount_ck CHECK (amount_minor_units > 0),
                    CONSTRAINT runtime_org_treasury_movements_balance_nonnegative_ck CHECK (balance_after_minor_units >= 0),
                    CONSTRAINT runtime_org_treasury_movements_application_fk
                        FOREIGN KEY (application_id) REFERENCES applications.obj_applications(id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_org_treasury_movements_account_fk
                        FOREIGN KEY (application_id, account_id, workspace_scope, organization_id, currency_code)
                        REFERENCES applications.obj_runtime_organization_treasury_accounts(
                            application_id, id, workspace_scope, organization_id, currency_code
                        ) ON DELETE RESTRICT,
                    CONSTRAINT runtime_org_treasury_movements_operation_uk UNIQUE (application_id, operation_id)
                )
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS runtime_org_treasury_movements_account_created_idx
                    ON applications.obj_runtime_organization_treasury_movements (application_id, account_id, created_at DESC, id DESC)
            `
        },
        {
            sql: `
                CREATE OR REPLACE FUNCTION applications.reject_runtime_organization_treasury_movement_mutation()
                RETURNS trigger
                LANGUAGE plpgsql
                SET search_path = pg_catalog, pg_temp
                AS $$
                BEGIN
                    RAISE EXCEPTION 'Organization treasury movements are immutable'
                        USING ERRCODE = '42501';
                END;
                $$
            `
        },
        {
            sql: `
                DROP TRIGGER IF EXISTS trg_runtime_organization_treasury_movements_immutable
                    ON applications.obj_runtime_organization_treasury_movements
            `
        },
        {
            sql: `
                CREATE TRIGGER trg_runtime_organization_treasury_movements_immutable
                    BEFORE UPDATE OR DELETE ON applications.obj_runtime_organization_treasury_movements
                    FOR EACH ROW EXECUTE FUNCTION applications.reject_runtime_organization_treasury_movement_mutation()
            `
        },
        { sql: 'ALTER TABLE applications.obj_runtime_organization_treasury_accounts ENABLE ROW LEVEL SECURITY' },
        { sql: 'ALTER TABLE applications.obj_runtime_organization_treasury_movements ENABLE ROW LEVEL SECURITY' },
        {
            sql: 'REVOKE ALL ON TABLE applications.obj_runtime_organization_treasury_accounts, applications.obj_runtime_organization_treasury_movements FROM PUBLIC, anon, authenticated, service_role'
        },
        {
            sql: 'GRANT SELECT, INSERT, UPDATE ON TABLE applications.obj_runtime_organization_treasury_accounts TO service_role'
        },
        {
            sql: 'GRANT SELECT, INSERT ON TABLE applications.obj_runtime_organization_treasury_movements TO service_role'
        }
    ],
    down: [
        {
            sql: `DROP TRIGGER IF EXISTS trg_runtime_organization_treasury_movements_immutable ON applications.obj_runtime_organization_treasury_movements`
        },
        {
            sql: `DROP FUNCTION IF EXISTS applications.reject_runtime_organization_treasury_movement_mutation()`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_organization_treasury_movements`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_organization_treasury_accounts`
        }
    ]
}
