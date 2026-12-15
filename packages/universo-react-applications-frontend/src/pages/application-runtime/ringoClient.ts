import { z } from 'zod'
import type { AxiosRequestConfig } from 'axios'
import {
    PLAYCANVAS_RINGO_LIMITS,
    playCanvasRingoMessagePageSchema,
    playCanvasRingoMessageSchema,
    playCanvasRingoSendMessageRequestSchema,
    playCanvasRingoSendMessageResultSchema,
    type PlayCanvasRingoAttachmentUpload,
    type PlayCanvasRingoMessage
} from '@teknokomo/platformo-react-contracts/playcanvas/ringo'
import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import apiClient from '../../api/apiClient'

export interface MmoommRingoProviderView {
    providerApplicationId: string
    providerName: string
}

export interface MmoommRingoConversationView {
    id: string
    providerApplicationId: string
    providerName: string
    workspaceName: string | null
    unreadCount: number
    isSystemEventStream: boolean
    createdAt: string
}

export interface MmoommRingoReadStateView {
    lastReadSequence: string
    unreadCount: number
}

export type MmoommRingoMessageView = PlayCanvasRingoMessage

export interface MmoommRingoParticipantView {
    userId: string
    displayName: string
    joinedAt: string
}

export interface MmoommRingoEligibleParticipantView {
    userId: string
    displayName: string
}

export interface MmoommRingoPageView<Item> {
    items: Item[]
    nextCursor: string | null
}

export interface MmoommBrowserRingoClient {
    listProviders(): Promise<MmoommRingoProviderView[]>
    listConversations(cursor: string | null): Promise<MmoommRingoPageView<MmoommRingoConversationView>>
    markConversationRead(input: { conversationId: string; sequence: string }): Promise<MmoommRingoReadStateView>
    createConversation(providerApplicationId: string): Promise<MmoommRingoConversationView>
    listMessages(input: {
        conversationId: string
        cursor: string | null
        limit: number
    }): Promise<MmoommRingoPageView<MmoommRingoMessageView>>
    listParticipants(input: {
        conversationId: string
        cursor: string | null
        limit: number
    }): Promise<MmoommRingoPageView<MmoommRingoParticipantView>>
    listEligibleParticipants(input: { conversationId: string; search: string }): Promise<MmoommRingoEligibleParticipantView[]>
    addParticipant(input: { conversationId: string; participantUserId: string }): Promise<MmoommRingoParticipantView>
    sendMessage(input: {
        conversationId: string
        content: string
        idempotencyKey: string
        attachment?: PlayCanvasRingoAttachmentUpload
    }): Promise<MmoommRingoMessageView>
    downloadAttachment(input: { conversationId: string; attachmentId: string }): Promise<Uint8Array>
    createOperationId(): string
    dispose(): void
}

const userIdSchema = z.string().uuid()
const localeSchema = z.enum(['en', 'ru'])
const cursorSchema = z.string().min(1).max(512)
const MAX_BIGINT_DECIMAL = '9223372036854775807'
const sequenceSchema = z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,18})$/u)
    .refine((value) => value.length < MAX_BIGINT_DECIMAL.length || value <= MAX_BIGINT_DECIMAL)
const readSequenceSchema = sequenceSchema.refine((value) => value !== '0' && (value.length < 19 || value <= '9223372036854775807'))
const unreadCountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const participantSchema = z
    .object({
        userId: userIdSchema,
        displayName: z.string().trim().min(1).max(512),
        joinedAt: z.string().datetime({ offset: true })
    })
    .strict()
const eligibleParticipantSchema = z
    .object({
        userId: userIdSchema,
        displayName: z.string().trim().min(1).max(512)
    })
    .strict()
const providerSchema = z
    .object({
        providerApplicationId: uuidV7Schema,
        providerName: z.string().trim().min(1).max(512)
    })
    .passthrough()
const conversationSchema = z
    .object({
        id: uuidV7Schema,
        providerApplicationId: uuidV7Schema,
        providerName: z.string().trim().min(1).max(512),
        workspaceName: z.string().trim().max(512).nullable(),
        lastSequence: sequenceSchema,
        unreadCount: unreadCountSchema,
        isSystemEventStream: z.boolean(),
        createdAt: z.string().datetime({ offset: true })
    })
    .passthrough()
const conversationPageSchema = z.object({ items: z.array(conversationSchema).max(100), nextCursor: cursorSchema.nullable() }).passthrough()
const messagePageSchema = playCanvasRingoMessagePageSchema
const participantPageSchema = z.object({ items: z.array(participantSchema).max(100), nextCursor: cursorSchema.nullable() }).strict()
const sendResultSchema = playCanvasRingoSendMessageResultSchema
const readStateSchema = z.object({ lastReadSequence: readSequenceSchema, unreadCount: unreadCountSchema }).strict()

const parseResponse = <TSchema extends z.ZodTypeAny>(schema: TSchema, value: unknown): z.infer<TSchema> => {
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw new Error('RINGO_RESPONSE_INVALID')
    return parsed.data
}

const asConversation = (value: z.infer<typeof conversationSchema>): MmoommRingoConversationView => ({
    id: value.id,
    providerApplicationId: value.providerApplicationId,
    providerName: value.providerName,
    workspaceName: value.workspaceName,
    unreadCount: value.unreadCount,
    isSystemEventStream: value.isSystemEventStream,
    createdAt: value.createdAt
})

export const createMmoommBrowserRingoClient = (options: {
    applicationId: string
    workspaceId: string | null
    locale: 'en' | 'ru'
}): MmoommBrowserRingoClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const workspaceId = options.workspaceId === null ? null : uuidV7Schema.parse(options.workspaceId)
    const locale = localeSchema.parse(options.locale)
    const controllers = new Set<AbortController>()
    let disposed = false

    const request = async function <T>(
        method: 'get' | 'post' | 'put',
        path: string,
        config: AxiosRequestConfig = {},
        body?: unknown
    ): Promise<T> {
        if (disposed) throw new Error('RINGO_CLIENT_DISPOSED')
        const controller = new AbortController()
        controllers.add(controller)
        try {
            const response =
                method === 'get'
                    ? await apiClient.get<T>(path, { ...config, signal: controller.signal })
                    : method === 'put'
                    ? await apiClient.put<T>(path, body, { ...config, signal: controller.signal })
                    : await apiClient.post<T>(path, body, { ...config, signal: controller.signal })
            if (disposed) throw new Error('RINGO_CLIENT_DISPOSED')
            return response.data
        } finally {
            controllers.delete(controller)
        }
    }

    const scopedParams = (extra: Record<string, string | number | undefined> = {}) => ({
        ...extra,
        ...(workspaceId ? { workspaceId } : {}),
        locale
    })

    const basePath = `/applications/${encodeURIComponent(applicationId)}/ringo`

    const client: MmoommBrowserRingoClient = {
        async listProviders() {
            const result = await request<unknown>('get', `${basePath}/providers`, { params: scopedParams() })
            const parsed = parseResponse(z.array(providerSchema).max(100), result)
            return parsed.map(({ providerApplicationId, providerName }) => ({ providerApplicationId, providerName }))
        },
        async listConversations(cursor) {
            const result = await request<unknown>('get', `${basePath}/conversations`, {
                params: scopedParams({ cursor: cursor ?? undefined, limit: 50 })
            })
            const page = parseResponse(conversationPageSchema, result)
            return {
                items: page.items.map(asConversation),
                nextCursor: page.nextCursor
            }
        },
        async markConversationRead(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const sequence = readSequenceSchema.parse(input.sequence)
            const response = await request<unknown>(
                'post',
                `${basePath}/conversations/${encodeURIComponent(conversationId)}/read`,
                { params: scopedParams() },
                { sequence }
            )
            return parseResponse(readStateSchema, response)
        },
        async createConversation(providerApplicationId) {
            const providerId = uuidV7Schema.parse(providerApplicationId)
            const response = await request<unknown>('post', `${basePath}/providers/${encodeURIComponent(providerId)}/conversations`, {
                params: scopedParams()
            })
            return asConversation(parseResponse(conversationSchema, response))
        },
        async listMessages(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const limit = z.number().int().min(1).max(100).parse(input.limit)
            const cursor = input.cursor === null ? undefined : cursorSchema.parse(input.cursor)
            const response = await request<unknown>('get', `${basePath}/conversations/${encodeURIComponent(conversationId)}/messages`, {
                params: scopedParams({ cursor, limit })
            })
            return parseResponse(messagePageSchema, response)
        },
        async listParticipants(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const limit = z.number().int().min(1).max(100).parse(input.limit)
            const cursor = input.cursor === null ? undefined : cursorSchema.parse(input.cursor)
            const response = await request<unknown>('get', `${basePath}/conversations/${encodeURIComponent(conversationId)}/participants`, {
                params: scopedParams({ cursor, limit })
            })
            return parseResponse(participantPageSchema, response)
        },
        async listEligibleParticipants(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const search = z.string().trim().min(2).max(120).parse(input.search)
            const response = await request<unknown>(
                'get',
                `${basePath}/conversations/${encodeURIComponent(conversationId)}/eligible-participants`,
                { params: scopedParams({ search, limit: 50 }) }
            )
            return parseResponse(z.array(eligibleParticipantSchema).max(50), response)
        },
        async addParticipant(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const participantUserId = userIdSchema.parse(input.participantUserId)
            const response = await request<unknown>(
                'put',
                `${basePath}/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(participantUserId)}`,
                { params: scopedParams() }
            )
            return parseResponse(participantSchema, response)
        },
        async sendMessage(input) {
            const messageRequest = playCanvasRingoSendMessageRequestSchema.parse(input)
            const body: FormData | { content: string } = (() => {
                if (!messageRequest.attachment) return { content: messageRequest.content }
                const formData = new FormData()
                formData.set('content', messageRequest.content)
                const bytes = messageRequest.attachment.content.slice()
                formData.set(
                    'attachment',
                    new Blob([bytes.buffer as ArrayBuffer], { type: messageRequest.attachment.mediaType }),
                    messageRequest.attachment.fileName
                )
                return formData
            })()
            const result = await request<unknown>(
                'post',
                `${basePath}/conversations/${encodeURIComponent(messageRequest.conversationId)}/messages`,
                {
                    params: scopedParams(),
                    headers: {
                        'Idempotency-Key': messageRequest.idempotencyKey,
                        ...(messageRequest.attachment ? { 'Content-Type': false } : {})
                    }
                },
                body
            )
            const { idempotentReplay: _idempotentReplay, ...message } = parseResponse(sendResultSchema, result)
            return parseResponse(playCanvasRingoMessageSchema, message)
        },
        async downloadAttachment(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const attachmentId = uuidV7Schema.parse(input.attachmentId)
            const result = await request<unknown>(
                'get',
                `${basePath}/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachmentId)}`,
                { params: scopedParams(), responseType: 'arraybuffer' }
            )
            if (
                !(result instanceof ArrayBuffer) ||
                result.byteLength < 1 ||
                result.byteLength > PLAYCANVAS_RINGO_LIMITS.maxAttachmentBytes
            ) {
                throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
            }
            return new Uint8Array(result)
        },
        createOperationId: () => generateUuidV7(),
        dispose: () => {
            if (disposed) return
            disposed = true
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }

    return client
}
