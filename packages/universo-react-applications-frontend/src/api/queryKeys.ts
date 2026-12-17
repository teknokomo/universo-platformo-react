import { QueryClient } from '@tanstack/react-query'
import { normalizeRuntimeLayoutTarget as normalizeSharedRuntimeLayoutTarget } from '@universo-react/utils'
import { PaginationParams, type ApplicationRuntimeLayoutTarget } from '../types'

/**
 * Centralized query key factory for applications
 * Following TanStack Query v5 best practices
 */
export const applicationsQueryKeys = {
    all: ['applications'] as const,

    lists: () => [...applicationsQueryKeys.all, 'list'] as const,

    list: (params?: PaginationParams) => {
        // Normalize params to ensure consistent cache keys
        const normalized = {
            limit: params?.limit ?? 100,
            offset: params?.offset ?? 0,
            sortBy: params?.sortBy ?? 'updated',
            sortOrder: params?.sortOrder ?? 'desc',
            search: params?.search?.trim() || undefined
        }
        return [...applicationsQueryKeys.lists(), normalized] as const
    },

    detail: (id: string) => [...applicationsQueryKeys.all, 'detail', id] as const,

    botBindings: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'bot-bindings'] as const,

    botBindingsList: (applicationId: string) => [...applicationsQueryKeys.botBindings(applicationId), 'list'] as const,

    botBindingDetail: (applicationId: string, bindingId: string) =>
        [...applicationsQueryKeys.botBindings(applicationId), 'detail', bindingId] as const,

    runtimeReference: (applicationRef: string) =>
        [...applicationsQueryKeys.all, 'runtime-reference', applicationRef.trim().toLowerCase()] as const,

    /** Root prefix for invalidating every cached authenticated reference resolution. */
    runtimeReferences: () => [...applicationsQueryKeys.all, 'runtime-reference'] as const,

    members: (id: string) => [...applicationsQueryKeys.detail(id), 'members'] as const,

    membersList: (id: string, params?: PaginationParams) => {
        // Normalize params to ensure consistent cache keys
        const normalized = {
            limit: params?.limit ?? 100,
            offset: params?.offset ?? 0,
            sortBy: params?.sortBy ?? 'created',
            sortOrder: params?.sortOrder ?? 'desc',
            search: params?.search?.trim() || undefined
        }
        return [...applicationsQueryKeys.members(id), 'list', normalized] as const
    },

    // Connectors scoped to a specific application
    connectors: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'connectors'] as const,

    connectorsList: (applicationId: string, params?: PaginationParams) => {
        const normalized = {
            limit: params?.limit ?? 100,
            offset: params?.offset ?? 0,
            sortBy: params?.sortBy ?? 'sortOrder',
            sortOrder: params?.sortOrder ?? 'asc',
            search: params?.search?.trim() || undefined
        }
        return [...applicationsQueryKeys.connectors(applicationId), 'list', normalized] as const
    },

    connectorSourceOrder: (applicationId: string) => [...applicationsQueryKeys.connectors(applicationId), 'source-order'] as const,

    connectorDetail: (applicationId: string, connectorId: string) =>
        [...applicationsQueryKeys.connectors(applicationId), 'detail', connectorId] as const,

    layouts: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'layouts'] as const,

    themePresets: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'themePresets'] as const,

    layoutsList: (applicationId: string, params?: PaginationParams & { scopeEntityId?: string | null }) => {
        const normalized = {
            limit: params?.limit ?? 50,
            offset: params?.offset ?? 0,
            sortBy: params?.sortBy ?? 'sortOrder',
            sortOrder: params?.sortOrder ?? 'asc',
            search: params?.search?.trim() || undefined,
            scopeEntityId: params?.scopeEntityId === null ? null : params?.scopeEntityId?.trim() || undefined
        }
        return [...applicationsQueryKeys.layouts(applicationId), 'list', normalized] as const
    },

    layoutDetail: (applicationId: string, layoutId: string) =>
        [...applicationsQueryKeys.layouts(applicationId), 'detail', layoutId] as const,

    layoutScopes: (applicationId: string, locale = 'en') =>
        [...applicationsQueryKeys.layouts(applicationId), 'scopes', normalizeLocaleForKey(locale)] as const,

    layoutZoneWidgets: (applicationId: string, layoutId: string) =>
        [...applicationsQueryKeys.layoutDetail(applicationId, layoutId), 'zoneWidgets'] as const,

    // Application schema diff (for sync dialog)
    applicationDiff: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'diff'] as const,

    // @deprecated Use applicationDiff instead
    connectorDiff: (applicationId: string, connectorId: string) =>
        [...applicationsQueryKeys.connectorDetail(applicationId, connectorId), 'diff'] as const,

    // Migrations scoped to a specific application
    migrations: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'migrations'] as const,

    migrationsList: (applicationId: string, params?: { limit?: number; offset?: number }) => {
        const normalized = {
            limit: params?.limit ?? 50,
            offset: params?.offset ?? 0
        }
        return [...applicationsQueryKeys.migrations(applicationId), 'list', normalized] as const
    },

    migrationDetail: (applicationId: string, migrationId: string) =>
        [...applicationsQueryKeys.migrations(applicationId), 'detail', migrationId] as const,

    migrationAnalysis: (applicationId: string, migrationId: string) =>
        [...applicationsQueryKeys.migrations(applicationId), 'analysis', migrationId] as const,

    migrationStatus: (applicationId: string) => [...applicationsQueryKeys.migrations(applicationId), 'status'] as const,

    runtimeTable: (
        applicationId: string,
        params?: {
            limit?: number
            offset?: number
            locale?: string
            objectCollectionId?: string
            sectionId?: string
            workspaceId?: string | null
        }
    ) => {
        const resolvedSectionId = params?.sectionId ?? params?.objectCollectionId
        const normalized = {
            limit: params?.limit ?? 50,
            offset: params?.offset ?? 0,
            locale: params?.locale ?? 'en',
            objectCollectionId: resolvedSectionId ?? 'default',
            ...(params?.workspaceId?.trim() ? { workspaceId: params.workspaceId.trim() } : {})
        }
        return [...applicationsQueryKeys.detail(applicationId), 'runtime', normalized] as const
    },

    /** Prefix key for all runtime queries of an application (for broad invalidation). */
    runtimeAll: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'runtime'] as const,

    /** Target-aware identity for effective-layout reads; recordKey selects content, not layout. */
    runtimeEffectiveLayout: (applicationId: string, target?: ApplicationRuntimeLayoutTarget) =>
        [
            ...applicationsQueryKeys.detail(applicationId),
            'runtime',
            'effective-layout',
            normalizeSharedRuntimeLayoutTarget(target)
        ] as const,

    /** Key for fetching a single runtime row (raw data for edit forms). */
    runtimeRow: (applicationId: string, rowId: string, workspaceId?: string | null) =>
        [
            ...applicationsQueryKeys.detail(applicationId),
            'runtime',
            'row',
            rowId,
            ...(workspaceId?.trim() ? [workspaceId.trim()] : [])
        ] as const,
    settings: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'settings'] as const,
    settingsLimits: (applicationId: string, locale = 'en') =>
        [...applicationsQueryKeys.settings(applicationId), 'limits', normalizeLocaleForKey(locale)] as const,
    publicEntryWorkspace: (applicationId: string) => [...applicationsQueryKeys.settings(applicationId), 'public-entry-workspace'] as const,
    runtimeWorkspaces: (applicationId: string) => [...applicationsQueryKeys.detail(applicationId), 'runtime', 'workspaces'] as const
}

const normalizeLocaleForKey = (locale: string) => locale.split(/[-_]/)[0]?.toLowerCase() || 'en'

/**
 * Helper functions for cache invalidation
 */
export const invalidateApplicationsQueries = {
    all: (queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.all }),

    lists: (queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.lists() }),

    detail: (queryClient: QueryClient, id: string) => queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.detail(id) })
}

// Backwards-compatible helper used by ApplicationMembers page
export const invalidateApplicationMembers = (queryClient: QueryClient, applicationId: string) =>
    queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.members(applicationId) })

export const invalidateConnectorsQueries = {
    all: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.connectors(applicationId) }),

    lists: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.connectorsList(applicationId) }),

    detail: (queryClient: QueryClient, applicationId: string, connectorId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.connectorDetail(applicationId, connectorId) })
}

export const invalidateApplicationLayoutsQueries = {
    all: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.layouts(applicationId) }),

    lists: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.layouts(applicationId) }),

    detail: (queryClient: QueryClient, applicationId: string, layoutId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.layoutDetail(applicationId, layoutId) })
}

export const invalidateApplicationRuntimeQueries = {
    all: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.runtimeAll(applicationId) })
}

export const invalidateMigrationsQueries = {
    all: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.migrations(applicationId) }),

    lists: (queryClient: QueryClient, applicationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.migrationsList(applicationId) }),

    detail: (queryClient: QueryClient, applicationId: string, migrationId: string) =>
        queryClient.invalidateQueries({ queryKey: applicationsQueryKeys.migrationDetail(applicationId, migrationId) })
}
