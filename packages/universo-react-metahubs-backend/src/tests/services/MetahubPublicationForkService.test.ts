const mockFindMetahubById = jest.fn()
const mockFindPublicationById = jest.fn()
const mockFindPublicationVersionById = jest.fn()
const mockEnsureMetahubAccess = jest.fn()

jest.mock('../../persistence', () => ({
    __esModule: true,
    findMetahubById: (...args: unknown[]) => mockFindMetahubById(...args),
    findPublicationById: (...args: unknown[]) => mockFindPublicationById(...args),
    findPublicationVersionById: (...args: unknown[]) => mockFindPublicationVersionById(...args)
}))

jest.mock('../../domains/shared/guards', () => ({
    __esModule: true,
    ensureMetahubAccess: (...args: unknown[]) => mockEnsureMetahubAccess(...args)
}))

import { computeSnapshotHash } from '@universo-react/utils'
import {
    loadExactMetahubPublicationForkSnapshot,
    MetahubPublicationForkError,
    type MetahubPublicationForkPin
} from '../../domains/metahubs/services/MetahubPublicationForkService'
import type { MetahubPublicationSourceSnapshot, MetahubSnapshot } from '../../domains/publications/services/SnapshotSerializer'

const IDS = {
    user: '018f8a78-7b8f-7c1d-a111-222233334401',
    root: '018f8a78-7b8f-7c1d-a111-222233334402',
    sourceA: '018f8a78-7b8f-7c1d-a111-222233334403',
    sourceB: '018f8a78-7b8f-7c1d-a111-222233334404',
    leaf: '018f8a78-7b8f-7c1d-a111-222233334405',
    rootPublication: '018f8a78-7b8f-7c1d-a111-222233334411',
    publicationA: '018f8a78-7b8f-7c1d-a111-222233334412',
    publicationB: '018f8a78-7b8f-7c1d-a111-222233334413',
    leafPublication: '018f8a78-7b8f-7c1d-a111-222233334414',
    rootVersion: '018f8a78-7b8f-7c1d-a111-222233334421',
    versionA: '018f8a78-7b8f-7c1d-a111-222233334422',
    versionB: '018f8a78-7b8f-7c1d-a111-222233334423',
    leafVersion: '018f8a78-7b8f-7c1d-a111-222233334424',
    rootBranch: '018f8a78-7b8f-7c1d-a111-222233334431'
} as const

const makeGraph = (sourceId: string, namespace: string, dependencies: MetahubPublicationSourceSnapshot['dependencies'] = []) => ({
    schemaVersion: 1 as const,
    sourceId,
    namespace,
    owner: { kind: 'user' as const, id: IDS.user },
    dependencies
})

const makeSnapshot = (metahubId: string, sourceGraph?: MetahubPublicationSourceSnapshot): MetahubSnapshot => ({
    version: 1,
    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
    generatedAt: '2026-12-01T00:00:00.000Z',
    metahubId,
    entities: {},
    ...(sourceGraph ? { sourceGraph } : {})
})

const makeDependency = (
    sourceMetahubId: string,
    namespace: string,
    publicationId: string,
    publicationVersionId: string,
    snapshotHash: string
): MetahubPublicationSourceSnapshot['dependencies'][number] => ({
    sourceId: sourceMetahubId,
    namespace,
    sourceMetahubId,
    publicationId,
    publicationVersionId,
    snapshotHash,
    required: true
})

const setupPublication = (
    metahubId: string,
    publicationId: string,
    versionId: string,
    versionNumber: number,
    snapshot: MetahubSnapshot,
    branchId: string | null = null
): MetahubPublicationForkPin => {
    const snapshotHash = computeSnapshotHash(snapshot as unknown as Record<string, unknown>)
    mockFindMetahubById.mockImplementation(async (_executor: unknown, id: string) => (id === metahubId ? { id } : { id }))
    mockFindPublicationById.mockImplementation(async (_executor: unknown, id: string) =>
        id === publicationId ? { id: publicationId, metahubId } : publicationRows.get(id) ?? null
    )
    versionRows.set(versionId, {
        id: versionId,
        publicationId,
        branchId,
        versionNumber,
        snapshotJson: snapshot,
        snapshotHash
    })
    return { publicationId, publicationVersionId: versionId, snapshotHash }
}

const publicationRows = new Map<string, { id: string; metahubId: string }>()
const versionRows = new Map<string, Record<string, unknown>>()

beforeEach(() => {
    jest.clearAllMocks()
    publicationRows.clear()
    versionRows.clear()
    mockFindMetahubById.mockImplementation(async (_executor: unknown, id: string) => ({ id }))
    mockFindPublicationById.mockImplementation(async (_executor: unknown, id: string) => publicationRows.get(id) ?? null)
    mockFindPublicationVersionById.mockImplementation(async (_executor: unknown, id: string) => versionRows.get(id) ?? null)
    mockEnsureMetahubAccess.mockResolvedValue(undefined)
})

describe('loadExactMetahubPublicationForkSnapshot', () => {
    it('loads a pinned root and recursively validates shared transitive dependencies without mutating source snapshots', async () => {
        const leafSnapshot = makeSnapshot(IDS.leaf, makeGraph(IDS.leaf, 'packages.leaf'))
        const leafPin = setupPublication(IDS.leaf, IDS.leafPublication, IDS.leafVersion, 3, leafSnapshot)
        publicationRows.set(IDS.leafPublication, { id: IDS.leafPublication, metahubId: IDS.leaf })

        const sourceASnapshot = makeSnapshot(
            IDS.sourceA,
            makeGraph(IDS.sourceA, 'packages.a', [
                makeDependency(IDS.leaf, 'packages.leaf', IDS.leafPublication, IDS.leafVersion, leafPin.snapshotHash)
            ])
        )
        const sourceAPin = setupPublication(IDS.sourceA, IDS.publicationA, IDS.versionA, 2, sourceASnapshot)
        publicationRows.set(IDS.publicationA, { id: IDS.publicationA, metahubId: IDS.sourceA })

        const sourceBSnapshot = makeSnapshot(
            IDS.sourceB,
            makeGraph(IDS.sourceB, 'packages.b', [
                makeDependency(IDS.leaf, 'packages.leaf', IDS.leafPublication, IDS.leafVersion, leafPin.snapshotHash)
            ])
        )
        const sourceBPin = setupPublication(IDS.sourceB, IDS.publicationB, IDS.versionB, 5, sourceBSnapshot)
        publicationRows.set(IDS.publicationB, { id: IDS.publicationB, metahubId: IDS.sourceB })

        const rootSnapshot = makeSnapshot(
            IDS.root,
            makeGraph(IDS.root, 'packages.root', [
                makeDependency(IDS.sourceA, 'packages.a', IDS.publicationA, IDS.versionA, sourceAPin.snapshotHash),
                makeDependency(IDS.sourceB, 'packages.b', IDS.publicationB, IDS.versionB, sourceBPin.snapshotHash)
            ])
        )
        const rootPin = setupPublication(IDS.root, IDS.rootPublication, IDS.rootVersion, 7, rootSnapshot, IDS.rootBranch)
        publicationRows.set(IDS.rootPublication, { id: IDS.rootPublication, metahubId: IDS.root })
        const sourceBytesBefore = JSON.stringify(rootSnapshot)

        const result = await loadExactMetahubPublicationForkSnapshot({} as never, IDS.user, IDS.root, rootPin)

        expect(result).toMatchObject({
            sourceMetahubId: IDS.root,
            sourceBranchId: IDS.rootBranch,
            publicationId: IDS.rootPublication,
            publicationVersionId: IDS.rootVersion,
            publicationVersionNumber: 7,
            snapshotHash: rootPin.snapshotHash
        })
        expect(result.snapshot).toEqual(rootSnapshot)
        expect(result.snapshot).not.toBe(rootSnapshot)
        expect(JSON.stringify(rootSnapshot)).toBe(sourceBytesBefore)
        expect(result.sourceGraph?.dependencies).toHaveLength(2)
        expect(mockFindPublicationVersionById.mock.calls.filter(([, id]) => id === IDS.leafVersion)).toHaveLength(1)
        expect(mockEnsureMetahubAccess).toHaveBeenCalledWith(expect.anything(), IDS.user, IDS.leaf)
    })

    it('rejects a stale exact source hash before returning a fork snapshot', async () => {
        const snapshot = makeSnapshot(IDS.root, makeGraph(IDS.root, 'packages.root'))
        const pin = setupPublication(IDS.root, IDS.rootPublication, IDS.rootVersion, 7, snapshot)
        publicationRows.set(IDS.rootPublication, { id: IDS.rootPublication, metahubId: IDS.root })

        await expect(
            loadExactMetahubPublicationForkSnapshot({} as never, IDS.user, IDS.root, {
                ...pin,
                snapshotHash: 'f'.repeat(64)
            })
        ).rejects.toMatchObject<Partial<MetahubPublicationForkError>>({ code: 'METAHUB_FORK_SOURCE_STALE', statusCode: 409 })
    })

    it('fails closed when a transitive dependency is no longer authorized', async () => {
        const leafSnapshot = makeSnapshot(IDS.leaf, makeGraph(IDS.leaf, 'packages.leaf'))
        const leafPin = setupPublication(IDS.leaf, IDS.leafPublication, IDS.leafVersion, 3, leafSnapshot)
        publicationRows.set(IDS.leafPublication, { id: IDS.leafPublication, metahubId: IDS.leaf })
        const rootSnapshot = makeSnapshot(
            IDS.root,
            makeGraph(IDS.root, 'packages.root', [
                makeDependency(IDS.leaf, 'packages.leaf', IDS.leafPublication, IDS.leafVersion, leafPin.snapshotHash)
            ])
        )
        const rootPin = setupPublication(IDS.root, IDS.rootPublication, IDS.rootVersion, 7, rootSnapshot)
        publicationRows.set(IDS.rootPublication, { id: IDS.rootPublication, metahubId: IDS.root })
        mockEnsureMetahubAccess.mockImplementation(async (_executor: unknown, _userId: string, metahubId: string) => {
            if (metahubId === IDS.leaf) throw new Error('forbidden')
        })

        await expect(loadExactMetahubPublicationForkSnapshot({} as never, IDS.user, IDS.root, rootPin)).rejects.toMatchObject({
            code: 'METAHUB_FORK_SOURCE_UNAVAILABLE',
            statusCode: 409
        })
    })
})
