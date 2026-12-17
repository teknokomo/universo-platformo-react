import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRingoApiClient } from '../ringoApi'

const applicationId = '018f22aa-7b2c-7abc-8abc-123456789012'
const providerApplicationId = '018f22aa-7b2c-7abc-8abc-123456789013'
const providerWorkspaceId = '018f22aa-7b2c-7abc-8abc-123456789014'
const consumerWorkspaceId = '018f22aa-7b2c-7abc-8abc-123456789015'
const conversationId = '018f22aa-7b2c-7abc-8abc-123456789016'
const messageId = '018f22aa-7b2c-7abc-8abc-123456789017'
const idempotencyKey = '018f22aa-7b2c-7abc-8abc-123456789018'
const participantUserId = '550e8400-e29b-41d4-a716-446655440011'

const jsonResponse = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
    vi.unstubAllGlobals()
    window.sessionStorage.removeItem('up.auth.csrf')
})

describe('Ringo API client', () => {
    it('loads and updates the strict owner policy DTO', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const policy = {
            retentionDays: 90,
            maxMessagesPerMinute: 20,
            maxMessagesPerDay: 1000,
            maxMessagesPerConversation: 5000,
            maxMessageCharacters: 20000,
            maxReadsPerMinute: 60
        }
        const fetchMock = vi.fn(async () => jsonResponse(policy))
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'ru' })
        await expect(client.getProviderPolicy()).resolves.toEqual(policy)
        await expect(client.updateProviderPolicy({ ...policy, maxReadsPerMinute: 75 })).resolves.toEqual(policy)

        const readRequest = fetchMock.mock.calls[0]!
        expect(new URL(String(readRequest[0])).pathname).toBe(`/api/v1/applications/${applicationId}/ringo/policy`)
        expect(new URL(String(readRequest[0])).searchParams.get('locale')).toBe('ru')
        const updateRequest = fetchMock.mock.calls[1]!
        expect(updateRequest[1]?.method).toBe('PATCH')
        expect(new Headers(updateRequest[1]?.headers).get('X-CSRF-Token')).toBe('test-csrf')
        expect(JSON.parse(String(updateRequest[1]?.body))).toEqual({ ...policy, maxReadsPerMinute: 75 })
    })

    it('uses the available-provider DTO and connects with the selected provider workspace', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input))
            if (url.pathname.endsWith('/available-providers')) {
                return jsonResponse([
                    {
                        providerApplicationId,
                        providerName: 'Ringo Support',
                        providerWorkspaces: [{ workspaceId: providerWorkspaceId, workspaceName: 'Support team' }]
                    }
                ])
            }
            if (url.pathname.endsWith('/ringo/providers')) {
                return jsonResponse({
                    id: conversationId,
                    providerApplicationId,
                    capability: 'ringo.conversations',
                    contractVersion: '2',
                    providerName: 'Ringo Support'
                })
            }
            throw new Error(`Unexpected request: ${url.pathname} ${init?.method ?? 'GET'}`)
        })
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({
            apiBaseUrl: '/api/v1',
            applicationId,
            workspaceId: consumerWorkspaceId,
            locale: 'ru'
        })

        await expect(client.listAvailableProviders('Ringo')).resolves.toEqual([
            {
                providerApplicationId,
                providerName: 'Ringo Support',
                providerWorkspaces: [{ workspaceId: providerWorkspaceId, workspaceName: 'Support team' }]
            }
        ])
        await client.connectProvider({ providerApplicationId, providerWorkspaceId })

        const availableRequest = fetchMock.mock.calls[0]!
        const availableUrl = new URL(String(availableRequest[0]))
        expect(availableUrl.pathname).toBe(`/api/v1/applications/${applicationId}/ringo/available-providers`)
        expect(availableUrl.searchParams.get('search')).toBe('Ringo')
        expect(availableUrl.searchParams.get('workspaceId')).toBe(consumerWorkspaceId)
        expect(availableUrl.searchParams.get('locale')).toBe('ru')

        const connectRequest = fetchMock.mock.calls[1]!
        const connectUrl = new URL(String(connectRequest[0]))
        expect(connectUrl.pathname).toBe(`/api/v1/applications/${applicationId}/ringo/providers`)
        expect(connectUrl.searchParams.get('workspaceId')).toBe(consumerWorkspaceId)
        expect(connectUrl.searchParams.get('locale')).toBe('ru')
        expect(connectRequest[1]?.method).toBe('POST')
        expect(new Headers(connectRequest[1]?.headers).get('X-CSRF-Token')).toBe('test-csrf')
        expect(JSON.parse(String(connectRequest[1]?.body))).toEqual({ providerApplicationId, providerWorkspaceId })
    })

    it('sends the idempotency key in the header and validates the strict v2 message DTO', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const fetchMock = vi.fn(async () =>
            jsonResponse({
                id: messageId,
                conversationId,
                sequence: '4',
                messageType: 'user',
                sender: 'self',
                content: 'Hello',
                createdAt: '2026-12-06T10:00:00.000Z',
                systemEvent: null,
                attachments: [],
                idempotentReplay: false
            })
        )
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'en' })
        await client.sendMessage({ conversationId, content: ' Hello ', idempotencyKey })

        const [input, init] = fetchMock.mock.calls[0]!
        const url = new URL(String(input))
        expect(url.pathname).toBe(`/api/v1/applications/${applicationId}/ringo/conversations/${conversationId}/messages`)
        expect(init?.method).toBe('POST')
        expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(idempotencyKey)
        expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
        expect(JSON.parse(String(init?.body))).toEqual({ content: 'Hello' })
    })

    it('uploads attachment bytes as multipart without overriding the browser boundary', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const fetchMock = vi.fn(async () =>
            jsonResponse({
                id: messageId,
                conversationId,
                sequence: '4',
                messageType: 'user',
                sender: 'self',
                content: 'See the report',
                createdAt: '2026-12-06T10:00:00.000Z',
                systemEvent: null,
                attachments: [{ id: messageId, fileName: 'report.txt', mediaType: 'text/plain', byteSize: 3, sha256: 'a'.repeat(64) }],
                idempotentReplay: false
            })
        )
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'en' })
        await client.sendMessage({
            conversationId,
            content: 'See the report',
            idempotencyKey,
            attachment: { fileName: 'report.txt', mediaType: 'text/plain', content: new Uint8Array([97, 98, 99]) }
        })

        const [, init] = fetchMock.mock.calls[0]!
        const headers = new Headers(init?.headers)
        expect(headers.get('Idempotency-Key')).toBe(idempotencyKey)
        expect(headers.get('X-CSRF-Token')).toBe('test-csrf')
        expect(headers.has('Content-Type')).toBe(false)
        expect(init?.body).toBeInstanceOf(FormData)
        expect((init?.body as FormData).get('content')).toBe('See the report')
        expect((init?.body as FormData).get('attachment')).toBeInstanceOf(Blob)
    })

    it('preserves system event DTOs and downloads only the declared attachment size', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input))
            if (url.pathname.endsWith('/messages')) {
                return jsonResponse({
                    items: [
                        {
                            id: messageId,
                            conversationId,
                            sequence: '4',
                            messageType: 'system',
                            sender: 'system',
                            content: '',
                            createdAt: '2026-12-06T10:00:00.000Z',
                            systemEvent: { type: 'mission_completed', missionName: { en: 'First flight', ru: 'Первый полёт' } },
                            attachments: []
                        }
                    ],
                    nextCursor: null
                })
            }
            return new Response(new Uint8Array([97, 98, 99]), { status: 200 })
        })
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'en' })
        const page = await client.listMessages({ conversationId, cursor: null })
        expect(page.items[0]).toMatchObject({ messageType: 'system', systemEvent: { type: 'mission_completed' } })

        await expect(
            client.downloadAttachment({
                conversationId,
                attachment: { id: messageId, fileName: 'report.txt', mediaType: 'text/plain', byteSize: 3, sha256: 'a'.repeat(64) }
            })
        ).resolves.toEqual(new Uint8Array([97, 98, 99]))
        expect(new URL(String(fetchMock.mock.calls[1]?.[0])).pathname).toBe(
            `/api/v1/applications/${applicationId}/ringo/conversations/${conversationId}/attachments/${messageId}`
        )
    })

    it('omits a provider workspace when discovery says the provider does not use workspaces', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input))
            if (url.pathname.endsWith('/available-providers')) {
                return jsonResponse([{ providerApplicationId, providerName: 'Ringo Direct', providerWorkspaces: [] }])
            }
            return jsonResponse({
                id: conversationId,
                providerApplicationId,
                capability: 'ringo.conversations',
                contractVersion: '2',
                providerName: 'Ringo Direct'
            })
        })
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'en' })
        const [available] = await client.listAvailableProviders('')
        if (!available) throw new Error('Expected a workspace-free Ringo provider')
        expect(available.providerWorkspaces).toEqual([])
        await client.connectProvider({ providerApplicationId: available.providerApplicationId })

        expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ providerApplicationId })
    })

    it('bounds attachment downloads before consuming oversized response bodies', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        let oversizedBodyCancelled = false
        const oversizedBody = new ReadableStream<Uint8Array>({
            cancel() {
                oversizedBodyCancelled = true
            }
        })
        const oversizedHeaderResponse = {
            ok: true,
            headers: new Headers({ 'content-length': String(5 * 1024 * 1024 + 1) }),
            body: oversizedBody
        } as Response
        const oversizedStreamResponse = new Response(new Uint8Array([1, 2, 3, 4]))
        const fetchMock = vi.fn().mockResolvedValueOnce(oversizedHeaderResponse).mockResolvedValueOnce(oversizedStreamResponse)
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'en' })
        const baseAttachment = { id: messageId, fileName: 'report.txt', mediaType: 'text/plain' as const, sha256: 'a'.repeat(64) }

        await expect(client.downloadAttachment({ conversationId, attachment: { ...baseAttachment, byteSize: 1 } })).rejects.toThrow(
            'RINGO_ATTACHMENT_RESPONSE_INVALID'
        )
        expect(oversizedBodyCancelled).toBe(true)

        await expect(client.downloadAttachment({ conversationId, attachment: { ...baseAttachment, byteSize: 3 } })).rejects.toThrow(
            'RINGO_ATTACHMENT_RESPONSE_INVALID'
        )
    })

    it('adds an eligible participant through the existing PUT endpoint', async () => {
        window.sessionStorage.setItem('up.auth.csrf', 'test-csrf')
        const fetchMock = vi.fn(async () =>
            jsonResponse({
                userId: participantUserId,
                displayName: 'Alex Morgan',
                joinedAt: '2026-12-06T10:00:00.000Z'
            })
        )
        vi.stubGlobal('fetch', fetchMock)

        const client = createRingoApiClient({ apiBaseUrl: '/api/v1', applicationId, workspaceId: null, locale: 'en' })
        await client.addParticipant({ conversationId, participantUserId })

        const [input, init] = fetchMock.mock.calls[0]!
        expect(new URL(String(input)).pathname).toBe(
            `/api/v1/applications/${applicationId}/ringo/conversations/${conversationId}/participants/${participantUserId}`
        )
        expect(init?.method).toBe('PUT')
        expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('test-csrf')
    })
})
