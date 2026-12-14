import type { SqlMigrationDefinition } from './1766351182000-CreateMetahubsSchema.sql'

const AUTH_UID_SQL = '(SELECT auth.uid())'
const IS_SUPERUSER_SQL = `(SELECT admin.is_superuser(${AUTH_UID_SQL}))`

const metahubMembershipSql = (metahubIdColumn: string, roles?: readonly ('owner' | 'admin' | 'editor' | 'member')[]): string => {
    const roleCondition = roles?.length ? `AND mu.role IN (${roles.map((role) => `'${role}'`).join(', ')})` : ''
    return `EXISTS (
        SELECT 1
        FROM metahubs.rel_metahub_users mu
        JOIN metahubs.obj_metahubs m ON m.id = mu.metahub_id
        WHERE mu.metahub_id = ${metahubIdColumn}
          AND mu.user_id = ${AUTH_UID_SQL}
          ${roleCondition}
          AND mu._upl_deleted = false
          AND mu._app_deleted = false
          AND m._upl_deleted = false
          AND m._app_deleted = false
    )`
}

const dropPolicy = (policyName: string, tableName: string) => ({
    sql: `
DO $$
BEGIN
    IF to_regclass('metahubs.${tableName}') IS NOT NULL THEN
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', '${policyName}', 'metahubs', '${tableName}');
    END IF;
END $$;
`
})

export const createMetahubSourceDependenciesMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateMetahubSourceDependencies1800000000430',
    version: '1800000000430',
    summary: 'Create metahub-scoped exact publication dependency locks and immutable change audit',
    up: [
        {
            sql: `
CREATE TABLE IF NOT EXISTS metahubs.rel_metahub_source_dependencies (
    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
    parent_metahub_id UUID NOT NULL REFERENCES metahubs.obj_metahubs(id) ON DELETE CASCADE,
    namespace VARCHAR(96) NOT NULL,
    source_metahub_id UUID NOT NULL,
    publication_id UUID NOT NULL,
    publication_version_id UUID NOT NULL,
    snapshot_hash VARCHAR(64) NOT NULL,
    update_policy VARCHAR(8) NOT NULL DEFAULT 'pinned',
    is_required BOOLEAN NOT NULL DEFAULT true,
    sort_order INTEGER NOT NULL DEFAULT 0,
    _upl_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    _upl_created_by UUID,
    _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    _upl_updated_by UUID,
    _upl_version INTEGER NOT NULL DEFAULT 1,
    _upl_archived BOOLEAN NOT NULL DEFAULT false,
    _upl_archived_at TIMESTAMPTZ,
    _upl_archived_by UUID,
    _upl_deleted BOOLEAN NOT NULL DEFAULT false,
    _upl_deleted_at TIMESTAMPTZ,
    _upl_deleted_by UUID,
    _upl_purge_after TIMESTAMPTZ,
    CONSTRAINT metahub_source_dependencies_namespace_ck CHECK (
        namespace ~ '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$'
    ),
    CONSTRAINT metahub_source_dependencies_hash_ck CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
    CONSTRAINT metahub_source_dependencies_policy_ck CHECK (update_policy IN ('pinned', 'track')),
    CONSTRAINT metahub_source_dependencies_not_self_ck CHECK (parent_metahub_id <> source_metahub_id)
)
`
        },
        {
            sql: `
CREATE UNIQUE INDEX IF NOT EXISTS uq_metahub_source_dependencies_namespace_active
    ON metahubs.rel_metahub_source_dependencies (parent_metahub_id, namespace)
    WHERE _upl_deleted = false AND _upl_archived = false
`
        },
        {
            sql: `
CREATE UNIQUE INDEX IF NOT EXISTS uq_metahub_source_dependencies_source_active
    ON metahubs.rel_metahub_source_dependencies (parent_metahub_id, source_metahub_id)
    WHERE _upl_deleted = false AND _upl_archived = false
`
        },
        {
            sql: `
CREATE INDEX IF NOT EXISTS idx_metahub_source_dependencies_parent_order
    ON metahubs.rel_metahub_source_dependencies (parent_metahub_id, sort_order, id)
    WHERE _upl_deleted = false AND _upl_archived = false
`
        },
        {
            sql: `
CREATE TABLE IF NOT EXISTS metahubs.rel_metahub_source_dependency_audits (
    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
    parent_metahub_id UUID NOT NULL,
    dependency_id UUID,
    event_type VARCHAR(32) NOT NULL,
    previous_lock JSONB,
    next_lock JSONB,
    actor UUID,
    _upl_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT metahub_source_dependency_audits_event_ck CHECK (event_type IN ('linked', 'updated', 'unlinked')),
    CONSTRAINT metahub_source_dependency_audits_payload_ck CHECK (
        (previous_lock IS NULL OR jsonb_typeof(previous_lock) = 'object') AND
        (next_lock IS NULL OR jsonb_typeof(next_lock) = 'object')
    )
)
`
        },
        {
            sql: `
ALTER TABLE metahubs.rel_metahub_source_dependency_audits
    DROP CONSTRAINT IF EXISTS rel_metahub_source_dependency_audits_parent_metahub_id_fkey
`
        },
        {
            sql: `
CREATE INDEX IF NOT EXISTS idx_metahub_source_dependency_audits_parent_time
    ON metahubs.rel_metahub_source_dependency_audits (parent_metahub_id, _upl_created_at DESC, id DESC)
`
        },
        {
            sql: `
CREATE OR REPLACE FUNCTION metahubs.reject_metahub_source_dependency_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Metahub source dependency audit records are immutable'
        USING ERRCODE = '23514';
END;
$$
`
        },
        {
            sql: `
DROP TRIGGER IF EXISTS trg_metahub_source_dependency_audits_immutable
    ON metahubs.rel_metahub_source_dependency_audits
`
        },
        {
            sql: `
CREATE TRIGGER trg_metahub_source_dependency_audits_immutable
    BEFORE UPDATE OR DELETE ON metahubs.rel_metahub_source_dependency_audits
    FOR EACH ROW EXECUTE FUNCTION metahubs.reject_metahub_source_dependency_audit_mutation()
`
        },
        { sql: 'ALTER TABLE metahubs.rel_metahub_source_dependencies ENABLE ROW LEVEL SECURITY' },
        { sql: 'ALTER TABLE metahubs.rel_metahub_source_dependency_audits ENABLE ROW LEVEL SECURITY' },
        dropPolicy('Allow metahub members to read source dependencies', 'rel_metahub_source_dependencies'),
        {
            sql: `
CREATE POLICY "Allow metahub members to read source dependencies"
    ON metahubs.rel_metahub_source_dependencies
    FOR SELECT
    USING (
        ${metahubMembershipSql('metahubs.rel_metahub_source_dependencies.parent_metahub_id')}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        dropPolicy('Allow metahub managers to manage source dependencies', 'rel_metahub_source_dependencies'),
        {
            sql: `
CREATE POLICY "Allow metahub managers to manage source dependencies"
    ON metahubs.rel_metahub_source_dependencies
    FOR ALL
    USING (
        ${metahubMembershipSql('metahubs.rel_metahub_source_dependencies.parent_metahub_id', ['owner', 'admin'])}
        OR ${IS_SUPERUSER_SQL}
    )
    WITH CHECK (
        ${metahubMembershipSql('metahubs.rel_metahub_source_dependencies.parent_metahub_id', ['owner', 'admin'])}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        dropPolicy('Allow metahub members to read source dependency audits', 'rel_metahub_source_dependency_audits'),
        {
            sql: `
CREATE POLICY "Allow metahub members to read source dependency audits"
    ON metahubs.rel_metahub_source_dependency_audits
    FOR SELECT
    USING (
        ${metahubMembershipSql('metahubs.rel_metahub_source_dependency_audits.parent_metahub_id')}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        dropPolicy('Allow metahub managers to insert source dependency audits', 'rel_metahub_source_dependency_audits'),
        {
            sql: `
CREATE POLICY "Allow metahub managers to insert source dependency audits"
    ON metahubs.rel_metahub_source_dependency_audits
    FOR INSERT
    WITH CHECK (
        ${metahubMembershipSql('metahubs.rel_metahub_source_dependency_audits.parent_metahub_id', ['owner', 'admin'])}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        { sql: 'REVOKE ALL ON TABLE metahubs.rel_metahub_source_dependencies FROM PUBLIC' },
        { sql: 'REVOKE ALL ON TABLE metahubs.rel_metahub_source_dependencies FROM anon' },
        { sql: 'REVOKE ALL ON TABLE metahubs.rel_metahub_source_dependency_audits FROM PUBLIC' },
        { sql: 'REVOKE ALL ON TABLE metahubs.rel_metahub_source_dependency_audits FROM anon' },
        {
            sql: `
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE metahubs.rel_metahub_source_dependencies TO authenticated;
        GRANT SELECT, INSERT ON TABLE metahubs.rel_metahub_source_dependency_audits TO authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT ALL ON TABLE metahubs.rel_metahub_source_dependencies TO service_role;
        GRANT ALL ON TABLE metahubs.rel_metahub_source_dependency_audits TO service_role;
    END IF;
END $$;
`
        }
    ],
    down: [
        dropPolicy('Allow metahub managers to insert source dependency audits', 'rel_metahub_source_dependency_audits'),
        dropPolicy('Allow metahub members to read source dependency audits', 'rel_metahub_source_dependency_audits'),
        dropPolicy('Allow metahub managers to manage source dependencies', 'rel_metahub_source_dependencies'),
        dropPolicy('Allow metahub members to read source dependencies', 'rel_metahub_source_dependencies'),
        { sql: 'DROP TABLE IF EXISTS metahubs.rel_metahub_source_dependency_audits' },
        { sql: 'DROP TABLE IF EXISTS metahubs.rel_metahub_source_dependencies' },
        { sql: 'DROP FUNCTION IF EXISTS metahubs.reject_metahub_source_dependency_audit_mutation()' }
    ]
}
