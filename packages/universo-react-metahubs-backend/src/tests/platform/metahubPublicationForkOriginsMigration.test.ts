import { createMetahubPublicationForkOriginsMigrationDefinition } from '../../platform/migrations/1800000000440-CreateMetahubPublicationForkOrigins.sql'
import { metahubsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('metahub publication fork origin migration', () => {
    it('is registered as a post-schema-generation platform migration', () => {
        expect(
            metahubsSystemAppDefinition.migrations.some(
                (entry) =>
                    entry.kind === 'sql' &&
                    entry.definition.id === createMetahubPublicationForkOriginsMigrationDefinition.id &&
                    entry.bootstrapPhase === 'post_schema_generation'
            )
        ).toBe(true)
    })

    it('stores a single exact origin per fork with UUID v7 identity, validated hashes, RLS, and manager access', () => {
        const upSql = createMetahubPublicationForkOriginsMigrationDefinition.up.map((statement) => statement.sql).join('\n')

        expect(upSql).toContain('id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7()')
        expect(upSql).toContain('publication_version_id UUID NOT NULL')
        expect(upSql).toContain('source_to_fork_ids JSONB NOT NULL')
        expect(upSql).toContain('UNIQUE (fork_metahub_id)')
        expect(upSql).toContain("source_snapshot_hash ~ '^[a-f0-9]{64}$'")
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain("mu.role IN ('owner', 'admin')")
        expect(upSql).toContain('FOR UPDATE')
        expect(upSql).toContain('WITH CHECK')
        expect(upSql).toContain('GRANT SELECT, INSERT, UPDATE ON TABLE')
        expect(createMetahubPublicationForkOriginsMigrationDefinition.down.map((statement) => statement.sql).join('\n')).toContain(
            'Allow metahub managers to update publication fork origins'
        )
        expect(createMetahubPublicationForkOriginsMigrationDefinition.down.map((statement) => statement.sql).join('\n')).toContain(
            'DROP TABLE'
        )
    })
})
