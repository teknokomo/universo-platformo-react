import type { VersatileLocalizedContent } from '../../../types'
import { apiClient } from '../../shared'

export type MetahubSourceUpdatePolicy = 'pinned' | 'track'
export type MetahubSourceAvailability = 'available' | 'unavailable'

export interface MetahubSourceDependency {
    id: string
    parentMetahubId: string
    namespace: string
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
    updatePolicy: MetahubSourceUpdatePolicy
    isRequired: boolean
    sortOrder: number
    version: number
    createdAt: string
    updatedAt: string
    sourceName: VersatileLocalizedContent | null
    sourceCodename: VersatileLocalizedContent | null
    publicationName: VersatileLocalizedContent | null
    publicationVersionNumber: number | null
    latestPublicationVersionId: string | null
    latestPublicationVersionNumber: number | null
    hasUpdate: boolean
    availability: MetahubSourceAvailability
}

export interface MetahubSourceDependenciesListResponse {
    items: MetahubSourceDependency[]
}

export interface AddMetahubSourceDependencyPayload {
    publicationId: string
    publicationVersionId: string
    namespace: string
    updatePolicy: MetahubSourceUpdatePolicy
    isRequired: boolean
    sortOrder: number
}

export interface UpdateMetahubSourceDependencyPayload {
    expectedVersion: number
    previewFingerprint?: string
    namespace?: string
    updatePolicy?: MetahubSourceUpdatePolicy
    isRequired?: boolean
    sortOrder?: number
    refreshLatest?: boolean
}

export interface MetahubSourceUpdatePreview {
    previewFingerprint: string
    changed: boolean
    currentVersionNumber: number
    targetVersionNumber: number
    impact: {
        entities: SourceUpdateImpactCategory
        fields: SourceUpdateImpactCategory
        seedRecords: SourceUpdateImpactCategory
        modules: SourceUpdateImpactCategory
        layouts: SourceUpdateImpactCategory
        runtimeData: 'preserved_until_application_sync' | 'destructive_schema_changes'
        localSettings: 'preserved'
    }
}

export interface SourceUpdateImpactCategory {
    added: number
    changed: number
    removed: number
    examples: {
        added: string[]
        changed: string[]
        removed: string[]
    }
}

export const listMetahubSourceDependencies = async (metahubId: string): Promise<MetahubSourceDependenciesListResponse> => {
    const response = await apiClient.get<MetahubSourceDependenciesListResponse>('/metahub/' + metahubId + '/sources')
    return response.data
}

export const addMetahubSourceDependency = async (
    metahubId: string,
    payload: AddMetahubSourceDependencyPayload
): Promise<{ item: MetahubSourceDependency }> => {
    const response = await apiClient.post<{ item: MetahubSourceDependency }>('/metahub/' + metahubId + '/sources', payload)
    return response.data
}

export const updateMetahubSourceDependency = async (
    metahubId: string,
    dependencyId: string,
    payload: UpdateMetahubSourceDependencyPayload
): Promise<{ item: MetahubSourceDependency }> => {
    const response = await apiClient.patch<{ item: MetahubSourceDependency }>('/metahub/' + metahubId + '/sources/' + dependencyId, payload)
    return response.data
}

export const previewMetahubSourceDependencyUpdate = async (
    metahubId: string,
    dependencyId: string,
    payload: { expectedVersion: number; refreshLatest: true }
): Promise<MetahubSourceUpdatePreview> => {
    const response = await apiClient.post<MetahubSourceUpdatePreview>(
        '/metahub/' + metahubId + '/sources/' + dependencyId + '/preview-update',
        payload
    )
    return response.data
}

export const removeMetahubSourceDependency = async (
    metahubId: string,
    dependencyId: string,
    payload: { expectedVersion: number }
): Promise<void> => {
    await apiClient.delete('/metahub/' + metahubId + '/sources/' + dependencyId, { data: payload })
}
