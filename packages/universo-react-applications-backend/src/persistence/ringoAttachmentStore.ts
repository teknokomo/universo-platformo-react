import { generateUuidV7, type DbExecutor } from '@universo-react/utils'
import type { RingoAttachmentMediaType, RingoAttachmentUpload } from '../services/ringoMultipart'

const RINGO_MESSAGE_RETENTION_CUTOFF_SQL = `
    message.created_at >= now() - make_interval(days => COALESCE(
        (
            SELECT policy.retention_days
            FROM applications.obj_ringo_provider_policies policy
            JOIN applications.obj_ringo_conversations conversation
              ON conversation.provider_application_id = policy.provider_application_id
             AND policy.provider_workspace_id IS NOT DISTINCT FROM conversation.workspace_id
            WHERE conversation.id = message.conversation_id
            LIMIT 1
        ),
        90
    ))
`

export interface RingoAttachmentMetadata {
    id: string
    fileName: string
    mediaType: RingoAttachmentMediaType
    byteSize: number
    sha256: string
}

export interface RingoAttachmentRecord extends RingoAttachmentMetadata {
    contentBytes: Buffer
}

export interface RingoMessageAttachmentMetadata extends RingoAttachmentMetadata {
    messageId: string
}

export async function insertRingoAttachment(
    executor: DbExecutor,
    input: { messageId: string; upload: RingoAttachmentUpload }
): Promise<RingoAttachmentMetadata> {
    const rows = await executor.query<RingoAttachmentMetadata>(
        `
        INSERT INTO applications.obj_ringo_attachments (
            id, message_id, file_name, media_type, byte_size, sha256, content_bytes
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING
            id,
            file_name AS "fileName",
            media_type AS "mediaType",
            byte_size AS "byteSize",
            sha256
        `,
        [
            generateUuidV7(),
            input.messageId,
            input.upload.fileName,
            input.upload.mediaType,
            input.upload.content.byteLength,
            input.upload.sha256,
            input.upload.content
        ]
    )
    if (!rows[0]) throw new Error('Ringo attachment insert returned no row')
    return rows[0]
}

export async function listAuthorizedRingoMessageAttachments(
    executor: DbExecutor,
    input: { conversationId: string; actorId: string; messageIds: readonly string[] }
): Promise<RingoMessageAttachmentMetadata[]> {
    if (input.messageIds.length === 0) return []
    return executor.query<RingoMessageAttachmentMetadata>(
        `
        SELECT
            attachment.id,
            attachment.message_id AS "messageId",
            attachment.file_name AS "fileName",
            attachment.media_type AS "mediaType",
            attachment.byte_size AS "byteSize",
            attachment.sha256
        FROM applications.obj_ringo_attachments attachment
        JOIN applications.obj_ringo_messages message ON message.id = attachment.message_id
        JOIN applications.rel_ringo_conversation_participants participant
          ON participant.conversation_id = message.conversation_id
         AND participant.user_id = $2
         AND participant.revoked_at IS NULL
        WHERE message.conversation_id = $1
          AND message.id = ANY($3::uuid[])
          AND message.retention_redacted_at IS NULL
          AND ${RINGO_MESSAGE_RETENTION_CUTOFF_SQL}
        ORDER BY message.sequence ASC, attachment.id ASC
        `,
        [input.conversationId, input.actorId, [...input.messageIds]]
    )
}

export async function findAuthorizedRingoAttachment(
    executor: DbExecutor,
    input: { conversationId: string; actorId: string; attachmentId: string }
): Promise<RingoAttachmentRecord | null> {
    const rows = await executor.query<RingoAttachmentRecord>(
        `
        SELECT
            attachment.id,
            attachment.file_name AS "fileName",
            attachment.media_type AS "mediaType",
            attachment.byte_size AS "byteSize",
            attachment.sha256,
            attachment.content_bytes AS "contentBytes"
        FROM applications.obj_ringo_attachments attachment
        JOIN applications.obj_ringo_messages message ON message.id = attachment.message_id
        JOIN applications.rel_ringo_conversation_participants participant
          ON participant.conversation_id = message.conversation_id
         AND participant.user_id = $3
         AND participant.revoked_at IS NULL
        WHERE attachment.id = $1
          AND message.conversation_id = $2
          AND message.retention_redacted_at IS NULL
          AND ${RINGO_MESSAGE_RETENTION_CUTOFF_SQL}
        LIMIT 1
        `,
        [input.attachmentId, input.conversationId, input.actorId]
    )
    return rows[0] ?? null
}
