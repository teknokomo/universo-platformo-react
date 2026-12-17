import { createRingoPolicyAndRetentionMigrationDefinition } from '../../platform/migrations/1800000000450-RingoPolicyAndRetention.sql'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('Ringo policy and retention migration', () => {
    it('registers retention, editable quotas and read buckets without a metahub version change', () => {
        const statements = createRingoPolicyAndRetentionMigrationDefinition.up.map(({ sql }) => sql).join('\n')

        expect(createRingoPolicyAndRetentionMigrationDefinition.version).toBe('1800000000450')
        expect(statements).toContain('retention_redacted_at TIMESTAMPTZ')
        expect(statements).toContain('max_messages_per_minute INTEGER NOT NULL DEFAULT 20')
        expect(statements).toContain('max_messages_per_day INTEGER NOT NULL DEFAULT 1000')
        expect(statements).toContain('max_messages_per_conversation INTEGER NOT NULL DEFAULT 5000')
        expect(statements).toContain('max_message_characters INTEGER NOT NULL DEFAULT 20000')
        expect(statements).toContain('max_reads_per_minute INTEGER NOT NULL DEFAULT 60')
        expect(statements).toContain('CREATE TABLE IF NOT EXISTS applications.obj_ringo_read_buckets')
        expect(statements).toContain('ENABLE ROW LEVEL SECURITY')
        expect(statements).toContain('REVOKE ALL ON TABLE applications.obj_ringo_provider_policies FROM PUBLIC, anon, authenticated')
        expect(statements).toContain('GRANT ALL ON TABLE applications.obj_ringo_read_buckets TO service_role')
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (entry) => entry.kind === 'sql' && entry.definition.id === createRingoPolicyAndRetentionMigrationDefinition.id
            )
        ).toBe(true)
        expect(applicationsSystemAppDefinition.structureVersion).toBe('0.1.0')
        expect(applicationsSystemAppDefinition.configurationVersion).toBe('0.1.0')
    })

    it('drops the policy tables and retention marker on rollback', () => {
        const rollbackSql = createRingoPolicyAndRetentionMigrationDefinition.down.map(({ sql }) => sql).join('\n')

        expect(rollbackSql).toContain('DROP TABLE IF EXISTS applications.obj_ringo_read_buckets')
        expect(rollbackSql).toContain('DROP TABLE IF EXISTS applications.obj_ringo_provider_policies')
        expect(rollbackSql).toContain('CHECK (length(message_body) BETWEEN 0 AND 20000)')
        expect(rollbackSql).toContain('DROP COLUMN IF EXISTS retention_redacted_at')
    })
})
