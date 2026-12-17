import { useQuery, UseQueryResult, QueryKey, keepPreviousData as keepPreviousDataPlaceholder } from '@tanstack/react-query'
import { useMemo, useState, useCallback } from 'react'
import type { PaginationParams, PaginatedResponse, PaginationState, PaginationActions } from '../types/pagination'

export interface UsePaginatedParams<TSortBy extends string = string> {
    /**
     * Query key factory function that generates cache keys with params
     */
    queryKeyFn: (params: PaginationParams) => QueryKey

    /**
     * API function that fetches paginated data
     */
    queryFn: (params: PaginationParams) => Promise<PaginatedResponse<unknown>>

    /**
     * Initial items per page (defaults to 20)
     */
    initialLimit?: number

    /**
     * Initial page number (1-based)
     */
    initialPage?: number

    /**
     * Initial sort field
     */
    sortBy?: TSortBy

    /**
     * Initial sort direction
     */
    sortOrder?: 'asc' | 'desc'

    /**
     * Initial search query
     */
    search?: string

    /**
     * Whether to enable the query immediately
     */
    enabled?: boolean

    /**
     * Cache time in milliseconds
     */
    staleTime?: number

    /**
     * Keep previous page data while query key is changing.
     * Disable for scoped views to avoid showing stale entities during navigation.
     */
    keepPreviousDataOnQueryKeyChange?: boolean
}

export interface UsePaginatedReturn<TData> {
    // Data
    data: TData[]
    pagination: PaginationState
    meta?: Record<string, unknown>

    // State
    isLoading: boolean
    isFetching: boolean
    isPending: boolean
    isError: boolean
    error: Error | null

    // Actions
    actions: PaginationActions
}

/**
 * Universal pagination hook for TanStack Query v5
 *
 * @example
 * ```typescript
 * const { data, pagination, isLoading, actions } = usePaginated({
 *   queryKeyFn: (params) => ['metaverses', 'list', params],
 *   queryFn: (params) => metaversesApi.listMetaverses(params),
 *   initialLimit: 20,
 *   sortBy: 'updated',
 *   sortOrder: 'desc'
 * })
 * ```
 */
interface HttpStatusError extends Error {
    response?: {
        status?: number
    }
}

export function usePaginated<TData = unknown, TSortBy extends string = string>(
    params: UsePaginatedParams<TSortBy>
): UsePaginatedReturn<TData> {
    const {
        queryKeyFn,
        queryFn,
        initialLimit = 20,
        initialPage = 1,
        sortBy = 'updated' as TSortBy,
        sortOrder = 'desc',
        search: initialSearch = '',
        enabled = true,
        staleTime = 5 * 60 * 1000, // 5 minutes default
        keepPreviousDataOnQueryKeyChange = true
    } = params

    // Local state for pagination
    const [currentPage, setCurrentPage] = useState(initialPage)
    const [pageSize, setPageSizeState] = useState(initialLimit)
    const [searchQuery, setSearchQuery] = useState(initialSearch)
    const [currentSort, setCurrentSort] = useState({ sortBy: sortBy as string, sortOrder })

    // Calculate offset from page number
    const offset = useMemo(() => (currentPage - 1) * pageSize, [currentPage, pageSize])

    // Build query params
    const queryParams: PaginationParams = useMemo(
        () => ({
            limit: pageSize,
            offset,
            sortBy: currentSort.sortBy,
            sortOrder: currentSort.sortOrder,
            search: searchQuery || undefined
        }),
        [pageSize, offset, currentSort, searchQuery]
    )

    // Main query
    const query: UseQueryResult<PaginatedResponse<TData>, Error> = useQuery({
        queryKey: queryKeyFn(queryParams),
        queryFn: () => queryFn(queryParams) as Promise<PaginatedResponse<TData>>,
        enabled,
        staleTime,
        placeholderData: keepPreviousDataOnQueryKeyChange ? keepPreviousDataPlaceholder : undefined,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retryOnMount: false,
        retry: (failureCount: number, error: HttpStatusError) => {
            const status = error?.response?.status
            // Do not amplify backend overload/auth/client errors with retries.
            if (typeof status === 'number' && [400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504].includes(status)) return false
            // Keep only a single retry for transient network-level errors without HTTP status.
            return failureCount < 1
        }
    })

    // Pagination calculations
    const totalPages = useMemo(() => {
        if (!query.data) return 0
        return Math.ceil(query.data.pagination.total / pageSize)
    }, [query.data, pageSize])

    const hasNextPage = useMemo(() => currentPage < totalPages, [currentPage, totalPages])
    const hasPreviousPage = useMemo(() => currentPage > 1, [currentPage])

    // Actions (optimized with functional updates to minimize dependencies)
    const goToPage = useCallback(
        (page: number) => {
            setCurrentPage((prevPage) => {
                const clampedPage = Math.max(1, Math.min(page, totalPages || 1))
                if (clampedPage === prevPage) return prevPage
                return clampedPage
            })
        },
        [totalPages]
    )

    const nextPage = useCallback(() => {
        if (hasNextPage) {
            setCurrentPage((prev) => prev + 1)
        }
    }, [hasNextPage])

    const previousPage = useCallback(() => {
        if (hasPreviousPage) {
            setCurrentPage((prev) => prev - 1)
        }
    }, [hasPreviousPage])

    const setSearch = useCallback((search: string) => {
        setSearchQuery((prevSearch) => (prevSearch === search ? prevSearch : search))
        setCurrentPage(1) // Reset to first page on search
    }, [])

    const setSort = useCallback((sortBy: string, sortOrder: 'asc' | 'desc') => {
        setCurrentSort({ sortBy, sortOrder })
        setCurrentPage(1) // Reset to first page on sort change
    }, [])

    const setPageSize = useCallback((newPageSize: number) => {
        setPageSizeState((prevSize) => (prevSize === newPageSize ? prevSize : newPageSize))
        setCurrentPage(1) // Reset to first page when changing page size
    }, [])

    // Memoize actions object to prevent unnecessary re-renders
    const actions = useMemo<PaginationActions>(
        () => ({
            goToPage,
            nextPage,
            previousPage,
            setSearch,
            setSort,
            setPageSize
        }),
        [goToPage, nextPage, previousPage, setSearch, setSort, setPageSize]
    )

    return {
        data: query.data?.items ?? [],
        pagination: {
            currentPage,
            pageSize,
            totalItems: query.data?.pagination.total ?? 0,
            totalPages,
            hasNextPage,
            hasPreviousPage,
            search: searchQuery
        },
        meta: (query.data as { meta?: Record<string, unknown> } | undefined)?.meta,
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        isPending: query.isPending,
        isError: query.isError,
        error: query.error,
        actions
    }
}
