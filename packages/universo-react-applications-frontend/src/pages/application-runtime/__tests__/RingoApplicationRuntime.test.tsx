import { createInstance, type Resource } from 'i18next'
import type { ReactNode } from 'react'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getApplicationsTranslations } from '../../../i18n'
import type { MmoommBrowserRingoClient } from '../ringoClient'

const ringoMocks = vi.hoisted(() => ({
    createClient: vi.fn(),
    client: {
        listProviders: vi.fn(),
        listConversations: vi.fn(),
        markConversationRead: vi.fn(),
        createConversation: vi.fn(),
        listMessages: vi.fn(),
        listParticipants: vi.fn(),
        listEligibleParticipants: vi.fn(),
        addParticipant: vi.fn(),
        sendMessage: vi.fn(),
        downloadAttachment: vi.fn(),
        createOperationId: vi.fn(),
        dispose: vi.fn()
    }
}))

vi.mock('../ringoClient', () => ({
    createMmoommBrowserRingoClient: ringoMocks.createClient
}))

vi.mock('@universo-react/apps-template-mui', () => ({
    AppMainLayout: ({ children }: { children: ReactNode }) => <div data-testid='app-main-layout'>{children}</div>,
    RuntimeAppearanceInjector: () => null
}))

import { createMmoommBrowserRingoClient } from '../ringoClient'
import { RingoApplicationRuntime } from '../RingoApplicationRuntime'

const APPLICATION_ID = '019a8a78-7b8f-7c1d-a111-222233334444'
const WORKSPACE_ID = '019a8a78-7b8f-7c1d-a111-222233334445'
const SECOND_APPLICATION_ID = '019a8a78-7b8f-7c1d-a111-222233334453'
const SECOND_WORKSPACE_ID = '019a8a78-7b8f-7c1d-a111-222233334454'
const CONVERSATION_ID = '019a8a78-7b8f-7c1d-a111-222233334446'
const SECOND_CONVERSATION_ID = '019a8a78-7b8f-7c1d-a111-222233334452'
const APPLICATION_CONVERSATION_ID = '019a8a78-7b8f-7c1d-a111-222233334455'
const WORKSPACE_CONVERSATION_ID = '019a8a78-7b8f-7c1d-a111-222233334456'
const PARTICIPANT_ID = '019a8a78-7b8f-7c1d-a111-222233334447'
const OTHER_PARTICIPANT_ID = '019a8a78-7b8f-7c1d-a111-222233334448'
const MESSAGE_ID = '019a8a78-7b8f-7c1d-a111-222233334449'
const OPERATION_ID = '019a8a78-7b8f-7c1d-a111-222233334450'
const SECOND_OPERATION_ID = '019a8a78-7b8f-7c1d-a111-222233334457'
const ATTACHMENT_ID = '019a8a78-7b8f-7c1d-a111-222233334458'
const CREATED_AT = '2026-12-07T10:00:00.000Z'

const conversation = {
    id: CONVERSATION_ID,
    providerApplicationId: APPLICATION_ID,
    providerName: 'Application support',
    workspaceName: 'Operations',
    unreadCount: 1,
    isSystemEventStream: false,
    createdAt: CREATED_AT
}
const secondConversation = {
    ...conversation,
    id: SECOND_CONVERSATION_ID,
    providerName: 'Billing support'
}

const firstMessage = {
    id: MESSAGE_ID,
    conversationId: CONVERSATION_ID,
    sequence: '1',
    messageType: 'user' as const,
    sender: 'other' as const,
    content: 'How can we help?',
    createdAt: CREATED_AT,
    systemEvent: null,
    attachments: []
}

const renderRuntime = async (locale: 'en' | 'ru' = 'en', workspaceId: string | null = null, applicationId: string = APPLICATION_ID) => {
    const i18n = createInstance()
    await i18n.use(initReactI18next).init({
        resources: {
            en: { applications: getApplicationsTranslations('en') },
            ru: { applications: getApplicationsTranslations('ru') }
        } as unknown as Resource,
        lng: locale,
        fallbackLng: false,
        ns: ['applications'],
        defaultNS: 'applications',
        interpolation: { escapeValue: false }
    })

    const renderForScope = (nextApplicationId: string, nextWorkspaceId: string | null) => (
        <I18nextProvider i18n={i18n}>
            <RingoApplicationRuntime applicationId={nextApplicationId} workspaceId={nextWorkspaceId} locale={locale} appearance={null} />
        </I18nextProvider>
    )
    const view = render(renderForScope(applicationId, workspaceId))
    return Object.assign(view, {
        rerenderScope: (nextApplicationId: string, nextWorkspaceId: string | null) =>
            view.rerender(renderForScope(nextApplicationId, nextWorkspaceId))
    })
}

const client = ringoMocks.client as unknown as MmoommBrowserRingoClient
type RingoClientMock = typeof ringoMocks.client

const createRingoClientMock = (): RingoClientMock => ({
    listProviders: vi.fn(),
    listConversations: vi.fn(),
    markConversationRead: vi.fn(),
    createConversation: vi.fn(),
    listMessages: vi.fn(),
    listParticipants: vi.fn(),
    listEligibleParticipants: vi.fn(),
    addParticipant: vi.fn(),
    sendMessage: vi.fn(),
    downloadAttachment: vi.fn(),
    createOperationId: vi.fn(),
    dispose: vi.fn()
})

describe('RingoApplicationRuntime', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        ringoMocks.createClient.mockReturnValue(client)
        ringoMocks.client.listConversations.mockResolvedValue({ items: [conversation], nextCursor: null })
        ringoMocks.client.markConversationRead.mockResolvedValue({ lastReadSequence: '1', unreadCount: 0 })
        ringoMocks.client.createConversation.mockResolvedValue(conversation)
        ringoMocks.client.listMessages.mockResolvedValue({ items: [firstMessage], nextCursor: null })
        ringoMocks.client.listParticipants.mockResolvedValue({
            items: [
                {
                    userId: PARTICIPANT_ID,
                    displayName: 'Alex Member',
                    joinedAt: CREATED_AT
                }
            ],
            nextCursor: null
        })
        ringoMocks.client.listEligibleParticipants.mockResolvedValue([{ userId: OTHER_PARTICIPANT_ID, displayName: 'Morgan Guest' }])
        ringoMocks.client.addParticipant.mockResolvedValue({
            userId: OTHER_PARTICIPANT_ID,
            displayName: 'Morgan Guest',
            joinedAt: CREATED_AT
        })
        ringoMocks.client.sendMessage.mockResolvedValue({
            id: '019a8a78-7b8f-7c1d-a111-222233334451',
            conversationId: CONVERSATION_ID,
            sequence: '2',
            messageType: 'user',
            sender: 'self',
            content: 'A question',
            createdAt: CREATED_AT,
            systemEvent: null,
            attachments: []
        })
        ringoMocks.client.createOperationId.mockReturnValue(OPERATION_ID)
    })

    it('loads real Russian strings and scopes the client to the authenticated application and workspace', async () => {
        ringoMocks.client.listConversations.mockResolvedValue({ items: [], nextCursor: null })

        const view = await renderRuntime('ru', WORKSPACE_ID)

        expect(await screen.findByRole('heading', { name: 'Беседы приложения' })).toBeInTheDocument()
        expect(await screen.findByText('Бесед пока нет. Создайте первую.')).toBeInTheDocument()
        expect(createMmoommBrowserRingoClient).toHaveBeenCalledWith({
            applicationId: APPLICATION_ID,
            workspaceId: WORKSPACE_ID,
            locale: 'ru'
        })
        expect(ringoMocks.client.listConversations).toHaveBeenCalledWith(null)

        view.unmount()
        expect(ringoMocks.client.dispose).toHaveBeenCalledTimes(1)
    })

    it('isolates conversation and message requests when the application or workspace changes', async () => {
        const initialClient = createRingoClientMock()
        const applicationClient = createRingoClientMock()
        const workspaceClient = createRingoClientMock()
        const applicationConversation = {
            ...conversation,
            id: APPLICATION_CONVERSATION_ID,
            providerApplicationId: SECOND_APPLICATION_ID,
            providerName: 'Application scoped support'
        }
        const workspaceConversation = {
            ...applicationConversation,
            id: WORKSPACE_CONVERSATION_ID,
            providerName: 'Workspace scoped support',
            workspaceName: 'Field operations'
        }
        const workspaceMessage = { ...firstMessage, content: 'Current workspace message' }

        const configureClient = (scopeClient: RingoClientMock) => {
            scopeClient.listConversations.mockResolvedValue({ items: [], nextCursor: null })
            scopeClient.listMessages.mockResolvedValue({ items: [], nextCursor: null })
            scopeClient.listParticipants.mockResolvedValue({ items: [], nextCursor: null })
            scopeClient.markConversationRead.mockResolvedValue({ lastReadSequence: '1', unreadCount: 0 })
        }
        configureClient(initialClient)
        configureClient(applicationClient)
        configureClient(workspaceClient)
        ringoMocks.createClient.mockImplementation(
            ({ applicationId, workspaceId }: { applicationId: string; workspaceId: string | null }) => {
                if (applicationId === APPLICATION_ID && workspaceId === WORKSPACE_ID) return initialClient
                if (applicationId === SECOND_APPLICATION_ID && workspaceId === WORKSPACE_ID) return applicationClient
                return workspaceClient
            }
        )

        initialClient.listConversations.mockResolvedValue({ items: [conversation], nextCursor: null })
        let resolveInitialMessages!: (page: { items: Array<typeof firstMessage>; nextCursor: string | null }) => void
        initialClient.listMessages.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveInitialMessages = resolve
                })
        )

        let resolveApplicationConversations!: (page: { items: Array<typeof conversation>; nextCursor: string | null }) => void
        applicationClient.listConversations.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveApplicationConversations = resolve
                })
        )
        let resolveWorkspaceConversations!: (page: { items: Array<typeof conversation>; nextCursor: string | null }) => void
        workspaceClient.listConversations.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveWorkspaceConversations = resolve
                })
        )
        workspaceClient.listMessages.mockResolvedValue({ items: [workspaceMessage], nextCursor: null })

        const view = await renderRuntime('en', WORKSPACE_ID)
        expect(await screen.findAllByText('Application support')).toHaveLength(2)
        await waitFor(() =>
            expect(initialClient.listMessages).toHaveBeenCalledWith({
                conversationId: CONVERSATION_ID,
                cursor: null,
                limit: 50
            })
        )

        view.rerenderScope(SECOND_APPLICATION_ID, WORKSPACE_ID)
        await waitFor(() => expect(applicationClient.listConversations).toHaveBeenCalledWith(null))
        expect(screen.queryByText('Application support')).not.toBeInTheDocument()
        expect(applicationClient.listMessages).not.toHaveBeenCalled()

        await act(async () => {
            resolveInitialMessages({ items: [{ ...firstMessage, content: 'Stale initial message' }], nextCursor: null })
        })
        expect(screen.queryByText('Stale initial message')).not.toBeInTheDocument()

        view.rerenderScope(SECOND_APPLICATION_ID, SECOND_WORKSPACE_ID)
        await waitFor(() => expect(workspaceClient.listConversations).toHaveBeenCalledWith(null))
        expect(screen.queryByText('Application scoped support')).not.toBeInTheDocument()
        expect(workspaceClient.listMessages).not.toHaveBeenCalled()

        await act(async () => {
            resolveApplicationConversations({ items: [applicationConversation], nextCursor: null })
        })
        expect(screen.queryByText('Application scoped support')).not.toBeInTheDocument()
        expect(workspaceClient.listMessages).not.toHaveBeenCalled()

        await act(async () => {
            resolveWorkspaceConversations({ items: [workspaceConversation], nextCursor: null })
        })
        expect(await screen.findAllByText('Workspace scoped support')).toHaveLength(2)
        expect(await screen.findByText('Current workspace message')).toBeInTheDocument()
        expect(workspaceClient.listMessages).toHaveBeenCalledWith({
            conversationId: WORKSPACE_CONVERSATION_ID,
            cursor: null,
            limit: 50
        })
        view.unmount()
    })

    it('creates a first-party conversation with the current application ID as provider and loads its content', async () => {
        ringoMocks.client.listConversations.mockResolvedValue({ items: [], nextCursor: null })
        const user = userEvent.setup()
        await renderRuntime()

        await user.click(await screen.findByRole('button', { name: 'New conversation' }))

        expect(ringoMocks.client.createConversation).toHaveBeenCalledWith(APPLICATION_ID)
        expect(await screen.findByText('How can we help?')).toBeInTheDocument()
        await waitFor(() => {
            expect(ringoMocks.client.listMessages).toHaveBeenCalledWith({
                conversationId: CONVERSATION_ID,
                cursor: null,
                limit: 50
            })
            expect(ringoMocks.client.listParticipants).toHaveBeenCalledWith({
                conversationId: CONVERSATION_ID,
                cursor: null,
                limit: 100
            })
        })
        expect(screen.queryByText(APPLICATION_ID)).not.toBeInTheDocument()
        expect(screen.queryByText(CONVERSATION_ID)).not.toBeInTheDocument()
    })

    it('shows system event conversations as read-only and hides message controls', async () => {
        ringoMocks.client.listConversations.mockResolvedValue({
            items: [{ ...conversation, isSystemEventStream: true }],
            nextCursor: null
        })
        ringoMocks.client.listMessages.mockResolvedValue({
            items: [{ ...firstMessage, messageType: 'system', sender: 'system', content: 'Mission completed' }],
            nextCursor: null
        })
        const user = userEvent.setup()
        await renderRuntime()

        await user.click(await screen.findByRole('button', { name: /Application support/u }))

        expect(await screen.findByText('Mission completed')).toBeInTheDocument()
        expect(screen.getByRole('status')).toHaveTextContent('System events are read-only.')
        expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    })

    it('reuses a UUIDv7 idempotency key when retrying the same failed message', async () => {
        ringoMocks.client.sendMessage.mockRejectedValueOnce(new Error('response interrupted')).mockResolvedValueOnce({
            id: '019a8a78-7b8f-7c1d-a111-222233334451',
            sequence: '2',
            sender: 'self',
            content: 'A question',
            createdAt: CREATED_AT
        })
        const user = userEvent.setup()
        await renderRuntime()
        expect(await screen.findByText('How can we help?')).toBeInTheDocument()

        const messageInput = await screen.findByRole('textbox', { name: 'Message' })
        await user.type(messageInput, 'A question')
        expect(messageInput).toHaveValue('A question')
        const sendButton = screen.getByRole('button', { name: 'Send' })
        await waitFor(() => expect(sendButton).toBeEnabled())
        await user.click(sendButton)
        expect(await screen.findByText(/retrying the same message is safe/u)).toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: 'Send' }))

        await waitFor(() => expect(screen.getByText('A question')).toBeInTheDocument())
        expect(ringoMocks.client.createOperationId).toHaveBeenCalledTimes(1)
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(1, {
            conversationId: CONVERSATION_ID,
            content: 'A question',
            idempotencyKey: OPERATION_ID
        })
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(2, {
            conversationId: CONVERSATION_ID,
            content: 'A question',
            idempotencyKey: OPERATION_ID
        })
    })

    it('keeps failed-message retry keys isolated by conversation and message', async () => {
        ringoMocks.client.listConversations.mockResolvedValue({ items: [conversation, secondConversation], nextCursor: null })
        ringoMocks.client.createOperationId.mockReturnValueOnce(OPERATION_ID).mockReturnValueOnce(SECOND_OPERATION_ID)
        ringoMocks.client.sendMessage
            .mockRejectedValueOnce(new Error('response interrupted'))
            .mockResolvedValueOnce({
                id: '019a8a78-7b8f-7c1d-a111-222233334460',
                conversationId: SECOND_CONVERSATION_ID,
                sequence: '2',
                messageType: 'user',
                sender: 'self',
                content: 'A billing question',
                createdAt: CREATED_AT,
                systemEvent: null,
                attachments: []
            })
            .mockResolvedValueOnce({
                id: '019a8a78-7b8f-7c1d-a111-222233334461',
                conversationId: CONVERSATION_ID,
                sequence: '2',
                messageType: 'user',
                sender: 'self',
                content: 'A support question',
                createdAt: CREATED_AT,
                systemEvent: null,
                attachments: []
            })
        const user = userEvent.setup()
        await renderRuntime()
        expect(await screen.findByText('How can we help?')).toBeInTheDocument()

        const messageInput = await screen.findByRole('textbox', { name: 'Message' })
        await user.type(messageInput, 'A support question')
        expect(messageInput).toHaveValue('A support question')
        const firstSendButton = screen.getByRole('button', { name: 'Send' })
        await waitFor(() => expect(firstSendButton).toBeEnabled())
        await user.click(firstSendButton)
        expect(await screen.findByText(/retrying the same message is safe/u)).toBeInTheDocument()
        await waitFor(() => expect(firstSendButton).toBeEnabled())

        await user.click(screen.getByRole('button', { name: /Billing support/u }))
        expect(await screen.findByRole('heading', { name: 'Billing support' })).toBeInTheDocument()
        await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'A billing question')
        const billingSendButton = screen.getByRole('button', { name: 'Send' })
        await waitFor(() => expect(billingSendButton).toBeEnabled())
        await user.click(billingSendButton)
        expect(await screen.findByText('A billing question')).toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: /Application support/u }))
        expect(await screen.findByRole('heading', { name: 'Application support' })).toBeInTheDocument()
        await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'A support question')
        const supportRetryButton = screen.getByRole('button', { name: 'Send' })
        await waitFor(() => expect(supportRetryButton).toBeEnabled())
        await user.click(supportRetryButton)
        expect(await screen.findByText('A support question')).toBeInTheDocument()

        expect(ringoMocks.client.createOperationId).toHaveBeenCalledTimes(2)
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(1, {
            conversationId: CONVERSATION_ID,
            content: 'A support question',
            idempotencyKey: OPERATION_ID
        })
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(2, {
            conversationId: SECOND_CONVERSATION_ID,
            content: 'A billing question',
            idempotencyKey: SECOND_OPERATION_ID
        })
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(3, {
            conversationId: CONVERSATION_ID,
            content: 'A support question',
            idempotencyKey: OPERATION_ID
        })
    }, 15_000)

    it('uploads one validated attachment, reuses its retry identity, and changes identity when the file changes', async () => {
        ringoMocks.client.createOperationId.mockReturnValueOnce(OPERATION_ID).mockReturnValueOnce(SECOND_OPERATION_ID)
        ringoMocks.client.sendMessage
            .mockRejectedValueOnce(new Error('response interrupted'))
            .mockRejectedValueOnce(new Error('response interrupted again'))
            .mockResolvedValueOnce({
                id: '019a8a78-7b8f-7c1d-a111-222233334459',
                conversationId: CONVERSATION_ID,
                sequence: '2',
                messageType: 'user',
                sender: 'self',
                content: 'A question',
                createdAt: CREATED_AT,
                systemEvent: null,
                attachments: [
                    {
                        id: ATTACHMENT_ID,
                        fileName: 'diagram-b.png',
                        mediaType: 'image/png',
                        byteSize: 9,
                        sha256: 'a'.repeat(64)
                    }
                ]
            })
        const user = userEvent.setup()
        await renderRuntime()
        expect(await screen.findByText('How can we help?')).toBeInTheDocument()

        const messageInput = screen.getByRole('textbox', { name: 'Message' })
        const attachmentInput = screen.getByLabelText('Attach file') as HTMLInputElement
        const firstFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])], 'diagram-a.png', {
            type: 'image/png'
        })
        const secondFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02])], 'diagram-b.png', {
            type: 'image/png'
        })

        await user.type(messageInput, 'A question')
        await user.upload(attachmentInput, firstFile)
        expect(await screen.findByText('diagram-a.png')).toBeInTheDocument()
        const firstSendButton = screen.getByRole('button', { name: 'Send' })
        await waitFor(() => expect(firstSendButton).toBeEnabled())
        await user.click(firstSendButton)
        await waitFor(() => expect(screen.getByText(/retrying the same message is safe/u)).toBeInTheDocument(), { timeout: 10_000 })

        await waitFor(() => expect(firstSendButton).toBeEnabled())
        await user.click(firstSendButton)
        await waitFor(() => expect(ringoMocks.client.sendMessage).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(firstSendButton).toBeEnabled())
        expect(ringoMocks.client.createOperationId).toHaveBeenCalledTimes(1)

        await user.upload(attachmentInput, secondFile)
        expect(await screen.findByText('diagram-b.png')).toBeInTheDocument()
        await waitFor(() => expect(firstSendButton).toBeEnabled())
        await user.click(firstSendButton)
        await waitFor(() => expect(ringoMocks.client.sendMessage).toHaveBeenCalledTimes(3))

        expect(ringoMocks.client.createOperationId).toHaveBeenCalledTimes(2)
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(1, {
            conversationId: CONVERSATION_ID,
            content: 'A question',
            idempotencyKey: OPERATION_ID,
            attachment: expect.objectContaining({ fileName: 'diagram-a.png', mediaType: 'image/png' })
        })
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(2, {
            conversationId: CONVERSATION_ID,
            content: 'A question',
            idempotencyKey: OPERATION_ID,
            attachment: expect.objectContaining({ fileName: 'diagram-a.png', mediaType: 'image/png' })
        })
        expect(ringoMocks.client.sendMessage).toHaveBeenNthCalledWith(3, {
            conversationId: CONVERSATION_ID,
            content: 'A question',
            idempotencyKey: SECOND_OPERATION_ID,
            attachment: expect.objectContaining({ fileName: 'diagram-b.png', mediaType: 'image/png' })
        })
        expect(Array.from(ringoMocks.client.sendMessage.mock.calls[0][0].attachment.content)).toEqual(
            Array.from(new Uint8Array(await firstFile.arrayBuffer()))
        )
        expect(Array.from(ringoMocks.client.sendMessage.mock.calls[2][0].attachment.content)).toEqual(
            Array.from(new Uint8Array(await secondFile.arrayBuffer()))
        )
    }, 15_000)

    it('shows localized client validation for the 5 MiB limit and backend-sniffed attachment type', async () => {
        const user = userEvent.setup()
        await renderRuntime('ru')
        expect(await screen.findByText('How can we help?')).toBeInTheDocument()

        const attachmentInput = screen.getByLabelText('Прикрепить файл') as HTMLInputElement
        const oversizedFile = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })
        await user.upload(attachmentInput, oversizedFile)
        expect(await screen.findByText('Размер вложения не должен превышать 5 МиБ.')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Отправить' })).toBeDisabled()

        await user.click(screen.getByRole('button', { name: 'Убрать вложение' }))
        const unsupportedFile = new File([new Uint8Array([0x00, 0x01, 0x02])], 'looks-like-text.txt', { type: 'text/plain' })
        await user.upload(attachmentInput, unsupportedFile)
        expect(await screen.findByText('Выберите файл JPEG, PNG, WebP, PDF или обычный текстовый файл.')).toBeInTheDocument()
        expect(ringoMocks.client.sendMessage).not.toHaveBeenCalled()
    })

    it('renders attachment metadata and downloads through the authenticated Ringo client', async () => {
        const attachmentBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x0a])
        const attachmentDigest = await crypto.subtle.digest('SHA-256', attachmentBytes.slice().buffer as ArrayBuffer)
        const attachmentSha256 = [...new Uint8Array(attachmentDigest)].map((value) => value.toString(16).padStart(2, '0')).join('')
        ringoMocks.client.listMessages.mockResolvedValue({
            items: [
                {
                    ...firstMessage,
                    attachments: [
                        {
                            id: ATTACHMENT_ID,
                            fileName: 'report.pdf',
                            mediaType: 'application/pdf',
                            byteSize: attachmentBytes.byteLength,
                            sha256: attachmentSha256
                        }
                    ]
                }
            ],
            nextCursor: null
        })
        ringoMocks.client.downloadAttachment.mockResolvedValue(attachmentBytes)
        const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ringo-report')
        const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
        const user = userEvent.setup()
        await renderRuntime()

        expect(await screen.findByText('report.pdf')).toBeInTheDocument()
        expect(screen.getByText(`application/pdf · ${attachmentBytes.byteLength} bytes`)).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Download report.pdf' }))

        await waitFor(() =>
            expect(ringoMocks.client.downloadAttachment).toHaveBeenCalledWith({
                conversationId: CONVERSATION_ID,
                attachmentId: ATTACHMENT_ID
            })
        )
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1)
        expect((createObjectUrlSpy.mock.calls[0][0] as Blob).type).toBe('application/pdf')
        expect(clickSpy).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:ringo-report'), { timeout: 2000 })
    })

    it('searches and invites participants while keeping UUIDs out of visible content', async () => {
        const user = userEvent.setup()
        await renderRuntime()

        const searchInput = await screen.findByRole('searchbox', { name: 'Find people to invite' })
        await user.type(searchInput, 'M')
        await user.click(screen.getByRole('button', { name: 'Search' }))
        expect(await screen.findByText('Enter at least 2 characters.')).toBeInTheDocument()
        expect(ringoMocks.client.listEligibleParticipants).not.toHaveBeenCalled()

        await user.clear(searchInput)
        await user.type(searchInput, 'Morgan')
        await user.click(screen.getByRole('button', { name: 'Search' }))
        await user.click(await screen.findByRole('button', { name: 'Invite Morgan Guest' }))

        expect(ringoMocks.client.listEligibleParticipants).toHaveBeenCalledWith({
            conversationId: CONVERSATION_ID,
            search: 'Morgan'
        })
        expect(ringoMocks.client.addParticipant).toHaveBeenCalledWith({
            conversationId: CONVERSATION_ID,
            participantUserId: OTHER_PARTICIPANT_ID
        })
        expect(await screen.findByText('Morgan Guest')).toBeInTheDocument()
        expect(screen.queryByText(APPLICATION_ID)).not.toBeInTheDocument()
        expect(screen.queryByText(CONVERSATION_ID)).not.toBeInTheDocument()
        expect(screen.queryByText(MESSAGE_ID)).not.toBeInTheDocument()
        expect(screen.queryByText(PARTICIPANT_ID)).not.toBeInTheDocument()
        expect(screen.queryByText(OTHER_PARTICIPANT_ID)).not.toBeInTheDocument()
    })

    it('shows a busy state before conversations load and a localized empty state afterward', async () => {
        let resolveConversations: (() => void) | undefined
        ringoMocks.client.listConversations.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveConversations = () => resolve({ items: [], nextCursor: null })
                })
        )

        const view = await renderRuntime()

        expect(screen.getAllByText('Loading conversations…').length).toBeGreaterThan(0)
        expect(screen.getByRole('button', { name: 'New conversation' })).toBeDisabled()

        await act(async () => {
            resolveConversations?.()
        })
        expect(await screen.findByText('No conversations yet. Create one to get started.')).toBeInTheDocument()
        view.unmount()
    })

    it('shows durable unread counts and marks only the newest loaded message sequence as read', async () => {
        await renderRuntime()

        expect(await screen.findByRole('button', { name: /Unread: 1/u })).toBeInTheDocument()
        await waitFor(() =>
            expect(ringoMocks.client.markConversationRead).toHaveBeenCalledWith({
                conversationId: CONVERSATION_ID,
                sequence: '1'
            })
        )
        await waitFor(() => expect(screen.getByRole('button', { name: 'Application support Operations' })).toBeInTheDocument())
        expect(screen.queryByText(CONVERSATION_ID)).not.toBeInTheDocument()
    })

    it('offers localized recovery after conversation list and message history errors', async () => {
        ringoMocks.client.listConversations
            .mockRejectedValueOnce(new Error('list unavailable'))
            .mockResolvedValueOnce({ items: [conversation], nextCursor: null })
        ringoMocks.client.listMessages
            .mockRejectedValueOnce(new Error('history unavailable'))
            .mockResolvedValueOnce({ items: [], nextCursor: null })
        const user = userEvent.setup()
        await renderRuntime()

        expect(await screen.findByText("Couldn't load conversations.")).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Retry loading conversations' }))
        expect(await screen.findByText("Couldn't load messages.")).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Retry loading messages' }))
        expect(await screen.findByText('No messages in this conversation yet.')).toBeInTheDocument()
    })

    it('keeps the new conversation page busy when an older conversation page finishes late', async () => {
        ringoMocks.client.listConversations.mockResolvedValue({
            items: [conversation, secondConversation],
            nextCursor: null
        })
        let resolveFirstConversationPage: ((page: { items: Array<typeof firstMessage>; nextCursor: string | null }) => void) | undefined
        let resolveSecondConversationPage: ((page: { items: Array<typeof firstMessage>; nextCursor: string | null }) => void) | undefined
        ringoMocks.client.listMessages.mockImplementation((input: { conversationId: string; cursor: string | null }) => {
            if (input.cursor === null) {
                return Promise.resolve({
                    items: [input.conversationId === CONVERSATION_ID ? firstMessage : { ...firstMessage, content: 'Billing history' }],
                    nextCursor: input.conversationId === CONVERSATION_ID ? 'cursor-first' : 'cursor-second'
                })
            }
            return new Promise<{ items: Array<typeof firstMessage>; nextCursor: string | null }>((resolve) => {
                if (input.cursor === 'cursor-first') resolveFirstConversationPage = resolve
                else resolveSecondConversationPage = resolve
            })
        })
        const user = userEvent.setup()
        await renderRuntime()

        await user.click(await screen.findByRole('button', { name: 'Load older messages' }))
        await user.click(screen.getByRole('button', { name: /Billing support/u }))
        expect(await screen.findByText('Billing history')).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Load older messages' }))

        await act(async () => {
            resolveFirstConversationPage?.({ items: [{ ...firstMessage, content: 'Stale page' }], nextCursor: null })
        })
        expect(screen.getByRole('button', { name: 'Loading older messages…' })).toBeDisabled()
        expect(screen.queryByText('Stale page')).not.toBeInTheDocument()

        await act(async () => {
            resolveSecondConversationPage?.({ items: [{ ...firstMessage, content: 'Older billing message' }], nextCursor: null })
        })
        expect(await screen.findByText('Older billing message')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Load older messages' })).not.toBeInTheDocument()
    })

    it('recovers from participant loading errors and shows the Russian empty state', async () => {
        ringoMocks.client.listParticipants
            .mockRejectedValueOnce(new Error('participants unavailable'))
            .mockResolvedValueOnce({ items: [], nextCursor: null })
        const user = userEvent.setup()
        await renderRuntime('ru')

        expect(await screen.findByText('Не удалось загрузить участников.')).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Повторить загрузку участников' }))
        expect(await screen.findByText('Пока нет участников.')).toBeInTheDocument()
    })
})
