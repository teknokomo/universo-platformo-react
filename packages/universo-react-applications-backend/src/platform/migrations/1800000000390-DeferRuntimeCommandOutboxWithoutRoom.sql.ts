import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

/** Adds a non-failure retry reason for durable events waiting on an online room. */
export const deferRuntimeCommandOutboxWithoutRoomMigrationDefinition: SqlMigrationDefinition = {
    id: 'DeferRuntimeCommandOutboxWithoutRoom1800000000390',
    version: '1800000000390',
    summary: 'Keep runtime command events pending while their realtime room is offline',
    up: [
        {
            sql: `
                ALTER TABLE applications.obj_runtime_command_outbox
                DROP CONSTRAINT IF EXISTS runtime_command_outbox_safe_error_code_ck
            `
        },
        {
            sql: `
                ALTER TABLE applications.obj_runtime_command_outbox
                ADD CONSTRAINT runtime_command_outbox_safe_error_code_ck
                CHECK (
                    last_error_code IS NULL
                    OR last_error_code IN ('ROOM_APPLY_FAILED', 'NO_ACTIVE_ROOM', 'ATTEMPTS_EXHAUSTED')
                )
            `
        }
    ],
    down: [
        {
            sql: `
                UPDATE applications.obj_runtime_command_outbox
                SET last_error_code = 'ROOM_APPLY_FAILED'
                WHERE last_error_code = 'NO_ACTIVE_ROOM'
            `
        },
        {
            sql: `
                ALTER TABLE applications.obj_runtime_command_outbox
                DROP CONSTRAINT IF EXISTS runtime_command_outbox_safe_error_code_ck
            `
        },
        {
            sql: `
                ALTER TABLE applications.obj_runtime_command_outbox
                ADD CONSTRAINT runtime_command_outbox_safe_error_code_ck
                CHECK (last_error_code IS NULL OR last_error_code IN ('ROOM_APPLY_FAILED', 'ATTEMPTS_EXHAUSTED'))
            `
        }
    ]
}
