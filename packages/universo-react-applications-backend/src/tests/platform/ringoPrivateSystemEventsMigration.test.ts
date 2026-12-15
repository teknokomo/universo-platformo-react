import { createRingoPrivateSystemEventsMigrationDefinition } from '../../platform/migrations/1800000000460-RingoPrivateSystemEvents.sql'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('Ringo private system event streams migration', () => {
    it('creates isolated recipient streams with platform-only access and no metahub version change', () => {
        const statements = createRingoPrivateSystemEventsMigrationDefinition.up.map(({ sql }) => sql).join('\n')

        expect(createRingoPrivateSystemEventsMigrationDefinition.version).toBe('1800000000460')
        expect(statements).toContain('CREATE TABLE IF NOT EXISTS applications.obj_ringo_system_event_streams')
        expect(statements).toContain('UNIQUE (conversation_id)')
        expect(statements).toContain('recipient_user_id UUID NOT NULL')
        expect(statements).toContain('ringo_system_event_streams_global_scope_uk')
        expect(statements).toContain('ringo_system_event_streams_workspace_scope_uk')
        expect(statements).toContain('ENABLE ROW LEVEL SECURITY')
        expect(statements).toContain('REVOKE ALL ON TABLE applications.obj_ringo_system_event_streams FROM PUBLIC, anon, authenticated')
        expect(statements).toContain('GRANT ALL ON TABLE applications.obj_ringo_system_event_streams TO service_role')
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (entry) => entry.kind === 'sql' && entry.definition.id === createRingoPrivateSystemEventsMigrationDefinition.id
            )
        ).toBe(true)
        expect(applicationsSystemAppDefinition.structureVersion).toBe('0.1.0')
        expect(applicationsSystemAppDefinition.configurationVersion).toBe('0.1.0')
    })

    it('drops indexes and the stream table on rollback', () => {
        const statements = createRingoPrivateSystemEventsMigrationDefinition.down.map(({ sql }) => sql).join('\n')

        expect(statements).toContain('DROP INDEX IF EXISTS applications.ringo_system_event_streams_global_scope_uk')
        expect(statements).toContain('DROP INDEX IF EXISTS applications.ringo_system_event_streams_workspace_scope_uk')
        expect(statements).toContain('DROP TABLE IF EXISTS applications.obj_ringo_system_event_streams')
    })
})
