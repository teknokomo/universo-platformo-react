import {
    createRuntimeCommandReceiptsMigrationDefinition,
    createRuntimeCommandOutboxMigrationDefinition,
    deferRuntimeCommandOutboxWithoutRoomMigrationDefinition
} from '../../platform/migrations'

describe('runtime command platform migrations', () => {
    it('creates a host-owned UUID v7 table with atomic operation identity, safe status, and worker lease constraints', () => {
        const upSql = createRuntimeCommandOutboxMigrationDefinition.up.map((statement) => statement.sql).join('\n')

        expect(createRuntimeCommandOutboxMigrationDefinition.version).toBe('1800000000380')
        expect(upSql).toContain('CREATE TABLE IF NOT EXISTS applications.obj_runtime_command_outbox')
        expect(upSql).toContain('id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7()')
        expect(upSql).toContain('UNIQUE (operation_id)')
        expect(upSql).toContain('application_id UUID NOT NULL')
        expect(upSql).toContain('workspace_id UUID')
        expect(upSql).toContain('aggregate_type VARCHAR(64) NOT NULL')
        expect(upSql).toContain('aggregate_id VARCHAR(128) NOT NULL')
        expect(upSql).toContain('payload JSONB NOT NULL')
        expect(upSql).toContain("status IN ('pending', 'claimed', 'delivered', 'dead')")
        expect(upSql).toContain('lease_expires_at TIMESTAMPTZ')
        expect(upSql).toContain('runtime_command_outbox_safe_error_code_ck')
        expect(upSql).toContain("'ATTEMPTS_EXHAUSTED'")
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
    })

    it('adds a safely reversible no-active-room retry reason', () => {
        const upSql = deferRuntimeCommandOutboxWithoutRoomMigrationDefinition.up.map((statement) => statement.sql).join('\n')
        const downSql = deferRuntimeCommandOutboxWithoutRoomMigrationDefinition.down.map((statement) => statement.sql).join('\n')

        expect(deferRuntimeCommandOutboxWithoutRoomMigrationDefinition.version).toBe('1800000000390')
        expect(upSql).toContain("'NO_ACTIVE_ROOM'")
        expect(downSql).toContain("SET last_error_code = 'ROOM_APPLY_FAILED'")
    })

    it('creates scope-bound host command receipts with a platform identity and a closed lifecycle', () => {
        const migration = createRuntimeCommandReceiptsMigrationDefinition
        const upSql = migration.up.map((statement) => statement.sql).join('\n')
        const downSql = migration.down.map((statement) => statement.sql).join('\n')

        expect(migration.version).toBe('1800000000400')
        expect(upSql).toContain('CREATE TABLE IF NOT EXISTS applications.obj_runtime_command_receipts')
        expect(upSql).toContain('id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7()')
        expect(upSql).toContain('operation_id UUID NOT NULL')
        expect(upSql).toContain('UNIQUE (operation_id)')
        expect(upSql).toContain('application_id UUID NOT NULL')
        expect(upSql).toContain('actor_id UUID NOT NULL')
        expect(upSql).toContain('workspace_id UUID')
        expect(upSql).toContain('command_name VARCHAR(80) NOT NULL')
        expect(upSql).toContain('request_fingerprint VARCHAR(64) NOT NULL')
        expect(upSql).toContain("status IN ('processing', 'completed')")
        expect(upSql).toContain('result JSONB')
        expect(upSql).toContain('created_at TIMESTAMPTZ NOT NULL DEFAULT now()')
        expect(upSql).toContain('completed_at TIMESTAMPTZ')
        expect(upSql).toContain('runtime_command_receipts_operation_uuid_v7_ck')
        expect(upSql).toContain('runtime_command_receipts_request_fingerprint_ck')
        expect(upSql).toContain('completed_at IS NULL AND result IS NULL')
        expect(upSql).toContain('completed_at IS NOT NULL AND result IS NOT NULL')
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain('REVOKE ALL ON TABLE applications.obj_runtime_command_receipts FROM PUBLIC, anon, authenticated')
        expect(upSql).toContain('GRANT ALL ON TABLE applications.obj_runtime_command_receipts TO service_role')
        expect(downSql).toContain('DROP TABLE IF EXISTS applications.obj_runtime_command_receipts')
    })
})
