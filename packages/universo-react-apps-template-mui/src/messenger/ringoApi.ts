import { z } from 'zod'
import {
    PLAYCANVAS_RINGO_LIMITS,
    playCanvasRingoAttachmentSchema,
    playCanvasRingoConversationSchema,
    playCanvasRingoConversationPageSchema,
    playCanvasRingoMessagePageSchema,
    playCanvasRingoSendMessageRequestSchema,
    playCanvasRingoSendMessageResultSchema,
    type PlayCanvasRingoAttachment,
    type PlayCanvasRingoAttachmentUpload,
    type PlayCanvasRingoConversation,
    type PlayCanvasRingoMessage
} from '@teknokomo/platformo-react-contracts/playcanvas/ringo'
import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import { fetchWithCsrf, throwAppsApiError } from '../api/client'

const userIdSchema = z.string().uuid()
const localeSchema = z.enum(['en', 'ru'])
const cursorSchema = z.string().min(1).max(512)
export const MAX_RINGO_MESSAGE_CHARACTERS = 20_000

const workspaceOptionSchema = z
    .object({
        workspaceId: uuidV7Schema,
        workspaceName: z.string().trim().min(1).max(512)
    })
    .passthrough()

const availableProviderSchema = z
    .object({
        providerApplicationId: uuidV7Schema,
        providerName: z.string().trim().min(1).max(512),
        providerWorkspaces: z.array(workspaceOptionSchema).max(100)
    })
    .passthrough()

const connectedProviderSchema = z
    .object({
        id: uuidV7Schema,
        providerApplicationId: uuidV7Schema,
        providerName: z.string().trim().min(1).max(512)
    })
    .passthrough()

const participantSchema = z
    .object({
        userId: userIdSchema,
        displayName: z.string().trim().min(1).max(512),
        joinedAt: z.string().datetime({ offset: true })
    })
    .passthrough()

export const ringoProviderPolicySchema = z
    .object({
        retentionDays: z.number().int().min(1).max(3650),
        maxMessagesPerMinute: z.number().int().min(1).max(600),
        maxMessagesPerDay: z.number().int().min(1).max(100000),
        maxMessagesPerConversation: z.number().int().min(1).max(100000),
        maxMessageCharacters: z.number().int().min(1).max(MAX_RINGO_MESSAGE_CHARACTERS),
        maxReadsPerMinute: z.number().int().min(1).max(1200)
    })
    .strict()

const eligibleParticipantSchema = z
    .object({
        userId: userIdSchema,
        displayName: z.string().trim().min(1).max(512)
    })
    .passthrough()

const pageSchema = <TItem extends z.ZodTypeAny>(itemSchema: TItem) =>
    z
        .object({
            items: z.array(itemSchema).max(100),
            nextCursor: cursorSchema.nullable()
        })
        .passthrough()

const availableProvidersSchema = z.array(availableProviderSchema).max(100)
const connectedProvidersSchema = z.array(connectedProviderSchema).max(100)
const conversationsPageSchema = playCanvasRingoConversationPageSchema
const messagesPageSchema = playCanvasRingoMessagePageSchema
const participantsPageSchema = pageSchema(participantSchema)
const eligibleParticipantsSchema = z.array(eligibleParticipantSchema).max(50)

export interface RingoWorkspaceOption {
    workspaceId: string
    workspaceName: string
}

export interface RingoAvailableProvider {
    providerApplicationId: string
    providerName: string
    providerWorkspaces: RingoWorkspaceOption[]
}

export interface RingoConnectedProvider {
    providerApplicationId: string
    providerName: string
}

export type RingoConversation = PlayCanvasRingoConversation
export type RingoMessage = PlayCanvasRingoMessage

export interface RingoParticipant {
    userId: string
    displayName: string
    joinedAt: string
}

export interface RingoEligibleParticipant {
    userId: string
    displayName: string
}

export interface RingoProviderPolicy {
    retentionDays: number
    maxMessagesPerMinute: number
    maxMessagesPerDay: number
    maxMessagesPerConversation: number
    maxMessageCharacters: number
    maxReadsPerMinute: number
}

export interface RingoPage<TItem> {
    items: TItem[]
    nextCursor: string | null
}

export interface RingoApiScope {
    apiBaseUrl: string
    applicationId: string
    workspaceId: string | null
    locale: 'en' | 'ru'
}

export interface RingoApiClient {
    getProviderPolicy(signal?: AbortSignal): Promise<RingoProviderPolicy>
    updateProviderPolicy(policy: RingoProviderPolicy): Promise<RingoProviderPolicy>
    listAvailableProviders(search: string, signal?: AbortSignal): Promise<RingoAvailableProvider[]>
    listConnectedProviders(signal?: AbortSignal): Promise<RingoConnectedProvider[]>
    connectProvider(input: { providerApplicationId: string; providerWorkspaceId?: string }): Promise<void>
    listConversations(input: { cursor: string | null; signal?: AbortSignal }): Promise<RingoPage<RingoConversation>>
    createConversation(providerApplicationId: string): Promise<RingoConversation>
    listMessages(input: { conversationId: string; cursor: string | null; signal?: AbortSignal }): Promise<RingoPage<RingoMessage>>
    sendMessage(input: {
        conversationId: string
        content: string
        idempotencyKey: string
        attachment?: PlayCanvasRingoAttachmentUpload
    }): Promise<RingoMessage>
    downloadAttachment(input: { conversationId: string; attachment: PlayCanvasRingoAttachment }): Promise<Uint8Array>
    listParticipants(input: { conversationId: string; cursor: string | null; signal?: AbortSignal }): Promise<RingoPage<RingoParticipant>>
    listEligibleParticipants(input: { conversationId: string; search: string; signal?: AbortSignal }): Promise<RingoEligibleParticipant[]>
    addParticipant(input: { conversationId: string; participantUserId: string }): Promise<RingoParticipant>
    createOperationId(): string
}

const buildRingoUrl = (scope: RingoApiScope, suffix: string, params: Record<string, string | undefined> = {}): string => {
    const applicationId = uuidV7Schema.parse(scope.applicationId)
    const baseUrl = scope.apiBaseUrl.replace(/\/+$/u, '') || '/api/v1'
    const path = `${baseUrl}/applications/${encodeURIComponent(applicationId)}/ringo${suffix}`
    const url = /^https?:\/\//iu.test(baseUrl) ? new URL(path) : new URL(path, window.location.origin)

    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, value)
    }

    return url.toString()
}

const scopeParams = (scope: RingoApiScope): Record<string, string | undefined> => ({
    workspaceId: scope.workspaceId ? uuidV7Schema.parse(scope.workspaceId) : undefined,
    locale: localeSchema.parse(scope.locale)
})

const parseResponse = async <TSchema extends z.ZodTypeAny>(response: Response, schema: TSchema): Promise<z.infer<TSchema>> => {
    if (!response.ok) await throwAppsApiError(response, 'Ringo request failed')

    let payload: unknown
    try {
        payload = await response.json()
    } catch {
        throw new Error('RINGO_INVALID_RESPONSE')
    }

    const parsed = schema.safeParse(payload)
    if (!parsed.success) throw new Error('RINGO_INVALID_RESPONSE')
    return parsed.data
}

export const ringoQueryKeys = {
    root: (scope: RingoApiScope) => ['ringo', scope.applicationId, scope.workspaceId, scope.locale] as const,
    availableProviders: (scope: RingoApiScope, search: string) => [...ringoQueryKeys.root(scope), 'available-providers', search] as const,
    connectedProviders: (scope: RingoApiScope) => [...ringoQueryKeys.root(scope), 'providers'] as const,
    conversations: (scope: RingoApiScope) => [...ringoQueryKeys.root(scope), 'conversations'] as const,
    messages: (scope: RingoApiScope, conversationId: string) => [...ringoQueryKeys.root(scope), 'messages', conversationId] as const,
    participants: (scope: RingoApiScope, conversationId: string) =>
        [...ringoQueryKeys.root(scope), 'participants', conversationId] as const,
    eligibleParticipants: (scope: RingoApiScope, conversationId: string) =>
        [...ringoQueryKeys.root(scope), 'eligible-participants', conversationId] as const,
    providerPolicy: (scope: RingoApiScope) => [...ringoQueryKeys.root(scope), 'provider-policy'] as const
}

export const createRingoApiClient = (scope: RingoApiScope): RingoApiClient => {
    const locale = localeSchema.parse(scope.locale)
    const normalizedScope = {
        ...scope,
        applicationId: uuidV7Schema.parse(scope.applicationId),
        workspaceId: scope.workspaceId ? uuidV7Schema.parse(scope.workspaceId) : null,
        locale
    }

    const get = async <TSchema extends z.ZodTypeAny>(
        suffix: string,
        schema: TSchema,
        params: Record<string, string | undefined>,
        signal?: AbortSignal
    ): Promise<z.infer<TSchema>> => {
        const response = await fetch(buildRingoUrl(normalizedScope, suffix, params), {
            method: 'GET',
            credentials: 'include',
            ...(signal ? { signal } : {})
        })
        return parseResponse(response, schema)
    }

    const mutate = async <TSchema extends z.ZodTypeAny>(
        method: 'POST' | 'PUT' | 'PATCH',
        suffix: string,
        schema: TSchema,
        body?: unknown,
        headers?: HeadersInit
    ): Promise<z.infer<TSchema>> => {
        const requestHeaders = new Headers(headers)
        const isMultipart = typeof FormData !== 'undefined' && body instanceof FormData
        if (isMultipart) requestHeaders.delete('Content-Type')
        else requestHeaders.set('Content-Type', 'application/json')
        const response = await fetchWithCsrf(
            normalizedScope.apiBaseUrl,
            buildRingoUrl(normalizedScope, suffix, scopeParams(normalizedScope)),
            {
                method,
                headers: requestHeaders,
                credentials: 'include',
                ...(body !== undefined ? { body: isMultipart ? (body as FormData) : JSON.stringify(body) } : {})
            }
        )
        return parseResponse(response, schema)
    }

    return {
        getProviderPolicy(signal) {
            return get('/policy', ringoProviderPolicySchema, scopeParams(normalizedScope), signal)
        },
        updateProviderPolicy(policy) {
            const normalizedPolicy = ringoProviderPolicySchema.parse(policy)
            return mutate('PATCH', '/policy', ringoProviderPolicySchema, normalizedPolicy)
        },
        async listAvailableProviders(search, signal) {
            const normalizedSearch = z.string().trim().max(120).parse(search)
            const providers = await get(
                '/available-providers',
                availableProvidersSchema,
                {
                    ...scopeParams(normalizedScope),
                    search: normalizedSearch
                },
                signal
            )
            return providers.map(({ providerApplicationId, providerName, providerWorkspaces }) => ({
                providerApplicationId,
                providerName,
                providerWorkspaces: providerWorkspaces.map(({ workspaceId, workspaceName }) => ({ workspaceId, workspaceName }))
            }))
        },
        async listConnectedProviders(signal) {
            const providers = await get('/providers', connectedProvidersSchema, scopeParams(normalizedScope), signal)
            return providers.map(({ providerApplicationId, providerName }) => ({ providerApplicationId, providerName }))
        },
        async connectProvider(input) {
            const providerApplicationId = uuidV7Schema.parse(input.providerApplicationId)
            const providerWorkspaceId = input.providerWorkspaceId ? uuidV7Schema.parse(input.providerWorkspaceId) : undefined
            await mutate('POST', '/providers', connectedProviderSchema, {
                providerApplicationId,
                ...(providerWorkspaceId ? { providerWorkspaceId } : {})
            })
        },
        listConversations({ cursor, signal }) {
            return get(
                '/conversations',
                conversationsPageSchema,
                { ...scopeParams(normalizedScope), cursor: cursor === null ? undefined : cursorSchema.parse(cursor), limit: '50' },
                signal
            )
        },
        async createConversation(providerApplicationId) {
            const providerId = uuidV7Schema.parse(providerApplicationId)
            return mutate('POST', `/providers/${encodeURIComponent(providerId)}/conversations`, playCanvasRingoConversationSchema)
        },
        listMessages({ conversationId, cursor, signal }) {
            const id = uuidV7Schema.parse(conversationId)
            return get(
                `/conversations/${encodeURIComponent(id)}/messages`,
                messagesPageSchema,
                { ...scopeParams(normalizedScope), cursor: cursor === null ? undefined : cursorSchema.parse(cursor), limit: '50' },
                signal
            )
        },
        async sendMessage(input) {
            const messageRequest = playCanvasRingoSendMessageRequestSchema.parse(input)
            let body: FormData | { content: string } = { content: messageRequest.content.trim() }
            if (messageRequest.attachment) {
                const formData = new FormData()
                formData.set('content', messageRequest.content.trim())
                const bytes = messageRequest.attachment.content.slice()
                formData.set(
                    'attachment',
                    new Blob([bytes.buffer as ArrayBuffer], { type: messageRequest.attachment.mediaType }),
                    messageRequest.attachment.fileName
                )
                body = formData
            }
            const result = await mutate(
                'POST',
                `/conversations/${encodeURIComponent(messageRequest.conversationId)}/messages`,
                playCanvasRingoSendMessageResultSchema,
                body,
                { 'Idempotency-Key': messageRequest.idempotencyKey }
            )
            const { idempotentReplay: _idempotentReplay, ...message } = result
            return message
        },
        async downloadAttachment(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const attachment = playCanvasRingoAttachmentSchema.parse(input.attachment)
            const response = await fetch(
                buildRingoUrl(
                    normalizedScope,
                    `/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachment.id)}`,
                    scopeParams(normalizedScope)
                ),
                { method: 'GET', credentials: 'include' }
            )
            if (!response.ok) await throwAppsApiError(response, 'Ringo attachment download failed')

            const maximumBytes = PLAYCANVAS_RINGO_LIMITS.maxAttachmentBytes
            if (!Number.isSafeInteger(attachment.byteSize) || attachment.byteSize < 1 || attachment.byteSize > maximumBytes) {
                throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
            }
            const contentLength = response.headers.get('content-length')
            if (contentLength !== null) {
                const declaredBytes = Number(contentLength)
                if (!/^(0|[1-9]\d*)$/u.test(contentLength) || !Number.isSafeInteger(declaredBytes) || declaredBytes > maximumBytes) {
                    await response.body?.cancel().catch(() => undefined)
                    throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
                }
            }

            if (!response.body) throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
            const reader = response.body.getReader()
            const bytes = new Uint8Array(attachment.byteSize)
            let receivedBytes = 0
            try {
                for (;;) {
                    const { done, value } = await reader.read()
                    if (done) break
                    if (!value) continue
                    const nextReceivedBytes = receivedBytes + value.byteLength
                    if (nextReceivedBytes > attachment.byteSize || nextReceivedBytes > maximumBytes) {
                        await reader.cancel().catch(() => undefined)
                        throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
                    }
                    bytes.set(value, receivedBytes)
                    receivedBytes = nextReceivedBytes
                }
            } finally {
                reader.releaseLock()
            }

            if (receivedBytes !== attachment.byteSize) throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
            return bytes
        },
        listParticipants({ conversationId, cursor, signal }) {
            const id = uuidV7Schema.parse(conversationId)
            return get(
                `/conversations/${encodeURIComponent(id)}/participants`,
                participantsPageSchema,
                { ...scopeParams(normalizedScope), cursor: cursor === null ? undefined : cursorSchema.parse(cursor), limit: '100' },
                signal
            )
        },
        listEligibleParticipants({ conversationId, search, signal }) {
            const id = uuidV7Schema.parse(conversationId)
            const normalizedSearch = z.string().trim().min(2).max(120).parse(search)
            return get(
                `/conversations/${encodeURIComponent(id)}/eligible-participants`,
                eligibleParticipantsSchema,
                { ...scopeParams(normalizedScope), search: normalizedSearch, limit: '50' },
                signal
            )
        },
        async addParticipant(input) {
            const conversationId = uuidV7Schema.parse(input.conversationId)
            const participantUserId = userIdSchema.parse(input.participantUserId)
            return mutate(
                'PUT',
                `/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(participantUserId)}`,
                participantSchema
            )
        },
        createOperationId: () => generateUuidV7()
    }
}
