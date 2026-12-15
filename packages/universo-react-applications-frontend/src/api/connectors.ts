import apiClient from './apiClient'
import { Connector, ConnectorLocalizedPayload, PaginationParams, PaginatedResponse } from '../types'
import type {
    ApplicationLayoutChange,
    ApplicationLayoutSyncPolicy,
    ApplicationMigrationStatusResponse,
    ApplicationPublicationCompositionLock,
    WorkspaceModePolicy
} from '@universo-react/types'

/**
 * List connectors for a specific application
 */
export const listConnectors = async (applicationId: string, params?: PaginationParams): Promise<PaginatedResponse<Connector>> => {
    const response = await apiClient.get<{ items: Connector[]; pagination: { total: number; limit: number; offset: number } }>(
        `/applications/${applicationId}/connectors`,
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

    const backendPagination = response.data.pagination
    return {
        items: response.data.items || [],
        pagination: {
            limit: backendPagination?.limit ?? 100,
            offset: backendPagination?.offset ?? 0,
            count: response.data.items?.length ?? 0,
            total: backendPagination?.total ?? 0,
            hasMore: (backendPagination?.offset ?? 0) + (response.data.items?.length ?? 0) < (backendPagination?.total ?? 0)
        }
    }
}

export const getNextPublicationSourceOrder = async (applicationId: string): Promise<{ nextSortOrder: number }> => {
    const response = await apiClient.get<{ nextSortOrder: number }>(`/applications/${applicationId}/connectors/source-order`)
    return response.data
}

/**
 * Get a single connector
 */
export const getConnector = (applicationId: string, connectorId: string) =>
    apiClient.get<Connector>(`/applications/${applicationId}/connectors/${connectorId}`)

/**
 * Create a new connector
 */
export const createConnector = (applicationId: string, data: ConnectorLocalizedPayload) =>
    apiClient.post<Connector>(`/applications/${applicationId}/connectors`, data)

/**
 * Update a connector
 * @param data.expectedVersion - Optional version for optimistic locking. If provided and doesn't match, returns 409 Conflict
 */
export const updateConnector = (
    applicationId: string,
    connectorId: string,
    data: Partial<ConnectorLocalizedPayload> & { expectedVersion?: number }
) => apiClient.patch<Connector>(`/applications/${applicationId}/connectors/${connectorId}`, data)

/**
 * Delete a connector
 */
export const deleteConnector = (applicationId: string, connectorId: string) =>
    apiClient.delete<void>(`/applications/${applicationId}/connectors/${connectorId}`)

// ═══════════════════════════════════════════════════════════════════════════
// Schema Sync API (via metahubs endpoints)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Schema diff response
 */
export interface SchemaDiffResponse {
    sourceCompositionLock?: ApplicationPublicationCompositionLock
    applicationVersion?: number
    sourcePreview?: Array<{
        order: number
        connectorName: unknown
        metahubName: unknown
        publicationName: unknown
        publicationVersionNumber: number | null
    }>
    runtimePolicy?: {
        workspaceMode?: WorkspaceModePolicy
    }
    schemaOptions?: {
        workspaceModeRequested?: 'enabled' | 'not_requested' | null
        acknowledgedIrreversibleWorkspaceEnablementAt?: string
    }
    workspaceMode?: {
        policy: WorkspaceModePolicy
        requested: 'enabled' | 'not_requested' | null
        applicationWorkspacesEnabled: boolean
        effectiveWorkspacesEnabled: boolean
        schemaAlreadyInstalled: boolean
        requiresAcknowledgement: boolean
        canChoose: boolean
    }
    schemaExists: boolean
    schemaName?: string
    diff: {
        hasChanges?: boolean
        hasDestructiveChanges?: boolean
        summary: string
        summaryKey?: string
        summaryParams?: Record<string, unknown>
        additive: string[]
        destructive: string[]
        details?: {
            create?: {
                tables: Array<{
                    id: string
                    codename: string
                    tableName: string | null
                    fields: Array<{
                        id: string
                        codename: string
                        dataType: string
                        isRequired: boolean
                        parentComponentId?: string | null
                    }>
                    recordsCount: number
                    recordsPreview: Array<{
                        id: string
                        data: Record<string, unknown>
                        sortOrder: number
                    }>
                }>
                entityGroups?: Array<{
                    kindKey: string
                    typeCodename?: unknown
                    typeName?: unknown
                    entities: Array<{
                        id: string
                        kind: string
                        codename: unknown
                        name?: unknown
                        tableName?: string | null
                        fields?: Array<{
                            id: string
                            codename: unknown
                            name?: unknown
                            dataType: string
                            isRequired: boolean
                            parentComponentId?: string | null
                        }>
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
                    }>
                }>
            }
            changes?: {
                additive: Array<{
                    type: string
                    description: string
                    entityCodename?: string
                    fieldCodename?: string
                    tableName?: string
                    dataType?: string
                    oldValue?: unknown
                    newValue?: unknown
                }>
                destructive: Array<{
                    type: string
                    description: string
                    entityCodename?: string
                    fieldCodename?: string
                    tableName?: string
                    dataType?: string
                    oldValue?: unknown
                    newValue?: unknown
                }>
            }
            layoutChanges?: ApplicationLayoutChange[]
        }
    }
    message?: string
    messageKey?: string
}

/**
 * Sync response
 */
export interface SchemaSyncResponse {
    status: 'created' | 'synced' | 'migrated' | 'pending_confirmation' | 'no_changes' | 'ui_updated'
    schemaName?: string
    tablesCreated?: string[]
    changesApplied?: number
    message: string
    diff?: {
        summary: string
        additive: string[]
        destructive: string[]
    }
}

/**
 * Publication summary for schema sync operations
 */
export interface PublicationSummary {
    id: string
    metahubId: string
    name: Record<string, string>
    schemaName: string
    schemaStatus: string
}

/**
 * Get publications for a metahub (to find publication ID for sync operations)
 */
export const getMetahubPublications = async (metahubId: string): Promise<{ items: PublicationSummary[]; total: number }> => {
    const response = await apiClient.get<{ items: PublicationSummary[]; total: number }>(`/metahub/${metahubId}/publications`)
    return response.data
}

/**
 * Get schema diff for an application
 * Uses the Application's linked Metahub via Connector
 */
export const getApplicationDiff = async (applicationId: string): Promise<SchemaDiffResponse> => {
    const response = await apiClient.get<SchemaDiffResponse>(`/application/${applicationId}/diff`)
    return response.data
}

/**
 * Sync application schema with linked Metahub configuration
 */
export interface SyncApplicationOptions {
    confirmDestructive?: boolean
    applicationVersion: number
    layoutResolutionPolicy?: ApplicationLayoutSyncPolicy
    schemaOptions?: {
        workspaceModeRequested?: 'enabled' | 'not_requested' | null
        acknowledgeIrreversibleWorkspaceEnablement?: boolean
    }
    sourceCompositionLock: ApplicationPublicationCompositionLock
}

export const syncApplication = async (applicationId: string, options: SyncApplicationOptions): Promise<SchemaSyncResponse> => {
    const response = await apiClient.post<SchemaSyncResponse>(`/application/${applicationId}/sync`, {
        confirmDestructive: options.confirmDestructive ?? false,
        expectedSourceCompositionLock: options.sourceCompositionLock,
        expectedApplicationVersion: options.applicationVersion,
        ...(options.layoutResolutionPolicy ? { layoutResolutionPolicy: options.layoutResolutionPolicy } : {}),
        ...(options.schemaOptions ? { schemaOptions: options.schemaOptions } : {})
    })
    return response.data
}

/**
 * Get migration status for an application (used by ApplicationMigrationGuard)
 */
export const getApplicationMigrationStatus = async (applicationId: string): Promise<ApplicationMigrationStatusResponse> => {
    const response = await apiClient.get<ApplicationMigrationStatusResponse>(`/application/${applicationId}/migrations/status`)
    return response.data
}

// Legacy exports for backward compatibility (deprecated)
export const getConnectorDiff = getApplicationDiff
/**
 * @deprecated Use syncApplication instead
 */
export const syncConnector = (
    _metahubId: string,
    _publicationId: string,
    confirmDestructive: boolean,
    applicationId: string
): Promise<SchemaSyncResponse> => {
    console.warn('syncConnector is deprecated. Use syncApplication instead.')
    return getApplicationDiff(applicationId).then((diff) => {
        if (!diff.sourceCompositionLock || !Number.isSafeInteger(diff.applicationVersion)) {
            throw new Error('Refresh the application publication preview before synchronizing.')
        }
        return syncApplication(applicationId, {
            confirmDestructive,
            applicationVersion: diff.applicationVersion!,
            sourceCompositionLock: diff.sourceCompositionLock
        })
    })
}
