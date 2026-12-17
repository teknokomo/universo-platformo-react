import type { SqlMigrationDefinition } from './1766351182000-CreateMetahubsSchema.sql'

const AUTH_UID_SQL = '(SELECT auth.uid())'
const IS_SUPERUSER_SQL = `(SELECT admin.is_superuser(${AUTH_UID_SQL}))`

const managerMembershipSql = (metahubIdColumn: string): string => `EXISTS (
    SELECT 1
    FROM metahubs.rel_metahub_users mu
    JOIN metahubs.obj_metahubs m ON m.id = mu.metahub_id
    WHERE mu.metahub_id = ${metahubIdColumn}
      AND mu.user_id = ${AUTH_UID_SQL}
      AND mu.role IN ('owner', 'admin')
      AND mu._upl_deleted = false
      AND mu._app_deleted = false
      AND m._upl_deleted = false
      AND m._app_deleted = false
)`

const dropPolicy = (name: string): { sql: string } => ({
    sql: `DROP POLICY IF EXISTS "${name}" ON metahubs.rel_metahub_publication_fork_origins`
})

export const createMetahubPublicationForkOriginsMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateMetahubPublicationForkOrigins1800000000440',
    version: '1800000000440',
    summary: 'Persist exact publication fork origins, restore ID mappings, and compare base fingerprints',
    up: [
        {
            sql: `
CREATE TABLE IF NOT EXISTS metahubs.rel_metahub_publication_fork_origins (
    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
    fork_metahub_id UUID NOT NULL REFERENCES metahubs.obj_metahubs(id) ON DELETE CASCADE,
    target_branch_id UUID NOT NULL REFERENCES metahubs.obj_metahub_branches(id) ON DELETE CASCADE,
    source_metahub_id UUID NOT NULL,
    publication_id UUID NOT NULL,
    publication_version_id UUID NOT NULL,
    publication_version_number INTEGER NOT NULL,
    source_snapshot_hash VARCHAR(64) NOT NULL,
    source_graph_fingerprint VARCHAR(64),
    source_to_fork_ids JSONB NOT NULL,
    base_branch_version INTEGER NOT NULL,
    base_snapshot_fingerprint VARCHAR(64) NOT NULL,
    _upl_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    _upl_created_by UUID,
    _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    _upl_updated_by UUID,
    _upl_version INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT metahub_publication_fork_origin_hash_ck CHECK (
        source_snapshot_hash ~ '^[a-f0-9]{64}$' AND
        base_snapshot_fingerprint ~ '^[a-f0-9]{64}$' AND
        (source_graph_fingerprint IS NULL OR source_graph_fingerprint ~ '^[a-f0-9]{64}$')
    ),
    CONSTRAINT metahub_publication_fork_origin_version_ck CHECK (
        publication_version_number > 0 AND base_branch_version > 0 AND _upl_version > 0
    ),
    CONSTRAINT metahub_publication_fork_origin_ids_object_ck CHECK (
        jsonb_typeof(source_to_fork_ids) = 'object'
    ),
    CONSTRAINT metahub_publication_fork_origin_fork_unique UNIQUE (fork_metahub_id)
)
`
        },
        {
            sql: `
CREATE INDEX IF NOT EXISTS idx_metahub_publication_fork_origins_source
    ON metahubs.rel_metahub_publication_fork_origins (source_metahub_id, publication_id, publication_version_id)
`
        },
        { sql: 'ALTER TABLE metahubs.rel_metahub_publication_fork_origins ENABLE ROW LEVEL SECURITY' },
        dropPolicy('Allow metahub managers to read publication fork origins'),
        {
            sql: `
CREATE POLICY "Allow metahub managers to read publication fork origins"
    ON metahubs.rel_metahub_publication_fork_origins
    FOR SELECT
    USING (
        ${managerMembershipSql('metahubs.rel_metahub_publication_fork_origins.fork_metahub_id')}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        dropPolicy('Allow metahub managers to create publication fork origins'),
        {
            sql: `
CREATE POLICY "Allow metahub managers to create publication fork origins"
    ON metahubs.rel_metahub_publication_fork_origins
    FOR INSERT
    WITH CHECK (
        ${managerMembershipSql('metahubs.rel_metahub_publication_fork_origins.fork_metahub_id')}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        dropPolicy('Allow metahub managers to update publication fork origins'),
        {
            sql: `
CREATE POLICY "Allow metahub managers to update publication fork origins"
    ON metahubs.rel_metahub_publication_fork_origins
    FOR UPDATE
    USING (
        ${managerMembershipSql('metahubs.rel_metahub_publication_fork_origins.fork_metahub_id')}
        OR ${IS_SUPERUSER_SQL}
    )
    WITH CHECK (
        ${managerMembershipSql('metahubs.rel_metahub_publication_fork_origins.fork_metahub_id')}
        OR ${IS_SUPERUSER_SQL}
    )
`
        },
        {
            sql: `
REVOKE ALL ON TABLE metahubs.rel_metahub_publication_fork_origins FROM PUBLIC;
REVOKE ALL ON TABLE metahubs.rel_metahub_publication_fork_origins FROM anon;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT SELECT, INSERT, UPDATE ON TABLE metahubs.rel_metahub_publication_fork_origins TO authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT ALL ON TABLE metahubs.rel_metahub_publication_fork_origins TO service_role;
    END IF;
END $$;
`
        }
    ],
    down: [
        dropPolicy('Allow metahub managers to update publication fork origins'),
        dropPolicy('Allow metahub managers to create publication fork origins'),
        dropPolicy('Allow metahub managers to read publication fork origins'),
        { sql: 'DROP TABLE IF EXISTS metahubs.rel_metahub_publication_fork_origins' }
    ]
}
