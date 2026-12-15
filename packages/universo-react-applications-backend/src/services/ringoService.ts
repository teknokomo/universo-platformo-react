import { createHash } from 'node:crypto'
import { generateUuidV7, isValidUuid, uuidV7Schema, type DbExecutor } from '@universo-react/utils'
import {
    findAuthorizedRingoAttachment,
    insertRingoAttachment,
    listAuthorizedRingoMessageAttachments,
    type RingoAttachmentMetadata,
    type RingoAttachmentRecord
} from '../persistence/ringoAttachmentStore'
import {
    DEFAULT_RINGO_PROVIDER_POLICY,
    RINGO_PROVIDER_POLICY_BOUNDS,
    countRingoMessageUsage,
    consumeRingoReadRequest,
    getRingoProviderPolicy,
    lockRingoProviderPolicy,
    updateRingoProviderPolicy,
    type RingoProviderPolicy
} from '../persistence/ringoPolicyStore'
import {
    activateRingoProviderLink,
    addAuthorizedRingoParticipant,
    advanceRingoConversationSequence,
    createRingoConversation,
    findRingoMessageByIdempotency,
    insertRingoMessage,
    listAuthorizedRingoConversations,
    listAuthorizedRingoMessages,
    listAuthorizedRingoParticipants,
    listAuthorizedRingoProviderLinks,
    markAuthorizedRingoConversationRead,
    lockAuthorizedRingoConversation,
    isRevokedRingoParticipantSelfReplay,
    revokeAuthorizedRingoParticipant,
    revokeRingoProviderLink,
    type AuthorizedRingoConversation,
    type RingoConversationCursor,
    type RingoConversationRecord,
    type RingoConversationReadStateRecord,
    type RingoMessageRecord,
    type RingoParticipantRecord,
    type RingoProviderListRecord,
    type RingoScope
} from '../persistence/ringoStore'
import { MAX_RINGO_ATTACHMENT_BYTES, type RingoAttachmentUpload } from './ringoMultipart'

const MAX_PAGE_SIZE = 100
const MAX_BIGINT_DECIMAL = '9223372036854775807'

export class RingoAccessDeniedError extends Error {
    constructor() {
        super('Ringo provider access is not available')
        this.name = 'RingoAccessDeniedError'
    }
}

export class RingoNotFoundError extends Error {
    constructor() {
        super('Ringo resource not found')
        this.name = 'RingoNotFoundError'
    }
}

export class RingoIdempotencyConflictError extends Error {
    constructor() {
        super('The idempotency key was already used with different message content')
        this.name = 'RingoIdempotencyConflictError'
    }
}

export class RingoInvalidInputError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'RingoInvalidInputError'
    }
}

export type RingoPolicyLimitCode =
    | 'RINGO_RATE_LIMITED'
    | 'RINGO_READ_RATE_LIMITED'
    | 'RINGO_DAILY_QUOTA_EXCEEDED'
    | 'RINGO_CONVERSATION_QUOTA_EXCEEDED'
    | 'RINGO_MESSAGE_TOO_LONG'

export class RingoPolicyLimitError extends Error {
    constructor(readonly code: RingoPolicyLimitCode) {
        super('Ringo provider policy limit reached')
        this.name = 'RingoPolicyLimitError'
    }
}

export class RingoMessageExpiredError extends Error {
    constructor() {
        super('The message has expired under the provider retention policy')
        this.name = 'RingoMessageExpiredError'
    }
}

export interface RingoPage<T> {
    items: T[]
    nextCursor: string | null
}

export interface RingoMessageProjection {
    id: string
    conversationId: string
    sequence: string
    messageType: 'user' | 'system'
    sender: 'self' | 'other' | 'system'
    content: string
    createdAt: string
    systemEvent: RingoSystemEvent | null
    attachments: RingoAttachmentMetadata[]
}

export interface RingoSendProjection extends RingoMessageProjection {
    idempotentReplay: boolean
}

export type RingoSystemEvent =
    | { type: 'mission_completed'; missionName: { en: string; ru: string }; rewardLabel?: { en: string; ru: string } }
    | { type: 'organization_member_joined'; organizationName: { en: string; ru: string }; memberName: { en: string; ru: string } }

const isValidRingoProviderPolicy = (policy: RingoProviderPolicy): boolean =>
    (Object.keys(RINGO_PROVIDER_POLICY_BOUNDS) as Array<keyof RingoProviderPolicy>).every((key) => {
        const value = policy[key]
        const bounds = RINGO_PROVIDER_POLICY_BOUNDS[key]
        return Number.isSafeInteger(value) && value >= bounds.min && value <= bounds.max
    })

export type RingoParticipantJoinAuthorizer = (
    executor: DbExecutor,
    conversation: Pick<AuthorizedRingoConversation, 'providerApplicationId' | 'workspaceId'>
) => Promise<boolean>

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')
const sha256Bytes = (value: Buffer): string => createHash('sha256').update(value).digest('hex')

type RingoCursorScope = Pick<RingoScope, 'applicationId' | 'actorId' | 'workspaceId'> & { conversationId?: string }

const cursorScopeBinding = (scope: RingoCursorScope): string =>
    sha256(`${scope.applicationId}\n${scope.actorId}\n${scope.workspaceId ?? ''}\n${scope.conversationId ?? ''}`).slice(0, 24)

const encodeToken = (prefix: 'rc1' | 'rm1' | 'rp1', value: string): string =>
    `${prefix}.${Buffer.from(value, 'utf8').toString('base64url')}`

const decodeToken = (prefix: 'rc1' | 'rm1' | 'rp1', cursor: string): string | null => {
    const [receivedPrefix, payload, ...rest] = cursor.split('.')
    if (receivedPrefix !== prefix || !payload || rest.length > 0 || !/^[A-Za-z0-9_-]+$/u.test(payload)) return null
    try {
        const decoded = Buffer.from(payload, 'base64url').toString('utf8')
        return Buffer.from(decoded, 'utf8').toString('base64url') === payload ? decoded : null
    } catch {
        return null
    }
}

export const encodeRingoConversationCursor = (
    conversation: Pick<RingoConversationRecord, 'id' | 'createdAt'>,
    scope: RingoCursorScope
): string => {
    const createdAt = typeof conversation.createdAt === 'string' ? conversation.createdAt : conversation.createdAt.toISOString()
    return encodeToken('rc1', `${createdAt}\n${conversation.id}\n${cursorScopeBinding(scope)}`)
}

export const decodeRingoConversationCursor = (
    cursor: string | null | undefined,
    scope: RingoCursorScope
): RingoConversationCursor | null => {
    if (cursor === undefined || cursor === null || cursor === '') return null
    const decoded = decodeToken('rc1', cursor)
    if (!decoded) throw new RingoInvalidInputError('Invalid conversation cursor')
    const [createdAt, id, receivedBinding, ...rest] = decoded.split('\n')
    const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{3})?Z$/u
    if (
        rest.length > 0 ||
        !createdAt ||
        !timestampPattern.test(createdAt) ||
        !Number.isFinite(Date.parse(createdAt)) ||
        !uuidV7Schema.safeParse(id).success ||
        receivedBinding !== cursorScopeBinding(scope)
    ) {
        throw new RingoInvalidInputError('Invalid conversation cursor')
    }
    return { createdAt, id }
}

export const encodeRingoMessageCursor = (sequence: string, scope: RingoCursorScope): string =>
    encodeToken('rm1', `${sequence}\n${cursorScopeBinding(scope)}`)

export const decodeRingoMessageCursor = (cursor: string | null | undefined, scope: RingoCursorScope): string | null => {
    if (cursor === undefined || cursor === null || cursor === '') return null
    const decoded = decodeToken('rm1', cursor)
    const [sequence, receivedBinding, ...rest] = decoded?.split('\n') ?? []
    if (!sequence || rest.length > 0 || receivedBinding !== cursorScopeBinding(scope) || !/^[1-9][0-9]{0,18}$/u.test(sequence)) {
        throw new RingoInvalidInputError('Invalid message cursor')
    }
    if (sequence.length === MAX_BIGINT_DECIMAL.length && sequence > MAX_BIGINT_DECIMAL) {
        throw new RingoInvalidInputError('Invalid message cursor')
    }
    return sequence
}

export const encodeRingoParticipantCursor = (participant: Pick<RingoParticipantRecord, 'userId'>, scope: RingoCursorScope): string =>
    encodeToken('rp1', `${participant.userId}\n${cursorScopeBinding(scope)}`)

export const decodeRingoParticipantCursor = (cursor: string | null | undefined, scope: RingoCursorScope): string | null => {
    if (cursor === undefined || cursor === null || cursor === '') return null
    const decoded = decodeToken('rp1', cursor)
    const [userId, receivedBinding, ...rest] = decoded?.split('\n') ?? []
    if (!userId || rest.length > 0 || receivedBinding !== cursorScopeBinding(scope) || !isValidUuid(userId)) {
        throw new RingoInvalidInputError('Invalid participant cursor')
    }
    return userId
}

const pageLimit = (limit: number): number => {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
        throw new RingoInvalidInputError(`Page size must be between 1 and ${MAX_PAGE_SIZE}`)
    }
    return limit
}

const isRingoSystemEvent = (value: unknown): value is RingoSystemEvent => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const event = value as Record<string, unknown>
    const localized = (candidate: unknown): candidate is { en: string; ru: string } => {
        if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
        const label = candidate as Record<string, unknown>
        return (
            Object.keys(label).length === 2 &&
            typeof label.en === 'string' &&
            label.en.trim().length > 0 &&
            typeof label.ru === 'string' &&
            label.ru.trim().length > 0
        )
    }
    if (event.type === 'mission_completed') {
        return (
            localized(event.missionName) &&
            (event.rewardLabel === undefined || localized(event.rewardLabel)) &&
            Object.keys(event).every((key) => key === 'type' || key === 'missionName' || key === 'rewardLabel')
        )
    }
    if (event.type === 'organization_member_joined') {
        return (
            localized(event.organizationName) &&
            localized(event.memberName) &&
            Object.keys(event).every((key) => key === 'type' || key === 'organizationName' || key === 'memberName')
        )
    }
    return false
}

const toPublicMessage = (
    message: RingoMessageRecord,
    actorId: string,
    attachments: RingoAttachmentMetadata[] = []
): RingoMessageProjection => {
    const messageType = message.messageType
    const systemEvent = message.systemEvent
    if (messageType === 'system' && !isRingoSystemEvent(systemEvent)) throw new Error('Stored Ringo system event is invalid')
    if (messageType === 'user' && systemEvent !== null) throw new Error('User Ringo message cannot contain a system event')
    if (messageType === 'user' && message.senderId === null) throw new Error('User Ringo message is missing its sender')
    if (messageType === 'system' && (message.senderId !== null || attachments.length > 0)) {
        throw new Error('Stored Ringo system event has invalid sender or attachment state')
    }
    return {
        id: message.id,
        conversationId: message.conversationId,
        sequence: message.sequence,
        messageType,
        sender: messageType === 'system' ? 'system' : message.senderId === actorId ? 'self' : 'other',
        content: message.content,
        createdAt: typeof message.createdAt === 'string' ? new Date(message.createdAt).toISOString() : message.createdAt.toISOString(),
        systemEvent: messageType === 'system' ? (systemEvent as RingoSystemEvent) : null,
        attachments
    }
}

export class RingoService {
    constructor(private readonly executor: DbExecutor) {}

    async getProviderPolicy(scope: RingoScope): Promise<RingoProviderPolicy> {
        return (
            (await getRingoProviderPolicy(this.executor, scope.applicationId, scope.workspaceId)) ?? {
                ...DEFAULT_RINGO_PROVIDER_POLICY
            }
        )
    }

    async updateProviderPolicy(input: RingoScope & RingoProviderPolicy): Promise<RingoProviderPolicy> {
        if (!isValidRingoProviderPolicy(input)) throw new RingoInvalidInputError('Invalid Ringo provider policy')
        return updateRingoProviderPolicy(this.executor, {
            providerApplicationId: input.applicationId,
            providerWorkspaceId: input.workspaceId,
            actorId: input.actorId,
            retentionDays: input.retentionDays,
            maxMessagesPerMinute: input.maxMessagesPerMinute,
            maxMessagesPerDay: input.maxMessagesPerDay,
            maxMessagesPerConversation: input.maxMessagesPerConversation,
            maxMessageCharacters: input.maxMessageCharacters,
            maxReadsPerMinute: input.maxReadsPerMinute
        })
    }

    private async consumeReadBudget(executor: DbExecutor, conversation: AuthorizedRingoConversation, actorId: string): Promise<void> {
        const policy = await lockRingoProviderPolicy(executor, {
            providerApplicationId: conversation.providerApplicationId,
            providerWorkspaceId: conversation.workspaceId,
            actorId
        })
        const consumed = await consumeRingoReadRequest(executor, {
            providerApplicationId: conversation.providerApplicationId,
            providerWorkspaceId: conversation.workspaceId,
            actorId,
            maxReadsPerMinute: policy.maxReadsPerMinute
        })
        if (!consumed) throw new RingoPolicyLimitError('RINGO_READ_RATE_LIMITED')
    }

    listProviders(scope: RingoScope): Promise<RingoProviderListRecord[]> {
        return listAuthorizedRingoProviderLinks(this.executor, scope)
    }

    async activateProviderLink(
        input: RingoScope & { providerApplicationId: string; providerWorkspaceId: string | null }
    ): Promise<RingoProviderListRecord> {
        if (input.applicationId === input.providerApplicationId) {
            throw new RingoInvalidInputError('An application cannot link itself as a Ringo provider')
        }
        const result = await activateRingoProviderLink(this.executor, input)
        if (!result) throw new RingoNotFoundError()
        const displayLink = (await listAuthorizedRingoProviderLinks(this.executor, input, result.id)).find((link) => link.id === result.id)
        if (!displayLink) throw new RingoNotFoundError()
        return displayLink
    }

    async revokeProviderLink(input: RingoScope & { providerApplicationId: string }): Promise<void> {
        const id = await revokeRingoProviderLink(this.executor, input)
        if (!id) throw new RingoNotFoundError()
    }

    async listConversations(input: RingoScope & { cursor?: string | null; limit: number }): Promise<RingoPage<RingoConversationRecord>> {
        const limit = pageLimit(input.limit)
        const cursor = decodeRingoConversationCursor(input.cursor, input)
        const rows = await listAuthorizedRingoConversations(this.executor, input, cursor, limit + 1)
        const hasMore = rows.length > limit
        const items = rows.slice(0, limit)
        return {
            items,
            nextCursor: hasMore && items.length > 0 ? encodeRingoConversationCursor(items[items.length - 1], input) : null
        }
    }

    async createConversation(input: RingoScope & { providerApplicationId: string }): Promise<RingoConversationRecord> {
        const conversation = await this.executor.transaction((tx) => createRingoConversation(tx, input))
        if (!conversation) throw new RingoAccessDeniedError()
        return conversation
    }

    async listMessages(
        input: RingoScope & { conversationId: string; cursor?: string | null; limit: number }
    ): Promise<RingoPage<RingoMessageProjection>> {
        const limit = pageLimit(input.limit)
        const beforeSequence = decodeRingoMessageCursor(input.cursor, input)
        const result = await this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) throw new RingoNotFoundError()
            await this.consumeReadBudget(tx, conversation, input.actorId)
            const rows = await listAuthorizedRingoMessages(tx, input, beforeSequence, limit + 1)
            const visibleRows = rows.slice(0, limit)
            const attachments = await listAuthorizedRingoMessageAttachments(tx, {
                conversationId: input.conversationId,
                actorId: input.actorId,
                messageIds: visibleRows.map(({ id }) => id)
            })
            return { rows, attachments }
        })
        const hasMore = result.rows.length > limit
        const attachmentsByMessageId = new Map<string, RingoAttachmentMetadata[]>()
        for (const attachment of result.attachments) {
            const { messageId, ...metadata } = attachment
            attachmentsByMessageId.set(messageId, [...(attachmentsByMessageId.get(messageId) ?? []), metadata])
        }
        const items = result.rows
            .slice(0, limit)
            .map((message) => toPublicMessage(message, input.actorId, attachmentsByMessageId.get(message.id) ?? []))
        return {
            items,
            nextCursor: hasMore && items.length > 0 ? encodeRingoMessageCursor(items[items.length - 1].sequence, input) : null
        }
    }

    async markConversationRead(
        input: RingoScope & { conversationId: string; sequence: string }
    ): Promise<RingoConversationReadStateRecord> {
        if (!uuidV7Schema.safeParse(input.conversationId).success) {
            throw new RingoInvalidInputError('Conversation ID must be a UUID v7')
        }
        if (
            !/^[1-9][0-9]{0,18}$/u.test(input.sequence) ||
            (input.sequence.length === MAX_BIGINT_DECIMAL.length && input.sequence > MAX_BIGINT_DECIMAL)
        ) {
            throw new RingoInvalidInputError('Read sequence must be a positive PostgreSQL BIGINT')
        }

        const readState = await this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) throw new RingoNotFoundError()
            await this.consumeReadBudget(tx, conversation, input.actorId)
            return markAuthorizedRingoConversationRead(tx, input, input.sequence)
        })
        if (!readState) throw new RingoNotFoundError()
        return readState
    }

    async listParticipants(
        input: RingoScope & { conversationId: string; cursor?: string | null; limit: number }
    ): Promise<RingoPage<RingoParticipantRecord>> {
        const limit = pageLimit(input.limit)
        const afterUserId = decodeRingoParticipantCursor(input.cursor, input)
        const rows = await this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) throw new RingoNotFoundError()
            await this.consumeReadBudget(tx, conversation, input.actorId)
            return listAuthorizedRingoParticipants(tx, input, afterUserId, limit + 1)
        })
        const hasMore = rows.length > limit
        const items = rows.slice(0, limit)
        return {
            items,
            nextCursor: hasMore && items.length > 0 ? encodeRingoParticipantCursor(items[items.length - 1], input) : null
        }
    }

    async addParticipant(
        input: RingoScope & { conversationId: string; participantUserId: string },
        authorizeJoin: RingoParticipantJoinAuthorizer
    ): Promise<RingoParticipantRecord> {
        return this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) throw new RingoNotFoundError()
            if (!(await authorizeJoin(tx, conversation))) throw new RingoNotFoundError()
            const participant = await addAuthorizedRingoParticipant(tx, input, input.participantUserId)
            if (!participant) throw new RingoNotFoundError()
            return participant
        })
    }

    async revokeParticipant(input: RingoScope & { conversationId: string; participantUserId: string }): Promise<void> {
        await this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) {
                if (input.participantUserId === input.actorId && (await isRevokedRingoParticipantSelfReplay(tx, input))) {
                    return
                }
                throw new RingoNotFoundError()
            }
            if (!(await revokeAuthorizedRingoParticipant(tx, input, input.participantUserId))) {
                throw new RingoNotFoundError()
            }
        })
    }

    async sendMessage(
        input: RingoScope & { conversationId: string; idempotencyKey: string; content: string; attachment?: RingoAttachmentUpload }
    ): Promise<RingoSendProjection> {
        if (!uuidV7Schema.safeParse(input.conversationId).success) {
            throw new RingoInvalidInputError('Conversation ID must be a UUID v7')
        }
        if (!uuidV7Schema.safeParse(input.idempotencyKey).success) {
            throw new RingoInvalidInputError('Idempotency key must be a UUID v7')
        }
        if (input.content.length < 1 || input.content.length > 20000 || input.content.trim().length === 0) {
            throw new RingoInvalidInputError('Message content must contain 1 to 20000 non-blank characters')
        }
        if (input.attachment) {
            if (
                !Buffer.isBuffer(input.attachment.content) ||
                input.attachment.content.byteLength < 1 ||
                input.attachment.content.byteLength > MAX_RINGO_ATTACHMENT_BYTES ||
                sha256Bytes(input.attachment.content) !== input.attachment.sha256
            ) {
                throw new RingoInvalidInputError('Ringo attachment integrity or size validation failed')
            }
        }
        const idempotencyKeyHash = sha256(input.idempotencyKey)
        const requestFingerprint = input.attachment
            ? sha256(
                  JSON.stringify([
                      input.content,
                      input.attachment.fileName,
                      input.attachment.mediaType,
                      input.attachment.content.byteLength,
                      input.attachment.sha256
                  ])
              )
            : sha256(input.content)

        return this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) throw new RingoNotFoundError()
            if (conversation.isSystemEventStream) throw new RingoNotFoundError()

            const policy = await lockRingoProviderPolicy(tx, {
                providerApplicationId: conversation.providerApplicationId,
                providerWorkspaceId: conversation.workspaceId,
                actorId: input.actorId
            })

            const existing = await findRingoMessageByIdempotency(tx, input.conversationId, input.actorId, idempotencyKeyHash)
            if (existing) {
                if (existing.retentionExpired || existing.requestFingerprint === null) throw new RingoMessageExpiredError()
                if (existing.requestFingerprint !== requestFingerprint) throw new RingoIdempotencyConflictError()
                const attachments = await listAuthorizedRingoMessageAttachments(tx, {
                    conversationId: input.conversationId,
                    actorId: input.actorId,
                    messageIds: [existing.id]
                })
                return {
                    ...toPublicMessage(
                        existing,
                        input.actorId,
                        attachments.map(({ messageId: _messageId, ...metadata }) => metadata)
                    ),
                    idempotentReplay: true
                }
            }

            if (input.content.length > policy.maxMessageCharacters) {
                throw new RingoPolicyLimitError('RINGO_MESSAGE_TOO_LONG')
            }

            const usage = await countRingoMessageUsage(tx, {
                providerApplicationId: conversation.providerApplicationId,
                providerWorkspaceId: conversation.workspaceId,
                actorId: input.actorId,
                conversationId: input.conversationId,
                retentionDays: policy.retentionDays
            })
            if (Number(usage.messagesLastMinute) >= policy.maxMessagesPerMinute) {
                throw new RingoPolicyLimitError('RINGO_RATE_LIMITED')
            }
            if (Number(usage.messagesToday) >= policy.maxMessagesPerDay) {
                throw new RingoPolicyLimitError('RINGO_DAILY_QUOTA_EXCEEDED')
            }
            if (Number(usage.messagesInConversation) >= policy.maxMessagesPerConversation) {
                throw new RingoPolicyLimitError('RINGO_CONVERSATION_QUOTA_EXCEEDED')
            }

            const sequence = await advanceRingoConversationSequence(tx, input.conversationId)
            if (!sequence) throw new Error('Ringo conversation sequence update returned no row')
            const message = await insertRingoMessage(tx, {
                id: generateUuidV7(),
                conversationId: input.conversationId,
                sequence,
                actorId: input.actorId,
                content: input.content,
                idempotencyKeyHash,
                requestFingerprint
            })
            if (!message) throw new Error('Ringo message insert returned no row')
            const attachment = input.attachment
                ? await insertRingoAttachment(tx, { messageId: message.id, upload: input.attachment })
                : null

            return { ...toPublicMessage(message, input.actorId, attachment ? [attachment] : []), idempotentReplay: false }
        })
    }

    async getAttachment(input: RingoScope & { conversationId: string; attachmentId: string }): Promise<RingoAttachmentRecord> {
        if (!uuidV7Schema.safeParse(input.attachmentId).success) throw new RingoInvalidInputError('Attachment ID must be a UUID v7')
        return this.executor.transaction(async (tx) => {
            const conversation = await lockAuthorizedRingoConversation(tx, input)
            if (!conversation) throw new RingoNotFoundError()
            const attachment = await findAuthorizedRingoAttachment(tx, input)
            if (!attachment) throw new RingoNotFoundError()
            return attachment
        })
    }
}
