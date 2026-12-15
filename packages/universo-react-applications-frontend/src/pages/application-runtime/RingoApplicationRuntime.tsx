import { useEffect, useRef, useState, type FormEvent } from 'react'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CircularProgress from '@mui/material/CircularProgress'
import Divider from '@mui/material/Divider'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { AppMainLayout, RuntimeAppearanceInjector } from '@universo-react/apps-template-mui'
import type { ThemeAppearance } from '@universo-react/types'
import {
    PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES,
    PLAYCANVAS_RINGO_LIMITS,
    type PlayCanvasRingoAttachmentUpload
} from '@teknokomo/platformo-react-contracts/playcanvas/ringo'
import {
    createMmoommBrowserRingoClient,
    type MmoommBrowserRingoClient,
    type MmoommRingoConversationView,
    type MmoommRingoEligibleParticipantView,
    type MmoommRingoMessageView,
    type MmoommRingoParticipantView
} from './ringoClient'

const MESSAGE_PAGE_LIMIT = 50
const PARTICIPANT_PAGE_LIMIT = 100
const MAX_MESSAGE_CHARACTERS = 20_000
const MIN_PARTICIPANT_SEARCH_CHARACTERS = 2
const ATTACHMENT_ACCEPT = PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES.join(',')

type AttachmentValidationError = 'empty' | 'tooLarge' | 'unsupportedType' | 'readError'

type SelectedAttachment = {
    upload: PlayCanvasRingoAttachmentUpload
    retryIdentity: string
}

type ClientContext = {
    scopeKey: string
    client: MmoommBrowserRingoClient
}

const mergeConversations = (
    current: readonly MmoommRingoConversationView[],
    incoming: readonly MmoommRingoConversationView[]
): MmoommRingoConversationView[] => {
    const conversationsById = new Map(current.map((conversation) => [conversation.id, conversation] as const))
    for (const conversation of incoming) conversationsById.set(conversation.id, conversation)
    return [...conversationsById.values()].sort(
        (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.id.localeCompare(right.id)
    )
}

const mergeMessages = (
    current: readonly MmoommRingoMessageView[],
    incoming: readonly MmoommRingoMessageView[]
): MmoommRingoMessageView[] => {
    const messagesById = new Map(current.map((message) => [message.id, message] as const))
    for (const message of incoming) messagesById.set(message.id, message)
    return [...messagesById.values()].sort((left, right) => {
        const leftSequence = BigInt(left.sequence)
        const rightSequence = BigInt(right.sequence)
        return leftSequence < rightSequence ? -1 : leftSequence > rightSequence ? 1 : left.id.localeCompare(right.id)
    })
}

const mergeParticipants = (
    current: readonly MmoommRingoParticipantView[],
    incoming: readonly MmoommRingoParticipantView[],
    locale: string
): MmoommRingoParticipantView[] => {
    const participantsById = new Map(current.map((participant) => [participant.userId, participant] as const))
    for (const participant of incoming) participantsById.set(participant.userId, participant)
    return [...participantsById.values()].sort(
        (left, right) => left.displayName.localeCompare(right.displayName, locale) || left.userId.localeCompare(right.userId)
    )
}

const startsWithBytes = (bytes: Uint8Array, expected: readonly number[], offset = 0): boolean =>
    expected.every((value, index) => bytes[offset + index] === value)

const detectAttachmentMediaType = (bytes: Uint8Array): PlayCanvasRingoAttachmentUpload['mediaType'] | null => {
    if (bytes.byteLength >= 3 && startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
    if (bytes.byteLength >= 8 && startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
    if (bytes.byteLength >= 12 && startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
        return 'image/webp'
    }
    if (bytes.byteLength >= 5 && startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'

    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        if (
            [...text].every((character) => {
                const codePoint = character.codePointAt(0) ?? 0
                return codePoint === 9 || codePoint === 10 || codePoint === 13 || codePoint >= 32
            })
        ) {
            return 'text/plain'
        }
    } catch {
        return null
    }

    return null
}

const sanitizeAttachmentFileName = (value: string): string => {
    const leafName = value.replace(/\\/gu, '/').split('/').pop() ?? ''
    const safeName = [
        ...[...leafName]
            .filter((character) => {
                const codePoint = character.codePointAt(0) ?? 0
                return codePoint > 0x1f && codePoint !== 0x7f
            })
            .join('')
            .trim()
    ]
        .slice(0, PLAYCANVAS_RINGO_LIMITS.maxFileNameLength)
        .join('')
    return safeName || 'attachment'
}

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer)
    return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const BusyState = ({ label }: { label: string }) => (
    <Stack
        role='status'
        aria-live='polite'
        spacing={1.25}
        sx={[
            { alignItems: 'center', justifyContent: 'center' },
            { minHeight: 96, p: 2 }
        ]}
    >
        <CircularProgress size={24} aria-hidden='true' />
        <Typography variant='body2'>{label}</Typography>
    </Stack>
)

export interface RingoApplicationRuntimeProps {
    applicationId: string
    workspaceId: string | null
    locale: 'en' | 'ru'
    appearance?: ThemeAppearance | null
}

const getClientScopeKey = ({ applicationId, workspaceId, locale }: RingoApplicationRuntimeProps) =>
    JSON.stringify([applicationId, workspaceId, locale])

/** Authenticated first-party Ringo surface for one application provider. */
export function RingoApplicationRuntime(props: RingoApplicationRuntimeProps) {
    const scopeKey = getClientScopeKey(props)
    return <RingoApplicationRuntimeScope key={scopeKey} {...props} />
}

function RingoApplicationRuntimeScope({ applicationId, workspaceId, locale, appearance = null }: RingoApplicationRuntimeProps) {
    const { t } = useTranslation('applications')
    const scopeKey = getClientScopeKey({ applicationId, workspaceId, locale })
    const [clientContext, setClientContext] = useState<ClientContext | null>(null)
    const client = clientContext?.scopeKey === scopeKey ? clientContext.client : null
    const [conversations, setConversations] = useState<MmoommRingoConversationView[]>([])
    const [conversationsLoading, setConversationsLoading] = useState(true)
    const [conversationsError, setConversationsError] = useState(false)
    const [conversationCursor, setConversationCursor] = useState<string | null>(null)
    const [loadingMoreConversations, setLoadingMoreConversations] = useState(false)
    const [moreConversationsError, setMoreConversationsError] = useState(false)
    const [creatingConversation, setCreatingConversation] = useState(false)
    const [createConversationError, setCreateConversationError] = useState(false)
    const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null)
    const [conversationRetry, setConversationRetry] = useState(0)
    const [messages, setMessages] = useState<MmoommRingoMessageView[]>([])
    const [messagesLoading, setMessagesLoading] = useState(false)
    const [messagesError, setMessagesError] = useState(false)
    const [messageCursor, setMessageCursor] = useState<string | null>(null)
    const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
    const [olderMessagesError, setOlderMessagesError] = useState(false)
    const [messageRetry, setMessageRetry] = useState(0)
    const [messageDraft, setMessageDraft] = useState('')
    const [sendingMessage, setSendingMessage] = useState(false)
    const [sendMessageError, setSendMessageError] = useState(false)
    const [selectedAttachment, setSelectedAttachment] = useState<SelectedAttachment | null>(null)
    const [attachmentValidationError, setAttachmentValidationError] = useState<AttachmentValidationError | null>(null)
    const [preparingAttachment, setPreparingAttachment] = useState(false)
    const [downloadingAttachmentId, setDownloadingAttachmentId] = useState<string | null>(null)
    const [attachmentDownloadErrorId, setAttachmentDownloadErrorId] = useState<string | null>(null)
    const [participants, setParticipants] = useState<MmoommRingoParticipantView[]>([])
    const [participantsLoading, setParticipantsLoading] = useState(false)
    const [participantsError, setParticipantsError] = useState(false)
    const [participantCursor, setParticipantCursor] = useState<string | null>(null)
    const [loadingMoreParticipants, setLoadingMoreParticipants] = useState(false)
    const [moreParticipantsError, setMoreParticipantsError] = useState(false)
    const [participantsRetry, setParticipantsRetry] = useState(0)
    const [participantSearch, setParticipantSearch] = useState('')
    const [eligibleParticipants, setEligibleParticipants] = useState<MmoommRingoEligibleParticipantView[]>([])
    const [participantSearchLoading, setParticipantSearchLoading] = useState(false)
    const [participantSearchError, setParticipantSearchError] = useState<'tooShort' | 'request' | null>(null)
    const [participantSearchCompleted, setParticipantSearchCompleted] = useState(false)
    const [pendingInviteUserId, setPendingInviteUserId] = useState<string | null>(null)
    const [inviteError, setInviteError] = useState(false)
    const participantSearchRequest = useRef(0)
    const inviteRequest = useRef(0)
    const attachmentSelectionRequest = useRef(0)
    const attachmentInputRef = useRef<HTMLInputElement | null>(null)
    const sendInFlight = useRef(false)
    const currentScopeKeyRef = useRef(scopeKey)
    const selectedConversationIdRef = useRef<string | null>(selectedConversationId)
    const pendingSendOperations = useRef(new Map<string, string>())
    currentScopeKeyRef.current = scopeKey
    selectedConversationIdRef.current = selectedConversationId

    useEffect(() => {
        pendingSendOperations.current.clear()
    }, [scopeKey])

    useEffect(() => {
        const nextClient = createMmoommBrowserRingoClient({ applicationId, workspaceId, locale })
        setClientContext({ scopeKey, client: nextClient })
        return () => nextClient.dispose()
    }, [applicationId, locale, scopeKey, workspaceId])

    useEffect(() => {
        if (!client) return undefined
        let active = true
        setConversationsLoading(true)
        setConversationsError(false)
        setMoreConversationsError(false)
        void client
            .listConversations(null)
            .then((page) => {
                if (!active) return
                setConversations(mergeConversations([], page.items))
                setConversationCursor(page.nextCursor)
                setSelectedConversationId((current) =>
                    current && page.items.some((conversation) => conversation.id === current) ? current : page.items[0]?.id ?? null
                )
            })
            .catch(() => {
                if (!active) return
                setConversationsError(true)
                setSelectedConversationId(null)
            })
            .finally(() => {
                if (active) setConversationsLoading(false)
            })
        return () => {
            active = false
        }
    }, [client, conversationRetry])

    useEffect(() => {
        setLoadingOlderMessages(false)
        if (!client || !selectedConversationId || conversationsLoading) {
            setMessages([])
            setMessageCursor(null)
            setMessagesLoading(false)
            setMessagesError(false)
            setOlderMessagesError(false)
            return undefined
        }
        let active = true
        setMessages([])
        setMessageCursor(null)
        setMessagesLoading(true)
        setMessagesError(false)
        setOlderMessagesError(false)
        void client
            .listMessages({ conversationId: selectedConversationId, cursor: null, limit: MESSAGE_PAGE_LIMIT })
            .then((page) => {
                if (!active) return
                const visibleMessages = mergeMessages([], page.items)
                setMessages(visibleMessages)
                setMessageCursor(page.nextCursor)
                const lastVisibleMessage = visibleMessages[visibleMessages.length - 1]
                if (lastVisibleMessage) {
                    void client
                        .markConversationRead({ conversationId: selectedConversationId, sequence: lastVisibleMessage.sequence })
                        .then((readState) => {
                            if (
                                !active ||
                                currentScopeKeyRef.current !== scopeKey ||
                                selectedConversationIdRef.current !== selectedConversationId
                            ) {
                                return
                            }
                            setConversations((current) =>
                                current.map((conversation) =>
                                    conversation.id === selectedConversationId
                                        ? { ...conversation, unreadCount: readState.unreadCount }
                                        : conversation
                                )
                            )
                        })
                        .catch(() => undefined)
                }
            })
            .catch(() => {
                if (active) setMessagesError(true)
            })
            .finally(() => {
                if (active) setMessagesLoading(false)
            })
        return () => {
            active = false
        }
    }, [client, conversationsLoading, messageRetry, scopeKey, selectedConversationId])

    useEffect(() => {
        const searchRequest = ++participantSearchRequest.current
        inviteRequest.current += 1
        setLoadingMoreParticipants(false)
        if (!client || !selectedConversationId || conversationsLoading) {
            setParticipants([])
            setParticipantCursor(null)
            setParticipantsLoading(false)
            setParticipantsError(false)
            setEligibleParticipants([])
            setParticipantSearch('')
            setParticipantSearchLoading(false)
            setParticipantSearchCompleted(false)
            setParticipantSearchError(null)
            setPendingInviteUserId(null)
            return undefined
        }
        let active = true
        setParticipantsLoading(true)
        setParticipantsError(false)
        setMoreParticipantsError(false)
        setParticipants([])
        setParticipantCursor(null)
        setEligibleParticipants([])
        setParticipantSearch('')
        setParticipantSearchLoading(false)
        setParticipantSearchCompleted(false)
        setParticipantSearchError(null)
        setInviteError(false)
        setPendingInviteUserId(null)
        void client
            .listParticipants({
                conversationId: selectedConversationId,
                cursor: null,
                limit: PARTICIPANT_PAGE_LIMIT
            })
            .then((page) => {
                if (!active) return
                setParticipants(mergeParticipants([], page.items, locale))
                setParticipantCursor(page.nextCursor)
            })
            .catch(() => {
                if (active) setParticipantsError(true)
            })
            .finally(() => {
                if (active) setParticipantsLoading(false)
            })
        return () => {
            active = false
            if (participantSearchRequest.current === searchRequest) participantSearchRequest.current += 1
        }
    }, [client, conversationsLoading, locale, participantsRetry, selectedConversationId])

    useEffect(() => {
        attachmentSelectionRequest.current += 1
        setMessageDraft('')
        setSendMessageError(false)
        setSelectedAttachment(null)
        setAttachmentValidationError(null)
        setPreparingAttachment(false)
        setAttachmentDownloadErrorId(null)
        if (attachmentInputRef.current) attachmentInputRef.current.value = ''
    }, [selectedConversationId])

    const selectedConversation =
        client && !conversationsLoading ? conversations.find((conversation) => conversation.id === selectedConversationId) ?? null : null

    const handleCreateConversation = async () => {
        if (!client || creatingConversation) return
        setCreatingConversation(true)
        setCreateConversationError(false)
        try {
            const conversation = await client.createConversation(applicationId)
            if (currentScopeKeyRef.current !== scopeKey) return
            setConversations((current) => mergeConversations([conversation], current))
            setSelectedConversationId(conversation.id)
        } catch {
            if (currentScopeKeyRef.current === scopeKey) setCreateConversationError(true)
        } finally {
            setCreatingConversation(false)
        }
    }

    const handleLoadMoreConversations = async () => {
        if (!client || !conversationCursor || loadingMoreConversations) return
        setLoadingMoreConversations(true)
        setMoreConversationsError(false)
        try {
            const page = await client.listConversations(conversationCursor)
            if (currentScopeKeyRef.current !== scopeKey) return
            setConversations((current) => mergeConversations(current, page.items))
            setConversationCursor(page.nextCursor)
        } catch {
            if (currentScopeKeyRef.current === scopeKey) setMoreConversationsError(true)
        } finally {
            setLoadingMoreConversations(false)
        }
    }

    const handleLoadOlderMessages = async () => {
        if (!client || !selectedConversationId || !messageCursor || loadingOlderMessages) return
        const conversationId = selectedConversationId
        setLoadingOlderMessages(true)
        setOlderMessagesError(false)
        try {
            const page = await client.listMessages({
                conversationId,
                cursor: messageCursor,
                limit: MESSAGE_PAGE_LIMIT
            })
            if (currentScopeKeyRef.current !== scopeKey || selectedConversationIdRef.current !== conversationId) return
            setMessages((current) => mergeMessages(current, page.items))
            setMessageCursor(page.nextCursor)
        } catch {
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setOlderMessagesError(true)
            }
        } finally {
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setLoadingOlderMessages(false)
            }
        }
    }

    const handleLoadMoreParticipants = async () => {
        if (!client || !selectedConversationId || !participantCursor || loadingMoreParticipants) return
        const conversationId = selectedConversationId
        setLoadingMoreParticipants(true)
        setMoreParticipantsError(false)
        try {
            const page = await client.listParticipants({
                conversationId,
                cursor: participantCursor,
                limit: PARTICIPANT_PAGE_LIMIT
            })
            if (currentScopeKeyRef.current !== scopeKey || selectedConversationIdRef.current !== conversationId) return
            setParticipants((current) => mergeParticipants(current, page.items, locale))
            setParticipantCursor(page.nextCursor)
        } catch {
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setMoreParticipantsError(true)
            }
        } finally {
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setLoadingMoreParticipants(false)
            }
        }
    }

    const handleSearchParticipants = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!client || !selectedConversationId || participantSearchLoading) return
        const search = participantSearch.trim()
        if (search.length < MIN_PARTICIPANT_SEARCH_CHARACTERS) {
            setParticipantSearchError('tooShort')
            setEligibleParticipants([])
            setParticipantSearchCompleted(false)
            return
        }
        const requestId = ++participantSearchRequest.current
        const conversationId = selectedConversationId
        setParticipantSearchLoading(true)
        setParticipantSearchError(null)
        setParticipantSearchCompleted(false)
        setEligibleParticipants([])
        try {
            const result = await client.listEligibleParticipants({ conversationId, search })
            if (
                currentScopeKeyRef.current !== scopeKey ||
                requestId !== participantSearchRequest.current ||
                selectedConversationIdRef.current !== conversationId
            ) {
                return
            }
            setEligibleParticipants(result)
            setParticipantSearchCompleted(true)
        } catch {
            if (
                currentScopeKeyRef.current === scopeKey &&
                requestId === participantSearchRequest.current &&
                selectedConversationIdRef.current === conversationId
            ) {
                setParticipantSearchError('request')
            }
        } finally {
            if (requestId === participantSearchRequest.current) setParticipantSearchLoading(false)
        }
    }

    const handleInviteParticipant = async (participant: MmoommRingoEligibleParticipantView) => {
        if (!client || !selectedConversationId || pendingInviteUserId) return
        const conversationId = selectedConversationId
        const requestId = ++inviteRequest.current
        setPendingInviteUserId(participant.userId)
        setInviteError(false)
        try {
            const added = await client.addParticipant({ conversationId, participantUserId: participant.userId })
            if (currentScopeKeyRef.current !== scopeKey || selectedConversationIdRef.current !== conversationId) return
            setParticipants((current) => mergeParticipants(current, [added], locale))
            setEligibleParticipants((current) => current.filter((entry) => entry.userId !== participant.userId))
        } catch {
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setInviteError(true)
            }
        } finally {
            if (inviteRequest.current === requestId) setPendingInviteUserId(null)
        }
    }

    const clearSelectedAttachment = () => {
        attachmentSelectionRequest.current += 1
        setSelectedAttachment(null)
        setAttachmentValidationError(null)
        setPreparingAttachment(false)
        if (attachmentInputRef.current) attachmentInputRef.current.value = ''
    }

    const handleAttachmentSelection = async (file: File | undefined) => {
        const requestId = ++attachmentSelectionRequest.current
        setSelectedAttachment(null)
        setAttachmentValidationError(null)
        setSendMessageError(false)
        if (!file) return
        if (file.size < 1) {
            setAttachmentValidationError('empty')
            return
        }
        if (file.size > PLAYCANVAS_RINGO_LIMITS.maxAttachmentBytes) {
            setAttachmentValidationError('tooLarge')
            return
        }

        setPreparingAttachment(true)
        try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            if (requestId !== attachmentSelectionRequest.current) return
            const mediaType = detectAttachmentMediaType(bytes)
            if (!mediaType) {
                setAttachmentValidationError('unsupportedType')
                return
            }
            const fileName = sanitizeAttachmentFileName(file.name)
            const sha256 = await sha256Hex(bytes)
            if (requestId !== attachmentSelectionRequest.current) return
            setSelectedAttachment({
                upload: { fileName, mediaType, content: bytes },
                retryIdentity: JSON.stringify([fileName, mediaType, bytes.byteLength, sha256])
            })
        } catch {
            if (requestId === attachmentSelectionRequest.current) setAttachmentValidationError('readError')
        } finally {
            if (requestId === attachmentSelectionRequest.current) setPreparingAttachment(false)
        }
    }

    const handleDownloadAttachment = async (conversationId: string, attachment: MmoommRingoMessageView['attachments'][number]) => {
        if (!client || downloadingAttachmentId) return
        setDownloadingAttachmentId(attachment.id)
        setAttachmentDownloadErrorId(null)
        try {
            const bytes = await client.downloadAttachment({ conversationId, attachmentId: attachment.id })
            if ((await sha256Hex(bytes)) !== attachment.sha256) throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
            const url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: attachment.mediaType }))
            const link = document.createElement('a')
            link.href = url
            link.download = attachment.fileName
            link.rel = 'noopener'
            link.hidden = true
            document.body.append(link)
            link.click()
            link.remove()
            window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        } catch {
            setAttachmentDownloadErrorId(attachment.id)
        } finally {
            setDownloadingAttachmentId(null)
        }
    }

    const handleSendMessage = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!client || !selectedConversation || !selectedConversationId || selectedConversation.isSystemEventStream || sendInFlight.current)
            return
        const content = messageDraft.trim()
        if (!content || content.length > MAX_MESSAGE_CHARACTERS || preparingAttachment || attachmentValidationError) return
        const conversationId = selectedConversationId
        const attachment = selectedAttachment?.upload
        const attachmentIdentity = selectedAttachment?.retryIdentity ?? null
        const retryKey = JSON.stringify([scopeKey, conversationId, content, attachmentIdentity])
        const operationId = pendingSendOperations.current.get(retryKey) ?? client.createOperationId()
        pendingSendOperations.current.set(retryKey, operationId)
        sendInFlight.current = true
        setSendingMessage(true)
        setSendMessageError(false)
        try {
            const message = await client.sendMessage({
                conversationId,
                content,
                idempotencyKey: operationId,
                ...(attachment ? { attachment } : {})
            })
            pendingSendOperations.current.delete(retryKey)
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setMessages((current) => mergeMessages(current, [message]))
                setMessageDraft((current) => (current.trim() === content ? '' : current))
                setSelectedAttachment((current) => (current?.retryIdentity === attachmentIdentity ? null : current))
                if (selectedAttachment?.retryIdentity === attachmentIdentity && attachmentInputRef.current) {
                    attachmentInputRef.current.value = ''
                }
            }
        } catch {
            if (currentScopeKeyRef.current === scopeKey && selectedConversationIdRef.current === conversationId) {
                setSendMessageError(true)
            }
        } finally {
            sendInFlight.current = false
            setSendingMessage(false)
        }
    }

    const formatDate = (value: string) =>
        new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))

    return (
        <AppMainLayout>
            <RuntimeAppearanceInjector appearance={appearance} />
            <Box
                component='main'
                aria-labelledby='ringo-application-title'
                sx={{
                    boxSizing: 'border-box',
                    width: '100%',
                    maxWidth: 1120,
                    minWidth: 0,
                    mx: 'auto',
                    px: { xs: 1.5, sm: 2.5 },
                    py: { xs: 2, sm: 3 },
                    overflowX: 'hidden'
                }}
            >
                <Stack spacing={2.5} sx={{ minWidth: 0 }}>
                    <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        spacing={1.5}
                        sx={[{ alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between' }, { minWidth: 0 }]}
                    >
                        <Box sx={{ minWidth: 0 }}>
                            <Typography id='ringo-application-title' component='h1' variant='h4' sx={{ overflowWrap: 'anywhere' }}>
                                {t('app.ringo.title', 'Application conversations')}
                            </Typography>
                            <Typography sx={[{ color: 'text.secondary' }, { mt: 0.5 }]}>
                                {t('app.ringo.description', 'Private conversations for this application.')}
                            </Typography>
                        </Box>
                        <Button
                            variant='contained'
                            onClick={() => void handleCreateConversation()}
                            disabled={!client || conversationsLoading || creatingConversation}
                            sx={{ flexShrink: 0, alignSelf: { xs: 'stretch', sm: 'center' } }}
                        >
                            {creatingConversation
                                ? t('app.ringo.creatingConversation', 'Creating conversation…')
                                : t('app.ringo.createConversation', 'New conversation')}
                        </Button>
                    </Stack>

                    {createConversationError ? (
                        <Alert severity='error' role='alert'>
                            {t('app.ringo.createError', 'Could not create a conversation. Try again.')}
                        </Alert>
                    ) : null}

                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(240px, 0.8fr) minmax(0, 1.8fr)' },
                            gap: 2,
                            minWidth: 0,
                            alignItems: 'start'
                        }}
                    >
                        <Card component='section' aria-labelledby='ringo-conversations-heading' sx={{ minWidth: 0, overflow: 'hidden' }}>
                            <CardContent sx={{ minWidth: 0, p: { xs: 1.5, sm: 2 } }}>
                                <Typography id='ringo-conversations-heading' component='h2' variant='h6' sx={{ mb: 1 }}>
                                    {t('app.ringo.conversationsHeading', 'Conversations')}
                                </Typography>
                                {conversationsLoading || !client ? (
                                    <BusyState label={t('app.ringo.loadingConversations', 'Loading conversations…')} />
                                ) : conversationsError ? (
                                    <Alert
                                        severity='error'
                                        action={
                                            <Button
                                                color='inherit'
                                                size='small'
                                                aria-label={t('app.ringo.retryConversations', 'Retry loading conversations')}
                                                onClick={() => setConversationRetry((value) => value + 1)}
                                            >
                                                {t('app.ringo.retry', 'Retry')}
                                            </Button>
                                        }
                                    >
                                        {t('app.ringo.conversationListError', 'Could not load conversations.')}
                                    </Alert>
                                ) : conversations.length === 0 ? (
                                    <Typography role='status' aria-live='polite' sx={{ color: 'text.secondary' }}>
                                        {t('app.ringo.emptyConversations', 'No conversations yet.')}
                                    </Typography>
                                ) : (
                                    <List
                                        aria-label={t('app.ringo.conversationsHeading', 'Conversations')}
                                        disablePadding
                                        sx={{ maxHeight: { xs: 280, md: 'calc(100dvh - 280px)' }, overflowY: 'auto', minWidth: 0 }}
                                    >
                                        {conversations.map((conversation) => (
                                            <ListItem key={conversation.id} disablePadding sx={{ minWidth: 0 }}>
                                                <ListItemButton
                                                    selected={conversation.id === selectedConversationId}
                                                    aria-pressed={conversation.id === selectedConversationId}
                                                    onClick={() => setSelectedConversationId(conversation.id)}
                                                    sx={{ minWidth: 0, alignItems: 'flex-start' }}
                                                >
                                                    <ListItemText
                                                        primary={conversation.providerName}
                                                        secondary={
                                                            conversation.unreadCount > 0
                                                                ? `${
                                                                      conversation.workspaceName || formatDate(conversation.createdAt)
                                                                  } · ${t('app.ringo.unreadCount', {
                                                                      count: conversation.unreadCount,
                                                                      defaultValue: 'Unread: {{count}}'
                                                                  })}`
                                                                : conversation.workspaceName || formatDate(conversation.createdAt)
                                                        }
                                                        sx={{ minWidth: 0 }}
                                                        slotProps={{
                                                            primary: { sx: { overflowWrap: 'anywhere' } },
                                                            secondary: { sx: { overflowWrap: 'anywhere' } }
                                                        }}
                                                    />
                                                </ListItemButton>
                                            </ListItem>
                                        ))}
                                    </List>
                                )}
                                {moreConversationsError ? (
                                    <Alert severity='error' role='alert' sx={{ mt: 1 }}>
                                        {t('app.ringo.moreConversationsError', 'Could not load more conversations.')}
                                    </Alert>
                                ) : null}
                                {conversationCursor && !conversationsLoading && !conversationsError ? (
                                    <Button
                                        onClick={() => void handleLoadMoreConversations()}
                                        disabled={loadingMoreConversations}
                                        sx={{ mt: 1, width: '100%' }}
                                    >
                                        {loadingMoreConversations
                                            ? t('app.ringo.loadingMoreConversations', 'Loading conversations…')
                                            : t('app.ringo.loadMoreConversations', 'Load more conversations')}
                                    </Button>
                                ) : null}
                            </CardContent>
                        </Card>

                        <Card component='section' aria-labelledby='ringo-messages-heading' sx={{ minWidth: 0, overflow: 'hidden' }}>
                            <CardContent
                                sx={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    minWidth: 0,
                                    minHeight: { xs: 360, md: 440 },
                                    maxHeight: { xs: 720, md: 'calc(100dvh - 220px)' },
                                    p: { xs: 1.5, sm: 2 }
                                }}
                            >
                                <Typography id='ringo-messages-heading' component='h2' variant='h6' sx={{ overflowWrap: 'anywhere' }}>
                                    {selectedConversation?.providerName ?? t('app.ringo.messagesHeading', 'Messages')}
                                </Typography>
                                {selectedConversation?.workspaceName ? (
                                    <Typography variant='body2' sx={[{ color: 'text.secondary' }, { mb: 1, overflowWrap: 'anywhere' }]}>
                                        {selectedConversation.workspaceName}
                                    </Typography>
                                ) : null}
                                <Divider sx={{ my: 1.25 }} />
                                {!selectedConversation ? (
                                    <Typography role='status' aria-live='polite' sx={[{ color: 'text.secondary' }, { py: 2 }]}>
                                        {conversationsLoading || !client
                                            ? t('app.ringo.loadingConversations', 'Loading conversations…')
                                            : t('app.ringo.selectConversation', 'Select a conversation to view messages.')}
                                    </Typography>
                                ) : messagesLoading ? (
                                    <BusyState label={t('app.ringo.loadingMessages', 'Loading messages…')} />
                                ) : messagesError ? (
                                    <Alert
                                        severity='error'
                                        role='alert'
                                        action={
                                            <Button
                                                color='inherit'
                                                size='small'
                                                aria-label={t('app.ringo.retryMessages', 'Retry loading messages')}
                                                onClick={() => setMessageRetry((value) => value + 1)}
                                            >
                                                {t('app.ringo.retry', 'Retry')}
                                            </Button>
                                        }
                                    >
                                        {t('app.ringo.messageHistoryError', 'Could not load messages.')}
                                    </Alert>
                                ) : (
                                    <>
                                        <Box
                                            role='region'
                                            tabIndex={0}
                                            aria-label={t('app.ringo.messagesHeading', 'Messages')}
                                            sx={{ minWidth: 0, flex: '1 1 auto', overflowY: 'auto', overflowX: 'hidden' }}
                                        >
                                            {messageCursor ? (
                                                <Button
                                                    onClick={() => void handleLoadOlderMessages()}
                                                    disabled={loadingOlderMessages}
                                                    sx={{ width: '100%', mb: 1 }}
                                                >
                                                    {loadingOlderMessages
                                                        ? t('app.ringo.loadingOlderMessages', 'Loading older messages…')
                                                        : t('app.ringo.loadOlderMessages', 'Load older messages')}
                                                </Button>
                                            ) : null}
                                            {olderMessagesError ? (
                                                <Alert severity='error' role='alert' sx={{ mb: 1 }}>
                                                    {t('app.ringo.olderMessagesError', 'Could not load older messages.')}
                                                </Alert>
                                            ) : null}
                                            {messages.length === 0 ? (
                                                <Typography role='status' aria-live='polite' sx={[{ color: 'text.secondary' }, { py: 2 }]}>
                                                    {t('app.ringo.emptyMessages', 'No messages in this conversation yet.')}
                                                </Typography>
                                            ) : (
                                                <List aria-label={t('app.ringo.messagesHeading', 'Messages')} disablePadding>
                                                    {messages.map((message) => (
                                                        <ListItem
                                                            key={message.id}
                                                            disableGutters
                                                            sx={{
                                                                minWidth: 0,
                                                                justifyContent: message.sender === 'self' ? 'flex-end' : 'flex-start'
                                                            }}
                                                        >
                                                            <Paper
                                                                variant='outlined'
                                                                sx={{
                                                                    boxSizing: 'border-box',
                                                                    maxWidth: 'min(92%, 46rem)',
                                                                    minWidth: 0,
                                                                    p: 1.25,
                                                                    overflowWrap: 'anywhere'
                                                                }}
                                                            >
                                                                <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                                                    {message.sender === 'self'
                                                                        ? t('app.ringo.senderYou', 'You')
                                                                        : t('app.ringo.senderOther', 'Other participant')}
                                                                    {' · '}
                                                                    {formatDate(message.createdAt)}
                                                                </Typography>
                                                                <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                                                                    {message.content}
                                                                </Typography>
                                                                {(message.attachments ?? []).map((attachment) => (
                                                                    <Box key={attachment.id} sx={{ mt: 1, minWidth: 0 }}>
                                                                        <Typography
                                                                            variant='body2'
                                                                            sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}
                                                                        >
                                                                            {attachment.fileName}
                                                                        </Typography>
                                                                        <Typography
                                                                            variant='caption'
                                                                            sx={[{ color: 'text.secondary' }, { display: 'block' }]}
                                                                        >
                                                                            {t('app.ringo.attachmentMetadata', {
                                                                                mediaType: attachment.mediaType,
                                                                                byteSize: attachment.byteSize,
                                                                                defaultValue: '{{mediaType}} · {{byteSize}} bytes'
                                                                            })}
                                                                        </Typography>
                                                                        <Button
                                                                            size='small'
                                                                            aria-label={t('app.ringo.downloadAttachmentNamed', {
                                                                                fileName: attachment.fileName,
                                                                                defaultValue: 'Download {{fileName}}'
                                                                            })}
                                                                            onClick={() =>
                                                                                void handleDownloadAttachment(
                                                                                    message.conversationId,
                                                                                    attachment
                                                                                )
                                                                            }
                                                                            disabled={downloadingAttachmentId !== null}
                                                                            sx={{ mt: 0.5 }}
                                                                        >
                                                                            {downloadingAttachmentId === attachment.id
                                                                                ? t('app.ringo.downloadingAttachment', 'Downloading…')
                                                                                : t('app.ringo.downloadAttachment', 'Download')}
                                                                        </Button>
                                                                        {attachmentDownloadErrorId === attachment.id ? (
                                                                            <Typography
                                                                                variant='caption'
                                                                                role='alert'
                                                                                sx={[{ color: 'error' }, { display: 'block' }]}
                                                                            >
                                                                                {t(
                                                                                    'app.ringo.attachmentDownloadError',
                                                                                    'Could not download the attachment. Try again.'
                                                                                )}
                                                                            </Typography>
                                                                        ) : null}
                                                                    </Box>
                                                                ))}
                                                            </Paper>
                                                        </ListItem>
                                                    ))}
                                                </List>
                                            )}
                                        </Box>
                                        {selectedConversation.isSystemEventStream ? (
                                            <Typography role='status' aria-live='polite' sx={[{ color: 'text.secondary' }, { mt: 1.5 }]}>
                                                {t('app.ringo.systemEventsReadOnly', 'System events are read-only.')}
                                            </Typography>
                                        ) : (
                                            <>
                                                {sendMessageError ? (
                                                    <Alert severity='error' role='alert' sx={{ mt: 1 }}>
                                                        {t(
                                                            'app.ringo.sendError',
                                                            'Could not send the message. Try again; the same message retry is safe.'
                                                        )}
                                                    </Alert>
                                                ) : null}
                                                <Box
                                                    component='form'
                                                    onSubmit={(event) => void handleSendMessage(event)}
                                                    sx={{ minWidth: 0, mt: 1.5 }}
                                                >
                                                    <TextField
                                                        fullWidth
                                                        multiline
                                                        minRows={3}
                                                        maxRows={8}
                                                        label={t('app.ringo.messageLabel', 'Message')}
                                                        placeholder={t('app.ringo.messagePlaceholder', 'Write your message…')}
                                                        value={messageDraft}
                                                        onChange={(event) => {
                                                            setMessageDraft(event.target.value)
                                                            setSendMessageError(false)
                                                        }}
                                                        helperText={t('app.ringo.messageCounter', {
                                                            count: messageDraft.length,
                                                            max: MAX_MESSAGE_CHARACTERS,
                                                            defaultValue: '{{count}} / {{max}}'
                                                        })}
                                                        slotProps={{ htmlInput: { maxLength: MAX_MESSAGE_CHARACTERS } }}
                                                    />
                                                    <Stack spacing={0.75} sx={{ mt: 1 }}>
                                                        <Stack
                                                            direction={{ xs: 'column', sm: 'row' }}
                                                            spacing={1}
                                                            sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
                                                        >
                                                            <Button
                                                                component='label'
                                                                variant='outlined'
                                                                disabled={!client || sendingMessage || preparingAttachment}
                                                                sx={{ alignSelf: { xs: 'stretch', sm: 'flex-start' } }}
                                                            >
                                                                {preparingAttachment
                                                                    ? t('app.ringo.preparingAttachment', 'Checking file…')
                                                                    : t('app.ringo.attachFile', 'Attach file')}
                                                                <input
                                                                    ref={attachmentInputRef}
                                                                    hidden
                                                                    type='file'
                                                                    accept={ATTACHMENT_ACCEPT}
                                                                    aria-label={t('app.ringo.attachFile', 'Attach file')}
                                                                    onChange={(event) =>
                                                                        void handleAttachmentSelection(event.currentTarget.files?.[0])
                                                                    }
                                                                />
                                                            </Button>
                                                            {selectedAttachment ? (
                                                                <Box sx={{ minWidth: 0, flex: 1 }}>
                                                                    <Typography variant='body2' sx={{ overflowWrap: 'anywhere' }}>
                                                                        {selectedAttachment.upload.fileName}
                                                                    </Typography>
                                                                    <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                                                        {t('app.ringo.attachmentMetadata', {
                                                                            mediaType: selectedAttachment.upload.mediaType,
                                                                            byteSize: selectedAttachment.upload.content.byteLength,
                                                                            defaultValue: '{{mediaType}} · {{byteSize}} bytes'
                                                                        })}
                                                                    </Typography>
                                                                </Box>
                                                            ) : null}
                                                            {selectedAttachment || attachmentValidationError ? (
                                                                <Button
                                                                    onClick={clearSelectedAttachment}
                                                                    disabled={sendingMessage}
                                                                    sx={{ flexShrink: 0 }}
                                                                >
                                                                    {t('app.ringo.removeAttachment', 'Remove attachment')}
                                                                </Button>
                                                            ) : null}
                                                        </Stack>
                                                        <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                                            {t(
                                                                'app.ringo.attachmentHint',
                                                                'JPEG, PNG, WebP, PDF, or plain text. Maximum size: 5 MiB.'
                                                            )}
                                                        </Typography>
                                                        {attachmentValidationError ? (
                                                            <Typography variant='caption' role='alert' sx={{ color: 'error' }}>
                                                                {attachmentValidationError === 'tooLarge'
                                                                    ? t(
                                                                          'app.ringo.attachmentTooLarge',
                                                                          'The attachment must be 5 MiB or smaller.'
                                                                      )
                                                                    : attachmentValidationError === 'unsupportedType'
                                                                    ? t(
                                                                          'app.ringo.attachmentUnsupportedType',
                                                                          'Choose a JPEG, PNG, WebP, PDF, or plain-text file.'
                                                                      )
                                                                    : attachmentValidationError === 'empty'
                                                                    ? t('app.ringo.attachmentEmpty', 'The attachment cannot be empty.')
                                                                    : t(
                                                                          'app.ringo.attachmentReadError',
                                                                          'Could not read this attachment. Choose another file.'
                                                                      )}
                                                            </Typography>
                                                        ) : null}
                                                    </Stack>
                                                    <Stack direction='row' sx={[{ justifyContent: 'flex-end' }, { mt: 1 }]}>
                                                        <Button
                                                            type='submit'
                                                            variant='contained'
                                                            disabled={
                                                                !client ||
                                                                sendingMessage ||
                                                                preparingAttachment ||
                                                                attachmentValidationError !== null ||
                                                                messageDraft.trim().length === 0
                                                            }
                                                        >
                                                            {sendingMessage
                                                                ? t('app.ringo.sendingMessage', 'Sending…')
                                                                : t('app.ringo.sendMessage', 'Send')}
                                                        </Button>
                                                    </Stack>
                                                </Box>
                                            </>
                                        )}
                                    </>
                                )}
                            </CardContent>
                        </Card>
                    </Box>

                    <Card component='section' aria-labelledby='ringo-participants-heading' sx={{ minWidth: 0, overflow: 'hidden' }}>
                        <CardContent sx={{ minWidth: 0, p: { xs: 1.5, sm: 2 } }}>
                            <Typography id='ringo-participants-heading' component='h2' variant='h6'>
                                {t('app.ringo.participantsHeading', 'Participants')}
                            </Typography>
                            {!selectedConversation ? (
                                <Typography sx={[{ color: 'text.secondary' }, { mt: 1 }]}>
                                    {conversationsLoading || !client
                                        ? t('app.ringo.loadingConversations', 'Loading conversations…')
                                        : t('app.ringo.selectConversation', 'Select a conversation to view messages.')}
                                </Typography>
                            ) : (
                                <>
                                    {participantsLoading ? (
                                        <BusyState label={t('app.ringo.loadingParticipants', 'Loading participants…')} />
                                    ) : participantsError ? (
                                        <Alert
                                            severity='error'
                                            role='alert'
                                            action={
                                                <Button
                                                    color='inherit'
                                                    size='small'
                                                    aria-label={t('app.ringo.retryParticipants', 'Retry loading participants')}
                                                    onClick={() => setParticipantsRetry((value) => value + 1)}
                                                >
                                                    {t('app.ringo.retry', 'Retry')}
                                                </Button>
                                            }
                                            sx={{ mt: 1 }}
                                        >
                                            {t('app.ringo.participantListError', 'Could not load participants.')}
                                        </Alert>
                                    ) : participants.length === 0 ? (
                                        <Typography role='status' aria-live='polite' sx={[{ color: 'text.secondary' }, { mt: 1 }]}>
                                            {t('app.ringo.emptyParticipants', 'No participants yet.')}
                                        </Typography>
                                    ) : (
                                        <List aria-label={t('app.ringo.participantsHeading', 'Participants')} disablePadding>
                                            {participants.map((participant) => (
                                                <ListItem key={participant.userId} disablePadding sx={{ minWidth: 0 }}>
                                                    <ListItemText
                                                        primary={participant.displayName}
                                                        sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
                                                    />
                                                </ListItem>
                                            ))}
                                        </List>
                                    )}
                                    {moreParticipantsError ? (
                                        <Alert severity='error' role='alert' sx={{ mt: 1 }}>
                                            {t('app.ringo.moreParticipantsError', 'Could not load more participants.')}
                                        </Alert>
                                    ) : null}
                                    {participantCursor && !participantsLoading && !participantsError ? (
                                        <Button
                                            onClick={() => void handleLoadMoreParticipants()}
                                            disabled={loadingMoreParticipants}
                                            sx={{ mt: 1 }}
                                        >
                                            {loadingMoreParticipants
                                                ? t('app.ringo.loadingMoreParticipants', 'Loading participants…')
                                                : t('app.ringo.loadMoreParticipants', 'Load more participants')}
                                        </Button>
                                    ) : null}
                                    <Divider sx={{ my: 2 }} />
                                    <Box component='form' onSubmit={(event) => void handleSearchParticipants(event)} sx={{ minWidth: 0 }}>
                                        <Stack
                                            direction={{ xs: 'column', sm: 'row' }}
                                            spacing={1}
                                            sx={{ alignItems: { xs: 'stretch', sm: 'flex-start' } }}
                                        >
                                            <TextField
                                                fullWidth
                                                type='search'
                                                label={t('app.ringo.participantSearchLabel', 'Find people to invite')}
                                                placeholder={t('app.ringo.participantSearchPlaceholder', 'Search by name')}
                                                value={participantSearch}
                                                onChange={(event) => {
                                                    participantSearchRequest.current += 1
                                                    setParticipantSearch(event.target.value)
                                                    setParticipantSearchLoading(false)
                                                    setEligibleParticipants([])
                                                    setParticipantSearchCompleted(false)
                                                    setParticipantSearchError(null)
                                                }}
                                                helperText={
                                                    participantSearchError === 'tooShort'
                                                        ? t('app.ringo.participantSearchTooShort', {
                                                              min: MIN_PARTICIPANT_SEARCH_CHARACTERS,
                                                              defaultValue: 'Enter at least {{min}} characters.'
                                                          })
                                                        : undefined
                                                }
                                                error={participantSearchError === 'tooShort'}
                                                slotProps={{ htmlInput: { maxLength: 120 } }}
                                            />
                                            <Button
                                                type='submit'
                                                variant='outlined'
                                                disabled={participantSearchLoading || !client}
                                                sx={{ flexShrink: 0, minHeight: 56 }}
                                            >
                                                {participantSearchLoading
                                                    ? t('app.ringo.searchingParticipants', 'Searching…')
                                                    : t('app.ringo.searchParticipants', 'Search')}
                                            </Button>
                                        </Stack>
                                    </Box>
                                    {participantSearchError === 'request' ? (
                                        <Alert severity='error' role='alert' sx={{ mt: 1 }}>
                                            {t('app.ringo.participantSearchError', 'Could not search people. Try again.')}
                                        </Alert>
                                    ) : null}
                                    {inviteError ? (
                                        <Alert severity='error' role='alert' sx={{ mt: 1 }}>
                                            {t('app.ringo.inviteError', 'Could not invite this person. Try again.')}
                                        </Alert>
                                    ) : null}
                                    {participantSearchCompleted && eligibleParticipants.length === 0 ? (
                                        <Typography role='status' aria-live='polite' sx={[{ color: 'text.secondary' }, { mt: 1 }]}>
                                            {t('app.ringo.noEligibleParticipants', 'No people match this search.')}
                                        </Typography>
                                    ) : null}
                                    {eligibleParticipants.length > 0 ? (
                                        <List
                                            aria-label={t('app.ringo.participantSearchLabel', 'People to invite')}
                                            disablePadding
                                            sx={{ mt: 1, minWidth: 0 }}
                                        >
                                            {eligibleParticipants.map((participant) => {
                                                const alreadyAdded = participants.some((entry) => entry.userId === participant.userId)
                                                const isPending = pendingInviteUserId === participant.userId
                                                return (
                                                    <ListItem
                                                        key={participant.userId}
                                                        disableGutters
                                                        sx={{ minWidth: 0, gap: 1, flexWrap: 'wrap', justifyContent: 'space-between' }}
                                                    >
                                                        <Typography sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                                                            {participant.displayName}
                                                        </Typography>
                                                        <Button
                                                            onClick={() => void handleInviteParticipant(participant)}
                                                            disabled={alreadyAdded || pendingInviteUserId !== null}
                                                            aria-label={
                                                                alreadyAdded
                                                                    ? t('app.ringo.participantAdded', 'Added')
                                                                    : t('app.ringo.inviteParticipant', {
                                                                          name: participant.displayName,
                                                                          defaultValue: 'Invite {{name}}'
                                                                      })
                                                            }
                                                        >
                                                            {alreadyAdded
                                                                ? t('app.ringo.participantAdded', 'Added')
                                                                : isPending
                                                                ? t('app.ringo.invitingParticipant', 'Inviting…')
                                                                : t('app.ringo.inviteParticipant', {
                                                                      name: participant.displayName,
                                                                      defaultValue: 'Invite {{name}}'
                                                                  })}
                                                        </Button>
                                                    </ListItem>
                                                )
                                            })}
                                        </List>
                                    ) : null}
                                </>
                            )}
                        </CardContent>
                    </Card>
                </Stack>
            </Box>
        </AppMainLayout>
    )
}
