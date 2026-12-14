import { createHash } from 'node:crypto'
import type { EntityDefinition } from '@universo-react/schema-ddl'
import { calculateCanonicalApplicationReleaseSnapshotHash } from '../../../services/applicationReleaseBundle'
import type { PublishedApplicationSnapshot } from '../../../services/applicationSyncContracts'
import {
    applicationPublicationCompositionGraphLockSchema,
    type ApplicationPublicationSourceDependency,
    type ApplicationPublicationSourceGraphSnapshot
} from '@universo-react/types'
import {
    composePublishedApplicationPublications,
    PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION,
    PUBLICATION_COMPOSITION_ORDER_POLICY,
    type PublishedApplicationPublicationCompositionSource
} from '../../../routes/sync/syncPublicationComposition'

const VERSION_ENVELOPE = {
    structureVersion: '0.1.0',
    templateVersion: null,
    snapshotFormatVersion: 1 as const
} as const

const uuidV7For = (label: string): string => {
    const bytes = Buffer.alloc(16)
    Buffer.from('019ccefc2f7b', 'hex').copy(bytes, 0)
    createHash('sha256').update(label).digest().subarray(0, 10).copy(bytes, 6)
    bytes[6] = (bytes[6]! & 0x0f) | 0x70
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = bytes.toString('hex')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const createSnapshot = (overrides: Partial<PublishedApplicationSnapshot> = {}): PublishedApplicationSnapshot => ({
    versionEnvelope: VERSION_ENVELOPE,
    entities: {},
    ...overrides
})

const createEntitySnapshot = (id: string, codename: string, marker = 'same') =>
    ({
        id,
        codename,
        kind: 'object',
        presentation: { name: marker },
        fields: []
    } as unknown as PublishedApplicationSnapshot['entities'][string])

const createEntityDefinition = (id: string, codename: string, marker = 'same') =>
    ({
        id,
        codename,
        kind: 'object',
        presentation: { name: marker },
        fields: []
    } as unknown as EntityDefinition)

const createSharedComponent = (dataType: string): NonNullable<PublishedApplicationSnapshot['sharedComponents']>[number] =>
    ({ id: 'shared-component-1', codename: 'SharedTitle', dataType } as unknown as NonNullable<
        PublishedApplicationSnapshot['sharedComponents']
    >[number])

const createPackageSnapshot = (packageName: string, version: string): NonNullable<PublishedApplicationSnapshot['packages']>[number] => ({
    packageName,
    version,
    source: {
        kind: 'workspace',
        packageName,
        importName: packageName,
        upstreamPackageName: packageName,
        upstreamVersion: version,
        runtimeTargets: ['server']
    },
    isActive: true
})

const createSource = (
    snapshot: PublishedApplicationSnapshot,
    options: {
        connectorId?: string
        connectorSortOrder?: number
        linkId?: string
        publicationId?: string
        publicationSortOrder?: number
        publicationVersionId?: string
        connectorPublicationLinkVersion?: number
        entities?: EntityDefinition[]
        snapshotHash?: string | null
        sourceId?: string
        namespace?: string
        owner?: ApplicationPublicationSourceGraphSnapshot['owner']
        dependencies?: ApplicationPublicationSourceDependency[]
        origin?: 'dependency'
        includeSourceGraph?: boolean
    } = {}
): PublishedApplicationPublicationCompositionSource => {
    const linkIdLabel = options.linkId ?? 'link-1'
    const linkId = uuidV7For(linkIdLabel)
    const sourceId = options.sourceId ?? uuidV7For(`source-${linkIdLabel}`)
    const sourceGraph =
        options.includeSourceGraph === false
            ? undefined
            : {
                  schemaVersion: 1 as const,
                  sourceId,
                  namespace: options.namespace ?? `metahub.${sourceId.replaceAll('-', '').slice(0, 20)}`,
                  owner: options.owner ?? { kind: 'user' as const, id: uuidV7For('source-owner') },
                  dependencies: options.dependencies ?? []
              }
    const normalizedSnapshot = {
        ...snapshot,
        metahubId: sourceId,
        ...(sourceGraph === undefined ? {} : { sourceGraph })
    } as PublishedApplicationSnapshot
    return {
        connectorId: uuidV7For(options.connectorId ?? 'connector-1'),
        connectorSortOrder: options.connectorSortOrder ?? 0,
        connectorPublicationLinkId: linkId,
        ...(options.connectorPublicationLinkVersion === undefined
            ? {}
            : { connectorPublicationLinkVersion: options.connectorPublicationLinkVersion }),
        publicationSortOrder: options.publicationSortOrder ?? 0,
        ...(options.origin === 'dependency' ? { origin: { kind: 'dependency' as const } } : {}),
        syncContext: {
            publicationId: uuidV7For(options.publicationId ?? `publication-${linkIdLabel}`),
            publicationVersionId: uuidV7For(options.publicationVersionId ?? `publication-version-${linkIdLabel}`),
            snapshotHash: options.snapshotHash ?? null,
            snapshot: normalizedSnapshot,
            entities: options.entities ?? [],
            publicationSnapshot: normalizedSnapshot as unknown as Record<string, unknown>
        }
    }
}

const dependencyOf = (source: PublishedApplicationPublicationCompositionSource): ApplicationPublicationSourceDependency => {
    const sourceGraph = source.syncContext.snapshot.sourceGraph as { sourceId: string; namespace: string }
    const publicationSnapshot = source.syncContext.publicationSnapshot as unknown as PublishedApplicationSnapshot
    return {
        sourceId: sourceGraph.sourceId,
        namespace: sourceGraph.namespace,
        sourceMetahubId: sourceGraph.sourceId,
        publicationId: source.syncContext.publicationId,
        publicationVersionId: source.syncContext.publicationVersionId,
        snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(publicationSnapshot, 'publication'),
        required: true
    }
}

const createGlobalLayout = (id: string, isDefault: boolean) => ({
    id,
    templateKey: 'dashboard',
    compositionMode: 'independent',
    baseLayoutId: null,
    name: { en: `Layout ${id}` },
    config: {},
    isActive: true,
    isDefault,
    sortOrder: 0
})

describe('composePublishedApplicationPublications', () => {
    it('produces the same composition and lock regardless of input source order', () => {
        const later = createSource(createSnapshot({ entities: { 'entity-later': createEntitySnapshot('entity-later', 'later') } }), {
            connectorId: 'connector-b',
            connectorSortOrder: 4,
            linkId: 'link-later',
            publicationSortOrder: 2,
            entities: [createEntityDefinition('entity-later', 'later')]
        })
        const earlier = createSource(
            createSnapshot({ entities: { 'entity-earlier': createEntitySnapshot('entity-earlier', 'earlier') } }),
            {
                connectorId: 'connector-a',
                connectorSortOrder: 1,
                linkId: 'link-earlier',
                publicationSortOrder: 3,
                entities: [createEntityDefinition('entity-earlier', 'earlier')]
            }
        )

        const forward = composePublishedApplicationPublications([later, earlier])
        const reverse = composePublishedApplicationPublications([earlier, later])

        expect(forward).toEqual(reverse)
        expect(forward.sourceLock).toMatchObject({
            schemaVersion: PUBLICATION_COMPOSITION_LOCK_SCHEMA_VERSION,
            orderPolicy: PUBLICATION_COMPOSITION_ORDER_POLICY,
            sources: [
                expect.objectContaining({ linkId: uuidV7For('link-earlier'), connectorSortOrder: 1, publicationSortOrder: 3 }),
                expect.objectContaining({ linkId: uuidV7For('link-later'), connectorSortOrder: 4, publicationSortOrder: 2 })
            ],
            defaultLayoutSourceLinkId: null
        })
        expect(forward.sourceLock.sources.every((source) => source.snapshotHash.length > 0)).toBe(true)
        expect(forward.sourceLock.sources[0]?.snapshotHash).toBe(
            calculateCanonicalApplicationReleaseSnapshotHash(earlier.syncContext.snapshot, 'publication')
        )
        expect(forward.entities.map((entity) => entity.id)).toEqual(['entity-earlier', 'entity-later'])
    })

    it('composes three direct publication sources in their declared connector order', () => {
        const sources = ['c', 'a', 'b'].map((key) => {
            const id = `entity-${key}`
            const codename = `object_${key}`
            return createSource(createSnapshot({ entities: { [id]: createEntitySnapshot(id, codename) } }), {
                connectorId: `connector-${key}`,
                connectorSortOrder: ['a', 'b', 'c'].indexOf(key) + 1,
                linkId: `link-${key}`,
                connectorPublicationLinkVersion: 1,
                entities: [createEntityDefinition(id, codename)]
            })
        })

        const result = composePublishedApplicationPublications(sources)

        expect(result.sourceLock.sources.map((source) => source.connectorId)).toEqual([
            uuidV7For('connector-a'),
            uuidV7For('connector-b'),
            uuidV7For('connector-c')
        ])
        expect(result.sourceLock.sources.every((source) => source.linkVersion === 1)).toBe(true)
        expect(result.entities.map((entity) => entity.id)).toEqual(['entity-a', 'entity-b', 'entity-c'])
    })

    it('locks exact transitive dependencies in deterministic dependency-first order and preserves root identities', () => {
        const dependencyId = 'entity-transitive-dependency'
        const dependency = createSource(
            createSnapshot({ entities: { [dependencyId]: createEntitySnapshot(dependencyId, 'dependency') } }),
            {
                linkId: 'transitive-dependency',
                entities: [createEntityDefinition(dependencyId, 'dependency')]
            }
        )
        const rootId = 'entity-direct-root'
        const root = createSource(createSnapshot({ entities: { [rootId]: createEntitySnapshot(rootId, 'root') } }), {
            linkId: 'direct-root',
            connectorId: 'direct-connector',
            connectorSortOrder: 7,
            publicationSortOrder: 3,
            connectorPublicationLinkVersion: 4,
            dependencies: [dependencyOf(dependency)],
            entities: [createEntityDefinition(rootId, 'root')]
        })

        const result = composePublishedApplicationPublications([{ ...dependency, origin: { kind: 'dependency' } }, root])
        const rootGraphSourceId = (root.syncContext.snapshot.sourceGraph as { sourceId: string }).sourceId
        const dependencyGraphSourceId = (dependency.syncContext.snapshot.sourceGraph as { sourceId: string }).sourceId

        expect(result.sourceLock.sources).toEqual([
            expect.objectContaining({
                connectorId: uuidV7For('direct-connector'),
                linkId: uuidV7For('direct-root'),
                linkVersion: 4
            })
        ])
        expect(result.sourceLock.sourceGraphLock?.orderPolicy).toBe('connector-publication-topological-order-v1')
        expect(result.sourceLock.sourceGraphLock?.sources.map((source) => source.sourceId)).toEqual([
            dependencyGraphSourceId,
            rootGraphSourceId
        ])
        expect(result.sourceLock.sourceGraphLock?.sources[0]?.origin).toEqual({ kind: 'dependency' })
        expect(result.sourceLock.sourceGraphLock?.sources[1]?.origin).toEqual({
            kind: 'connector',
            connectorId: uuidV7For('direct-connector'),
            linkId: uuidV7For('direct-root'),
            connectorSortOrder: 7,
            publicationSortOrder: 3
        })
        expect(result.sourceLock.sourceGraphLock?.sources[1]?.dependencies).toEqual([dependencyOf(dependency)])
        expect(result.snapshot).not.toHaveProperty('sourceGraph')
        expect(result.snapshot.entities).toHaveProperty(dependencyId)
    })

    it('preserves non-user source owners supported by the shared Contracts graph', () => {
        const workspaceOwner = { kind: 'workspace' as const, id: uuidV7For('source-workspace-owner') }
        const source = createSource(createSnapshot(), { linkId: 'workspace-owned-source', owner: workspaceOwner })

        expect(composePublishedApplicationPublications([source]).sourceLock.sourceGraphLock?.sources[0]?.owner).toEqual(workspaceOwner)
    })

    it('rejects noncanonical UUID, namespace, and digest values from the Contracts lock format', () => {
        const source = createSource(createSnapshot(), {
            linkId: 'canonical-lock-source',
            sourceId: '019b0000-0000-7000-8000-00000000000a'
        })
        const graphLock = composePublishedApplicationPublications([source]).sourceLock.sourceGraphLock!
        const graphSource = graphLock.sources[0]!
        const parseWithSource = (sourceOverride: typeof graphSource) =>
            applicationPublicationCompositionGraphLockSchema.safeParse({ ...graphLock, sources: [sourceOverride] })

        expect(applicationPublicationCompositionGraphLockSchema.safeParse(graphLock).success).toBe(true)
        expect(parseWithSource({ ...graphSource, sourceId: graphSource.sourceId.replace('a', 'A') }).success).toBe(false)
        expect(parseWithSource({ ...graphSource, namespace: `${graphSource.namespace}\n` }).success).toBe(false)
        expect(parseWithSource({ ...graphSource, snapshotHash: `${graphSource.snapshotHash}\n` }).success).toBe(false)
    })

    it('deduplicates one exact dependency shared by multiple direct roots', () => {
        const dependency = createSource(createSnapshot(), { linkId: 'shared-dependency' })
        const firstRoot = createSource(createSnapshot(), {
            linkId: 'first-root',
            connectorId: 'first-connector',
            connectorSortOrder: 1,
            dependencies: [dependencyOf(dependency)]
        })
        const secondRoot = createSource(createSnapshot(), {
            linkId: 'second-root',
            connectorId: 'second-connector',
            connectorSortOrder: 2,
            dependencies: [dependencyOf(dependency)]
        })

        const result = composePublishedApplicationPublications([
            { ...dependency, origin: { kind: 'dependency' } },
            secondRoot,
            firstRoot,
            { ...dependency, origin: { kind: 'dependency' } }
        ])

        expect(result.sourceLock.sources).toHaveLength(2)
        expect(result.sourceLock.sourceGraphLock?.sources).toHaveLength(3)
        expect(result.sourceLock.sourceGraphLock?.sources.filter((source) => source.origin.kind === 'dependency')).toHaveLength(1)
        expect(result.sourceLock.sourceGraphLock?.sources[0]?.sourceId).toBe(
            (dependency.syncContext.snapshot.sourceGraph as { sourceId: string }).sourceId
        )
    })

    it('locks the immutable publication hash when shared fields are materialized into runtime entities', () => {
        const sharedField = {
            id: 'shared-field-1',
            codename: 'SharedTitle',
            dataType: 'STRING',
            isRequired: false,
            isDisplayComponent: false,
            presentation: { name: { en: 'Shared title' }, description: {} },
            validationRules: {},
            uiConfig: {},
            sortOrder: 0
        }
        const entity = createEntitySnapshot('entity-shared', 'products')
        const publishedDependency = createSource(
            createSnapshot({
                entities: { [entity.id]: entity },
                sharedComponents: [sharedField as unknown as NonNullable<PublishedApplicationSnapshot['sharedComponents']>[number]]
            }),
            { linkId: 'immutable-dependency' }
        )
        const immutablePublicationSnapshot = publishedDependency.syncContext.publicationSnapshot as unknown as PublishedApplicationSnapshot
        const runtimeSnapshot: PublishedApplicationSnapshot = {
            ...publishedDependency.syncContext.snapshot,
            entities: {
                ...publishedDependency.syncContext.snapshot.entities,
                [entity.id]: { ...entity, fields: [sharedField] } as unknown as PublishedApplicationSnapshot['entities'][string]
            }
        }
        const runtimeDependency: PublishedApplicationPublicationCompositionSource = {
            ...publishedDependency,
            syncContext: {
                ...publishedDependency.syncContext,
                snapshot: runtimeSnapshot,
                snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(runtimeSnapshot, 'publication')
            }
        }
        const root = createSource(createSnapshot(), {
            linkId: 'root-with-materialized-dependency',
            dependencies: [dependencyOf(publishedDependency)]
        })

        const result = composePublishedApplicationPublications([runtimeDependency, root])
        const sourceGraph = result.sourceLock.sourceGraphLock?.sources.find(
            (source) => source.sourceId === (publishedDependency.syncContext.snapshot.sourceGraph as { sourceId: string }).sourceId
        )

        expect(runtimeSnapshot).not.toEqual(immutablePublicationSnapshot)
        expect(sourceGraph?.snapshotHash).toBe(
            calculateCanonicalApplicationReleaseSnapshotHash(immutablePublicationSnapshot, 'publication')
        )
        expect(result.snapshot.entities[entity.id]).toMatchObject({ fields: [sharedField] })
    })

    it('rejects an incomplete or stale exact dependency graph before composition', () => {
        const dependency = createSource(createSnapshot(), { linkId: 'pinned-dependency' })
        const edge = dependencyOf(dependency)
        const rootMissing = createSource(createSnapshot(), { linkId: 'root-missing', dependencies: [edge] })
        const rootStale = createSource(createSnapshot(), {
            linkId: 'root-stale',
            dependencies: [{ ...edge, snapshotHash: 'f'.repeat(64) }]
        })

        expect(() => composePublishedApplicationPublications([rootMissing])).toThrow(/missing or stale exact dependency/)
        expect(() => composePublishedApplicationPublications([{ ...dependency, origin: { kind: 'dependency' } }, rootStale])).toThrow(
            /missing or stale exact dependency/
        )
    })

    it('rejects publications that omit their captured source graph', () => {
        const source = createSource(createSnapshot(), { includeSourceGraph: false })

        expect(() => composePublishedApplicationPublications([source])).toThrow(/missing or invalid exact source graph/)
    })

    it('merges keyed runtime definitions and preserves deterministic source metadata', () => {
        const first = createSource(
            createSnapshot({
                version: 1,
                generatedAt: '2026-12-01T00:00:00.000Z',
                metahubId: 'metahub-first',
                entities: { 'entity-first': createEntitySnapshot('entity-first', 'first') },
                entityTypeDefinitions: { object: { codename: 'object', presentation: { name: 'Object' } } },
                systemFields: { 'entity-first': { fields: [{ key: 'app.published', enabled: true }] } }
            }),
            {
                connectorId: 'connector-first',
                connectorSortOrder: 1,
                linkId: 'link-first',
                entities: [createEntityDefinition('entity-first', 'first')]
            }
        )
        const second = createSource(
            createSnapshot({
                version: 1,
                generatedAt: '2026-12-02T00:00:00.000Z',
                metahubId: 'metahub-second',
                entities: { 'entity-second': createEntitySnapshot('entity-second', 'second') },
                entityTypeDefinitions: { page: { codename: 'page', presentation: { name: 'Page' } } },
                systemFields: { 'entity-second': { fields: [{ key: 'app.published', enabled: false }] } }
            }),
            {
                connectorId: 'connector-second',
                connectorSortOrder: 2,
                linkId: 'link-second',
                entities: [createEntityDefinition('entity-second', 'second')]
            }
        )

        const result = composePublishedApplicationPublications([second, first])

        expect(result.snapshot).toMatchObject({
            generatedAt: '2026-12-01T00:00:00.000Z',
            metahubId: uuidV7For('source-link-first'),
            entityTypeDefinitions: {
                object: { codename: 'object', presentation: { name: 'Object' } },
                page: { codename: 'page', presentation: { name: 'Page' } }
            },
            systemFields: {
                'entity-first': { fields: [{ key: 'app.published', enabled: true }] },
                'entity-second': { fields: [{ key: 'app.published', enabled: false }] }
            }
        })
    })

    it('rejects conflicting keyed runtime definitions', () => {
        const first = createSource(createSnapshot({ entityTypeDefinitions: { object: { tableName: 'one' } } }), {
            linkId: 'link-first'
        })
        const second = createSource(createSnapshot({ entityTypeDefinitions: { object: { tableName: 'two' } } }), {
            linkId: 'link-second',
            connectorId: 'connector-second',
            connectorSortOrder: 1
        })

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(/conflicting "entityTypeDefinitions" entries/)
    })

    it('merges package and settings collections by their stable keys', () => {
        const first = createSource(
            createSnapshot({
                packages: [createPackageSnapshot('@scope/first', '1.0.0')],
                settings: [{ key: 'feature.first', value: { enabled: true } }]
            }),
            { linkId: 'link-first' }
        )
        const second = createSource(
            createSnapshot({
                packages: [createPackageSnapshot('@scope/second', '2.0.0')],
                settings: [{ key: 'feature.second', value: { enabled: false } }]
            }),
            { linkId: 'link-second', connectorId: 'connector-second', connectorSortOrder: 1 }
        )

        const result = composePublishedApplicationPublications([second, first])

        expect(result.snapshot.packages).toEqual([
            createPackageSnapshot('@scope/first', '1.0.0'),
            createPackageSnapshot('@scope/second', '2.0.0')
        ])
        expect(result.snapshot.settings).toEqual([
            { key: 'feature.first', value: { enabled: true } },
            { key: 'feature.second', value: { enabled: false } }
        ])
    })

    it('rejects package name collisions with different versions', () => {
        const first = createSource(createSnapshot({ packages: [createPackageSnapshot('@scope/shared', '1.0.0')] }), {
            linkId: 'link-first'
        })
        const second = createSource(createSnapshot({ packages: [createPackageSnapshot('@scope/shared', '2.0.0')] }), {
            linkId: 'link-second',
            connectorId: 'connector-second',
            connectorSortOrder: 1
        })

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(/conflicting "packages" entries for key/)
    })

    it('changes the exact source lock when a publication link version changes', () => {
        const snapshot = createSnapshot()
        const first = createSource(snapshot, { linkId: 'link-versioned', connectorPublicationLinkVersion: 1 })
        const second = createSource(snapshot, { linkId: 'link-versioned', connectorPublicationLinkVersion: 2 })

        expect(composePublishedApplicationPublications([first]).sourceLock).not.toEqual(
            composePublishedApplicationPublications([second]).sourceLock
        )
    })

    it('deduplicates exact shared dependencies by stable id', () => {
        const sharedComponent = { id: 'shared-component-1', codename: 'SharedTitle', dataType: 'STRING' } as unknown as NonNullable<
            PublishedApplicationSnapshot['sharedComponents']
        >[number]
        const first = createSource(createSnapshot({ sharedComponents: [sharedComponent] }), { linkId: 'link-a' })
        const second = createSource(createSnapshot({ sharedComponents: [sharedComponent] }), { linkId: 'link-b' })

        const result = composePublishedApplicationPublications([second, first])

        expect(result.snapshot.sharedComponents).toEqual([sharedComponent])
    })

    it('rejects conflicting shared dependencies with the same id', () => {
        const first = createSource(createSnapshot({ sharedComponents: [createSharedComponent('STRING')] }), { linkId: 'link-a' })
        const second = createSource(createSnapshot({ sharedComponents: [createSharedComponent('NUMBER')] }), { linkId: 'link-b' })

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(/conflicting "sharedComponents" entries with id/)
    })

    it('rejects conflicting entity definitions with the same id', () => {
        const first = createSource(
            createSnapshot({ entities: { 'entity-shared': createEntitySnapshot('entity-shared', 'shared', 'first') } }),
            { linkId: 'link-a' }
        )
        const second = createSource(
            createSnapshot({ entities: { 'entity-shared': createEntitySnapshot('entity-shared', 'shared', 'second') } }),
            { linkId: 'link-b' }
        )

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(
            /entity id "entity-shared".*conflicting snapshot definitions/
        )
    })

    it('rejects a codename assigned to different entity ids', () => {
        const first = createSource(createSnapshot({ entities: { 'entity-a': createEntitySnapshot('entity-a', 'duplicate') } }), {
            linkId: 'link-a'
        })
        const second = createSource(createSnapshot({ entities: { 'entity-b': createEntitySnapshot('entity-b', 'duplicate') } }), {
            linkId: 'link-b'
        })

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(
            /entity identity "object:duplicate".*assigned to ids/
        )
    })

    it('rejects physical table name conflicts between different entities', () => {
        const firstId = 'entity-table-first'
        const secondId = 'entity-table-second'
        const first = createSource(
            createSnapshot({
                entities: { [firstId]: { ...createEntitySnapshot(firstId, 'first'), tableName: 'shared_table' } }
            }),
            {
                linkId: 'link-first',
                entities: [{ ...createEntityDefinition(firstId, 'first'), physicalTableEnabled: true, physicalTableName: 'shared_table' }]
            }
        )
        const second = createSource(
            createSnapshot({
                entities: { [secondId]: { ...createEntitySnapshot(secondId, 'second'), tableName: 'shared_table' } }
            }),
            {
                linkId: 'link-second',
                connectorId: 'connector-second',
                connectorSortOrder: 1,
                entities: [{ ...createEntityDefinition(secondId, 'second'), physicalTableEnabled: true, physicalTableName: 'shared_table' }]
            }
        )

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(/physical table name "shared_table" is assigned/)
    })

    it('uses the first ordered source default and records its source link', () => {
        const firstDefaultId = '019d6a25-9427-72a1-856b-56205dffad41'
        const secondDefaultId = '019d6a25-9427-72a1-856b-56205dffad42'
        const firstByOrder = createSource(
            createSnapshot({
                layouts: [createGlobalLayout(firstDefaultId, true)],
                defaultLayoutId: firstDefaultId
            }),
            { connectorId: 'connector-first', connectorSortOrder: 1, linkId: 'link-first' }
        )
        const secondByOrder = createSource(
            createSnapshot({
                layouts: [createGlobalLayout(secondDefaultId, true)],
                defaultLayoutId: secondDefaultId
            }),
            { connectorId: 'connector-second', connectorSortOrder: 2, linkId: 'link-second' }
        )

        const result = composePublishedApplicationPublications([secondByOrder, firstByOrder])

        expect(result.snapshot.defaultLayoutId).toBe(firstDefaultId)
        expect(result.snapshot.layouts).toEqual([
            { ...createGlobalLayout(firstDefaultId, true), isDefault: true },
            { ...createGlobalLayout(secondDefaultId, true), isDefault: false }
        ])
        expect(result.sourceLock.defaultLayoutSourceLinkId).toBe(uuidV7For('link-first'))
    })

    it('rejects multiple defaults declared by one publication', () => {
        const firstId = '019d6a25-9427-72a1-856b-56205dffad43'
        const secondId = '019d6a25-9427-72a1-856b-56205dffad44'
        const source = createSource(
            createSnapshot({
                layouts: [createGlobalLayout(firstId, true), createGlobalLayout(secondId, true)]
            })
        )

        expect(() => composePublishedApplicationPublications([source])).toThrow(/declares multiple default global layouts/)
    })

    it('rejects incompatible version envelopes', () => {
        const first = createSource(createSnapshot(), { linkId: 'link-a' })
        const second = createSource(
            createSnapshot({
                versionEnvelope: { ...VERSION_ENVELOPE, templateVersion: '2.0.0' }
            }),
            { linkId: 'link-b' }
        )

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(/incompatible version envelopes/)
    })

    it('rejects conflicting unsupported snapshot fields', () => {
        const first = createSource(createSnapshot({ vendorRuntime: { mode: 'safe' } }), { linkId: 'link-a' })
        const second = createSource(createSnapshot({ vendorRuntime: { mode: 'unsafe' } }), { linkId: 'link-b' })

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(
            /unsupported snapshot field "vendorRuntime" conflicts/
        )
    })

    it('rejects duplicate publication links before composing them', () => {
        const first = createSource(createSnapshot(), { connectorId: 'connector-a', linkId: 'link-duplicate' })
        const second = createSource(createSnapshot(), { connectorId: 'connector-b', linkId: 'link-duplicate' })

        expect(() => composePublishedApplicationPublications([first, second])).toThrow(/duplicate publication link id/)
    })

    it('rejects a non-null snapshot hash that does not match its publication snapshot', () => {
        const source = createSource(createSnapshot(), { snapshotHash: 'not-the-canonical-hash' })

        expect(() => composePublishedApplicationPublications([source])).toThrow(/snapshotHash could not be verified/)
    })
})
