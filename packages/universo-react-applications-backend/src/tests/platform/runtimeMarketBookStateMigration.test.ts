import { createRuntimeMarketBookStateMigrationDefinition } from '../../platform/migrations'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('runtime market book state migration', () => {
    it('registers a JSON state and compare-and-set revision for each scoped market book', () => {
        const migration = createRuntimeMarketBookStateMigrationDefinition
        const upSql = migration.up.map((statement) => statement.sql).join('\n')
        const downSql = migration.down.map((statement) => statement.sql).join('\n')

        expect(migration.version).toBe('1800000000490')
        expect(upSql).toContain('applications.obj_runtime_market_book_states')
        expect(upSql).toContain('state JSONB NOT NULL')
        expect(upSql).toContain('revision BIGINT NOT NULL')
        expect(upSql).toContain("jsonb_typeof(state) = 'object'")
        expect(upSql).toContain("jsonb_typeof(state->'revision') = 'number'")
        expect(upSql).toContain('UNIQUE (')
        expect(upSql).toContain('application_id, workspace_scope, market_code, asset_code, currency_code')
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain('FROM PUBLIC, anon, authenticated, service_role')
        expect(upSql).toContain('GRANT SELECT, INSERT, UPDATE ON TABLE applications.obj_runtime_market_book_states TO service_role')
        expect(downSql).toContain('DROP TABLE IF EXISTS applications.obj_runtime_market_book_states')
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (entry) => entry.kind === 'sql' && entry.definition.id === migration.id && entry.bootstrapPhase === 'post_schema_generation'
            )
        ).toBe(true)
    })
})
