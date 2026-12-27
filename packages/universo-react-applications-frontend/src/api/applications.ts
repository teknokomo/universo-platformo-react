import apiClient from './apiClient'
import type { RuntimeRelationScope } from '@universo-react/apps-template-mui'
import { extractAxiosError, normalizeRuntimeLayoutTarget as normalizeSharedRuntimeLayoutTarget } from '@universo-react/utils'
import type {
    ApplicationCopyOptions,
    ApplicationLayout,
    ApplicationLayoutConfigResetMutation,
    ApplicationLayoutCreate,
    ApplicationLayoutDetailResponse,
    ApplicationLayoutUpdate,
    ApplicationLayoutScope,
    ApplicationLayoutWidget,
    ApplicationLayoutWidgetConfigBatchMutation,
    ApplicationLayoutWidgetConfigMutation,
    ApplicationLayoutWidgetMoveMutation,
    ApplicationLayoutWidgetMutation,
    ApplicationLayoutWidgetResetBatchMutation,
    ApplicationLayoutWidgetToggleMutation,
    ApplicationLayoutZone,
    LayoutLogicalPlacement,
    LayoutZoneSettingValue,
    LayoutWidgetDefinition,
    LayoutWidgetMetadataResponse,
    RuntimeDatasourceFilter,
    RuntimeDatasourceSort,
    ThemeAppearance,
    ThemeAppearanceDraft
} from '@universo-react/types'
import {
    authenticatedApplicationRuntimeReferenceSchema,
    applicationLayoutDetailResponseSchema,
    applicationLayoutWidgetSchema,
    applicationLayoutsListResponseSchema,
    effectiveLayoutResultSchema,
    layoutWidgetMetadataResponseSchema,
    readLocalizedTextValue
} from '@universo-react/types'
import type { RuntimeRecordCommand } from '@universo-react/apps-template-mui'
import type { RuntimeRestoreTarget } from '@universo-react/apps-template-mui'
import type { RuntimeWorkspace } from '@universo-react/apps-template-mui'
import {
    Application,
    ApplicationDialogSettings,
    ApplicationMember,
    ApplicationAssignableRole,
    PaginationParams,
    PaginatedResponse,
    ApplicationLocalizedPayload,
    ApplicationRuntimeResponse,
    ApplicationRuntimeLayoutTarget,
    ApplicationEffectiveLayoutResponse,
    ApplicationWorkspaceLimitItem
} from '../types'
import type { SimpleLocalizedInput } from '../types'

// Input type for updating applications with localized content
export interface ApplicationInput extends ApplicationLocalizedPayload {
    isPublic?: boolean
    showInAppList?: boolean
    settings?: ApplicationDialogSettings
    expectedVersion?: number
}

// Input type for creating applications. Keep this aligned with the strict backend create schema.
export interface ApplicationCreateInput {
    name: SimpleLocalizedInput
    description?: SimpleLocalizedInput
    namePrimaryLocale?: string
    descriptionPrimaryLocale?: string
    isPublic?: boolean
    showInAppList?: boolean
}

export interface ApplicationCopyInput extends Partial<ApplicationInput>, Partial<ApplicationCopyOptions> {}

export type ApplicationLayoutWidgetDefinition = LayoutWidgetDefinition

export type ApplicationLayoutZoneSettingMutation = {
    zone: ApplicationLayoutZone
    settingKey: string
    value: LayoutZoneSettingValue
    expectedVersion: number
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

const parseApplicationLayoutItemResponse = (value: unknown): ApplicationLayout => {
    const parsed = applicationLayoutDetailResponseSchema.safeParse(value)
    if (!parsed.success) throw new Error('APPLICATION_LAYOUT_RESPONSE_INVALID')
    return parsed.data.item
}

const parseApplicationLayoutWidgetItemResponse = (value: unknown): ApplicationLayoutWidget => {
    const parsed = applicationLayoutWidgetSchema.safeParse(isRecord(value) ? value.item : undefined)
    if (!parsed.success) throw new Error('APPLICATION_LAYOUT_WIDGET_RESPONSE_INVALID')
    return parsed.data
}

const parseApplicationLayoutWidgetItemsResponse = (value: unknown): ApplicationLayoutWidget[] => {
    const parsed = applicationLayoutWidgetSchema.array().safeParse(isRecord(value) && Array.isArray(value.items) ? value.items : undefined)
    if (!parsed.success) throw new Error('APPLICATION_LAYOUT_WIDGET_RESPONSE_INVALID')
    return parsed.data
}

const normalizeRuntimeWorkspaceId = (workspaceId?: string | null): string | undefined => {
    const normalized = workspaceId?.trim()
    return normalized || undefined
}

type ApplicationRuntimeColumn = ApplicationRuntimeResponse['columns'][number]
type ApplicationRuntimeRefOption = NonNullable<ApplicationRuntimeColumn['enumOptions']>[number]

const normalizeRuntimeRefOptions = (options: ApplicationRuntimeRefOption[] | undefined): ApplicationRuntimeRefOption[] | undefined =>
    options?.map((option) => {
        const codename = readLocalizedTextValue(option.codename, 'en')
        if (codename) return { ...option, codename }

        const { codename: _codename, ...safeOption } = option
        return safeOption
    })

const normalizeApplicationRuntimeColumn = (column: ApplicationRuntimeColumn): ApplicationRuntimeColumn => ({
    ...column,
    ...(column.refOptions ? { refOptions: normalizeRuntimeRefOptions(column.refOptions) } : {}),
    ...(column.enumOptions ? { enumOptions: normalizeRuntimeRefOptions(column.enumOptions) } : {}),
    ...(column.childColumns ? { childColumns: column.childColumns.map(normalizeApplicationRuntimeColumn) } : {})
})

const withRuntimeWorkspaceParam = <T extends Record<string, unknown>>(
    params: T,
    workspaceId?: string | null
): T & {
    workspaceId?: string
} => {
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    return normalizedWorkspaceId ? { ...params, workspaceId: normalizedWorkspaceId } : params
}

// Extended pagination params with showAll for admin users
export interface ApplicationPaginationParams extends PaginationParams {
    showAll?: boolean
}

// ============ APPLICATIONS ============

export const listApplications = async (
    params?: ApplicationPaginationParams
): Promise<PaginatedResponse<Application> & { meta?: { configurationOnlyTotal: number } }> => {
    const response = await apiClient.get<{
        items: Application[]
        total: number
        limit: number
        offset: number
        meta?: { configurationOnlyTotal?: number }
    }>('/applications', {
        params: {
            limit: params?.limit,
            offset: params?.offset,
            sortBy: params?.sortBy,
            sortOrder: params?.sortOrder,
            search: params?.search,
            showAll: params?.showAll
        }
    })

    // Backend returns { items, total, limit, offset } in response body
    const items = response.data.items ?? []
    const total = response.data.total ?? items.length
    const limit = response.data.limit ?? params?.limit ?? 100
    const offset = response.data.offset ?? params?.offset ?? 0
    const count = items.length

    return {
        items,
        pagination: {
            total,
            limit,
            offset,
            count,
            hasMore: offset + count < total
        },
        meta: { configurationOnlyTotal: response.data.meta?.configurationOnlyTotal ?? 0 }
    }
}

export const getApplication = (id: string) => apiClient.get<Application>(`/applications/${id}`)

export const resolveApplicationRuntimeReference = async (applicationRef: string): Promise<{ applicationId: string }> => {
    const normalizedRef = applicationRef.trim()
    if (!normalizedRef) throw new Error('APPLICATION_RUNTIME_REFERENCE_REQUIRED')

    const response = await apiClient.get<unknown>(`/applications/runtime-reference/${encodeURIComponent(normalizedRef)}`)
    const parsed = authenticatedApplicationRuntimeReferenceSchema.safeParse(response.data)
    if (!parsed.success) throw new Error('APPLICATION_RUNTIME_REFERENCE_RESPONSE_INVALID')
    return parsed.data
}

export const createApplication = (data: ApplicationCreateInput) => apiClient.post<Application>('/applications', data)

/**
 * Update an application
 * @param data.expectedVersion - Optional version for optimistic locking. If provided and doesn't match, returns 409 Conflict
 */
export const updateApplication = (id: string, data: Partial<ApplicationInput>) => apiClient.patch<Application>(`/applications/${id}`, data)

export const deleteApplication = (id: string) => apiClient.delete<void>(`/applications/${id}`)

export const copyApplication = (id: string, data: ApplicationCopyInput = {}) => {
    const { createSchema: _createSchema, ...backendPayload } = data
    return apiClient.post<Application>(`/applications/${id}/copy`, backendPayload)
}

export const joinApplication = (id: string) => apiClient.post<{ status: 'joined'; member: ApplicationMember }>(`/applications/${id}/join`)

export const leaveApplication = (id: string) => apiClient.post<{ status: 'left' }>(`/applications/${id}/leave`)

export const getApplicationRuntime = async (
    applicationId: string,
    params?: {
        limit?: number
        offset?: number
        locale?: string
        objectCollectionId?: string
        sectionId?: string
        search?: string
        sort?: RuntimeDatasourceSort[]
        filters?: RuntimeDatasourceFilter[]
        workspaceId?: string | null
    }
): Promise<ApplicationRuntimeResponse> => {
    const resolvedSectionId = params?.sectionId ?? params?.objectCollectionId
    const response = await apiClient.get<ApplicationRuntimeResponse>(`/applications/${applicationId}/runtime`, {
        params: {
            limit: params?.limit,
            offset: params?.offset,
            locale: params?.locale,
            objectCollectionId: resolvedSectionId,
            search: params?.search,
            sort: params?.sort ? JSON.stringify(params.sort) : undefined,
            filters: params?.filters ? JSON.stringify(params.filters) : undefined,
            ...withRuntimeWorkspaceParam({}, params?.workspaceId)
        }
    })
    return {
        ...response.data,
        columns: response.data.columns.map(normalizeApplicationRuntimeColumn)
    }
}

export const getApplicationEffectiveLayout = async (
    applicationId: string,
    target?: ApplicationRuntimeLayoutTarget
): Promise<ApplicationEffectiveLayoutResponse> => {
    const normalizedTarget = normalizeSharedRuntimeLayoutTarget(target)
    const params = {
        targetKind: normalizedTarget.targetKind ?? undefined,
        entityTypeId: normalizedTarget.entityTypeId ?? undefined,
        entityTypeCodename: normalizedTarget.entityTypeCodename ?? undefined,
        workspaceId: normalizedTarget.workspaceId ?? undefined,
        locale: normalizedTarget.locale ?? undefined,
        themeVariant: normalizedTarget.themeVariant ?? undefined
    }
    try {
        const response = await apiClient.get<unknown>(`/applications/${applicationId}/runtime/effective-layout`, {
            params
        })
        const parsed = effectiveLayoutResultSchema.parse(response.data)
        if (parsed.status === 'failed') {
            const error = new Error('Runtime layout request failed')
            Object.assign(error, { status: parsed.error.httpStatus, code: parsed.error.code })
            throw error
        }
        return parsed as ApplicationEffectiveLayoutResponse
    } catch (error) {
        const apiError = extractAxiosError(error)
        if (apiError.code || apiError.status) {
            const normalizedError = new Error(apiError.message)
            Object.assign(normalizedError, { status: apiError.status, code: apiError.code })
            throw normalizedError
        }
        throw error
    }
}

export const updateApplicationRuntimeCell = async (params: {
    applicationId: string
    rowId: string
    field: string
    value: boolean | null
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
}): Promise<void> => {
    const { applicationId, rowId, field, value, objectCollectionId, sectionId, workspaceId } = params
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    const url = `/applications/${applicationId}/runtime/${rowId}`
    const body = {
        field,
        value,
        objectCollectionId: sectionId ?? objectCollectionId
    }
    if (normalizedWorkspaceId) {
        await apiClient.patch(url, body, { params: { workspaceId: normalizedWorkspaceId } })
    } else {
        await apiClient.patch(url, body)
    }
}

/** Fetch a single runtime row (raw data, VLC not resolved — for edit forms). */
export const getApplicationRuntimeRow = async (params: {
    applicationId: string
    rowId: string
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
}): Promise<Record<string, unknown>> => {
    const { applicationId, rowId, objectCollectionId, sectionId, workspaceId } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const response = await apiClient.get<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}`, {
        params: withRuntimeWorkspaceParam(resolvedSectionId ? { objectCollectionId: resolvedSectionId } : {}, workspaceId)
    })
    return response.data
}

/** Fetch TABLE child rows for a runtime row. */
export const listApplicationRuntimeTabularRows = async (params: {
    applicationId: string
    rowId: string
    componentId: string
    objectCollectionId: string
    sectionId?: string
    workspaceId?: string | null
}): Promise<Array<Record<string, unknown>>> => {
    const { applicationId, rowId, componentId, objectCollectionId, sectionId, workspaceId } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const response = await apiClient.get<{ items?: Array<Record<string, unknown>> }>(
        `/applications/${applicationId}/runtime/rows/${rowId}/tabular/${componentId}`,
        {
            params: withRuntimeWorkspaceParam({ objectCollectionId: resolvedSectionId }, workspaceId)
        }
    )
    return Array.isArray(response.data?.items) ? response.data.items : []
}

/** Create a new runtime row. Backend expects { data: {...}, objectCollectionId? }. */
export const createApplicationRuntimeRow = async (params: {
    applicationId: string
    data: Record<string, unknown>
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    relationScope?: RuntimeRelationScope
}): Promise<Record<string, unknown>> => {
    const { applicationId, data, objectCollectionId, sectionId, workspaceId, relationScope } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = { data }
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    if (relationScope) body.relationScope = relationScope
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    const response = normalizedWorkspaceId
        ? await apiClient.post<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows`, body, {
              params: { workspaceId: normalizedWorkspaceId }
          })
        : await apiClient.post<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows`, body)
    return response.data
}

/** Bulk-update a runtime row. Backend expects { data: {...}, objectCollectionId? }. */
export const updateApplicationRuntimeRow = async (params: {
    applicationId: string
    rowId: string
    data: Record<string, unknown>
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    expectedVersion?: number
    relationScope?: RuntimeRelationScope
}): Promise<Record<string, unknown>> => {
    const { applicationId, rowId, data, objectCollectionId, sectionId, workspaceId, expectedVersion, relationScope } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = { data }
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    if (typeof expectedVersion === 'number') body.expectedVersion = expectedVersion
    if (relationScope) body.relationScope = relationScope
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    const response = normalizedWorkspaceId
        ? await apiClient.patch<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}`, body, {
              params: { workspaceId: normalizedWorkspaceId }
          })
        : await apiClient.patch<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}`, body)
    return response.data
}

/** Soft-delete a runtime row. */
export const deleteApplicationRuntimeRow = async (params: {
    applicationId: string
    rowId: string
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    expectedVersion?: number
    relationScope?: RuntimeRelationScope
}): Promise<void> => {
    const { applicationId, rowId, objectCollectionId, sectionId, workspaceId, expectedVersion, relationScope } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const requestParams: Record<string, unknown> = {}
    if (resolvedSectionId) requestParams.objectCollectionId = resolvedSectionId
    if (typeof expectedVersion === 'number') requestParams.expectedVersion = expectedVersion
    if (relationScope) requestParams.relationScope = relationScope
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    if (normalizedWorkspaceId) requestParams.workspaceId = normalizedWorkspaceId
    await apiClient.delete(`/applications/${applicationId}/runtime/rows/${rowId}`, {
        params: Object.keys(requestParams).length > 0 ? requestParams : undefined
    })
}

/** Restore a soft-deleted runtime row. */
export const restoreApplicationRuntimeRow = async (params: {
    applicationId: string
    rowId: string
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    expectedVersion?: number
    restoreTarget?: RuntimeRestoreTarget
}): Promise<void> => {
    const { applicationId, rowId, objectCollectionId, sectionId, workspaceId, expectedVersion, restoreTarget } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = {}
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    if (typeof expectedVersion === 'number') body.expectedVersion = expectedVersion
    if (restoreTarget) body.restoreTarget = restoreTarget
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    if (normalizedWorkspaceId) {
        await apiClient.post(`/applications/${applicationId}/runtime/rows/${rowId}/restore`, body, {
            params: { workspaceId: normalizedWorkspaceId }
        })
    } else {
        await apiClient.post(`/applications/${applicationId}/runtime/rows/${rowId}/restore`, body)
    }
}

/** Copy a runtime row. */
export const copyApplicationRuntimeRow = async (params: {
    applicationId: string
    rowId: string
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    copyChildTables?: boolean
    data?: Record<string, unknown>
    expectedVersion?: number
    relationScope?: RuntimeRelationScope
}): Promise<Record<string, unknown>> => {
    const {
        applicationId,
        rowId,
        objectCollectionId,
        sectionId,
        workspaceId,
        copyChildTables = true,
        data,
        expectedVersion,
        relationScope
    } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = { copyChildTables }
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    if (data && Object.keys(data).length > 0) body.data = data
    if (typeof expectedVersion === 'number') body.expectedVersion = expectedVersion
    if (relationScope) body.relationScope = relationScope
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    const response = normalizedWorkspaceId
        ? await apiClient.post<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}/copy`, body, {
              params: { workspaceId: normalizedWorkspaceId }
          })
        : await apiClient.post<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}/copy`, body)
    return response.data
}

export const runApplicationRuntimeRecordCommand = async (params: {
    applicationId: string
    rowId: string
    command: RuntimeRecordCommand
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    expectedVersion?: number
}): Promise<Record<string, unknown>> => {
    const { applicationId, rowId, command, objectCollectionId, sectionId, workspaceId, expectedVersion } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = {}
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    if (typeof expectedVersion === 'number') body.expectedVersion = expectedVersion
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    const response = normalizedWorkspaceId
        ? await apiClient.post<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}/${command}`, body, {
              params: { workspaceId: normalizedWorkspaceId }
          })
        : await apiClient.post<Record<string, unknown>>(`/applications/${applicationId}/runtime/rows/${rowId}/${command}`, body)
    return response.data
}

export const runApplicationRuntimeWorkflowAction = async (params: {
    applicationId: string
    rowId: string
    actionCodename: string
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    expectedVersion: number
}): Promise<Record<string, unknown>> => {
    const { applicationId, rowId, actionCodename, objectCollectionId, sectionId, workspaceId, expectedVersion } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = { expectedVersion }
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    const response = normalizedWorkspaceId
        ? await apiClient.post<Record<string, unknown>>(
              `/applications/${applicationId}/runtime/rows/${rowId}/workflow/${encodeURIComponent(actionCodename)}`,
              body,
              { params: { workspaceId: normalizedWorkspaceId } }
          )
        : await apiClient.post<Record<string, unknown>>(
              `/applications/${applicationId}/runtime/rows/${rowId}/workflow/${encodeURIComponent(actionCodename)}`,
              body
          )
    return response.data
}

export const reorderApplicationRuntimeRows = async (params: {
    applicationId: string
    orderedRowIds: string[]
    objectCollectionId?: string
    sectionId?: string
    workspaceId?: string | null
    expectedVersionsByRowId?: Record<string, number>
    parentScope?: { fieldCodename: string; parentRecordId: string }
}): Promise<void> => {
    const { applicationId, orderedRowIds, objectCollectionId, sectionId, workspaceId, expectedVersionsByRowId, parentScope } = params
    const resolvedSectionId = sectionId ?? objectCollectionId
    const body: Record<string, unknown> = { orderedRowIds }
    if (resolvedSectionId) body.objectCollectionId = resolvedSectionId
    if (expectedVersionsByRowId && Object.keys(expectedVersionsByRowId).length > 0) {
        body.expectedVersionsByRowId = expectedVersionsByRowId
    }
    if (parentScope) body.parentScope = parentScope
    const normalizedWorkspaceId = normalizeRuntimeWorkspaceId(workspaceId)
    if (normalizedWorkspaceId) {
        await apiClient.post(`/applications/${applicationId}/runtime/rows/reorder`, body, {
            params: { workspaceId: normalizedWorkspaceId }
        })
    } else {
        await apiClient.post(`/applications/${applicationId}/runtime/rows/reorder`, body)
    }
}

// ============ APPLICATION LAYOUTS ============

export const listApplicationLayoutScopes = async (applicationId: string, locale?: string): Promise<ApplicationLayoutScope[]> => {
    const response = await apiClient.get<{ items: ApplicationLayoutScope[] }>(`/applications/${applicationId}/layout-scopes`, {
        params: { locale }
    })
    return response.data.items ?? []
}

export const listApplicationLayouts = async (
    applicationId: string,
    params?: PaginationParams & { scopeEntityId?: string | null }
): Promise<PaginatedResponse<ApplicationLayout>> => {
    const response = await apiClient.get<unknown>(`/applications/${applicationId}/layouts`, {
        params: {
            limit: params?.limit,
            offset: params?.offset,
            scopeEntityId: params?.scopeEntityId ?? undefined,
            scope: params?.scopeEntityId === null ? 'global' : undefined
        }
    })
    const parsed = applicationLayoutsListResponseSchema.safeParse(response.data)
    if (!parsed.success) throw new Error('APPLICATION_LAYOUT_LIST_RESPONSE_INVALID')
    const items = parsed.data.items
    const total = parsed.data.total
    const limit = params?.limit ?? 50
    const offset = params?.offset ?? 0
    return {
        items,
        pagination: {
            total,
            limit,
            offset,
            count: items.length,
            hasMore: offset + items.length < total
        }
    }
}

export const getApplicationLayout = async (applicationId: string, layoutId: string): Promise<ApplicationLayoutDetailResponse> => {
    const response = await apiClient.get<unknown>(`/applications/${applicationId}/layouts/${layoutId}`)
    const parsed = applicationLayoutDetailResponseSchema.safeParse(response.data)
    if (!parsed.success) throw new Error('APPLICATION_LAYOUT_RESPONSE_INVALID')
    return parsed.data
}

export const createApplicationLayout = async (applicationId: string, data: ApplicationLayoutCreate): Promise<ApplicationLayout> => {
    const response = await apiClient.post<unknown>(`/applications/${applicationId}/layouts`, data)
    return parseApplicationLayoutItemResponse(response.data)
}

export const updateApplicationLayout = async (
    applicationId: string,
    layoutId: string,
    data: ApplicationLayoutUpdate
): Promise<ApplicationLayout> => {
    const response = await apiClient.patch<unknown>(`/applications/${applicationId}/layouts/${layoutId}`, data)
    return parseApplicationLayoutItemResponse(response.data)
}

export const resetApplicationLayoutConfig = async (
    applicationId: string,
    layoutId: string,
    data: ApplicationLayoutConfigResetMutation
): Promise<ApplicationLayout> => {
    const response = await apiClient.post<unknown>(`/applications/${applicationId}/layouts/${layoutId}/config/reset`, data)
    return parseApplicationLayoutItemResponse(response.data)
}

export const updateApplicationLayoutZoneSetting = async (
    applicationId: string,
    layoutId: string,
    zone: ApplicationLayoutZone,
    settingKey: string,
    data: Pick<ApplicationLayoutZoneSettingMutation, 'value' | 'expectedVersion'>
): Promise<ApplicationLayout> => {
    const response = await apiClient.patch<unknown>(
        `/applications/${applicationId}/layouts/${layoutId}/zone-settings/${encodeURIComponent(zone)}/${encodeURIComponent(settingKey)}`,
        data
    )
    return parseApplicationLayoutItemResponse(response.data)
}

export const resetApplicationLayoutZoneSetting = async (
    applicationId: string,
    layoutId: string,
    zone: ApplicationLayoutZone,
    settingKey: string,
    data: { expectedVersion: number }
): Promise<ApplicationLayout> => {
    const response = await apiClient.post<unknown>(
        `/applications/${applicationId}/layouts/${layoutId}/zone-settings/${encodeURIComponent(zone)}/${encodeURIComponent(
            settingKey
        )}/reset`,
        data
    )
    return parseApplicationLayoutItemResponse(response.data)
}

export const deleteApplicationLayout = async (applicationId: string, layoutId: string, expectedVersion: number): Promise<void> => {
    await apiClient.delete(`/applications/${applicationId}/layouts/${layoutId}`, {
        params: { expectedVersion }
    })
}

export const copyApplicationLayout = async (
    applicationId: string,
    layoutId: string,
    expectedVersion: number
): Promise<ApplicationLayout> => {
    const response = await apiClient.post<unknown>(`/applications/${applicationId}/layouts/${layoutId}/copy`, {
        expectedVersion
    })
    return parseApplicationLayoutItemResponse(response.data)
}

// ============ THEME PRESETS & LAYOUT APPEARANCE ============
// Naming contract (deliberate, no rename): preset CRUD is `*ApplicationThemePreset*`
// (application-scoped resource), while appearance mutations are `*LayoutAppearance*`
// — they act on the `/layouts/{layoutId}/appearance` subresource, mirroring the
// metahubs scope (`applyLayoutAppearance` et al.) one-to-one.

export interface ApplicationThemePresetSummary {
    id: string
    codename: string
    source: 'file' | 'application'
    version: number
    name: Record<string, string>
    description?: Record<string, string> | null
    archived: boolean
    usageCount: number | null
}

export interface ApplicationThemePresetListResult {
    file: ApplicationThemePresetSummary[]
    presets: ApplicationThemePresetSummary[]
}

export interface ApplicationThemePresetRecordDto extends ApplicationThemePresetSummary {
    tokens: unknown
}

export interface ApplicationLayoutAppearanceMutationResult {
    layoutId: string
    version: number
    appearance: ThemeAppearance | null
}

export interface ApplyApplicationLayoutAppearanceInput {
    appearance: ThemeAppearanceDraft
    expectedVersion: number
}

export const listApplicationThemePresets = async (applicationId: string): Promise<ApplicationThemePresetListResult> => {
    // Archived presets are included so the manager dialog can Delete/Export/Copy
    // them; selection surfaces disable archived entries via `preset.archived`.
    const response = await apiClient.get<ApplicationThemePresetListResult>(`/applications/${applicationId}/theme-presets`, {
        params: { includeArchived: true }
    })
    return response.data
}

export interface CreateApplicationThemePresetInput {
    codename: string
    name: Record<string, string>
    description?: Record<string, string>
    tokens: unknown
    /** Provenance when the copy cannot use the same-schema FK (e.g. `metahub:<uuid>`). */
    basePresetCodename?: string
}

export const createApplicationThemePreset = async (
    applicationId: string,
    data: CreateApplicationThemePresetInput
): Promise<ApplicationThemePresetRecordDto> => {
    const response = await apiClient.post<ApplicationThemePresetRecordDto>(`/applications/${applicationId}/theme-presets`, data)
    return response.data
}

export const copyApplicationThemePreset = async (
    applicationId: string,
    presetId: string,
    data: { presetId?: string; codename?: string }
): Promise<ApplicationThemePresetRecordDto> => {
    const response = await apiClient.post<ApplicationThemePresetRecordDto>(
        `/applications/${applicationId}/theme-presets/${presetId}/copy`,
        data
    )
    return response.data
}

export const deleteApplicationThemePreset = async (
    applicationId: string,
    presetId: string,
    expectedVersion: number
): Promise<ApplicationThemePresetRecordDto> => {
    const response = await apiClient.delete<ApplicationThemePresetRecordDto>(`/applications/${applicationId}/theme-presets/${presetId}`, {
        data: { expectedVersion }
    })
    return response.data
}

/** Download the preset file envelope as `<codename>.theme.json`. */
export const exportApplicationThemePreset = async (applicationId: string, presetId: string): Promise<void> => {
    const response = await apiClient.get(`/applications/${applicationId}/theme-presets/${presetId}/export`, { responseType: 'blob' })
    const blob = new Blob([response.data], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    const disposition = response.headers['content-disposition'] ?? ''
    const filenameMatch = disposition.match(/filename\*?="?(?:UTF-8'')?([^";]+)"?/)
    anchor.download = filenameMatch?.[1] ? decodeURIComponent(filenameMatch[1]) : 'theme-preset.json'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
}

/** Apply a draft appearance through the dedicated PATCH; the server resolves tokens. */
export const applyLayoutAppearance = async (
    applicationId: string,
    layoutId: string,
    data: ApplyApplicationLayoutAppearanceInput
): Promise<ApplicationLayoutAppearanceMutationResult> => {
    const response = await apiClient.patch<unknown>(`/applications/${applicationId}/layouts/${layoutId}/appearance`, data)
    return response.data as ApplicationLayoutAppearanceMutationResult
}

export const resetLayoutAppearance = async (
    applicationId: string,
    layoutId: string,
    expectedVersion: number
): Promise<ApplicationLayoutAppearanceMutationResult> => {
    const response = await apiClient.post<unknown>(`/applications/${applicationId}/layouts/${layoutId}/appearance/reset`, {
        expectedVersion
    })
    return response.data as ApplicationLayoutAppearanceMutationResult
}

export const applyLatestLayoutAppearance = async (
    applicationId: string,
    layoutId: string,
    expectedVersion: number
): Promise<ApplicationLayoutAppearanceMutationResult> => {
    const response = await apiClient.post<unknown>(`/applications/${applicationId}/layouts/${layoutId}/appearance/apply-latest`, {
        expectedVersion
    })
    return response.data as ApplicationLayoutAppearanceMutationResult
}

export const listApplicationLayoutWidgets = async (applicationId: string, layoutId: string): Promise<ApplicationLayoutWidget[]> => {
    const response = await apiClient.get<unknown>(`/applications/${applicationId}/layouts/${layoutId}/zone-widgets`)
    return parseApplicationLayoutWidgetItemsResponse(response.data)
}

export const listApplicationLayoutWidgetMetadata = async (
    applicationId: string,
    layoutId: string
): Promise<LayoutWidgetMetadataResponse> => {
    const response = await apiClient.get<unknown>(`/applications/${applicationId}/layouts/${layoutId}/zone-widgets/object`)
    const parsed = layoutWidgetMetadataResponseSchema.safeParse(response.data)
    if (!parsed.success) {
        throw new Error('APPLICATION_LAYOUT_WIDGET_METADATA_INVALID')
    }
    return parsed.data
}

export const listApplicationLayoutWidgetObject = async (
    applicationId: string,
    layoutId: string
): Promise<ApplicationLayoutWidgetDefinition[]> => {
    const metadata = await listApplicationLayoutWidgetMetadata(applicationId, layoutId)
    return metadata.items
}

export const upsertApplicationLayoutWidget = async (
    applicationId: string,
    layoutId: string,
    data: ApplicationLayoutWidgetMutation
): Promise<ApplicationLayoutWidget> => {
    const response = await apiClient.put<unknown>(`/applications/${applicationId}/layouts/${layoutId}/zone-widget`, data)
    return parseApplicationLayoutWidgetItemResponse(response.data)
}

export const updateApplicationLayoutWidgetConfig = async (
    applicationId: string,
    layoutId: string,
    widgetId: string,
    data: ApplicationLayoutWidgetConfigMutation
): Promise<ApplicationLayoutWidget> => {
    const response = await apiClient.patch<unknown>(
        `/applications/${applicationId}/layouts/${layoutId}/zone-widget/${widgetId}/config`,
        data
    )
    return parseApplicationLayoutWidgetItemResponse(response.data)
}

export const updateApplicationLayoutWidgetConfigsBatch = async (
    applicationId: string,
    data: ApplicationLayoutWidgetConfigBatchMutation
): Promise<ApplicationLayoutWidget[]> => {
    const response = await apiClient.patch<unknown>(`/applications/${applicationId}/layouts/zone-widgets/config/batch`, data)
    return parseApplicationLayoutWidgetItemsResponse(response.data)
}

export const resetApplicationLayoutWidgetConfigsBatch = async (
    applicationId: string,
    data: ApplicationLayoutWidgetResetBatchMutation
): Promise<ApplicationLayoutWidget[]> => {
    const response = await apiClient.post<unknown>(`/applications/${applicationId}/layouts/zone-widgets/config/reset`, data)
    return parseApplicationLayoutWidgetItemsResponse(response.data)
}

export const moveApplicationLayoutWidget = async (
    applicationId: string,
    layoutId: string,
    data: ApplicationLayoutWidgetMoveMutation & { targetPlacement?: LayoutLogicalPlacement }
): Promise<ApplicationLayoutWidget> => {
    const response = await apiClient.patch<unknown>(`/applications/${applicationId}/layouts/${layoutId}/zone-widgets/move`, data)
    return parseApplicationLayoutWidgetItemResponse(response.data)
}

export const toggleApplicationLayoutWidget = async (
    applicationId: string,
    layoutId: string,
    widgetId: string,
    data: ApplicationLayoutWidgetToggleMutation
): Promise<ApplicationLayoutWidget> => {
    const response = await apiClient.patch<unknown>(
        `/applications/${applicationId}/layouts/${layoutId}/zone-widget/${widgetId}/toggle-active`,
        data
    )
    return parseApplicationLayoutWidgetItemResponse(response.data)
}

export const deleteApplicationLayoutWidget = async (
    applicationId: string,
    layoutId: string,
    widgetId: string,
    expectedVersion: number
): Promise<void> => {
    await apiClient.delete(`/applications/${applicationId}/layouts/${layoutId}/zone-widget/${widgetId}`, {
        params: { expectedVersion }
    })
}

// ============ APPLICATION MEMBERS ============

export const listApplicationMembers = async (
    applicationId: string,
    params?: PaginationParams
): Promise<PaginatedResponse<ApplicationMember>> => {
    const response = await apiClient.get<{ items: ApplicationMember[]; total: number; limit?: number; offset?: number }>(
        `/applications/${applicationId}/members`,
        {
            params: {
                limit: params?.limit,
                offset: params?.offset,
                sortBy: params?.sortBy,
                sortOrder: params?.sortOrder,
                search: params?.search
            }
        }
    )

    // Backend returns { members, total } in response body (legacy) or { items, total } (list helpers)
    const items = (response.data.items ?? (response.data as { members?: ApplicationMember[] }).members ?? []) as ApplicationMember[]
    const total = response.data.total ?? items.length
    const limit = params?.limit ?? 100
    const offset = params?.offset ?? 0
    const count = items.length

    return {
        items,
        pagination: {
            total,
            limit,
            offset,
            count,
            hasMore: offset + count < total
        }
    }
}

export const inviteApplicationMember = (
    applicationId: string,
    data: { email: string; role: ApplicationAssignableRole; comment?: SimpleLocalizedInput | null; commentPrimaryLocale?: string }
) => apiClient.post<ApplicationMember>(`/applications/${applicationId}/members`, data)

export const updateApplicationMemberRole = (
    applicationId: string,
    memberId: string,
    data: { role: ApplicationAssignableRole; comment?: SimpleLocalizedInput | null; commentPrimaryLocale?: string }
) => apiClient.patch<ApplicationMember>(`/applications/${applicationId}/members/${memberId}`, data)

export const removeApplicationMember = (applicationId: string, memberId: string) =>
    apiClient.delete<void>(`/applications/${applicationId}/members/${memberId}`)

export const getApplicationWorkspaceLimits = async (applicationId: string, locale?: string): Promise<ApplicationWorkspaceLimitItem[]> => {
    const response = await apiClient.get<{ items: ApplicationWorkspaceLimitItem[] }>(`/applications/${applicationId}/settings/limits`, {
        params: locale ? { locale } : undefined
    })
    return response.data.items ?? []
}

export const updateApplicationWorkspaceLimits = async (
    applicationId: string,
    limits: Array<{ objectId: string; maxRows: number | null }>
): Promise<ApplicationWorkspaceLimitItem[]> => {
    const response = await apiClient.put<{ items: ApplicationWorkspaceLimitItem[] }>(`/applications/${applicationId}/settings/limits`, {
        limits
    })
    return response.data.items ?? []
}

export type ApplicationRuntimeWorkspaceList = {
    items: RuntimeWorkspace[]
    total: number
    limit: number
    offset: number
}

export const listApplicationRuntimeWorkspaces = async (
    applicationId: string,
    params?: { limit?: number; offset?: number; search?: string }
): Promise<ApplicationRuntimeWorkspaceList> => {
    const response = await apiClient.get<ApplicationRuntimeWorkspaceList>(`/applications/${applicationId}/runtime/workspaces`, {
        params: {
            limit: params?.limit ?? 100,
            offset: params?.offset ?? 0,
            ...(params?.search?.trim() ? { search: params.search.trim() } : {})
        }
    })

    return {
        items: response.data.items ?? [],
        total: response.data.total ?? 0,
        limit: response.data.limit ?? params?.limit ?? 100,
        offset: response.data.offset ?? params?.offset ?? 0
    }
}

export const getApplicationRuntimeWorkspace = async (applicationId: string, workspaceId: string): Promise<RuntimeWorkspace> => {
    const response = await apiClient.get<RuntimeWorkspace>(
        `/applications/${applicationId}/runtime/workspaces/${encodeURIComponent(workspaceId)}`
    )
    return response.data
}

export const getApplicationPublicEntryWorkspace = async (applicationId: string): Promise<{ workspaceId: string | null }> => {
    const response = await apiClient.get<{ workspaceId: string | null }>(`/applications/${applicationId}/settings/public-entry-workspace`)
    return response.data
}

export const updateApplicationPublicEntryWorkspace = async (
    applicationId: string,
    workspaceId: string | null
): Promise<{ workspaceId: string | null }> => {
    const response = await apiClient.patch<{ workspaceId: string | null }>(
        `/applications/${applicationId}/settings/public-entry-workspace`,
        { workspaceId }
    )
    return response.data
}
