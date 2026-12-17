import { createHash } from 'node:crypto'
import { generateUuidV7, type DbExecutor } from '@universo-react/utils'

const hash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')

/** Appends a source-authored event to one recipient's private, read-only Ringo stream. */
export async function appendPrivateRingoSystemEvent(
    executor: DbExecutor,
    input: {
        applicationId: string
        workspaceId: string | null
        recipientUserId: string
        eventKey: string
        event: Readonly<Record<string, unknown>>
    }
): Promise<void> {
    const streamLockKey = `${input.applicationId}\n${input.workspaceId ?? ''}\n${input.recipientUserId}`
    await executor.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [streamLockKey])

    const streams = await executor.query<{ conversationId: string }>(
        `
        SELECT conversation_id AS "conversationId"
        FROM applications.obj_ringo_system_event_streams
        WHERE application_id = $1
          AND workspace_id IS NOT DISTINCT FROM $2::uuid
          AND recipient_user_id = $3
        LIMIT 1
        FOR UPDATE
        `,
        [input.applicationId, input.workspaceId, input.recipientUserId]
    )

    let conversationId = streams[0]?.conversationId
    if (!conversationId) {
        conversationId = generateUuidV7()
        await executor.query(
            `
            INSERT INTO applications.obj_ringo_conversations (
                id, provider_application_id, workspace_id, created_by, last_sequence, created_at
            )
            VALUES ($1, $2, $3, $4, 0, now())
            `,
            [conversationId, input.applicationId, input.workspaceId, input.recipientUserId]
        )
        await executor.query(
            `
            INSERT INTO applications.obj_ringo_system_event_streams (
                id, application_id, workspace_id, recipient_user_id, conversation_id, created_at
            )
            VALUES ($1, $2, $3, $4, $5, now())
            `,
            [generateUuidV7(), input.applicationId, input.workspaceId, input.recipientUserId, conversationId]
        )
        await executor.query(
            `
            INSERT INTO applications.rel_ringo_conversation_participants (
                id, conversation_id, user_id, joined_by, joined_at, last_read_sequence
            )
            VALUES ($1, $2, $3, $3, now(), 0)
            `,
            [generateUuidV7(), conversationId, input.recipientUserId]
        )
    }

    const lockedConversations = await executor.query<{ id: string }>(
        `SELECT id FROM applications.obj_ringo_conversations WHERE id = $1 FOR UPDATE`,
        [conversationId]
    )
    if (!lockedConversations[0]) throw new Error('Ringo system event stream conversation is missing')

    const eventKeyHash = hash(input.eventKey)
    const existingEvents = await executor.query<{ id: string }>(
        `
        SELECT id
        FROM applications.obj_ringo_messages
        WHERE conversation_id = $1
          AND system_event_key_hash = $2
        LIMIT 1
        `,
        [conversationId, eventKeyHash]
    )
    if (existingEvents[0]) return

    const sequences = await executor.query<{ sequence: string }>(
        `
        UPDATE applications.obj_ringo_conversations
        SET last_sequence = last_sequence + 1
        WHERE id = $1
        RETURNING last_sequence::text AS sequence
        `,
        [conversationId]
    )
    const sequence = sequences[0]?.sequence
    if (!sequence) throw new Error('Ringo system event sequence update returned no row')

    const inserted = await executor.query<{ id: string }>(
        `
        INSERT INTO applications.obj_ringo_messages (
            id, conversation_id, sequence, sender_id, message_body, message_type,
            system_event, system_event_key_hash, idempotency_key_hash, request_fingerprint, created_at
        )
        VALUES ($1, $2, $3::bigint, NULL, '', 'system', $4::jsonb, $5, $5, NULL, now())
        RETURNING id
        `,
        [generateUuidV7(), conversationId, sequence, JSON.stringify(input.event), eventKeyHash]
    )
    if (!inserted[0]) throw new Error('Ringo system event insert returned no row')
}
