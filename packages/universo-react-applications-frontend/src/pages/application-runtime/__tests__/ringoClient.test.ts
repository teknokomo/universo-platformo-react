import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn()
}))

vi.mock('../../../api/apiClient', () => ({ default: apiMocks }))

import apiClient from '../../../api/apiClient'
import { createMmoommBrowserRingoClient } from '../ringoClient'

const applicationId = '019a8a78-7b8f-7c1d-a111-222233334444'
const workspaceId = '019a8a78-7b8f-7c1d-a111-222233334445'
const conversationId = '019a8a78-7b8f-7c1d-a111-222233334446'
const attachmentId = '019a8a78-7b8f-7c1d-a111-222233334447'
const idempotencyKey = '019a8a78-7b8f-7c1d-a111-222233334448'

describe('authenticated Ringo runtime client read state', () => {
    beforeEach(() => vi.clearAllMocks())

    it('uses the shared authorized conversation and read-state API with the same workspace scope', async () => {
        apiMocks.get.mockResolvedValueOnce({
            data: {
                items: [
                    {
                        id: conversationId,
                        providerApplicationId: applicationId,
                        providerName: 'Support',
                        workspaceName: 'Operations',
                        lastSequence: '5',
                        unreadCount: 3,
                        isSystemEventStream: false,
                        createdAt: '2026-12-07T10:00:00.000Z'
                    }
                ],
                nextCursor: null
            }
        })
        apiMocks.post.mockResolvedValueOnce({ data: { lastReadSequence: '5', unreadCount: 0 } })

        const client = createMmoommBrowserRingoClient({ applicationId, workspaceId, locale: 'ru' })
        await expect(client.listConversations(null)).resolves.toMatchObject({
            items: [{ id: conversationId, unreadCount: 3 }],
            nextCursor: null
        })
        await expect(client.markConversationRead({ conversationId, sequence: '5' })).resolves.toEqual({
            lastReadSequence: '5',
            unreadCount: 0
        })

        expect(apiClient.get).toHaveBeenCalledWith(
            `/applications/${applicationId}/ringo/conversations`,
            expect.objectContaining({ params: expect.objectContaining({ workspaceId, locale: 'ru' }) })
        )
        expect(apiClient.post).toHaveBeenCalledWith(
            `/applications/${applicationId}/ringo/conversations/${conversationId}/read`,
            { sequence: '5' },
            expect.objectContaining({ params: expect.objectContaining({ workspaceId, locale: 'ru' }) })
        )
    })

    it('rejects zero as a read target before sending a request', async () => {
        const client = createMmoommBrowserRingoClient({ applicationId, workspaceId: null, locale: 'en' })

        await expect(client.markConversationRead({ conversationId, sequence: '0' })).rejects.toThrow()
        expect(apiClient.post).not.toHaveBeenCalled()
    })

    it('preserves shared v2 system-event and attachment DTOs from message pages', async () => {
        apiMocks.get.mockResolvedValueOnce({
            data: {
                items: [
                    {
                        id: attachmentId,
                        conversationId,
                        sequence: '8',
                        messageType: 'user',
                        sender: 'other',
                        content: 'See the report',
                        createdAt: '2026-12-07T10:00:00.000Z',
                        systemEvent: null,
                        attachments: [
                            {
                                id: attachmentId,
                                fileName: 'report.txt',
                                mediaType: 'text/plain',
                                byteSize: 3,
                                sha256: 'a'.repeat(64)
                            }
                        ]
                    },
                    {
                        id: '019a8a78-7b8f-7c1d-a111-222233334449',
                        conversationId,
                        sequence: '9',
                        messageType: 'system',
                        sender: 'system',
                        content: '',
                        createdAt: '2026-12-07T10:01:00.000Z',
                        systemEvent: {
                            type: 'mission_completed',
                            missionName: { en: 'First flight', ru: 'Первый полёт' }
                        },
                        attachments: []
                    }
                ],
                nextCursor: null
            }
        })

        const client = createMmoommBrowserRingoClient({ applicationId, workspaceId, locale: 'en' })
        const page = await client.listMessages({ conversationId, cursor: null, limit: 50 })

        expect(page.items[0]).toMatchObject({ messageType: 'user', attachments: [{ fileName: 'report.txt' }] })
        expect(page.items[1]).toMatchObject({ messageType: 'system', systemEvent: { type: 'mission_completed' } })
    })

    it('sends attachment content as bounded multipart data with the idempotency key in the header', async () => {
        apiMocks.post.mockResolvedValueOnce({
            data: {
                id: attachmentId,
                conversationId,
                sequence: '8',
                messageType: 'user',
                sender: 'self',
                content: 'See the report',
                createdAt: '2026-12-07T10:00:00.000Z',
                systemEvent: null,
                attachments: [
                    {
                        id: attachmentId,
                        fileName: 'report.txt',
                        mediaType: 'text/plain',
                        byteSize: 3,
                        sha256: 'a'.repeat(64)
                    }
                ],
                idempotentReplay: false
            }
        })
        const client = createMmoommBrowserRingoClient({ applicationId, workspaceId, locale: 'en' })
        const message = await client.sendMessage({
            conversationId,
            content: 'See the report',
            idempotencyKey,
            attachment: { fileName: 'report.txt', mediaType: 'text/plain', content: new Uint8Array([97, 98, 99]) }
        })

        const [, body, config] = apiMocks.post.mock.calls[0]
        expect(body).toBeInstanceOf(FormData)
        expect((body as FormData).get('content')).toBe('See the report')
        expect((body as FormData).get('attachment')).toBeInstanceOf(Blob)
        expect(config).toMatchObject({
            headers: { 'Idempotency-Key': idempotencyKey, 'Content-Type': false },
            params: { workspaceId, locale: 'en' }
        })
        expect(message).toMatchObject({ messageType: 'user', attachments: [{ fileName: 'report.txt' }] })
    })

    it('downloads authenticated attachment bytes and rejects oversized responses', async () => {
        apiMocks.get.mockResolvedValueOnce({ data: new Uint8Array([97, 98, 99]).buffer })
        const client = createMmoommBrowserRingoClient({ applicationId, workspaceId, locale: 'ru' })

        await expect(client.downloadAttachment({ conversationId, attachmentId })).resolves.toEqual(new Uint8Array([97, 98, 99]))
        expect(apiClient.get).toHaveBeenCalledWith(
            `/applications/${applicationId}/ringo/conversations/${conversationId}/attachments/${attachmentId}`,
            expect.objectContaining({
                params: expect.objectContaining({ workspaceId, locale: 'ru' }),
                responseType: 'arraybuffer'
            })
        )

        apiMocks.get.mockResolvedValueOnce({ data: new ArrayBuffer(5 * 1024 * 1024 + 1) })
        await expect(client.downloadAttachment({ conversationId, attachmentId })).rejects.toThrow('RINGO_ATTACHMENT_RESPONSE_INVALID')
    })
})
