import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { Button, FormControl, FormHelperText, InputLabel, MenuItem, Stack, TextField } from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { StandardDialog } from '@universo-react/template-mui'
import {
    getLayoutWidgetTemplateMetadataList,
    type ApplicationLayout,
    type ApplicationLayoutScope,
    type ApplicationTemplateKey,
    type PlayCanvasApplicationConfig
} from '@universo-react/types'
import { fetchRuntimePlayCanvasManifests } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { DropdownSelect as Select } from '@universo-react/template-mui/dropdowns'
import { resolveLocalizedText } from './applicationLayoutSupport'

type Translate = TFunction

const formatScopeLabel = (scope: ApplicationLayoutScope, t: Translate): string => {
    if (scope.scopeKind === 'global' || scope.scopeEntityId === null) return t('layouts.scopeKinds.global', 'Global')
    const kind = (scope.scopeEntityKind ?? scope.kind ?? '').toLowerCase()
    const kindLabel =
        kind === 'page'
            ? t('layouts.scopeKinds.page', 'Page')
            : kind === 'object'
            ? t('layouts.scopeKinds.object', 'Object')
            : t('layouts.scopeKinds.entity', 'Entity')
    return `${kindLabel}: ${scope.name}`
}

export interface ApplicationLayoutListDialogsProps {
    t: Translate
    tc: Translate
    locale: string
    applicationId: string
    scopes: ApplicationLayoutScope[]
    templateKey: ApplicationTemplateKey
    defaultTemplateKey: ApplicationTemplateKey
    canSelectGlobalTemplate: boolean
    setTemplateKey: Dispatch<SetStateAction<ApplicationTemplateKey>>
    createOpen: boolean
    setCreateOpen: Dispatch<SetStateAction<boolean>>
    name: string
    setName: Dispatch<SetStateAction<string>>
    scopeId: string
    setScopeId: Dispatch<SetStateAction<string>>
    onCreate: (runtimeManifest?: PlayCanvasApplicationConfig['runtimeManifest']) => void
    isCreating: boolean
    editingLayout: ApplicationLayout | null
    setEditingLayout: Dispatch<SetStateAction<ApplicationLayout | null>>
    nameEn: string
    setNameEn: Dispatch<SetStateAction<string>>
    nameRu: string
    setNameRu: Dispatch<SetStateAction<string>>
    descriptionEn: string
    setDescriptionEn: Dispatch<SetStateAction<string>>
    descriptionRu: string
    setDescriptionRu: Dispatch<SetStateAction<string>>
    onSave: (runtimeManifest?: PlayCanvasApplicationConfig['runtimeManifest']) => void
    isSaving: boolean
}

export function ApplicationLayoutListDialogs(props: ApplicationLayoutListDialogsProps) {
    const { t, tc } = props
    const [createValidation, setCreateValidation] = useState<'name' | 'target' | 'manifest' | null>(null)
    const [editValidation, setEditValidation] = useState<'name' | 'manifest' | null>(null)
    const [createManifestKey, setCreateManifestKey] = useState('')
    const [editManifestKey, setEditManifestKey] = useState('')
    const manifestsQuery = useQuery({
        queryKey: ['applications', props.applicationId, 'playcanvas-layout-manifests'],
        queryFn: ({ signal }) => fetchRuntimePlayCanvasManifests({ apiBaseUrl: '/api/v1', applicationId: props.applicationId, signal }),
        enabled: (props.createOpen && props.templateKey === 'playcanvas') || props.editingLayout?.templateKey === 'playcanvas',
        staleTime: 60_000
    })
    const manifestChoices = useMemo(() => {
        const manifests = manifestsQuery.data?.manifests.filter((manifest) => Boolean(manifest.browserAdapter)) ?? []
        const choices = manifests.flatMap((manifest) =>
            manifest.sourceWidgets.map((sourceWidget) => {
                const sourceScope = props.scopes.find((scope) => scope.scopeEntityId === sourceWidget.scopeEntityId)
                const sourceTitle =
                    typeof sourceWidget.title === 'string' ? sourceWidget.title : resolveLocalizedText(sourceWidget.title, props.locale, '')
                const sourceLabel =
                    sourceTitle ||
                    (sourceScope ? formatScopeLabel(sourceScope, t) : t('layouts.playCanvasSourceWidget', 'Application layout'))
                return {
                    key: `${manifest.projectId}/${manifest.sceneId ?? 'main'}/${manifest.checksum}/${sourceWidget.widgetId}`,
                    manifest,
                    sourceWidget,
                    sourceLabel
                }
            })
        )
        return choices.map((choice, index) => ({
            ...choice,
            label: t('layouts.playCanvasManifestOption', {
                index: index + 1,
                source: choice.sourceLabel,
                defaultValue: `Published scene ${index + 1} — ${choice.sourceLabel}`
            })
        }))
    }, [manifestsQuery.data?.manifests, props.locale, props.scopes, t])
    const toRuntimeManifestBinding = (key: string): PlayCanvasApplicationConfig['runtimeManifest'] | undefined => {
        const choice = manifestChoices.find((item) => item.key === key)
        if (!choice) return undefined
        const { manifest, sourceWidget } = choice
        return {
            source: 'publishedManifest',
            projectId: manifest.projectId,
            sceneId: manifest.sceneId ?? null,
            checksum: manifest.checksum,
            widgetId: sourceWidget.widgetId,
            failClosed: true
        }
    }
    const globalScope = useMemo(
        () => props.scopes.find((scope) => scope.scopeKind === 'global' || scope.scopeEntityId === null),
        [props.scopes]
    )
    const entityScopes = useMemo(
        () => props.scopes.filter((scope) => scope.scopeKind === 'entity' && scope.scopeEntityId !== null),
        [props.scopes]
    )
    const selectedScope = props.scopes.find((scope) => scope.id === props.scopeId)
    const isGlobalScope = props.scopeId === 'global' || selectedScope?.scopeKind === 'global' || selectedScope?.scopeEntityId === null
    const scopeMode = isGlobalScope ? 'global' : 'entity'

    useEffect(() => {
        if (props.createOpen) {
            setCreateValidation(null)
            setCreateManifestKey('')
        }
    }, [props.createOpen])

    useEffect(() => {
        if (props.editingLayout) {
            setEditValidation(null)
            const binding = (props.editingLayout.config as PlayCanvasApplicationConfig).runtimeManifest
            setEditManifestKey(binding ? `${binding.projectId}/${binding.sceneId ?? 'main'}/${binding.checksum}/${binding.widgetId}` : '')
        }
    }, [props.editingLayout])

    const selectScope = (nextScopeId: string) => {
        props.setScopeId(nextScopeId)
        const nextScope = props.scopes.find((scope) => scope.id === nextScopeId)
        if (nextScope?.scopeKind === 'global' || nextScope?.scopeEntityId === null || nextScopeId === 'global') {
            props.setTemplateKey(props.defaultTemplateKey)
        }
        setCreateValidation(null)
    }

    const selectScopeMode = (mode: 'global' | 'entity') => {
        if (mode === 'global') {
            selectScope(globalScope?.id ?? 'global')
            return
        }
        const currentEntityScope = entityScopes.find((scope) => scope.id === props.scopeId)
        selectScope(currentEntityScope?.id ?? entityScopes[0]?.id ?? '')
    }

    const handleCreate = () => {
        if (!props.name.trim()) {
            setCreateValidation('name')
            return
        }
        if (!isGlobalScope && !selectedScope?.scopeEntityId) {
            setCreateValidation('target')
            return
        }
        if (props.templateKey === 'playcanvas' && !toRuntimeManifestBinding(createManifestKey)) {
            setCreateValidation('manifest')
            return
        }
        setCreateValidation(null)
        props.onCreate(toRuntimeManifestBinding(createManifestKey))
    }

    const handleSave = () => {
        if (!props.nameEn.trim() && !props.nameRu.trim()) {
            setEditValidation('name')
            return
        }
        if (props.editingLayout?.templateKey === 'playcanvas' && !toRuntimeManifestBinding(editManifestKey)) {
            setEditValidation('manifest')
            return
        }
        setEditValidation(null)
        props.onSave(toRuntimeManifestBinding(editManifestKey))
    }

    return (
        <>
            <StandardDialog
                open={props.createOpen}
                onClose={() => {
                    if (!props.isCreating) props.setCreateOpen(false)
                }}
                fullWidth
                maxWidth='sm'
                dialogTitleProps={{ id: 'application-layout-create-dialog-title' }}
                disablePresentationControls
                actions={
                    <>
                        <Button onClick={() => props.setCreateOpen(false)} disabled={props.isCreating}>
                            {tc('actions.cancel', 'Cancel')}
                        </Button>
                        <Button onClick={handleCreate} variant='contained' disabled={props.isCreating}>
                            {t('layouts.create', 'Create layout')}
                        </Button>
                    </>
                }
                title={t('layouts.create', 'Create layout')}
            >
                <Stack spacing={2} sx={{ mt: 1 }}>
                    <TextField
                        label={t('layouts.name', 'Name')}
                        value={props.name}
                        onChange={(event) => {
                            props.setName(event.target.value)
                            if (event.target.value.trim()) setCreateValidation(null)
                        }}
                        fullWidth
                        required
                        error={createValidation === 'name'}
                        helperText={createValidation === 'name' ? t('layouts.validation.nameRequired', 'Enter a layout name.') : undefined}
                    />
                    <FormControl fullWidth>
                        <InputLabel id='application-layout-scope-mode-label'>{t('layouts.scopeMode', 'Layout target')}</InputLabel>
                        <Select
                            labelId='application-layout-scope-mode-label'
                            value={scopeMode}
                            label={t('layouts.scopeMode', 'Layout target')}
                            onChange={(event) => selectScopeMode(event.target.value as 'global' | 'entity')}
                        >
                            <MenuItem value='global'>{t('layouts.scopeModes.global', 'Global default')}</MenuItem>
                            <MenuItem value='entity'>{t('layouts.scopeModes.entity', 'Specific entity')}</MenuItem>
                        </Select>
                        <FormHelperText>{t('layouts.scopeModeHint', 'Choose the runtime target for this layout.')}</FormHelperText>
                    </FormControl>
                    {!isGlobalScope ? (
                        <FormControl fullWidth error={createValidation === 'target'}>
                            <InputLabel id='application-layout-target-label'>{t('layouts.target', 'Target')}</InputLabel>
                            <Select
                                labelId='application-layout-target-label'
                                value={props.scopeId}
                                label={t('layouts.target', 'Target')}
                                onChange={(event) => selectScope(event.target.value)}
                                displayEmpty
                            >
                                {entityScopes.length > 0 ? (
                                    entityScopes.map((scope) => (
                                        <MenuItem key={scope.id} value={scope.id}>
                                            {formatScopeLabel(scope, t)}
                                        </MenuItem>
                                    ))
                                ) : (
                                    <MenuItem value='' disabled>
                                        {t('layouts.noTargets', 'No authorized entity targets are available.')}
                                    </MenuItem>
                                )}
                            </Select>
                            <FormHelperText>
                                {createValidation === 'target'
                                    ? t('layouts.validation.targetRequired', 'Select an authorized target.')
                                    : t('layouts.targetHint', 'Only targets available to this application are listed.')}
                            </FormHelperText>
                        </FormControl>
                    ) : null}
                    <TextField
                        select
                        fullWidth
                        disabled={isGlobalScope && !props.canSelectGlobalTemplate}
                        label={t('layouts.template', 'Template')}
                        value={props.templateKey}
                        slotProps={{ inputLabel: { shrink: true } }}
                        onChange={(event) => props.setTemplateKey(event.target.value as ApplicationTemplateKey)}
                        helperText={
                            isGlobalScope
                                ? props.canSelectGlobalTemplate
                                    ? t('layouts.templateFirstGlobalHint', "Choose this application's first global layout template.")
                                    : t('layouts.templateGlobalHint', 'Global layouts use the application default template.')
                                : t('layouts.templateScopedHint', 'This template is fixed after the layout is created.')
                        }
                    >
                        {getLayoutWidgetTemplateMetadataList().map((template) => (
                            <MenuItem key={template.key} value={template.key}>
                                {tc(template.displayNameKey)}
                            </MenuItem>
                        ))}
                    </TextField>
                    {props.templateKey === 'playcanvas' ? (
                        <FormControl fullWidth error={createValidation === 'manifest'}>
                            <InputLabel id='application-layout-playcanvas-manifest-label'>
                                {t('layouts.playCanvasManifest', 'Published PlayCanvas scene')}
                            </InputLabel>
                            <Select
                                labelId='application-layout-playcanvas-manifest-label'
                                value={createManifestKey}
                                label={t('layouts.playCanvasManifest', 'Published PlayCanvas scene')}
                                onChange={(event) => {
                                    setCreateManifestKey(event.target.value)
                                    if (event.target.value) setCreateValidation(null)
                                }}
                                displayEmpty
                            >
                                {manifestChoices.map((choice) => (
                                    <MenuItem key={choice.key} value={choice.key}>
                                        {choice.label}
                                    </MenuItem>
                                ))}
                            </Select>
                            <FormHelperText>
                                {createValidation === 'manifest'
                                    ? t('layouts.playCanvasManifestRequired', 'Choose a published scene for this application.')
                                    : manifestsQuery.isLoading
                                    ? t('layouts.playCanvasManifestLoading', 'Loading published scenes…')
                                    : manifestsQuery.isError
                                    ? t('layouts.playCanvasManifestLoadError', 'Published scenes could not be loaded.')
                                    : manifestChoices.length === 0
                                    ? t(
                                          'layouts.playCanvasManifestEmpty',
                                          'No active published PlayCanvas widget source is available for these scenes.'
                                      )
                                    : t('layouts.playCanvasManifestHint', 'The application will use this exact published scene revision.')}
                            </FormHelperText>
                        </FormControl>
                    ) : null}
                </Stack>
            </StandardDialog>

            <StandardDialog
                open={Boolean(props.editingLayout)}
                onClose={() => {
                    if (!props.isSaving) props.setEditingLayout(null)
                }}
                fullWidth
                maxWidth='sm'
                dialogTitleProps={{ id: 'application-layout-edit-dialog-title' }}
                disablePresentationControls
                actions={
                    <>
                        <Button onClick={() => props.setEditingLayout(null)} disabled={props.isSaving}>
                            {tc('actions.cancel', 'Cancel')}
                        </Button>
                        <Button onClick={handleSave} variant='contained' disabled={props.isSaving}>
                            {tc('actions.save', 'Save')}
                        </Button>
                    </>
                }
                title={tc('actions.edit', 'Edit')}
            >
                <Stack spacing={2} sx={{ mt: 1 }}>
                    <TextField
                        label={t('layouts.nameEn', 'Name (English)')}
                        value={props.nameEn}
                        onChange={(event) => {
                            props.setNameEn(event.target.value)
                            if (event.target.value.trim() || props.nameRu.trim()) setEditValidation(null)
                        }}
                        fullWidth
                        error={editValidation === 'name'}
                        helperText={
                            editValidation === 'name'
                                ? t('layouts.validation.localizedNameRequired', 'Enter a name in English or Russian.')
                                : undefined
                        }
                    />
                    <TextField
                        label={t('layouts.nameRu', 'Name (Russian)')}
                        value={props.nameRu}
                        onChange={(event) => {
                            props.setNameRu(event.target.value)
                            if (event.target.value.trim() || props.nameEn.trim()) setEditValidation(null)
                        }}
                        fullWidth
                        error={editValidation === 'name'}
                    />
                    <TextField
                        label={t('layouts.descriptionEn', 'Description (English)')}
                        value={props.descriptionEn}
                        onChange={(event) => props.setDescriptionEn(event.target.value)}
                        fullWidth
                        multiline
                        minRows={2}
                    />
                    <TextField
                        label={t('layouts.descriptionRu', 'Description (Russian)')}
                        value={props.descriptionRu}
                        onChange={(event) => props.setDescriptionRu(event.target.value)}
                        fullWidth
                        multiline
                        minRows={2}
                    />
                    {props.editingLayout?.templateKey === 'playcanvas' ? (
                        <FormControl fullWidth error={editValidation === 'manifest'}>
                            <InputLabel id='application-layout-edit-playcanvas-manifest-label'>
                                {t('layouts.playCanvasManifest', 'Published PlayCanvas scene')}
                            </InputLabel>
                            <Select
                                labelId='application-layout-edit-playcanvas-manifest-label'
                                value={editManifestKey}
                                label={t('layouts.playCanvasManifest', 'Published PlayCanvas scene')}
                                onChange={(event) => {
                                    setEditManifestKey(event.target.value)
                                    if (event.target.value) setEditValidation(null)
                                }}
                                displayEmpty
                            >
                                {manifestChoices.map((choice) => (
                                    <MenuItem key={choice.key} value={choice.key}>
                                        {choice.label}
                                    </MenuItem>
                                ))}
                            </Select>
                            <FormHelperText>
                                {editValidation === 'manifest'
                                    ? t('layouts.playCanvasManifestRequired', 'Choose a published scene for this application.')
                                    : manifestsQuery.isLoading
                                    ? t('layouts.playCanvasManifestLoading', 'Loading published scenes…')
                                    : manifestsQuery.isError
                                    ? t('layouts.playCanvasManifestLoadError', 'Published scenes could not be loaded.')
                                    : manifestChoices.length === 0
                                    ? t(
                                          'layouts.playCanvasManifestEmpty',
                                          'No active published PlayCanvas widget source is available for these scenes.'
                                      )
                                    : t('layouts.playCanvasManifestHint', 'The application will use this exact published scene revision.')}
                            </FormHelperText>
                        </FormControl>
                    ) : null}
                </Stack>
            </StandardDialog>
        </>
    )
}
