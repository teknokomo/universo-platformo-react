import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import userEvent from '@testing-library/user-event'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@mui/material/styles'
import appsEn from '../../i18n/locales/en/apps.json'
import appsRu from '../../i18n/locales/ru/apps.json'
import { RingoConsumerPanel } from '../RingoConsumerPanel'
import { MAX_RINGO_MESSAGE_CHARACTERS, type RingoApiClient } from '../ringoApi'
import type { DashboardDetailsSlot } from '../../dashboard/contracts'

const ids = {
    application: '018f22aa-7b2c-7abc-8abc-123456789012',
    provider: '018f22aa-7b2c-7abc-8abc-123456789013',
    workspace: '018f22aa-7b2c-7abc-8abc-123456789014',
    conversation: '018f22aa-7b2c-7abc-8abc-123456789016',
    message: '018f22aa-7b2c-7abc-8abc-123456789017',
    idempotency: '018f22aa-7b2c-7abc-8abc-123456789018',
    participant: '018f22aa-7b2c-7abc-8abc-123456789019'
}

const mockApi = vi.hoisted(() => ({
    getProviderPolicy: vi.fn(),
    updateProviderPolicy: vi.fn(),
    listAvailableProviders: vi.fn(),
    listConnectedProviders: vi.fn(),
    connectProvider: vi.fn(),
    listConversations: vi.fn(),
    createConversation: vi.fn(),
    listMessages: vi.fn(),
    sendMessage: vi.fn(),
    listParticipants: vi.fn(),
    listEligibleParticipants: vi.fn(),
    addParticipant: vi.fn(),
    createOperationId: vi.fn(),
    downloadAttachment: vi.fn()
}))

vi.mock('../ringoApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../ringoApi')>()
    return {
        ...actual,
        createRingoApiClient: vi.fn(() => mockApi as unknown as RingoApiClient)
    }
})

const i18n = createInstance()
const provider = {
    providerApplicationId: ids.provider,
    providerName: 'Ringo Support',
    providerWorkspaces: [{ workspaceId: ids.workspace, workspaceName: 'Support team' }]
}
const conversation = {
    id: ids.conversation,
    providerApplicationId: ids.provider,
    providerName: 'Ringo Support',
    workspaceName: 'Support team',
    lastSequence: '0',
    unreadCount: 0,
    isSystemEventStream: false,
    createdAt: '2026-12-06T10:00:00.000Z'
}
const message = {
    id: ids.message,
    conversationId: ids.conversation,
    sequence: '1',
    messageType: 'user' as const,
    sender: 'self' as const,
    content: 'Hello Ringo',
    createdAt: '2026-12-06T10:01:00.000Z',
    systemEvent: null,
    attachments: []
}
const details: DashboardDetailsSlot = {
    title: 'Ringo',
    applicationId: ids.application,
    apiBaseUrl: '/api/v1',
    locale: 'en',
    currentWorkspaceId: null,
    runtimeAccessMode: 'member',
    permissions: {
        manageMembers: false,
        manageApplication: true,
        createContent: false,
        editContent: false,
        deleteContent: false,
        readReports: false
    }
}
const policy = {
    retentionDays: 90,
    maxMessagesPerMinute: 20,
    maxMessagesPerDay: 1000,
    maxMessagesPerConversation: 5000,
    maxMessageCharacters: MAX_RINGO_MESSAGE_CHARACTERS,
    maxReadsPerMinute: 60
}

beforeAll(async () => {
    await i18n.use(initReactI18next).init({
        resources: { en: { apps: appsEn }, ru: { apps: appsRu } },
        lng: 'en',
        fallbackLng: false,
        ns: ['apps'],
        defaultNS: 'apps',
        interpolation: { escapeValue: false }
    })
})

beforeEach(() => {
    mockApi.getProviderPolicy.mockReset().mockResolvedValue(policy)
    mockApi.updateProviderPolicy.mockReset().mockImplementation(async (value) => value)
    mockApi.listAvailableProviders.mockReset().mockResolvedValue([provider])
    mockApi.listConnectedProviders.mockReset().mockResolvedValue([])
    mockApi.connectProvider.mockReset().mockResolvedValue(undefined)
    mockApi.listConversations.mockReset().mockResolvedValue({ items: [], nextCursor: null })
    mockApi.createConversation.mockReset().mockResolvedValue(conversation)
    mockApi.listMessages.mockReset().mockResolvedValue({ items: [], nextCursor: null })
    mockApi.sendMessage.mockReset().mockResolvedValue(message)
    mockApi.listParticipants.mockReset().mockResolvedValue({ items: [], nextCursor: null })
    mockApi.listEligibleParticipants.mockReset().mockResolvedValue([{ userId: ids.participant, displayName: 'Alex Morgan' }])
    mockApi.addParticipant.mockReset().mockResolvedValue({
        userId: ids.participant,
        displayName: 'Alex Morgan',
        joinedAt: '2026-12-06T10:00:00.000Z'
    })
    mockApi.downloadAttachment.mockReset().mockResolvedValue(new Uint8Array())
    mockApi.createOperationId.mockReset().mockReturnValue(ids.idempotency)
})

afterEach(async () => {
    cleanup()
    await i18n.changeLanguage('en')
})

const renderPanel = (runtimeDetails: DashboardDetailsSlot = details) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        <I18nextProvider i18n={i18n}>
            <QueryClientProvider client={queryClient}>
                <ThemeProvider theme={createTheme()}>
                    <RingoConsumerPanel details={runtimeDetails} />
                </ThemeProvider>
            </QueryClientProvider>
        </I18nextProvider>
    )
}

describe('RingoConsumerPanel', () => {
    it('lets an application manager change the localized history read limit', async () => {
        const user = userEvent.setup()
        renderPanel()

        const readLimit = await screen.findByRole('spinbutton', { name: 'History reads per user per minute' })
        fireEvent.change(readLimit, { target: { value: '75' } })
        await user.click(screen.getByRole('button', { name: 'Save policy' }))

        await screen.findByRole('status')
        expect(mockApi.updateProviderPolicy).toHaveBeenCalledWith({ ...policy, maxReadsPerMinute: 75 })
    })

    it('connects a provider, starts a conversation, sends with idempotency, and adds an eligible participant', async () => {
        const user = userEvent.setup()
        mockApi.listConnectedProviders.mockResolvedValueOnce([]).mockResolvedValue([
            {
                providerApplicationId: ids.provider,
                providerName: 'Ringo Support'
            }
        ])
        mockApi.listConversations.mockResolvedValueOnce({ items: [], nextCursor: null }).mockResolvedValue({
            items: [conversation],
            nextCursor: null
        })
        mockApi.listMessages.mockResolvedValueOnce({ items: [], nextCursor: null }).mockResolvedValue({
            items: [message],
            nextCursor: null
        })

        renderPanel()

        await user.click(await screen.findByRole('combobox', { name: 'Provider' }))
        await user.click(await screen.findByRole('option', { name: 'Ringo Support' }))
        await user.click(screen.getByRole('combobox', { name: 'Provider workspace' }))
        await user.click(await screen.findByRole('option', { name: 'Support team' }))
        await user.click(screen.getByRole('button', { name: 'Connect provider' }))

        await screen.findByText('Provider connected.')
        expect(mockApi.connectProvider).toHaveBeenCalledWith({
            providerApplicationId: ids.provider,
            providerWorkspaceId: ids.workspace
        })

        await user.click(await screen.findByRole('button', { name: 'New conversation' }))
        await screen.findByLabelText('Message')
        expect(mockApi.createConversation).toHaveBeenCalledWith(ids.provider)

        const compose = screen.getByRole('textbox', { name: 'Message' })
        await user.type(compose, 'Hello Ringo')
        await user.keyboard('{Control>}{Enter}{/Control}')
        await waitFor(() =>
            expect(mockApi.sendMessage).toHaveBeenCalledWith({
                conversationId: ids.conversation,
                content: 'Hello Ringo',
                idempotencyKey: ids.idempotency
            })
        )
        expect(await screen.findByText('Hello Ringo')).toBeInTheDocument()

        const inviteSearch = screen.getByRole('textbox', { name: 'Find someone to invite' })
        await user.type(inviteSearch, 'al')
        await user.click(await screen.findByRole('button', { name: 'Add Alex Morgan to this conversation' }))
        await waitFor(() =>
            expect(mockApi.addParticipant).toHaveBeenCalledWith({
                conversationId: ids.conversation,
                participantUserId: ids.participant
            })
        )
        await screen.findByText('Participant added.')

        expect(document.body).not.toHaveTextContent(ids.application)
        expect(document.body).not.toHaveTextContent(ids.provider)
        expect(document.body).not.toHaveTextContent(ids.workspace)
        expect(document.body).not.toHaveTextContent(ids.conversation)
        expect(document.body).not.toHaveTextContent(ids.participant)
    })

    it('renders Russian copy from the real locale resources', async () => {
        await i18n.changeLanguage('ru')
        mockApi.listConversations.mockResolvedValue({ items: [conversation], nextCursor: null })
        renderPanel({ ...details, locale: 'ru' })

        expect(await screen.findByRole('heading', { name: 'Ringo', level: 1 })).toBeInTheDocument()
        expect(screen.getByRole('heading', { name: 'Подключение провайдера' })).toBeInTheDocument()
        expect(screen.getByRole('heading', { name: 'Разговоры' })).toBeInTheDocument()
        expect(
            await screen.findByText(
                `Нажмите Ctrl+Enter или Command+Enter, чтобы отправить. Не более ${MAX_RINGO_MESSAGE_CHARACTERS} символов.`
            )
        ).toBeInTheDocument()
    })

    it('renders private system-event streams read-only without participant management', async () => {
        const systemConversation = { ...conversation, lastSequence: '1', isSystemEventStream: true }
        mockApi.listConversations.mockResolvedValue({ items: [systemConversation], nextCursor: null })
        mockApi.listMessages.mockResolvedValue({
            items: [
                {
                    ...message,
                    messageType: 'system',
                    sender: 'system',
                    content: '',
                    systemEvent: {
                        type: 'mission_completed',
                        missionName: { en: 'Visit the frontier', ru: 'Посетить рубеж' }
                    },
                    attachments: []
                }
            ],
            nextCursor: null
        })

        renderPanel()

        expect(await screen.findByText('Private system events · read-only')).toBeInTheDocument()
        expect(await screen.findByText('Mission completed: Visit the frontier')).toBeInTheDocument()
        expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument()
        expect(screen.queryByRole('heading', { name: 'Participants' })).not.toBeInTheDocument()
        await waitFor(() => {
            expect(mockApi.listParticipants).not.toHaveBeenCalled()
            expect(mockApi.listEligibleParticipants).not.toHaveBeenCalled()
        })
    })

    it('reuses the same UUID v7 idempotency key when a failed message is retried', async () => {
        const user = userEvent.setup()
        mockApi.listConversations.mockResolvedValue({ items: [conversation], nextCursor: null })
        mockApi.sendMessage.mockRejectedValueOnce(new Error('temporary network failure')).mockResolvedValue(message)

        renderPanel()
        const compose = await screen.findByRole('textbox', { name: 'Message' })
        await user.type(compose, 'Retry me')
        await user.click(screen.getByRole('button', { name: 'Send' }))
        await screen.findByText('The request could not be completed. Try again.')
        await user.click(screen.getByRole('button', { name: 'Send' }))

        await waitFor(() => expect(mockApi.sendMessage).toHaveBeenCalledTimes(2))
        expect(mockApi.sendMessage).toHaveBeenNthCalledWith(1, {
            conversationId: ids.conversation,
            content: 'Retry me',
            idempotencyKey: ids.idempotency
        })
        expect(mockApi.sendMessage).toHaveBeenNthCalledWith(2, {
            conversationId: ids.conversation,
            content: 'Retry me',
            idempotencyKey: ids.idempotency
        })
        expect(mockApi.createOperationId).toHaveBeenCalledTimes(1)
    })

    it('keeps a pasted message within the API character limit', async () => {
        const user = userEvent.setup()
        mockApi.listConversations.mockResolvedValue({ items: [conversation], nextCursor: null })

        renderPanel()
        const compose = await screen.findByRole('textbox', { name: 'Message' })
        fireEvent.change(compose, { target: { value: 'x'.repeat(MAX_RINGO_MESSAGE_CHARACTERS + 1) } })

        expect(compose).toHaveValue('x'.repeat(MAX_RINGO_MESSAGE_CHARACTERS))
        expect(
            screen.getByText(`Press Ctrl+Enter or Command+Enter to send. Maximum ${MAX_RINGO_MESSAGE_CHARACTERS} characters.`)
        ).toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: 'Send' }))
        await waitFor(() => {
            const submitted = mockApi.sendMessage.mock.calls[0]?.[0] as { content: string } | undefined
            expect(submitted?.content).toHaveLength(MAX_RINGO_MESSAGE_CHARACTERS)
        })
    })

    it('keeps provider connect unavailable to users without application-management permission', async () => {
        const user = userEvent.setup()
        renderPanel({
            ...details,
            permissions: {
                manageMembers: false,
                manageApplication: false,
                createContent: false,
                editContent: false,
                deleteContent: false,
                readReports: false
            }
        })

        await user.click(await screen.findByRole('combobox', { name: 'Provider' }))
        await user.click(await screen.findByRole('option', { name: 'Ringo Support' }))

        expect(screen.getByRole('button', { name: 'Connect provider' })).toBeDisabled()
        expect(screen.getByText('An application manager can connect providers.')).toBeInTheDocument()
    })
})
