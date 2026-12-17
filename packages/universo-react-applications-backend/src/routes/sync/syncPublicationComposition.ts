import { isDeepStrictEqual } from 'node:util'
import { hasPhysicalRuntimeTable, resolveEntityTableName, type EntityDefinition } from '@universo-react/schema-ddl'
import {
    PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION,
    PUBLICATION_COMPOSITION_ORDER_POLICY,
    PUBLICATION_COMPOSITION_GRAPH_ORDER_POLICY,
    applicationPublicationCompositionLockSchema,
    applicationPublicationCompositionGraphLockSchema,
    applicationPublicationSourceGraphSnapshotSchema,
    type ApplicationPublicationCompositionLock,
    type ApplicationPublicationCompositionLockSource,
    type ApplicationPublicationCompositionGraphSource,
    type ApplicationPublicationSourceGraphSnapshot
} from '@universo-react/types'
import { getCodenamePrimary, validateMarketingSnapshotTransportLayouts, validateSnapshotLayoutIdentities } from '@universo-react/utils'
import { resolveApplicationReleaseSnapshotHash } from '../../services/applicationReleaseBundle'
import type { PublishedApplicationSnapshot, PublishedApplicationSyncContext } from '../../services/applicationSyncContracts'

export {
    PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION,
    PUBLICATION_COMPOSITION_ORDER_POLICY,
    PUBLICATION_COMPOSITION_GRAPH_ORDER_POLICY,
    applicationPublicationCompositionLockSchema as publishedApplicationCompositionLockSchema
}
export type PublishedApplicationCompositionLockV1 = ApplicationPublicationCompositionLock
export type PublishedApplicationCompositionLockSourceV1 = ApplicationPublicationCompositionLockSource

export interface PublishedApplicationPublicationCompositionSource {
    connectorId: string
    connectorSortOrder: number
    connectorPublicationLinkId: string
    connectorPublicationLinkVersion?: number
    publicationSortOrder: number
    origin?: { kind: 'dependency' }
    syncContext: PublishedApplicationSyncContext
}

export interface PublishedApplicationCompositionResult {
    snapshot: PublishedApplicationSnapshot
    entities: EntityDefinition[]
    sourceLock: PublishedApplicationCompositionLockV1
}

interface OrderedSource {
    input: NormalizedPublishedApplicationPublicationCompositionSource
    snapshotHash: string
    sourceGraph: ApplicationPublicationSourceGraphSnapshot
}

type NormalizedPublishedApplicationPublicationCompositionSource = Omit<PublishedApplicationPublicationCompositionSource, 'origin'> & {
    origin: { kind: 'connector' } | { kind: 'dependency' }
    sourceLabel: string
}

interface DefaultLayoutSelection {
    layoutId: string
    source: OrderedSource
}

const ERROR_PREFIX = '[PublicationComposition]'

function fail(message: string): never {
    throw new Error(`${ERROR_PREFIX} ${message}`)
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

const assertNonEmptyString = (value: unknown, field: string, linkId: string): string => {
    if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
        return fail(`link "${linkId}" has an invalid ${field}; expected a non-empty, unpadded string`)
    }
    return value
}

const assertSortOrder = (value: unknown, field: string, linkId: string): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        return fail(`link "${linkId}" has an invalid ${field}; expected a safe integer`)
    }
    return value
}

const assertLinkVersion = (value: unknown, linkId: string): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        return fail(`link "${linkId}" has an invalid connectorPublicationLinkVersion; expected a non-negative safe integer`)
    }
    return value
}

const compareStrings = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

const compareConnectorSources = (left: OrderedSource, right: OrderedSource): number => {
    const leftInput = left.input
    const rightInput = right.input
    return (
        leftInput.connectorSortOrder - rightInput.connectorSortOrder ||
        compareStrings(leftInput.connectorId, rightInput.connectorId) ||
        leftInput.publicationSortOrder - rightInput.publicationSortOrder ||
        compareStrings(leftInput.connectorPublicationLinkId, rightInput.connectorPublicationLinkId)
    )
}

const compareSourcePreference = (left: OrderedSource, right: OrderedSource): number => {
    if (left.input.origin.kind === 'connector' && right.input.origin.kind !== 'connector') return -1
    if (left.input.origin.kind !== 'connector' && right.input.origin.kind === 'connector') return 1
    if (left.input.origin.kind === 'connector' && right.input.origin.kind === 'connector') {
        return compareConnectorSources(left, right)
    }
    return (
        compareStrings(left.sourceGraph.namespace, right.sourceGraph.namespace) ||
        compareStrings(left.sourceGraph.sourceId, right.sourceGraph.sourceId)
    )
}

const validateSnapshot = (
    snapshot: PublishedApplicationSnapshot,
    publicationSnapshot: Record<string, unknown>,
    linkId: string
): ApplicationPublicationSourceGraphSnapshot => {
    if (!isRecord(snapshot) || !isRecord(snapshot.entities)) {
        fail(`link "${linkId}" has an invalid snapshot; entities must be an object keyed by entity id`)
    }
    if (!isRecord(publicationSnapshot) || !isRecord(publicationSnapshot.entities)) {
        fail(`link "${linkId}" has an invalid immutable publication snapshot`)
    }

    try {
        validateMarketingSnapshotTransportLayouts(snapshot)
        validateSnapshotLayoutIdentities(snapshot)
    } catch (error) {
        fail(`link "${linkId}" contains an invalid publication snapshot: ${errorMessage(error)}`)
    }

    if (snapshot.versionEnvelope !== undefined && !isRecord(snapshot.versionEnvelope)) {
        fail(`link "${linkId}" has an invalid version envelope`)
    }

    const sourceGraph = applicationPublicationSourceGraphSnapshotSchema.safeParse(snapshot.sourceGraph)
    const publishedSourceGraph = applicationPublicationSourceGraphSnapshotSchema.safeParse(publicationSnapshot.sourceGraph)
    if (!sourceGraph.success || !publishedSourceGraph.success) {
        fail(`link "${linkId}" has a missing or invalid exact source graph`)
    }
    if (
        snapshot.metahubId !== sourceGraph.data.sourceId ||
        publicationSnapshot.metahubId !== publishedSourceGraph.data.sourceId ||
        !isDeepStrictEqual(sourceGraph.data, publishedSourceGraph.data)
    ) {
        fail(`link "${linkId}" source graph does not identify its published metahub`)
    }
    return sourceGraph.data
}

const normalizeAndSortSources = (sources: readonly PublishedApplicationPublicationCompositionSource[]): OrderedSource[] => {
    if (!Array.isArray(sources) || sources.length === 0) {
        return fail('at least one publication source is required')
    }
    if (sources.length > 1_000) return fail('the complete publication source graph exceeds the supported limit of 1,000 sources')

    const seenLinkIds = new Map<string, string>()
    const seenConnectorPublications = new Map<string, string>()
    const normalized: OrderedSource[] = []

    for (const [index, input] of sources.entries()) {
        if (!input || typeof input !== 'object') {
            fail(`source at input index ${index} is invalid`)
        }

        const inputOrigin = input.origin
        const context = input.syncContext
        if (!context || typeof context !== 'object' || Array.isArray(context)) {
            fail(`source at input index ${index} is invalid`)
        }

        const isDependency = inputOrigin?.kind === 'dependency'
        const provisionalLinkId = isDependency
            ? `dependency:${index}`
            : assertNonEmptyString(input.connectorPublicationLinkId, 'connectorPublicationLinkId', `input:${index}`)
        const linkId = provisionalLinkId
        const connectorId = isDependency ? `dependency:${index}` : assertNonEmptyString(input.connectorId, 'connectorId', linkId)
        const publicationSortOrder = isDependency ? 0 : assertSortOrder(input.publicationSortOrder, 'publicationSortOrder', linkId)
        const connectorSortOrder = isDependency ? 0 : assertSortOrder(input.connectorSortOrder, 'connectorSortOrder', linkId)
        const connectorPublicationLinkVersion =
            isDependency || input.connectorPublicationLinkVersion === undefined
                ? undefined
                : assertLinkVersion(input.connectorPublicationLinkVersion, linkId)
        const publicationId = assertNonEmptyString(context.publicationId, 'publicationId', linkId)
        assertNonEmptyString(context.publicationVersionId, 'publicationVersionId', linkId)
        if (!isDependency) {
            const previousLinkOwner = seenLinkIds.get(linkId)
            if (previousLinkOwner) {
                fail(`duplicate publication link id "${linkId}" appears under connectors "${previousLinkOwner}" and "${connectorId}"`)
            }
            seenLinkIds.set(linkId, connectorId)

            const connectorPublicationKey = JSON.stringify([connectorId, publicationId])
            const previousPairLinkId = seenConnectorPublications.get(connectorPublicationKey)
            if (previousPairLinkId) {
                fail(
                    `duplicate connector/publication link for connector "${connectorId}" and publication "${publicationId}" ` +
                        `uses links "${previousPairLinkId}" and "${linkId}"`
                )
            }
            seenConnectorPublications.set(connectorPublicationKey, linkId)
        }

        if (!Array.isArray(context.entities)) {
            fail(`link "${linkId}" has an invalid EntityDefinition list`)
        }
        const rawSnapshotHash = context.snapshotHash
        if (rawSnapshotHash !== null && typeof rawSnapshotHash !== 'string') {
            fail(`link "${linkId}" has an invalid snapshotHash; expected a string or null`)
        }
        if (typeof rawSnapshotHash === 'string' && (rawSnapshotHash.length === 0 || rawSnapshotHash.trim() !== rawSnapshotHash)) {
            fail(`link "${linkId}" has an invalid snapshotHash; expected a non-empty, unpadded hash`)
        }

        const snapshot = context.snapshot as PublishedApplicationSnapshot
        const explicitSnapshotHash = rawSnapshotHash as string | null
        const sourceGraph = validateSnapshot(snapshot, context.publicationSnapshot, linkId)

        const snapshotHash = (() => {
            try {
                if (explicitSnapshotHash !== null) {
                    resolveApplicationReleaseSnapshotHash(snapshot, explicitSnapshotHash, 'publication')
                }
                // The trusted runtime loader may materialize shared entities in `snapshot`.
                // Verify that runtime snapshot above, but keep source locks tied to the
                // immutable publication snapshot that was pinned by the dependency graph.
                return resolveApplicationReleaseSnapshotHash(
                    context.publicationSnapshot as unknown as PublishedApplicationSnapshot,
                    null,
                    'publication'
                )
            } catch (error) {
                return fail(`link "${linkId}" publication "${publicationId}" snapshotHash could not be verified: ${errorMessage(error)}`)
            }
        })()

        normalized.push({
            input: {
                connectorId: isDependency ? sourceGraph.sourceId : connectorId,
                connectorSortOrder,
                connectorPublicationLinkId: isDependency ? sourceGraph.sourceId : linkId,
                ...(connectorPublicationLinkVersion === undefined ? {} : { connectorPublicationLinkVersion }),
                publicationSortOrder,
                origin: isDependency ? { kind: 'dependency' } : { kind: 'connector' },
                sourceLabel: isDependency ? `dependency:${sourceGraph.sourceId}` : linkId,
                syncContext: context as unknown as PublishedApplicationSyncContext
            },
            snapshotHash,
            sourceGraph
        })
    }

    const deduplicatedBySourceId = new Map<string, OrderedSource>()
    for (const source of normalized) {
        const sourceId = source.sourceGraph.sourceId
        const previous = deduplicatedBySourceId.get(sourceId)
        if (!previous) {
            deduplicatedBySourceId.set(sourceId, source)
            continue
        }
        if (
            previous.snapshotHash !== source.snapshotHash ||
            previous.input.syncContext.publicationId !== source.input.syncContext.publicationId ||
            previous.input.syncContext.publicationVersionId !== source.input.syncContext.publicationVersionId ||
            !isDeepStrictEqual(previous.sourceGraph, source.sourceGraph) ||
            !isDeepStrictEqual(previous.input.syncContext.snapshot, source.input.syncContext.snapshot) ||
            !isDeepStrictEqual(previous.input.syncContext.entities, source.input.syncContext.entities)
        ) {
            fail(`source id "${sourceId}" resolves to conflicting publication revisions or source graph metadata`)
        }
        if (previous.input.origin.kind === 'connector' && source.input.origin.kind === 'connector') {
            fail(`source id "${sourceId}" is attached through more than one direct connector link`)
        }
        if (previous.input.origin.kind === 'dependency' && source.input.origin.kind === 'connector') {
            deduplicatedBySourceId.set(sourceId, source)
        }
    }

    const graphSources = [...deduplicatedBySourceId.values()]
    const sourceById = new Map(graphSources.map((source) => [source.sourceGraph.sourceId, source]))
    const namespaces = new Set<string>()
    const metahubIds = new Set<string>()
    const publicationIds = new Set<string>()
    for (const source of graphSources) {
        const { sourceGraph } = source
        if (namespaces.has(sourceGraph.namespace)) fail(`source namespace "${sourceGraph.namespace}" is ambiguous in this composition`)
        if (metahubIds.has(sourceGraph.sourceId)) fail(`metahub source id "${sourceGraph.sourceId}" is ambiguous in this composition`)
        if (publicationIds.has(source.input.syncContext.publicationId)) {
            fail(`publication id "${source.input.syncContext.publicationId}" is ambiguous in this composition`)
        }
        namespaces.add(sourceGraph.namespace)
        metahubIds.add(sourceGraph.sourceId)
        publicationIds.add(source.input.syncContext.publicationId)

        for (const dependency of sourceGraph.dependencies) {
            const target = sourceById.get(dependency.sourceId)
            if (
                !target ||
                target.sourceGraph.namespace !== dependency.namespace ||
                target.sourceGraph.sourceId !== dependency.sourceMetahubId ||
                target.input.syncContext.publicationId !== dependency.publicationId ||
                target.input.syncContext.publicationVersionId !== dependency.publicationVersionId ||
                target.snapshotHash !== dependency.snapshotHash
            ) {
                fail(`source "${sourceGraph.sourceId}" has a missing or stale exact dependency "${dependency.sourceId}"`)
            }
        }
    }

    const directRoots = graphSources.filter((source) => source.input.origin.kind === 'connector')
    if (directRoots.length === 0) fail('at least one connector-linked publication source is required')
    const reachable = new Set<string>()
    const visitReachable = (sourceId: string): void => {
        if (reachable.has(sourceId)) return
        const source = sourceById.get(sourceId)
        if (!source) return
        reachable.add(sourceId)
        source.sourceGraph.dependencies.forEach((dependency) => visitReachable(dependency.sourceId))
    }
    directRoots.forEach((source) => visitReachable(source.sourceGraph.sourceId))
    if (reachable.size !== graphSources.length) fail('the source graph contains an unreachable or ambiguous publication source')

    const pendingDependencyCount = new Map(
        graphSources.map((source) => [source.sourceGraph.sourceId, source.sourceGraph.dependencies.length])
    )
    const dependents = new Map<string, string[]>()
    for (const source of graphSources) {
        for (const dependency of source.sourceGraph.dependencies) {
            const dependentIds = dependents.get(dependency.sourceId) ?? []
            dependentIds.push(source.sourceGraph.sourceId)
            dependents.set(dependency.sourceId, dependentIds)
        }
    }
    const ready = graphSources
        .filter((source) => pendingDependencyCount.get(source.sourceGraph.sourceId) === 0)
        .sort(compareSourcePreference)
    const topological: OrderedSource[] = []
    while (ready.length > 0) {
        const source = ready.shift()
        if (!source) continue
        topological.push(source)
        for (const dependentId of dependents.get(source.sourceGraph.sourceId) ?? []) {
            const remaining = (pendingDependencyCount.get(dependentId) ?? 0) - 1
            pendingDependencyCount.set(dependentId, remaining)
            if (remaining === 0) {
                const dependent = sourceById.get(dependentId)
                if (dependent) {
                    ready.push(dependent)
                    ready.sort(compareSourcePreference)
                }
            }
        }
    }
    if (topological.length !== graphSources.length) fail('the metahub publication source graph contains a cycle')

    return topological
}

const resolveEntityCodename = (value: unknown): string | null => {
    const codename =
        typeof value === 'string' ? value : isRecord(value) ? getCodenamePrimary(value as Parameters<typeof getCodenamePrimary>[0]) : null
    if (typeof codename !== 'string' || codename.trim().length === 0) return null
    return codename.trim()
}

const registerEntityIdentity = (
    id: string,
    kind: string,
    codename: string,
    linkId: string,
    origin: string,
    identityById: Map<string, { kind: string; codename: string; linkId: string; origin: string }>,
    ownerByIdentity: Map<string, { id: string; linkId: string; origin: string }>
): void => {
    const previousIdentity = identityById.get(id)
    if (previousIdentity && (previousIdentity.kind !== kind || previousIdentity.codename !== codename)) {
        fail(
            `entity id "${id}" has conflicting identities "${previousIdentity.kind}:${previousIdentity.codename}" and "${kind}:${codename}" ` +
                `in links "${previousIdentity.linkId}" (${previousIdentity.origin}) and "${linkId}" (${origin})`
        )
    }

    const identityKey = JSON.stringify([kind, codename])
    const previousOwner = ownerByIdentity.get(identityKey)
    if (previousOwner && previousOwner.id !== id) {
        fail(
            `entity identity "${kind}:${codename}" is assigned to ids "${previousOwner.id}" and "${id}" ` +
                `in links "${previousOwner.linkId}" (${previousOwner.origin}) and "${linkId}" (${origin})`
        )
    }

    if (!previousIdentity) identityById.set(id, { kind, codename, linkId, origin })
    if (!previousOwner) ownerByIdentity.set(identityKey, { id, linkId, origin })
}

const mergeEntities = (
    sources: OrderedSource[]
): { snapshotEntities: Record<string, PublishedApplicationSnapshot['entities'][string]>; entities: EntityDefinition[] } => {
    const snapshotEntitiesById = new Map<string, { entity: PublishedApplicationSnapshot['entities'][string]; linkId: string }>()
    const entitiesById = new Map<string, { entity: EntityDefinition; linkId: string }>()
    const identityById = new Map<string, { kind: string; codename: string; linkId: string; origin: string }>()
    const ownerByIdentity = new Map<string, { id: string; linkId: string; origin: string }>()

    for (const source of sources) {
        const { input } = source
        const linkId = source.input.sourceLabel
        const snapshotEntityEntries = Object.entries(input.syncContext.snapshot.entities).sort(([left], [right]) =>
            compareStrings(left, right)
        )

        for (const [key, rawEntity] of snapshotEntityEntries) {
            if (!isRecord(rawEntity)) fail(`link "${linkId}" snapshot entity "${key}" is invalid`)
            const id = assertNonEmptyString(rawEntity.id, `snapshot entity id for key "${key}"`, linkId)
            if (id !== key) fail(`link "${linkId}" snapshot entity key "${key}" does not match entity id "${id}"`)
            const kind = assertNonEmptyString(rawEntity.kind, `snapshot entity kind for id "${id}"`, linkId)
            const codename = resolveEntityCodename(rawEntity.codename)
            if (!codename) fail(`link "${linkId}" snapshot entity "${id}" has no usable codename`)

            registerEntityIdentity(id, kind, codename, linkId, 'snapshot', identityById, ownerByIdentity)
            const previous = snapshotEntitiesById.get(id)
            if (previous && !isDeepStrictEqual(previous.entity, rawEntity)) {
                fail(`entity id "${id}" has conflicting snapshot definitions in links "${previous.linkId}" and "${linkId}"`)
            }
            if (!previous) {
                snapshotEntitiesById.set(id, {
                    entity: rawEntity as PublishedApplicationSnapshot['entities'][string],
                    linkId
                })
            }
        }

        for (const rawEntity of input.syncContext.entities as unknown[]) {
            if (!isRecord(rawEntity)) fail(`link "${linkId}" contains an invalid EntityDefinition entry`)
            const id = assertNonEmptyString(rawEntity.id, 'EntityDefinition id', linkId)
            const kind = assertNonEmptyString(rawEntity.kind, `EntityDefinition kind for id "${id}"`, linkId)
            const codename = resolveEntityCodename(rawEntity.codename)
            if (!codename) fail(`link "${linkId}" EntityDefinition "${id}" has no usable codename`)

            registerEntityIdentity(id, kind, codename, linkId, 'EntityDefinition', identityById, ownerByIdentity)
            const previous = entitiesById.get(id)
            if (previous && !isDeepStrictEqual(previous.entity, rawEntity)) {
                fail(`EntityDefinition id "${id}" has conflicting definitions in links "${previous.linkId}" and "${linkId}"`)
            }
            if (!previous) {
                entitiesById.set(id, { entity: rawEntity as unknown as EntityDefinition, linkId })
            }
        }
    }

    const snapshotEntityEntries = Array.from(snapshotEntitiesById.entries()).sort(([left], [right]) => compareStrings(left, right))
    const entityEntries = Array.from(entitiesById.entries()).sort(([left], [right]) => compareStrings(left, right))
    return {
        snapshotEntities: Object.fromEntries(snapshotEntityEntries.map(([id, value]) => [id, value.entity])),
        entities: entityEntries.map(([, value]) => value.entity)
    }
}

const validatePhysicalTableNameConflicts = (sources: OrderedSource[]): void => {
    const ownerByTableName = new Map<string, { entityId: string; linkId: string }>()

    for (const source of sources) {
        const linkId = source.input.sourceLabel
        for (const entity of source.input.syncContext.entities) {
            if (!hasPhysicalRuntimeTable(entity)) continue

            let tableName: string
            try {
                tableName = resolveEntityTableName(entity)
            } catch (error) {
                fail(`link "${linkId}" has an invalid physical table name: ${errorMessage(error)}`)
            }

            const previous = ownerByTableName.get(tableName)
            if (previous && previous.entityId !== entity.id) {
                fail(
                    `physical table name "${tableName}" is assigned to entity ids "${previous.entityId}" and "${entity.id}" ` +
                        `in links "${previous.linkId}" and "${linkId}"`
                )
            }
            if (!previous) ownerByTableName.set(tableName, { entityId: entity.id, linkId })
        }
    }
}

const ARRAY_COLLECTION_FIELDS = [
    'sharedComponents',
    'sharedFixedValues',
    'sharedOptionValues',
    'sharedEntityOverrides',
    'modules',
    'layouts',
    'layoutZoneWidgets',
    'scopedLayouts',
    'layoutWidgetOverrides'
] as const

type ArrayCollectionField = (typeof ARRAY_COLLECTION_FIELDS)[number]

const mergeIdentifiedArrayCollection = (sources: OrderedSource[], field: ArrayCollectionField): unknown[] | undefined => {
    const entriesById = new Map<string, { value: unknown; linkId: string }>()
    let isPresent = false

    for (const source of sources) {
        const snapshot = source.input.syncContext.snapshot
        if (!hasOwn(snapshot, field)) continue
        isPresent = true
        const rawRows = snapshot[field]
        if (!Array.isArray(rawRows)) fail(`link "${source.input.sourceLabel}" has an invalid "${field}" collection`)

        for (const row of rawRows) {
            if (!isRecord(row)) fail(`link "${source.input.sourceLabel}" has an invalid entry in "${field}"`)
            const id = assertNonEmptyString(row.id, `${field} entry id`, source.input.sourceLabel)
            const previous = entriesById.get(id)
            if (previous && !isDeepStrictEqual(previous.value, row)) {
                fail(`conflicting "${field}" entries with id "${id}" in links "${previous.linkId}" and "${source.input.sourceLabel}"`)
            }
            if (!previous) entriesById.set(id, { value: row, linkId: source.input.sourceLabel })
        }
    }

    if (!isPresent) return undefined
    return Array.from(entriesById.values(), ({ value }) => value)
}

const mergeKeyedArrayCollection = (sources: OrderedSource[], field: 'packages' | 'settings'): unknown[] | undefined => {
    const identityField = field === 'packages' ? 'packageName' : 'key'
    const entriesByKey = new Map<string, { value: Record<string, unknown>; linkId: string }>()
    let isPresent = false

    for (const source of sources) {
        const snapshot = source.input.syncContext.snapshot as Record<string, unknown>
        if (!hasOwn(snapshot, field)) continue
        isPresent = true
        const rawRows = snapshot[field]
        if (!Array.isArray(rawRows)) fail(`link "${source.input.sourceLabel}" has an invalid "${field}" collection`)

        for (const rawRow of rawRows) {
            if (!isRecord(rawRow)) fail(`link "${source.input.sourceLabel}" has an invalid entry in "${field}"`)
            const key = assertNonEmptyString(rawRow[identityField], `${field} ${identityField}`, source.input.sourceLabel)
            if (field === 'packages') {
                assertNonEmptyString(rawRow.version, 'packages version', source.input.sourceLabel)
            } else if (!isRecord(rawRow.value)) {
                fail(`link "${source.input.sourceLabel}" has an invalid settings value for key "${key}"`)
            }

            const previous = entriesByKey.get(key)
            if (field === 'packages' && previous?.linkId === source.input.sourceLabel) {
                fail(`link "${source.input.sourceLabel}" contains duplicate package name "${key}"`)
            }
            if (previous && !isDeepStrictEqual(previous.value, rawRow)) {
                fail(`conflicting "${field}" entries for key "${key}" in links "${previous.linkId}" and "${source.input.sourceLabel}"`)
            }
            if (!previous) entriesByKey.set(key, { value: rawRow, linkId: source.input.sourceLabel })
        }
    }

    if (!isPresent) return undefined
    return Array.from(entriesByKey.entries())
        .sort(([left], [right]) => compareStrings(left, right))
        .map(([, entry]) => entry.value)
}

const mergeKeyedObjectCollection = (
    sources: OrderedSource[],
    field: 'entityTypeDefinitions' | 'systemFields'
): Record<string, unknown> | undefined => {
    const entriesByKey = new Map<string, { value: Record<string, unknown>; linkId: string }>()
    let isPresent = false

    for (const source of sources) {
        const snapshot = source.input.syncContext.snapshot as Record<string, unknown>
        if (!hasOwn(snapshot, field)) continue
        isPresent = true
        const rawCollection = snapshot[field]
        if (!isRecord(rawCollection)) fail(`link "${source.input.sourceLabel}" has an invalid "${field}" map`)

        for (const key of Object.keys(rawCollection).sort(compareStrings)) {
            const value = rawCollection[key]
            if (!isRecord(value)) {
                fail(`link "${source.input.sourceLabel}" has an invalid "${field}" entry for key "${key}"`)
            }
            const previous = entriesByKey.get(key)
            if (previous && !isDeepStrictEqual(previous.value, value)) {
                fail(`conflicting "${field}" entries for key "${key}" in links "${previous.linkId}" and "${source.input.sourceLabel}"`)
            }
            if (!previous) entriesByKey.set(key, { value, linkId: source.input.sourceLabel })
        }
    }

    if (!isPresent) return undefined
    return Object.fromEntries(
        Array.from(entriesByKey.entries())
            .sort(([left], [right]) => compareStrings(left, right))
            .map(([key, entry]) => [key, entry.value])
    )
}

const resolveCompositionSourceMetadata = (sources: OrderedSource[], primarySource: OrderedSource): Record<string, unknown> => {
    const fields = ['version', 'generatedAt', 'metahubId'] as const
    const primarySnapshot = primarySource.input.syncContext.snapshot as Record<string, unknown>
    const metadata: Record<string, unknown> = {}

    for (const field of fields) {
        const presence = sources.map(({ input }) => hasOwn(input.syncContext.snapshot, field))
        if (!presence.some(Boolean)) continue
        if (presence.some((isPresent) => !isPresent)) {
            fail(`incompatible source metadata presence for "${field}"`)
        }

        const values = sources.map(({ input }) => ({
            value: (input.syncContext.snapshot as Record<string, unknown>)[field],
            linkId: input.sourceLabel
        }))
        const first = values[0]!
        if (field === 'version') {
            if (typeof first.value !== 'number' || !Number.isSafeInteger(first.value) || first.value < 0) {
                fail(`link "${first.linkId}" has an invalid snapshot version`)
            }
            for (const entry of values.slice(1)) {
                if (!isDeepStrictEqual(first.value, entry.value)) {
                    fail(`incompatible snapshot versions in links "${first.linkId}" and "${entry.linkId}"`)
                }
            }
        } else {
            for (const entry of values) assertNonEmptyString(entry.value, field, entry.linkId)
        }

        // These fields describe each source independently. The first direct connector
        // root remains the legacy scalar provenance; sourceGraphLock retains every source.
        metadata[field] = primarySnapshot[field]
    }

    return metadata
}

interface DataBucketState {
    rows: unknown[]
    linkId: string
}

const identifyRow = (row: unknown): string | null => {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id.length === 0 || row.id.trim() !== row.id) return null
    return row.id
}

const deduplicateRowsWithinSource = (field: string, rows: unknown[], linkId: string): unknown[] => {
    const output: unknown[] = []
    const rowsById = new Map<string, unknown>()
    for (const row of rows) {
        const id = identifyRow(row)
        if (!id) {
            output.push(row)
            continue
        }
        const previous = rowsById.get(id)
        if (previous !== undefined && !isDeepStrictEqual(previous, row)) {
            fail(`conflicting "${field}" rows with id "${id}" in link "${linkId}"`)
        }
        if (previous === undefined) {
            rowsById.set(id, row)
            output.push(row)
        }
    }
    return output
}

const mergeStableDataRows = (field: string, left: DataBucketState, rightRows: unknown[], rightLinkId: string): unknown[] => {
    if (left.rows.length === 0) return deduplicateRowsWithinSource(field, rightRows, rightLinkId)
    if (rightRows.length === 0) return left.rows

    const merged: unknown[] = []
    const rowsById = new Map<string, { value: unknown; linkId: string }>()
    for (const [rows, linkId] of [
        [left.rows, left.linkId],
        [rightRows, rightLinkId]
    ] as const) {
        for (const row of rows) {
            const id = identifyRow(row)
            if (!id) {
                fail(`cannot merge "${field}" bucket across links "${left.linkId}" and "${rightLinkId}" because a row has no stable id`)
            }
            const previous = rowsById.get(id)
            if (previous && !isDeepStrictEqual(previous.value, row)) {
                fail(`conflicting "${field}" rows with id "${id}" in links "${previous.linkId}" and "${linkId}"`)
            }
            if (!previous) {
                rowsById.set(id, { value: row, linkId })
                merged.push(row)
            }
        }
    }
    return merged
}

const mergeDataBucketCollection = (
    sources: OrderedSource[],
    field: string,
    selectValue: (snapshot: PublishedApplicationSnapshot) => { present: boolean; value: unknown } = (snapshot) => ({
        present: hasOwn(snapshot, field),
        value: (snapshot as unknown as Record<string, unknown>)[field]
    })
): Record<string, unknown[]> | undefined => {
    const bucketsByKey = new Map<string, DataBucketState>()
    let isPresent = false

    for (const source of sources) {
        const selected = selectValue(source.input.syncContext.snapshot)
        if (!selected.present) continue
        isPresent = true
        if (!isRecord(selected.value)) fail(`link "${source.input.sourceLabel}" has an invalid "${field}" map`)

        for (const key of Object.keys(selected.value).sort(compareStrings)) {
            const rawRows = selected.value[key]
            if (!Array.isArray(rawRows)) {
                fail(`link "${source.input.sourceLabel}" has an invalid "${field}" bucket for key "${key}"`)
            }
            const previous = bucketsByKey.get(key)
            if (!previous) {
                bucketsByKey.set(key, {
                    rows: deduplicateRowsWithinSource(field, rawRows, source.input.sourceLabel),
                    linkId: source.input.sourceLabel
                })
            } else {
                const previousWasEmpty = previous.rows.length === 0
                previous.rows = mergeStableDataRows(field, previous, rawRows, source.input.sourceLabel)
                if (previousWasEmpty && rawRows.length > 0) previous.linkId = source.input.sourceLabel
            }
        }
    }

    if (!isPresent) return undefined
    const entries = Array.from(bucketsByKey.entries()).sort(([left], [right]) => compareStrings(left, right))
    return Object.fromEntries(entries.map(([key, state]) => [key, state.rows])) as Record<string, unknown[]>
}

const mergeFixedValueCollections = (sources: OrderedSource[]): Record<string, unknown[]> | undefined => {
    const selectValue = (snapshot: PublishedApplicationSnapshot): { present: boolean; value: unknown } => {
        const hasFixedValues = hasOwn(snapshot, 'fixedValues')
        const hasLegacyConstants = hasOwn(snapshot, 'constants')
        if (hasFixedValues && hasLegacyConstants && !isDeepStrictEqual(snapshot.fixedValues, snapshot.constants)) {
            fail('a publication snapshot contains conflicting "fixedValues" and legacy "constants" collections')
        }
        return {
            present: hasFixedValues || hasLegacyConstants,
            value: hasFixedValues ? snapshot.fixedValues : snapshot.constants
        }
    }
    return mergeDataBucketCollection(sources, 'fixedValues/constants', selectValue)
}

const resolveSourceDefaultLayout = (source: OrderedSource): string | null => {
    const snapshot = source.input.syncContext.snapshot
    if (source.input.origin.kind !== 'connector') return null
    const linkId = source.input.connectorPublicationLinkId
    const globalLayouts = Array.isArray(snapshot.layouts) ? snapshot.layouts : []
    const flaggedDefaults = globalLayouts.filter((layout) => isRecord(layout) && layout.isDefault === true)

    if (flaggedDefaults.length > 1) {
        fail(`link "${linkId}" declares multiple default global layouts`)
    }

    const explicitDefault = snapshot.defaultLayoutId
    if (explicitDefault !== undefined && explicitDefault !== null && typeof explicitDefault !== 'string') {
        fail(`link "${linkId}" has an invalid defaultLayoutId`)
    }
    const flaggedDefaultId = flaggedDefaults.length === 1 && isRecord(flaggedDefaults[0]) ? flaggedDefaults[0].id : null

    if (typeof explicitDefault === 'string' && flaggedDefaultId !== null && explicitDefault !== flaggedDefaultId) {
        fail(`link "${linkId}" has conflicting defaultLayoutId and isDefault declarations`)
    }

    const layoutId = typeof explicitDefault === 'string' ? explicitDefault : typeof flaggedDefaultId === 'string' ? flaggedDefaultId : null
    if (layoutId !== null && !globalLayouts.some((layout) => isRecord(layout) && layout.id === layoutId)) {
        fail(`link "${linkId}" default layout "${layoutId}" is not a global layout in that source`)
    }
    return layoutId
}

const validateComposedSnapshot = (snapshot: PublishedApplicationSnapshot, linkId: string): void => {
    try {
        validateMarketingSnapshotTransportLayouts(snapshot)
        validateSnapshotLayoutIdentities(snapshot)
    } catch (error) {
        fail(`composition selected through link "${linkId}" produced an invalid snapshot: ${errorMessage(error)}`)
    }
}

/**
 * Compose a complete, validated publication graph without mutating inputs.
 * Runtime collections follow deterministic dependency-first order; the first
 * connector root in declared connector order supplies the default global layout.
 */
export function composePublishedApplicationPublications(
    sources: readonly PublishedApplicationPublicationCompositionSource[]
): PublishedApplicationCompositionResult {
    const orderedSources = normalizeAndSortSources(sources)
    const directSources = orderedSources.filter((source) => source.input.origin.kind === 'connector').sort(compareConnectorSources)
    const firstSource = orderedSources[0]
    const envelope = firstSource?.input.syncContext.snapshot.versionEnvelope
    for (const source of orderedSources.slice(1)) {
        if (!isDeepStrictEqual(envelope, source.input.syncContext.snapshot.versionEnvelope)) {
            fail(`incompatible version envelopes in sources "${firstSource?.input.sourceLabel}" ` + `and "${source.input.sourceLabel}"`)
        }
    }

    const { snapshotEntities, entities } = mergeEntities(orderedSources)
    validatePhysicalTableNameConflicts(orderedSources)
    const dataCollections = {
        elements: mergeDataBucketCollection(orderedSources, 'elements'),
        optionValues: mergeDataBucketCollection(orderedSources, 'optionValues'),
        fixedValues: mergeFixedValueCollections(orderedSources)
    }

    const mergedArrayCollections: Partial<Record<ArrayCollectionField, unknown[]>> = {}
    for (const field of ARRAY_COLLECTION_FIELDS) {
        const value = mergeIdentifiedArrayCollection(orderedSources, field)
        if (value !== undefined) mergedArrayCollections[field] = value
    }

    const mergedObjectCollections = {
        entityTypeDefinitions: mergeKeyedObjectCollection(orderedSources, 'entityTypeDefinitions'),
        systemFields: mergeKeyedObjectCollection(orderedSources, 'systemFields')
    }
    const mergedKeyedArrayCollections = {
        packages: mergeKeyedArrayCollection(orderedSources, 'packages'),
        settings: mergeKeyedArrayCollection(orderedSources, 'settings')
    }
    const sourceMetadata = resolveCompositionSourceMetadata(orderedSources, directSources[0]!)

    const defaultSelection = directSources.reduce<DefaultLayoutSelection | null>((selection, source) => {
        const layoutId = resolveSourceDefaultLayout(source)
        return selection ?? (layoutId === null ? null : { layoutId, source })
    }, null)

    const knownFields = new Set<string>([
        'version',
        'versionEnvelope',
        'generatedAt',
        'metahubId',
        'sourceGraph',
        'entities',
        'entityTypeDefinitions',
        'elements',
        'optionValues',
        'constants',
        'fixedValues',
        'sharedComponents',
        'sharedFixedValues',
        'sharedOptionValues',
        'sharedEntityOverrides',
        'systemFields',
        'modules',
        'packages',
        'settings',
        'layouts',
        'layoutZoneWidgets',
        'scopedLayouts',
        'layoutWidgetOverrides',
        'defaultLayoutId'
    ])
    const unknownFields = new Map<string, { value: unknown; linkId: string }>()
    for (const source of orderedSources) {
        const snapshot = source.input.syncContext.snapshot as unknown as Record<string, unknown>
        for (const field of Object.keys(snapshot).sort(compareStrings)) {
            if (knownFields.has(field)) continue
            const previous = unknownFields.get(field)
            if (previous && !isDeepStrictEqual(previous.value, snapshot[field])) {
                fail(
                    `unsupported snapshot field "${field}" conflicts between links "${previous.linkId}" ` +
                        `and "${source.input.sourceLabel}"`
                )
            }
            if (!previous) unknownFields.set(field, { value: snapshot[field], linkId: source.input.sourceLabel })
        }
    }

    const unknownFieldEntries = Array.from(unknownFields.entries()).sort(([left], [right]) => compareStrings(left, right))
    const mergedSnapshotRecord: Record<string, unknown> = {
        ...Object.fromEntries(unknownFieldEntries.map(([field, value]) => [field, value.value])),
        ...sourceMetadata,
        ...(envelope === undefined ? {} : { versionEnvelope: envelope }),
        entities: snapshotEntities,
        ...Object.fromEntries(Object.entries(mergedObjectCollections).filter(([, value]) => value !== undefined)),
        ...Object.fromEntries(Object.entries(mergedKeyedArrayCollections).filter(([, value]) => value !== undefined)),
        ...Object.fromEntries(Object.entries(dataCollections).filter(([, value]) => value !== undefined)),
        ...mergedArrayCollections,
        defaultLayoutId: defaultSelection?.layoutId ?? null
    }

    if (Array.isArray(mergedSnapshotRecord.layouts)) {
        mergedSnapshotRecord.layouts = (mergedSnapshotRecord.layouts as unknown[]).map((layout) => {
            if (!isRecord(layout)) return layout
            return {
                ...layout,
                isDefault: defaultSelection !== null && layout.id === defaultSelection.layoutId
            }
        })
    }

    const snapshot = mergedSnapshotRecord as PublishedApplicationSnapshot
    validateComposedSnapshot(
        snapshot,
        defaultSelection?.source.input.connectorPublicationLinkId ?? directSources[0]!.input.connectorPublicationLinkId
    )

    const sourceGraphLock = applicationPublicationCompositionGraphLockSchema.parse({
        schemaVersion: PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION,
        orderPolicy: PUBLICATION_COMPOSITION_GRAPH_ORDER_POLICY,
        sources: orderedSources.map(
            ({ input, snapshotHash, sourceGraph }): ApplicationPublicationCompositionGraphSource => ({
                sourceId: sourceGraph.sourceId,
                namespace: sourceGraph.namespace,
                owner: sourceGraph.owner,
                sourceMetahubId: sourceGraph.sourceId,
                publicationId: input.syncContext.publicationId,
                publicationVersionId: input.syncContext.publicationVersionId,
                snapshotHash,
                dependencies: [...sourceGraph.dependencies].sort(
                    (left, right) => compareStrings(left.namespace, right.namespace) || compareStrings(left.sourceId, right.sourceId)
                ),
                origin:
                    input.origin.kind === 'connector'
                        ? {
                              kind: 'connector',
                              connectorId: input.connectorId,
                              linkId: input.connectorPublicationLinkId,
                              connectorSortOrder: input.connectorSortOrder,
                              publicationSortOrder: input.publicationSortOrder
                          }
                        : { kind: 'dependency' },
                accessState: 'available',
                updatePolicy: 'pinned'
            })
        ),
        defaultLayoutSourceLinkId: defaultSelection?.source.input.connectorPublicationLinkId ?? null
    })

    const sourceLock: PublishedApplicationCompositionLockV1 = applicationPublicationCompositionLockSchema.parse({
        schemaVersion: PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION,
        orderPolicy: PUBLICATION_COMPOSITION_ORDER_POLICY,
        sources: directSources.map(({ input, snapshotHash }) => ({
            connectorId: input.connectorId,
            linkId: input.connectorPublicationLinkId,
            publicationId: input.syncContext.publicationId,
            publicationVersionId: input.syncContext.publicationVersionId,
            snapshotHash,
            ...(input.connectorPublicationLinkVersion === undefined ? {} : { linkVersion: input.connectorPublicationLinkVersion }),
            connectorSortOrder: input.connectorSortOrder,
            publicationSortOrder: input.publicationSortOrder
        })),
        defaultLayoutSourceLinkId: defaultSelection?.source.input.connectorPublicationLinkId ?? null,
        sourceGraphLock
    })

    return { snapshot, entities, sourceLock }
}
