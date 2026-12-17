/**
 * Universo Platformo | ConnectorDiffDialog Component
 *
 * Dialog for showing schema diff and confirming sync for a connector.
 * Adapted from metahubs PublicationDiffDialog.
 */

import { useEffect, useState } from 'react'
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Dialog,
    DialogTitle,
    DialogContent,
    DialogActions,
    Button,
    Box,
    Typography,
    CircularProgress,
    Alert,
    Chip,
    List,
    ListItem,
    ListItemIcon,
    ListItemText,
    Divider,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    FormControl,
    FormControlLabel,
    InputLabel,
    MenuItem,
    Radio,
    RadioGroup,
    Checkbox,
    Switch
} from '@mui/material'

import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutlineOutlined'
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutlineOutlined'
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import { useTranslation } from 'react-i18next'
import type {
    ApplicationLayoutChange,
    ApplicationLayoutSyncPolicy,
    ApplicationLayoutSyncResolution,
    ApplicationPublicationCompositionLock,
    VersionedLocalizedContent
} from '@universo-react/types'
import { useApplicationDiff } from '../hooks/useConnectorSync'
import type { Connector, SchemaStatus } from '../types'
import { getVLCString } from '../types'
import { DropdownSelect as Select } from '@universo-react/template-mui/dropdowns'

const isLocalizedContent = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value) && 'locales' in value)

const getPrimaryLocalizedText = (value: unknown): string => {
    if (!isLocalizedContent(value)) {
        return typeof value === 'string' ? value : ''
    }

    const primaryLocale = typeof value._primary === 'string' ? value._primary : 'en'
    const locales = value.locales
    if (locales && typeof locales === 'object' && !Array.isArray(locales)) {
        const primary = (locales as Record<string, unknown>)[primaryLocale]
        if (primary && typeof primary === 'object' && !Array.isArray(primary)) {
            const content = (primary as Record<string, unknown>).content
            if (typeof content === 'string') {
                return content
            }
        }

        for (const localeValue of Object.values(locales)) {
            if (localeValue && typeof localeValue === 'object' && !Array.isArray(localeValue)) {
                const content = (localeValue as Record<string, unknown>).content
                if (typeof content === 'string') {
                    return content
                }
            }
        }
    }

    return ''
}

const resolveSchemaDisplayText = (value: unknown, uiLocale: string, useLocalizedLabels: boolean): string => {
    if (typeof value === 'string') {
        return value
    }
    if (!isLocalizedContent(value)) {
        return ''
    }
    if (!useLocalizedLabels) {
        return getPrimaryLocalizedText(value)
    }
    return getVLCString(value as VersionedLocalizedContent<string>, uiLocale) || getPrimaryLocalizedText(value)
}

/**
 * Format a cell value for predefined elements preview.
 * Handles: VLC objects, arrays (TABLE child rows), plain values.
 */
function formatPreviewCellValue(
    value: unknown,
    uiLocale: string,
    useLocalizedLabels: boolean,
    t: (key: string, fallback: string, params?: Record<string, unknown>) => string
): string {
    if (value === null || value === undefined) return ''
    if (Array.isArray(value)) {
        return value.length > 0 ? t('connectors.diffDialog.tableRowCount', '{{count}} rows', { count: value.length }) : ''
    }
    if (isLocalizedContent(value)) {
        return resolveSchemaDisplayText(value, uiLocale, useLocalizedLabels)
    }
    if (typeof value === 'object') {
        return JSON.stringify(value)
    }
    return String(value)
}

type PreviewTableField = {
    id: string
    codename: string
    displayCodename?: string
    dataType: string
    isRequired: boolean
    parentComponentId?: string | null
}

type PreviewEntityField = {
    id: string
    codename: unknown
    name?: unknown
    dataType: string
    isRequired: boolean
    parentComponentId?: string | null
}

type PreviewEntity = {
    id: string
    kind: string
    codename: unknown
    name?: unknown
    tableName?: string | null
    fields?: PreviewEntityField[]
    recordsCount?: number
    recordsPreview?: Array<{
        id: string
        data: Record<string, unknown>
        sortOrder: number
    }>
    metrics?: Array<{
        key: string
        count: number
    }>
}

type PreviewEntityGroup = {
    kindKey: string
    typeCodename?: unknown
    typeName?: unknown
    entities: PreviewEntity[]
}

function resolvePreviewChildFieldValue(
    rowData: Record<string, unknown> | undefined,
    field: PreviewTableField,
    fieldsById: Map<string, PreviewTableField>,
    uiLocale: string,
    useLocalizedLabels: boolean,
    t: (key: string, fallback: string, params?: Record<string, unknown>) => string
): string {
    const directValue = rowData?.[field.codename]
    if (directValue !== null && directValue !== undefined) {
        return formatPreviewCellValue(directValue, uiLocale, useLocalizedLabels, t)
    }

    if (!field.parentComponentId) {
        return ''
    }

    const parentField = fieldsById.get(field.parentComponentId)
    if (!parentField) {
        return ''
    }

    const parentValue = rowData?.[parentField.codename]
    if (!Array.isArray(parentValue)) {
        return ''
    }

    return parentValue
        .map((childRow) => {
            if (!childRow || typeof childRow !== 'object') {
                return ''
            }

            return formatPreviewCellValue((childRow as Record<string, unknown>)[field.codename], uiLocale, useLocalizedLabels, t)
        })
        .filter((value) => value.length > 0)
        .join(', ')
}

// ============================================================================
// Types
// ============================================================================

export interface ConnectorDiffDialogProps {
    open: boolean
    connector?: Connector | null
    applicationId: string
    onClose: () => void
    onSync: (
        confirmDestructive: boolean,
        layoutResolutionPolicy: ApplicationLayoutSyncPolicy | undefined,
        schemaOptions:
            | {
                  workspaceModeRequested?: 'enabled' | 'not_requested' | null
                  acknowledgeIrreversibleWorkspaceEnablement?: boolean
              }
            | undefined,
        sourceCompositionLock: ApplicationPublicationCompositionLock,
        applicationVersion: number
    ) => Promise<void>
    isSyncing: boolean
    uiLocale: string
    schemaStatus?: SchemaStatus
    useLocalizedSchemaDiffLabels?: boolean
}

type StructuredDiffChange = {
    type: string
    description: string
    entityCodename?: string
    fieldCodename?: string
    tableName?: string
    dataType?: string
    oldValue?: unknown
    newValue?: unknown
}

const BULK_LAYOUT_RESOLUTION_OPTIONS: ApplicationLayoutSyncResolution[] = ['keep_local', 'copy_source_as_application', 'skip_source']
const ITEM_LAYOUT_RESOLUTION_OPTIONS: ApplicationLayoutSyncResolution[] = [
    'keep_local',
    'copy_source_as_application',
    'skip_source',
    'overwrite_local'
]

const requiresExplicitLayoutResolution = (change: ApplicationLayoutChange): boolean =>
    change.type === 'LAYOUT_CONFLICT' || change.type === 'LAYOUT_DEFAULT_COLLISION' || change.type === 'LAYOUT_SOURCE_REMOVED'

// ============================================================================
// Component
// ============================================================================

export function ConnectorDiffDialog({
    open,
    connector,
    applicationId,
    onClose,
    onSync,
    isSyncing,
    uiLocale,
    schemaStatus,
    useLocalizedSchemaDiffLabels = true
}: ConnectorDiffDialogProps) {
    const { t } = useTranslation('applications')
    const [bulkLayoutResolution, setBulkLayoutResolution] = useState<ApplicationLayoutSyncResolution | ''>('')
    const [layoutOverrides, setLayoutOverrides] = useState<Record<string, ApplicationLayoutSyncResolution>>({})
    const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null)
    const [workspaceModeRequested, setWorkspaceModeRequested] = useState<'enabled' | 'not_requested' | null>(null)
    const [workspaceAcknowledged, setWorkspaceAcknowledged] = useState(false)
    const formatChange = (change: string) => {
        if (change === 'ui.layout.update') {
            return t('connectors.diffDialog.uiLayoutUpdate', 'UI layout settings will be updated')
        }
        if (change === 'ui.layouts.update') {
            return t('connectors.diffDialog.uiLayoutsUpdate', 'UI layouts list will be updated')
        }
        if (change === 'ui.layout.zones.update') {
            return t('connectors.diffDialog.uiLayoutZonesUpdate', 'UI layout zone widgets will be updated')
        }
        if (change === 'schema.metadata.update') {
            return t('connectors.diffDialog.systemMetadataUpdate', 'System metadata will be updated')
        }
        return change
    }

    const formatSummary = (summaryKey?: string, summaryParams?: Record<string, unknown>, fallback?: string) => {
        if (summaryKey === 'schema.create.summary') {
            const tablesCount = typeof summaryParams?.tablesCount === 'number' ? summaryParams.tablesCount : 0
            const entitiesCount = typeof summaryParams?.entitiesCount === 'number' ? summaryParams.entitiesCount : 0
            if (entitiesCount > 0) {
                return t(
                    'connectors.diffDialog.summary.createEntities',
                    'Create {{entities}} entities and {{tables}} tables in new schema',
                    {
                        entities: entitiesCount,
                        tables: tablesCount
                    }
                )
            }
            return t('connectors.diffDialog.summary.create', 'Create {{count}} tables in new schema', { count: tablesCount })
        }
        if (summaryKey === 'ui.layout.changed') {
            return t('connectors.diffDialog.summary.uiChanged', 'UI settings have changed')
        }
        if (summaryKey === 'schema.metadata.changed') {
            return t('connectors.diffDialog.summary.metadataChanged', 'System metadata will be updated')
        }
        if (summaryKey === 'schema.upToDate') {
            return t('connectors.diffDialog.summary.upToDate', 'Schema is already up to date')
        }
        if (!summaryKey) {
            const additiveCount = diffData?.diff?.additive?.length ?? 0
            const destructiveCount = diffData?.diff?.destructive?.length ?? 0
            if (additiveCount > 0 || destructiveCount > 0) {
                return t('connectors.diffDialog.summary.changeCounts', '{{additive}}, {{destructive}}', {
                    additive: t('connectors.diffDialog.summary.additiveChangesCount', '{{count}} additive changes', {
                        count: additiveCount
                    }),
                    destructive: t('connectors.diffDialog.summary.destructiveChangesCount', '{{count}} destructive changes', {
                        count: destructiveCount
                    })
                })
            }
        }
        return fallback || ''
    }

    const formatDataType = (dataType: string) => {
        const normalized = String(dataType).toUpperCase()
        if (normalized === 'BOOLEAN') return t('connectors.diffDialog.dataTypes.boolean', 'Boolean')
        if (normalized === 'STRING') return t('connectors.diffDialog.dataTypes.string', 'String')
        if (normalized === 'NUMBER') return t('connectors.diffDialog.dataTypes.number', 'Number')
        if (normalized === 'JSON') return t('connectors.diffDialog.dataTypes.json', 'JSON')
        if (normalized === 'TABLE') return t('connectors.diffDialog.dataTypes.table', 'Table')
        if (normalized === 'REF') return t('connectors.diffDialog.dataTypes.ref', 'Reference')
        return dataType
    }

    const formatStructuredChange = (change: StructuredDiffChange) => {
        const type = String(change.type).toUpperCase()
        const table = change.entityCodename ?? change.tableName ?? '-'
        const field = change.fieldCodename ?? '-'
        const dataType = change.dataType ? formatDataType(change.dataType) : undefined

        switch (type) {
            case 'ADD_COLUMN':
                return t('connectors.diffDialog.structured.addColumn', 'Add column "{{field}}" ({{type}}) to "{{table}}"', {
                    field,
                    type: dataType ?? '-',
                    table
                })
            case 'DROP_COLUMN':
                return t('connectors.diffDialog.structured.dropColumn', 'Drop column "{{field}}" from "{{table}}" (data loss)', {
                    field,
                    table
                })
            case 'ADD_TABLE':
            case 'CREATE_TABLE':
                return t('connectors.diffDialog.structured.addTable', 'Create table "{{table}}"', { table })
            case 'DROP_TABLE':
                return t('connectors.diffDialog.structured.dropTable', 'Drop table "{{table}}" (data loss)', { table })
            case 'ALTER_COLUMN':
                return t('connectors.diffDialog.structured.alterColumn', 'Change column "{{field}}" in "{{table}}" ({{from}} -> {{to}})', {
                    field,
                    table,
                    from: String(change.oldValue ?? '?'),
                    to: String(change.newValue ?? '?')
                })
            case 'ADD_FK':
                return t('connectors.diffDialog.structured.addFk', 'Add reference constraint for "{{field}}" in "{{table}}"', {
                    field,
                    table
                })
            case 'DROP_FK':
                return t('connectors.diffDialog.structured.dropFk', 'Drop reference constraint for "{{field}}" in "{{table}}"', {
                    field,
                    table
                })
            case 'MODIFY_FIELD':
                return t('connectors.diffDialog.structured.modifyField', 'Update metadata for "{{field}}" in "{{table}}"', {
                    field,
                    table
                })
            case 'UI_LAYOUT_UPDATE':
                return t('connectors.diffDialog.uiLayoutUpdate', 'UI layout settings will be updated')
            case 'UI_LAYOUTS_UPDATE':
                return t('connectors.diffDialog.uiLayoutsUpdate', 'UI layouts list will be updated')
            case 'UI_LAYOUT_ZONES_UPDATE':
                return t('connectors.diffDialog.uiLayoutZonesUpdate', 'UI layout zone widgets will be updated')
            case 'SYSTEM_METADATA_UPDATE':
                return t('connectors.diffDialog.systemMetadataUpdate', 'System metadata will be updated')
            default:
                return formatChange(change.description)
        }
    }

    // Fetch diff when dialog opens - use applicationId
    const {
        data: diffData,
        isLoading: isDiffLoading,
        isFetching: isDiffFetching,
        error: diffError,
        refetch: refetchDiff
    } = useApplicationDiff(applicationId, {
        enabled: open && Boolean(applicationId)
    })

    const isDiffPending = isDiffLoading || isDiffFetching

    const layoutChanges = (diffData?.diff?.details?.layoutChanges ?? []) as ApplicationLayoutChange[]
    const requiredLayoutChanges = layoutChanges.filter(requiresExplicitLayoutResolution)
    const hasStructuredLayoutChanges = layoutChanges.length > 0

    const getLayoutChangeTitle = (change: ApplicationLayoutChange) => {
        const localizedTitle = change.title ?? {}
        const localeValue = localizedTitle[uiLocale]
        const englishValue = localizedTitle.en
        if (typeof localeValue === 'string' && localeValue.length > 0) return localeValue
        if (typeof englishValue === 'string' && englishValue.length > 0) return englishValue
        return t('connectors.diffDialog.layoutTitleFallback', 'Application layout')
    }

    const getLayoutScopeLabel = (scope: string) =>
        scope === 'global'
            ? t('connectors.diffDialog.globalLayoutScope', 'Global layout')
            : t('connectors.diffDialog.entityLayoutScope', 'Entity-specific layout')

    const formatLayoutChangeType = (change: ApplicationLayoutChange) => {
        if (change.type === 'LAYOUT_CONFLICT') {
            return t('connectors.diffDialog.layoutChangeTypes.conflict', 'Local and source changes diverged')
        }
        if (change.type === 'LAYOUT_DEFAULT_COLLISION') {
            return t('connectors.diffDialog.layoutChangeTypes.defaultCollision', 'Default layout collision')
        }
        if (change.type === 'LAYOUT_SOURCE_REMOVED') {
            return t('connectors.diffDialog.layoutChangeTypes.sourceRemoved', 'Source layout was removed')
        }
        if (change.type === 'LAYOUT_WARNING') {
            return t('connectors.diffDialog.layoutChangeTypes.warning', 'Layout requires review')
        }
        return t('connectors.diffDialog.layoutChangeTypes.sourceUpdated', 'Source layout changed')
    }

    const formatLayoutResolution = (resolution: ApplicationLayoutSyncResolution) => {
        if (resolution === 'keep_local') {
            return t('connectors.diffDialog.layoutResolution.keepLocal', 'Keep the application layout')
        }
        if (resolution === 'copy_source_as_application') {
            return t('connectors.diffDialog.layoutResolution.copySourceAsApplication', 'Copy metahub source as a new application layout')
        }
        if (resolution === 'skip_source') {
            return t('connectors.diffDialog.layoutResolution.skipSource', 'Skip this metahub layout update for now')
        }
        return t('connectors.diffDialog.layoutResolution.overwriteLocal', 'Replace the application layout with metahub source')
    }

    const groupedLayoutChanges = layoutChanges.reduce<Record<string, ApplicationLayoutChange[]>>((accumulator, change) => {
        const scopeKey = change.scope || 'global'
        accumulator[scopeKey] = accumulator[scopeKey] ?? []
        accumulator[scopeKey].push(change)
        return accumulator
    }, {})

    const hasUnresolvedRequiredLayoutChanges = requiredLayoutChanges.some((change) => {
        const sourceLayoutId = change.sourceLayoutId ?? ''
        return !layoutOverrides[sourceLayoutId] && !bulkLayoutResolution
    })
    const hasBlockedCopyResolution = requiredLayoutChanges.some((change) => {
        if (change.copyAsApplicationUnavailable !== true) return false
        const selectedResolution = layoutOverrides[change.sourceLayoutId ?? ''] ?? bulkLayoutResolution
        return selectedResolution === 'copy_source_as_application'
    })
    const bulkLayoutResolutionOptions = requiredLayoutChanges.some((change) => change.copyAsApplicationUnavailable === true)
        ? BULK_LAYOUT_RESOLUTION_OPTIONS.filter((resolution) => resolution !== 'copy_source_as_application')
        : BULK_LAYOUT_RESOLUTION_OPTIONS

    const buildLayoutResolutionPolicy = (): ApplicationLayoutSyncPolicy | undefined => {
        if (!hasStructuredLayoutChanges) {
            return undefined
        }

        const policy: ApplicationLayoutSyncPolicy = {}
        if (bulkLayoutResolution) {
            policy.default = bulkLayoutResolution
        }
        if (Object.keys(layoutOverrides).length > 0) {
            policy.bySourceLayoutId = layoutOverrides
        }
        return Object.keys(policy).length > 0 ? policy : undefined
    }

    // Refetch diff when dialog opens
    useEffect(() => {
        if (open && applicationId) {
            refetchDiff()
        }
    }, [open, applicationId, refetchDiff])

    useEffect(() => {
        if (!open) {
            setBulkLayoutResolution('')
            setLayoutOverrides({})
            setSyncErrorMessage(null)
            setWorkspaceModeRequested(null)
            setWorkspaceAcknowledged(false)
        }
    }, [open])

    useEffect(() => {
        if (!open || !diffData) {
            return
        }

        if (diffData.workspaceMode?.policy === 'required') {
            setWorkspaceModeRequested('enabled')
            return
        }
        setWorkspaceModeRequested(diffData.workspaceMode?.requested ?? diffData.schemaOptions?.workspaceModeRequested ?? 'not_requested')
    }, [diffData, open])

    const hasDestructiveChanges = (diffData?.diff?.destructive?.length ?? 0) > 0
    const hasAdditiveChanges = (diffData?.diff?.additive?.length ?? 0) > 0
    const hasLayoutChanges =
        hasStructuredLayoutChanges ||
        (diffData?.diff?.additive ?? []).some((change) =>
            ['ui.layout.update', 'ui.layouts.update', 'ui.layout.zones.update'].includes(change)
        )
    const needsCreate = diffData?.schemaExists === false || schemaStatus === 'draft'
    const hasChanges = needsCreate || diffData?.diff?.hasChanges || hasDestructiveChanges || hasAdditiveChanges

    const runtimeWorkspacePolicy = diffData?.workspaceMode?.policy ?? diffData?.runtimePolicy?.workspaceMode ?? 'optional'
    const workspaceCanChoose = diffData?.workspaceMode?.canChoose === true
    const workspaceEffectiveEnabled =
        runtimeWorkspacePolicy === 'required' ||
        diffData?.workspaceMode?.applicationWorkspacesEnabled === true ||
        (runtimeWorkspacePolicy === 'optional' && workspaceModeRequested === 'enabled')
    const workspaceRequiresAcknowledgement =
        runtimeWorkspacePolicy !== 'required' && diffData?.workspaceMode?.applicationWorkspacesEnabled !== true && workspaceEffectiveEnabled
    const workspaceSyncDisabled = workspaceRequiresAcknowledgement && !workspaceAcknowledged

    const hasWorkspaceMetadata = Boolean(diffData?.workspaceMode || diffData?.runtimePolicy || diffData?.schemaOptions)
    const buildSchemaOptions = () => {
        if (!hasWorkspaceMetadata) {
            return undefined
        }

        const schemaOptions: {
            workspaceModeRequested: 'enabled' | 'not_requested'
            acknowledgeIrreversibleWorkspaceEnablement?: boolean
        } = {
            workspaceModeRequested: runtimeWorkspacePolicy === 'required' ? 'enabled' : workspaceModeRequested
        }

        if (workspaceRequiresAcknowledgement) {
            schemaOptions.acknowledgeIrreversibleWorkspaceEnablement = workspaceAcknowledged
        }

        return schemaOptions
    }

    const handleSync = async (confirmDestructive: boolean) => {
        setSyncErrorMessage(null)
        const sourceCompositionLock = diffData?.sourceCompositionLock
        const applicationVersion = diffData?.applicationVersion
        if (!sourceCompositionLock || !Number.isSafeInteger(applicationVersion)) {
            setSyncErrorMessage(
                t('connectors.diffDialog.sourcePreviewRequired', 'Refresh the publication preview before synchronizing this application.')
            )
            await refetchDiff()
            return
        }
        try {
            const layoutResolutionPolicy = buildLayoutResolutionPolicy()
            const schemaOptions = buildSchemaOptions()
            await onSync(confirmDestructive, layoutResolutionPolicy, schemaOptions, sourceCompositionLock, applicationVersion!)
        } catch (error) {
            const responseData = (error as { response?: { data?: { error?: string; message?: string } } })?.response?.data
            const errorCode = (error as { response?: { data?: { code?: string } } })?.response?.data?.code ?? responseData?.error
            if (errorCode === 'APPLICATION_LAYOUT_STALE_DIFF' || errorCode === 'APPLICATION_LAYOUT_RESOLUTION_REQUIRED') {
                setBulkLayoutResolution('')
                setLayoutOverrides({})
                setSyncErrorMessage(
                    responseData?.message ??
                        t(
                            'connectors.diffDialog.layoutResolution.stale',
                            'The layout diff changed. Review the refreshed conflict list and choose resolutions again.'
                        )
                )
                await refetchDiff()
                return
            }

            if (errorCode === 'APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT') {
                setBulkLayoutResolution('')
                setLayoutOverrides({})
                setSyncErrorMessage(
                    t(
                        'connectors.diffDialog.layoutResolution.copyAsApplicationUnavailable',
                        'This layout contains a widget with Entity-backed content that cannot become application-owned content. Keep the application layout or skip this source update.'
                    )
                )
                await refetchDiff()
                return
            }

            if (errorCode === 'APPLICATION_PUBLICATION_PREVIEW_STALE') {
                setSyncErrorMessage(
                    t(
                        'connectors.diffDialog.publicationPreviewStale',
                        'The linked publications changed after preview. Review the refreshed source list before synchronizing.'
                    )
                )
                await refetchDiff()
                return
            }

            if (errorCode === 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE') {
                setSyncErrorMessage(
                    t(
                        'connectors.diffDialog.sourceUnavailable',
                        'A linked publication is no longer available to your account. Ask its owner to restore access or remove the source.'
                    )
                )
                await refetchDiff()
                return
            }

            if (errorCode === 'APPLICATION_PUBLICATION_COMPOSITION_INVALID' || errorCode === 'APPLICATION_PUBLICATION_COMPOSITION_EMPTY') {
                setSyncErrorMessage(
                    t(
                        'connectors.diffDialog.sourceCompositionInvalid',
                        'The linked publications cannot be combined safely. Resolve the source conflicts and refresh the preview.'
                    )
                )
                await refetchDiff()
                return
            }

            if (errorCode === 'APPLICATION_PUBLICATION_SCHEMA_OPTIONS_CONFLICT') {
                setSyncErrorMessage(
                    t(
                        'connectors.diffDialog.sourceSchemaOptionsConflict',
                        'The linked sources request different workspace settings. Align their settings and refresh the preview.'
                    )
                )
                await refetchDiff()
                return
            }

            if (errorCode === 'APPLICATION_PUBLICATION_SOURCE_REQUIRED') {
                setSyncErrorMessage(
                    t('connectors.diffDialog.sourceRequired', 'Link at least one published metahub before synchronizing this application.')
                )
                await refetchDiff()
                return
            }

            setSyncErrorMessage(responseData?.message ?? t('errors.connectionFailed', 'Failed to load schema changes'))
        }
    }

    const connectorName = connector ? getVLCString(connector.name, uiLocale) : ''
    const createTables = diffData?.diff?.details?.create?.tables ?? []
    const createEntityGroups = (diffData?.diff?.details?.create?.entityGroups ?? []) as PreviewEntityGroup[]
    const additiveStructured = (diffData?.diff?.details?.changes?.additive ?? []) as StructuredDiffChange[]
    const destructiveStructured = (diffData?.diff?.details?.changes?.destructive ?? []) as StructuredDiffChange[]
    const hasCreateEntityGroupDetails = createEntityGroups.length > 0
    const graphSources = diffData?.sourceCompositionLock?.sourceGraphLock?.sources ?? []
    const graphRootsByLinkId = new Map<string, (typeof graphSources)[number]>()
    graphSources.forEach((source) => {
        if (source.origin.kind === 'connector') graphRootsByLinkId.set(source.origin.linkId, source)
    })
    const workspaceModeSection =
        diffData && !diffError ? (
            <Box sx={{ mb: 2 }}>
                {diffData.sourcePreview ? (
                    <Box sx={{ mb: 2 }}>
                        <Typography variant='subtitle1' sx={{ fontWeight: 600, mb: 1 }}>
                            {t('connectors.diffDialog.sourcePreviewTitle', 'Linked publication sources')}
                        </Typography>
                        <Alert severity='info' sx={{ mb: 1 }}>
                            {t(
                                'connectors.diffDialog.sourcePreviewReadOnly',
                                'These are read-only links. Applying sync materializes the published revisions in this application and does not change the source metahubs.'
                            )}
                        </Alert>
                        <List dense disablePadding aria-label={t('connectors.diffDialog.sourcePreviewTitle', 'Linked publication sources')}>
                            {diffData.sourcePreview.map((source, index) => {
                                const metahubName =
                                    resolveSchemaDisplayText(source.metahubName, uiLocale, true) ||
                                    t('connectors.diffDialog.unnamedSource', 'Linked metahub')
                                const publicationName =
                                    resolveSchemaDisplayText(source.publicationName, uiLocale, true) ||
                                    t('connectors.diffDialog.unnamedPublication', 'Published content')
                                const connectorName = resolveSchemaDisplayText(source.connectorName, uiLocale, true)
                                const revision =
                                    source.publicationVersionNumber === null
                                        ? t('connectors.diffDialog.revisionUnavailable', 'Revision unavailable')
                                        : t('connectors.diffDialog.sourceRevision', 'Version {{version}}', {
                                              version: source.publicationVersionNumber
                                          })
                                const directSource = diffData.sourceCompositionLock?.sources[index]
                                const graphRoot = directSource ? graphRootsByLinkId.get(directSource.linkId) : undefined
                                const dependencies = graphRoot?.dependencies.map((dependency) => dependency.namespace) ?? []
                                const key = directSource?.linkId ?? source.order
                                return (
                                    <ListItem key={key} disableGutters alignItems='flex-start'>
                                        <ListItemIcon sx={{ minWidth: 36 }}>
                                            <CheckCircleOutlineIcon color='primary' fontSize='small' />
                                        </ListItemIcon>
                                        <Box sx={{ minWidth: 0, flex: 1 }}>
                                            <ListItemText
                                                primary={metahubName}
                                                secondary={[publicationName, revision, connectorName].filter(Boolean).join(' · ')}
                                                slotProps={{
                                                    primary: { sx: { overflowWrap: 'anywhere' } },
                                                    secondary: { sx: { overflowWrap: 'anywhere' } }
                                                }}
                                            />
                                            <Stack
                                                direction='row'
                                                spacing={1}
                                                useFlexGap
                                                sx={[{ flexWrap: 'wrap' }, { mt: 0.5, alignItems: 'center' }]}
                                            >
                                                <Chip
                                                    label={t('connectors.diffDialog.sourceOrder', 'Source {{order}}', { order: index + 1 })}
                                                    size='small'
                                                    variant='outlined'
                                                />
                                                {graphRoot?.accessState === 'available' && (
                                                    <Chip
                                                        label={t('connectors.diffDialog.sourceAvailable', 'Available')}
                                                        color='success'
                                                        size='small'
                                                        variant='outlined'
                                                    />
                                                )}
                                            </Stack>
                                            {graphRoot && (
                                                <Typography
                                                    variant='caption'
                                                    component='div'
                                                    sx={[{ color: 'text.secondary' }, { mt: 0.5 }]}
                                                >
                                                    {t(
                                                        'connectors.diffDialog.sourceTracksActive',
                                                        'Tracks the active publication between previews; sync pins the version shown above.'
                                                    )}
                                                </Typography>
                                            )}
                                            {dependencies.length > 0 && (
                                                <Typography
                                                    variant='caption'
                                                    component='div'
                                                    sx={[{ color: 'text.secondary' }, { mt: 0.5, overflowWrap: 'anywhere' }]}
                                                >
                                                    {t(
                                                        'connectors.diffDialog.sourceDependencies',
                                                        'Depends on pinned sources: {{namespaces}}',
                                                        {
                                                            namespaces: dependencies.join(', ')
                                                        }
                                                    )}
                                                </Typography>
                                            )}
                                        </Box>
                                    </ListItem>
                                )
                            })}
                        </List>
                    </Box>
                ) : null}
                {runtimeWorkspacePolicy === 'required' ? (
                    <>
                        <Alert severity='info' sx={{ mb: 1 }}>
                            {t(
                                'connectors.diffDialog.workspace.required',
                                'Application workspaces are enabled because the source metahub requires workspace-isolated application data. The schema will be created with workspace isolation automatically.'
                            )}
                        </Alert>
                        <FormControlLabel
                            control={
                                <Switch
                                    checked
                                    disabled
                                    slotProps={{
                                        input: {
                                            'aria-label': t(
                                                'connectors.diffDialog.workspace.requiredSwitchLabel',
                                                'Application workspaces are enabled by the source metahub'
                                            )
                                        }
                                    }}
                                />
                            }
                            label={t('connectors.diffDialog.workspace.requiredEnabled', 'Application workspaces are enabled')}
                        />
                    </>
                ) : workspaceCanChoose ? (
                    <FormControl component='fieldset' fullWidth>
                        <Typography variant='subtitle2' sx={{ mb: 1 }}>
                            {t('connectors.diffDialog.workspace.title', 'Workspaces')}
                        </Typography>
                        <RadioGroup
                            value={workspaceModeRequested ?? 'not_requested'}
                            onChange={(event) => setWorkspaceModeRequested(event.target.value === 'enabled' ? 'enabled' : 'not_requested')}
                        >
                            <FormControlLabel
                                value='not_requested'
                                control={<Radio />}
                                label={t('connectors.diffDialog.workspace.withoutWorkspaces', 'Do not create workspaces')}
                                disabled={isSyncing}
                            />
                            <FormControlLabel
                                value='enabled'
                                control={<Radio />}
                                label={t('connectors.diffDialog.workspace.withWorkspaces', 'Create application workspaces')}
                                disabled={isSyncing}
                            />
                        </RadioGroup>
                    </FormControl>
                ) : null}
                {workspaceRequiresAcknowledgement ? (
                    <FormControlLabel
                        sx={{ mt: 1 }}
                        control={
                            <Checkbox
                                checked={workspaceAcknowledged}
                                onChange={(event) => setWorkspaceAcknowledged(event.target.checked)}
                                disabled={isSyncing}
                            />
                        }
                        label={t(
                            'connectors.diffDialog.workspace.acknowledge',
                            'I understand that workspaces cannot be turned off after they are enabled for this application.'
                        )}
                    />
                ) : null}
            </Box>
        ) : null

    const getCanonicalCodenameText = (value: unknown) => getPrimaryLocalizedText(value) || resolveSchemaDisplayText(value, uiLocale, false)
    const getDisplayCodenameText = (value: unknown) =>
        resolveSchemaDisplayText(value, uiLocale, useLocalizedSchemaDiffLabels) || getCanonicalCodenameText(value)
    const getEntityMetricLabel = (metric: { key: string; count: number }): string => {
        const fallbackLabels: Record<string, string> = {
            fields: '{{count}} fields',
            elements: '{{count}} elements',
            constants: '{{count}} constants',
            values: '{{count}} values',
            blocks: '{{count}} blocks',
            linkedEntities: '{{count}} linked entities'
        }
        return t(`connectors.diffDialog.entityMetrics.${metric.key}`, fallbackLabels[metric.key] ?? '{{count}} items', {
            count: metric.count
        })
    }
    const getEntityMetricsSummary = (entity: PreviewEntity, fieldsCount: number): string => {
        const rawMetrics = Array.isArray(entity.metrics) ? entity.metrics : []
        const metrics =
            rawMetrics.length > 0
                ? rawMetrics
                : fieldsCount > 0 || (entity.recordsCount ?? 0) > 0
                ? [
                      { key: 'fields', count: fieldsCount },
                      { key: 'elements', count: entity.recordsCount ?? 0 }
                  ]
                : []
        return metrics.map(getEntityMetricLabel).join(', ')
    }

    const renderEntityGroupsPreview = (groups: PreviewEntityGroup[]) => (
        <Box sx={{ mb: 2 }}>
            <Typography variant='subtitle1' sx={{ fontWeight: 600, mb: 1, color: 'success.main' }}>
                {t('connectors.diffDialog.entitiesWillBeCreated', 'Entities to be created')}
            </Typography>

            {groups.map((group) => {
                const typeName =
                    resolveSchemaDisplayText(group.typeName, uiLocale, useLocalizedSchemaDiffLabels) ||
                    resolveSchemaDisplayText(group.typeCodename, uiLocale, useLocalizedSchemaDiffLabels) ||
                    group.kindKey
                const typeCodename = getDisplayCodenameText(group.typeCodename) || group.kindKey

                return (
                    <Box key={group.kindKey} sx={{ mb: 2 }}>
                        <Typography variant='subtitle2' sx={{ mb: 1 }}>
                            {typeName}
                            <Typography
                                component='span'
                                variant='body2'
                                sx={{
                                    color: 'text.secondary',
                                    ml: 1
                                }}
                            >
                                {typeCodename}
                            </Typography>
                        </Typography>

                        {group.entities.map((entity) => {
                            const rawFields = (entity.fields ?? []) as PreviewEntityField[]
                            const fields = rawFields.map((field) => ({
                                ...field,
                                codename: getCanonicalCodenameText(field.codename),
                                displayCodename: getDisplayCodenameText(field.codename)
                            })) as PreviewTableField[]
                            const fieldsById = new Map(fields.map((field) => [field.id, field]))
                            const preview = (entity.recordsPreview ?? [])
                                .slice()
                                .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id))
                            const entityName =
                                resolveSchemaDisplayText(entity.name, uiLocale, useLocalizedSchemaDiffLabels) ||
                                resolveSchemaDisplayText(entity.codename, uiLocale, useLocalizedSchemaDiffLabels) ||
                                entity.id
                            const entityCodename = getDisplayCodenameText(entity.codename)
                            const metricsSummary = getEntityMetricsSummary(entity, fields.length)
                            const metrics = Array.isArray(entity.metrics) ? entity.metrics : []

                            return (
                                <Accordion
                                    key={entity.id}
                                    disableGutters
                                    elevation={0}
                                    sx={{ border: '1px solid', borderColor: 'divider', mb: 1 }}
                                >
                                    <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                                        <Box sx={{ minWidth: 0 }}>
                                            <Typography variant='subtitle2'>{entityName}</Typography>
                                            <Typography
                                                variant='body2'
                                                sx={{
                                                    color: 'text.secondary',
                                                    fontFamily: 'monospace'
                                                }}
                                            >
                                                {entityCodename}
                                            </Typography>
                                        </Box>
                                        {metricsSummary ? (
                                            <Typography
                                                variant='body2'
                                                sx={{
                                                    color: 'text.secondary',
                                                    ml: 2,
                                                    alignSelf: 'center'
                                                }}
                                            >
                                                {metricsSummary}
                                            </Typography>
                                        ) : null}
                                    </AccordionSummary>
                                    <AccordionDetails>
                                        {fields.length > 0 ? (
                                            <>
                                                <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                    {t('connectors.diffDialog.fields', 'Fields')}
                                                </Typography>
                                                <Table size='small'>
                                                    <TableHead>
                                                        <TableRow>
                                                            <TableCell>{t('connectors.diffDialog.columns.name', 'Name')}</TableCell>
                                                            <TableCell>{t('connectors.diffDialog.columns.type', 'Type')}</TableCell>
                                                            <TableCell>{t('connectors.diffDialog.columns.required', 'Required')}</TableCell>
                                                        </TableRow>
                                                    </TableHead>
                                                    <TableBody>
                                                        {rawFields.map((rawField, index) => {
                                                            const field = fields[index]
                                                            const label =
                                                                resolveSchemaDisplayText(
                                                                    rawField.name,
                                                                    uiLocale,
                                                                    useLocalizedSchemaDiffLabels
                                                                ) ||
                                                                field.displayCodename ||
                                                                field.codename
                                                            return (
                                                                <TableRow key={field.id}>
                                                                    <TableCell>
                                                                        <Typography variant='body2'>{label}</Typography>
                                                                        <Typography
                                                                            variant='caption'
                                                                            sx={{
                                                                                color: 'text.secondary',
                                                                                fontFamily: 'monospace'
                                                                            }}
                                                                        >
                                                                            {field.displayCodename || field.codename}
                                                                        </Typography>
                                                                    </TableCell>
                                                                    <TableCell>{formatDataType(field.dataType)}</TableCell>
                                                                    <TableCell>
                                                                        {field.isRequired ? t('common.yes', 'Yes') : t('common.no', 'No')}
                                                                    </TableCell>
                                                                </TableRow>
                                                            )
                                                        })}
                                                    </TableBody>
                                                </Table>
                                            </>
                                        ) : metrics.length > 0 ? (
                                            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                                                {metrics.map((metric) => (
                                                    <Typography
                                                        key={metric.key}
                                                        variant='body2'
                                                        sx={{
                                                            color: 'text.secondary'
                                                        }}
                                                    >
                                                        {getEntityMetricLabel(metric)}
                                                    </Typography>
                                                ))}
                                            </Box>
                                        ) : (
                                            <Typography
                                                variant='body2'
                                                sx={{
                                                    color: 'text.secondary'
                                                }}
                                            >
                                                {t('connectors.diffDialog.noConfiguredPreview', 'No additional preview details')}
                                            </Typography>
                                        )}

                                        {preview.length > 0 && fields.length > 0 && (
                                            <Box sx={{ mt: 2 }}>
                                                <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                    {t('connectors.diffDialog.records', 'Predefined elements')}
                                                </Typography>
                                                <Table size='small'>
                                                    <TableHead>
                                                        <TableRow>
                                                            {rawFields.map((rawField, index) => {
                                                                const field = fields[index]
                                                                const label =
                                                                    resolveSchemaDisplayText(
                                                                        rawField.name,
                                                                        uiLocale,
                                                                        useLocalizedSchemaDiffLabels
                                                                    ) ||
                                                                    field.displayCodename ||
                                                                    field.codename
                                                                return <TableCell key={field.id}>{label}</TableCell>
                                                            })}
                                                        </TableRow>
                                                    </TableHead>
                                                    <TableBody>
                                                        {preview.map((row) => (
                                                            <TableRow key={row.id}>
                                                                {fields.map((field) => {
                                                                    const display = resolvePreviewChildFieldValue(
                                                                        row.data,
                                                                        field,
                                                                        fieldsById,
                                                                        uiLocale,
                                                                        useLocalizedSchemaDiffLabels,
                                                                        t
                                                                    )
                                                                    return <TableCell key={field.id}>{display}</TableCell>
                                                                })}
                                                            </TableRow>
                                                        ))}
                                                    </TableBody>
                                                </Table>
                                            </Box>
                                        )}
                                    </AccordionDetails>
                                </Accordion>
                            )
                        })}
                    </Box>
                )
            })}
        </Box>
    )

    const diffErrorCode = (diffError as { response?: { data?: { code?: string; error?: string } } } | null)?.response?.data
    const resolvedDiffErrorCode = diffErrorCode?.code ?? diffErrorCode?.error
    const diffErrorMessage =
        resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_SOURCE_REQUIRED'
            ? t('connectors.diffDialog.sourceRequired', 'Link at least one published metahub before synchronizing this application.')
            : resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE'
            ? t(
                  'connectors.diffDialog.sourceUnavailable',
                  'A linked publication is no longer available to your account. Ask its owner to restore access or remove the source.'
              )
            : resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_COMPOSITION_INVALID'
            ? t(
                  'connectors.diffDialog.sourceCompositionInvalid',
                  'The linked publications cannot be combined safely. Resolve the source conflicts and refresh the preview.'
              )
            : resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_SOURCE_GRAPH_INVALID' ||
              resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_SOURCE_GRAPH_STALE'
            ? t(
                  'connectors.diffDialog.sourceCompositionInvalid',
                  'The linked publications cannot be combined safely. Resolve the source conflicts and refresh the preview.'
              )
            : resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_SCHEMA_OPTIONS_CONFLICT'
            ? t(
                  'connectors.diffDialog.sourceSchemaOptionsConflict',
                  'The linked sources request different workspace settings. Align their settings and refresh the preview.'
              )
            : resolvedDiffErrorCode === 'APPLICATION_PUBLICATION_SOURCE_LIMIT_EXCEEDED'
            ? t(
                  'connectors.diffDialog.sourceLimitExceeded',
                  'This application has too many linked publications to preview. Remove a source and refresh the preview.'
              )
            : t('errors.connectionFailed', 'Failed to load schema changes')

    return (
        <Dialog open={open} onClose={onClose} maxWidth='md' fullWidth aria-labelledby='connector-diff-dialog-title'>
            <DialogTitle id='connector-diff-dialog-title' component='div'>
                {t('connectors.diffDialog.title', 'Schema Changes')}
                {connectorName && (
                    <Typography
                        component='div'
                        variant='subtitle2'
                        sx={{
                            color: 'text.secondary'
                        }}
                    >
                        {connectorName}
                    </Typography>
                )}
            </DialogTitle>
            <DialogContent dividers>
                {isDiffPending ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                        <CircularProgress />
                    </Box>
                ) : diffError ? (
                    <Alert severity='error'>{diffErrorMessage}</Alert>
                ) : needsCreate ? (
                    <Box>
                        {workspaceModeSection}
                        {/* Schema creation header */}
                        <Box sx={{ textAlign: 'center', py: 2, mb: 2 }}>
                            <AddCircleOutlineIcon sx={{ fontSize: 48, color: 'primary.main', mb: 1 }} />
                            <Typography variant='h6'>{t('connectors.diffDialog.schemaWillBeCreated', 'Schema will be created')}</Typography>
                            <Typography
                                variant='body2'
                                sx={{
                                    color: 'text.secondary'
                                }}
                            >
                                {formatSummary(diffData?.diff?.summaryKey, diffData?.diff?.summaryParams, diffData?.diff?.summary) ||
                                    t(
                                        'connectors.diffDialog.schemaNotExists',
                                        'Schema does not exist yet. It will be created on first sync.'
                                    )}
                            </Typography>
                        </Box>

                        {/* Show what will be created (expandable details) */}
                        {hasCreateEntityGroupDetails ? (
                            renderEntityGroupsPreview(createEntityGroups)
                        ) : createTables.length > 0 ? (
                            <Box sx={{ mb: 2 }}>
                                <Typography variant='subtitle1' sx={{ fontWeight: 600, mb: 1, color: 'success.main' }}>
                                    {t('connectors.diffDialog.entitiesWillBeCreated', 'Entities to be created')}
                                </Typography>

                                {createTables.map((table) => {
                                    const fields = (table.fields ?? []) as PreviewTableField[]
                                    const fieldsById = new Map(fields.map((field) => [field.id, field]))
                                    const preview = (table.recordsPreview ?? [])
                                        .slice()
                                        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id))

                                    return (
                                        <Accordion
                                            key={table.id}
                                            disableGutters
                                            elevation={0}
                                            sx={{ border: '1px solid', borderColor: 'divider', mb: 1 }}
                                        >
                                            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                                                <Typography variant='subtitle2' sx={{ fontFamily: 'monospace' }}>
                                                    {table.codename}
                                                </Typography>
                                                <Typography
                                                    variant='body2'
                                                    sx={{
                                                        color: 'text.secondary',
                                                        ml: 2
                                                    }}
                                                >
                                                    {t('connectors.diffDialog.tableMeta', '{{fields}}, {{elements}}', {
                                                        fields: t('connectors.diffDialog.fieldsCount', '{{count}} fields', {
                                                            count: fields.length
                                                        }),
                                                        elements: t('connectors.diffDialog.elementsCount', '{{count}} elements', {
                                                            count: table.recordsCount ?? 0
                                                        })
                                                    })}
                                                </Typography>
                                            </AccordionSummary>
                                            <AccordionDetails>
                                                <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                    {t('connectors.diffDialog.fields', 'Fields')}
                                                </Typography>
                                                <Table size='small'>
                                                    <TableHead>
                                                        <TableRow>
                                                            <TableCell>{t('connectors.diffDialog.columns.codename', 'Codename')}</TableCell>
                                                            <TableCell>{t('connectors.diffDialog.columns.type', 'Type')}</TableCell>
                                                            <TableCell>{t('connectors.diffDialog.columns.required', 'Required')}</TableCell>
                                                        </TableRow>
                                                    </TableHead>
                                                    <TableBody>
                                                        {fields.map((f) => (
                                                            <TableRow key={f.id}>
                                                                <TableCell sx={{ fontFamily: 'monospace' }}>{f.codename}</TableCell>
                                                                <TableCell>{formatDataType(f.dataType)}</TableCell>
                                                                <TableCell>
                                                                    {f.isRequired ? t('common.yes', 'Yes') : t('common.no', 'No')}
                                                                </TableCell>
                                                            </TableRow>
                                                        ))}
                                                    </TableBody>
                                                </Table>

                                                {preview.length > 0 && (
                                                    <Box sx={{ mt: 2 }}>
                                                        <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                            {t('connectors.diffDialog.records', 'Predefined elements')}
                                                        </Typography>
                                                        <Table size='small'>
                                                            <TableHead>
                                                                <TableRow>
                                                                    {fields.map((f) => (
                                                                        <TableCell key={f.id} sx={{ fontFamily: 'monospace' }}>
                                                                            {f.codename}
                                                                        </TableCell>
                                                                    ))}
                                                                </TableRow>
                                                            </TableHead>
                                                            <TableBody>
                                                                {preview.map((row) => (
                                                                    <TableRow key={row.id}>
                                                                        {fields.map((f) => {
                                                                            const display = resolvePreviewChildFieldValue(
                                                                                row.data,
                                                                                f,
                                                                                fieldsById,
                                                                                uiLocale,
                                                                                useLocalizedSchemaDiffLabels,
                                                                                t
                                                                            )
                                                                            return <TableCell key={f.id}>{display}</TableCell>
                                                                        })}
                                                                    </TableRow>
                                                                ))}
                                                            </TableBody>
                                                        </Table>
                                                    </Box>
                                                )}
                                            </AccordionDetails>
                                        </Accordion>
                                    )
                                })}
                            </Box>
                        ) : hasAdditiveChanges ? (
                            <Box sx={{ mb: 2 }}>
                                <Typography variant='subtitle1' sx={{ fontWeight: 600, mb: 1, color: 'success.main' }}>
                                    {t('connectors.diffDialog.entitiesWillBeCreated', 'Entities to be created')}
                                </Typography>
                                <List dense>
                                    {(additiveStructured.length > 0
                                        ? additiveStructured
                                        : (diffData?.diff?.additive ?? []).map((change) => ({
                                              type: 'RAW',
                                              description: change
                                          }))
                                    ).map((change, index) => (
                                        <ListItem key={`additive-${index}`}>
                                            <ListItemIcon sx={{ minWidth: 36 }}>
                                                <AddCircleOutlineIcon color='success' />
                                            </ListItemIcon>
                                            <ListItemText
                                                primary={formatStructuredChange(change)}
                                                slotProps={{
                                                    primary: {
                                                        sx:
                                                            change.type === 'UI_LAYOUT_UPDATE' ||
                                                            change.type === 'UI_LAYOUTS_UPDATE' ||
                                                            change.type === 'SYSTEM_METADATA_UPDATE'
                                                                ? { fontSize: 13 }
                                                                : { fontFamily: 'monospace', fontSize: 13 }
                                                    }
                                                }}
                                            />
                                        </ListItem>
                                    ))}
                                </List>
                            </Box>
                        ) : null}
                    </Box>
                ) : !hasChanges ? (
                    <Box>
                        {workspaceModeSection}
                        <Box sx={{ textAlign: 'center', py: 4 }}>
                            <CheckCircleOutlineIcon sx={{ fontSize: 64, color: 'success.main', mb: 2 }} />
                            <Typography variant='h6'>{t('connectors.diffDialog.noChanges', 'No changes detected')}</Typography>
                            <Typography
                                variant='body2'
                                sx={{
                                    color: 'text.secondary'
                                }}
                            >
                                {t('connectors.diffDialog.schemaUpToDate', 'Schema matches current configuration')}
                            </Typography>
                        </Box>
                    </Box>
                ) : (
                    <Box>
                        {workspaceModeSection}
                        {/* Summary */}
                        {(diffData?.diff?.summaryKey || diffData?.diff?.summary) && (
                            <Alert severity='info' sx={{ mb: 2 }}>
                                {formatSummary(diffData?.diff?.summaryKey, diffData?.diff?.summaryParams, diffData?.diff?.summary)}
                            </Alert>
                        )}

                        {syncErrorMessage && (
                            <Alert severity='warning' sx={{ mb: 2 }}>
                                {syncErrorMessage}
                            </Alert>
                        )}

                        {hasLayoutChanges && (
                            <Alert
                                severity={hasUnresolvedRequiredLayoutChanges || hasBlockedCopyResolution ? 'warning' : 'info'}
                                sx={{ mb: 2 }}
                            >
                                <Box sx={{ display: 'grid', gap: 2 }}>
                                    <Box>
                                        <Typography variant='body2' sx={{ fontWeight: 600, mb: 0.5 }}>
                                            {t(
                                                'connectors.diffDialog.layoutConflictWarning',
                                                'Layout changes may conflict with application-side customizations. Choose how metahub layout updates should be handled during sync.'
                                            )}
                                        </Typography>
                                        <Typography
                                            variant='body2'
                                            sx={{
                                                color: 'text.secondary'
                                            }}
                                        >
                                            {hasBlockedCopyResolution
                                                ? t(
                                                      'connectors.diffDialog.layoutResolution.copyAsApplicationUnavailable',
                                                      'This layout contains a widget with Entity-backed content that cannot become application-owned content. Keep the application layout or skip this source update.'
                                                  )
                                                : hasUnresolvedRequiredLayoutChanges
                                                ? t(
                                                      'connectors.diffDialog.layoutResolution.required',
                                                      'Choose a bulk policy or set explicit per-layout resolutions before sync is enabled.'
                                                  )
                                                : t(
                                                      'connectors.diffDialog.layoutResolution.ready',
                                                      'The current layout conflict policy is complete. Review optional overrides before syncing if needed.'
                                                  )}
                                        </Typography>
                                    </Box>

                                    {requiredLayoutChanges.length > 0 && (
                                        <FormControl size='small' sx={{ maxWidth: 520 }}>
                                            <InputLabel id='connector-layout-resolution-bulk-label'>
                                                {t('connectors.diffDialog.layoutResolution.label', 'Layout update policy')}
                                            </InputLabel>
                                            <Select
                                                id='connector-layout-resolution-bulk'
                                                labelId='connector-layout-resolution-bulk-label'
                                                label={t('connectors.diffDialog.layoutResolution.label', 'Layout update policy')}
                                                value={bulkLayoutResolution}
                                                inputProps={{ 'data-testid': 'connector-layout-resolution-bulk' }}
                                                SelectDisplayProps={{ 'data-testid': 'connector-layout-resolution-bulk-trigger' }}
                                                onChange={(event) =>
                                                    setBulkLayoutResolution(event.target.value as ApplicationLayoutSyncResolution | '')
                                                }
                                            >
                                                <MenuItem value=''>
                                                    {t(
                                                        'connectors.diffDialog.layoutResolution.choosePolicy',
                                                        'Choose a bulk policy for required layout conflicts'
                                                    )}
                                                </MenuItem>
                                                {bulkLayoutResolutionOptions.map((resolution) => (
                                                    <MenuItem key={resolution} value={resolution}>
                                                        {formatLayoutResolution(resolution)}
                                                    </MenuItem>
                                                ))}
                                            </Select>
                                        </FormControl>
                                    )}

                                    <Box sx={{ display: 'grid', gap: 1.5 }}>
                                        {Object.entries(groupedLayoutChanges).map(([scope, changes]) => (
                                            <Box
                                                key={scope}
                                                sx={{
                                                    border: '1px solid',
                                                    borderColor: 'divider',
                                                    borderRadius: 1.5,
                                                    p: 1.5,
                                                    backgroundColor: 'background.paper'
                                                }}
                                            >
                                                <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                    {t('connectors.diffDialog.layoutScope', 'Layout scope: {{scope}}', {
                                                        scope: getLayoutScopeLabel(scope)
                                                    })}
                                                </Typography>
                                                <Box sx={{ display: 'grid', gap: 1.5 }}>
                                                    {changes.map((change, index) => {
                                                        const sourceLayoutId = change.sourceLayoutId ?? ''
                                                        const selectedResolution = layoutOverrides[sourceLayoutId] ?? ''
                                                        const requiresResolution = requiresExplicitLayoutResolution(change)
                                                        return (
                                                            <Box
                                                                key={`${scope}-${sourceLayoutId || index}`}
                                                                sx={{
                                                                    border: '1px solid',
                                                                    borderColor: 'divider',
                                                                    borderRadius: 1,
                                                                    p: 1.25
                                                                }}
                                                            >
                                                                <Typography variant='body2' sx={{ fontWeight: 600 }}>
                                                                    {getLayoutChangeTitle(change)}
                                                                </Typography>
                                                                <Typography
                                                                    variant='caption'
                                                                    sx={{
                                                                        color: 'text.secondary',
                                                                        display: 'block',
                                                                        mb: 0.75
                                                                    }}
                                                                >
                                                                    {formatLayoutChangeType(change)}
                                                                </Typography>
                                                                {change.message && (
                                                                    <Typography variant='body2' sx={{ mb: 1 }}>
                                                                        {change.message}
                                                                    </Typography>
                                                                )}
                                                                {change.copyAsApplicationUnavailable === true && (
                                                                    <Typography variant='body2' sx={{ color: 'warning.main', mb: 1 }}>
                                                                        {t(
                                                                            'connectors.diffDialog.layoutResolution.copyAsApplicationUnavailable',
                                                                            'This layout contains a widget with Entity-backed content that cannot become application-owned content. Keep the application layout or skip this source update.'
                                                                        )}
                                                                    </Typography>
                                                                )}
                                                                {sourceLayoutId && (
                                                                    <FormControl size='small' sx={{ minWidth: 320, maxWidth: 520 }}>
                                                                        <InputLabel
                                                                            id={`connector-layout-resolution-${sourceLayoutId}-label`}
                                                                        >
                                                                            {t(
                                                                                'connectors.diffDialog.layoutResolution.perLayoutLabel',
                                                                                'Resolution for this layout'
                                                                            )}
                                                                        </InputLabel>
                                                                        <Select
                                                                            id={`connector-layout-resolution-${sourceLayoutId}`}
                                                                            labelId={`connector-layout-resolution-${sourceLayoutId}-label`}
                                                                            label={t(
                                                                                'connectors.diffDialog.layoutResolution.perLayoutLabel',
                                                                                'Resolution for this layout'
                                                                            )}
                                                                            value={selectedResolution}
                                                                            inputProps={{
                                                                                'data-testid': `connector-layout-resolution-${sourceLayoutId}`
                                                                            }}
                                                                            SelectDisplayProps={{
                                                                                'data-testid': `connector-layout-resolution-${sourceLayoutId}-trigger`
                                                                            }}
                                                                            onChange={(event) => {
                                                                                const nextValue = event.target.value as
                                                                                    | ApplicationLayoutSyncResolution
                                                                                    | ''
                                                                                setLayoutOverrides((current) => {
                                                                                    const next = { ...current }
                                                                                    if (!nextValue) {
                                                                                        delete next[sourceLayoutId]
                                                                                        return next
                                                                                    }
                                                                                    next[sourceLayoutId] = nextValue
                                                                                    return next
                                                                                })
                                                                            }}
                                                                        >
                                                                            <MenuItem value=''>
                                                                                {requiresResolution
                                                                                    ? t(
                                                                                          'connectors.diffDialog.layoutResolution.useBulkPolicy',
                                                                                          'Use the selected bulk policy'
                                                                                      )
                                                                                    : t(
                                                                                          'connectors.diffDialog.layoutResolution.noOverride',
                                                                                          'No per-layout override'
                                                                                      )}
                                                                            </MenuItem>
                                                                            {ITEM_LAYOUT_RESOLUTION_OPTIONS.filter(
                                                                                (resolution) =>
                                                                                    !(
                                                                                        resolution === 'copy_source_as_application' &&
                                                                                        change.copyAsApplicationUnavailable === true
                                                                                    )
                                                                            ).map((resolution) => (
                                                                                <MenuItem key={resolution} value={resolution}>
                                                                                    {formatLayoutResolution(resolution)}
                                                                                </MenuItem>
                                                                            ))}
                                                                        </Select>
                                                                    </FormControl>
                                                                )}
                                                            </Box>
                                                        )
                                                    })}
                                                </Box>
                                            </Box>
                                        ))}
                                    </Box>
                                </Box>
                            </Alert>
                        )}

                        {/* Additive Changes */}
                        {hasAdditiveChanges && (
                            <Box sx={{ mb: 3 }}>
                                <Typography variant='subtitle1' sx={{ fontWeight: 600, mb: 1, color: 'success.main' }}>
                                    {t('connectors.diffDialog.additiveChanges', 'Safe Changes (will be applied)')}
                                </Typography>
                                {createTables.length > 0 && (
                                    <Box sx={{ mb: 2 }}>
                                        {createTables.map((table) => {
                                            const fields = (table.fields ?? []) as PreviewTableField[]
                                            const fieldsById = new Map(fields.map((field) => [field.id, field]))
                                            const preview = (table.recordsPreview ?? [])
                                                .slice()
                                                .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id))

                                            return (
                                                <Accordion
                                                    key={table.id}
                                                    disableGutters
                                                    elevation={0}
                                                    sx={{ border: '1px solid', borderColor: 'divider', mb: 1 }}
                                                >
                                                    <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                                                        <Typography variant='subtitle2' sx={{ fontFamily: 'monospace' }}>
                                                            {table.codename}
                                                        </Typography>
                                                        <Typography
                                                            variant='body2'
                                                            sx={{
                                                                color: 'text.secondary',
                                                                ml: 2
                                                            }}
                                                        >
                                                            {t('connectors.diffDialog.tableMeta', '{{fields}}, {{elements}}', {
                                                                fields: t('connectors.diffDialog.fieldsCount', '{{count}} fields', {
                                                                    count: fields.length
                                                                }),
                                                                elements: t('connectors.diffDialog.elementsCount', '{{count}} elements', {
                                                                    count: table.recordsCount ?? 0
                                                                })
                                                            })}
                                                        </Typography>
                                                    </AccordionSummary>
                                                    <AccordionDetails>
                                                        <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                            {t('connectors.diffDialog.fields', 'Fields')}
                                                        </Typography>
                                                        <Table size='small'>
                                                            <TableHead>
                                                                <TableRow>
                                                                    <TableCell>
                                                                        {t('connectors.diffDialog.columns.codename', 'Codename')}
                                                                    </TableCell>
                                                                    <TableCell>{t('connectors.diffDialog.columns.type', 'Type')}</TableCell>
                                                                    <TableCell>
                                                                        {t('connectors.diffDialog.columns.required', 'Required')}
                                                                    </TableCell>
                                                                </TableRow>
                                                            </TableHead>
                                                            <TableBody>
                                                                {fields.map((f) => (
                                                                    <TableRow key={f.id}>
                                                                        <TableCell sx={{ fontFamily: 'monospace' }}>{f.codename}</TableCell>
                                                                        <TableCell>{formatDataType(f.dataType)}</TableCell>
                                                                        <TableCell>
                                                                            {f.isRequired ? t('common.yes', 'Yes') : t('common.no', 'No')}
                                                                        </TableCell>
                                                                    </TableRow>
                                                                ))}
                                                            </TableBody>
                                                        </Table>

                                                        {preview.length > 0 && (
                                                            <Box sx={{ mt: 2 }}>
                                                                <Typography variant='subtitle2' sx={{ mb: 1 }}>
                                                                    {t('connectors.diffDialog.records', 'Predefined elements')}
                                                                </Typography>
                                                                <Table size='small'>
                                                                    <TableHead>
                                                                        <TableRow>
                                                                            {fields.map((f) => (
                                                                                <TableCell key={f.id} sx={{ fontFamily: 'monospace' }}>
                                                                                    {f.codename}
                                                                                </TableCell>
                                                                            ))}
                                                                        </TableRow>
                                                                    </TableHead>
                                                                    <TableBody>
                                                                        {preview.map((row) => (
                                                                            <TableRow key={row.id}>
                                                                                {fields.map((f) => {
                                                                                    const display = resolvePreviewChildFieldValue(
                                                                                        row.data,
                                                                                        f,
                                                                                        fieldsById,
                                                                                        uiLocale,
                                                                                        useLocalizedSchemaDiffLabels,
                                                                                        t
                                                                                    )
                                                                                    return <TableCell key={f.id}>{display}</TableCell>
                                                                                })}
                                                                            </TableRow>
                                                                        ))}
                                                                    </TableBody>
                                                                </Table>
                                                            </Box>
                                                        )}
                                                    </AccordionDetails>
                                                </Accordion>
                                            )
                                        })}
                                    </Box>
                                )}
                                <List dense>
                                    {(additiveStructured.length > 0
                                        ? additiveStructured
                                        : (diffData?.diff?.additive ?? []).map((change) => ({
                                              type: 'RAW',
                                              description: change
                                          }))
                                    )
                                        .filter((change) => String(change.type).toUpperCase() !== 'ADD_TABLE')
                                        .map((change, index) => (
                                            <ListItem key={`additive-${index}`}>
                                                <ListItemIcon sx={{ minWidth: 36 }}>
                                                    <AddCircleOutlineIcon color='success' />
                                                </ListItemIcon>
                                                <ListItemText
                                                    primary={formatStructuredChange(change)}
                                                    slotProps={{
                                                        primary: {
                                                            sx:
                                                                change.type === 'UI_LAYOUT_UPDATE' ||
                                                                change.type === 'UI_LAYOUTS_UPDATE' ||
                                                                change.type === 'SYSTEM_METADATA_UPDATE'
                                                                    ? { fontSize: 13 }
                                                                    : { fontFamily: 'monospace', fontSize: 13 }
                                                        }
                                                    }}
                                                />
                                            </ListItem>
                                        ))}
                                </List>
                            </Box>
                        )}

                        {/* Destructive Changes */}
                        {hasDestructiveChanges && (
                            <Box>
                                <Divider sx={{ my: 2 }} />
                                <Alert severity='warning' sx={{ mb: 2 }}>
                                    {t(
                                        'connectors.diffDialog.destructiveWarning',
                                        'These changes will delete data. Review carefully before confirming.'
                                    )}
                                </Alert>
                                <Typography variant='subtitle1' sx={{ fontWeight: 600, mb: 1, color: 'error.main' }}>
                                    {t('connectors.diffDialog.destructiveChanges', 'Destructive Changes (require confirmation)')}
                                </Typography>
                                <List dense>
                                    {(destructiveStructured.length > 0
                                        ? destructiveStructured
                                        : (diffData?.diff?.destructive ?? []).map((change) => ({
                                              type: 'RAW',
                                              description: change
                                          }))
                                    ).map((change, index) => (
                                        <ListItem key={`destructive-${index}`}>
                                            <ListItemIcon sx={{ minWidth: 36 }}>
                                                <RemoveCircleOutlineIcon color='error' />
                                            </ListItemIcon>
                                            <ListItemText
                                                primary={formatStructuredChange(change)}
                                                slotProps={{ primary: { sx: { fontFamily: 'monospace', fontSize: 13 } } }}
                                            />
                                        </ListItem>
                                    ))}
                                </List>
                            </Box>
                        )}
                    </Box>
                )}
            </DialogContent>
            <DialogActions sx={{ px: 3, py: 2 }}>
                <Button onClick={onClose} disabled={isSyncing}>
                    {t('common.cancel', 'Cancel')}
                </Button>
                {hasChanges && !hasDestructiveChanges && (
                    <Button
                        variant='contained'
                        color='primary'
                        onClick={() => handleSync(false)}
                        disabled={
                            isSyncing ||
                            isDiffLoading ||
                            hasUnresolvedRequiredLayoutChanges ||
                            hasBlockedCopyResolution ||
                            workspaceSyncDisabled
                        }
                        startIcon={isSyncing ? <CircularProgress size={16} /> : null}
                    >
                        {isSyncing
                            ? t('common.loading', 'Loading...')
                            : needsCreate
                            ? t('connectors.diffDialog.createSchema', 'Create Schema')
                            : t('connectors.diffDialog.confirmSync', 'Apply Changes')}
                    </Button>
                )}
                {hasDestructiveChanges && (
                    <>
                        {hasAdditiveChanges && (
                            <Button
                                variant='outlined'
                                color='primary'
                                onClick={() => handleSync(false)}
                                disabled={
                                    isSyncing ||
                                    isDiffLoading ||
                                    hasUnresolvedRequiredLayoutChanges ||
                                    hasBlockedCopyResolution ||
                                    workspaceSyncDisabled
                                }
                            >
                                {t('connectors.diffDialog.applySafeChanges', 'Apply Safe Changes Only')}
                            </Button>
                        )}
                        <Button
                            variant='contained'
                            color='error'
                            onClick={() => handleSync(true)}
                            disabled={
                                isSyncing ||
                                isDiffLoading ||
                                hasUnresolvedRequiredLayoutChanges ||
                                hasBlockedCopyResolution ||
                                workspaceSyncDisabled
                            }
                            startIcon={isSyncing ? <CircularProgress size={16} color='inherit' /> : null}
                        >
                            {isSyncing
                                ? t('common.loading', 'Loading...')
                                : t('connectors.diffDialog.confirmDestructive', 'Apply Including Destructive')}
                        </Button>
                    </>
                )}
            </DialogActions>
        </Dialog>
    )
}

export default ConnectorDiffDialog
