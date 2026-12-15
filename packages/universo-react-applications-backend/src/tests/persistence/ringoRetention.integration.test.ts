import { createHash } from 'node:crypto'
import type { Knex } from 'knex'
import { generateUuidV7 } from '@universo-react/utils'
import {
    createIntegrationKnex,
    createTransactionBoundExecutor,
    describeIntegration,
    insertApplication,
    insertApplicationMember,
    withRollback
} from './applicationBotBindings.integrationSupport'
import { RingoMessageExpiredError, RingoService } from '../../services/ringoService'
import { runRingoMessageRetentionCleanup } from '../../services/ringoMessageRetentionMaintenance'

const sha256 = (value: Buffer | string): string => createHash('sha256').update(value).digest('hex')

describeIntegration('Ringo message retention PostgreSQL invariants', () => {
    let knex: Knex

    beforeAll(async () => {
        knex = await createIntegrationKnex()
    })

    afterAll(async () => {
        await knex?.destroy()
    })

    it('deletes uploaded attachment bytes and fingerprints, then denies the expired idempotency replay', async () => {
        await withRollback(knex, async (trx) => {
            const applicationId = await insertApplication(trx)
            const actorId = generateUuidV7()
            await insertApplicationMember(trx, applicationId, actorId)

            const conversationId = generateUuidV7()
            await trx.raw(
                `INSERT INTO applications.obj_ringo_conversations (id, provider_application_id, created_by)
                 VALUES (?, ?, ?)`,
                [conversationId, applicationId, actorId]
            )
            await trx.raw(
                `INSERT INTO applications.rel_ringo_conversation_participants (id, conversation_id, user_id, joined_by)
                 VALUES (?, ?, ?, ?)`,
                [generateUuidV7(), conversationId, actorId, actorId]
            )
            await trx.raw(
                `INSERT INTO applications.obj_ringo_provider_policies (
                    id, provider_application_id, retention_days, created_by, updated_by
                 ) VALUES (?, ?, 1, ?, ?)`,
                [generateUuidV7(), applicationId, actorId, actorId]
            )

            const executor = await createTransactionBoundExecutor(knex, trx)
            const service = new RingoService(executor)
            const content = Buffer.from('retained attachment payload')
            const attachment = {
                fileName: 'retention.txt',
                mediaType: 'text/plain' as const,
                content,
                sha256: sha256(content)
            }
            const idempotencyKey = generateUuidV7()
            const sendInput = {
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey,
                content: 'message with an attachment',
                attachment
            }

            const sent = await service.sendMessage(sendInput)
            expect(sent.attachments).toHaveLength(1)

            const uploaded = await trx.raw(
                `SELECT message.request_fingerprint AS "requestFingerprint",
                        attachment.sha256 AS "attachmentSha256",
                        attachment.content_bytes AS "contentBytes"
                 FROM applications.obj_ringo_messages message
                 JOIN applications.obj_ringo_attachments attachment ON attachment.message_id = message.id
                 WHERE message.id = ?`,
                [sent.id]
            )
            expect(uploaded.rows).toHaveLength(1)
            expect(uploaded.rows[0].requestFingerprint).toMatch(/^[a-f0-9]{64}$/u)
            expect(uploaded.rows[0].attachmentSha256).toBe(attachment.sha256)
            expect(Buffer.from(uploaded.rows[0].contentBytes)).toEqual(content)

            await trx.raw(`UPDATE applications.obj_ringo_messages SET created_at = now() - interval '2 days' WHERE id = ?`, [sent.id])
            await expect(runRingoMessageRetentionCleanup(executor)).resolves.toBe(1)

            const expired = await trx.raw(
                `SELECT request_fingerprint AS "requestFingerprint", retention_redacted_at AS "retentionRedactedAt"
                 FROM applications.obj_ringo_messages WHERE id = ?`,
                [sent.id]
            )
            expect(expired.rows).toHaveLength(1)
            expect(expired.rows[0].requestFingerprint).toBeNull()
            expect(expired.rows[0].retentionRedactedAt).not.toBeNull()

            const removedAttachment = await trx.raw(
                `SELECT content_bytes AS "contentBytes", sha256
                 FROM applications.obj_ringo_attachments WHERE message_id = ?`,
                [sent.id]
            )
            expect(removedAttachment.rows).toEqual([])

            await expect(service.sendMessage(sendInput)).rejects.toBeInstanceOf(RingoMessageExpiredError)

            const replayState = await trx.raw(
                `SELECT COUNT(*)::int AS "messageCount",
                        MAX(conversation.last_sequence)::text AS "lastSequence"
                 FROM applications.obj_ringo_messages message
                 JOIN applications.obj_ringo_conversations conversation ON conversation.id = message.conversation_id
                 WHERE message.conversation_id = ?
                   AND message.sender_id = ?
                   AND message.idempotency_key_hash = ?`,
                [conversationId, actorId, sha256(idempotencyKey)]
            )
            expect(replayState.rows[0]).toEqual({ messageCount: 1, lastSequence: '1' })
            await expect(
                trx.raw(`SELECT id FROM applications.obj_ringo_attachments WHERE message_id = ?`, [sent.id])
            ).resolves.toMatchObject({ rows: [] })
        })
    })
})
