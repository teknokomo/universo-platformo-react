import { createSuiteArchiveDataTransferReceiptsMigrationDefinition } from '../../platform/migrations'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('suite archive data transfer receipt migration', () => {
    it('registers a hash-only immutable mapping journal with UUID v7 target identifiers', () => {
        const migration = createSuiteArchiveDataTransferReceiptsMigrationDefinition
        const upSql = migration.up.map(({ sql }) => sql).join('\n')
        const downSql = migration.down.map(({ sql }) => sql).join('\n')

        expect(migration.version).toBe('1800000000500')
        expect(upSql).toContain('applications.obj_suite_archive_data_transfer_receipts')
        expect(upSql).toContain('target_application_id UUID NOT NULL')
        expect(upSql).toContain('target_record_id UUID NOT NULL')
        expect(upSql).toContain('operation_id VARCHAR(64) NOT NULL')
        expect(upSql).toContain('source_record_sha256 VARCHAR(64) NOT NULL')
        expect(upSql).toContain('payload_sha256 VARCHAR(64) NOT NULL')
        expect(upSql).toContain('mapping_sha256 VARCHAR(64) NOT NULL')
        expect(upSql).toContain("substring(target_record_id::text FROM 15 FOR 1) = '7'")
        expect(upSql).toContain('char_length(operation_id) = 64')
        expect(upSql).toContain('PRIMARY KEY (')
        expect(upSql).toContain('target_application_id, operation_id, dataset_key, source_record_sha256')
        expect(upSql).toContain("dataset_key ~ '^[a-z][a-z0-9]*([.-][a-z0-9]+)*$'")
        expect(upSql).not.toContain('?:')
        expect(upSql).toContain('ON DELETE CASCADE')
        expect(upSql).toContain('BEFORE UPDATE ON applications.obj_suite_archive_data_transfer_receipts')
        expect(upSql).not.toContain('BEFORE UPDATE OR DELETE ON applications.obj_suite_archive_data_transfer_receipts')
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain('FROM PUBLIC, anon, authenticated, service_role')
        expect(upSql).toContain('GRANT SELECT, INSERT ON TABLE applications.obj_suite_archive_data_transfer_receipts TO service_role')
        expect(upSql).not.toMatch(/source_record_id|source_user_id|target_user_id|record_values/iu)
        expect(upSql).not.toMatch(/GRANT\s+(?:ALL|[^;]*UPDATE|[^;]*DELETE)/iu)
        expect(downSql).toContain('DROP TABLE IF EXISTS applications.obj_suite_archive_data_transfer_receipts')
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (entry) => entry.kind === 'sql' && entry.definition.id === migration.id && entry.bootstrapPhase === 'post_schema_generation'
            )
        ).toBe(true)
        expect(
            applicationsSystemAppDefinition.targetBusinessTables.some(
                (table) => table.tableName === 'obj_suite_archive_data_transfer_receipts'
            )
        ).toBe(false)
    })
})
