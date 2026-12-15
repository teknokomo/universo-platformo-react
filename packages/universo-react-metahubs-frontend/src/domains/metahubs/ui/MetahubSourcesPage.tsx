import { useDeferredValue, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { TFunction } from 'i18next'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
    Alert,
    Box,
    Button,
    Chip,
    CircularProgress,
    FormControl,
    FormControlLabel,
    FormHelperText,
    IconButton,
    InputLabel,
    List,
    ListItem,
    ListItemText,
    MenuItem,
    Skeleton,
    Stack,
    Switch,
    TextField,
    Tooltip,
    Typography
} from '@mui/material'
import AddLinkRoundedIcon from '@mui/icons-material/AddLinkRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import {
    FlowListTable,
    type FlowListTableData,
    type TableColumn,
    TemplateMainCard as MainCard,
    ViewHeaderMUI as ViewHeader
} from '@universo-react/template-mui'
import { ConfirmDeleteDialog } from '@universo-react/template-mui/components/dialogs'
import { DropdownAutocomplete as Autocomplete, DropdownSelect as Select } from '@universo-react/template-mui/dropdowns'
import { getVLCString } from '../../../types'
import type { Metahub } from '../../../types'
import { listMetahubs } from '../api'
import type { MetahubSourceDependency, MetahubSourceUpdatePreview, SourceUpdateImpactCategory } from '../api'
import { useMetahubDetails } from '../hooks'
import {
    useAddMetahubSourceDependency,
    useMetahubSourceDependencies,
    usePreviewMetahubSourceDependencyUpdate,
    useRemoveMetahubSourceDependency,
    useUpdateMetahubSourceDependency
} from '../hooks'
import { metahubsQueryKeys } from '../../shared'
import { usePublicationsList } from '../../publications/hooks/usePublications'
import { usePublicationVersions } from '../../publications/hooks/usePublicationVersions'

interface SourceTableRow extends FlowListTableData {
    id: string
    name: string
    sourceName: string
    publicationName: string
    currentVersion: string
    latestVersion: string
    namespace: string
    updatePolicy: MetahubSourceDependency['updatePolicy']
    hasUpdate: boolean
    isRequired: boolean
    sortOrder: number
    availability: MetahubSourceDependency['availability']
    dependency: MetahubSourceDependency
}

const sourceErrorKeys: Record<string, string> = {
    INVALID_METAHUB_SOURCE_REQUEST: 'invalidRequest',
    METAHUB_SOURCE_DEPENDENCY_CYCLE: 'cycle',
    METAHUB_SOURCE_GRAPH_LIMIT_EXCEEDED: 'graphLimit',
    METAHUB_SOURCE_ALREADY_LINKED_OR_NAMESPACE_TAKEN: 'alreadyLinked',
    PUBLISHED_SOURCE_NOT_FOUND: 'sourceNotFound',
    METAHUB_SOURCE_NOT_FOUND: 'sourceNotFound',
    METAHUB_SOURCE_PREVIEW_STALE: 'stale',
    METAHUB_SOURCE_DEPENDENTS_REQUIRE_REVIEW: 'dependents',
    METAHUB_SOURCE_PINNED_UPDATE_NOT_ALLOWED: 'pinnedUpdate',
    METAHUB_SOURCE_VERSION_UNAVAILABLE: 'versionUnavailable',
    Unauthorized: 'accessDenied'
}

const getSourceErrorCode = (error: unknown): string | null => {
    if (!error || typeof error !== 'object') return null
    const responseData = (error as { response?: { data?: { error?: unknown } } }).response?.data
    return typeof responseData?.error === 'string' ? responseData.error : null
}

const resolveSourceError = (error: unknown, t: TFunction, fallback: string): string => {
    const code = getSourceErrorCode(error)
    const key = code ? sourceErrorKeys[code] : undefined
    if (key) return t(`metahubs:sources.errors.${key}`, fallback)

    const status = (error as { response?: { status?: number } } | null)?.response?.status
    if (status === 401 || status === 403) return t('metahubs:sources.errors.accessDenied', fallback)
    return t(fallback)
}

const metahubLabel = (metahub: Metahub, locale: string, unnamedLabel: string): string =>
    getVLCString(metahub.name, locale) ||
    getVLCString(metahub.name, 'en') ||
    getVLCString(metahub.codename, locale) ||
    getVLCString(metahub.codename, 'en') ||
    unnamedLabel

const publicationLabel = (publication: { name: Parameters<typeof getVLCString>[0] }, locale: string, unnamedLabel: string): string =>
    getVLCString(publication.name, locale) || getVLCString(publication.name, 'en') || unnamedLabel

const sourceName = (source: MetahubSourceDependency, locale: string, unnamedLabel: string): string =>
    getVLCString(source.sourceName, locale) ||
    getVLCString(source.sourceName, 'en') ||
    getVLCString(source.sourceCodename, locale) ||
    getVLCString(source.sourceCodename, 'en') ||
    unnamedLabel

const versionLabel = (versionNumber: number | null, t: TFunction) =>
    versionNumber === null
        ? t('metahubs:sources.versionUnavailable', 'Version unavailable')
        : t('metahubs:sources.versionLabel', 'Version {{version}}', { version: versionNumber })

const MetahubSourcesPage = () => {
    const { metahubId: routeMetahubId } = useParams<{ metahubId: string }>()
    const metahubId = routeMetahubId ?? ''
    const { t, i18n } = useTranslation(['metahubs', 'common', 'flowList'])
    const locale = i18n.resolvedLanguage || i18n.language || 'en'
    const metahubQuery = useMetahubDetails(metahubId)
    const canManageMetahub = metahubQuery.data?.permissions?.manageMetahub === true
    const sourcesQuery = useMetahubSourceDependencies(metahubId, { enabled: canManageMetahub })
    const addMutation = useAddMetahubSourceDependency()
    const previewUpdateMutation = usePreviewMetahubSourceDependencyUpdate()
    const updateMutation = useUpdateMetahubSourceDependency()
    const removeMutation = useRemoveMetahubSourceDependency()

    const [sourceMetahub, setSourceMetahub] = useState<Metahub | null>(null)
    const [sourceMetahubSearch, setSourceMetahubSearch] = useState('')
    const deferredSourceMetahubSearch = useDeferredValue(sourceMetahubSearch.trim())
    const [publicationId, setPublicationId] = useState('')
    const [publicationVersionId, setPublicationVersionId] = useState('')
    const [namespace, setNamespace] = useState('')
    const [updatePolicy, setUpdatePolicy] = useState<MetahubSourceDependency['updatePolicy']>('pinned')
    const [isRequired, setIsRequired] = useState(true)
    const [sortOrderInput, setSortOrderInput] = useState('0')
    const [formError, setFormError] = useState<string | null>(null)
    const [feedback, setFeedback] = useState<{ severity: 'success' | 'error'; message: string } | null>(null)
    const [pendingRefreshReview, setPendingRefreshReview] = useState<
        ({ dependency: MetahubSourceDependency } & MetahubSourceUpdatePreview) | null
    >(null)
    const [pendingDelete, setPendingDelete] = useState<MetahubSourceDependency | null>(null)
    const [deleteError, setDeleteError] = useState<string | null>(null)

    const sourceMetahubsQuery = useQuery({
        queryKey: metahubsQueryKeys.list({
            limit: 100,
            offset: 0,
            sortBy: 'name',
            sortOrder: 'asc',
            search: deferredSourceMetahubSearch || undefined
        }),
        queryFn: () =>
            listMetahubs({
                limit: 100,
                offset: 0,
                sortBy: 'name',
                sortOrder: 'asc',
                search: deferredSourceMetahubSearch || undefined
            }),
        enabled: canManageMetahub,
        staleTime: 30_000
    })

    const sourceMetahubs = useMemo(() => {
        const items = (sourceMetahubsQuery.data?.items ?? []).filter((item) => item.id !== metahubId)
        if (sourceMetahub && !items.some((item) => item.id === sourceMetahub.id)) return [sourceMetahub, ...items]
        return items
    }, [metahubId, sourceMetahub, sourceMetahubsQuery.data?.items])

    const publicationsQuery = usePublicationsList(sourceMetahub?.id ?? '', {
        enabled: canManageMetahub && Boolean(sourceMetahub)
    })
    const publications = publicationsQuery.data?.items ?? []
    const publicationVersionsQuery = usePublicationVersions(sourceMetahub?.id ?? '', publicationId)
    const publicationVersions = publicationVersionsQuery.data?.items ?? []
    const dependencies = useMemo(() => sourcesQuery.data?.items ?? [], [sourcesQuery.data?.items])
    const unnamedLabel = t('metahubs:sources.unnamed', 'Unnamed')

    const handleAddSource = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        setFormError(null)
        setFeedback(null)

        const normalizedNamespace = namespace.trim()
        if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u.test(normalizedNamespace) || normalizedNamespace.length > 96) {
            setFormError(t('metahubs:sources.errors.namespaceInvalid', 'Enter a valid source namespace.'))
            return
        }
        const sortOrder = Number(sortOrderInput)
        if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) {
            setFormError(t('metahubs:sources.errors.sortOrderInvalid', 'Enter a non-negative whole number for the order.'))
            return
        }
        if (!metahubId || !sourceMetahub || !publicationId || !publicationVersionId) {
            setFormError(t('metahubs:sources.errors.selectionRequired', 'Choose a source metahub, publication, and version.'))
            return
        }

        try {
            await addMutation.mutateAsync({
                metahubId,
                payload: {
                    publicationId,
                    publicationVersionId,
                    namespace: normalizedNamespace,
                    updatePolicy,
                    isRequired,
                    sortOrder
                }
            })
            setSourceMetahub(null)
            setSourceMetahubSearch('')
            setPublicationId('')
            setPublicationVersionId('')
            setNamespace('')
            setUpdatePolicy('pinned')
            setIsRequired(true)
            setSortOrderInput(String(dependencies.length + 1))
            setFeedback({ severity: 'success', message: t('metahubs:sources.addSuccess', 'Source added.') })
        } catch (error) {
            setFormError(resolveSourceError(error, t, 'metahubs:sources.errors.addFailed'))
        }
    }

    const handleRefreshLatest = async (dependency: MetahubSourceDependency) => {
        setFeedback(null)
        try {
            const preview = await previewUpdateMutation.mutateAsync({
                metahubId,
                dependencyId: dependency.id,
                payload: { expectedVersion: dependency.version, refreshLatest: true }
            })
            if (!preview.changed) {
                setPendingRefreshReview(null)
                setFeedback({ severity: 'success', message: t('metahubs:sources.upToDate', 'The source is already up to date.') })
                return
            }
            setPendingRefreshReview({ dependency, ...preview })
        } catch (error) {
            setPendingRefreshReview(null)
            setFeedback({
                severity: 'error',
                message: resolveSourceError(error, t, 'metahubs:sources.errors.previewFailed')
            })
        }
    }

    const handleApplyRefresh = async () => {
        if (!pendingRefreshReview) return
        setFeedback(null)
        try {
            await updateMutation.mutateAsync({
                metahubId,
                dependencyId: pendingRefreshReview.dependency.id,
                payload: {
                    expectedVersion: pendingRefreshReview.dependency.version,
                    refreshLatest: true,
                    previewFingerprint: pendingRefreshReview.previewFingerprint
                }
            })
            setPendingRefreshReview(null)
            setFeedback({ severity: 'success', message: t('metahubs:sources.refreshSuccess', 'Source updated to the reviewed version.') })
        } catch (error) {
            setPendingRefreshReview(null)
            setFeedback({
                severity: 'error',
                message: resolveSourceError(error, t, 'metahubs:sources.errors.refreshFailed')
            })
        }
    }

    const renderImpactCategory = (label: string, category: SourceUpdateImpactCategory) => {
        const hasExamples = category.added > 0 || category.changed > 0 || category.removed > 0
        return (
            <Box key={label} sx={{ minWidth: 0 }}>
                <Typography variant='body2' sx={{ fontWeight: 600 }}>
                    {t('metahubs:sources.impact.categorySummary', '{{label}}: +{{added}}, ~{{changed}}, −{{removed}}', {
                        label,
                        added: category.added,
                        changed: category.changed,
                        removed: category.removed
                    })}
                </Typography>
                {hasExamples ? (
                    <List dense disablePadding sx={{ pl: 2 }}>
                        {(['added', 'changed', 'removed'] as const).flatMap((change) =>
                            category.examples[change].map((example) => (
                                <ListItem key={`${change}:${example}`} disableGutters sx={{ py: 0 }}>
                                    <ListItemText
                                        primary={t(
                                            `metahubs:sources.impact.${change}`,
                                            {
                                                added: 'Added: {{value}}',
                                                changed: 'Changed: {{value}}',
                                                removed: 'Removed: {{value}}'
                                            }[change],
                                            { value: example }
                                        )}
                                        slotProps={{ primary: { variant: 'caption', sx: { overflowWrap: 'anywhere' } } }}
                                    />
                                </ListItem>
                            ))
                        )}
                    </List>
                ) : null}
            </Box>
        )
    }

    const handleConfirmDelete = async () => {
        if (!pendingDelete) return
        setDeleteError(null)
        try {
            await removeMutation.mutateAsync({
                metahubId,
                dependencyId: pendingDelete.id,
                expectedVersion: pendingDelete.version
            })
            setPendingDelete(null)
            setFeedback({ severity: 'success', message: t('metahubs:sources.removeSuccess', 'Source removed.') })
        } catch (error) {
            setDeleteError(resolveSourceError(error, t, 'metahubs:sources.errors.removeFailed'))
        }
    }

    const rows = useMemo<SourceTableRow[]>(
        () =>
            dependencies.map((dependency) => ({
                id: dependency.id,
                name: sourceName(dependency, locale, unnamedLabel),
                sourceName: sourceName(dependency, locale, unnamedLabel),
                publicationName: dependency.publicationName
                    ? getVLCString(dependency.publicationName, locale) || getVLCString(dependency.publicationName, 'en') || unnamedLabel
                    : unnamedLabel,
                currentVersion: versionLabel(dependency.publicationVersionNumber, t),
                latestVersion: versionLabel(dependency.latestPublicationVersionNumber, t),
                namespace: dependency.namespace,
                updatePolicy: dependency.updatePolicy,
                hasUpdate: dependency.hasUpdate,
                isRequired: dependency.isRequired,
                sortOrder: dependency.sortOrder,
                availability: dependency.availability,
                dependency
            })),
        [dependencies, locale, t, unnamedLabel]
    )

    const columns = useMemo<TableColumn<SourceTableRow>[]>(
        () => [
            {
                id: 'position',
                label: '#',
                width: 56,
                align: 'center',
                render: (_row, index) => (
                    <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                        {index + 1}
                    </Typography>
                )
            },
            {
                id: 'source',
                label: t('metahubs:sources.columns.source', 'Source'),
                width: 300,
                render: (row) => (
                    <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                        <Typography variant='body2' sx={{ fontWeight: 600 }} noWrap>
                            {row.sourceName}
                        </Typography>
                        <Typography variant='caption' sx={{ color: 'text.secondary' }} noWrap>
                            {row.publicationName} · {row.currentVersion}
                        </Typography>
                    </Stack>
                )
            },
            {
                id: 'namespace',
                label: t('metahubs:sources.columns.namespace', 'Namespace'),
                width: 180,
                render: (row) => <Typography variant='body2'>{row.namespace}</Typography>
            },
            {
                id: 'updatePolicy',
                label: t('metahubs:sources.columns.policy', 'Update policy'),
                width: 150,
                render: (row) => (
                    <Stack spacing={0.5}>
                        <Chip
                            size='small'
                            variant='outlined'
                            label={
                                row.updatePolicy === 'track'
                                    ? t('metahubs:sources.policies.track', 'Track')
                                    : t('metahubs:sources.policies.pinned', 'Pinned')
                            }
                        />
                        {row.hasUpdate ? (
                            <Typography variant='caption' sx={{ color: row.updatePolicy === 'track' ? 'warning.main' : 'text.secondary' }}>
                                {row.updatePolicy === 'track'
                                    ? t('metahubs:sources.updateAvailable', 'Update available: {{version}}', {
                                          version: row.latestVersion
                                      })
                                    : t('metahubs:sources.pinnedUpdateAvailable', 'New version available; this source stays pinned.')}
                            </Typography>
                        ) : row.updatePolicy === 'track' ? (
                            <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                {t('metahubs:sources.upToDate', 'Up to date')}
                            </Typography>
                        ) : null}
                    </Stack>
                )
            },
            {
                id: 'required',
                label: t('metahubs:sources.columns.required', 'Requirement'),
                width: 120,
                render: (row) => (
                    <Chip
                        size='small'
                        color={row.isRequired ? 'primary' : 'default'}
                        label={row.isRequired ? t('metahubs:sources.required', 'Required') : t('metahubs:sources.optional', 'Optional')}
                    />
                )
            },
            {
                id: 'order',
                label: t('metahubs:sources.columns.order', 'Order'),
                width: 80,
                align: 'center',
                render: (row) => <Typography variant='body2'>{row.sortOrder}</Typography>
            },
            {
                id: 'availability',
                label: t('metahubs:sources.columns.availability', 'Availability'),
                width: 130,
                render: (row) => (
                    <Chip
                        size='small'
                        color={row.availability === 'available' ? 'success' : 'warning'}
                        label={
                            row.availability === 'available'
                                ? t('metahubs:sources.available', 'Available')
                                : t('metahubs:sources.unavailable', 'Unavailable')
                        }
                    />
                )
            }
        ],
        [t]
    )

    if (metahubQuery.isLoading) {
        return <Skeleton variant='rounded' height={260} />
    }

    if (metahubQuery.isError) {
        return <Alert severity='error'>{resolveSourceError(metahubQuery.error, t, 'metahubs:sources.errors.loadFailed')}</Alert>
    }

    if (!canManageMetahub) {
        return (
            <Alert severity='warning'>
                {t('metahubs:sources.errors.permissionRequired', 'You need metahub management access to manage sources.')}
            </Alert>
        )
    }

    return (
        <Stack spacing={2}>
            <ViewHeader title={t('metahubs:sources.title', 'Metahub sources')} />
            <MainCard>
                <Stack spacing={3}>
                    <Box component='form' onSubmit={handleAddSource}>
                        <Stack spacing={2}>
                            <Typography variant='h6'>{t('metahubs:sources.addTitle', 'Add a source')}</Typography>
                            <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                {t('metahubs:sources.addDescription', 'Link a published version from another metahub for reuse.')}
                            </Typography>
                            <Box
                                sx={{
                                    display: 'grid',
                                    gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' },
                                    gap: 2
                                }}
                            >
                                <Autocomplete<Metahub>
                                    options={sourceMetahubs}
                                    value={sourceMetahub}
                                    inputValue={sourceMetahubSearch}
                                    loading={sourceMetahubsQuery.isLoading}
                                    disabled={!canManageMetahub}
                                    filterOptions={(options) => options}
                                    getOptionLabel={(option) => metahubLabel(option, locale, unnamedLabel)}
                                    isOptionEqualToValue={(option, value) => option.id === value.id}
                                    onChange={(_event, nextMetahub) => {
                                        setSourceMetahub(nextMetahub)
                                        setSourceMetahubSearch(nextMetahub ? metahubLabel(nextMetahub, locale, unnamedLabel) : '')
                                        setPublicationId('')
                                        setPublicationVersionId('')
                                    }}
                                    onInputChange={(_event, value, reason) => {
                                        if (reason === 'input' || reason === 'clear') {
                                            setSourceMetahubSearch(value)
                                            if (sourceMetahub) {
                                                setSourceMetahub(null)
                                                setPublicationId('')
                                                setPublicationVersionId('')
                                            }
                                        }
                                    }}
                                    loadingText={t('metahubs:sources.loadingMetahubs', 'Loading metahubs…')}
                                    noOptionsText={t('metahubs:sources.noMetahubs', 'No other accessible metahubs found')}
                                    renderInput={(params) => (
                                        <TextField
                                            {...params}
                                            label={t('metahubs:sources.fields.sourceMetahub', 'Source metahub')}
                                            required
                                            error={sourceMetahubsQuery.isError}
                                            helperText={
                                                sourceMetahubsQuery.isError
                                                    ? resolveSourceError(
                                                          sourceMetahubsQuery.error,
                                                          t,
                                                          'metahubs:sources.errors.candidatesLoadFailed'
                                                      )
                                                    : undefined
                                            }
                                        />
                                    )}
                                />
                                <FormControl fullWidth required disabled={!sourceMetahub || publicationsQuery.isLoading}>
                                    <InputLabel id='metahub-source-publication-label'>
                                        {t('metahubs:sources.fields.publication', 'Publication')}
                                    </InputLabel>
                                    <Select
                                        labelId='metahub-source-publication-label'
                                        id='metahub-source-publication'
                                        value={publicationId}
                                        label={t('metahubs:sources.fields.publication', 'Publication')}
                                        onChange={(event) => {
                                            setPublicationId(String(event.target.value))
                                            setPublicationVersionId('')
                                        }}
                                    >
                                        <MenuItem value=''>
                                            <em>{t('metahubs:sources.choosePublication', 'Choose a publication')}</em>
                                        </MenuItem>
                                        {publications.map((publication) => (
                                            <MenuItem key={publication.id} value={publication.id}>
                                                {publicationLabel(publication, locale, unnamedLabel)}
                                            </MenuItem>
                                        ))}
                                    </Select>
                                    <FormHelperText>
                                        {publicationsQuery.isError
                                            ? resolveSourceError(
                                                  publicationsQuery.error,
                                                  t,
                                                  'metahubs:sources.errors.publicationsLoadFailed'
                                              )
                                            : publications.length === 0 && sourceMetahub && !publicationsQuery.isLoading
                                            ? t('metahubs:sources.noPublications', 'This metahub has no publications.')
                                            : ''}
                                    </FormHelperText>
                                </FormControl>
                                <FormControl fullWidth required disabled={!publicationId || publicationVersionsQuery.isLoading}>
                                    <InputLabel id='metahub-source-version-label'>
                                        {t('metahubs:sources.fields.version', 'Published version')}
                                    </InputLabel>
                                    <Select
                                        labelId='metahub-source-version-label'
                                        id='metahub-source-version'
                                        value={publicationVersionId}
                                        label={t('metahubs:sources.fields.version', 'Published version')}
                                        onChange={(event) => setPublicationVersionId(String(event.target.value))}
                                    >
                                        <MenuItem value=''>
                                            <em>{t('metahubs:sources.chooseVersion', 'Choose a version')}</em>
                                        </MenuItem>
                                        {publicationVersions.map((version) => {
                                            const versionName =
                                                getVLCString(version.name, locale) ||
                                                getVLCString(version.name, 'en') ||
                                                versionLabel(version.versionNumber, t)
                                            const activeSuffix = version.isActive
                                                ? ' · ' + t('metahubs:sources.activeVersion', 'Active')
                                                : ''
                                            return (
                                                <MenuItem key={version.id} value={version.id}>
                                                    {versionName + activeSuffix}
                                                </MenuItem>
                                            )
                                        })}
                                    </Select>
                                    <FormHelperText>
                                        {publicationVersionsQuery.isError
                                            ? resolveSourceError(
                                                  publicationVersionsQuery.error,
                                                  t,
                                                  'metahubs:sources.errors.versionsLoadFailed'
                                              )
                                            : publicationId && publicationVersions.length === 0 && !publicationVersionsQuery.isLoading
                                            ? t('metahubs:sources.noVersions', 'This publication has no versions.')
                                            : ''}
                                    </FormHelperText>
                                </FormControl>
                                <TextField
                                    fullWidth
                                    required
                                    label={t('metahubs:sources.fields.namespace', 'Namespace')}
                                    value={namespace}
                                    onChange={(event) => setNamespace(event.target.value)}
                                    slotProps={{ htmlInput: { maxLength: 96, autoCapitalize: 'none', spellCheck: false } }}
                                    helperText={t('metahubs:sources.namespaceHelp', 'Use lowercase letters, numbers, dots, or hyphens.')}
                                />
                                <FormControl fullWidth>
                                    <InputLabel id='metahub-source-policy-label'>
                                        {t('metahubs:sources.fields.updatePolicy', 'Update policy')}
                                    </InputLabel>
                                    <Select
                                        labelId='metahub-source-policy-label'
                                        id='metahub-source-policy'
                                        value={updatePolicy}
                                        label={t('metahubs:sources.fields.updatePolicy', 'Update policy')}
                                        onChange={(event) => setUpdatePolicy(event.target.value as MetahubSourceDependency['updatePolicy'])}
                                    >
                                        <MenuItem value='pinned'>{t('metahubs:sources.policies.pinned', 'Pinned')}</MenuItem>
                                        <MenuItem value='track'>{t('metahubs:sources.policies.track', 'Track')}</MenuItem>
                                    </Select>
                                </FormControl>
                                <TextField
                                    fullWidth
                                    type='number'
                                    label={t('metahubs:sources.fields.order', 'Order')}
                                    value={sortOrderInput}
                                    onChange={(event) => setSortOrderInput(event.target.value)}
                                    slotProps={{ htmlInput: { min: 0, step: 1 } }}
                                />
                                <FormControlLabel
                                    control={<Switch checked={isRequired} onChange={(event) => setIsRequired(event.target.checked)} />}
                                    label={t('metahubs:sources.fields.required', 'Required dependency')}
                                />
                            </Box>
                            {formError ? <Alert severity='error'>{formError}</Alert> : null}
                            <Box>
                                <Button
                                    type='submit'
                                    variant='contained'
                                    startIcon={
                                        addMutation.isPending ? <CircularProgress size={16} color='inherit' /> : <AddLinkRoundedIcon />
                                    }
                                    disabled={
                                        addMutation.isPending ||
                                        !sourceMetahub ||
                                        !publicationId ||
                                        !publicationVersionId ||
                                        !namespace.trim()
                                    }
                                >
                                    {addMutation.isPending
                                        ? t('metahubs:sources.adding', 'Adding…')
                                        : t('metahubs:sources.addAction', 'Add source')}
                                </Button>
                            </Box>
                        </Stack>
                    </Box>

                    {feedback ? <Alert severity={feedback.severity}>{feedback.message}</Alert> : null}
                    {pendingRefreshReview ? (
                        <Alert
                            severity='info'
                            action={
                                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                                    <Button size='small' disabled={updateMutation.isPending} onClick={() => setPendingRefreshReview(null)}>
                                        {t('common:cancel', 'Cancel')}
                                    </Button>
                                    <Button
                                        size='small'
                                        variant='contained'
                                        disabled={updateMutation.isPending}
                                        onClick={() => void handleApplyRefresh()}
                                    >
                                        {updateMutation.isPending
                                            ? t('metahubs:sources.applyingUpdate', 'Applying…')
                                            : t('metahubs:sources.applyUpdate', 'Apply update')}
                                    </Button>
                                </Stack>
                            }
                        >
                            <Stack spacing={1} sx={{ minWidth: 0 }}>
                                <Typography variant='body2'>
                                    {t(
                                        'metahubs:sources.reviewUpdate',
                                        'Review source update: version {{current}} will be replaced by version {{target}}.',
                                        {
                                            current: pendingRefreshReview.currentVersionNumber,
                                            target: pendingRefreshReview.targetVersionNumber
                                        }
                                    )}
                                </Typography>
                                <Box sx={{ minWidth: 0 }}>
                                    <Typography variant='subtitle2' sx={{ mb: 0.5 }}>
                                        {t('metahubs:sources.impact.title', 'Published changes')}
                                    </Typography>
                                    <Stack spacing={0.75}>
                                        {renderImpactCategory(
                                            t('metahubs:sources.impact.entities', 'Entities'),
                                            pendingRefreshReview.impact.entities
                                        )}
                                        {renderImpactCategory(
                                            t('metahubs:sources.impact.fields', 'Fields'),
                                            pendingRefreshReview.impact.fields
                                        )}
                                        {renderImpactCategory(
                                            t('metahubs:sources.impact.seedRecords', 'Seed records'),
                                            pendingRefreshReview.impact.seedRecords
                                        )}
                                        {renderImpactCategory(
                                            t('metahubs:sources.impact.modules', 'Modules'),
                                            pendingRefreshReview.impact.modules
                                        )}
                                        {renderImpactCategory(
                                            t('metahubs:sources.impact.layouts', 'Layouts'),
                                            pendingRefreshReview.impact.layouts
                                        )}
                                    </Stack>
                                </Box>
                                {pendingRefreshReview.impact.runtimeData === 'destructive_schema_changes' ? (
                                    <Alert severity='warning'>
                                        {t(
                                            'metahubs:sources.impact.destructiveRuntimeData',
                                            'Removed entities or fields may require a destructive decision during application sync. Existing runtime data is not deleted by this source update.'
                                        )}
                                    </Alert>
                                ) : (
                                    <Alert severity='info'>
                                        {t(
                                            'metahubs:sources.impact.runtimeDataPreserved',
                                            'Runtime data remains in place until an application sync is explicitly reviewed.'
                                        )}
                                    </Alert>
                                )}
                                <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                    {t('metahubs:sources.impact.localSettingsPreserved', 'Local metahub settings are preserved.')}
                                </Typography>
                            </Stack>
                        </Alert>
                    ) : null}
                    {sourcesQuery.isError ? (
                        <Alert severity='error'>{resolveSourceError(sourcesQuery.error, t, 'metahubs:sources.errors.loadFailed')}</Alert>
                    ) : null}

                    {dependencies.length === 0 && !sourcesQuery.isLoading && !sourcesQuery.isError ? (
                        <Alert severity='info'>{t('metahubs:sources.empty', 'No source dependencies have been added yet.')}</Alert>
                    ) : (
                        <Box sx={{ minWidth: 0, overflowX: 'auto' }}>
                            <FlowListTable<SourceTableRow>
                                data={rows}
                                images={{}}
                                isLoading={sourcesQuery.isLoading}
                                customColumns={columns}
                                i18nNamespace='flowList'
                                tableAriaLabel={t('metahubs:sources.tableLabel', 'Metahub source dependencies')}
                                renderActions={(row) => (
                                    <Stack direction='row' spacing={0.5} sx={{ justifyContent: 'flex-end', alignItems: 'center' }}>
                                        {row.updatePolicy === 'track' && row.hasUpdate ? (
                                            <Tooltip title={t('metahubs:sources.refreshAction', 'Review update to latest')}>
                                                <span>
                                                    <IconButton
                                                        aria-label={t('metahubs:sources.refreshFor', 'Review update for {{sourceName}}', {
                                                            sourceName: row.sourceName
                                                        })}
                                                        color='primary'
                                                        disabled={
                                                            row.availability !== 'available' ||
                                                            previewUpdateMutation.isPending ||
                                                            updateMutation.isPending
                                                        }
                                                        onClick={() => void handleRefreshLatest(row.dependency)}
                                                    >
                                                        {previewUpdateMutation.isPending ? (
                                                            <CircularProgress size={18} />
                                                        ) : (
                                                            <RefreshRoundedIcon />
                                                        )}
                                                    </IconButton>
                                                </span>
                                            </Tooltip>
                                        ) : null}
                                        <Tooltip title={t('metahubs:sources.removeAction', 'Remove source')}>
                                            <IconButton
                                                aria-label={t('metahubs:sources.removeFor', 'Remove {{sourceName}}', {
                                                    sourceName: row.sourceName
                                                })}
                                                color='error'
                                                disabled={removeMutation.isPending}
                                                onClick={() => {
                                                    setDeleteError(null)
                                                    setPendingDelete(row.dependency)
                                                }}
                                            >
                                                <DeleteOutlineRoundedIcon />
                                            </IconButton>
                                        </Tooltip>
                                    </Stack>
                                )}
                            />
                        </Box>
                    )}
                </Stack>
            </MainCard>
            <ConfirmDeleteDialog
                open={Boolean(pendingDelete)}
                title={t('metahubs:sources.removeTitle', 'Remove source dependency?')}
                description={
                    pendingDelete
                        ? t('metahubs:sources.removeDescription', 'Remove {{sourceName}} from this metahub?', {
                              sourceName: sourceName(pendingDelete, locale, unnamedLabel)
                          })
                        : ''
                }
                error={deleteError ?? undefined}
                confirmButtonText={t('metahubs:sources.removeAction', 'Remove source')}
                deletingButtonText={t('metahubs:sources.removing', 'Removing…')}
                cancelButtonText={t('common:cancel', 'Cancel')}
                loading={removeMutation.isPending}
                onCancel={() => {
                    if (removeMutation.isPending) return
                    setPendingDelete(null)
                    setDeleteError(null)
                }}
                onConfirm={() => void handleConfirmDelete()}
            />
        </Stack>
    )
}

export default MetahubSourcesPage
