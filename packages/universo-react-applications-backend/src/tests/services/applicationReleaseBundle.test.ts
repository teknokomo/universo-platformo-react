import {
    calculateCanonicalApplicationReleaseSnapshotHash,
    buildInstalledReleaseMetadataFromBundle,
    calculateApplicationReleaseChecksum,
    createApplicationReleaseBundle,
    extractInstalledReleaseVersion,
    resolveApplicationReleaseSurface,
    resolveApplicationReleaseSnapshotHash,
    validateApplicationReleaseBundleArtifacts
} from '../../services/applicationReleaseBundle'
import { createLoadPublishedApplicationSyncContext } from '../../services/applicationSyncContracts'
import type { PublishedApplicationSnapshot } from '../../services/applicationSyncContracts'
import type { ApplicationLayoutSnapshot, VersionedLocalizedContent } from '@universo-react/types'
import type { PublishedApplicationSyncContext } from '../../services/applicationSyncContracts'

const createCodenameVlc = (primary: string, secondary?: string): VersionedLocalizedContent<string> => ({
    _schema: '1',
    _primary: 'en',
    locales: {
        en: { content: primary, version: 1, isActive: true, createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z' },
        ...(secondary
            ? {
                  ru: {
                      content: secondary,
                      version: 1,
                      isActive: true,
                      createdAt: '1970-01-01T00:00:00.000Z',
                      updatedAt: '1970-01-01T00:00:00.000Z'
                  }
              }
            : {})
    }
})

const createRuVlc = (content: string): VersionedLocalizedContent<string> => ({
    _schema: '1',
    _primary: 'ru',
    locales: {
        ru: { content, version: 1, isActive: true, createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z' }
    }
})

describe('applicationReleaseBundle', () => {
    const snapshot: PublishedApplicationSnapshot = {
        versionEnvelope: {
            structureVersion: '0.1.0',
            templateVersion: null,
            snapshotFormatVersion: 1 as const
        },
        entities: {
            object_products: {
                id: 'object-products',
                codename: createCodenameVlc('products', 'продукты'),
                kind: 'object',
                presentation: { name: createCodenameVlc('Products') },
                physicalTableEnabled: true,
                fields: []
            }
        },
        elements: {},
        layouts: []
    }
    const previousSchemaSnapshot = {
        version: 1,
        generatedAt: '2026-03-13T09:00:00.000Z',
        hasSystemTables: true,
        entities: {}
    }
    const publicationSnapshotHash = calculateCanonicalApplicationReleaseSnapshotHash(snapshot, 'publication')
    const applicationSnapshotHash = calculateCanonicalApplicationReleaseSnapshotHash(snapshot, 'application')

    it('classifies only an active default layout as a user-facing runtime surface', () => {
        expect(resolveApplicationReleaseSurface()).toBe('configuration')
        expect(
            resolveApplicationReleaseSurface({
                layouts: [
                    {
                        isActive: true,
                        isDefault: true
                    } as ApplicationLayoutSnapshot['layouts'][number]
                ]
            })
        ).toBe('runtime')
        expect(
            resolveApplicationReleaseSurface({
                layouts: [
                    {
                        isActive: false,
                        isDefault: true
                    } as ApplicationLayoutSnapshot['layouts'][number]
                ]
            })
        ).toBe('configuration')
    })

    it('keeps the localized display name separate from the stable application key', () => {
        const applicationDisplayName: VersionedLocalizedContent<string> = {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: 'MMOOMM Space',
                    version: 1,
                    isActive: true,
                    createdAt: '1970-01-01T00:00:00.000Z',
                    updatedAt: '1970-01-01T00:00:00.000Z'
                },
                ru: {
                    content: 'Пространство MMOOMM',
                    version: 1,
                    isActive: true,
                    createdAt: '1970-01-01T00:00:00.000Z',
                    updatedAt: '1970-01-01T00:00:00.000Z'
                }
            }
        }
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'mmoomm-full-window',
            applicationDisplayName,
            applicationSurface: 'runtime',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot,
            snapshotHash: publicationSnapshotHash,
            publicationId: 'publication-1',
            publicationVersionId: 'publication-version-1'
        })

        expect(bundle.applicationKey).toBe('mmoomm-full-window')
        expect(bundle.applicationDisplayName).toEqual(applicationDisplayName)
        expect(bundle.applicationSurface).toBe('runtime')
    })

    it('creates a deterministic release bundle contract from a publication snapshot', () => {
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot,
            snapshotHash: publicationSnapshotHash,
            publicationId: 'publication-1',
            publicationVersionId: 'publication-version-1',
            previousReleaseVersion: 'publication-version-0',
            previousSchemaSnapshot,
            generatedAt: '2026-03-13T10:00:00.000Z'
        })

        expect(bundle).toEqual({
            kind: 'application_release_bundle',
            bundleVersion: 2,
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            manifest: expect.objectContaining({
                engineVersion: 'metahub-snapshot/v1',
                structureVersion: '0.1.0',
                sourceKind: 'publication',
                generatedAt: '2026-03-13T10:00:00.000Z',
                applicationId: 'application-1',
                applicationKey: 'products-app',
                publicationId: 'publication-1',
                publicationVersionId: 'publication-version-1',
                snapshotHash: publicationSnapshotHash
            }),
            snapshot,
            bootstrap: {
                kind: 'baseline_sql',
                checksum: expect.any(String),
                payload: {
                    entities: [
                        expect.objectContaining({
                            id: 'object-products',
                            codename: 'products',
                            kind: 'object',
                            config: {}
                        })
                    ],
                    schemaSnapshot: expect.objectContaining({
                        hasSystemTables: expect.any(Boolean),
                        entities: expect.any(Object)
                    })
                }
            },
            incrementalMigration: {
                fromVersion: 'publication-version-0',
                baseSchemaSnapshot: previousSchemaSnapshot,
                kind: 'ddl_plan',
                checksum: expect.any(String),
                diff: expect.objectContaining({
                    hasChanges: true,
                    additive: expect.any(Array),
                    destructive: expect.any(Array)
                }),
                payload: {
                    entities: [
                        expect.objectContaining({
                            id: 'object-products',
                            codename: 'products',
                            kind: 'object',
                            config: {}
                        })
                    ],
                    schemaSnapshot: expect.objectContaining({
                        hasSystemTables: expect.any(Boolean),
                        entities: expect.any(Object)
                    })
                }
            }
        })
        expect(bundle.bootstrap.checksum).toHaveLength(64)
        expect(bundle.incrementalMigration.checksum).toHaveLength(64)
    })

    it('preserves entity type resource labels as metadata without changing executable schema payload', () => {
        const objectEntityType = {
            id: 'standard-type-object',
            kindKey: 'object',
            codename: createCodenameVlc('object'),
            presentation: {},
            capabilities: { dataSchema: { enabled: true } },
            ui: {
                iconName: 'IconDatabase',
                tabs: ['general'],
                sidebarSection: 'objects',
                nameKey: 'metahubs:objects.title',
                resourceSurfaces: [
                    {
                        key: 'components',
                        capability: 'dataSchema',
                        routeSegment: 'components',
                        title: createCodenameVlc('Properties', 'Свойства'),
                        fallbackTitle: 'Properties'
                    }
                ]
            },
            config: {},
            published: true
        }

        const renamedResourceSurfaces = [
            {
                ...objectEntityType.ui.resourceSurfaces[0],
                title: createCodenameVlc('Components', 'Атрибуты'),
                fallbackTitle: 'Components'
            }
        ]
        const snapshotWithResourceLabel: PublishedApplicationSnapshot = {
            ...snapshot,
            entityTypeDefinitions: { object: objectEntityType }
        }
        const snapshotWithRenamedResourceLabel: PublishedApplicationSnapshot = {
            ...snapshot,
            entityTypeDefinitions: {
                object: {
                    ...objectEntityType,
                    ui: { ...objectEntityType.ui, resourceSurfaces: renamedResourceSurfaces }
                }
            }
        }

        const firstHash = calculateCanonicalApplicationReleaseSnapshotHash(snapshotWithResourceLabel, 'publication')
        const secondHash = calculateCanonicalApplicationReleaseSnapshotHash(snapshotWithRenamedResourceLabel, 'publication')
        const firstBundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-label-1',
            sourceKind: 'publication',
            snapshot: snapshotWithResourceLabel,
            snapshotHash: firstHash,
            generatedAt: '2026-03-13T10:00:00.000Z'
        })
        const secondBundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-label-2',
            sourceKind: 'publication',
            snapshot: snapshotWithRenamedResourceLabel,
            snapshotHash: secondHash,
            generatedAt: '2026-03-13T10:00:00.000Z'
        })

        expect(firstHash).not.toBe(secondHash)
        const entityTypeObject = firstBundle.snapshot.entityTypeDefinitions as
            | { object?: { ui?: { resourceSurfaces?: { title?: unknown }[] } } }
            | undefined
        expect(entityTypeObject?.object?.ui?.resourceSurfaces?.[0]?.title).toEqual(createCodenameVlc('Properties', 'Свойства'))
        expect(firstBundle.bootstrap.payload.entities).toEqual(secondBundle.bootstrap.payload.entities)
        expect(firstBundle.bootstrap.payload.schemaSnapshot.entities).toEqual(secondBundle.bootstrap.payload.schemaSnapshot.entities)
    })

    it('validates executable release bundle artifacts against the embedded snapshot and checksums', () => {
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot,
            snapshotHash: publicationSnapshotHash,
            publicationId: 'publication-1',
            publicationVersionId: 'publication-version-1',
            previousReleaseVersion: 'publication-version-0',
            previousSchemaSnapshot,
            generatedAt: '2026-03-13T10:00:00.000Z'
        })

        expect(validateApplicationReleaseBundleArtifacts(bundle)).toEqual({
            snapshotHash: publicationSnapshotHash,
            bootstrapPayload: bundle.bootstrap.payload,
            incrementalPayload: bundle.incrementalMigration.payload,
            incrementalBaseSchemaSnapshot: previousSchemaSnapshot,
            incrementalDiff: bundle.incrementalMigration.diff
        })
    })

    it('rejects incremental bundle creation when a previous release version is provided without a base schema snapshot', () => {
        expect(() =>
            createApplicationReleaseBundle({
                applicationId: 'application-1',
                applicationKey: 'products-app',
                releaseVersion: 'publication-version-1',
                sourceKind: 'publication',
                snapshot,
                snapshotHash: publicationSnapshotHash,
                previousReleaseVersion: 'publication-version-0'
            })
        ).toThrow('Application release bundles require previousSchemaSnapshot for incremental releases')
    })

    it('rejects executable artifacts when the checksum no longer matches the embedded payload', () => {
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot,
            snapshotHash: publicationSnapshotHash
        })

        const tamperedBundle = {
            ...bundle,
            incrementalMigration: {
                ...bundle.incrementalMigration,
                checksum: 'bad-checksum'
            }
        }

        expect(() => validateApplicationReleaseBundleArtifacts(tamperedBundle)).toThrow(
            'Release bundle incremental checksum does not match the embedded executable payload'
        )
    })

    it('rejects a bundle when the manifest snapshot hash is tampered even if artifact checksums are recomputed', () => {
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot,
            snapshotHash: publicationSnapshotHash,
            publicationId: 'publication-1',
            publicationVersionId: 'publication-version-1'
        })

        const tamperedSnapshotHash = 'f'.repeat(64)
        const tamperedBundle = {
            ...bundle,
            manifest: {
                ...bundle.manifest,
                snapshotHash: tamperedSnapshotHash
            },
            bootstrap: {
                ...bundle.bootstrap,
                checksum: calculateApplicationReleaseChecksum({
                    applicationKey: bundle.applicationKey,
                    releaseVersion: bundle.releaseVersion,
                    snapshotHash: tamperedSnapshotHash,
                    bootstrap: bundle.bootstrap.payload
                })
            },
            incrementalMigration: {
                ...bundle.incrementalMigration,
                checksum: calculateApplicationReleaseChecksum({
                    applicationKey: bundle.applicationKey,
                    fromVersion: bundle.incrementalMigration.fromVersion,
                    toVersion: bundle.releaseVersion,
                    snapshotHash: tamperedSnapshotHash,
                    incrementalMigration: bundle.incrementalMigration.payload
                })
            }
        }

        expect(() => validateApplicationReleaseBundleArtifacts(tamperedBundle)).toThrow(
            'Application release snapshot hash does not match the embedded snapshot state'
        )
    })

    it('builds installed release metadata from a release bundle', () => {
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'application',
            snapshot,
            snapshotHash: applicationSnapshotHash
        })

        const metadata = buildInstalledReleaseMetadataFromBundle(bundle, 'release_bundle', '2026-03-13T10:30:00.000Z')

        expect(metadata).toEqual({
            kind: 'application_release_installation',
            bundleVersion: 2,
            sourceKind: 'release_bundle',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            previousReleaseVersion: null,
            installedAt: '2026-03-13T10:30:00.000Z',
            snapshotHash: applicationSnapshotHash,
            bootstrapChecksum: bundle.bootstrap.checksum,
            incrementalChecksum: bundle.incrementalMigration.checksum,
            baseSchemaSnapshot: null,
            releaseSchemaSnapshot: bundle.incrementalMigration.payload.schemaSnapshot,
            publicationId: null,
            publicationVersionId: null,
            sourceCompositionLock: null
        })
        expect(extractInstalledReleaseVersion(metadata as unknown as Record<string, unknown>)).toBe('publication-version-1')
    })

    it('preserves the prior installed release version inside stored installation metadata', () => {
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'application-runtime-v53-abcdef123456',
            sourceKind: 'application',
            snapshot,
            snapshotHash: applicationSnapshotHash,
            previousReleaseVersion: 'publication-version-1',
            previousSchemaSnapshot
        })

        const metadata = buildInstalledReleaseMetadataFromBundle(bundle, 'release_bundle', '2026-03-13T10:45:00.000Z')

        expect(metadata.previousReleaseVersion).toBe('publication-version-1')
        expect(metadata.baseSchemaSnapshot).toEqual(previousSchemaSnapshot)
        expect(metadata.releaseSchemaSnapshot).toEqual(bundle.incrementalMigration.payload.schemaSnapshot)
    })

    it('falls back to a stable checksum when no explicit snapshot hash is provided', () => {
        const calculated = calculateApplicationReleaseChecksum(snapshot)

        expect(resolveApplicationReleaseSnapshotHash(snapshot)).toBe(calculated)
        expect(resolveApplicationReleaseSnapshotHash(snapshot, applicationSnapshotHash)).toBe(applicationSnapshotHash)
        expect(() => resolveApplicationReleaseSnapshotHash(snapshot, 'explicit-hash')).toThrow(
            'Application release snapshot hash does not match the embedded snapshot state'
        )
    })

    it('includes systemFields in publication snapshot hash so it matches SnapshotSerializer output', () => {
        const snapshotWithSystemFields = {
            ...snapshot,
            systemFields: {
                'object-products': {
                    fields: [
                        { key: '_upl_deleted', isEnabled: true },
                        { key: '_upl_deleted_at', isEnabled: false },
                        { key: '_upl_deleted_by', isEnabled: false }
                    ],
                    lifecycleContract: { softDelete: true }
                }
            }
        }

        const hashWithSystemFields = calculateCanonicalApplicationReleaseSnapshotHash(snapshotWithSystemFields, 'publication')
        const hashWithoutSystemFields = calculateCanonicalApplicationReleaseSnapshotHash(snapshot, 'publication')

        expect(hashWithSystemFields).not.toBe(hashWithoutSystemFields)
        expect(resolveApplicationReleaseSnapshotHash(snapshotWithSystemFields, hashWithSystemFields, 'publication')).toBe(
            hashWithSystemFields
        )
    })

    it('matches serializer-compatible hashes when layout optional keys are omitted', () => {
        const snapshotWithOmittedLayoutKeys: PublishedApplicationSnapshot = {
            version: 1 as const,
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            metahubId: 'metahub-1',
            entities: {
                object_products: {
                    id: 'object-products',
                    codename: 'products',
                    kind: 'object',
                    presentation: { name: createCodenameVlc('Products') },
                    tableName: 'obj_products',
                    fields: []
                }
            },
            elements: {},
            layouts: [
                {
                    id: 'layout-1',
                    name: { en: 'Default' },
                    config: {},
                    isDefault: true,
                    isActive: true,
                    sortOrder: 0
                }
            ],
            layoutZoneWidgets: [
                {
                    id: 'widget-1',
                    layoutId: 'layout-1',
                    zone: 'main',
                    sortOrder: 0,
                    config: {},
                    isActive: true
                }
            ]
        }

        const serializerCompatibleHash = calculateCanonicalApplicationReleaseSnapshotHash(snapshotWithOmittedLayoutKeys, 'publication')

        expect(resolveApplicationReleaseSnapshotHash(snapshotWithOmittedLayoutKeys, serializerCompatibleHash, 'publication')).toBe(
            serializerCompatibleHash
        )
    })

    it('hydrates publication systemFields into executable payload entities', () => {
        const publicationSnapshotWithLifecycleContract = {
            ...snapshot,
            systemFields: {
                'object-products': {
                    fields: [
                        { key: 'app.published', enabled: false },
                        { key: 'app.published_at', enabled: false },
                        { key: 'app.published_by', enabled: false },
                        { key: 'app.archived', enabled: false },
                        { key: 'app.archived_at', enabled: false },
                        { key: 'app.archived_by', enabled: false },
                        { key: 'app.deleted', enabled: false },
                        { key: 'app.deleted_at', enabled: false },
                        { key: 'app.deleted_by', enabled: false }
                    ],
                    lifecycleContract: {
                        publish: { enabled: false, trackAt: false, trackBy: false },
                        archive: { enabled: false, trackAt: false, trackBy: false },
                        delete: { mode: 'hard', trackAt: false, trackBy: false }
                    }
                }
            }
        }

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: publicationSnapshotWithLifecycleContract,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(publicationSnapshotWithLifecycleContract, 'publication')
        })

        const expectedSystemFields = publicationSnapshotWithLifecycleContract.systemFields['object-products']

        expect(bundle.bootstrap.payload.entities).toEqual([
            expect.objectContaining({
                id: 'object-products',
                config: expect.objectContaining({
                    systemFields: expectedSystemFields
                })
            })
        ])
        expect(bundle.incrementalMigration.payload.entities).toEqual([
            expect.objectContaining({
                id: 'object-products',
                config: expect.objectContaining({
                    systemFields: expectedSystemFields
                })
            })
        ])
    })

    it('preserves compatibility metadata and explicit table names inside executable release bundle payloads', () => {
        const compatibilitySnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            entities: {
                'object-compatible': {
                    id: 'object-compatible',
                    codename: createCodenameVlc('products_legacy', 'продукты_legacy'),
                    kind: 'custom.product-registry',
                    tableName: 'obj_products_legacy',
                    presentation: { name: createCodenameVlc('products_legacy') },
                    config: {
                        compatibility: { legacyObjectKind: 'object' },
                        viewMode: 'grid'
                    },
                    fields: []
                },
                'value-group-compatible': {
                    id: 'value-group-compatible',
                    codename: createCodenameVlc('tags_legacy', 'теги_legacy'),
                    kind: 'custom.value-group',
                    tableName: 'set_tags_legacy',
                    presentation: { name: createCodenameVlc('products_legacy') },
                    config: {
                        compatibility: { legacyObjectKind: 'set', scope: 'workspace' },
                        displayMode: 'chips'
                    },
                    fields: []
                }
            },
            elements: {},
            layouts: []
        }

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: compatibilitySnapshot,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(compatibilitySnapshot, 'publication')
        })

        const bootstrapCatalogEntity = bundle.bootstrap.payload.entities.find((entity) => entity.id === 'object-compatible')
        const bootstrapSetEntity = bundle.bootstrap.payload.entities.find((entity) => entity.id === 'value-group-compatible')

        expect(bootstrapCatalogEntity).toMatchObject({
            physicalTableName: 'obj_products_legacy',
            config: {
                compatibility: { legacyObjectKind: 'object' },
                viewMode: 'grid'
            }
        })
        expect(bootstrapSetEntity).toMatchObject({
            physicalTableName: 'set_tags_legacy',
            config: {
                compatibility: { legacyObjectKind: 'set', scope: 'workspace' },
                displayMode: 'chips'
            }
        })
        expect(bundle.bootstrap.payload.schemaSnapshot.entities['object-compatible']?.tableName).toBe('obj_products_legacy')
        expect(bundle.bootstrap.payload.schemaSnapshot.entities['value-group-compatible']?.tableName).toBe('set_tags_legacy')
        expect(bundle.incrementalMigration.payload.schemaSnapshot.entities['object-compatible']?.tableName).toBe('obj_products_legacy')
        expect(bundle.incrementalMigration.payload.schemaSnapshot.entities['value-group-compatible']?.tableName).toBe('set_tags_legacy')
    })

    it('scopes repeated publication field ids per entity inside executable payloads', () => {
        const repeatedFieldId = '019d69aa-f50d-77ca-988f-619e9d46670c'
        const sharedField = {
            id: repeatedFieldId,
            codename: createCodenameVlc('SharedTitle', 'ОбщийЗаголовок'),
            dataType: 'STRING' as const,
            isRequired: false,
            isDisplayComponent: false,
            presentation: { name: createCodenameVlc('products_legacy') },
            validationRules: {},
            uiConfig: {},
            sortOrder: 1
        }

        const repeatedFieldSnapshot: PublishedApplicationSnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            entities: {
                'object-alpha': {
                    id: 'object-alpha',
                    codename: createCodenameVlc('alpha', 'альфа'),
                    kind: 'object',
                    presentation: { name: createCodenameVlc('products_legacy') },
                    config: {},
                    fields: [sharedField]
                },
                'object-beta': {
                    id: 'object-beta',
                    codename: createCodenameVlc('beta', 'бета'),
                    kind: 'object',
                    presentation: { name: createCodenameVlc('products_legacy') },
                    config: {},
                    fields: [sharedField]
                }
            },
            elements: {},
            layouts: []
        }

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'products-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: repeatedFieldSnapshot,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(repeatedFieldSnapshot, 'publication')
        })

        const bootstrapEntities = bundle.bootstrap.payload.entities
        const bootstrapFieldIds = bootstrapEntities.flatMap((entity) => entity.fields.map((field) => field.id))
        const incrementalFieldIds = bundle.incrementalMigration.payload.entities.flatMap((entity) => entity.fields.map((field) => field.id))

        expect(new Set(bootstrapFieldIds).size).toBe(bootstrapFieldIds.length)
        expect(new Set(incrementalFieldIds).size).toBe(incrementalFieldIds.length)

        expect(bootstrapEntities).toEqual([
            expect.objectContaining({
                id: 'object-alpha',
                fields: [expect.objectContaining({ codename: 'SharedTitle' })]
            }),
            expect.objectContaining({
                id: 'object-beta',
                fields: [expect.objectContaining({ codename: 'SharedTitle' })]
            })
        ])
        expect(bootstrapEntities[0]?.fields[0]?.id).not.toBe(repeatedFieldId)
        expect(bootstrapEntities[1]?.fields[0]?.id).not.toBe(repeatedFieldId)
        expect(bootstrapEntities[0]?.fields[0]?.id).not.toBe(bootstrapEntities[1]?.fields[0]?.id)
    })

    it('scopes repeated shared enumeration value ids per target object and rewrites element refs', async () => {
        const duplicateValueId = '019d6a25-9427-72a1-856b-56205dffad46'
        const loadSyncContext = createLoadPublishedApplicationSyncContext(
            async () =>
                ({
                    publicationId: 'publication-1',
                    publicationVersionId: 'publication-version-1',
                    snapshotHash: 'stale-runtime-hash',
                    publicationSnapshot: {},
                    entities: [],
                    snapshot: {
                        versionEnvelope: {
                            structureVersion: '0.1.0',
                            templateVersion: null,
                            snapshotFormatVersion: 1
                        },
                        entities: {
                            'object-main': {
                                id: 'object-main',
                                codename: createCodenameVlc('Main', 'Главная'),
                                kind: 'object',
                                presentation: { name: createCodenameVlc('products_legacy') },
                                config: {},
                                fields: [
                                    {
                                        id: 'field-status-a',
                                        codename: createCodenameVlc('StatusA', 'СтатусА'),
                                        dataType: 'REF',
                                        isRequired: false,
                                        targetEntityId: 'enum-a',
                                        targetEntityKind: 'enumeration',
                                        presentation: { name: createCodenameVlc('products_legacy') },
                                        validationRules: {},
                                        uiConfig: {},
                                        sortOrder: 1
                                    },
                                    {
                                        id: 'field-status-b',
                                        codename: createCodenameVlc('StatusB', 'СтатусБ'),
                                        dataType: 'REF',
                                        isRequired: false,
                                        targetEntityId: 'enum-b',
                                        targetEntityKind: 'enumeration',
                                        presentation: { name: createCodenameVlc('products_legacy') },
                                        validationRules: {},
                                        uiConfig: {},
                                        sortOrder: 2
                                    }
                                ]
                            },
                            'enum-a': {
                                id: 'enum-a',
                                codename: createCodenameVlc('EnumA', 'ПеречислениеА'),
                                kind: 'enumeration',
                                presentation: { name: createCodenameVlc('products_legacy') },
                                config: { compatibility: { legacyObjectKind: 'enumeration' } },
                                fields: []
                            },
                            'enum-b': {
                                id: 'enum-b',
                                codename: createCodenameVlc('EnumB', 'ПеречислениеБ'),
                                kind: 'enumeration',
                                presentation: { name: createCodenameVlc('products_legacy') },
                                config: { compatibility: { legacyObjectKind: 'enumeration' } },
                                fields: []
                            }
                        },
                        optionValues: {
                            'enum-a': [
                                {
                                    id: duplicateValueId,
                                    codename: createCodenameVlc('Open', 'Открыто'),
                                    presentation: { name: createCodenameVlc('products_legacy') },
                                    sortOrder: 1,
                                    isDefault: true
                                }
                            ],
                            'enum-b': [
                                {
                                    id: duplicateValueId,
                                    codename: createCodenameVlc('Open', 'Открыто'),
                                    presentation: { name: createCodenameVlc('products_legacy') },
                                    sortOrder: 1,
                                    isDefault: true
                                }
                            ]
                        },
                        elements: {
                            'object-main': [
                                {
                                    id: 'row-1',
                                    sortOrder: 1,
                                    data: {
                                        StatusA: duplicateValueId,
                                        StatusB: { id: duplicateValueId }
                                    }
                                }
                            ]
                        }
                    }
                } as unknown as PublishedApplicationSyncContext)
        )

        const syncContext = await loadSyncContext({} as never, 'publication-1')
        if (!syncContext) {
            throw new Error('Expected normalized sync context to be available')
        }

        const enumAId = syncContext.snapshot.optionValues?.['enum-a']?.[0]?.id
        const enumBId = syncContext.snapshot.optionValues?.['enum-b']?.[0]?.id
        const elementData = syncContext.snapshot.elements?.['object-main']?.[0] as { data?: Record<string, unknown> } | undefined

        expect(enumAId).toBeDefined()
        expect(enumBId).toBeDefined()
        expect(enumAId).not.toBe(duplicateValueId)
        expect(enumBId).not.toBe(duplicateValueId)
        expect(enumAId).not.toBe(enumBId)
        expect(elementData?.data?.StatusA).toBe(enumAId)
        expect((elementData?.data?.StatusB as { id?: string } | undefined)?.id).toBe(enumBId)
        expect(syncContext.snapshotHash).not.toBe('stale-runtime-hash')
    })

    it('flattens TABLE child fields and enriches set constants inside executable payload entities', () => {
        const tableFieldId = '019d1104-1add-7a40-974a-bd58f6f5e6b2'
        const childFieldId = '019d1105-0d7b-73ea-ab5c-8c513518e0c3'
        const setFieldId = '019d10e2-8c41-7725-813e-598731237ab2'
        const valueGroupId = '019d0d8e-ddb0-7c8f-93f4-11048896d993'
        const constantId = '019d10d1-79ec-78bf-a0d9-1768ee647b33'

        const complexSnapshot: PublishedApplicationSnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            entities: {
                'object-resources': {
                    id: 'object-resources',
                    codename: createCodenameVlc('resources', 'ресурсы'),
                    kind: 'object',
                    presentation: { name: createCodenameVlc('products_legacy') },
                    config: {},
                    fields: [
                        {
                            id: tableFieldId,
                            codename: createCodenameVlc('NestedResources', 'ВложенныеРесурсы'),
                            dataType: 'TABLE',
                            isRequired: false,
                            isDisplayComponent: false,
                            presentation: { name: createCodenameVlc('products_legacy') },
                            validationRules: {},
                            uiConfig: {},
                            childFields: [
                                {
                                    id: childFieldId,
                                    codename: createCodenameVlc('NestedTitle', 'ВложенныйЗаголовок'),
                                    dataType: 'STRING',
                                    isRequired: true,
                                    isDisplayComponent: true,
                                    presentation: { name: createCodenameVlc('products_legacy') },
                                    validationRules: { localized: true, versioned: true },
                                    uiConfig: {},
                                    parentComponentId: tableFieldId
                                }
                            ]
                        },
                        {
                            id: setFieldId,
                            codename: createCodenameVlc('Motto', 'Девиз'),
                            dataType: 'REF',
                            isRequired: false,
                            isDisplayComponent: false,
                            targetEntityId: valueGroupId,
                            targetEntityKind: 'set',
                            targetConstantId: constantId,
                            presentation: { name: createCodenameVlc('products_legacy') },
                            validationRules: {},
                            uiConfig: {}
                        }
                    ]
                }
            },
            constants: {
                [valueGroupId]: [
                    {
                        id: constantId,
                        objectId: valueGroupId,
                        codename: createCodenameVlc('MottoConstant', 'КонстантаДевиз'),
                        dataType: 'STRING',
                        presentation: { name: createRuVlc('Девиз') },
                        validationRules: {},
                        uiConfig: {},
                        value: createRuVlc('Все миры будут нашими!'),
                        sortOrder: 0
                    }
                ]
            }
        }

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'resources-app',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: complexSnapshot,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(complexSnapshot, 'publication')
        })

        const [catalogEntity] = bundle.bootstrap.payload.entities
        const rootTableField = catalogEntity.fields.find((field) => field.id === tableFieldId)
        const flatChildField = catalogEntity.fields.find((field) => field.id === childFieldId)
        const setField = catalogEntity.fields.find((field) => field.id === setFieldId)

        expect(rootTableField).toEqual(
            expect.objectContaining({
                id: tableFieldId,
                codename: 'NestedResources',
                dataType: 'TABLE',
                childFields: [
                    expect.objectContaining({
                        id: childFieldId,
                        codename: 'NestedTitle',
                        parentComponentId: tableFieldId
                    })
                ]
            })
        )
        expect(flatChildField).toEqual(
            expect.objectContaining({
                id: childFieldId,
                codename: 'NestedTitle',
                parentComponentId: tableFieldId,
                dataType: 'STRING'
            })
        )
        expect(setField).toEqual(
            expect.objectContaining({
                id: setFieldId,
                codename: 'Motto',
                targetConstantId: constantId,
                uiConfig: expect.objectContaining({
                    targetConstantId: constantId,
                    setConstantRef: expect.objectContaining({
                        id: constantId,
                        codename: 'MottoConstant',
                        dataType: 'STRING',
                        value: expect.objectContaining({
                            _primary: 'ru'
                        }),
                        name: expect.objectContaining({
                            _primary: 'ru'
                        })
                    })
                })
            })
        )
    })
})
