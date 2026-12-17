import { useEffect, useMemo, useRef, useState } from 'react'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Divider from '@mui/material/Divider'
import FormControl from '@mui/material/FormControl'
import FormHelperText from '@mui/material/FormHelperText'
import InputLabel from '@mui/material/InputLabel'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
    PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES,
    PLAYCANVAS_RINGO_LIMITS,
    playCanvasRingoAttachmentUploadSchema,
    type PlayCanvasRingoAttachment,
    type PlayCanvasRingoAttachmentUpload,
    type PlayCanvasRingoSystemEvent
} from '@teknokomo/platformo-react-contracts/playcanvas/ringo'
import { uuidV7Schema } from '@universo-react/utils'
import type { DashboardDetailsSlot } from '../dashboard/contracts'
import {
    createRingoApiClient,
    MAX_RINGO_MESSAGE_CHARACTERS,
    ringoQueryKeys,
    type RingoApiScope,
    type RingoConversation,
    type RingoMessage,
    type RingoProviderPolicy
} from './ringoApi'

const toErrorCode = (error: unknown): string | null => {
    if (!error || typeof error !== 'object') return null
    const candidate = error as { code?: unknown; message?: unknown }
    if (typeof candidate.code === 'string') return candidate.code
    return typeof candidate.message === 'string' && candidate.message.startsWith('RINGO_') ? candidate.message : null
}

const compareMessages = (left: RingoMessage, right: RingoMessage): number => {
    const leftSequence = BigInt(left.sequence)
    const rightSequence = BigInt(right.sequence)
    return leftSequence < rightSequence ? -1 : leftSequence > rightSequence ? 1 : 0
}

const useDebouncedValue = (value: string, delayMs = 250): string => {
    const [debouncedValue, setDebouncedValue] = useState(value)

    useEffect(() => {
        const timeout = setTimeout(() => setDebouncedValue(value), delayMs)
        return () => clearTimeout(timeout)
    }, [delayMs, value])

    return debouncedValue
}

const formatTimestamp = (value: string, locale: 'en' | 'ru'): string => {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return ''
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

const sha256Bytes = async (bytes: Uint8Array): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer)
    return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const formatAttachmentSize = (byteSize: number, locale: 'en' | 'ru'): string =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'narrow', maximumFractionDigits: 0 }).format(byteSize)

export interface RingoConsumerPanelProps {
    details: DashboardDetailsSlot
}

/** Authenticated standalone Ringo consumer UI, hosted inside the Messenger app shell. */
export function RingoConsumerPanel({ details }: RingoConsumerPanelProps) {
    const { t } = useTranslation('apps')
    const queryClient = useQueryClient()
    const locale: 'en' | 'ru' = details.locale?.toLowerCase().startsWith('ru') ? 'ru' : 'en'
    const applicationId = details.applicationId ?? ''
    const workspaceId = details.currentWorkspaceId ?? null
    const validApplicationId = uuidV7Schema.safeParse(applicationId).success
    const validWorkspaceId = workspaceId === null || uuidV7Schema.safeParse(workspaceId).success
    const apiBaseUrl = details.apiBaseUrl ?? '/api/v1'
    const scope = useMemo<RingoApiScope | null>(
        () => (validApplicationId && validWorkspaceId ? { apiBaseUrl, applicationId, workspaceId, locale } : null),
        [apiBaseUrl, applicationId, locale, validApplicationId, validWorkspaceId, workspaceId]
    )
    const api = useMemo(() => (scope ? createRingoApiClient(scope) : null), [scope])
    const canConnectProviders = details.permissions?.manageApplication === true

    const [providerSearch, setProviderSearch] = useState('')
    const deferredProviderSearch = useDebouncedValue(providerSearch.trim())
    const [selectedProviderId, setSelectedProviderId] = useState('')
    const [selectedProviderWorkspaceId, setSelectedProviderWorkspaceId] = useState('')
    const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null)
    const [participantSearch, setParticipantSearch] = useState('')
    const deferredParticipantSearch = useDebouncedValue(participantSearch.trim())
    const [draft, setDraft] = useState('')
    const [policyDraft, setPolicyDraft] = useState<RingoProviderPolicy | null>(null)
    const [policySaved, setPolicySaved] = useState(false)
    const [selectedAttachment, setSelectedAttachment] = useState<File | null>(null)
    const [downloadingAttachmentId, setDownloadingAttachmentId] = useState<string | null>(null)
    const [actionError, setActionError] = useState<unknown>(null)
    const [notice, setNotice] = useState<'providerConnected' | 'conversationCreated' | 'participantAdded' | null>(null)
    const pendingMessageOperations = useRef(new Map<string, { conversationId: string; content: string; idempotencyKey: string }>())
    const messageHistoryRef = useRef<HTMLDivElement | null>(null)
    const attachmentInputRef = useRef<HTMLInputElement | null>(null)
    const attachmentObjectUrls = useRef(new Set<string>())

    useEffect(
        () => () => {
            for (const url of attachmentObjectUrls.current) URL.revokeObjectURL(url)
            attachmentObjectUrls.current.clear()
        },
        []
    )

    useEffect(() => {
        setSelectedAttachment(null)
        if (attachmentInputRef.current) attachmentInputRef.current.value = ''
    }, [selectedConversationId])

    const availableProvidersQuery = useQuery({
        queryKey: scope ? ringoQueryKeys.availableProviders(scope, deferredProviderSearch) : ['ringo', 'disabled', 'available'],
        queryFn: ({ signal }) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.listAvailableProviders(deferredProviderSearch, signal)
        },
        enabled: Boolean(api),
        retry: false,
        gcTime: 0
    })
    const connectedProvidersQuery = useQuery({
        queryKey: scope ? ringoQueryKeys.connectedProviders(scope) : ['ringo', 'disabled', 'providers'],
        queryFn: ({ signal }) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.listConnectedProviders(signal)
        },
        enabled: Boolean(api),
        retry: false,
        gcTime: 0
    })
    const providerPolicyQuery = useQuery({
        queryKey: scope ? ringoQueryKeys.providerPolicy(scope) : ['ringo', 'disabled', 'provider-policy'],
        queryFn: ({ signal }) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.getProviderPolicy(signal)
        },
        enabled: Boolean(api && canConnectProviders),
        retry: false,
        gcTime: 0
    })

    useEffect(() => {
        if (providerPolicyQuery.data) setPolicyDraft(providerPolicyQuery.data)
    }, [providerPolicyQuery.data])
    const conversationsQuery = useInfiniteQuery({
        queryKey: scope ? ringoQueryKeys.conversations(scope) : ['ringo', 'disabled', 'conversations'],
        queryFn: ({ pageParam, signal }) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.listConversations({ cursor: pageParam, signal })
        },
        initialPageParam: null as string | null,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        enabled: Boolean(api),
        retry: false,
        gcTime: 0
    })

    const availableProviders = availableProvidersQuery.data ?? []
    const connectedProviders = connectedProvidersQuery.data ?? []
    const conversations = useMemo(() => conversationsQuery.data?.pages.flatMap((page) => page.items) ?? [], [conversationsQuery.data])
    const selectedConversation = conversations.find((conversation) => conversation.id === selectedConversationId) ?? null
    const selectedProvider = availableProviders.find((provider) => provider.providerApplicationId === selectedProviderId)
    const selectedProviderAlreadyConnected = connectedProviders.some((provider) => provider.providerApplicationId === selectedProviderId)
    const needsProviderWorkspace = Boolean(selectedProvider?.providerWorkspaces.length)
    const providerWorkspaceSelected = Boolean(
        selectedProvider?.providerWorkspaces.some((workspace) => workspace.workspaceId === selectedProviderWorkspaceId)
    )

    const connectProviderMutation = useMutation({
        mutationFn: async () => {
            if (!api || !selectedProvider) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            await api.connectProvider({
                providerApplicationId: selectedProvider.providerApplicationId,
                ...(needsProviderWorkspace ? { providerWorkspaceId: selectedProviderWorkspaceId } : {})
            })
        },
        onMutate: () => {
            setActionError(null)
            setNotice(null)
        },
        onSuccess: async () => {
            setSelectedProviderId('')
            setSelectedProviderWorkspaceId('')
            setNotice('providerConnected')
            if (scope) await queryClient.invalidateQueries({ queryKey: ringoQueryKeys.root(scope) })
        },
        onError: setActionError
    })

    const createConversationMutation = useMutation({
        mutationFn: (providerApplicationId: string) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.createConversation(providerApplicationId)
        },
        onMutate: () => {
            setActionError(null)
            setNotice(null)
        },
        onSuccess: async (conversation: RingoConversation) => {
            setSelectedConversationId(conversation.id)
            setDraft('')
            setNotice('conversationCreated')
            if (scope) await queryClient.invalidateQueries({ queryKey: ringoQueryKeys.conversations(scope) })
        },
        onError: setActionError
    })

    const updateProviderPolicyMutation = useMutation({
        mutationFn: (policy: RingoProviderPolicy) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.updateProviderPolicy(policy)
        },
        onMutate: () => {
            setActionError(null)
            setPolicySaved(false)
        },
        onSuccess: async (policy) => {
            setPolicyDraft(policy)
            setPolicySaved(true)
            if (scope) await queryClient.invalidateQueries({ queryKey: ringoQueryKeys.providerPolicy(scope) })
        },
        onError: setActionError
    })

    const messageQuery = useInfiniteQuery({
        queryKey:
            scope && selectedConversationId ? ringoQueryKeys.messages(scope, selectedConversationId) : ['ringo', 'disabled', 'messages'],
        queryFn: ({ pageParam, signal }) => {
            if (!api || !selectedConversationId) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.listMessages({ conversationId: selectedConversationId, cursor: pageParam, signal })
        },
        initialPageParam: null as string | null,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        enabled: Boolean(api && selectedConversationId),
        retry: false,
        gcTime: 0
    })
    const participantQuery = useInfiniteQuery({
        queryKey:
            scope && selectedConversationId
                ? ringoQueryKeys.participants(scope, selectedConversationId)
                : ['ringo', 'disabled', 'participants'],
        queryFn: ({ pageParam, signal }) => {
            if (!api || !selectedConversationId) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.listParticipants({ conversationId: selectedConversationId, cursor: pageParam, signal })
        },
        initialPageParam: null as string | null,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        enabled: Boolean(api && selectedConversationId && !selectedConversation?.isSystemEventStream),
        retry: false,
        gcTime: 0
    })
    const eligibleParticipantsQuery = useQuery({
        queryKey:
            scope && selectedConversationId
                ? [...ringoQueryKeys.eligibleParticipants(scope, selectedConversationId), deferredParticipantSearch]
                : ['ringo', 'disabled', 'eligible-participants'],
        queryFn: ({ signal }) => {
            if (!api || !selectedConversationId) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.listEligibleParticipants({
                conversationId: selectedConversationId,
                search: deferredParticipantSearch,
                signal
            })
        },
        enabled: Boolean(
            api && selectedConversationId && !selectedConversation?.isSystemEventStream && deferredParticipantSearch.length >= 2
        ),
        retry: false,
        gcTime: 0
    })

    const messages = useMemo(
        () => (messageQuery.data?.pages.flatMap((page) => page.items) ?? []).sort(compareMessages),
        [messageQuery.data]
    )
    const participants = useMemo(() => participantQuery.data?.pages.flatMap((page) => page.items) ?? [], [participantQuery.data])
    const latestMessageSequence = messages[messages.length - 1]?.sequence

    useEffect(() => {
        setSelectedConversationId(null)
        setDraft('')
        setParticipantSearch('')
    }, [applicationId, workspaceId])

    useEffect(() => {
        if (selectedConversationId || conversations.length === 0) return
        setSelectedConversationId(conversations[0].id)
    }, [conversations, selectedConversationId])

    useEffect(() => {
        const history = messageHistoryRef.current
        if (history) history.scrollTop = history.scrollHeight
    }, [latestMessageSequence, selectedConversationId])

    const sendMessageMutation = useMutation({
        mutationFn: async (input: {
            conversationId: string
            content: string
            operationKey: string
            attachment?: PlayCanvasRingoAttachmentUpload
            attachmentFile?: File
        }) => {
            if (!api) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            let operation = pendingMessageOperations.current.get(input.operationKey)
            if (!operation) {
                operation = {
                    conversationId: input.conversationId,
                    content: input.content,
                    idempotencyKey: api.createOperationId()
                }
                pendingMessageOperations.current.set(input.operationKey, operation)
            }
            return api.sendMessage({ ...operation, content: input.content, ...(input.attachment ? { attachment: input.attachment } : {}) })
        },
        onMutate: () => {
            setActionError(null)
            setNotice(null)
        },
        onSuccess: async (_message, input) => {
            pendingMessageOperations.current.delete(input.operationKey)
            setDraft((current) => (current.trim() === input.content.trim() ? '' : current))
            if (input.attachmentFile) {
                setSelectedAttachment((current) => (current === input.attachmentFile ? null : current))
                if (attachmentInputRef.current) attachmentInputRef.current.value = ''
            }
            if (scope) await queryClient.invalidateQueries({ queryKey: ringoQueryKeys.messages(scope, input.conversationId) })
        },
        onError: setActionError
    })

    const addParticipantMutation = useMutation({
        mutationFn: (participantUserId: string) => {
            if (!api || !selectedConversationId) throw new Error('RINGO_CONTEXT_UNAVAILABLE')
            return api.addParticipant({ conversationId: selectedConversationId, participantUserId })
        },
        onMutate: () => {
            setActionError(null)
            setNotice(null)
        },
        onSuccess: async () => {
            setParticipantSearch('')
            setNotice('participantAdded')
            if (scope && selectedConversationId) {
                await Promise.all([
                    queryClient.invalidateQueries({ queryKey: ringoQueryKeys.participants(scope, selectedConversationId) }),
                    queryClient.invalidateQueries({ queryKey: ringoQueryKeys.eligibleParticipants(scope, selectedConversationId) })
                ])
            }
        },
        onError: setActionError
    })

    const errorMessage = (error: unknown): string => {
        switch (toErrorCode(error)) {
            case 'RINGO_PROVIDER_ACCESS_DENIED':
                return t('messenger.ringo.errors.providerAccessDenied')
            case 'RINGO_NOT_FOUND':
                return t('messenger.ringo.errors.resourceUnavailable')
            case 'RINGO_IDEMPOTENCY_CONFLICT':
                return t('messenger.ringo.errors.messageConflict')
            case 'RINGO_MESSAGE_EXPIRED':
                return t('messenger.ringo.errors.messageExpired')
            case 'RINGO_RATE_LIMITED':
                return t('messenger.ringo.errors.rateLimited')
            case 'RINGO_READ_RATE_LIMITED':
                return t('messenger.ringo.errors.readRateLimited')
            case 'RINGO_DAILY_QUOTA_EXCEEDED':
                return t('messenger.ringo.errors.dailyQuotaExceeded')
            case 'RINGO_CONVERSATION_QUOTA_EXCEEDED':
                return t('messenger.ringo.errors.conversationQuotaExceeded')
            case 'RINGO_MESSAGE_TOO_LONG':
                return t('messenger.ringo.errors.messageTooLong')
            case 'RINGO_WORKSPACE_REQUIRED':
                return t('messenger.ringo.errors.workspaceRequired')
            case 'RINGO_INVALID_REQUEST':
                return t('messenger.ringo.errors.invalidRequest')
            case 'RINGO_INVALID_RESPONSE':
                return t('messenger.ringo.errors.invalidResponse')
            case 'RINGO_ATTACHMENT_DOWNLOAD_FAILED':
            case 'RINGO_ATTACHMENT_RESPONSE_INVALID':
                return t('messenger.ringo.errors.attachmentDownloadFailed')
            default:
                return t('messenger.ringo.errors.requestFailed')
        }
    }

    const handleSend = async () => {
        if (!selectedConversationId || selectedConversation?.isSystemEventStream || !draft.trim() || sendMessageMutation.isPending) return
        const content = draft.trim()
        try {
            let attachment: PlayCanvasRingoAttachmentUpload | undefined
            let attachmentFingerprint = ''
            if (selectedAttachment) {
                if (
                    !PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES.includes(
                        selectedAttachment.type as (typeof PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES)[number]
                    ) ||
                    selectedAttachment.size < 1 ||
                    selectedAttachment.size > PLAYCANVAS_RINGO_LIMITS.maxAttachmentBytes
                ) {
                    throw new Error('RINGO_INVALID_REQUEST')
                }
                const bytes = new Uint8Array(await selectedAttachment.arrayBuffer())
                attachment = playCanvasRingoAttachmentUploadSchema.parse({
                    fileName: selectedAttachment.name.trim(),
                    mediaType: selectedAttachment.type,
                    content: bytes
                })
                attachmentFingerprint = JSON.stringify([
                    attachment.fileName,
                    attachment.mediaType,
                    attachment.content.byteLength,
                    await sha256Bytes(attachment.content)
                ])
            }
            const operationKey = JSON.stringify([selectedConversationId, content, attachmentFingerprint])
            sendMessageMutation.mutate({
                conversationId: selectedConversationId,
                content,
                operationKey,
                ...(attachment ? { attachment, attachmentFile: selectedAttachment ?? undefined } : {})
            })
        } catch (error) {
            setActionError(error)
        }
    }

    const systemEventText = (event: PlayCanvasRingoSystemEvent): string => {
        const localized = (value: { en: string; ru: string }) => value[locale]
        if (event.type === 'mission_completed') {
            return t(
                event.rewardLabel
                    ? 'messenger.ringo.messages.events.missionCompletedWithReward'
                    : 'messenger.ringo.messages.events.missionCompleted',
                {
                    missionName: localized(event.missionName),
                    ...(event.rewardLabel ? { rewardLabel: localized(event.rewardLabel) } : {})
                }
            )
        }
        return t('messenger.ringo.messages.events.organizationMemberJoined', {
            memberName: localized(event.memberName),
            organizationName: localized(event.organizationName)
        })
    }

    const handleDownloadAttachment = async (conversationId: string, attachment: PlayCanvasRingoAttachment): Promise<void> => {
        if (!api || downloadingAttachmentId) return
        setDownloadingAttachmentId(attachment.id)
        setActionError(null)
        try {
            const bytes = await api.downloadAttachment({ conversationId, attachment })
            if ((await sha256Bytes(bytes)) !== attachment.sha256) throw new Error('RINGO_ATTACHMENT_RESPONSE_INVALID')
            const objectUrl = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: attachment.mediaType }))
            attachmentObjectUrls.current.add(objectUrl)
            const link = document.createElement('a')
            link.href = objectUrl
            link.download = attachment.fileName
            link.rel = 'noopener'
            link.click()
            window.setTimeout(() => {
                URL.revokeObjectURL(objectUrl)
                attachmentObjectUrls.current.delete(objectUrl)
            }, 1000)
        } catch {
            setActionError(new Error('RINGO_ATTACHMENT_DOWNLOAD_FAILED'))
        } finally {
            setDownloadingAttachmentId(null)
        }
    }

    const handleAttachmentChange = (file: File | null): void => {
        if (!file) return
        if (
            !file.name.trim() ||
            file.name.trim().length > PLAYCANVAS_RINGO_LIMITS.maxFileNameLength ||
            file.size < 1 ||
            file.size > PLAYCANVAS_RINGO_LIMITS.maxAttachmentBytes ||
            !PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES.includes(file.type as (typeof PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES)[number])
        ) {
            setActionError(new Error('RINGO_INVALID_REQUEST'))
            if (attachmentInputRef.current) attachmentInputRef.current.value = ''
            return
        }
        setActionError(null)
        setSelectedAttachment(file)
    }

    const noticeMessage =
        notice === 'providerConnected'
            ? t('messenger.ringo.notices.providerConnected')
            : notice === 'conversationCreated'
            ? t('messenger.ringo.notices.conversationCreated')
            : notice === 'participantAdded'
            ? t('messenger.ringo.notices.participantAdded')
            : null

    if (!scope || !api) {
        return <Alert severity='error'>{t('messenger.ringo.errors.runtimeUnavailable')}</Alert>
    }

    return (
        <Box data-testid='ringo-consumer-panel' sx={{ width: '100%', minWidth: 0, maxWidth: '100%', overflow: 'hidden' }}>
            <Stack spacing={2}>
                <Box>
                    <Typography component='h1' variant='h4'>
                        {t('messenger.ringo.title')}
                    </Typography>
                    <Typography sx={{ color: 'text.secondary' }}>{t('messenger.ringo.subtitle')}</Typography>
                </Box>

                {actionError ? <Alert severity='error'>{errorMessage(actionError)}</Alert> : null}
                {noticeMessage ? (
                    <Alert severity='success' role='status'>
                        {noticeMessage}
                    </Alert>
                ) : null}

                {canConnectProviders ? (
                    <Paper component='section' variant='outlined' sx={{ p: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
                        <Stack spacing={1.5}>
                            <Box>
                                <Typography component='h2' variant='h6'>
                                    {t('messenger.ringo.policy.title')}
                                </Typography>
                                <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                    {t('messenger.ringo.policy.description')}
                                </Typography>
                            </Box>
                            {providerPolicyQuery.isLoading ? (
                                <CircularProgress size={22} aria-label={t('messenger.ringo.loading')} />
                            ) : providerPolicyQuery.isError ? (
                                <Alert
                                    severity='error'
                                    action={
                                        <Button color='inherit' size='small' onClick={() => void providerPolicyQuery.refetch()}>
                                            {t('messenger.ringo.retry')}
                                        </Button>
                                    }
                                >
                                    {errorMessage(providerPolicyQuery.error)}
                                </Alert>
                            ) : policyDraft ? (
                                <>
                                    <Box
                                        component='form'
                                        aria-label={t('messenger.ringo.policy.formLabel')}
                                        sx={{
                                            display: 'grid',
                                            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' },
                                            gap: 1.5,
                                            minWidth: 0
                                        }}
                                    >
                                        <TextField
                                            fullWidth
                                            type='number'
                                            label={t('messenger.ringo.policy.retentionDays')}
                                            value={policyDraft.retentionDays}
                                            slotProps={{ htmlInput: { min: 1, max: 3650, step: 1 } }}
                                            helperText={t('messenger.ringo.policy.retentionHelp')}
                                            onChange={(event) => {
                                                setPolicySaved(false)
                                                setPolicyDraft((current) =>
                                                    current ? { ...current, retentionDays: Number(event.target.value) } : current
                                                )
                                            }}
                                        />
                                        <TextField
                                            fullWidth
                                            type='number'
                                            label={t('messenger.ringo.policy.messagesPerMinute')}
                                            value={policyDraft.maxMessagesPerMinute}
                                            slotProps={{ htmlInput: { min: 1, max: 600, step: 1 } }}
                                            helperText={t('messenger.ringo.policy.messagesPerMinuteHelp')}
                                            onChange={(event) => {
                                                setPolicySaved(false)
                                                setPolicyDraft((current) =>
                                                    current ? { ...current, maxMessagesPerMinute: Number(event.target.value) } : current
                                                )
                                            }}
                                        />
                                        <TextField
                                            fullWidth
                                            type='number'
                                            label={t('messenger.ringo.policy.messagesPerDay')}
                                            value={policyDraft.maxMessagesPerDay}
                                            slotProps={{ htmlInput: { min: 1, max: 100000, step: 1 } }}
                                            helperText={t('messenger.ringo.policy.messagesPerDayHelp')}
                                            onChange={(event) => {
                                                setPolicySaved(false)
                                                setPolicyDraft((current) =>
                                                    current ? { ...current, maxMessagesPerDay: Number(event.target.value) } : current
                                                )
                                            }}
                                        />
                                        <TextField
                                            fullWidth
                                            type='number'
                                            label={t('messenger.ringo.policy.messagesPerConversation')}
                                            value={policyDraft.maxMessagesPerConversation}
                                            slotProps={{ htmlInput: { min: 1, max: 100000, step: 1 } }}
                                            helperText={t('messenger.ringo.policy.messagesPerConversationHelp')}
                                            onChange={(event) => {
                                                setPolicySaved(false)
                                                setPolicyDraft((current) =>
                                                    current
                                                        ? { ...current, maxMessagesPerConversation: Number(event.target.value) }
                                                        : current
                                                )
                                            }}
                                        />
                                        <TextField
                                            fullWidth
                                            type='number'
                                            label={t('messenger.ringo.policy.messageCharacters')}
                                            value={policyDraft.maxMessageCharacters}
                                            slotProps={{ htmlInput: { min: 1, max: 20000, step: 1 } }}
                                            helperText={t('messenger.ringo.policy.messageCharactersHelp')}
                                            onChange={(event) => {
                                                setPolicySaved(false)
                                                setPolicyDraft((current) =>
                                                    current ? { ...current, maxMessageCharacters: Number(event.target.value) } : current
                                                )
                                            }}
                                        />
                                        <TextField
                                            fullWidth
                                            type='number'
                                            label={t('messenger.ringo.policy.readsPerMinute')}
                                            value={policyDraft.maxReadsPerMinute}
                                            slotProps={{ htmlInput: { min: 1, max: 1200, step: 1 } }}
                                            helperText={t('messenger.ringo.policy.readsPerMinuteHelp')}
                                            onChange={(event) => {
                                                setPolicySaved(false)
                                                setPolicyDraft((current) =>
                                                    current ? { ...current, maxReadsPerMinute: Number(event.target.value) } : current
                                                )
                                            }}
                                        />
                                    </Box>
                                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
                                        <Button
                                            variant='contained'
                                            disabled={
                                                updateProviderPolicyMutation.isPending ||
                                                policyDraft.retentionDays < 1 ||
                                                policyDraft.retentionDays > 3650 ||
                                                policyDraft.maxMessagesPerMinute < 1 ||
                                                policyDraft.maxMessagesPerMinute > 600 ||
                                                policyDraft.maxMessagesPerDay < 1 ||
                                                policyDraft.maxMessagesPerDay > 100000 ||
                                                policyDraft.maxMessagesPerConversation < 1 ||
                                                policyDraft.maxMessagesPerConversation > 100000 ||
                                                policyDraft.maxMessageCharacters < 1 ||
                                                policyDraft.maxMessageCharacters > MAX_RINGO_MESSAGE_CHARACTERS ||
                                                policyDraft.maxReadsPerMinute < 1 ||
                                                policyDraft.maxReadsPerMinute > 1200 ||
                                                !Object.values(policyDraft).every(Number.isSafeInteger) ||
                                                Object.keys(policyDraft).every(
                                                    (key) =>
                                                        policyDraft[key as keyof RingoProviderPolicy] ===
                                                        providerPolicyQuery.data?.[key as keyof RingoProviderPolicy]
                                                )
                                            }
                                            onClick={() => updateProviderPolicyMutation.mutate(policyDraft)}
                                        >
                                            {updateProviderPolicyMutation.isPending
                                                ? t('messenger.ringo.policy.saving')
                                                : t('messenger.ringo.policy.save')}
                                        </Button>
                                        {policySaved ? (
                                            <Typography role='status' variant='body2' sx={{ color: 'success.main' }}>
                                                {t('messenger.ringo.policy.saved')}
                                            </Typography>
                                        ) : null}
                                    </Stack>
                                </>
                            ) : null}
                        </Stack>
                    </Paper>
                ) : null}

                <Paper component='section' variant='outlined' sx={{ p: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
                    <Stack spacing={1.5}>
                        <Typography component='h2' variant='h6'>
                            {t('messenger.ringo.providers.title')}
                        </Typography>
                        <TextField
                            fullWidth
                            size='small'
                            type='search'
                            label={t('messenger.ringo.providers.searchLabel')}
                            value={providerSearch}
                            onChange={(event) => setProviderSearch(event.target.value)}
                        />
                        {availableProvidersQuery.isLoading ? (
                            <CircularProgress size={22} aria-label={t('messenger.ringo.loading')} />
                        ) : availableProvidersQuery.isError ? (
                            <Alert
                                severity='error'
                                action={
                                    <Button color='inherit' size='small' onClick={() => void availableProvidersQuery.refetch()}>
                                        {t('messenger.ringo.retry')}
                                    </Button>
                                }
                            >
                                {errorMessage(availableProvidersQuery.error)}
                            </Alert>
                        ) : availableProviders.length === 0 ? (
                            <Typography sx={{ color: 'text.secondary' }}>{t('messenger.ringo.providers.empty')}</Typography>
                        ) : (
                            <Stack spacing={1.25}>
                                <FormControl fullWidth size='small'>
                                    <InputLabel id='ringo-provider-label'>{t('messenger.ringo.providers.providerLabel')}</InputLabel>
                                    <Select<string>
                                        labelId='ringo-provider-label'
                                        id='ringo-provider-select'
                                        value={selectedProviderId}
                                        label={t('messenger.ringo.providers.providerLabel')}
                                        onChange={(event) => {
                                            setSelectedProviderId(event.target.value)
                                            setSelectedProviderWorkspaceId('')
                                        }}
                                    >
                                        {availableProviders.map((provider) => (
                                            <MenuItem key={provider.providerApplicationId} value={provider.providerApplicationId}>
                                                {provider.providerName}
                                            </MenuItem>
                                        ))}
                                    </Select>
                                </FormControl>
                                {needsProviderWorkspace && selectedProvider ? (
                                    <FormControl fullWidth size='small' required>
                                        <InputLabel id='ringo-provider-workspace-label'>
                                            {t('messenger.ringo.providers.workspaceLabel')}
                                        </InputLabel>
                                        <Select<string>
                                            labelId='ringo-provider-workspace-label'
                                            id='ringo-provider-workspace-select'
                                            value={selectedProviderWorkspaceId}
                                            label={t('messenger.ringo.providers.workspaceLabel')}
                                            onChange={(event) => setSelectedProviderWorkspaceId(event.target.value)}
                                        >
                                            {selectedProvider.providerWorkspaces.map((workspace) => (
                                                <MenuItem key={workspace.workspaceId} value={workspace.workspaceId}>
                                                    {workspace.workspaceName}
                                                </MenuItem>
                                            ))}
                                        </Select>
                                        <FormHelperText>{t('messenger.ringo.providers.workspaceHelp')}</FormHelperText>
                                    </FormControl>
                                ) : selectedProvider ? (
                                    <FormHelperText>{t('messenger.ringo.providers.noWorkspaceRequired')}</FormHelperText>
                                ) : null}
                                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
                                    <Button
                                        variant='contained'
                                        disabled={
                                            !selectedProvider ||
                                            selectedProviderAlreadyConnected ||
                                            !canConnectProviders ||
                                            (needsProviderWorkspace && !providerWorkspaceSelected) ||
                                            connectProviderMutation.isPending
                                        }
                                        onClick={() => connectProviderMutation.mutate()}
                                    >
                                        {connectProviderMutation.isPending
                                            ? t('messenger.ringo.providers.connecting')
                                            : selectedProviderAlreadyConnected
                                            ? t('messenger.ringo.providers.connected')
                                            : t('messenger.ringo.providers.connect')}
                                    </Button>
                                    {!canConnectProviders ? (
                                        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                            {t('messenger.ringo.providers.managerRequired')}
                                        </Typography>
                                    ) : null}
                                </Stack>
                            </Stack>
                        )}

                        <Divider />
                        <Typography component='h3' variant='subtitle1'>
                            {t('messenger.ringo.providers.connectedTitle')}
                        </Typography>
                        {connectedProvidersQuery.isLoading ? (
                            <CircularProgress size={22} aria-label={t('messenger.ringo.loading')} />
                        ) : connectedProvidersQuery.isError ? (
                            <Alert
                                severity='error'
                                action={
                                    <Button color='inherit' size='small' onClick={() => void connectedProvidersQuery.refetch()}>
                                        {t('messenger.ringo.retry')}
                                    </Button>
                                }
                            >
                                {errorMessage(connectedProvidersQuery.error)}
                            </Alert>
                        ) : connectedProviders.length === 0 ? (
                            <Typography sx={{ color: 'text.secondary' }}>{t('messenger.ringo.providers.noConnected')}</Typography>
                        ) : (
                            <List disablePadding aria-label={t('messenger.ringo.providers.connectedTitle')}>
                                {connectedProviders.map((provider) => (
                                    <ListItem
                                        key={provider.providerApplicationId}
                                        disableGutters
                                        secondaryAction={
                                            <Button
                                                size='small'
                                                disabled={createConversationMutation.isPending}
                                                onClick={() => createConversationMutation.mutate(provider.providerApplicationId)}
                                            >
                                                {t('messenger.ringo.conversations.create')}
                                            </Button>
                                        }
                                    >
                                        <ListItemText primary={provider.providerName} />
                                    </ListItem>
                                ))}
                            </List>
                        )}
                    </Stack>
                </Paper>

                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(15rem, 0.36fr) minmax(0, 1fr)' },
                        gap: 2,
                        minWidth: 0
                    }}
                >
                    <Paper component='section' variant='outlined' sx={{ p: 1.5, minWidth: 0 }}>
                        <Stack direction='row' spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                            <Typography component='h2' variant='h6'>
                                {t('messenger.ringo.conversations.title')}
                            </Typography>
                            {conversationsQuery.hasNextPage ? (
                                <Button
                                    size='small'
                                    disabled={conversationsQuery.isFetchingNextPage}
                                    onClick={() => void conversationsQuery.fetchNextPage()}
                                >
                                    {conversationsQuery.isFetchingNextPage
                                        ? t('messenger.ringo.loading')
                                        : t('messenger.ringo.conversations.loadMore')}
                                </Button>
                            ) : null}
                        </Stack>
                        {conversationsQuery.isLoading ? (
                            <CircularProgress size={22} aria-label={t('messenger.ringo.loading')} />
                        ) : conversationsQuery.isError ? (
                            <Alert
                                severity='error'
                                action={
                                    <Button color='inherit' size='small' onClick={() => void conversationsQuery.refetch()}>
                                        {t('messenger.ringo.retry')}
                                    </Button>
                                }
                            >
                                {errorMessage(conversationsQuery.error)}
                            </Alert>
                        ) : conversations.length === 0 ? (
                            <Typography sx={[{ color: 'text.secondary' }, { py: 2 }]}>
                                {t('messenger.ringo.conversations.empty')}
                            </Typography>
                        ) : (
                            <List
                                aria-label={t('messenger.ringo.conversations.title')}
                                sx={{ maxHeight: 420, overflowY: 'auto', minWidth: 0 }}
                            >
                                {conversations.map((conversation) => (
                                    <ListItemButton
                                        key={conversation.id}
                                        selected={conversation.id === selectedConversationId}
                                        onClick={() => {
                                            setSelectedConversationId(conversation.id)
                                            setActionError(null)
                                            setNotice(null)
                                            setDraft('')
                                        }}
                                        sx={{ minWidth: 0, borderRadius: 1 }}
                                    >
                                        <ListItemText
                                            primary={conversation.providerName}
                                            secondary={
                                                <>
                                                    {conversation.workspaceName ? `${conversation.workspaceName} · ` : ''}
                                                    {formatTimestamp(conversation.createdAt, locale)}
                                                </>
                                            }
                                            slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
                                        />
                                    </ListItemButton>
                                ))}
                            </List>
                        )}
                    </Paper>

                    <Paper component='section' variant='outlined' sx={{ p: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
                        {!selectedConversation ? (
                            <Alert severity='info'>{t('messenger.ringo.conversations.selectPrompt')}</Alert>
                        ) : (
                            <Stack spacing={2} sx={{ minWidth: 0 }}>
                                <Box>
                                    <Typography component='h2' variant='h6'>
                                        {selectedConversation.providerName}
                                    </Typography>
                                    {selectedConversation.isSystemEventStream ? (
                                        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                            {t('messenger.ringo.conversations.systemEvents')}
                                        </Typography>
                                    ) : null}
                                    {selectedConversation.workspaceName ? (
                                        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                            {selectedConversation.workspaceName}
                                        </Typography>
                                    ) : null}
                                </Box>
                                <Divider />
                                {messageQuery.hasNextPage ? (
                                    <Button
                                        size='small'
                                        disabled={messageQuery.isFetchingNextPage}
                                        onClick={() => void messageQuery.fetchNextPage()}
                                        sx={{ alignSelf: 'flex-start' }}
                                    >
                                        {messageQuery.isFetchingNextPage
                                            ? t('messenger.ringo.loading')
                                            : t('messenger.ringo.messages.loadOlder')}
                                    </Button>
                                ) : null}
                                {messageQuery.isLoading ? (
                                    <CircularProgress size={22} aria-label={t('messenger.ringo.loading')} />
                                ) : messageQuery.isError ? (
                                    <Alert
                                        severity='error'
                                        action={
                                            <Button color='inherit' size='small' onClick={() => void messageQuery.refetch()}>
                                                {t('messenger.ringo.retry')}
                                            </Button>
                                        }
                                    >
                                        {errorMessage(messageQuery.error)}
                                    </Alert>
                                ) : messages.length === 0 ? (
                                    <Typography sx={{ color: 'text.secondary' }}>{t('messenger.ringo.messages.empty')}</Typography>
                                ) : (
                                    <Stack
                                        ref={messageHistoryRef}
                                        role='log'
                                        aria-label={t('messenger.ringo.messages.historyLabel')}
                                        aria-live='polite'
                                        spacing={1}
                                        sx={{ maxHeight: 420, overflowY: 'auto', minWidth: 0, px: 0.25 }}
                                    >
                                        {messages.map((message) => (
                                            <Paper
                                                key={message.id}
                                                variant='outlined'
                                                sx={{
                                                    alignSelf:
                                                        message.messageType === 'system'
                                                            ? 'center'
                                                            : message.sender === 'self'
                                                            ? 'flex-end'
                                                            : 'flex-start',
                                                    width: 'fit-content',
                                                    maxWidth: 'min(90%, 42rem)',
                                                    minWidth: 0,
                                                    px: 1.5,
                                                    py: 1,
                                                    bgcolor:
                                                        message.messageType === 'system'
                                                            ? 'action.hover'
                                                            : message.sender === 'self'
                                                            ? 'action.selected'
                                                            : 'background.paper',
                                                    overflowWrap: 'anywhere'
                                                }}
                                            >
                                                {message.messageType === 'system' ? (
                                                    <Typography
                                                        role='status'
                                                        sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', m: 0 }}
                                                    >
                                                        {systemEventText(message.systemEvent)}
                                                    </Typography>
                                                ) : (
                                                    <>
                                                        <Typography
                                                            component='p'
                                                            sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', m: 0 }}
                                                        >
                                                            {message.content}
                                                        </Typography>
                                                        {message.attachments.map((attachment) => (
                                                            <Stack
                                                                key={attachment.id}
                                                                direction={{ xs: 'column', sm: 'row' }}
                                                                spacing={1}
                                                                sx={{ alignItems: { sm: 'center' }, mt: 1, minWidth: 0 }}
                                                            >
                                                                <Typography variant='body2' sx={{ overflowWrap: 'anywhere' }}>
                                                                    {attachment.fileName} ·{' '}
                                                                    {formatAttachmentSize(attachment.byteSize, locale)}
                                                                </Typography>
                                                                <Button
                                                                    size='small'
                                                                    disabled={downloadingAttachmentId !== null}
                                                                    aria-label={t('messenger.ringo.messages.downloadAttachmentNamed', {
                                                                        fileName: attachment.fileName
                                                                    })}
                                                                    onClick={() =>
                                                                        void handleDownloadAttachment(message.conversationId, attachment)
                                                                    }
                                                                >
                                                                    {downloadingAttachmentId === attachment.id
                                                                        ? t('messenger.ringo.messages.downloadingAttachment')
                                                                        : t('messenger.ringo.messages.downloadAttachment')}
                                                                </Button>
                                                            </Stack>
                                                        ))}
                                                    </>
                                                )}
                                                <Typography
                                                    component='time'
                                                    variant='caption'
                                                    dateTime={message.createdAt}
                                                    sx={{ color: 'text.secondary' }}
                                                >
                                                    {formatTimestamp(message.createdAt, locale)}
                                                </Typography>
                                            </Paper>
                                        ))}
                                    </Stack>
                                )}
                                {!selectedConversation.isSystemEventStream ? (
                                    <Stack
                                        component='form'
                                        spacing={1}
                                        onSubmit={(event) => {
                                            event.preventDefault()
                                            handleSend()
                                        }}
                                    >
                                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
                                            <input
                                                ref={attachmentInputRef}
                                                type='file'
                                                hidden
                                                accept={PLAYCANVAS_RINGO_ATTACHMENT_MEDIA_TYPES.join(',')}
                                                aria-label={t('messenger.ringo.messages.attachmentInputLabel')}
                                                onChange={(event) => handleAttachmentChange(event.currentTarget.files?.item(0) ?? null)}
                                            />
                                            <Button
                                                type='button'
                                                variant='outlined'
                                                disabled={sendMessageMutation.isPending}
                                                onClick={() => attachmentInputRef.current?.click()}
                                            >
                                                {t('messenger.ringo.messages.attachFile')}
                                            </Button>
                                            {selectedAttachment ? (
                                                <>
                                                    <Typography variant='body2' sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                                                        {selectedAttachment.name} · {formatAttachmentSize(selectedAttachment.size, locale)}
                                                    </Typography>
                                                    <Button
                                                        type='button'
                                                        size='small'
                                                        disabled={sendMessageMutation.isPending}
                                                        onClick={() => {
                                                            setSelectedAttachment(null)
                                                            if (attachmentInputRef.current) attachmentInputRef.current.value = ''
                                                        }}
                                                    >
                                                        {t('messenger.ringo.messages.removeAttachment')}
                                                    </Button>
                                                </>
                                            ) : null}
                                        </Stack>
                                        <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                            {t('messenger.ringo.messages.attachmentHelp')}
                                        </Typography>
                                        <TextField
                                            fullWidth
                                            multiline
                                            minRows={2}
                                            maxRows={5}
                                            label={t('messenger.ringo.messages.composeLabel')}
                                            value={draft}
                                            onChange={(event) => setDraft(event.target.value.slice(0, MAX_RINGO_MESSAGE_CHARACTERS))}
                                            onKeyDown={(event) => {
                                                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                                                    event.preventDefault()
                                                    handleSend()
                                                }
                                            }}
                                            helperText={t('messenger.ringo.messages.keyboardHint', {
                                                max: MAX_RINGO_MESSAGE_CHARACTERS
                                            })}
                                            slotProps={{ htmlInput: { maxLength: MAX_RINGO_MESSAGE_CHARACTERS } }}
                                        />
                                        <Button
                                            type='submit'
                                            variant='contained'
                                            disabled={!draft.trim() || sendMessageMutation.isPending}
                                            sx={{ alignSelf: 'flex-end' }}
                                        >
                                            {sendMessageMutation.isPending
                                                ? t('messenger.ringo.messages.sending')
                                                : t('messenger.ringo.messages.send')}
                                        </Button>
                                    </Stack>
                                ) : null}

                                {!selectedConversation.isSystemEventStream ? (
                                    <>
                                        <Divider />
                                        <Box component='section' aria-labelledby='ringo-participants-heading' sx={{ minWidth: 0 }}>
                                            <Stack
                                                direction='row'
                                                spacing={1}
                                                sx={{ alignItems: 'center', justifyContent: 'space-between' }}
                                            >
                                                <Typography id='ringo-participants-heading' component='h3' variant='subtitle1'>
                                                    {t('messenger.ringo.participants.title')}
                                                </Typography>
                                                {participantQuery.hasNextPage ? (
                                                    <Button
                                                        size='small'
                                                        disabled={participantQuery.isFetchingNextPage}
                                                        onClick={() => void participantQuery.fetchNextPage()}
                                                    >
                                                        {t('messenger.ringo.participants.loadMore')}
                                                    </Button>
                                                ) : null}
                                            </Stack>
                                            {participantQuery.isLoading ? (
                                                <CircularProgress size={22} aria-label={t('messenger.ringo.loading')} />
                                            ) : participantQuery.isError ? (
                                                <Alert
                                                    severity='error'
                                                    action={
                                                        <Button
                                                            color='inherit'
                                                            size='small'
                                                            onClick={() => void participantQuery.refetch()}
                                                        >
                                                            {t('messenger.ringo.retry')}
                                                        </Button>
                                                    }
                                                >
                                                    {errorMessage(participantQuery.error)}
                                                </Alert>
                                            ) : participants.length === 0 ? (
                                                <Typography sx={{ color: 'text.secondary' }}>
                                                    {t('messenger.ringo.participants.empty')}
                                                </Typography>
                                            ) : (
                                                <List dense disablePadding aria-label={t('messenger.ringo.participants.title')}>
                                                    {participants.map((participant) => (
                                                        <ListItem key={participant.userId} disableGutters>
                                                            <ListItemText primary={participant.displayName} />
                                                        </ListItem>
                                                    ))}
                                                </List>
                                            )}
                                            <Stack spacing={1} sx={{ mt: 1.5 }}>
                                                <TextField
                                                    fullWidth
                                                    size='small'
                                                    label={t('messenger.ringo.participants.searchLabel')}
                                                    value={participantSearch}
                                                    onChange={(event) => setParticipantSearch(event.target.value)}
                                                    helperText={t('messenger.ringo.participants.searchHelp')}
                                                />
                                                {deferredParticipantSearch.length >= 2 && eligibleParticipantsQuery.isFetching ? (
                                                    <CircularProgress size={20} aria-label={t('messenger.ringo.loading')} />
                                                ) : null}
                                                {eligibleParticipantsQuery.isError ? (
                                                    <Alert
                                                        severity='error'
                                                        action={
                                                            <Button
                                                                color='inherit'
                                                                size='small'
                                                                onClick={() => void eligibleParticipantsQuery.refetch()}
                                                            >
                                                                {t('messenger.ringo.retry')}
                                                            </Button>
                                                        }
                                                    >
                                                        {errorMessage(eligibleParticipantsQuery.error)}
                                                    </Alert>
                                                ) : eligibleParticipantsQuery.data?.length === 0 ? (
                                                    <Typography sx={{ color: 'text.secondary' }}>
                                                        {t('messenger.ringo.participants.noMatches')}
                                                    </Typography>
                                                ) : (
                                                    <List dense disablePadding>
                                                        {eligibleParticipantsQuery.data?.map((participant) => (
                                                            <ListItem
                                                                key={participant.userId}
                                                                disableGutters
                                                                secondaryAction={
                                                                    <Button
                                                                        size='small'
                                                                        disabled={addParticipantMutation.isPending}
                                                                        aria-label={t('messenger.ringo.participants.addNamed', {
                                                                            name: participant.displayName
                                                                        })}
                                                                        onClick={() => addParticipantMutation.mutate(participant.userId)}
                                                                    >
                                                                        {t('messenger.ringo.participants.add')}
                                                                    </Button>
                                                                }
                                                            >
                                                                <ListItemText primary={participant.displayName} />
                                                            </ListItem>
                                                        ))}
                                                    </List>
                                                )}
                                            </Stack>
                                        </Box>
                                    </>
                                ) : null}
                            </Stack>
                        )}
                    </Paper>
                </Box>
            </Stack>
        </Box>
    )
}
