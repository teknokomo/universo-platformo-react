import type { DbExecutor } from '@universo-react/utils'
import {
    applicationPublicationSourceGraphSnapshotSchema,
    type ApplicationPublicationSourceDependency,
    type ApplicationPublicationSourceGraphSnapshot,
    type VersionedLocalizedContent
} from '@universo-react/types'
import { isDeepStrictEqual } from 'node:util'
import { listApplicationConnectorPublicationLinks, type ApplicationConnectorPublicationLink } from '../../persistence/connectorsStore'
import type {
    LoadPublishedApplicationSyncContext,
    PublishedApplicationSnapshot,
    PublishedApplicationSyncContext
} from '../../services/applicationSyncContracts'
import { resolveApplicationReleaseSnapshotHash } from '../../services/applicationReleaseBundle'
import { MAX_APPLICATION_PUBLICATION_SOURCES } from '../../services/applicationPublicationSourceLimits'
import { composePublishedApplicationPublications, type PublishedApplicationCompositionLockV1 } from './syncPublicationComposition'

export { MAX_APPLICATION_PUBLICATION_SOURCES }

const PUBLICATION_CONTEXT_LOAD_CONCURRENCY = 4

export class PublicationCompositionLoadError extends Error {
    constructor(public readonly statusCode: 400 | 409 | 413, public readonly code: string, message: string) {
        super(message)
        this.name = 'PublicationCompositionLoadError'
    }
}

export interface LoadedApplicationPublicationComposition {
    links: ApplicationConnectorPublicationLink[]
    connectorIds: string[]
    sourcePreview: ApplicationPublicationSourcePreview[]
    sourceCompositionLock: PublishedApplicationCompositionLockV1
    syncContext: PublishedApplicationSyncContext & {
        publicationSnapshot: Record<string, unknown>
        sourceCompositionLock: PublishedApplicationCompositionLockV1
    }
}

export interface ApplicationPublicationSourcePreview {
    order: number
    connectorName: VersionedLocalizedContent<string> | null
    metahubName: VersionedLocalizedContent<string> | null
    publicationName: VersionedLocalizedContent<string> | null
    publicationVersionNumber: number | null
}

interface ResolvedPublicationNode {
    sourceGraph: ApplicationPublicationSourceGraphSnapshot
    syncContext: PublishedApplicationSyncContext
    snapshotHash: string
    input: Parameters<typeof composePublishedApplicationPublications>[0][number]
    state: 'visiting' | 'complete'
}

const sourceUnavailable = (): PublicationCompositionLoadError =>
    new PublicationCompositionLoadError(
        409,
        'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE',
        'A linked publication or one of its exact dependencies is unavailable or not accessible.'
    )

const sourceGraphInvalid = (): PublicationCompositionLoadError =>
    new PublicationCompositionLoadError(
        409,
        'APPLICATION_PUBLICATION_SOURCE_GRAPH_INVALID',
        'A publication contains a missing, cyclic, ambiguous, or invalid source graph.'
    )

const sourceGraphStale = (): PublicationCompositionLoadError =>
    new PublicationCompositionLoadError(
        409,
        'APPLICATION_PUBLICATION_SOURCE_GRAPH_STALE',
        'A pinned publication dependency no longer matches its published source graph.'
    )

const mapWithConcurrency = async <T, R>(items: readonly T[], concurrency: number, task: (item: T) => Promise<R>): Promise<R[]> => {
    const results = new Array<R>(items.length)
    let nextIndex = 0
    const workerCount = Math.min(items.length, concurrency)
    await Promise.all(
        Array.from({ length: workerCount }, async () => {
            while (nextIndex < items.length) {
                const index = nextIndex
                nextIndex += 1
                results[index] = await task(items[index]!)
            }
        })
    )
    return results
}

const compareStrings = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

const compareDependencies = (left: ApplicationPublicationSourceDependency, right: ApplicationPublicationSourceDependency): number =>
    compareStrings(left.namespace, right.namespace) || compareStrings(left.sourceId, right.sourceId)

const readImmutablePublicationSnapshot = (syncContext: PublishedApplicationSyncContext): PublishedApplicationSnapshot => {
    const snapshot = syncContext.publicationSnapshot
    if (
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        !snapshot.entities ||
        typeof snapshot.entities !== 'object' ||
        Array.isArray(snapshot.entities)
    ) {
        throw sourceGraphInvalid()
    }
    return snapshot as unknown as PublishedApplicationSnapshot
}

const parseSourceGraph = (syncContext: PublishedApplicationSyncContext): ApplicationPublicationSourceGraphSnapshot => {
    const runtimeGraph = applicationPublicationSourceGraphSnapshotSchema.safeParse(syncContext.snapshot.sourceGraph)
    const publicationSnapshot = readImmutablePublicationSnapshot(syncContext)
    const publishedGraph = applicationPublicationSourceGraphSnapshotSchema.safeParse(publicationSnapshot.sourceGraph)
    if (!runtimeGraph.success || !publishedGraph.success) throw sourceGraphInvalid()
    if (
        syncContext.snapshot.metahubId !== runtimeGraph.data.sourceId ||
        publicationSnapshot.metahubId !== publishedGraph.data.sourceId ||
        !isDeepStrictEqual(runtimeGraph.data, publishedGraph.data)
    ) {
        throw sourceGraphInvalid()
    }
    return publishedGraph.data
}

const readPublicationSnapshotHash = (syncContext: PublishedApplicationSyncContext): string => {
    try {
        resolveApplicationReleaseSnapshotHash(syncContext.snapshot, syncContext.snapshotHash, 'publication')
        return resolveApplicationReleaseSnapshotHash(readImmutablePublicationSnapshot(syncContext), null, 'publication')
    } catch {
        throw sourceGraphInvalid()
    }
}

const assertDependencyMatchesContext = (
    dependency: ApplicationPublicationSourceDependency,
    sourceGraph: ApplicationPublicationSourceGraphSnapshot,
    syncContext: PublishedApplicationSyncContext,
    snapshotHash: string
): void => {
    if (
        sourceGraph.sourceId !== dependency.sourceId ||
        sourceGraph.namespace !== dependency.namespace ||
        sourceGraph.sourceId !== dependency.sourceMetahubId ||
        syncContext.publicationId !== dependency.publicationId ||
        syncContext.publicationVersionId !== dependency.publicationVersionId ||
        snapshotHash !== dependency.snapshotHash
    ) {
        throw sourceGraphStale()
    }
}

export async function loadApplicationPublicationComposition(
    executor: DbExecutor,
    applicationId: string,
    loadPublishedApplicationSyncContext: LoadPublishedApplicationSyncContext,
    userId: string
): Promise<LoadedApplicationPublicationComposition> {
    const links = await listApplicationConnectorPublicationLinks(executor, applicationId)
    if (links.length === 0) {
        throw new PublicationCompositionLoadError(
            400,
            'APPLICATION_PUBLICATION_SOURCE_REQUIRED',
            'Link at least one published metahub before syncing this application.'
        )
    }
    if (links.length > MAX_APPLICATION_PUBLICATION_SOURCES) {
        throw new PublicationCompositionLoadError(
            413,
            'APPLICATION_PUBLICATION_SOURCE_LIMIT_EXCEEDED',
            'This application has more publication sources than the supported limit.'
        )
    }

    const contextPromises = new Map<string, Promise<PublishedApplicationSyncContext | null>>()
    const exactContextKey = (publicationId: string, publicationVersionId?: string): string =>
        `${publicationId}\u0000${publicationVersionId ?? '<active>'}`
    const loadContext = (publicationId: string, publicationVersionId?: string): Promise<PublishedApplicationSyncContext | null> => {
        const key = exactContextKey(publicationId, publicationVersionId)
        const existing = contextPromises.get(key)
        if (existing) return existing
        const pending = loadPublishedApplicationSyncContext(executor, publicationId, publicationVersionId, userId).catch(() => {
            throw sourceUnavailable()
        })
        contextPromises.set(key, pending)
        return pending
    }

    const loadedRoots = await mapWithConcurrency(links, PUBLICATION_CONTEXT_LOAD_CONCURRENCY, async (link) => {
        const requestedVersionId = link.activePublicationVersionId === undefined ? undefined : link.activePublicationVersionId || null
        const syncContext = requestedVersionId === null ? null : await loadContext(link.publicationId, requestedVersionId)
        if (!syncContext) throw sourceUnavailable()
        if (
            syncContext.publicationId !== link.publicationId ||
            (requestedVersionId !== undefined && syncContext.publicationVersionId !== requestedVersionId)
        ) {
            throw sourceGraphStale()
        }
        contextPromises.set(exactContextKey(syncContext.publicationId, syncContext.publicationVersionId), Promise.resolve(syncContext))
        return { link, syncContext }
    })

    const nodesBySourceId = new Map<string, ResolvedPublicationNode>()
    const visitPublication = async (
        syncContext: PublishedApplicationSyncContext,
        rootLink: ApplicationConnectorPublicationLink | null,
        expectedDependency: ApplicationPublicationSourceDependency | null,
        ancestorIds: readonly string[]
    ): Promise<void> => {
        const sourceGraph = parseSourceGraph(syncContext)
        const sourceId = sourceGraph.sourceId
        if (ancestorIds.includes(sourceId)) throw sourceGraphInvalid()
        const snapshotHash = readPublicationSnapshotHash(syncContext)
        if (expectedDependency) assertDependencyMatchesContext(expectedDependency, sourceGraph, syncContext, snapshotHash)

        const existing = nodesBySourceId.get(sourceId)
        if (existing) {
            if (
                existing.snapshotHash !== snapshotHash ||
                existing.syncContext.publicationId !== syncContext.publicationId ||
                existing.syncContext.publicationVersionId !== syncContext.publicationVersionId ||
                !isDeepStrictEqual(existing.sourceGraph, sourceGraph) ||
                !isDeepStrictEqual(existing.syncContext.publicationSnapshot, syncContext.publicationSnapshot) ||
                !isDeepStrictEqual(existing.syncContext.snapshot, syncContext.snapshot) ||
                !isDeepStrictEqual(existing.syncContext.entities, syncContext.entities)
            ) {
                throw sourceGraphInvalid()
            }
            if (rootLink) {
                if (existing.input.origin?.kind !== 'dependency') throw sourceGraphInvalid()
                existing.input = {
                    connectorId: rootLink.connectorId,
                    connectorSortOrder: rootLink.connectorSortOrder,
                    connectorPublicationLinkId: rootLink.id,
                    connectorPublicationLinkVersion: rootLink.version,
                    publicationSortOrder: rootLink.sortOrder,
                    syncContext
                }
            }
            return
        }

        if (nodesBySourceId.size >= MAX_APPLICATION_PUBLICATION_SOURCES) {
            throw new PublicationCompositionLoadError(
                413,
                'APPLICATION_PUBLICATION_SOURCE_LIMIT_EXCEEDED',
                'The complete publication source graph exceeds the supported source limit.'
            )
        }

        const input: Parameters<typeof composePublishedApplicationPublications>[0][number] = rootLink
            ? {
                  connectorId: rootLink.connectorId,
                  connectorSortOrder: rootLink.connectorSortOrder,
                  connectorPublicationLinkId: rootLink.id,
                  connectorPublicationLinkVersion: rootLink.version,
                  publicationSortOrder: rootLink.sortOrder,
                  syncContext
              }
            : {
                  connectorId: sourceId,
                  connectorSortOrder: 0,
                  connectorPublicationLinkId: sourceId,
                  publicationSortOrder: 0,
                  origin: { kind: 'dependency' },
                  syncContext
              }
        const node: ResolvedPublicationNode = { sourceGraph, syncContext, snapshotHash, input, state: 'visiting' }
        nodesBySourceId.set(sourceId, node)

        for (const dependency of [...sourceGraph.dependencies].sort(compareDependencies)) {
            if (ancestorIds.includes(dependency.sourceId) || dependency.sourceId === sourceId) throw sourceGraphInvalid()
            const cachedNode = nodesBySourceId.get(dependency.sourceId)
            if (cachedNode) {
                if (
                    cachedNode.syncContext.publicationId !== dependency.publicationId ||
                    cachedNode.syncContext.publicationVersionId !== dependency.publicationVersionId
                ) {
                    throw sourceGraphInvalid()
                }
                assertDependencyMatchesContext(dependency, cachedNode.sourceGraph, cachedNode.syncContext, cachedNode.snapshotHash)
                await visitPublication(cachedNode.syncContext, null, dependency, [...ancestorIds, sourceId])
                continue
            }

            const dependencyContext = await loadContext(dependency.publicationId, dependency.publicationVersionId)
            if (!dependencyContext) throw sourceUnavailable()
            await visitPublication(dependencyContext, null, dependency, [...ancestorIds, sourceId])
        }

        node.state = 'complete'
    }

    for (const { link, syncContext } of loadedRoots) {
        await visitPublication(syncContext, link, null, [])
    }

    if ([...nodesBySourceId.values()].some(({ state }) => state !== 'complete')) throw sourceGraphInvalid()

    let composition: ReturnType<typeof composePublishedApplicationPublications>
    try {
        composition = composePublishedApplicationPublications([...nodesBySourceId.values()].map(({ input }) => input))
    } catch (error) {
        if (error instanceof PublicationCompositionLoadError) throw error
        throw new PublicationCompositionLoadError(
            409,
            'APPLICATION_PUBLICATION_COMPOSITION_INVALID',
            'The linked publication graph cannot be combined safely. Resolve conflicting entities, layouts, or source versions, then retry.'
        )
    }

    const primarySource = composition.sourceLock.sources[0]
    if (!primarySource) {
        throw new PublicationCompositionLoadError(
            409,
            'APPLICATION_PUBLICATION_COMPOSITION_EMPTY',
            'The application has no valid publication sources.'
        )
    }

    const linkById = new Map(links.map((link) => [link.id, link]))
    const syncContextByLinkId = new Map(loadedRoots.map(({ link, syncContext }) => [link.id, syncContext]))
    const sourcePreview = composition.sourceLock.sources.map((source, index): ApplicationPublicationSourcePreview => {
        const link = linkById.get(source.linkId)
        const context = syncContextByLinkId.get(source.linkId)
        return {
            order: index + 1,
            connectorName: link?.connectorName ?? null,
            metahubName: link?.metahubName ?? null,
            publicationName: link?.publicationName ?? null,
            publicationVersionNumber: context?.publicationVersionNumber ?? null
        }
    })

    return {
        links,
        connectorIds: [...new Set(links.map(({ connectorId }) => connectorId))],
        sourcePreview,
        sourceCompositionLock: composition.sourceLock,
        syncContext: {
            publicationId: primarySource.publicationId,
            publicationVersionId: primarySource.publicationVersionId,
            snapshotHash: null,
            snapshot: composition.snapshot,
            entities: composition.entities,
            publicationSnapshot: composition.snapshot as unknown as Record<string, unknown>,
            sourceCompositionLock: composition.sourceLock
        }
    }
}
