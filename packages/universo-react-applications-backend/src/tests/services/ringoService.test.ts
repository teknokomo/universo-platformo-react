import { createHash } from 'node:crypto'
import type { DbExecutor } from '@universo-react/utils'
import {
    decodeRingoMessageCursor,
    decodeRingoConversationCursor,
    decodeRingoParticipantCursor,
    encodeRingoMessageCursor,
    encodeRingoConversationCursor,
    encodeRingoParticipantCursor,
    RingoIdempotencyConflictError,
    RingoInvalidInputError,
    RingoMessageExpiredError,
    RingoNotFoundError,
    RingoPolicyLimitError,
    RingoService
} from '../../services/ringoService'
import type { RingoAttachmentUpload } from '../../services/ringoMultipart'

const actorId = '019b0000-0000-7000-8000-000000000001'
const otherActorId = '019b0000-0000-7000-8000-000000000101'
const applicationId = '019b0000-0000-7000-8000-000000000002'
const providerApplicationId = '019b0000-0000-7000-8000-000000000004'
const conversationId = '019b0000-0000-7000-8000-000000000003'
const policy = {
    retentionDays: 90,
    maxMessagesPerMinute: 20,
    maxMessagesPerDay: 1000,
    maxMessagesPerConversation: 5000,
    maxMessageCharacters: 20000,
    maxReadsPerMinute: 60
}

const fingerprint = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex')

const attachmentFingerprint = (content: string, attachment: RingoAttachmentUpload): string =>
    createHash('sha256')
        .update(
            JSON.stringify([content, attachment.fileName, attachment.mediaType, attachment.content.byteLength, attachment.sha256]),
            'utf8'
        )
        .digest('hex')

const makeAttachment = (overrides: Partial<RingoAttachmentUpload> = {}): RingoAttachmentUpload => {
    const content = Buffer.from('same attachment bytes')
    return {
        fileName: 'brief.txt',
        mediaType: 'text/plain',
        content,
        sha256: createHash('sha256').update(content).digest('hex'),
        ...overrides
    }
}

const mockAuthorizedConversation = (query: jest.Mock): void => {
    query
        .mockResolvedValueOnce([{ conversationId, applicationId, providerApplicationId, workspaceId: null, actorId }])
        .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000005' }])
}

const mockLockedPolicy = (query: jest.Mock, overrides: Partial<typeof policy> = {}): void => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...policy, ...overrides }])
}

const mockSendStart = (query: jest.Mock, policyOverrides: Partial<typeof policy> = {}): void => {
    mockAuthorizedConversation(query)
    mockLockedPolicy(query, policyOverrides)
}

describe('RingoService', () => {
    let query: jest.Mock
    let executor: DbExecutor

    beforeEach(() => {
        query = jest.fn()
        const transaction = jest.fn(async (callback: (tx: DbExecutor) => Promise<unknown>) => callback(executor))
        executor = { query, transaction, isReleased: () => false } as unknown as DbExecutor
    })

    it('returns a localized provider label after activating a provider link', async () => {
        const linkId = '019b0000-0000-7000-8000-000000000005'
        query
            .mockResolvedValueOnce([
                { id: linkId, providerApplicationId, capability: 'messaging.conversations', contractVersion: '2', workspaceId: null }
            ])
            .mockResolvedValueOnce([
                {
                    id: linkId,
                    providerApplicationId,
                    capability: 'messaging.conversations',
                    contractVersion: '2',
                    workspaceId: null,
                    providerName: 'Ринго'
                }
            ])

        const result = await new RingoService(executor).activateProviderLink({
            applicationId,
            providerApplicationId,
            providerWorkspaceId: null,
            actorId,
            workspaceId: null,
            locale: 'ru'
        })

        expect(result).toMatchObject({ id: linkId, providerApplicationId, providerName: 'Ринго' })
        expect(query.mock.calls[1]?.[0]).toContain('provider.name')
        expect(query.mock.calls[1]?.[1]).toContain('ru')
    })

    it('authorizes the current participant and provider link before persisting a new message', async () => {
        const content = 'hello provider'
        const createdAt = new Date('2026-12-06T10:00:00.000Z')
        mockSendStart(query)
        query
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ messagesLastMinute: '0', messagesToday: '0', messagesInConversation: '0' }])
            .mockResolvedValueOnce([{ sequence: '1' }])
            .mockResolvedValueOnce([
                {
                    id: '019b0000-0000-7000-8000-000000000006',
                    conversationId,
                    sequence: '1',
                    senderId: actorId,
                    content,
                    createdAt,
                    requestFingerprint: fingerprint(content)
                }
            ])

        const result = await new RingoService(executor).sendMessage({
            applicationId,
            conversationId,
            actorId,
            workspaceId: null,
            idempotencyKey: '019b0000-0000-7000-8000-000000000201',
            content
        })

        expect(result).toMatchObject({ conversationId, sequence: '1', sender: 'self', content, idempotentReplay: false })
        expect(result).not.toHaveProperty('senderId')
        expect(result).not.toHaveProperty('senderName')
        expect(result).not.toHaveProperty('requestFingerprint')
        expect(query.mock.calls[0][0]).toContain('applications.rel_ringo_provider_links')
        expect(query.mock.calls[0][0]).toContain('applications.rel_ringo_conversation_participants')
        expect(query.mock.calls[0][0]).not.toContain('provider_member')
        expect(query.mock.calls[0][0]).toContain('c.provider_application_id = $3')
        expect(query.mock.calls[0][0]).toContain('participant.user_id = $1')
        expect(query.mock.calls[1][0]).toContain('FOR UPDATE OF l')
        expect(query.mock.calls[6][0]).toContain('SET last_sequence = last_sequence + 1')
        expect(query.mock.calls[7][0]).toContain('INSERT INTO applications.obj_ringo_messages')
        expect(query.mock.calls[7][1]).toEqual(
            expect.arrayContaining([actorId, content, fingerprint('019b0000-0000-7000-8000-000000000201'), fingerprint(content)])
        )
    })

    it('enforces the provider conversation quota before advancing message order', async () => {
        mockSendStart(query, { maxMessagesPerConversation: 1 })
        query
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ messagesLastMinute: '0', messagesToday: '0', messagesInConversation: '1' }])

        await expect(
            new RingoService(executor).sendMessage({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey: '019b0000-0000-7000-8000-000000000203',
                content: 'next message'
            })
        ).rejects.toMatchObject({ code: 'RINGO_CONVERSATION_QUOTA_EXCEEDED' })
        expect(query).toHaveBeenCalledTimes(6)
    })

    it('does not allow users to send messages to private system-event streams', async () => {
        query.mockResolvedValueOnce([
            {
                conversationId,
                applicationId,
                providerApplicationId: applicationId,
                workspaceId: null,
                actorId,
                isSystemEventStream: true
            }
        ])

        await expect(
            new RingoService(executor).sendMessage({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey: '019b0000-0000-7000-8000-000000000204',
                content: 'forged event'
            })
        ).rejects.toBeInstanceOf(RingoNotFoundError)
        expect(query).toHaveBeenCalledTimes(1)
    })

    it('rejects a non-UUIDv7 idempotency key before opening a database transaction', async () => {
        await expect(
            new RingoService(executor).sendMessage({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey: 'retry-key',
                content: 'hello'
            })
        ).rejects.toBeInstanceOf(RingoInvalidInputError)
        expect(query).not.toHaveBeenCalled()
        expect(executor.transaction).not.toHaveBeenCalled()
    })

    it('projects message authors as self or other without exposing profile identity', async () => {
        mockAuthorizedConversation(query)
        mockLockedPolicy(query)
        query
            .mockResolvedValueOnce([{ requestCount: 1 }])
            .mockResolvedValueOnce([
                {
                    id: '019b0000-0000-7000-8000-000000000106',
                    conversationId,
                    sequence: '2',
                    senderId: otherActorId,
                    content: 'from another participant',
                    createdAt: new Date('2026-12-06T10:00:00.000Z'),
                    requestFingerprint: fingerprint('from another participant')
                }
            ])
            .mockResolvedValueOnce([])

        const page = await new RingoService(executor).listMessages({
            applicationId,
            conversationId,
            actorId,
            workspaceId: null,
            limit: 25
        })

        expect(page.items[0]).toMatchObject({ sender: 'other', content: 'from another participant' })
        expect(page.items[0]).not.toHaveProperty('senderId')
        expect(page.items[0]).not.toHaveProperty('senderName')
        expect(JSON.stringify(page)).not.toContain(otherActorId)
        expect(JSON.stringify(page)).not.toContain('Private Profile Nickname')
    })

    it('enforces the configured history-read budget before loading message rows', async () => {
        mockAuthorizedConversation(query)
        mockLockedPolicy(query, { maxReadsPerMinute: 1 })
        query.mockResolvedValueOnce([])

        await expect(
            new RingoService(executor).listMessages({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                limit: 25
            })
        ).rejects.toBeInstanceOf(RingoPolicyLimitError)

        expect(query.mock.calls[4]?.[0]).toContain('ON CONFLICT (provider_application_id, actor_id, window_started_at)')
        expect(query).toHaveBeenCalledTimes(5)
    })

    it('replays a matching idempotency key without advancing message order', async () => {
        const content = 'already persisted'
        mockSendStart(query)
        query
            .mockResolvedValueOnce([
                {
                    id: '019b0000-0000-7000-8000-000000000006',
                    conversationId,
                    sequence: '7',
                    senderId: actorId,
                    content,
                    createdAt: new Date('2026-12-06T10:00:00.000Z'),
                    requestFingerprint: fingerprint(content)
                }
            ])
            .mockResolvedValueOnce([])

        const result = await new RingoService(executor).sendMessage({
            applicationId,
            conversationId,
            actorId,
            workspaceId: null,
            idempotencyKey: '019b0000-0000-7000-8000-000000000202',
            content
        })

        expect(result).toMatchObject({ sequence: '7', idempotentReplay: true })
        expect(query).toHaveBeenCalledTimes(6)
    })

    it.each([
        ['filename', { fileName: 'renamed.txt' }],
        ['mediaType', { mediaType: 'application/pdf' as const }]
    ])('rejects an attachment retry with the same bytes and changed %s', async (_field, override) => {
        const content = 'attachment message'
        const originalAttachment = makeAttachment()
        const retryAttachment = makeAttachment(override)
        expect(retryAttachment.content).toEqual(originalAttachment.content)
        expect(retryAttachment.sha256).toBe(originalAttachment.sha256)
        mockSendStart(query)
        query.mockResolvedValueOnce([
            {
                id: '019b0000-0000-7000-8000-000000000006',
                conversationId,
                sequence: '7',
                senderId: actorId,
                content,
                createdAt: new Date('2026-12-06T10:00:00.000Z'),
                requestFingerprint: attachmentFingerprint(content, originalAttachment)
            }
        ])

        await expect(
            new RingoService(executor).sendMessage({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey: '019b0000-0000-7000-8000-000000000205',
                content,
                attachment: retryAttachment
            })
        ).rejects.toBeInstanceOf(RingoIdempotencyConflictError)
        expect(query).toHaveBeenCalledTimes(5)
    })

    it('replays an attachment with the exact same metadata and payload', async () => {
        const content = 'attachment message'
        const attachment = makeAttachment()
        mockSendStart(query)
        query
            .mockResolvedValueOnce([
                {
                    id: '019b0000-0000-7000-8000-000000000006',
                    conversationId,
                    sequence: '7',
                    senderId: actorId,
                    content,
                    createdAt: new Date('2026-12-06T10:00:00.000Z'),
                    requestFingerprint: attachmentFingerprint(content, attachment)
                }
            ])
            .mockResolvedValueOnce([
                {
                    id: '019b0000-0000-7000-8000-000000000306',
                    messageId: '019b0000-0000-7000-8000-000000000006',
                    fileName: attachment.fileName,
                    mediaType: attachment.mediaType,
                    byteSize: attachment.content.byteLength,
                    sha256: attachment.sha256
                }
            ])

        const result = await new RingoService(executor).sendMessage({
            applicationId,
            conversationId,
            actorId,
            workspaceId: null,
            idempotencyKey: '019b0000-0000-7000-8000-000000000206',
            content,
            attachment
        })

        expect(result).toMatchObject({
            sequence: '7',
            idempotentReplay: true,
            attachments: [
                {
                    id: '019b0000-0000-7000-8000-000000000306',
                    fileName: attachment.fileName,
                    mediaType: attachment.mediaType,
                    byteSize: attachment.content.byteLength,
                    sha256: attachment.sha256
                }
            ]
        })
        expect(result.attachments[0]).not.toHaveProperty('messageId')
        expect(query).toHaveBeenCalledTimes(6)
        expect(query.mock.calls.some(([sql]) => String(sql).includes('SET last_sequence = last_sequence + 1'))).toBe(false)
    })

    it('rejects a redacted idempotency retry before comparing its erased fingerprint', async () => {
        mockSendStart(query)
        query.mockResolvedValueOnce([
            {
                id: '019b0000-0000-7000-8000-000000000006',
                conversationId,
                sequence: '7',
                senderId: actorId,
                content: '[expired]',
                createdAt: new Date('2026-12-06T10:00:00.000Z'),
                requestFingerprint: null,
                retentionExpired: true
            }
        ])

        await expect(
            new RingoService(executor).sendMessage({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey: '019b0000-0000-7000-8000-000000000204',
                content: 'retry after retention'
            })
        ).rejects.toBeInstanceOf(RingoMessageExpiredError)
        expect(query).toHaveBeenCalledTimes(5)
    })

    it('rejects idempotency key reuse with different content', async () => {
        mockSendStart(query)
        query.mockResolvedValueOnce([
            {
                id: '019b0000-0000-7000-8000-000000000006',
                conversationId,
                sequence: '7',
                senderId: actorId,
                content: 'first body',
                createdAt: new Date('2026-12-06T10:00:00.000Z'),
                requestFingerprint: fingerprint('first body')
            }
        ])

        await expect(
            new RingoService(executor).sendMessage({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                idempotencyKey: '019b0000-0000-7000-8000-000000000203',
                content: 'different body'
            })
        ).rejects.toBeInstanceOf(RingoIdempotencyConflictError)
        expect(query).toHaveBeenCalledTimes(5)
    })

    it('round-trips an opaque message cursor and rejects malformed input', () => {
        const cursorScope = { applicationId, actorId, workspaceId: null, conversationId }
        const cursor = encodeRingoMessageCursor('42', cursorScope)
        expect(cursor).not.toBe('42')
        expect(decodeRingoMessageCursor(cursor, cursorScope)).toBe('42')
        expect(() => decodeRingoMessageCursor(cursor, { ...cursorScope, applicationId: providerApplicationId })).toThrow()
        expect(() => decodeRingoMessageCursor('rm1.not-a-valid-payload', cursorScope)).toThrow()
    })

    it('preserves timestamp precision in conversation cursors', () => {
        const createdAt = '2026-12-06T10:00:00.123456Z'
        const cursor = encodeRingoConversationCursor(
            {
                id: conversationId,
                createdAt
            },
            { applicationId, actorId, workspaceId: null }
        )

        expect(decodeRingoConversationCursor(cursor, { applicationId, actorId, workspaceId: null })).toEqual({
            createdAt,
            id: conversationId
        })
        expect(() => decodeRingoConversationCursor(cursor, { applicationId: providerApplicationId, actorId, workspaceId: null })).toThrow()
    })

    it('adds an explicitly invited active application member idempotently', async () => {
        const participantUserId = '019b0000-0000-7000-8000-000000000101'
        query
            .mockResolvedValueOnce([
                {
                    conversationId,
                    applicationId,
                    providerApplicationId: applicationId,
                    workspaceId: null,
                    actorId
                }
            ])
            .mockResolvedValueOnce([
                {
                    userId: participantUserId,
                    displayName: 'Second Pilot',
                    joinedAt: new Date('2026-12-06T10:00:00.000Z')
                }
            ])

        const participant = await new RingoService(executor).addParticipant(
            {
                applicationId,
                conversationId,
                participantUserId,
                actorId,
                workspaceId: null,
                locale: 'en'
            },
            async () => true
        )

        expect(participant).toMatchObject({ userId: participantUserId, displayName: 'Second Pilot' })
        expect(query.mock.calls[0][0]).toContain('participant.revoked_at IS NULL')
        expect(query.mock.calls[1][0]).toContain('ON CONFLICT (conversation_id, user_id) DO UPDATE')
    })

    it('rejects an invite when the target application or workspace authorizer denies access', async () => {
        query
            .mockResolvedValueOnce([
                {
                    conversationId,
                    applicationId,
                    providerApplicationId,
                    workspaceId: null,
                    actorId
                }
            ])
            .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000109' }])
        const authorizeJoin = jest.fn(async () => false)

        await expect(
            new RingoService(executor).addParticipant(
                {
                    applicationId,
                    conversationId,
                    participantUserId: otherActorId,
                    actorId,
                    workspaceId: null,
                    locale: 'en'
                },
                authorizeJoin
            )
        ).rejects.toBeInstanceOf(RingoNotFoundError)

        expect(authorizeJoin).toHaveBeenCalledTimes(1)
        expect(query).toHaveBeenCalledTimes(2)
    })

    it('allows a provider-workspace member to join through an authorized consumer participant invite', async () => {
        const participantUserId = '019b0000-0000-7000-8000-000000000107'
        query
            .mockResolvedValueOnce([
                {
                    conversationId,
                    applicationId,
                    providerApplicationId,
                    workspaceId: '019b0000-0000-7000-8000-000000000105',
                    actorId
                }
            ])
            .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000108' }])
            .mockResolvedValueOnce([
                {
                    userId: participantUserId,
                    displayName: 'Provider Pilot',
                    joinedAt: new Date('2026-12-06T10:00:00.000Z')
                }
            ])
        const authorizeJoin = jest.fn(async () => true)

        const participant = await new RingoService(executor).addParticipant(
            {
                applicationId,
                conversationId,
                participantUserId,
                actorId,
                workspaceId: null,
                locale: 'en'
            },
            authorizeJoin
        )

        expect(participant.userId).toBe(participantUserId)
        expect(authorizeJoin).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({ providerApplicationId, workspaceId: '019b0000-0000-7000-8000-000000000105' })
        )
        expect(query.mock.calls[0][0]).not.toContain('provider_member')
        expect(query.mock.calls[2][0]).toContain('target_provider_member AS')
    })

    it('soft-revokes a participant and makes repeated self-leave idempotent', async () => {
        query
            .mockResolvedValueOnce([
                {
                    conversationId,
                    applicationId,
                    providerApplicationId: applicationId,
                    workspaceId: null,
                    actorId
                }
            ])
            .mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000102' }])

        await new RingoService(executor).revokeParticipant({
            applicationId,
            conversationId,
            participantUserId: actorId,
            actorId,
            workspaceId: null
        })
        expect(query.mock.calls[1][0]).toContain('SET revoked_at = COALESCE(target.revoked_at, now())')

        query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: '019b0000-0000-7000-8000-000000000102' }])
        await expect(
            new RingoService(executor).revokeParticipant({
                applicationId,
                conversationId,
                participantUserId: actorId,
                actorId,
                workspaceId: null
            })
        ).resolves.toBeUndefined()
        expect(query.mock.calls[3][0]).toContain('participant.revoked_at IS NOT NULL')
    })

    it('encodes participant pagination cursors without exposing a plain cursor value', () => {
        const cursorScope = { applicationId, actorId, workspaceId: null, conversationId }
        const participantUserId = '550e8400-e29b-41d4-a716-446655440010'
        const cursor = encodeRingoParticipantCursor({ userId: participantUserId }, cursorScope)
        expect(cursor).not.toContain(participantUserId)
        expect(decodeRingoParticipantCursor(cursor, cursorScope)).toBe(participantUserId)
        expect(() =>
            decodeRingoParticipantCursor(cursor, { ...cursorScope, workspaceId: '019b0000-0000-7000-8000-000000000105' })
        ).toThrow()
        expect(() => decodeRingoParticipantCursor('rp1.bad-cursor', cursorScope)).toThrow()
    })

    it('marks the greatest authorized visible message sequence as read and returns the remaining unread count', async () => {
        query
            .mockResolvedValueOnce([
                {
                    conversationId,
                    applicationId,
                    providerApplicationId: applicationId,
                    workspaceId: null,
                    actorId
                }
            ])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([policy])
            .mockResolvedValueOnce([{ requestCount: 1 }])
            .mockResolvedValueOnce([{ lastReadSequence: '7', unreadCount: 2 }])

        await expect(
            new RingoService(executor).markConversationRead({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                sequence: '7'
            })
        ).resolves.toEqual({ lastReadSequence: '7', unreadCount: 2 })

        expect(query).toHaveBeenCalledTimes(5)
        expect(query.mock.calls[4]?.[0]).toContain('message.sequence = $3::bigint')
        expect(query.mock.calls[4]?.[1]).toEqual([conversationId, actorId, '7', 90])
    })

    it('rejects zero and out-of-range read sequences before database access', async () => {
        const service = new RingoService(executor)

        await expect(
            service.markConversationRead({ applicationId, conversationId, actorId, workspaceId: null, sequence: '0' })
        ).rejects.toBeInstanceOf(RingoInvalidInputError)
        await expect(
            service.markConversationRead({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                sequence: '9223372036854775808'
            })
        ).rejects.toBeInstanceOf(RingoInvalidInputError)
        expect(query).not.toHaveBeenCalled()
    })

    it('does not advance read state when the target sequence is not a visible conversation message', async () => {
        query.mockResolvedValueOnce([
            {
                conversationId,
                applicationId,
                providerApplicationId: applicationId,
                workspaceId: null,
                actorId
            }
        ])
        query.mockResolvedValueOnce([])
        query.mockResolvedValueOnce([policy])
        query.mockResolvedValueOnce([{ requestCount: 1 }])
        query.mockResolvedValueOnce([])

        await expect(
            new RingoService(executor).markConversationRead({
                applicationId,
                conversationId,
                actorId,
                workspaceId: null,
                sequence: '9'
            })
        ).rejects.toBeInstanceOf(RingoNotFoundError)
        expect(query).toHaveBeenCalledTimes(5)
    })
})
