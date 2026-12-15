import { useState, useMemo, useCallback, type MouseEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Alert, Box, ButtonBase, Chip, Skeleton, Stack, Typography } from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import { useTranslation } from 'react-i18next'
import { useCommonTranslations } from '@universo-react/i18n'
import { useSnackbar } from 'notistack'
import { useQuery, useQueryClient } from '@tanstack/react-query'

// project imports
import {
    TemplateMainCard as MainCard,
    ItemCard,
    ToolbarControls,
    EmptyListState,
    SkeletonGrid,
    APIEmptySVG,
    usePaginated,
    useDebouncedSearch,
    PaginationControls,
    FlowListTable,
    gridSpacing,
    useConfirm,
    LocalizedInlineField,
    revealPendingEntityFeedback
} from '@universo-react/template-mui'
import type { ActionContext } from '@universo-react/template-mui'
import { EntityFormDialog, ConflictResolutionDialog } from '@universo-react/template-mui/components/dialogs'
import type { TabConfig } from '@universo-react/template-mui/components/dialogs'
import { ViewHeaderMUI as ViewHeader, BaseEntityMenu } from '@universo-react/template-mui'

import { useCreateConnector, useUpdateConnector, useDeleteConnector } from '../hooks/mutations'
import { useAvailablePublications } from '../hooks/useConnectorPublications'
import { useViewPreference } from '../hooks/useViewPreference'
import { STORAGE_KEYS } from '../constants/storage'
import * as connectorsApi from '../api/connectors'
import { applicationsQueryKeys, invalidateConnectorsQueries } from '../api/queryKeys'
import type { VersionedLocalizedContent } from '@universo-react/types'
import { Connector, ConnectorDisplay, ConnectorLocalizedPayload, toConnectorDisplay } from '../types'
import { isOptimisticLockConflict, extractConflictInfo, isPendingEntity, getPendingAction, type ConflictInfo } from '@universo-react/utils'
import { extractLocalizedInput, hasPrimaryContent } from '../utils/localizedInput'
import { ConnectorDeleteDialog, PublicationSelectionPanel } from '../components'
import connectorActions from './ConnectorActions'

type ConnectorFormValues = {
    nameVlc: VersionedLocalizedContent<string> | null
    descriptionVlc: VersionedLocalizedContent<string> | null
    /** Selected publication IDs (array for EntitySelectionPanel) */
    publicationIds: string[]
}

type ConnectorFormRenderState = {
    values: Record<string, unknown>
    setValue: (name: string, value: unknown) => void
    isLoading: boolean
    errors: Record<string, string>
}

type ConfirmSpec = {
    title?: string
    titleKey?: string
    description?: string
    descriptionKey?: string
    confirmButtonName?: string
    confirmKey?: string
    cancelButtonName?: string
    cancelKey?: string
    interpolate?: Record<string, string | number>
}

const hasResponseStatus = (value: unknown): value is { response: { status: number } } => {
    if (!value || typeof value !== 'object') {
        return false
    }

    const response = (value as { response?: unknown }).response
    return Boolean(response && typeof response === 'object' && 'status' in response)
}

type ConnectorFormFieldsProps = {
    values: Record<string, unknown>
    setValue: (name: string, value: unknown) => void
    isLoading: boolean
    errors: Record<string, string>
    uiLocale: string
    nameLabel: string
    descriptionLabel: string
}

const ConnectorFormFields = ({ values, setValue, isLoading, errors, uiLocale, nameLabel, descriptionLabel }: ConnectorFormFieldsProps) => {
    const nameVlc = (values.nameVlc as VersionedLocalizedContent<string> | null | undefined) ?? null
    const descriptionVlc = (values.descriptionVlc as VersionedLocalizedContent<string> | null | undefined) ?? null

    return (
        <Stack spacing={2}>
            <LocalizedInlineField
                mode='localized'
                label={nameLabel}
                required
                disabled={isLoading}
                value={nameVlc}
                onChange={(next) => setValue('nameVlc', next)}
                error={errors.nameVlc || null}
                helperText={errors.nameVlc}
                uiLocale={uiLocale}
            />
            <LocalizedInlineField
                mode='localized'
                label={descriptionLabel}
                disabled={isLoading}
                value={descriptionVlc}
                onChange={(next) => setValue('descriptionVlc', next)}
                uiLocale={uiLocale}
                multiline
                rows={2}
            />
        </Stack>
    )
}

const ConnectorList = () => {
    const { applicationId } = useParams<{ applicationId: string }>()
    const { t, i18n } = useTranslation(['applications', 'common', 'flowList'])
    const { t: tc } = useCommonTranslations()

    const { enqueueSnackbar } = useSnackbar()
    const queryClient = useQueryClient()
    const [isDialogOpen, setDialogOpen] = useState(false)
    const [view, setView] = useViewPreference(STORAGE_KEYS.CONNECTOR_DISPLAY_STYLE)
    const sourceOrderQuery = useQuery({
        queryKey: applicationsQueryKeys.connectorSourceOrder(applicationId ?? ''),
        queryFn: () => connectorsApi.getNextPublicationSourceOrder(applicationId!),
        enabled: Boolean(applicationId && isDialogOpen)
    })

    const [dialogError, setDialogError] = useState<string | null>(null)
    const pendingInteractionMessage = tc('pendingCreateBlocked', 'This item is still being created. Please wait a moment and try again.')

    // Use paginated hook for connectors list
    const paginationResult = usePaginated<Connector, 'created' | 'updated'>({
        queryKeyFn: applicationId ? (params) => applicationsQueryKeys.connectorsList(applicationId, params) : () => ['empty'],
        queryFn: applicationId
            ? (params) => connectorsApi.listConnectors(applicationId, params)
            : async () => ({ items: [], pagination: { limit: 20, offset: 0, count: 0, total: 0, hasMore: false } }),
        initialLimit: 20,
        sortBy: 'updated',
        sortOrder: 'desc',
        enabled: !!applicationId
    })

    const { data: connectors, isLoading, error } = paginationResult
    // usePaginated already extracts items array, so data IS the array

    // Instant search for better UX
    const { handleSearchChange } = useDebouncedSearch({
        onSearchChange: paginationResult.actions.setSearch,
        delay: 0
    })

    // State for independent ConfirmDeleteDialog
    const [deleteDialogState, setDeleteDialogState] = useState<{
        open: boolean
        connector: Connector | null
    }>({ open: false, connector: null })
    const [deleteDialogError, setDeleteDialogError] = useState<string | null>(null)

    const [conflictState, setConflictState] = useState<{
        open: boolean
        conflict: ConflictInfo | null
        pendingUpdate: { id: string; patch: ConnectorLocalizedPayload } | null
    }>({ open: false, conflict: null, pendingUpdate: null })

    const { confirm } = useConfirm()
    const noop = () => undefined

    const createConnectorMutation = useCreateConnector()
    const updateConnectorMutation = useUpdateConnector()
    const deleteConnectorMutation = useDeleteConnector()

    // Fetch available publications for selection in create dialog
    const { data: availablePublications = [] } = useAvailablePublications()

    const handlePendingConnectorInteraction = useCallback(
        (connectorId: string) => {
            if (!applicationId) return
            revealPendingEntityFeedback({
                queryClient,
                queryKeyPrefix: applicationsQueryKeys.connectors(applicationId),
                entityId: connectorId,
                extraQueryKeys: [applicationsQueryKeys.connectorDetail(applicationId, connectorId)]
            })
            enqueueSnackbar(pendingInteractionMessage, { variant: 'info' })
        },
        [applicationId, enqueueSnackbar, pendingInteractionMessage, queryClient]
    )

    // Memoize images object
    const images = useMemo(() => {
        const imagesMap: Record<string, unknown[]> = {}
        if (Array.isArray(connectors)) {
            connectors.forEach((connector) => {
                if (connector?.id) {
                    imagesMap[connector.id] = []
                }
            })
        }
        return imagesMap
    }, [connectors])

    const connectorMap = useMemo(() => {
        if (!Array.isArray(connectors)) return new Map<string, Connector>()
        return new Map(connectors.map((connector) => [connector.id, connector]))
    }, [connectors])

    const localizedFormDefaults = useMemo<ConnectorFormValues>(() => ({ nameVlc: null, descriptionVlc: null, publicationIds: [] }), [])

    const validateConnectorForm = useCallback(
        (values: Record<string, unknown>) => {
            const errors: Record<string, string> = {}
            const nameVlc = values.nameVlc as VersionedLocalizedContent<string> | null | undefined
            if (!hasPrimaryContent(nameVlc)) {
                errors.nameVlc = tc('crud.nameRequired', 'Name is required')
            }
            // publicationIds is required for creating a connector (links to metahub via publication)
            const publicationIds = values.publicationIds as string[] | undefined
            if (!publicationIds || publicationIds.length === 0) {
                errors.publicationIds = t('connectors.validation.publicationRequired', 'Please select a Publication')
            }
            if (sourceOrderQuery.isFetching) {
                errors.sourceOrder = t('connectors.create.orderLoading', 'Loading the current source order…')
            } else if (sourceOrderQuery.isError || !sourceOrderQuery.data) {
                errors.sourceOrder = t('connectors.create.orderUnavailable', 'Could not determine the next source order. Try again.')
            }
            return Object.keys(errors).length > 0 ? errors : null
        },
        [sourceOrderQuery.data, sourceOrderQuery.isError, sourceOrderQuery.isFetching, t, tc]
    )

    const canSaveConnectorForm = useCallback(
        (values: Record<string, unknown>) => {
            const nameVlc = values.nameVlc as VersionedLocalizedContent<string> | null | undefined
            const publicationIds = values.publicationIds as string[] | undefined
            return (
                hasPrimaryContent(nameVlc) &&
                Boolean(publicationIds?.length) &&
                !sourceOrderQuery.isFetching &&
                !sourceOrderQuery.isError &&
                Boolean(sourceOrderQuery.data)
            )
        },
        [sourceOrderQuery.data, sourceOrderQuery.isError, sourceOrderQuery.isFetching]
    )

    // Build tabs for create dialog
    const buildCreateTabs = useCallback(
        ({ values, setValue, isLoading: isFormLoading, errors }: ConnectorFormRenderState): TabConfig[] => {
            return [
                {
                    id: 'general',
                    label: t('connectors.tabs.general', 'General'),
                    content: (
                        <Stack spacing={2}>
                            <Alert severity={sourceOrderQuery.isError ? 'error' : 'info'}>
                                {sourceOrderQuery.isFetching
                                    ? t('connectors.create.orderLoading', 'Loading the current source order…')
                                    : sourceOrderQuery.isError || !sourceOrderQuery.data
                                    ? t('connectors.create.orderUnavailable', 'Could not determine the next source order. Try again.')
                                    : t(
                                          'connectors.create.multipleSourcesHint',
                                          'Each named connector is one publication source. Add another connector for each source.'
                                      )}
                            </Alert>
                            <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                {t('connectors.create.nextSourceOrder', 'The next source will be added at position {{order}}.', {
                                    order: sourceOrderQuery.data ? sourceOrderQuery.data.nextSortOrder + 1 : '—'
                                })}
                            </Typography>
                            <ConnectorFormFields
                                values={values}
                                setValue={setValue}
                                isLoading={isFormLoading}
                                errors={errors}
                                uiLocale={i18n.language}
                                nameLabel={tc('fields.name', 'Name')}
                                descriptionLabel={tc('fields.description', 'Description')}
                            />
                        </Stack>
                    )
                },
                {
                    id: 'metahubs',
                    label: t('connectors.tabs.metahubs', 'Metahubs'),
                    content: (
                        <PublicationSelectionPanel
                            availablePublications={availablePublications}
                            selectedPublicationIds={(values.publicationIds as string[]) || []}
                            onSelectionChange={(ids) => setValue('publicationIds', ids)}
                            isRequiredPublication={true}
                            onRequiredPublicationChange={noop}
                            isSinglePublication={true}
                            onSinglePublicationChange={noop}
                            disabled={isFormLoading}
                            togglesDisabled={true}
                            uiLocale={i18n.language}
                        />
                    )
                }
            ]
        },
        [availablePublications, i18n.language, sourceOrderQuery.data, sourceOrderQuery.isError, sourceOrderQuery.isFetching, t, tc]
    )

    const connectorColumns = useMemo(
        () => [
            {
                id: 'name',
                label: tc('table.name', 'Name'),
                width: '25%',
                align: 'left' as const,
                sortable: true,
                sortAccessor: (row: ConnectorDisplay) => row.name?.toLowerCase() ?? '',
                render: (row: ConnectorDisplay) => {
                    const href = applicationId ? `/a/${applicationId}/admin/connector/${row.id}` : undefined
                    if (href && isPendingEntity(row)) {
                        return (
                            <ButtonBase
                                onClick={() => handlePendingConnectorInteraction(row.id)}
                                sx={{ alignItems: 'flex-start', display: 'inline-flex', justifyContent: 'flex-start', textAlign: 'left' }}
                            >
                                <Typography
                                    sx={{
                                        fontSize: 14,
                                        fontWeight: 500,
                                        wordBreak: 'break-word',
                                        overflowWrap: 'break-word',
                                        '&:hover': {
                                            textDecoration: 'underline',
                                            color: 'primary.main'
                                        }
                                    }}
                                >
                                    {row.name || '—'}
                                </Typography>
                            </ButtonBase>
                        )
                    }
                    return href ? (
                        <Link to={href} style={{ textDecoration: 'none', color: 'inherit' }} onClick={(event) => event.stopPropagation()}>
                            <Typography
                                sx={{
                                    fontSize: 14,
                                    fontWeight: 500,
                                    wordBreak: 'break-word',
                                    overflowWrap: 'break-word',
                                    '&:hover': {
                                        textDecoration: 'underline',
                                        color: 'primary.main'
                                    }
                                }}
                            >
                                {row.name || '—'}
                            </Typography>
                        </Link>
                    ) : (
                        <Typography
                            sx={{
                                fontSize: 14,
                                fontWeight: 500,
                                wordBreak: 'break-word'
                            }}
                        >
                            {row.name || '—'}
                        </Typography>
                    )
                }
            },
            {
                id: 'description',
                label: tc('table.description', 'Description'),
                width: '35%',
                align: 'left' as const,
                sortable: true,
                sortAccessor: (row: ConnectorDisplay) => row.description?.toLowerCase() ?? '',
                render: (row: ConnectorDisplay) => (
                    <Typography
                        sx={{
                            fontSize: 14,
                            wordBreak: 'break-word'
                        }}
                    >
                        {row.description || '—'}
                    </Typography>
                )
            },
            {
                id: 'sourceOrder',
                label: t('connectors.sourceOrder.label', 'Source order'),
                width: '20%',
                align: 'center' as const,
                sortable: true,
                sortAccessor: (row: ConnectorDisplay) => row.sortOrder,
                render: (row: ConnectorDisplay) => (
                    <Chip
                        label={t('connectors.sourceOrder.position', 'Source {{order}}', { order: row.sortOrder + 1 })}
                        color='default'
                        size='small'
                        variant='outlined'
                    />
                )
            },
            {
                id: 'relation',
                label: t('connectors.table.relation', 'Relation'),
                width: '20%',
                align: 'center' as const,
                render: () => <Chip label={t('connectors.relation.metahub', 'Metahub')} color='primary' size='small' variant='outlined' />
            }
        ],
        [applicationId, handlePendingConnectorInteraction, t, tc]
    )

    const createConnectorContext = useCallback(
        (baseContext: Partial<ActionContext<ConnectorDisplay, ConnectorLocalizedPayload>>) => ({
            ...baseContext,
            connectorMap,
            applicationId, // Pass applicationId for metahub loading in edit dialog
            uiLocale: i18n.language,
            api: {
                updateEntity: (id: string, patch: ConnectorLocalizedPayload) => {
                    if (!applicationId) return Promise.resolve()
                    const connector = connectorMap.get(id)
                    const expectedVersion = connector?.version
                    void updateConnectorMutation
                        .mutateAsync({
                            applicationId,
                            connectorId: id,
                            data: { ...patch, expectedVersion }
                        })
                        .catch((error: unknown) => {
                            if (isOptimisticLockConflict(error)) {
                                const conflict = extractConflictInfo(error)
                                if (conflict) {
                                    setConflictState({ open: true, conflict, pendingUpdate: { id, patch } })
                                }
                            }
                        })

                    return Promise.resolve()
                },
                deleteEntity: (id: string) => {
                    if (!applicationId) return Promise.resolve()
                    deleteConnectorMutation.mutate({ applicationId, connectorId: id })
                    return Promise.resolve()
                }
            },
            helpers: {
                refreshList: async () => {
                    if (applicationId) {
                        void invalidateConnectorsQueries.all(queryClient, applicationId)
                    }
                },
                confirm: async (spec: ConfirmSpec) => {
                    const confirmed = await confirm({
                        title: spec.titleKey ? baseContext.t(spec.titleKey, spec.interpolate) : spec.title,
                        description: spec.descriptionKey ? baseContext.t(spec.descriptionKey, spec.interpolate) : spec.description,
                        confirmButtonName: spec.confirmKey
                            ? baseContext.t(spec.confirmKey)
                            : spec.confirmButtonName || baseContext.t('confirm:confirmButtonText'),
                        cancelButtonName: spec.cancelKey
                            ? baseContext.t(spec.cancelKey)
                            : spec.cancelButtonName || baseContext.t('confirm:cancelButtonText')
                    })
                    return confirmed
                },
                enqueueSnackbar: (payload: {
                    message: string
                    options?: { variant?: 'default' | 'error' | 'success' | 'warning' | 'info' }
                }) => {
                    if (payload?.message) {
                        enqueueSnackbar(payload.message, payload.options)
                    }
                },
                openDeleteDialog: (connectorOrDisplay: Connector | ConnectorDisplay) => {
                    // Handle both Connector and ConnectorDisplay (from BaseEntityMenu context)
                    const connector = connectorMap.get(connectorOrDisplay.id)
                    if (connector) {
                        setDeleteDialogError(null)
                        setDeleteDialogState({ open: true, connector })
                    }
                }
            }
        }),
        [
            confirm,
            deleteConnectorMutation,
            enqueueSnackbar,
            connectorMap,
            i18n.language,
            applicationId,
            queryClient,
            updateConnectorMutation
        ]
    )

    // Validate applicationId from URL AFTER all hooks
    if (!applicationId) {
        return (
            <EmptyListState
                image={APIEmptySVG}
                imageAlt='Invalid application'
                title={t('applications:errors.invalidApplication')}
                description={t('applications:errors.pleaseSelectApplication')}
            />
        )
    }

    const handleAddNew = () => {
        setDialogOpen(true)
    }

    const handleDialogClose = () => {
        setDialogOpen(false)
    }

    const handleDialogSave = () => {
        setDialogOpen(false)
    }

    const handleCreateConnector = (data: Record<string, unknown>) => {
        setDialogError(null)
        const nameVlc = data.nameVlc as VersionedLocalizedContent<string> | null | undefined
        const descriptionVlc = data.descriptionVlc as VersionedLocalizedContent<string> | null | undefined
        const { input: nameInput, primaryLocale: namePrimaryLocale } = extractLocalizedInput(nameVlc)
        if (!nameInput || !namePrimaryLocale) {
            setDialogError(tc('crud.nameRequired', 'Name is required'))
            return
        }
        const { input: descriptionInput, primaryLocale: descriptionPrimaryLocale } = extractLocalizedInput(descriptionVlc)

        // Each named source connector links to exactly one selected publication.
        const publicationIds = data.publicationIds as string[] | undefined
        if (!publicationIds || publicationIds.length === 0) {
            setDialogError(t('connectors.validation.publicationRequired', 'Please select a Publication'))
            return
        }
        if (sourceOrderQuery.isFetching || sourceOrderQuery.isError || !sourceOrderQuery.data) {
            setDialogError(
                sourceOrderQuery.isError
                    ? t('connectors.create.orderUnavailable', 'Could not determine the next source order. Try again.')
                    : t('connectors.create.orderLoading', 'Loading the current source order…')
            )
            return
        }
        const publicationId = publicationIds[0]
        const sortOrder = sourceOrderQuery.data.nextSortOrder

        createConnectorMutation.mutate({
            applicationId,
            data: {
                name: nameInput,
                description: descriptionInput,
                namePrimaryLocale,
                descriptionPrimaryLocale,
                publicationId,
                sortOrder
            }
        })

        handleDialogSave()
    }

    const handleChange = (_event: MouseEvent<HTMLElement> | null, nextView: string | null) => {
        if (nextView === null) return
        setView(nextView as 'card' | 'table')
    }

    // Transform Connector data for display (ItemCard and FlowListTable expect string name)
    const getConnectorCardData = (connector: Connector): ConnectorDisplay => toConnectorDisplay(connector, i18n.language)

    return (
        <MainCard
            sx={{ maxWidth: '100%', width: '100%' }}
            contentSX={{ px: 0, py: 0 }}
            disableContentPadding
            disableHeader
            border={false}
            shadow={false}
        >
            {error ? (
                <EmptyListState
                    image={APIEmptySVG}
                    imageAlt='Connection error'
                    title={t('errors.connectionFailed')}
                    description={!hasResponseStatus(error) ? t('errors.checkConnection') : t('errors.pleaseTryLater')}
                    action={{
                        label: t('actions.retry'),
                        onClick: () => paginationResult.actions.goToPage(1)
                    }}
                />
            ) : (
                <Stack
                    sx={{
                        flexDirection: 'column',
                        gap: 1
                    }}
                >
                    <ViewHeader
                        search={true}
                        searchPlaceholder={t('connectors.searchPlaceholder')}
                        onSearchChange={handleSearchChange}
                        title={t('connectors.title')}
                    >
                        <ToolbarControls
                            viewToggleEnabled
                            viewMode={view as 'card' | 'list'}
                            onViewModeChange={(mode: string) => handleChange(null, mode)}
                            cardViewTitle={tc('cardView')}
                            listViewTitle={tc('listView')}
                            primaryAction={{
                                label: tc('create'),
                                onClick: handleAddNew,
                                startIcon: <AddRoundedIcon />
                            }}
                        />
                    </ViewHeader>

                    {isLoading && connectors.length === 0 ? (
                        view === 'card' ? (
                            <SkeletonGrid />
                        ) : (
                            <Skeleton variant='rectangular' height={120} />
                        )
                    ) : !isLoading && connectors.length === 0 ? (
                        <EmptyListState
                            image={APIEmptySVG}
                            imageAlt='No connectors'
                            title={t('connectors.empty')}
                            description={t('connectors.emptyDescription')}
                        />
                    ) : (
                        <>
                            {view === 'card' ? (
                                <Box
                                    sx={{
                                        display: 'grid',
                                        gap: gridSpacing,
                                        mx: { xs: -1.5, md: -2 },
                                        gridTemplateColumns: {
                                            xs: '1fr',
                                            sm: 'repeat(auto-fill, minmax(240px, 1fr))',
                                            lg: 'repeat(auto-fill, minmax(260px, 1fr))'
                                        },
                                        justifyContent: 'start',
                                        alignContent: 'start'
                                    }}
                                >
                                    {connectors.map((connector: Connector) => {
                                        const descriptors = [...connectorActions]
                                        // Navigate to connector board within Applications
                                        const connectorHref = applicationId
                                            ? `/a/${applicationId}/admin/connector/${connector.id}`
                                            : undefined

                                        return (
                                            <ItemCard
                                                key={connector.id}
                                                data={getConnectorCardData(connector)}
                                                images={images[connector.id] || []}
                                                href={connectorHref}
                                                pending={isPendingEntity(connector)}
                                                pendingAction={getPendingAction(connector)}
                                                onPendingInteractionAttempt={() => handlePendingConnectorInteraction(connector.id)}
                                                footerEndContent={
                                                    <Stack direction='row' spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                                                        <Chip
                                                            label={t('connectors.sourceOrder.position', 'Source {{order}}', {
                                                                order: connector.sortOrder + 1
                                                            })}
                                                            size='small'
                                                            variant='outlined'
                                                        />
                                                        <Chip
                                                            label={t('connectors.relation.metahub', 'Metahub')}
                                                            color='primary'
                                                            size='small'
                                                            variant='outlined'
                                                        />
                                                    </Stack>
                                                }
                                                headerAction={
                                                    descriptors.length > 0 ? (
                                                        <Box onClick={(e) => e.stopPropagation()}>
                                                            <BaseEntityMenu<ConnectorDisplay, ConnectorLocalizedPayload>
                                                                entity={toConnectorDisplay(connector, i18n.language)}
                                                                entityKind='connector'
                                                                descriptors={descriptors}
                                                                namespace='applications'
                                                                i18nInstance={i18n}
                                                                createContext={createConnectorContext}
                                                            />
                                                        </Box>
                                                    ) : null
                                                }
                                            />
                                        )
                                    })}
                                </Box>
                            ) : (
                                <Box sx={{ mx: { xs: -1.5, md: -2 } }}>
                                    <FlowListTable
                                        data={connectors.map(getConnectorCardData)}
                                        images={images}
                                        isLoading={isLoading}
                                        getRowLink={(row: ConnectorDisplay) => {
                                            // Navigate to connector board within Applications
                                            return applicationId && row?.id ? `/a/${applicationId}/admin/connector/${row.id}` : undefined
                                        }}
                                        onPendingInteractionAttempt={(row: ConnectorDisplay) => handlePendingConnectorInteraction(row.id)}
                                        customColumns={connectorColumns}
                                        i18nNamespace='flowList'
                                        renderActions={(row: ConnectorDisplay) => {
                                            const originalConnector = connectors.find((h) => h.id === row.id)
                                            if (!originalConnector) return null

                                            const descriptors = [...connectorActions]
                                            if (!descriptors.length) return null

                                            return (
                                                <BaseEntityMenu<ConnectorDisplay, ConnectorLocalizedPayload>
                                                    entity={toConnectorDisplay(originalConnector, i18n.language)}
                                                    entityKind='connector'
                                                    descriptors={descriptors}
                                                    namespace='applications'
                                                    menuButtonLabelKey='flowList:menu.button'
                                                    i18nInstance={i18n}
                                                    createContext={createConnectorContext}
                                                />
                                            )
                                        }}
                                    />
                                </Box>
                            )}
                        </>
                    )}

                    {/* Table Pagination at bottom */}
                    {!isLoading && connectors.length > 0 && (
                        <Box sx={{ mx: { xs: -1.5, md: -2 }, mt: 2 }}>
                            <PaginationControls
                                pagination={paginationResult.pagination}
                                actions={paginationResult.actions}
                                isLoading={paginationResult.isLoading}
                                rowsPerPageOptions={[10, 20, 50, 100]}
                                namespace='common'
                            />
                        </Box>
                    )}
                </Stack>
            )}

            <EntityFormDialog
                open={isDialogOpen}
                title={t('connectors.createDialog.title', 'Create Connector')}
                nameLabel={tc('fields.name', 'Name')}
                descriptionLabel={tc('fields.description', 'Description')}
                saveButtonText={tc('actions.create', 'Create')}
                savingButtonText={tc('actions.creating', 'Creating...')}
                cancelButtonText={tc('actions.cancel', 'Cancel')}
                loading={createConnectorMutation.isPending}
                error={dialogError || undefined}
                onClose={handleDialogClose}
                onSave={handleCreateConnector}
                hideDefaultFields
                initialExtraValues={localizedFormDefaults}
                tabs={buildCreateTabs}
                validate={validateConnectorForm}
                canSave={canSaveConnectorForm}
            />

            {/* Connector delete dialog */}
            <ConnectorDeleteDialog
                open={deleteDialogState.open}
                connector={deleteDialogState.connector}
                applicationId={applicationId}
                onClose={() => {
                    setDeleteDialogError(null)
                    setDeleteDialogState({ open: false, connector: null })
                }}
                onConfirm={async (connector) => {
                    try {
                        await deleteConnectorMutation.mutateAsync({ applicationId, connectorId: connector.id })
                        setDeleteDialogError(null)
                        setDeleteDialogState({ open: false, connector: null })
                    } catch {
                        setDeleteDialogError(t('connectors.deleteDialog.error', 'Could not remove this source. Try again.'))
                        throw new Error(t('connectors.deleteDialog.error', 'Could not remove this source. Try again.'))
                    }
                }}
                isDeleting={deleteConnectorMutation.isPending}
                error={deleteDialogError ?? undefined}
                uiLocale={i18n.language}
            />

            <ConflictResolutionDialog
                open={conflictState.open}
                conflict={conflictState.conflict}
                onCancel={() => {
                    setConflictState({ open: false, conflict: null, pendingUpdate: null })
                    if (applicationId) {
                        void invalidateConnectorsQueries.all(queryClient, applicationId)
                    }
                }}
                onOverwrite={async () => {
                    if (conflictState.pendingUpdate && applicationId) {
                        const { id, patch } = conflictState.pendingUpdate
                        void updateConnectorMutation.mutateAsync({
                            applicationId,
                            connectorId: id,
                            data: patch
                        })
                        setConflictState({ open: false, conflict: null, pendingUpdate: null })
                    }
                }}
                isLoading={updateConnectorMutation.isPending}
            />
        </MainCard>
    )
}

export default ConnectorList
