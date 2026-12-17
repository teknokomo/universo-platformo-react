import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
    addMetahubSourceDependency,
    listMetahubSourceDependencies,
    previewMetahubSourceDependencyUpdate,
    removeMetahubSourceDependency,
    updateMetahubSourceDependency
} from '../api'
import type { AddMetahubSourceDependencyPayload, UpdateMetahubSourceDependencyPayload } from '../api'
import { metahubsQueryKeys } from '../../shared'

export const metahubSourceDependenciesQueryKey = (metahubId: string) => [...metahubsQueryKeys.detail(metahubId), 'sources'] as const

interface UseMetahubSourceDependenciesOptions {
    enabled?: boolean
}

export function useMetahubSourceDependencies(metahubId: string, options?: UseMetahubSourceDependenciesOptions) {
    const enabled = options?.enabled ?? true

    return useQuery({
        queryKey: metahubSourceDependenciesQueryKey(metahubId),
        queryFn: () => listMetahubSourceDependencies(metahubId),
        enabled: enabled && Boolean(metahubId),
        staleTime: 30_000
    })
}

interface AddSourceMutationVariables {
    metahubId: string
    payload: AddMetahubSourceDependencyPayload
}

interface UpdateSourceMutationVariables {
    metahubId: string
    dependencyId: string
    payload: UpdateMetahubSourceDependencyPayload
}

interface PreviewSourceUpdateMutationVariables {
    metahubId: string
    dependencyId: string
    payload: { expectedVersion: number; refreshLatest: true }
}

interface RemoveSourceMutationVariables {
    metahubId: string
    dependencyId: string
    expectedVersion: number
}

const invalidateSourceQueries = async (queryClient: ReturnType<typeof useQueryClient>, metahubId: string) => {
    await Promise.all([
        queryClient.invalidateQueries({ queryKey: metahubSourceDependenciesQueryKey(metahubId) }),
        queryClient.invalidateQueries({ queryKey: metahubsQueryKeys.detail(metahubId) })
    ])
}

export function useAddMetahubSourceDependency() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: ({ metahubId, payload }: AddSourceMutationVariables) => addMetahubSourceDependency(metahubId, payload),
        onSuccess: async (_result, variables) => invalidateSourceQueries(queryClient, variables.metahubId)
    })
}

export function useUpdateMetahubSourceDependency() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: ({ metahubId, dependencyId, payload }: UpdateSourceMutationVariables) =>
            updateMetahubSourceDependency(metahubId, dependencyId, payload),
        onSuccess: async (_result, variables) => invalidateSourceQueries(queryClient, variables.metahubId)
    })
}

export function usePreviewMetahubSourceDependencyUpdate() {
    return useMutation({
        mutationFn: ({ metahubId, dependencyId, payload }: PreviewSourceUpdateMutationVariables) =>
            previewMetahubSourceDependencyUpdate(metahubId, dependencyId, payload)
    })
}

export function useRemoveMetahubSourceDependency() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: ({ metahubId, dependencyId, expectedVersion }: RemoveSourceMutationVariables) =>
            removeMetahubSourceDependency(metahubId, dependencyId, { expectedVersion }),
        onSuccess: async (_result, variables) => invalidateSourceQueries(queryClient, variables.metahubId)
    })
}
