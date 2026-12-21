import { createRuntimeOrganizationTreasuryMigrationDefinition } from '../../platform/migrations'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('runtime organization treasury migration', () => {
    it('registers a zero-opening scoped account ledger with immutable idempotent movements', () => {
        const migration = createRuntimeOrganizationTreasuryMigrationDefinition
        const upSql = migration.up.map((statement) => statement.sql).join('\n')
        const downSql = migration.down.map((statement) => statement.sql).join('\n')

        expect(migration.version).toBe('1800000000480')
        expect(upSql).toContain('applications.obj_runtime_organization_treasury_accounts')
        expect(upSql).toContain('applications.obj_runtime_organization_treasury_movements')
        expect(upSql).toContain('balance_minor_units BIGINT NOT NULL DEFAULT 0')
        expect(upSql).toContain('balance_minor_units >= 0')
        expect(upSql).toContain('UNIQUE (application_id, workspace_scope, organization_id, currency_code)')
        expect(upSql).toContain('UNIQUE (application_id, operation_id)')
        expect(upSql).not.toContain('runtime_org_treasury_movements_actor_uuid_v7_ck')
        expect(upSql).toContain('BEFORE UPDATE OR DELETE')
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain('FROM PUBLIC, anon, authenticated, service_role')
        expect(upSql).toContain('GRANT SELECT, INSERT ON TABLE applications.obj_runtime_organization_treasury_movements TO service_role')
        expect(upSql).not.toContain('GRANT UPDATE ON TABLE applications.obj_runtime_organization_treasury_movements')
        expect(downSql.indexOf('obj_runtime_organization_treasury_movements')).toBeLessThan(
            downSql.indexOf('obj_runtime_organization_treasury_accounts')
        )
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (entry) => entry.kind === 'sql' && entry.definition.id === migration.id && entry.bootstrapPhase === 'post_schema_generation'
            )
        ).toBe(true)
        expect(applicationsSystemAppDefinition.structureVersion).toBe('0.1.0')
        expect(applicationsSystemAppDefinition.configurationVersion).toBe('0.1.0')
    })
})
