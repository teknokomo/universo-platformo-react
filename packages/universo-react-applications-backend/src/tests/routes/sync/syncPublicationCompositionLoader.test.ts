import type { DbExecutor } from '@universo-react/utils'
import { listApplicationConnectorPublicationLinks, type ApplicationConnectorPublicationLink } from '../../../persistence/connectorsStore'
import { calculateCanonicalApplicationReleaseSnapshotHash } from '../../../services/applicationReleaseBundle'
import type {
    LoadPublishedApplicationSyncContext,
    PublishedApplicationSnapshot,
    PublishedApplicationSyncContext
} from '../../../services/applicationSyncContracts'
import {
    loadApplicationPublicationComposition,
    PublicationCompositionLoadError
} from '../../../routes/sync/syncPublicationCompositionLoader'

const mockListApplicationConnectorPublicationLinks = jest.mocked(listApplicationConnectorPublicationLinks)

jest.mock('../../../persistence/connectorsStore', () => ({
    listApplicationConnectorPublicationLinks: jest.fn()
}))

const uuidV7For = (label: string): string => {
    const bytes = Array.from({ length: 16 }, (_, index) => {
        const current = label.charCodeAt(index % Math.max(label.length, 1))
        return (current + index * 31 + label.length * 11) & 0xff
    })
    bytes[6] = (bytes[6]! & 0x0f) | 0x70
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const VERSION_ENVELOPE = {
    structureVersion: '0.1.0',
    templateVersion: null,
    snapshotFormatVersion: 1 as const
}

const createContext = (options: {
    sourceId: string
    publicationId: string
    publicationVersionId: string
    namespace?: string
    dependencies?: Array<{
        sourceId: string
        namespace: string
        sourceMetahubId: string
        publicationId: string
        publicationVersionId: string
        snapshotHash: string
        required: boolean
    }>
    marker?: string
    runtimeMarker?: string
}): PublishedApplicationSyncContext => {
    const snapshot: PublishedApplicationSnapshot = {
        version: 1,
        versionEnvelope: VERSION_ENVELOPE,
        metahubId: options.sourceId,
        sourceGraph: {
            schemaVersion: 1,
            sourceId: options.sourceId,
            namespace: options.namespace ?? `metahub.${options.sourceId.replaceAll('-', '').slice(0, 20)}`,
            owner: { kind: 'user', id: uuidV7For('owner') },
            dependencies: options.dependencies ?? []
        },
        entities: {},
        ...(options.marker ? { settings: [{ key: 'marker', value: { value: options.marker } }] } : {})
    }
    const runtimeSnapshot: PublishedApplicationSnapshot = options.runtimeMarker
        ? {
              ...snapshot,
              settings: [
                  ...(Array.isArray(snapshot.settings) ? snapshot.settings : []),
                  { key: 'runtime.materialized', value: { value: options.runtimeMarker } }
              ]
          }
        : snapshot
    return {
        publicationId: options.publicationId,
        publicationVersionId: options.publicationVersionId,
        snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(runtimeSnapshot, 'publication'),
        snapshot: runtimeSnapshot,
        entities: [],
        publicationSnapshot: snapshot as unknown as Record<string, unknown>
    }
}

const createDependency = (context: PublishedApplicationSyncContext, required = true) => {
    const sourceGraph = context.snapshot.sourceGraph as { sourceId: string; namespace: string }
    const publicationSnapshot = context.publicationSnapshot as unknown as PublishedApplicationSnapshot
    return {
        sourceId: sourceGraph.sourceId,
        namespace: sourceGraph.namespace,
        sourceMetahubId: sourceGraph.sourceId,
        publicationId: context.publicationId,
        publicationVersionId: context.publicationVersionId,
        snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(publicationSnapshot, 'publication'),
        required
    }
}

const createLink = (
    label: string,
    options: { publicationId?: string; publicationVersionId?: string; order?: number } = {}
): ApplicationConnectorPublicationLink => ({
    id: uuidV7For(`link-${label}`),
    connectorId: uuidV7For(`connector-${label}`),
    publicationId: options.publicationId ?? uuidV7For(`publication-${label}`),
    schemaOptions: {},
    sortOrder: options.order ?? 0,
    version: 1,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    connectorSortOrder: options.order ?? 0,
    activePublicationVersionId: options.publicationVersionId ?? uuidV7For(`version-${label}`)
})

const executor = {} as DbExecutor
const applicationId = uuidV7For('application')
const userId = uuidV7For('user')

describe('loadApplicationPublicationComposition', () => {
    beforeEach(() => {
        mockListApplicationConnectorPublicationLinks.mockReset()
    })

    it('loads exact recursive pinned versions and emits a complete dependency-first lock', async () => {
        const dependency = createContext({
            sourceId: uuidV7For('source-dependency'),
            publicationId: uuidV7For('publication-dependency'),
            publicationVersionId: uuidV7For('version-dependency'),
            runtimeMarker: 'materialized'
        })
        const rootLink = createLink('root')
        const root = createContext({
            sourceId: uuidV7For('source-root'),
            publicationId: rootLink.publicationId,
            publicationVersionId: rootLink.activePublicationVersionId!,
            dependencies: [createDependency(dependency)]
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([rootLink])
        const contexts = new Map([
            [`${root.publicationId}\u0000${root.publicationVersionId}`, root],
            [`${dependency.publicationId}\u0000${dependency.publicationVersionId}`, dependency]
        ])
        const loadContext: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                return contexts.get(`${publicationId}\u0000${versionId}`) ?? null
            }
        )

        const result = await loadApplicationPublicationComposition(executor, applicationId, loadContext, userId)

        expect(loadContext).toHaveBeenCalledTimes(2)
        expect(loadContext).toHaveBeenCalledWith(executor, root.publicationId, root.publicationVersionId, userId)
        expect(loadContext).toHaveBeenCalledWith(executor, dependency.publicationId, dependency.publicationVersionId, userId)
        expect(result.sourceCompositionLock.sources).toHaveLength(1)
        expect(result.sourceCompositionLock.sources[0]).toMatchObject({
            connectorId: rootLink.connectorId,
            linkId: rootLink.id,
            publicationId: root.publicationId,
            publicationVersionId: root.publicationVersionId
        })
        expect(result.sourceCompositionLock.sourceGraphLock?.sources.map(({ sourceId }) => sourceId)).toEqual([
            (dependency.snapshot.sourceGraph as { sourceId: string }).sourceId,
            (root.snapshot.sourceGraph as { sourceId: string }).sourceId
        ])
        expect(result.sourceCompositionLock.sourceGraphLock?.sources[0]?.origin).toEqual({ kind: 'dependency' })
        expect(result.sourceCompositionLock.sourceGraphLock?.sources[0]?.snapshotHash).toBe(createDependency(dependency).snapshotHash)
        expect(dependency.snapshotHash).not.toBe(createDependency(dependency).snapshotHash)
        expect(result.sourcePreview).toHaveLength(1)
        expect(result.syncContext.publicationId).toBe(root.publicationId)
    })

    it('loads shared dependencies once while retaining every direct connector root', async () => {
        const shared = createContext({
            sourceId: uuidV7For('source-shared'),
            publicationId: uuidV7For('publication-shared'),
            publicationVersionId: uuidV7For('version-shared')
        })
        const linkA = createLink('root-a', { order: 1 })
        const linkB = createLink('root-b', { order: 2 })
        const rootA = createContext({
            sourceId: uuidV7For('source-root-a'),
            publicationId: linkA.publicationId,
            publicationVersionId: linkA.activePublicationVersionId!,
            dependencies: [createDependency(shared)]
        })
        const rootB = createContext({
            sourceId: uuidV7For('source-root-b'),
            publicationId: linkB.publicationId,
            publicationVersionId: linkB.activePublicationVersionId!,
            dependencies: [createDependency(shared)]
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([linkB, linkA])
        const contexts = new Map([
            [`${rootA.publicationId}\u0000${rootA.publicationVersionId}`, rootA],
            [`${rootB.publicationId}\u0000${rootB.publicationVersionId}`, rootB],
            [`${shared.publicationId}\u0000${shared.publicationVersionId}`, shared]
        ])
        const loadContext: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                return contexts.get(`${publicationId}\u0000${versionId}`) ?? null
            }
        )

        const result = await loadApplicationPublicationComposition(executor, applicationId, loadContext, userId)

        expect(loadContext).toHaveBeenCalledTimes(3)
        expect(result.sourceCompositionLock.sources.map(({ linkId }) => linkId)).toEqual([linkA.id, linkB.id])
        expect(result.sourceCompositionLock.sourceGraphLock?.sources).toHaveLength(3)
        expect(result.sourceCompositionLock.sourceGraphLock?.sources.filter(({ origin }) => origin.kind === 'dependency')).toHaveLength(1)
    })

    it('fails closed when an exact dependency is unavailable or unauthorized', async () => {
        const rootLink = createLink('unavailable-root')
        const missingDependency = createContext({
            sourceId: uuidV7For('source-missing'),
            publicationId: uuidV7For('publication-missing'),
            publicationVersionId: uuidV7For('version-missing')
        })
        const root = createContext({
            sourceId: uuidV7For('source-unavailable-root'),
            publicationId: rootLink.publicationId,
            publicationVersionId: rootLink.activePublicationVersionId!,
            dependencies: [createDependency(missingDependency)]
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([rootLink])
        const loadContext: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                return publicationId === root.publicationId && versionId === root.publicationVersionId ? root : null
            }
        )

        await expect(loadApplicationPublicationComposition(executor, applicationId, loadContext, userId)).rejects.toMatchObject({
            statusCode: 409,
            code: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE'
        })

        const deniedLoader: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                if (publicationId === root.publicationId && versionId === root.publicationVersionId) return root
                throw new Error('permission denied')
            }
        )

        await expect(loadApplicationPublicationComposition(executor, applicationId, deniedLoader, userId)).rejects.toMatchObject({
            statusCode: 409,
            code: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE'
        })
    })

    it('rejects stale pinned hashes before returning a composition', async () => {
        const dependency = createContext({
            sourceId: uuidV7For('source-stale-dependency'),
            publicationId: uuidV7For('publication-stale-dependency'),
            publicationVersionId: uuidV7For('version-stale-dependency')
        })
        const rootLink = createLink('stale-root')
        const root = createContext({
            sourceId: uuidV7For('source-stale-root'),
            publicationId: rootLink.publicationId,
            publicationVersionId: rootLink.activePublicationVersionId!,
            dependencies: [{ ...createDependency(dependency), snapshotHash: 'f'.repeat(64) }]
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([rootLink])
        const contexts = new Map([
            [`${root.publicationId}\u0000${root.publicationVersionId}`, root],
            [`${dependency.publicationId}\u0000${dependency.publicationVersionId}`, dependency]
        ])
        const loadContext: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                return contexts.get(`${publicationId}\u0000${versionId}`) ?? null
            }
        )

        await expect(loadApplicationPublicationComposition(executor, applicationId, loadContext, userId)).rejects.toMatchObject({
            statusCode: 409,
            code: 'APPLICATION_PUBLICATION_SOURCE_GRAPH_STALE'
        })
    })

    it('rejects cyclic graphs before attempting to load a repeated ancestor', async () => {
        const sourceAId = uuidV7For('source-cycle-a')
        const sourceBId = uuidV7For('source-cycle-b')
        const publicationAId = uuidV7For('publication-cycle-a')
        const publicationBId = uuidV7For('publication-cycle-b')
        const versionAId = uuidV7For('version-cycle-a')
        const versionBId = uuidV7For('version-cycle-b')
        const contextB = createContext({
            sourceId: sourceBId,
            publicationId: publicationBId,
            publicationVersionId: versionBId,
            dependencies: [
                {
                    sourceId: sourceAId,
                    namespace: `metahub.${sourceAId.replaceAll('-', '').slice(0, 20)}`,
                    sourceMetahubId: sourceAId,
                    publicationId: publicationAId,
                    publicationVersionId: versionAId,
                    snapshotHash: 'a'.repeat(64),
                    required: true
                }
            ]
        })
        const linkA = createLink('cycle-a', { publicationId: publicationAId, publicationVersionId: versionAId })
        const contextA = createContext({
            sourceId: sourceAId,
            publicationId: publicationAId,
            publicationVersionId: versionAId,
            dependencies: [createDependency(contextB)]
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([linkA])
        const loadContext: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                if (publicationId === publicationAId && versionId === versionAId) return contextA
                if (publicationId === publicationBId && versionId === versionBId) return contextB
                return null
            }
        )

        await expect(loadApplicationPublicationComposition(executor, applicationId, loadContext, userId)).rejects.toBeInstanceOf(
            PublicationCompositionLoadError
        )
        expect(loadContext).toHaveBeenCalledTimes(2)
    })

    it('rejects two exact pins that ambiguously reuse one source identity', async () => {
        const sourceId = uuidV7For('source-version-conflict')
        const dependencyV1 = createContext({
            sourceId,
            publicationId: uuidV7For('publication-version-conflict'),
            publicationVersionId: uuidV7For('source-version-one'),
            marker: 'one'
        })
        const dependencyV2 = createContext({
            sourceId,
            publicationId: dependencyV1.publicationId,
            publicationVersionId: uuidV7For('source-version-two'),
            marker: 'two'
        })
        const linkA = createLink('ambiguous-a')
        const linkB = createLink('ambiguous-b')
        const rootA = createContext({
            sourceId: uuidV7For('source-ambiguous-root-a'),
            publicationId: linkA.publicationId,
            publicationVersionId: linkA.activePublicationVersionId!,
            dependencies: [createDependency(dependencyV1)]
        })
        const rootB = createContext({
            sourceId: uuidV7For('source-ambiguous-root-b'),
            publicationId: linkB.publicationId,
            publicationVersionId: linkB.activePublicationVersionId!,
            dependencies: [createDependency(dependencyV2)]
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([linkA, linkB])
        const contexts = new Map([
            [`${rootA.publicationId}\u0000${rootA.publicationVersionId}`, rootA],
            [`${rootB.publicationId}\u0000${rootB.publicationVersionId}`, rootB],
            [`${dependencyV1.publicationId}\u0000${dependencyV1.publicationVersionId}`, dependencyV1],
            [`${dependencyV2.publicationId}\u0000${dependencyV2.publicationVersionId}`, dependencyV2]
        ])
        const loadContext: LoadPublishedApplicationSyncContext = jest.fn(
            async (
                _db: DbExecutor,
                publicationId: string,
                versionId?: string,
                _requestedUserId?: string
            ): Promise<PublishedApplicationSyncContext | null> => {
                return contexts.get(`${publicationId}\u0000${versionId}`) ?? null
            }
        )

        await expect(loadApplicationPublicationComposition(executor, applicationId, loadContext, userId)).rejects.toMatchObject({
            statusCode: 409,
            code: 'APPLICATION_PUBLICATION_SOURCE_GRAPH_INVALID'
        })
    })
})
