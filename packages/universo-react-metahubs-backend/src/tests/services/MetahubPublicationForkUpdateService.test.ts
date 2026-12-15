const mockFindMetahubById = jest.fn()
const mockFindBranchByIdAndMetahub = jest.fn()
const mockFindMetahubPublicationForkOrigin = jest.fn()
const mockFindMetahubPublicationForkOriginForUpdate = jest.fn()
const mockFindPublicationById = jest.fn()
const mockFindPublicationVersionById = jest.fn()
const mockLockMetahubPublicationForkUpdateBranch = jest.fn()
const mockLockMetahubPublicationForkUpdateMetahub = jest.fn()
const mockLockMetahubSourceGraph = jest.fn()
const mockApplyMetahubPublicationForkUpdate = jest.fn()
const mockListMetahubSourceDependencies = jest.fn()
const mockLoadExactForkSnapshot = jest.fn()
const mockSerializeTargetSnapshot = jest.fn()
const mockAttachLayoutsToSnapshot = jest.fn()
const mockCreatePoolSnapshotRestoreService = jest.fn()
const mockRestoreFromSnapshotWithMappings = jest.fn()
const mockPerformSnapshotRestore = jest.fn()
const mockAcquireMetahubLayoutGraphLock = jest.fn()

jest.mock('../../persistence', () => ({
    __esModule: true,
    findMetahubById: (...args: unknown[]) => mockFindMetahubById(...args),
    findBranchByIdAndMetahub: (...args: unknown[]) => mockFindBranchByIdAndMetahub(...args),
    findMetahubPublicationForkOrigin: (...args: unknown[]) => mockFindMetahubPublicationForkOrigin(...args),
    findMetahubPublicationForkOriginForUpdate: (...args: unknown[]) => mockFindMetahubPublicationForkOriginForUpdate(...args),
    findPublicationById: (...args: unknown[]) => mockFindPublicationById(...args),
    findPublicationVersionById: (...args: unknown[]) => mockFindPublicationVersionById(...args),
    lockMetahubPublicationForkUpdateBranch: (...args: unknown[]) => mockLockMetahubPublicationForkUpdateBranch(...args),
    lockMetahubPublicationForkUpdateMetahub: (...args: unknown[]) => mockLockMetahubPublicationForkUpdateMetahub(...args),
    lockMetahubSourceGraph: (...args: unknown[]) => mockLockMetahubSourceGraph(...args),
    applyMetahubPublicationForkUpdateInTransaction: (...args: unknown[]) => mockApplyMetahubPublicationForkUpdate(...args),
    listMetahubSourceDependencies: (...args: unknown[]) => mockListMetahubSourceDependencies(...args)
}))

jest.mock('../../domains/ddl', () => ({
    __esModule: true,
    createPoolSnapshotRestoreService: (...args: unknown[]) => mockCreatePoolSnapshotRestoreService(...args)
}))

jest.mock('../../domains/layouts/layoutGraphLocks', () => ({
    __esModule: true,
    acquireMetahubLayoutGraphLock: (...args: unknown[]) => mockAcquireMetahubLayoutGraphLock(...args)
}))

jest.mock('../../domains/metahubs/services/MetahubPublicationForkService', () => {
    class MockMetahubPublicationForkError extends Error {
        constructor(public readonly statusCode: 404 | 409 | 413, public readonly code: string) {
            super(code)
        }
    }
    return {
        __esModule: true,
        isMetahubPublicationForkError: (error: unknown) => error instanceof MockMetahubPublicationForkError,
        loadExactMetahubPublicationForkSnapshot: (...args: unknown[]) => mockLoadExactForkSnapshot(...args)
    }
})

jest.mock('../../domains/publications/services/SnapshotSerializer', () => ({
    __esModule: true,
    SnapshotSerializer: jest.fn().mockImplementation(() => ({
        serializeMetahub: (...args: unknown[]) => mockSerializeTargetSnapshot(...args)
    }))
}))

jest.mock('../../domains/shared/snapshotLayouts', () => ({
    __esModule: true,
    attachLayoutsToSnapshot: (...args: unknown[]) => mockAttachLayoutsToSnapshot(...args)
}))

import { computeSnapshotHash } from '@universo-react/utils'
import {
    applyMetahubPublicationForkUpdate,
    fingerprintMetahubPublicationSourceGraph,
    MetahubPublicationForkUpdateError,
    previewMetahubPublicationForkUpdate,
    type MetahubPublicationForkUpdatePin
} from '../../domains/metahubs/services/MetahubPublicationForkUpdateService'
import type { MetahubPublicationForkOriginRow } from '../../persistence/metahubPublicationForkOriginsStore'
import type { MetahubSnapshot } from '../../domains/publications/services/SnapshotSerializer'

const ids = {
    user: '018f8a78-7b8f-7c1d-a111-222233334401',
    source: '018f8a78-7b8f-7c1d-a111-222233334402',
    fork: '018f8a78-7b8f-7c1d-a111-222233334403',
    publication: '018f8a78-7b8f-7c1d-a111-222233334404',
    baseVersion: '018f8a78-7b8f-7c1d-a111-222233334405',
    incomingVersion: '018f8a78-7b8f-7c1d-a111-222233334406',
    branch: '018f8a78-7b8f-7c1d-a111-222233334407'
} as const

const pin: MetahubPublicationForkUpdatePin = {
    publicationId: ids.publication,
    publicationVersionId: ids.incomingVersion,
    snapshotHash: 'b'.repeat(64)
}

const makeSnapshot = (metahubId: string, entities: MetahubSnapshot['entities'] = {}): MetahubSnapshot => ({
    version: 1,
    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
    generatedAt: '2026-12-01T00:00:00.000Z',
    metahubId,
    entities
})

const baseSnapshot = makeSnapshot(ids.source)
const incomingSnapshot = makeSnapshot(ids.source, {
    '018f8a78-7b8f-7c1d-a111-222233334408': {
        id: '018f8a78-7b8f-7c1d-a111-222233334408',
        kind: 'object',
        codename: 'AddedObject',
        presentation: {},
        config: {},
        fields: []
    }
})
const targetSnapshot = makeSnapshot(ids.fork)
const baseHash = computeSnapshotHash(baseSnapshot as unknown as Record<string, unknown>)
const targetFingerprint = computeSnapshotHash(targetSnapshot as unknown as Record<string, unknown>)

const origin: MetahubPublicationForkOriginRow = {
    id: '018f8a78-7b8f-7c1d-a111-222233334409',
    forkMetahubId: ids.fork,
    targetBranchId: ids.branch,
    sourceMetahubId: ids.source,
    publicationId: ids.publication,
    publicationVersionId: ids.baseVersion,
    publicationVersionNumber: 3,
    sourceSnapshotHash: baseHash,
    sourceGraphFingerprint: null,
    sourceToForkIds: { entityIds: {}, playCanvasProjectIds: {}, playCanvasSceneIds: {}, runtimeManifestChecksums: {} },
    baseBranchVersion: 1,
    baseSnapshotFingerprint: targetFingerprint,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    createdBy: ids.user,
    version: 1
}

const branch = {
    id: ids.branch,
    metahubId: ids.fork,
    schemaName: 'mhb_fork_b1',
    structureVersion: '0.1.0',
    lastTemplateVersionLabel: null,
    _uplVersion: 1
} as never

const restoreTransactionExecutor = {
    query: jest.fn(async () => []),
    transaction: jest.fn(async (work: (transactionExecutor: unknown) => Promise<unknown>) => work(restoreTransactionExecutor)),
    isReleased: () => false
}

const loaded = (publicationVersionId: string, snapshot: MetahubSnapshot, snapshotHash: string) => ({
    sourceMetahubId: ids.source,
    sourceBranchId: null,
    publicationId: ids.publication,
    publicationVersionId,
    publicationVersionNumber: publicationVersionId === ids.baseVersion ? 3 : 4,
    snapshotHash,
    snapshot,
    sourceGraph: snapshot.sourceGraph ?? null
})

beforeEach(() => {
    jest.clearAllMocks()
    mockFindMetahubPublicationForkOrigin.mockResolvedValue(origin)
    mockFindMetahubPublicationForkOriginForUpdate.mockResolvedValue(origin)
    mockFindMetahubById.mockResolvedValue({ id: ids.fork, defaultBranchId: ids.branch })
    mockFindBranchByIdAndMetahub.mockResolvedValue(branch)
    mockLockMetahubPublicationForkUpdateBranch.mockResolvedValue(true)
    mockLockMetahubPublicationForkUpdateMetahub.mockResolvedValue(true)
    mockLockMetahubSourceGraph.mockResolvedValue(undefined)
    mockAcquireMetahubLayoutGraphLock.mockResolvedValue(undefined)
    mockFindPublicationById.mockResolvedValue({ id: ids.publication, metahubId: ids.source })
    mockFindPublicationVersionById.mockImplementation(async (_executor: unknown, versionId: string) => ({
        id: versionId,
        publicationId: ids.publication
    }))
    mockListMetahubSourceDependencies.mockResolvedValue([])
    mockLoadExactForkSnapshot.mockImplementation(async (_executor, _userId, _sourceMetahubId, expectedPin) =>
        expectedPin.publicationVersionId === ids.baseVersion
            ? loaded(ids.baseVersion, baseSnapshot, baseHash)
            : loaded(ids.incomingVersion, incomingSnapshot, pin.snapshotHash)
    )
    mockSerializeTargetSnapshot.mockResolvedValue(targetSnapshot)
    mockAttachLayoutsToSnapshot.mockResolvedValue(undefined)
    mockApplyMetahubPublicationForkUpdate.mockResolvedValue({ branchVersion: 2, origin: { ...origin, version: 2 } })
    mockPerformSnapshotRestore.mockResolvedValue(undefined)
    mockRestoreFromSnapshotWithMappings.mockImplementation(async (...args: unknown[]) => {
        const hooks = args[3] as {
            beforeRestore?: (executor: unknown) => Promise<void>
            beforeCommit?: (executor: unknown, maps: Record<string, Record<string, string>>) => Promise<void>
        }
        await hooks.beforeRestore?.(restoreTransactionExecutor)
        await mockPerformSnapshotRestore()
        const maps = {
            entityIds: Object.fromEntries(Object.keys(incomingSnapshot.entities).map((sourceId) => [sourceId, `${sourceId}-fork`])),
            playCanvasProjectIds: {},
            playCanvasSceneIds: {},
            runtimeManifestChecksums: {}
        }
        await hooks.beforeCommit?.(restoreTransactionExecutor, maps)
        return maps
    })
    mockCreatePoolSnapshotRestoreService.mockReturnValue({
        restoreFromSnapshotWithMappings: (...args: unknown[]) => mockRestoreFromSnapshotWithMappings(...args)
    })
})

describe('MetahubPublicationForkUpdateService', () => {
    it('previews an exact incoming version and enables safe atomic apply', async () => {
        const preview = await previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin)

        expect(preview).toMatchObject({
            sourceMetahubId: ids.source,
            publicationId: ids.publication,
            basePublicationVersionId: ids.baseVersion,
            incomingPublicationVersionId: ids.incomingVersion,
            sourceGraphUnchanged: true,
            dependencyGraphUnchanged: true,
            applySupported: true
        })
        expect(preview.blockers).toEqual([])
        expect(preview.impact.entities.added).toBe(1)
        expect(mockLoadExactForkSnapshot).toHaveBeenCalledTimes(2)
    })

    it('rechecks the exact source hash and refuses stale incoming content', async () => {
        mockLoadExactForkSnapshot.mockImplementation(async (_executor, _userId, _sourceMetahubId, expectedPin) =>
            expectedPin.publicationVersionId === ids.baseVersion
                ? loaded(ids.baseVersion, baseSnapshot, baseHash)
                : loaded(ids.incomingVersion, incomingSnapshot, 'f'.repeat(64))
        )

        await expect(previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin)).rejects.toMatchObject<
            Partial<MetahubPublicationForkUpdateError>
        >({
            code: 'METAHUB_FORK_INCOMING_VERSION_STALE',
            statusCode: 409
        })
    })

    it('blocks a fork whose target branch version or snapshot fingerprint moved from its recorded base', async () => {
        mockFindBranchByIdAndMetahub.mockResolvedValue({ ...branch, _uplVersion: 2 })
        mockSerializeTargetSnapshot.mockResolvedValue(
            makeSnapshot(ids.fork, {
                '018f8a78-7b8f-7c1d-a111-222233334410': { id: '018f8a78-7b8f-7c1d-a111-222233334410', kind: 'object', codename: 'Local' }
            })
        )

        const preview = await previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin)

        expect(preview.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['METAHUB_FORK_TARGET_BRANCH_VERSION_CHANGED', 'METAHUB_FORK_TARGET_SNAPSHOT_CHANGED'])
        )
    })

    it('blocks source and fork dependency graph changes that are not supported by this update path', async () => {
        const dependencyGraph = {
            schemaVersion: 1 as const,
            sourceId: ids.source,
            namespace: 'source.root',
            owner: { kind: 'user' as const, id: ids.user },
            dependencies: [
                {
                    sourceId: '018f8a78-7b8f-7c1d-a111-222233334460',
                    namespace: 'source.child',
                    sourceMetahubId: '018f8a78-7b8f-7c1d-a111-222233334460',
                    publicationId: '018f8a78-7b8f-7c1d-a111-222233334461',
                    publicationVersionId: '018f8a78-7b8f-7c1d-a111-222233334462',
                    snapshotHash: 'c'.repeat(64),
                    required: true
                }
            ]
        }
        const changedGraph = { ...dependencyGraph, namespace: 'source.renamed' }
        const graphOrigin = { ...origin, sourceGraphFingerprint: fingerprintMetahubPublicationSourceGraph(dependencyGraph) }
        const graphBaseSnapshot = { ...baseSnapshot, sourceGraph: dependencyGraph }
        const graphIncomingSnapshot = { ...incomingSnapshot, sourceGraph: changedGraph }
        const graphBaseHash = computeSnapshotHash(graphBaseSnapshot as unknown as Record<string, unknown>)
        mockFindMetahubPublicationForkOrigin.mockResolvedValue({ ...graphOrigin, sourceSnapshotHash: graphBaseHash })
        mockLoadExactForkSnapshot.mockImplementation(async (_executor, _userId, _sourceMetahubId, expectedPin) =>
            expectedPin.publicationVersionId === ids.baseVersion
                ? loaded(ids.baseVersion, graphBaseSnapshot, graphBaseHash)
                : loaded(ids.incomingVersion, graphIncomingSnapshot, pin.snapshotHash)
        )

        const preview = await previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin)

        expect(preview.sourceGraphUnchanged).toBe(false)
        expect(preview.dependencyGraphUnchanged).toBe(false)
        expect(preview.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['METAHUB_FORK_SOURCE_GRAPH_CHANGED', 'METAHUB_FORK_DEPENDENCY_GRAPH_CHANGED'])
        )
    })

    it('flags destructive field removals in the compare preview', async () => {
        const fieldId = '018f8a78-7b8f-7c1d-a111-222233334470'
        const entityId = '018f8a78-7b8f-7c1d-a111-222233334471'
        const beforeSchema = makeSnapshot(ids.source, {
            [entityId]: {
                id: entityId,
                kind: 'object',
                codename: 'Record',
                presentation: {},
                config: {},
                fields: [{ id: fieldId, codename: 'name', dataType: 'STRING', isRequired: false, sortOrder: 0 }]
            } as never
        })
        const afterSchema = makeSnapshot(ids.source, {
            [entityId]: {
                id: entityId,
                kind: 'object',
                codename: 'Record',
                presentation: {},
                config: {},
                fields: []
            } as never
        })
        const beforeHash = computeSnapshotHash(beforeSchema as unknown as Record<string, unknown>)
        const afterHash = computeSnapshotHash(afterSchema as unknown as Record<string, unknown>)
        mockFindMetahubPublicationForkOrigin.mockResolvedValue({ ...origin, sourceSnapshotHash: beforeHash })
        mockLoadExactForkSnapshot.mockImplementation(async (_executor, _userId, _sourceMetahubId, expectedPin) =>
            expectedPin.publicationVersionId === ids.baseVersion
                ? loaded(ids.baseVersion, beforeSchema, beforeHash)
                : loaded(ids.incomingVersion, afterSchema, afterHash)
        )

        const preview = await previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, { ...pin, snapshotHash: afterHash })

        expect(preview.impact.fields.removed).toBe(1)
        expect(preview.blockers.map(({ code }) => code)).toContain('METAHUB_FORK_DESTRUCTIVE_SCHEMA_CHANGE')
    })

    it('applies the exact pin and commits the restored fork and origin in one restore transaction', async () => {
        const preview = await previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin)
        const result = await applyMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin, preview.previewFingerprint)

        expect(result).toEqual({
            applied: true,
            code: 'METAHUB_FORK_UPDATE_APPLIED',
            previewFingerprint: preview.previewFingerprint,
            publicationId: ids.publication,
            publicationVersionId: ids.incomingVersion,
            snapshotHash: pin.snapshotHash,
            targetBranchVersion: 2,
            blockers: []
        })
        expect(mockCreatePoolSnapshotRestoreService).toHaveBeenCalledWith(branch.schemaName, undefined)
        expect(mockRestoreFromSnapshotWithMappings).toHaveBeenCalledTimes(1)
        expect(mockRestoreFromSnapshotWithMappings.mock.calls[0]?.[1]).toMatchObject({
            metahubId: ids.fork,
            settings: targetSnapshot.settings
        })
        expect(mockPerformSnapshotRestore).toHaveBeenCalledTimes(1)
        expect(mockLockMetahubSourceGraph.mock.invocationCallOrder[0]).toBeLessThan(
            mockPerformSnapshotRestore.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
        )
        expect(mockPerformSnapshotRestore.mock.invocationCallOrder[0]).toBeLessThan(
            mockApplyMetahubPublicationForkUpdate.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
        )
        expect(mockApplyMetahubPublicationForkUpdate).toHaveBeenCalledWith(
            restoreTransactionExecutor,
            expect.objectContaining({
                forkMetahubId: ids.fork,
                sourceMetahubId: ids.source,
                publicationId: ids.publication,
                expectedBasePublicationVersionId: ids.baseVersion,
                publicationVersionId: ids.incomingVersion,
                sourceSnapshotHash: pin.snapshotHash,
                expectedSourceGraphFingerprint: null,
                expectedOriginVersion: origin.version
            })
        )
        expect(mockFindMetahubPublicationForkOriginForUpdate).toHaveBeenCalledTimes(1)
        expect(mockLockMetahubPublicationForkUpdateMetahub).toHaveBeenCalledWith(restoreTransactionExecutor, ids.fork)
        expect(mockLockMetahubPublicationForkUpdateBranch).toHaveBeenCalledWith(restoreTransactionExecutor, ids.fork, ids.branch)
    })

    it('revalidates the preview inside the mutation transaction before restore writes begin', async () => {
        const preview = await previewMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin)
        const changedTarget = makeSnapshot(ids.fork, {
            '018f8a78-7b8f-7c1d-a111-222233334410': {
                id: '018f8a78-7b8f-7c1d-a111-222233334410',
                kind: 'object',
                codename: 'ConcurrentEdit'
            }
        })
        mockSerializeTargetSnapshot.mockReset().mockResolvedValueOnce(targetSnapshot).mockResolvedValueOnce(changedTarget)

        await expect(
            applyMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin, preview.previewFingerprint)
        ).rejects.toMatchObject<Partial<MetahubPublicationForkUpdateError>>({
            code: 'METAHUB_FORK_PREVIEW_STALE',
            statusCode: 409
        })
        expect(mockRestoreFromSnapshotWithMappings).toHaveBeenCalledTimes(1)
        expect(mockPerformSnapshotRestore).not.toHaveBeenCalled()
        expect(mockApplyMetahubPublicationForkUpdate).not.toHaveBeenCalled()
    })

    it('fails closed on an ambiguous source graph before starting the restore transaction', async () => {
        mockLoadExactForkSnapshot.mockRejectedValue(new Error('METAHUB_FORK_SOURCE_GRAPH_INVALID'))

        await expect(applyMetahubPublicationForkUpdate({} as never, ids.user, ids.fork, pin, 'c'.repeat(64))).rejects.toThrow(
            'METAHUB_FORK_SOURCE_GRAPH_INVALID'
        )
        expect(mockCreatePoolSnapshotRestoreService).not.toHaveBeenCalled()
        expect(mockPerformSnapshotRestore).not.toHaveBeenCalled()
    })
})
