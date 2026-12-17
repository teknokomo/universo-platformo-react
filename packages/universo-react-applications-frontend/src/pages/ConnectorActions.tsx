import { Stack, TextField } from '@mui/material'
import EditIcon from '@mui/icons-material/Edit'
import DeleteIcon from '@mui/icons-material/Delete'
import type { ActionDescriptor, ActionContext, TabConfig } from '@universo-react/template-mui'
import { LocalizedInlineField } from '@universo-react/template-mui'
import type { VersionedLocalizedContent } from '@universo-react/types'
import type { Connector, ConnectorDisplay, ConnectorLocalizedPayload } from '../types'
import { extractLocalizedInput, ensureLocalizedContent, hasPrimaryContent, normalizeLocale } from '../utils/localizedInput'
import { ConnectorPublicationInfoWrapper } from '../components'

type ConnectorDialogValues = {
    nameVlc?: VersionedLocalizedContent<string> | null
    descriptionVlc?: VersionedLocalizedContent<string> | null
    sortOrder?: number | string
}

type ConnectorActionContext = ActionContext<ConnectorDisplay, ConnectorLocalizedPayload> & {
    connectorMap?: Map<string, Connector>
    applicationId?: string
    uiLocale?: string
}

type ConnectorDialogRenderProps = {
    values: ConnectorDialogValues
    setValue: (name: string, value: unknown) => void
    isLoading: boolean
    errors?: Record<string, string>
}

const buildInitialValues = (ctx: ConnectorActionContext) => {
    const connectorMap = ctx.connectorMap as Map<string, Connector> | undefined
    const raw = connectorMap?.get(ctx.entity.id)
    const uiLocale = normalizeLocale(ctx.uiLocale as string | undefined)
    const nameFallback = ctx.entity?.name || ''
    const descriptionFallback = ctx.entity?.description || ''

    return {
        nameVlc: ensureLocalizedContent(raw?.name ?? ctx.entity?.name, uiLocale, nameFallback),
        descriptionVlc: ensureLocalizedContent(raw?.description ?? ctx.entity?.description, uiLocale, descriptionFallback),
        sortOrder: (raw?.sortOrder ?? ctx.entity?.sortOrder ?? 0) + 1
    }
}

const validateConnectorForm = (ctx: ConnectorActionContext, values: ConnectorDialogValues) => {
    const errors: Record<string, string> = {}
    const nameVlc = values.nameVlc as VersionedLocalizedContent<string> | null | undefined
    if (!hasPrimaryContent(nameVlc)) {
        errors.nameVlc = ctx.t('common:crud.nameRequired', 'Name is required')
    }
    const sortOrder = Number(values.sortOrder)
    if (!Number.isSafeInteger(sortOrder) || sortOrder < 1) {
        errors.sortOrder = ctx.t('connectors.validation.sourceOrderRequired', 'Enter a whole number greater than zero')
    }
    return Object.keys(errors).length > 0 ? errors : null
}

const canSaveConnectorForm = (values: ConnectorDialogValues) => {
    const nameVlc = values.nameVlc as VersionedLocalizedContent<string> | null | undefined
    const sortOrder = Number(values.sortOrder)
    return hasPrimaryContent(nameVlc) && Number.isSafeInteger(sortOrder) && sortOrder >= 1
}

const toPayload = (values: ConnectorDialogValues): ConnectorLocalizedPayload => {
    const nameVlc = values.nameVlc as VersionedLocalizedContent<string> | null | undefined
    const descriptionVlc = values.descriptionVlc as VersionedLocalizedContent<string> | null | undefined
    const { input: nameInput, primaryLocale: namePrimaryLocale } = extractLocalizedInput(nameVlc)
    const { input: descriptionInput, primaryLocale: descriptionPrimaryLocale } = extractLocalizedInput(descriptionVlc)
    const sortOrder = Number(values.sortOrder)

    return {
        name: nameInput ?? {},
        description: descriptionInput,
        namePrimaryLocale,
        descriptionPrimaryLocale,
        sortOrder: sortOrder - 1
    }
}

const ConnectorEditFields = ({
    values,
    setValue,
    isLoading,
    errors,
    t,
    uiLocale
}: {
    values: ConnectorDialogValues
    setValue: (name: string, value: unknown) => void
    isLoading: boolean
    errors?: Record<string, string>
    t: ConnectorActionContext['t']
    uiLocale?: string
}) => {
    const fieldErrors = errors ?? {}
    const descriptionVlc = values.descriptionVlc as VersionedLocalizedContent<string> | null | undefined

    return (
        <Stack spacing={2}>
            <LocalizedInlineField
                mode='localized'
                label={t('common:fields.name')}
                required
                disabled={isLoading}
                value={values.nameVlc ?? null}
                onChange={(next) => setValue('nameVlc', next)}
                error={fieldErrors.nameVlc || null}
                helperText={fieldErrors.nameVlc}
                uiLocale={uiLocale as string}
            />
            <LocalizedInlineField
                mode='localized'
                label={t('common:fields.description')}
                disabled={isLoading}
                value={descriptionVlc}
                onChange={(next) => setValue('descriptionVlc', next)}
                uiLocale={uiLocale as string}
                multiline
                rows={2}
            />
            <TextField
                type='number'
                label={t('connectors.sourceOrder.label', 'Source order')}
                value={values.sortOrder ?? 1}
                onChange={(event) => setValue('sortOrder', event.target.value)}
                error={Boolean(fieldErrors.sortOrder)}
                helperText={fieldErrors.sortOrder || t('connectors.sourceOrder.helper', 'Lower numbers are applied first during sync.')}
                disabled={isLoading}
                slotProps={{ htmlInput: { min: 1, step: 1 } }}
                fullWidth
            />
        </Stack>
    )
}

/**
 * Build tabs configuration for edit dialog
 * Tab 1: General (name, description)
 * Tab 2: Publications (read-only display of linked publications with locked constraints)
 */
const buildFormTabs = (ctx: ConnectorActionContext, applicationId: string, connectorId: string) => {
    return ({ values, setValue, isLoading: isFormLoading, errors }: ConnectorDialogRenderProps): TabConfig[] => {
        const tabs: TabConfig[] = [
            {
                id: 'general',
                label: ctx.t('connectors.tabs.general', 'General'),
                content: (
                    <ConnectorEditFields
                        values={values}
                        setValue={setValue}
                        isLoading={isFormLoading}
                        errors={errors}
                        t={ctx.t}
                        uiLocale={ctx.uiLocale as string}
                    />
                )
            },
            {
                id: 'metahubs',
                label: ctx.t('connectors.tabs.metahubs', 'Metahubs'),
                content: (
                    <ConnectorPublicationInfoWrapper
                        applicationId={applicationId}
                        connectorId={connectorId}
                        uiLocale={ctx.uiLocale as string}
                    />
                )
            }
        ]
        return tabs
    }
}

const connectorActions: readonly ActionDescriptor<ConnectorDisplay, ConnectorLocalizedPayload>[] = [
    {
        id: 'edit',
        labelKey: 'common:actions.edit',
        icon: <EditIcon />,
        order: 10,
        dialog: {
            loader: async () => {
                const module = await import('@universo-react/template-mui/components/dialogs')
                return { default: module.EntityFormDialog }
            },
            buildProps: (ctx) => {
                const initial = buildInitialValues(ctx)
                const applicationId = ctx.applicationId
                const connectorId = ctx.entity.id

                return {
                    open: true,
                    mode: 'edit' as const,
                    title: ctx.t('connectors.editTitle', 'Edit Connector'),
                    nameLabel: ctx.t('common:fields.name'),
                    descriptionLabel: ctx.t('common:fields.description'),
                    saveButtonText: ctx.t('common:actions.save'),
                    savingButtonText: ctx.t('common:actions.saving'),
                    cancelButtonText: ctx.t('common:actions.cancel'),
                    hideDefaultFields: true,
                    initialExtraValues: initial,
                    tabs: applicationId ? buildFormTabs(ctx, applicationId, connectorId) : undefined,
                    // Fallback to extraFields if applicationId is not available
                    extraFields: applicationId
                        ? undefined
                        : ({ values, setValue, isLoading, errors }: ConnectorDialogRenderProps) => (
                              <ConnectorEditFields
                                  values={values}
                                  setValue={setValue}
                                  isLoading={isLoading}
                                  errors={errors}
                                  t={ctx.t}
                                  uiLocale={ctx.uiLocale as string}
                              />
                          ),
                    validate: (values: ConnectorDialogValues) => validateConnectorForm(ctx, values),
                    canSave: canSaveConnectorForm,
                    showDeleteButton: true,
                    deleteButtonText: ctx.t('common:actions.delete'),
                    deleteButtonDisabled: false,
                    onDelete: () => {
                        ctx.helpers?.openDeleteDialog?.(ctx.entity)
                    },
                    onClose: () => {
                        // BaseEntityMenu handles dialog closing
                    },
                    onSave: (data: ConnectorDialogValues) => {
                        const payload = toPayload(data)
                        return ctx.api?.updateEntity?.(ctx.entity.id, payload)
                    }
                }
            }
        }
    },
    {
        id: 'delete',
        labelKey: 'common:actions.delete',
        icon: <DeleteIcon />,
        tone: 'danger',
        order: 100,
        group: 'danger',
        enabled: () => true,
        onSelect: (ctx) => {
            ctx.helpers?.openDeleteDialog?.(ctx.entity)
        }
    }
]

export default connectorActions
