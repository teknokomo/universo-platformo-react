import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
    apiClient: {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn()
    }
}))

vi.mock('../../../shared', () => ({ apiClient: mocks.apiClient }))

import {
    addMetahubSourceDependency,
    listMetahubSourceDependencies,
    removeMetahubSourceDependency,
    updateMetahubSourceDependency
} from '../metahubSources'

describe('metahub source dependency API', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('lists dependencies through the metahub sources endpoint', async () => {
        const response = { items: [] }
        mocks.apiClient.get.mockResolvedValue({ data: response })

        await expect(listMetahubSourceDependencies('metahub-a')).resolves.toEqual(response)
        expect(mocks.apiClient.get).toHaveBeenCalledWith('/metahub/metahub-a/sources')
    })

    it('creates a dependency with the selected publication, version, and policies', async () => {
        const payload = {
            publicationId: 'publication-a',
            publicationVersionId: 'version-a',
            namespace: 'shared.catalog',
            updatePolicy: 'track' as const,
            isRequired: true,
            sortOrder: 2
        }
        const response = { item: { id: 'dependency-a' } }
        mocks.apiClient.post.mockResolvedValue({ data: response })

        await expect(addMetahubSourceDependency('metahub-a', payload)).resolves.toEqual(response)
        expect(mocks.apiClient.post).toHaveBeenCalledWith('/metahub/metahub-a/sources', payload)
    })

    it('refreshes a tracked dependency with optimistic version control', async () => {
        const payload = { expectedVersion: 4, refreshLatest: true }
        const response = { item: { id: 'dependency-a', version: 5 } }
        mocks.apiClient.patch.mockResolvedValue({ data: response })

        await expect(updateMetahubSourceDependency('metahub-a', 'dependency-a', payload)).resolves.toEqual(response)
        expect(mocks.apiClient.patch).toHaveBeenCalledWith('/metahub/metahub-a/sources/dependency-a', payload)
    })

    it('removes a dependency using the expected version in the DELETE body', async () => {
        mocks.apiClient.delete.mockResolvedValue({ status: 204 })

        await removeMetahubSourceDependency('metahub-a', 'dependency-a', { expectedVersion: 7 })
        expect(mocks.apiClient.delete).toHaveBeenCalledWith('/metahub/metahub-a/sources/dependency-a', {
            data: { expectedVersion: 7 }
        })
    })
})
