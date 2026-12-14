const mockFindMetahubById = jest.fn()
const mockFindPublicationById = jest.fn()
const mockFindPublicationVersionById = jest.fn()
const mockListMetahubSourceDependencies = jest.fn()
const mockLockMetahubSourceGraph = jest.fn()
const mockEnsureMetahubAccess = jest.fn()

jest.mock('../../persistence', () => ({
    __esModule: true,
    findMetahubById: (...args: unknown[]) => mockFindMetahubById(...args),
    findPublicationById: (...args: unknown[]) => mockFindPublicationById(...args),
    findPublicationVersionById: (...args: unknown[]) => mockFindPublicationVersionById(...args),
    listMetahubSourceDependencies: (...args: unknown[]) => mockListMetahubSourceDependencies(...args),
    lockMetahubSourceGraph: (...args: unknown[]) => mockLockMetahubSourceGraph(...args)
}))

jest.mock('../../domains/shared/guards', () => ({
    __esModule: true,
    ensureMetahubAccess: (...args: unknown[]) => mockEnsureMetahubAccess(...args)
}))

import { captureMetahubPublicationSourceSnapshot } from '../../domains/publications/services/metahubPublicationSourceSnapshot'
import type { MetahubSnapshot } from '../../domains/publications/services/SnapshotSerializer'

const actorId = '123e4567-e89b-42d3-a456-426614174001'
const parentMetahubId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f902'
const sourceMetahubId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f903'
const publicationId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f904'
const versionId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f905'
const snapshotHash = 'a'.repeat(64)

const executor = { query: jest.fn() } as any
const snapshot = { version: 1, metahubId: parentMetahubId, entities: {} } as MetahubSnapshot

describe('captureMetahubPublicationSourceSnapshot', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockFindMetahubById.mockImplementation(async (_executor, id: string) =>
            id === parentMetahubId
                ? {
                      id,
                      codename: { en: 'Production Core', _primary: 'en' },
                      _uplCreatedBy: actorId,
                      _appOwnerId: null
                  }
                : { id, codename: { en: 'Source' }, _uplCreatedBy: actorId, _appOwnerId: null }
        )
        mockFindPublicationById.mockResolvedValue({ id: publicationId, metahubId: sourceMetahubId })
        mockFindPublicationVersionById.mockResolvedValue({ id: versionId, publicationId, snapshotHash })
        mockListMetahubSourceDependencies.mockResolvedValue([
            {
                namespace: 'shared.catalog',
                sourceMetahubId,
                publicationId,
                publicationVersionId: versionId,
                snapshotHash,
                isRequired: true
            }
        ])
        mockEnsureMetahubAccess.mockResolvedValue(undefined)
    })

    it('captures the exact dependency versions under the shared graph lock', async () => {
        const result = await captureMetahubPublicationSourceSnapshot(executor, parentMetahubId, actorId, snapshot)

        expect(mockLockMetahubSourceGraph).toHaveBeenCalledWith(executor)
        expect(mockEnsureMetahubAccess).toHaveBeenCalledWith(executor, actorId, sourceMetahubId)
        expect(result.sourceGraph).toEqual({
            schemaVersion: 1,
            sourceId: parentMetahubId,
            namespace: 'metahub.production.core',
            owner: { kind: 'user', id: actorId },
            dependencies: [
                {
                    sourceId: sourceMetahubId,
                    namespace: 'shared.catalog',
                    sourceMetahubId,
                    publicationId,
                    publicationVersionId: versionId,
                    snapshotHash,
                    required: true
                }
            ]
        })
    })

    it('fails closed if a linked version no longer matches its pinned snapshot hash', async () => {
        mockFindPublicationVersionById.mockResolvedValue({ id: versionId, publicationId, snapshotHash: 'b'.repeat(64) })

        await expect(captureMetahubPublicationSourceSnapshot(executor, parentMetahubId, actorId, snapshot)).rejects.toThrow(
            'METAHUB_SOURCE_DEPENDENCY_UNAVAILABLE'
        )
    })
})
