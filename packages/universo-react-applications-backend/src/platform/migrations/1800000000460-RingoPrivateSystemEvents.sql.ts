import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRingoPrivateSystemEventsMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRingoPrivateSystemEvents1800000000460',
    version: '1800000000460',
    summary: 'Keep source-authored Ringo system events in recipient-private conversation streams',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_ringo_system_event_streams (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    workspace_id UUID,
                    recipient_user_id UUID NOT NULL,
                    conversation_id UUID NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ringo_system_event_streams_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT ringo_system_event_streams_application_uuid_v7_ck CHECK (
                        substring(application_id::text FROM 15 FOR 1) = '7'
                        AND lower(substring(application_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                    ),
                    CONSTRAINT ringo_system_event_streams_workspace_uuid_v7_ck CHECK (
                        workspace_id IS NULL OR (
                            substring(workspace_id::text FROM 15 FOR 1) = '7'
                            AND lower(substring(workspace_id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                        )
                    ),
                    CONSTRAINT ringo_system_event_streams_conversation_uk UNIQUE (conversation_id),
                    CONSTRAINT ringo_system_event_streams_application_fk FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE CASCADE,
                    CONSTRAINT ringo_system_event_streams_conversation_fk FOREIGN KEY (conversation_id)
                        REFERENCES applications.obj_ringo_conversations(id) ON DELETE CASCADE
                )
            `
        },
        { sql: `ALTER TABLE applications.obj_ringo_system_event_streams ENABLE ROW LEVEL SECURITY` },
        {
            sql: `REVOKE ALL ON TABLE applications.obj_ringo_system_event_streams FROM PUBLIC, anon, authenticated`
        },
        { sql: `GRANT ALL ON TABLE applications.obj_ringo_system_event_streams TO service_role` },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_system_event_streams_global_scope_uk
                ON applications.obj_ringo_system_event_streams (application_id, recipient_user_id)
                WHERE workspace_id IS NULL
            `
        },
        {
            sql: `
                CREATE UNIQUE INDEX IF NOT EXISTS ringo_system_event_streams_workspace_scope_uk
                ON applications.obj_ringo_system_event_streams (application_id, workspace_id, recipient_user_id)
                WHERE workspace_id IS NOT NULL
            `
        },
        {
            sql: `
                CREATE INDEX IF NOT EXISTS ringo_system_event_streams_recipient_idx
                ON applications.obj_ringo_system_event_streams (recipient_user_id, application_id, workspace_id)
            `
        }
    ],
    down: [
        { sql: `DROP INDEX IF EXISTS applications.ringo_system_event_streams_recipient_idx` },
        { sql: `DROP INDEX IF EXISTS applications.ringo_system_event_streams_workspace_scope_uk` },
        { sql: `DROP INDEX IF EXISTS applications.ringo_system_event_streams_global_scope_uk` },
        { sql: `DROP TABLE IF EXISTS applications.obj_ringo_system_event_streams` }
    ]
}
