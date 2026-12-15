import { createRuntimeMmoommExplorationJournalMigrationDefinition } from '../../platform/migrations'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('runtime MMOOMM exploration journal platform migration', () => {
    it('creates scoped rate limits and an exact-once journal reward table', () => {
        const upSql = createRuntimeMmoommExplorationJournalMigrationDefinition.up.map((statement) => statement.sql).join('\n')
        const normalizedUpSql = upSql.replace(/\s+/gu, ' ')
        const downSql = createRuntimeMmoommExplorationJournalMigrationDefinition.down.map((statement) => statement.sql).join('\n')

        expect(createRuntimeMmoommExplorationJournalMigrationDefinition.version).toBe('1800000000420')
        expect(upSql).toContain('applications.obj_runtime_mmoomm_exploration_scan_limits')
        expect(upSql).toContain('applications.obj_runtime_mmoomm_exploration_journal')
        expect(upSql).toContain("workspace_scope = 'global'")
        expect(upSql).toContain('UNIQUE (application_id, actor_id, workspace_scope)')
        expect(normalizedUpSql).toContain('UNIQUE (application_id, actor_id, workspace_scope, world_code, site_code)')
        expect(upSql).toContain('UNIQUE (operation_id)')
        expect(upSql).toContain('reward_experience INTEGER NOT NULL')
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain('REVOKE ALL ON TABLE')
        expect(upSql).toContain('TO service_role')
        expect(downSql).toContain('DROP TABLE IF EXISTS applications.obj_runtime_mmoomm_exploration_journal')
        expect(downSql).toContain('DROP TABLE IF EXISTS applications.obj_runtime_mmoomm_exploration_scan_limits')
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (migration) =>
                    migration.kind === 'sql' && migration.definition.id === createRuntimeMmoommExplorationJournalMigrationDefinition.id
            )
        ).toBe(true)
    })
})
