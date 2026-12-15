const mockCreateMetahubSourceDependency = jest.fn()
const mockFindMetahubById = jest.fn()
const mockFindMetahubSourceDependency = jest.fn()
const mockFindPublicationById = jest.fn()
const mockFindPublicationVersionById = jest.fn()
const mockHasMetahubSourceDependents = jest.fn()
const mockInsertMetahubSourceDependencyAudit = jest.fn()
const mockListMetahubSourceDependencies = jest.fn()
const mockSoftDeleteMetahubSourceDependency = jest.fn()
const mockUpdateMetahubSourceDependency = jest.fn()
const mockWithMetahubSourceGraphLock = jest.fn()
const mockEnsureMetahubAccess = jest.fn()
const mockGetRequestDbExecutor = jest.fn()
const mockResolveUserId = jest.fn()

jest.mock('../../persistence', () => ({
    __esModule: true,
    createMetahubSourceDependency: (...args: unknown[]) => mockCreateMetahubSourceDependency(...args),
    findMetahubById: (...args: unknown[]) => mockFindMetahubById(...args),
    findMetahubSourceDependency: (...args: unknown[]) => mockFindMetahubSourceDependency(...args),
    findPublicationById: (...args: unknown[]) => mockFindPublicationById(...args),
    findPublicationVersionById: (...args: unknown[]) => mockFindPublicationVersionById(...args),
    hasMetahubSourceDependents: (...args: unknown[]) => mockHasMetahubSourceDependents(...args),
    insertMetahubSourceDependencyAudit: (...args: unknown[]) => mockInsertMetahubSourceDependencyAudit(...args),
    listMetahubSourceDependencies: (...args: unknown[]) => mockListMetahubSourceDependencies(...args),
    softDeleteMetahubSourceDependency: (...args: unknown[]) => mockSoftDeleteMetahubSourceDependency(...args),
    updateMetahubSourceDependency: (...args: unknown[]) => mockUpdateMetahubSourceDependency(...args),
    withMetahubSourceGraphLock: (...args: unknown[]) => mockWithMetahubSourceGraphLock(...args)
}))

jest.mock('../../utils', () => ({
    __esModule: true,
    getRequestDbExecutor: (...args: unknown[]) => mockGetRequestDbExecutor(...args)
}))

jest.mock('../../domains/shared/guards', () => ({
    __esModule: true,
    ensureMetahubAccess: (...args: unknown[]) => mockEnsureMetahubAccess(...args)
}))

jest.mock('../../domains/shared/routeAuth', () => ({
    __esModule: true,
    resolveUserId: (...args: unknown[]) => mockResolveUserId(...args)
}))

import { createMetahubSourceDependenciesController } from '../../domains/metahubs/controllers/metahubSourceDependenciesController'

const actorId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f901'
const metahubId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f902'
const dependencyId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f903'
const sourceMetahubId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f904'
const publicationId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f905'
const versionId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f906'
const latestVersionId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f907'
const snapshotHash = 'a'.repeat(64)
const latestSnapshotHash = 'b'.repeat(64)
const executor = { query: jest.fn() } as any

const dependency = {
    id: dependencyId,
    parentMetahubId: metahubId,
    namespace: 'shared.catalog',
    sourceMetahubId,
    publicationId,
    publicationVersionId: versionId,
    snapshotHash,
    updatePolicy: 'track' as const,
    isRequired: true,
    sortOrder: 0,
    version: 2,
    createdAt: new Date(0),
    createdBy: actorId,
    updatedAt: new Date(0),
    updatedBy: actorId
}

const makeResponse = () => {
    const response: Record<string, any> = { statusCode: 200, body: undefined }
    response.status = jest.fn((statusCode: number) => {
        response.statusCode = statusCode
        return response
    })
    response.json = jest.fn((body: unknown) => {
        response.body = body
        return response
    })
    response.send = jest.fn((body?: unknown) => {
        response.body = body
        return response
    })
    return response
}

describe('Metahub source dependency controller updates', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockResolveUserId.mockReturnValue(actorId)
        mockGetRequestDbExecutor.mockReturnValue(executor)
        mockEnsureMetahubAccess.mockResolvedValue(undefined)
        mockWithMetahubSourceGraphLock.mockImplementation(async (_executor, operation) => operation(executor))
        mockFindMetahubSourceDependency.mockResolvedValue(dependency)
        mockFindPublicationById.mockResolvedValue({ id: publicationId, metahubId: sourceMetahubId, activeVersionId: latestVersionId })
        mockFindPublicationVersionById.mockImplementation(async (_executor, requestedVersionId) =>
            requestedVersionId === versionId
                ? {
                      id: versionId,
                      publicationId,
                      snapshotHash,
                      versionNumber: 3,
                      snapshotJson: { metahubId: sourceMetahubId, entities: {} }
                  }
                : {
                      id: latestVersionId,
                      publicationId,
                      snapshotHash: latestSnapshotHash,
                      versionNumber: 4,
                      snapshotJson: { metahubId: sourceMetahubId, entities: {} }
                  }
        )
        mockUpdateMetahubSourceDependency.mockImplementation(async (_executor, input) => ({
            ...dependency,
            publicationVersionId: input.publicationVersionId,
            snapshotHash: input.snapshotHash,
            updatePolicy: input.updatePolicy,
            version: dependency.version + 1
        }))
        mockHasMetahubSourceDependents.mockResolvedValue(false)
        mockSoftDeleteMetahubSourceDependency.mockResolvedValue(dependency)
        mockInsertMetahubSourceDependencyAudit.mockResolvedValue(undefined)
    })

    it('removes a source dependency after excluding the current edge from the dependent probe', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const response = makeResponse()

        await controller.remove(
            {
                params: { metahubId, dependencyId },
                body: { expectedVersion: dependency.version }
            } as any,
            response as any
        )

        expect(mockHasMetahubSourceDependents).toHaveBeenCalledWith(executor, sourceMetahubId, dependencyId)
        expect(mockSoftDeleteMetahubSourceDependency).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({
                parentMetahubId: metahubId,
                dependencyId,
                expectedVersion: dependency.version,
                userId: actorId
            })
        )
        expect(mockInsertMetahubSourceDependencyAudit).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({ eventType: 'unlinked', dependencyId })
        )
        expect(response.statusCode).toBe(204)
    })

    it('blocks unlink when another active dependency still references the source metahub', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const response = makeResponse()
        mockHasMetahubSourceDependents.mockResolvedValue(true)

        await controller.remove(
            {
                params: { metahubId, dependencyId },
                body: { expectedVersion: dependency.version }
            } as any,
            response as any
        )

        expect(response.statusCode).toBe(409)
        expect(response.body).toEqual({ error: 'METAHUB_SOURCE_DEPENDENTS_REQUIRE_REVIEW' })
        expect(mockSoftDeleteMetahubSourceDependency).not.toHaveBeenCalled()
        expect(mockInsertMetahubSourceDependencyAudit).not.toHaveBeenCalled()
    })

    it('refreshes a tracked source to the exact active publication version and audits the lock change', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const previewResponse = makeResponse()

        await controller.previewUpdate(
            {
                params: { metahubId, dependencyId },
                body: { expectedVersion: dependency.version, refreshLatest: true }
            } as any,
            previewResponse as any
        )

        expect(previewResponse.statusCode).toBe(200)
        expect(previewResponse.body).toMatchObject({
            previewFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
            changed: true,
            currentVersionNumber: 3,
            targetVersionNumber: 4,
            impact: {
                entities: { added: 0, changed: 0, removed: 0 },
                fields: { added: 0, changed: 0, removed: 0 },
                seedRecords: { added: 0, changed: 0, removed: 0 },
                modules: { added: 0, changed: 0, removed: 0 },
                layouts: { added: 0, changed: 0, removed: 0 },
                runtimeData: 'preserved_until_application_sync',
                localSettings: 'preserved'
            }
        })

        const response = makeResponse()

        await controller.update(
            {
                params: { metahubId, dependencyId },
                body: {
                    expectedVersion: dependency.version,
                    refreshLatest: true,
                    previewFingerprint: previewResponse.body.previewFingerprint
                }
            } as any,
            response as any
        )

        expect(mockUpdateMetahubSourceDependency).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({
                parentMetahubId: metahubId,
                dependencyId,
                expectedVersion: dependency.version,
                publicationVersionId: latestVersionId,
                snapshotHash: latestSnapshotHash,
                updatePolicy: 'track'
            })
        )
        expect(mockInsertMetahubSourceDependencyAudit).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({ eventType: 'updated', dependencyId })
        )
        expect(response.statusCode).toBe(200)
    })

    it('rejects an update that was not confirmed with its preview fingerprint', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const response = makeResponse()

        await controller.update(
            {
                params: { metahubId, dependencyId },
                body: { expectedVersion: dependency.version, refreshLatest: true }
            } as any,
            response as any
        )

        expect(response.statusCode).toBe(409)
        expect(response.body).toEqual({ error: 'METAHUB_SOURCE_PREVIEW_STALE' })
        expect(mockUpdateMetahubSourceDependency).not.toHaveBeenCalled()
        expect(mockInsertMetahubSourceDependencyAudit).not.toHaveBeenCalled()
    })

    it('rejects a preview after the active publication lock changes', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const previewResponse = makeResponse()

        await controller.previewUpdate(
            {
                params: { metahubId, dependencyId },
                body: { expectedVersion: dependency.version, refreshLatest: true }
            } as any,
            previewResponse as any
        )

        mockFindPublicationById.mockResolvedValue({
            id: publicationId,
            metahubId: sourceMetahubId,
            activeVersionId: '018f14e7-7b6a-7c70-9f60-31b7dfc6f908'
        })
        mockFindPublicationVersionById.mockImplementation(async (_executor, requestedVersionId) =>
            requestedVersionId === versionId
                ? {
                      id: versionId,
                      publicationId,
                      snapshotHash,
                      versionNumber: 3,
                      snapshotJson: { metahubId: sourceMetahubId, entities: {} }
                  }
                : {
                      id: '018f14e7-7b6a-7c70-9f60-31b7dfc6f908',
                      publicationId,
                      snapshotHash: 'd'.repeat(64),
                      versionNumber: 5,
                      snapshotJson: { metahubId: sourceMetahubId, entities: {} }
                  }
        )

        const response = makeResponse()
        await controller.update(
            {
                params: { metahubId, dependencyId },
                body: {
                    expectedVersion: dependency.version,
                    refreshLatest: true,
                    previewFingerprint: previewResponse.body.previewFingerprint
                }
            } as any,
            response as any
        )

        expect(response.statusCode).toBe(409)
        expect(response.body).toEqual({ error: 'METAHUB_SOURCE_PREVIEW_STALE' })
        expect(mockUpdateMetahubSourceDependency).not.toHaveBeenCalled()
    })

    it('does not advance a pinned source when refresh is requested', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const response = makeResponse()
        mockFindMetahubSourceDependency.mockResolvedValue({ ...dependency, updatePolicy: 'pinned' })

        await controller.update(
            {
                params: { metahubId, dependencyId },
                body: { expectedVersion: dependency.version, refreshLatest: true }
            } as any,
            response as any
        )

        expect(response.statusCode).toBe(409)
        expect(response.body).toEqual({ error: 'METAHUB_SOURCE_PINNED_UPDATE_NOT_ALLOWED' })
        expect(mockUpdateMetahubSourceDependency).not.toHaveBeenCalled()
    })
})

describe('Metahub source dependency listing privacy', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockResolveUserId.mockReturnValue(actorId)
        mockGetRequestDbExecutor.mockReturnValue(executor)
        mockEnsureMetahubAccess.mockImplementation(async (_executor, _userId, requestedMetahubId) => {
            if (requestedMetahubId === sourceMetahubId) {
                throw Object.assign(new Error('Access denied'), { statusCode: 403 })
            }
        })
        mockListMetahubSourceDependencies.mockResolvedValue([dependency])
        mockFindMetahubById.mockResolvedValue({ id: sourceMetahubId, name: { en: 'Private source' }, codename: 'PrivateSource' })
        mockFindPublicationById.mockResolvedValue({
            id: publicationId,
            name: { en: 'Private publication' },
            activeVersionId: latestVersionId
        })
        mockFindPublicationVersionById.mockResolvedValue({
            id: versionId,
            publicationId,
            versionNumber: 3
        })
    })

    it('hides source and publication metadata when the caller cannot access the linked source', async () => {
        const controller = createMetahubSourceDependenciesController(() => executor)
        const response = makeResponse()

        await controller.list({ params: { metahubId } } as any, response as any)

        expect(response.statusCode).toBe(200)
        expect(response.body.items).toEqual([
            expect.objectContaining({
                sourceName: null,
                sourceCodename: null,
                publicationName: null,
                publicationVersionNumber: null,
                latestPublicationVersionId: null,
                latestPublicationVersionNumber: null,
                hasUpdate: false,
                availability: 'unavailable'
            })
        ])
        expect(mockFindMetahubById).not.toHaveBeenCalled()
        expect(mockFindPublicationById).not.toHaveBeenCalled()
        expect(mockFindPublicationVersionById).not.toHaveBeenCalled()
    })
})
