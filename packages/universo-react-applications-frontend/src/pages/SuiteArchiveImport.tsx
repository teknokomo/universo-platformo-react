import { useMemo, useState, type ChangeEvent } from 'react'
import {
    Alert,
    Box,
    Button,
    Checkbox,
    CircularProgress,
    Divider,
    FormControlLabel,
    List,
    ListItem,
    ListItemText,
    MenuItem,
    Stack,
    TextField,
    Typography
} from '@mui/material'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'
import { useTranslation } from 'react-i18next'
import { resolveLocalizedContent } from '@universo-react/utils'
import { StandardDialog } from '@universo-react/template-mui/components/dialogs'
import { TemplateMainCard as MainCard, ViewHeaderMUI as ViewHeader, PAGE_CONTENT_GUTTER_MX } from '@universo-react/template-mui'
import {
    applySuiteArchive,
    getSuiteArchiveBlockerTranslationKey,
    getSuiteArchiveImportErrorTranslationKey,
    inspectSuiteArchive,
    isSuiteArchivePreviewReadyToApply,
    previewSuiteArchive,
    type SuiteArchiveApplyResult,
    type SuiteArchiveInspection,
    type SuiteArchivePreview
} from '../api/suiteArchiveImport'

type ImportProgress = 'inspect' | 'preview' | 'apply' | null

const UUID_PATTERN = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu
const UUID_ONLY_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu
const MAX_VISIBLE_FILES = 100
type DataTransferCountLabel = 'applicationManifests' | 'datasets' | 'dataFiles' | 'records'

const safeArchivePath = (path: string, hiddenReference: string): string => {
    const safePath = path.replace(UUID_PATTERN, hiddenReference)
    return safePath.length > 240 ? `${safePath.slice(0, 237)}…` : safePath
}

const getFileKindTranslationKey = (kind: string): string => {
    const normalized = kind.toLowerCase()
    if (normalized.includes('metahub')) return 'suiteArchiveImport.inventory.fileKinds.metahub'
    if (normalized.includes('application')) return 'suiteArchiveImport.inventory.fileKinds.application'
    if (normalized.includes('asset') || normalized.includes('media')) return 'suiteArchiveImport.inventory.fileKinds.asset'
    return 'suiteArchiveImport.inventory.fileKinds.other'
}

const getDataTransferCategoryTranslationKey = (category: string): string =>
    category === 'seed' || category === 'selected-runtime'
        ? `suiteArchiveImport.dataTransfer.categories.${category}`
        : 'suiteArchiveImport.dataTransfer.categories.other'

const getDataTransferScopeTranslationKey = (scope: string): string => {
    switch (scope) {
        case 'import-workspace':
        case 'mapped-application':
        case 'mapped-metahub':
            return `suiteArchiveImport.dataTransfer.targetScopes.${scope}`
        default:
            return 'suiteArchiveImport.dataTransfer.targetScopes.other'
    }
}

const getDataTransferOwnerRoleTranslationKey = (role: string): string =>
    role === 'importing-principal' || role === 'target-scope-owner'
        ? `suiteArchiveImport.dataTransfer.ownerRoles.${role}`
        : 'suiteArchiveImport.dataTransfer.ownerRoles.other'

const formatFileSize = (
    size: number,
    locale: string,
    translateUnit: (unit: 'bytes' | 'kilobytes' | 'megabytes' | 'gigabytes') => string
): string => {
    if (size < 1024) return `${new Intl.NumberFormat(locale).format(size)} ${translateUnit('bytes')}`
    const units = ['kilobytes', 'megabytes', 'gigabytes'] as const
    let scaledSize = size / 1024
    let unitIndex = 0
    while (scaledSize >= 1024 && unitIndex < units.length - 1) {
        scaledSize /= 1024
        unitIndex += 1
    }
    const formattedSize = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(scaledSize)
    return `${formattedSize} ${translateUnit(units[unitIndex]!)}`
}

const SuiteArchiveImport = () => {
    const { t, i18n } = useTranslation('applications')
    const locale = (i18n.resolvedLanguage ?? i18n.language).toLowerCase().startsWith('ru') ? 'ru-RU' : 'en-US'
    const formatDataTransferCount = (label: DataTransferCountLabel, count: number): string =>
        t(`suiteArchiveImport.dataTransfer.countLabels.${label}`, { count })
    const [archiveFile, setArchiveFile] = useState<File | null>(null)
    const [archiveFileLabel, setArchiveFileLabel] = useState('')
    const [inspection, setInspection] = useState<SuiteArchiveInspection | null>(null)
    const [selectedApplicationIndex, setSelectedApplicationIndex] = useState(0)
    const [preview, setPreview] = useState<SuiteArchivePreview | null>(null)
    const [progress, setProgress] = useState<ImportProgress>(null)
    const [pageErrorKey, setPageErrorKey] = useState<string | null>(null)
    const [dialogErrorKey, setDialogErrorKey] = useState<string | null>(null)
    const [confirmationOpen, setConfirmationOpen] = useState(false)
    const [confirmDestructive, setConfirmDestructive] = useState(false)
    const [visibleFiles, setVisibleFiles] = useState(MAX_VISIBLE_FILES)
    const [importResult, setImportResult] = useState<SuiteArchiveApplyResult | null>(null)

    const isBusy = progress !== null
    const selectedApplication = inspection?.applications[selectedApplicationIndex] ?? null
    const blockerCodes = useMemo(
        () => Array.from(new Set([...(inspection?.blockerCodes ?? []), ...(preview?.blockerCodes ?? [])])),
        [inspection?.blockerCodes, preview?.blockerCodes]
    )
    const blockerMessageKeys = useMemo(() => Array.from(new Set(blockerCodes.map(getSuiteArchiveBlockerTranslationKey))), [blockerCodes])
    const canApply = isSuiteArchivePreviewReadyToApply(preview, blockerCodes)

    const clearResults = () => {
        setInspection(null)
        setSelectedApplicationIndex(0)
        setPreview(null)
        setVisibleFiles(MAX_VISIBLE_FILES)
        setImportResult(null)
        setPageErrorKey(null)
        setDialogErrorKey(null)
        setConfirmDestructive(false)
        setConfirmationOpen(false)
    }

    const handleArchiveChange = (event: ChangeEvent<HTMLInputElement>) => {
        const nextFile = event.currentTarget.files?.[0] ?? null
        event.currentTarget.value = ''
        clearResults()

        if (!nextFile) {
            setArchiveFile(null)
            setArchiveFileLabel('')
            return
        }
        if (!nextFile.name.toLowerCase().endsWith('.zip') || nextFile.size === 0) {
            setArchiveFile(null)
            setArchiveFileLabel('')
            setPageErrorKey('suiteArchiveImport.errors.invalidArchive')
            return
        }

        const fileBaseName = nextFile.name.split(/[\\/]/u).pop() ?? nextFile.name
        const hiddenReference = t('suiteArchiveImport.inventory.hiddenReference')
        setArchiveFile(nextFile)
        setArchiveFileLabel(safeArchivePath(fileBaseName, hiddenReference))
    }

    const handleInspect = async () => {
        if (!archiveFile || isBusy) return
        setPageErrorKey(null)
        setProgress('inspect')
        try {
            const result = await inspectSuiteArchive(archiveFile)
            setInspection(result)
            setSelectedApplicationIndex(0)
            setPreview(null)
            setVisibleFiles(MAX_VISIBLE_FILES)
        } catch (error) {
            setPageErrorKey(getSuiteArchiveImportErrorTranslationKey(error))
        } finally {
            setProgress(null)
        }
    }

    const handlePreview = async () => {
        if (!archiveFile || !selectedApplication || isBusy) return
        setPageErrorKey(null)
        setPreview(null)
        setProgress('preview')
        try {
            const result = await previewSuiteArchive(archiveFile, selectedApplication.sourceApplicationId)
            setPreview(result)
            setConfirmDestructive(false)
        } catch (error) {
            setPageErrorKey(getSuiteArchiveImportErrorTranslationKey(error))
        } finally {
            setProgress(null)
        }
    }

    const handleApply = async () => {
        if (!archiveFile || !selectedApplication || !preview || !canApply || isBusy) return
        setDialogErrorKey(null)
        setProgress('apply')
        try {
            const result = await applySuiteArchive(
                archiveFile,
                selectedApplication.sourceApplicationId,
                preview.previewFingerprint,
                confirmDestructive,
                preview.applications
            )
            setImportResult(result)
            setConfirmationOpen(false)
        } catch (error) {
            setDialogErrorKey(getSuiteArchiveImportErrorTranslationKey(error))
        } finally {
            setProgress(null)
        }
    }

    const applicationLabel = (application: SuiteArchiveInspection['applications'][number], index: number): string => {
        const language = (i18n.resolvedLanguage ?? i18n.language).toLowerCase().startsWith('ru') ? 'ru' : 'en'
        const displayName = resolveLocalizedContent(application.applicationDisplayName, language)
        if (displayName && !UUID_ONLY_PATTERN.test(displayName.trim())) {
            return safeArchivePath(displayName.trim(), t('suiteArchiveImport.inventory.hiddenReference'))
        }
        if (UUID_ONLY_PATTERN.test(application.applicationKey)) {
            return t('suiteArchiveImport.inventory.applicationNumber', { number: index + 1 })
        }
        return safeArchivePath(application.applicationKey, t('suiteArchiveImport.inventory.hiddenReference'))
    }

    const language = (i18n.resolvedLanguage ?? i18n.language).toLowerCase().startsWith('ru') ? 'ru' : 'en'
    const previewDisplayName = preview?.selectedApplicationDisplayName
        ? resolveLocalizedContent(preview.selectedApplicationDisplayName, language)?.trim()
        : undefined
    const selectedApplicationLabel =
        (previewDisplayName && !UUID_ONLY_PATTERN.test(previewDisplayName)
            ? safeArchivePath(previewDisplayName, t('suiteArchiveImport.inventory.hiddenReference'))
            : null) ?? (selectedApplication ? applicationLabel(selectedApplication, selectedApplicationIndex) : '')

    const visibleFileEntries = inspection?.files.slice(0, visibleFiles) ?? []
    const progressMessageKey =
        progress === 'inspect'
            ? 'suiteArchiveImport.progress.inspect'
            : progress === 'preview'
            ? 'suiteArchiveImport.progress.preview'
            : progress === 'apply'
            ? 'suiteArchiveImport.progress.apply'
            : null

    return (
        <MainCard disableHeader border={false} shadow={false} contentSX={{ px: 0, py: 0 }} disableContentPadding>
            <ViewHeader title={t('suiteArchiveImport.title')} description={t('suiteArchiveImport.description')} search={false} />
            <Box sx={{ mx: PAGE_CONTENT_GUTTER_MX, pb: 3, minWidth: 0 }}>
                <Stack spacing={2} sx={{ maxWidth: 1000, minWidth: 0, mx: 'auto' }}>
                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}>
                        <Button
                            component='label'
                            variant='outlined'
                            startIcon={<UploadFileRoundedIcon />}
                            disabled={isBusy}
                            sx={{ maxWidth: '100%', overflowWrap: 'anywhere' }}
                        >
                            {archiveFile ? t('suiteArchiveImport.replaceFile') : t('suiteArchiveImport.chooseFile')}
                            <input
                                hidden
                                type='file'
                                accept='.zip,application/zip,application/x-zip-compressed'
                                aria-label={t('suiteArchiveImport.fileInputLabel')}
                                onClick={(event) => {
                                    event.currentTarget.value = ''
                                }}
                                onChange={handleArchiveChange}
                            />
                        </Button>
                        {archiveFileLabel ? (
                            <Typography variant='body2' sx={[{ color: 'text.secondary' }, { minWidth: 0, overflowWrap: 'anywhere' }]}>
                                {t('suiteArchiveImport.selectedFile', { name: archiveFileLabel })}
                            </Typography>
                        ) : null}
                        <Button variant='contained' onClick={() => void handleInspect()} disabled={!archiveFile || isBusy}>
                            {progress === 'inspect' ? t('suiteArchiveImport.inspecting') : t('suiteArchiveImport.inspect')}
                        </Button>
                    </Stack>

                    {pageErrorKey ? (
                        <Alert severity='error' role='alert'>
                            {t(pageErrorKey)}
                        </Alert>
                    ) : null}
                    {progressMessageKey ? (
                        <Alert severity='info' role='status' aria-live='polite' icon={<CircularProgress size={18} />}>
                            {t(progressMessageKey)}
                        </Alert>
                    ) : null}

                    {inspection ? (
                        <Stack spacing={2} sx={{ minWidth: 0 }}>
                            <Box>
                                <Typography variant='h6' component='h2'>
                                    {t('suiteArchiveImport.inventory.title')}
                                </Typography>
                                <Typography variant='body2' sx={{ color: 'text.secondary' }}>
                                    {t('suiteArchiveImport.inventory.summary', {
                                        applications: inspection.applications.length,
                                        runtimeApplications: inspection.runtimeApplicationCount,
                                        configurationApplications: inspection.configurationApplicationCount,
                                        metahubs: inspection.metahubCount,
                                        files: inspection.files.length
                                    })}
                                </Typography>
                                <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                    {t('suiteArchiveImport.inventory.applicationSurfaceHelp')}
                                </Typography>
                            </Box>

                            {inspection.dataTransferSummary ? (
                                <Alert severity='info' role='status'>
                                    <Typography variant='subtitle2' component='p'>
                                        {t('suiteArchiveImport.dataTransfer.title')}
                                    </Typography>
                                    <Typography variant='body2'>
                                        {t('suiteArchiveImport.dataTransfer.inventorySummary', {
                                            applications: formatDataTransferCount(
                                                'applicationManifests',
                                                inspection.dataTransferSummary.applications
                                            ),
                                            datasets: formatDataTransferCount('datasets', inspection.dataTransferSummary.datasets),
                                            files: formatDataTransferCount('dataFiles', inspection.dataTransferSummary.files),
                                            records: formatDataTransferCount('records', inspection.dataTransferSummary.records)
                                        })}
                                    </Typography>
                                </Alert>
                            ) : null}

                            {inspection.applications.length > 0 ? (
                                <Stack spacing={1}>
                                    <Typography variant='subtitle2' component='h3'>
                                        {t('suiteArchiveImport.inventory.sourceApplication')}
                                    </Typography>
                                    {inspection.applications.length > 1 ? (
                                        <TextField
                                            select
                                            fullWidth
                                            label={t('suiteArchiveImport.inventory.sourceApplication')}
                                            value={selectedApplicationIndex}
                                            disabled={isBusy}
                                            onChange={(event) => {
                                                setSelectedApplicationIndex(Number(event.target.value))
                                                setPreview(null)
                                                setImportResult(null)
                                                setPageErrorKey(null)
                                            }}
                                        >
                                            {inspection.applications.map((application, index) => (
                                                <MenuItem key={`${index}-${application.applicationKey}`} value={index}>
                                                    {t('suiteArchiveImport.inventory.applicationOption', {
                                                        name: applicationLabel(application, index),
                                                        kind: t(`suiteArchiveImport.inventory.sourceKinds.${application.sourceKind}`)
                                                    })}
                                                </MenuItem>
                                            ))}
                                        </TextField>
                                    ) : (
                                        <Typography variant='body2'>
                                            {t('suiteArchiveImport.inventory.applicationOption', {
                                                name: applicationLabel(inspection.applications[0]!, 0),
                                                kind: t(
                                                    `suiteArchiveImport.inventory.sourceKinds.${inspection.applications[0]!.sourceKind}`
                                                )
                                            })}
                                        </Typography>
                                    )}
                                    <Typography variant='caption' sx={{ color: 'text.secondary' }}>
                                        {t('suiteArchiveImport.inventory.sourceApplicationHelp')}
                                    </Typography>
                                </Stack>
                            ) : null}

                            <Divider />
                            <Box sx={{ minWidth: 0 }}>
                                <Typography variant='subtitle2' component='h3'>
                                    {t('suiteArchiveImport.inventory.filesTitle', { count: inspection.files.length })}
                                </Typography>
                                {visibleFileEntries.length > 0 ? (
                                    <List dense disablePadding sx={{ maxHeight: 360, overflowY: 'auto', minWidth: 0 }}>
                                        {visibleFileEntries.map((file, index) => (
                                            <ListItem key={`${index}-${file.path}`} disableGutters divider>
                                                <ListItemText
                                                    primary={safeArchivePath(file.path, t('suiteArchiveImport.inventory.hiddenReference'))}
                                                    secondary={`${t(getFileKindTranslationKey(file.kind))} · ${formatFileSize(
                                                        file.size,
                                                        locale,
                                                        (unit) => String(t(`suiteArchiveImport.inventory.${unit}`))
                                                    )}`}
                                                    slotProps={{ primary: { sx: { overflowWrap: 'anywhere' } } }}
                                                />
                                            </ListItem>
                                        ))}
                                    </List>
                                ) : (
                                    <Typography variant='body2' sx={[{ color: 'text.secondary' }, { mt: 1 }]}>
                                        {t('suiteArchiveImport.inventory.noFiles')}
                                    </Typography>
                                )}
                                {inspection.files.length > visibleFiles ? (
                                    <Button size='small' onClick={() => setVisibleFiles((current) => current + MAX_VISIBLE_FILES)}>
                                        {t('suiteArchiveImport.inventory.showMoreFiles', {
                                            count: Math.min(MAX_VISIBLE_FILES, inspection.files.length - visibleFiles)
                                        })}
                                    </Button>
                                ) : null}
                            </Box>

                            {blockerMessageKeys.length > 0 ? (
                                <Alert severity='warning'>
                                    <Typography variant='subtitle2' component='p'>
                                        {t('suiteArchiveImport.blockersTitle', { count: blockerCodes.length })}
                                    </Typography>
                                    <List dense disablePadding>
                                        {blockerMessageKeys.map((messageKey) => (
                                            <ListItem key={messageKey} disableGutters sx={{ display: 'list-item', ml: 2 }}>
                                                <ListItemText primary={t(messageKey)} />
                                            </ListItem>
                                        ))}
                                    </List>
                                </Alert>
                            ) : null}

                            <Stack
                                direction={{ xs: 'column', sm: 'row' }}
                                spacing={1.5}
                                sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
                            >
                                <Button
                                    variant='contained'
                                    onClick={() => void handlePreview()}
                                    disabled={!archiveFile || !selectedApplication || isBusy}
                                >
                                    {progress === 'preview' ? t('suiteArchiveImport.previewing') : t('suiteArchiveImport.preview.action')}
                                </Button>
                                {preview ? (
                                    <Typography
                                        variant='body2'
                                        sx={{
                                            color:
                                                preview.status === 'blocked'
                                                    ? 'error.main'
                                                    : preview.status === 'already-installed'
                                                    ? 'info.main'
                                                    : 'success.main'
                                        }}
                                    >
                                        {t(`suiteArchiveImport.preview.${preview.status}`)}
                                    </Typography>
                                ) : null}
                            </Stack>
                        </Stack>
                    ) : null}

                    {preview ? (
                        <Stack spacing={1.5} sx={{ minWidth: 0 }}>
                            <Divider />
                            <Typography variant='h6' component='h2'>
                                {t('suiteArchiveImport.preview.title')}
                            </Typography>
                            <Alert severity='info'>
                                {t('suiteArchiveImport.preview.allTogether', {
                                    applications: preview.applications,
                                    runtimeApplications: preview.runtimeApplications,
                                    configurationApplications: preview.configurationApplications,
                                    metahubs: preview.metahubs
                                })}
                            </Alert>
                            <Typography variant='body2'>
                                {t('suiteArchiveImport.preview.summary', {
                                    applications: preview.applications,
                                    metahubs: preview.metahubs,
                                    files: preview.files,
                                    ringoProviderLinks: preview.ringoProviderLinks
                                })}
                            </Typography>
                            {preview.dataTransferSummary ? (
                                <Alert severity='info' role='status'>
                                    <Stack spacing={0.5} sx={{ minWidth: 0 }}>
                                        <Typography variant='subtitle2' component='p'>
                                            {t('suiteArchiveImport.dataTransfer.title')}
                                        </Typography>
                                        <Typography variant='body2' sx={{ overflowWrap: 'anywhere' }}>
                                            {t('suiteArchiveImport.dataTransfer.previewSummary', {
                                                applications: formatDataTransferCount(
                                                    'applicationManifests',
                                                    preview.dataTransferSummary.applications
                                                ),
                                                datasets: formatDataTransferCount('datasets', preview.dataTransferSummary.datasets),
                                                files: formatDataTransferCount('dataFiles', preview.dataTransferSummary.files),
                                                records: formatDataTransferCount('records', preview.dataTransferSummary.records)
                                            })}
                                        </Typography>
                                        {preview.dataTransferSummary.recordCategories.map(({ category, datasets, records }) => (
                                            <Typography key={category} variant='body2' sx={{ overflowWrap: 'anywhere' }}>
                                                {t('suiteArchiveImport.dataTransfer.categorySummary', {
                                                    category: t(getDataTransferCategoryTranslationKey(category)),
                                                    datasets: formatDataTransferCount('datasets', datasets),
                                                    records: formatDataTransferCount('records', records)
                                                })}
                                            </Typography>
                                        ))}
                                        {preview.dataTransferSummary.targetScopes.length > 0 ? (
                                            <Typography variant='body2' sx={{ overflowWrap: 'anywhere' }}>
                                                {t('suiteArchiveImport.dataTransfer.targetScopesSummary', {
                                                    scopes: preview.dataTransferSummary.targetScopes
                                                        .map((scope) => t(getDataTransferScopeTranslationKey(scope)))
                                                        .join(', ')
                                                })}
                                            </Typography>
                                        ) : null}
                                        {preview.dataTransferSummary.ownerRoles.length > 0 ? (
                                            <Typography variant='body2' sx={{ overflowWrap: 'anywhere' }}>
                                                {t('suiteArchiveImport.dataTransfer.ownerRolesSummary', {
                                                    roles: preview.dataTransferSummary.ownerRoles
                                                        .map(({ role, datasets }) =>
                                                            t('suiteArchiveImport.dataTransfer.ownerRoleSummary', {
                                                                role: t(getDataTransferOwnerRoleTranslationKey(role)),
                                                                datasets: formatDataTransferCount('datasets', datasets)
                                                            })
                                                        )
                                                        .join(', ')
                                                })}
                                            </Typography>
                                        ) : null}
                                    </Stack>
                                </Alert>
                            ) : null}
                            {selectedApplicationLabel ? (
                                <Typography variant='body2'>
                                    {t('suiteArchiveImport.preview.selectedApplication', { name: selectedApplicationLabel })}
                                </Typography>
                            ) : null}
                            {preview.destructiveChanges > 0 ? (
                                <Alert severity='warning'>
                                    {t('suiteArchiveImport.preview.destructiveChanges', { count: preview.destructiveChanges })}
                                </Alert>
                            ) : null}
                            {importResult !== null ? (
                                <Alert severity='success' role='status'>
                                    {importResult.status === 'already-imported'
                                        ? t('suiteArchiveImport.result.alreadyImported')
                                        : t('suiteArchiveImport.result.success', {
                                              applications: importResult.applicationsImported,
                                              runtimeApplications: preview.runtimeApplications,
                                              configurationApplications: preview.configurationApplications,
                                              metahubs: preview.metahubs
                                          })}
                                </Alert>
                            ) : null}
                            <Button
                                variant='contained'
                                onClick={() => {
                                    setDialogErrorKey(null)
                                    setConfirmDestructive(false)
                                    setConfirmationOpen(true)
                                }}
                                disabled={!canApply || isBusy || importResult !== null}
                            >
                                {t('suiteArchiveImport.confirm.open')}
                            </Button>
                        </Stack>
                    ) : null}
                </Stack>
            </Box>

            <StandardDialog
                open={confirmationOpen}
                onClose={() => {
                    if (!isBusy) {
                        setConfirmationOpen(false)
                        setDialogErrorKey(null)
                    }
                }}
                title={t('suiteArchiveImport.confirm.title')}
                isBusy={progress === 'apply'}
                disablePresentationControls
                actions={
                    <>
                        <Button
                            color='inherit'
                            disabled={progress === 'apply'}
                            onClick={() => {
                                setConfirmationOpen(false)
                                setDialogErrorKey(null)
                            }}
                        >
                            {t('suiteArchiveImport.confirm.cancel')}
                        </Button>
                        <Button
                            variant='contained'
                            disabled={progress === 'apply' || (Boolean(preview?.requiresDestructiveConfirmation) && !confirmDestructive)}
                            onClick={() => void handleApply()}
                            startIcon={progress === 'apply' ? <CircularProgress size={16} color='inherit' /> : undefined}
                        >
                            {progress === 'apply' ? t('suiteArchiveImport.confirm.applying') : t('suiteArchiveImport.confirm.apply')}
                        </Button>
                    </>
                }
            >
                <Stack spacing={2}>
                    <Typography>{t('suiteArchiveImport.confirm.description')}</Typography>
                    {preview?.requiresDestructiveConfirmation ? (
                        <FormControlLabel
                            control={
                                <Checkbox
                                    checked={confirmDestructive}
                                    onChange={(event) => setConfirmDestructive(event.target.checked)}
                                    disabled={progress === 'apply'}
                                />
                            }
                            label={t('suiteArchiveImport.confirm.destructiveAcknowledgement', {
                                count: preview.destructiveChanges
                            })}
                        />
                    ) : null}
                    {dialogErrorKey ? (
                        <Alert severity='error' role='alert'>
                            {t(dialogErrorKey)}
                        </Alert>
                    ) : null}
                </Stack>
            </StandardDialog>
        </MainCard>
    )
}

export default SuiteArchiveImport
