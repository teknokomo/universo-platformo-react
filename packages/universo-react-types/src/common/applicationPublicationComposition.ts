import { z } from 'zod'

export const PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION = 1 as const
export const PUBLICATION_COMPOSITION_ORDER_POLICY = 'connector-publication-sort-order-v1' as const
export const PUBLICATION_COMPOSITION_GRAPH_ORDER_POLICY = 'connector-publication-topological-order-v1' as const

const uuidV7Schema = z
    .string()
    .regex(
        /^(?:[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$(?![\s\S])/u,
        'Expected a canonical UUID v7 identifier'
    )
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$(?![\s\S])/u)
const namespaceSchema = z
    .string()
    .min(1)
    .max(96)
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*(?![\s\S])/u)
const ownerSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user'), id: z.string().uuid() }).strict(),
    z.object({ kind: z.literal('workspace'), id: uuidV7Schema }).strict(),
    z.object({ kind: z.literal('organization'), id: uuidV7Schema }).strict(),
    z.object({ kind: z.literal('platform'), id: uuidV7Schema }).strict()
])

export const applicationPublicationSourceDependencySchema = z
    .object({
        sourceId: uuidV7Schema,
        namespace: namespaceSchema,
        sourceMetahubId: uuidV7Schema,
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        snapshotHash: sha256Schema,
        required: z.boolean()
    })
    .strict()

/** Exact direct dependency edges captured in one immutable metahub publication snapshot. */
export const applicationPublicationSourceGraphSnapshotSchema = z
    .object({
        schemaVersion: z.literal(1),
        sourceId: uuidV7Schema,
        namespace: namespaceSchema,
        owner: ownerSchema,
        dependencies: z.array(applicationPublicationSourceDependencySchema).max(1_000)
    })
    .strict()
    .superRefine((source, context) => {
        const dependencyIds = new Set<string>()
        const dependencyNamespaces = new Set<string>()

        source.dependencies.forEach((dependency, index) => {
            if (dependency.sourceId === source.sourceId) {
                context.addIssue({ code: 'custom', path: ['dependencies', index, 'sourceId'], message: 'A source cannot depend on itself' })
            }
            if (dependencyIds.has(dependency.sourceId)) {
                context.addIssue({
                    code: 'custom',
                    path: ['dependencies', index, 'sourceId'],
                    message: 'Source dependencies must be unique'
                })
            }
            if (dependencyNamespaces.has(dependency.namespace)) {
                context.addIssue({
                    code: 'custom',
                    path: ['dependencies', index, 'namespace'],
                    message: 'Source namespaces must be unique'
                })
            }
            dependencyIds.add(dependency.sourceId)
            dependencyNamespaces.add(dependency.namespace)
        })
    })

export type ApplicationPublicationSourceDependency = z.infer<typeof applicationPublicationSourceDependencySchema>
export type ApplicationPublicationSourceGraphSnapshot = z.infer<typeof applicationPublicationSourceGraphSnapshotSchema>

const connectorOriginSchema = z
    .object({
        kind: z.literal('connector'),
        connectorId: uuidV7Schema,
        linkId: uuidV7Schema,
        connectorSortOrder: z.number().int().safe(),
        publicationSortOrder: z.number().int().safe()
    })
    .strict()

const dependencyOriginSchema = z.object({ kind: z.literal('dependency') }).strict()

export const applicationPublicationCompositionGraphSourceSchema = z
    .object({
        sourceId: uuidV7Schema,
        namespace: namespaceSchema,
        owner: ownerSchema,
        sourceMetahubId: uuidV7Schema,
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        snapshotHash: sha256Schema,
        dependencies: z.array(applicationPublicationSourceDependencySchema).max(1_000),
        origin: z.discriminatedUnion('kind', [connectorOriginSchema, dependencyOriginSchema]),
        accessState: z.literal('available'),
        updatePolicy: z.literal('pinned')
    })
    .strict()
    .superRefine((source, context) => {
        const dependencyIds = new Set<string>()
        source.dependencies.forEach((dependency, index) => {
            if (dependency.sourceId === source.sourceId) {
                context.addIssue({ code: 'custom', path: ['dependencies', index, 'sourceId'], message: 'A source cannot depend on itself' })
            }
            if (dependencyIds.has(dependency.sourceId)) {
                context.addIssue({
                    code: 'custom',
                    path: ['dependencies', index, 'sourceId'],
                    message: 'Source dependencies must be unique'
                })
            }
            dependencyIds.add(dependency.sourceId)
        })
    })

export type ApplicationPublicationCompositionGraphSource = z.infer<typeof applicationPublicationCompositionGraphSourceSchema>

const compareStrings = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

const validateCompositionGraph = (lock: ApplicationPublicationCompositionGraphLock, context: z.RefinementCtx): void => {
    const indexBySourceId = new Map<string, number>()
    const sourceById = new Map<string, ApplicationPublicationCompositionGraphSource>()
    const namespaceIds = new Set<string>()
    const metahubIds = new Set<string>()
    const publicationIds = new Set<string>()
    const rootLinkIds = new Set<string>()
    const rootConnectorPublicationIds = new Set<string>()
    const directSources = lock.sources.filter((source) => source.origin.kind === 'connector')

    if (lock.sources.length > 0 && directSources.length === 0) {
        context.addIssue({ code: 'custom', path: ['sources'], message: 'A non-empty graph must include a connector-linked source' })
    }

    lock.sources.forEach((source, index) => {
        if (indexBySourceId.has(source.sourceId)) {
            context.addIssue({ code: 'custom', path: ['sources', index, 'sourceId'], message: 'Source IDs must be unique' })
        } else {
            indexBySourceId.set(source.sourceId, index)
            sourceById.set(source.sourceId, source)
        }
        if (namespaceIds.has(source.namespace)) {
            context.addIssue({ code: 'custom', path: ['sources', index, 'namespace'], message: 'Source namespaces must be unique' })
        }
        if (metahubIds.has(source.sourceMetahubId)) {
            context.addIssue({ code: 'custom', path: ['sources', index, 'sourceMetahubId'], message: 'Source metahub IDs must be unique' })
        }
        if (publicationIds.has(source.publicationId)) {
            context.addIssue({ code: 'custom', path: ['sources', index, 'publicationId'], message: 'Publication IDs must be unique' })
        }
        namespaceIds.add(source.namespace)
        metahubIds.add(source.sourceMetahubId)
        publicationIds.add(source.publicationId)

        if (source.origin.kind === 'connector') {
            const connectorPublicationId = `${source.origin.connectorId}\u0000${source.publicationId}`
            if (rootLinkIds.has(source.origin.linkId)) {
                context.addIssue({ code: 'custom', path: ['sources', index, 'origin', 'linkId'], message: 'Root link IDs must be unique' })
            }
            if (rootConnectorPublicationIds.has(connectorPublicationId)) {
                context.addIssue({
                    code: 'custom',
                    path: ['sources', index],
                    message: 'A connector cannot link a publication more than once'
                })
            }
            rootLinkIds.add(source.origin.linkId)
            rootConnectorPublicationIds.add(connectorPublicationId)
        }
    })

    lock.sources.forEach((source, index) => {
        source.dependencies.forEach((dependency, dependencyIndex) => {
            const target = sourceById.get(dependency.sourceId)
            if (
                !target ||
                target.namespace !== dependency.namespace ||
                target.sourceMetahubId !== dependency.sourceMetahubId ||
                target.publicationId !== dependency.publicationId ||
                target.publicationVersionId !== dependency.publicationVersionId ||
                target.snapshotHash !== dependency.snapshotHash
            ) {
                context.addIssue({
                    code: 'custom',
                    path: ['sources', index, 'dependencies', dependencyIndex],
                    message: 'Every dependency must resolve to an included exact source revision and digest'
                })
                return
            }

            const dependencyIndexInLock = indexBySourceId.get(dependency.sourceId)
            if (dependencyIndexInLock !== undefined && dependencyIndexInLock >= index) {
                context.addIssue({
                    code: 'custom',
                    path: ['sources', index, 'dependencies', dependencyIndex],
                    message: 'Sources must follow dependency-first topological order'
                })
            }
        })
    })

    const traversalState = new Map<string, 0 | 1 | 2>()
    let cycleReported = false
    const visitForCycles = (sourceId: string): void => {
        const state = traversalState.get(sourceId) ?? 0
        if (state === 2) return
        if (state === 1) {
            if (!cycleReported) {
                const sourceIndex = indexBySourceId.get(sourceId) ?? 0
                context.addIssue({
                    code: 'custom',
                    path: ['sources', sourceIndex, 'dependencies'],
                    message: 'Source graphs must be acyclic'
                })
                cycleReported = true
            }
            return
        }

        traversalState.set(sourceId, 1)
        for (const dependency of sourceById.get(sourceId)?.dependencies ?? []) {
            if (sourceById.has(dependency.sourceId)) visitForCycles(dependency.sourceId)
        }
        traversalState.set(sourceId, 2)
    }
    for (const source of lock.sources) visitForCycles(source.sourceId)

    if (lock.defaultLayoutSourceLinkId !== null && !rootLinkIds.has(lock.defaultLayoutSourceLinkId)) {
        context.addIssue({
            code: 'custom',
            path: ['defaultLayoutSourceLinkId'],
            message: 'The default layout source must be a connector-linked source in the graph'
        })
    }

    const reachable = new Set<string>()
    const visitFromRoot = (sourceId: string): void => {
        if (reachable.has(sourceId)) return
        const source = sourceById.get(sourceId)
        if (!source) return
        reachable.add(sourceId)
        source.dependencies.forEach((dependency) => visitFromRoot(dependency.sourceId))
    }
    directSources.forEach((source) => visitFromRoot(source.sourceId))
    lock.sources.forEach((source, index) => {
        if (!reachable.has(source.sourceId)) {
            context.addIssue({
                code: 'custom',
                path: ['sources', index],
                message: 'Every graph source must be reachable from a connector root'
            })
        }
    })
}

export const applicationPublicationCompositionGraphLockSchema = z
    .object({
        schemaVersion: z.literal(PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION),
        orderPolicy: z.literal(PUBLICATION_COMPOSITION_GRAPH_ORDER_POLICY),
        sources: z.array(applicationPublicationCompositionGraphSourceSchema).max(1_000),
        defaultLayoutSourceLinkId: uuidV7Schema.nullable()
    })
    .strict()
    .superRefine(validateCompositionGraph)

export type ApplicationPublicationCompositionGraphLock = z.infer<typeof applicationPublicationCompositionGraphLockSchema>

export const applicationPublicationCompositionSourceSchema = z
    .object({
        connectorId: uuidV7Schema,
        linkId: uuidV7Schema,
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        snapshotHash: sha256Schema,
        linkVersion: z.number().int().safe().nonnegative().optional(),
        connectorSortOrder: z.number().int().safe(),
        publicationSortOrder: z.number().int().safe()
    })
    .strict()

export type ApplicationPublicationCompositionLockSource = z.infer<typeof applicationPublicationCompositionSourceSchema>

const compareSources = (left: ApplicationPublicationCompositionLockSource, right: ApplicationPublicationCompositionLockSource): number =>
    left.connectorSortOrder - right.connectorSortOrder ||
    compareStrings(left.connectorId, right.connectorId) ||
    left.publicationSortOrder - right.publicationSortOrder ||
    compareStrings(left.linkId, right.linkId)

export const applicationPublicationCompositionLockSchema = z
    .object({
        schemaVersion: z.literal(PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION),
        orderPolicy: z.literal(PUBLICATION_COMPOSITION_ORDER_POLICY),
        sources: z.array(applicationPublicationCompositionSourceSchema).min(1).max(1_000),
        defaultLayoutSourceLinkId: uuidV7Schema.nullable(),
        // Runtime output always includes this complete graph. Optional typing keeps existing UI surfaces
        // able to pass the opaque lock through; a stale lock without it cannot equal the server lock.
        sourceGraphLock: applicationPublicationCompositionGraphLockSchema.optional()
    })
    .strict()
    .superRefine((lock, context) => {
        const sourceLinkIds = new Set<string>()
        const connectorPublications = new Set<string>()
        let previous: ApplicationPublicationCompositionLockSource | null = null

        for (const [index, source] of lock.sources.entries()) {
            if (sourceLinkIds.has(source.linkId)) {
                context.addIssue({ code: 'custom', path: ['sources', index, 'linkId'], message: 'Publication links must be unique' })
            }
            sourceLinkIds.add(source.linkId)

            const connectorPublication = JSON.stringify([source.connectorId, source.publicationId])
            if (connectorPublications.has(connectorPublication)) {
                context.addIssue({
                    code: 'custom',
                    path: ['sources', index],
                    message: 'A connector cannot link the same publication more than once'
                })
            }
            connectorPublications.add(connectorPublication)

            if (previous && compareSources(previous, source) > 0) {
                context.addIssue({
                    code: 'custom',
                    path: ['sources', index],
                    message: 'Publication sources must follow the declared order policy'
                })
            }
            previous = source
        }

        if (lock.defaultLayoutSourceLinkId !== null && !sourceLinkIds.has(lock.defaultLayoutSourceLinkId)) {
            context.addIssue({
                code: 'custom',
                path: ['defaultLayoutSourceLinkId'],
                message: 'The default layout source must be included in the composition'
            })
        }

        if (lock.sourceGraphLock) {
            const rootsByLinkId = new Map(lock.sources.map((source) => [source.linkId, source]))
            const graphRoots = lock.sourceGraphLock.sources.filter((source) => source.origin.kind === 'connector')
            if (graphRoots.length !== lock.sources.length) {
                context.addIssue({
                    code: 'custom',
                    path: ['sourceGraphLock', 'sources'],
                    message: 'Every direct source must have one graph root'
                })
            }
            for (const [index, graphRoot] of graphRoots.entries()) {
                if (graphRoot.origin.kind !== 'connector') continue
                const directSource = rootsByLinkId.get(graphRoot.origin.linkId)
                if (
                    !directSource ||
                    directSource.connectorId !== graphRoot.origin.connectorId ||
                    directSource.publicationId !== graphRoot.publicationId ||
                    directSource.publicationVersionId !== graphRoot.publicationVersionId ||
                    directSource.snapshotHash !== graphRoot.snapshotHash ||
                    directSource.connectorSortOrder !== graphRoot.origin.connectorSortOrder ||
                    directSource.publicationSortOrder !== graphRoot.origin.publicationSortOrder
                ) {
                    context.addIssue({
                        code: 'custom',
                        path: ['sourceGraphLock', 'sources', index],
                        message: 'Graph roots must preserve each direct connector publication identity'
                    })
                }
            }
            if (lock.sourceGraphLock.defaultLayoutSourceLinkId !== lock.defaultLayoutSourceLinkId) {
                context.addIssue({
                    code: 'custom',
                    path: ['sourceGraphLock', 'defaultLayoutSourceLinkId'],
                    message: 'The graph and direct source lock must select the same default layout source'
                })
            }
        }
    })

export type ApplicationPublicationCompositionLock = z.infer<typeof applicationPublicationCompositionLockSchema>
