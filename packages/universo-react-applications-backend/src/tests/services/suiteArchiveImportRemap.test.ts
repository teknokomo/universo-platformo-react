import type { ApplicationLayoutSnapshot } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { createApplicationReleaseBundle, resolveApplicationReleaseSnapshotHash } from '../../services/applicationReleaseBundle'
import { remapApplicationLayoutSnapshotScopes, remapSuiteArchiveApplication } from '../../services/suiteArchiveImportRemap'
import type { SuiteArchiveImportApplicationAnalysis } from '../../services/suiteArchiveImportService'

const mockFindApplicationCopySource = jest.fn()
const mockLoadApplicationPublicationComposition = jest.fn()

jest.mock('../../persistence/applicationsStore', () => ({
    ...jest.requireActual('../../persistence/applicationsStore'),
    findApplicationCopySource: (...args: unknown[]) => mockFindApplicationCopySource(...args)
}))
jest.mock('../../routes/sync/syncPublicationCompositionLoader', () => ({
    ...jest.requireActual('../../routes/sync/syncPublicationCompositionLoader'),
    loadApplicationPublicationComposition: (...args: unknown[]) => mockLoadApplicationPublicationComposition(...args)
}))

const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const userId = '019ccefc-2f7b-7b36-82f4-85cdb1312290'
const sourceId = '019ccefc-2f7b-7b36-82f4-85cdb1312282'
const sourceMetahubId = '019ccefc-2f7b-7b36-82f4-85cdb1312284'
const sourcePublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312286'
const sourceVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312288'
const sourceConnectorId = '019ccefc-2f7b-7b36-82f4-85cdb1312279'
const sourceLinkId = '019ccefc-2f7b-7b36-82f4-85cdb1312281'
const targetMetahubId = '019ccefc-2f7b-7b36-82f4-85cdb1312291'
const targetPublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
const targetVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312293'
const targetConnectorId = '019ccefc-2f7b-7b36-82f4-85cdb1312294'
const targetLinkId = '019ccefc-2f7b-7b36-82f4-85cdb1312295'
const operationId = 'c'.repeat(64)
const archiveSha256 = 'd'.repeat(64)
const snapshotHash = 'a'.repeat(64)
const targetSnapshotHash = 'b'.repeat(64)
const loadPublishedApplicationSyncContext = jest.fn()
const sourceScopeEntityId = '019ccefc-2f7b-7b36-82f4-85cdb1312301'
const targetScopeEntityId = '019ccefc-2f7b-7b36-82f4-85cdb1312302'
const secondTargetScopeEntityId = '019ccefc-2f7b-7b36-82f4-85cdb1312304'
const sourceProjectId = '019ccefc-2f7b-7b36-82f4-85cdb1312305'
const targetProjectId = '019ccefc-2f7b-7b36-82f4-85cdb1312306'
const sourceSceneId = '019ccefc-2f7b-7b36-82f4-85cdb1312307'
const targetSceneId = '019ccefc-2f7b-7b36-82f4-85cdb1312308'
const sourceWidgetId = '019ccefc-2f7b-7b36-82f4-85cdb1312309'
const sourceRuntimeChecksum = 'c'.repeat(64)
const targetRuntimeChecksum = 'd'.repeat(64)

const emptyRestoreMappings = {
    entityIds: {},
    playCanvasProjectIds: {},
    playCanvasSceneIds: {},
    runtimeManifestChecksums: {}
}

const createRestoreIdMap = (input: {
    entityIds?: Record<string, string>
    projectIds?: Record<string, string>
    sceneIds?: Record<string, string>
    checksums?: Record<string, string>
}) => ({
    metahubIds: { [sourceMetahubId]: targetMetahubId },
    publicationIds: { [sourcePublicationId]: targetPublicationId },
    publicationVersionIds: { [sourceVersionId]: targetVersionId },
    sources: {
        [sourceId]: {
            metahubId: targetMetahubId,
            publicationId: targetPublicationId,
            publicationVersionId: targetVersionId,
            snapshotHash: targetSnapshotHash,
            restoreMappings: {
                ...emptyRestoreMappings,
                entityIds: input.entityIds ?? {},
                playCanvasProjectIds: input.projectIds ?? {},
                playCanvasSceneIds: input.sceneIds ?? {},
                runtimeManifestChecksums: input.checksums ?? {}
            }
        }
    }
})

const scopedApplicationLayoutState: ApplicationLayoutSnapshot = {
    layouts: [],
    scopedLayouts: [
        {
            id: '019ccefc-2f7b-7b36-82f4-85cdb1312303',
            templateKey: 'dashboard',
            scopeKind: 'entity',
            scopeEntityId: sourceScopeEntityId,
            name: { en: 'Scoped application layout' },
            description: {},
            config: {},
            sourceKind: 'application',
            sourceLayoutId: null,
            compositionMode: 'independent',
            baseLayoutId: null,
            isActive: true,
            isDefault: true,
            sortOrder: 0,
            widgets: []
        }
    ]
}

const buildTargetCompositionLock = () => ({
    schemaVersion: 1 as const,
    orderPolicy: 'connector-publication-sort-order-v1' as const,
    sources: [
        {
            connectorId: targetConnectorId,
            linkId: targetLinkId,
            linkVersion: 1,
            publicationId: targetPublicationId,
            publicationVersionId: targetVersionId,
            snapshotHash: targetSnapshotHash,
            connectorSortOrder: 0,
            publicationSortOrder: 0
        }
    ],
    defaultLayoutSourceLinkId: targetLinkId,
    sourceGraphLock: {
        schemaVersion: 1 as const,
        orderPolicy: 'connector-publication-topological-order-v1' as const,
        defaultLayoutSourceLinkId: targetLinkId,
        sources: [
            {
                sourceId: targetMetahubId,
                namespace: 'metahub.core',
                owner: { kind: 'user' as const, id: userId },
                sourceMetahubId: targetMetahubId,
                publicationId: targetPublicationId,
                publicationVersionId: targetVersionId,
                snapshotHash: targetSnapshotHash,
                dependencies: [],
                origin: {
                    kind: 'connector' as const,
                    connectorId: targetConnectorId,
                    linkId: targetLinkId,
                    connectorSortOrder: 0,
                    publicationSortOrder: 0
                },
                accessState: 'available' as const,
                updatePolicy: 'pinned' as const
            }
        ]
    }
})

const buildSourceAnalysis = (): SuiteArchiveImportApplicationAnalysis => {
    const applicationDisplayName = {
        _schema: '1' as const,
        _primary: 'en' as const,
        locales: {
            en: {
                content: 'Suite application',
                version: 1,
                isActive: true,
                createdAt: '1970-01-01T00:00:00.000Z',
                updatedAt: '1970-01-01T00:00:00.000Z'
            },
            ru: {
                content: 'Приложение комплекта',
                version: 1,
                isActive: true,
                createdAt: '1970-01-01T00:00:00.000Z',
                updatedAt: '1970-01-01T00:00:00.000Z'
            }
        }
    }
    const snapshot = {
        versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
        entities: {}
    }
    const graphSource = {
        sourceId,
        namespace: 'metahub.core',
        owner: { kind: 'user' as const, id: userId },
        sourceMetahubId,
        publicationId: sourcePublicationId,
        publicationVersionId: sourceVersionId,
        snapshotHash,
        dependencies: [],
        origin: {
            kind: 'connector' as const,
            connectorId: sourceConnectorId,
            linkId: sourceLinkId,
            connectorSortOrder: 0,
            publicationSortOrder: 0
        },
        accessState: 'available' as const,
        updatePolicy: 'pinned' as const
    }
    const sourceCompositionLock = {
        schemaVersion: 1 as const,
        orderPolicy: 'connector-publication-sort-order-v1' as const,
        sources: [
            {
                connectorId: sourceConnectorId,
                linkId: sourceLinkId,
                publicationId: sourcePublicationId,
                publicationVersionId: sourceVersionId,
                snapshotHash,
                connectorSortOrder: 0,
                publicationSortOrder: 0
            }
        ],
        defaultLayoutSourceLinkId: sourceLinkId,
        sourceGraphLock: {
            schemaVersion: 1 as const,
            orderPolicy: 'connector-publication-topological-order-v1' as const,
            defaultLayoutSourceLinkId: sourceLinkId,
            sources: [graphSource]
        }
    }
    const bundle = createApplicationReleaseBundle({
        applicationId,
        applicationKey: 'importable-mmoomm-app',
        applicationDisplayName,
        applicationSurface: 'configuration',
        releaseVersion: 'release-1',
        sourceKind: 'publication',
        snapshot,
        snapshotHash: resolveApplicationReleaseSnapshotHash(snapshot, null, 'publication'),
        publicationId: sourcePublicationId,
        publicationVersionId: sourceVersionId,
        sourceCompositionLock,
        generatedAt: '2026-12-06T10:00:00.000Z'
    })
    return {
        sourceApplicationId: applicationId,
        applicationKey: bundle.applicationKey,
        sourceKind: 'publication',
        bundle,
        syncSource: {
            bundle,
            bootstrapPayload: bundle.bootstrap.payload,
            incrementalPayload: bundle.incrementalMigration.payload,
            incrementalBaseSchemaSnapshot: bundle.incrementalMigration.baseSchemaSnapshot,
            incrementalDiff: bundle.incrementalMigration.diff,
            installSourceKind: 'release_bundle',
            snapshotHash: bundle.manifest.snapshotHash,
            snapshot: bundle.snapshot,
            entities: bundle.incrementalMigration.payload.entities,
            publicationSnapshot: bundle.snapshot,
            publicationId: sourcePublicationId,
            publicationVersionId: sourceVersionId
        }
    }
}

describe('suite archive application source remapping', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        const sourceCompositionLock = buildTargetCompositionLock()
        const snapshot = {
            versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
            entities: {}
        }
        mockFindApplicationCopySource.mockResolvedValue({
            id: applicationId,
            installedReleaseMetadata: null,
            schemaSnapshot: null,
            appStructureVersion: 1
        })
        mockLoadApplicationPublicationComposition.mockResolvedValue({
            sourceCompositionLock,
            syncContext: {
                publicationId: targetPublicationId,
                publicationVersionId: targetVersionId,
                snapshotHash: null,
                snapshot,
                entities: [],
                publicationSnapshot: snapshot,
                sourceCompositionLock
            }
        })
    })

    it('remaps application-owned scoped layout entity IDs to the matching imported entity', () => {
        const result = remapApplicationLayoutSnapshotScopes(
            scopedApplicationLayoutState,
            createRestoreIdMap({ entityIds: { [sourceScopeEntityId]: targetScopeEntityId } })
        )

        expect(result.scopedLayouts?.[0]?.scopeEntityId).toBe(targetScopeEntityId)
        expect(result.scopedLayouts?.[0]).toMatchObject({
            id: scopedApplicationLayoutState.scopedLayouts?.[0]?.id,
            templateKey: 'dashboard',
            sourceKind: 'application',
            isDefault: true
        })
    })

    it('requires an exact imported entity mapping even when source and target IDs might be identical', () => {
        expect(() => remapApplicationLayoutSnapshotScopes(scopedApplicationLayoutState, createRestoreIdMap({}))).toThrow(
            'SUITE_ARCHIVE_APPLICATION_LAYOUT_SCOPE_TARGET_ENTITY_UNRESOLVED'
        )
    })

    it('rejects ambiguous exact application layout scope mappings', () => {
        const secondSourceId = '019ccefc-2f7b-7b36-82f4-85cdb1312311'
        expect(() =>
            remapApplicationLayoutSnapshotScopes(scopedApplicationLayoutState, {
                ...createRestoreIdMap({ entityIds: { [sourceScopeEntityId]: targetScopeEntityId } }),
                sources: {
                    ...createRestoreIdMap({ entityIds: { [sourceScopeEntityId]: targetScopeEntityId } }).sources,
                    [secondSourceId]: {
                        ...createRestoreIdMap({ entityIds: { [sourceScopeEntityId]: secondTargetScopeEntityId } }).sources[sourceId]!
                    }
                }
            })
        ).toThrow('SUITE_ARCHIVE_APPLICATION_LAYOUT_SCOPE_TARGET_ENTITY_AMBIGUOUS')
    })

    it('remaps PlayCanvas project, scene, and checksum from exact restore maps', () => {
        const playCanvasLayoutState: ApplicationLayoutSnapshot = {
            layouts: [
                {
                    id: '019ccefc-2f7b-7b36-82f4-85cdb1312312',
                    templateKey: 'playcanvas',
                    scopeKind: 'global',
                    scopeEntityId: null,
                    name: { en: 'PlayCanvas' },
                    description: {},
                    config: {
                        runtimeManifest: {
                            source: 'publishedManifest',
                            projectId: sourceProjectId,
                            sceneId: sourceSceneId,
                            checksum: sourceRuntimeChecksum,
                            widgetId: sourceWidgetId,
                            failClosed: true
                        }
                    },
                    sourceKind: 'application',
                    sourceLayoutId: null,
                    compositionMode: 'independent',
                    baseLayoutId: null,
                    isActive: true,
                    isDefault: true,
                    sortOrder: 0,
                    widgets: []
                }
            ]
        }
        const result = remapApplicationLayoutSnapshotScopes(
            playCanvasLayoutState,
            createRestoreIdMap({
                projectIds: { [sourceProjectId]: targetProjectId },
                sceneIds: { [sourceSceneId]: targetSceneId },
                checksums: { [sourceRuntimeChecksum]: targetRuntimeChecksum }
            })
        )

        expect(result.layouts[0]?.config).toMatchObject({
            runtimeManifest: {
                source: 'publishedManifest',
                projectId: targetProjectId,
                sceneId: targetSceneId,
                checksum: targetRuntimeChecksum,
                widgetId: sourceWidgetId,
                failClosed: true
            }
        })
    })

    it('rejects a PlayCanvas identity fallback when the durable project restore map is absent', () => {
        const playCanvasLayoutState: ApplicationLayoutSnapshot = {
            layouts: [
                {
                    id: '019ccefc-2f7b-7b36-82f4-85cdb1312312',
                    templateKey: 'playcanvas',
                    scopeKind: 'global',
                    scopeEntityId: null,
                    name: { en: 'PlayCanvas' },
                    description: {},
                    config: {
                        runtimeManifest: {
                            source: 'publishedManifest',
                            projectId: sourceProjectId,
                            sceneId: sourceSceneId,
                            checksum: sourceRuntimeChecksum,
                            widgetId: sourceWidgetId,
                            failClosed: true
                        }
                    },
                    sourceKind: 'application',
                    sourceLayoutId: null,
                    compositionMode: 'independent',
                    baseLayoutId: null,
                    isActive: true,
                    isDefault: true,
                    sortOrder: 0,
                    widgets: []
                }
            ]
        }

        expect(() => remapApplicationLayoutSnapshotScopes(playCanvasLayoutState, createRestoreIdMap({}))).toThrow(
            'SUITE_ARCHIVE_APPLICATION_LAYOUT_PLAYCANVAS_MAPPING_UNRESOLVED'
        )
    })

    it('recreates connector links and remaps direct and transitive source identities in the release lock', async () => {
        const connectorRow = {
            id: targetConnectorId,
            applicationId,
            name: null,
            description: null,
            sortOrder: 0,
            isSingleMetahub: true,
            isRequiredMetahub: true,
            version: 1,
            createdAt: new Date(0),
            updatedAt: new Date(0)
        }
        const linkRow = {
            id: targetLinkId,
            connectorId: targetConnectorId,
            publicationId: targetPublicationId,
            schemaOptions: {},
            sortOrder: 0,
            version: 1,
            createdAt: new Date(0),
            updatedAt: new Date(0)
        }
        const stagingMarker = {
            operationId,
            archiveSha256,
            sourceApplicationId: applicationId,
            createdTarget: true
        }
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('SELECT application.settings')) return [{ settings: { suiteArchiveImportStaging: stagingMarker } }]
            if (sql.includes('SELECT id') && sql.includes('FROM applications.obj_connectors')) return []
            if (sql.includes('INSERT INTO applications.obj_connectors')) return [connectorRow]
            if (sql.includes('INSERT INTO applications.rel_connector_publications')) return [linkRow]
            if (sql.includes('UPDATE applications.obj_applications')) return [{ id: applicationId }]
            if (sql.includes('SELECT connector.id AS')) {
                return [
                    {
                        connectorId: targetConnectorId,
                        linkId: targetLinkId,
                        linkVersion: 1,
                        connectorSortOrder: 0,
                        linkSortOrder: 0,
                        schemaOptions: {}
                    }
                ]
            }
            return []
        })
        const executor = {
            query,
            transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(executor))
        } as unknown as DbExecutor

        const result = await remapSuiteArchiveApplication({
            executor,
            userId,
            targetApplicationId: applicationId,
            operationId,
            archiveSha256,
            source: buildSourceAnalysis(),
            loadPublishedApplicationSyncContext,
            idMap: {
                metahubIds: { [sourceMetahubId]: targetMetahubId },
                publicationIds: { [sourcePublicationId]: targetPublicationId },
                publicationVersionIds: { [sourceVersionId]: targetVersionId },
                sources: {
                    [sourceId]: {
                        metahubId: targetMetahubId,
                        publicationId: targetPublicationId,
                        publicationVersionId: targetVersionId,
                        snapshotHash: targetSnapshotHash,
                        restoreMappings: emptyRestoreMappings
                    }
                }
            }
        })

        expect(result.bundle.manifest.sourceCompositionLock?.sources[0]).toMatchObject({
            connectorId: targetConnectorId,
            linkId: targetLinkId,
            publicationId: targetPublicationId,
            publicationVersionId: targetVersionId,
            snapshotHash: targetSnapshotHash
        })
        expect(result.bundle).toMatchObject({
            applicationKey: 'importable-mmoomm-app',
            applicationDisplayName: {
                locales: {
                    en: { content: 'Suite application' },
                    ru: { content: 'Приложение комплекта' }
                }
            },
            applicationSurface: 'configuration'
        })
        expect(result.bundle.manifest.sourceCompositionLock?.sourceGraphLock?.sources[0]).toMatchObject({
            sourceId: targetMetahubId,
            sourceMetahubId: targetMetahubId,
            publicationId: targetPublicationId,
            publicationVersionId: targetVersionId,
            snapshotHash: targetSnapshotHash,
            owner: { kind: 'user', id: userId },
            origin: { connectorId: targetConnectorId, linkId: targetLinkId }
        })
        expect(result.compositionIdMap).toEqual({
            connectorIdsBySourceLinkId: { [sourceLinkId]: targetConnectorId },
            publicationLinkIds: { [sourceLinkId]: targetLinkId },
            linkVersionsBySourceLinkId: { [sourceLinkId]: 1 }
        })
        expect(result.bundle.manifest.sourceCompositionLock?.sources[0]?.linkVersion).toBe(1)
        expect(query).toHaveBeenCalledTimes(6)
        expect(query.mock.calls[4]?.[0]).toContain("'compositionIdMap'")
    })

    it('reuses and verifies the persisted operation map without inserting duplicate connector rows', async () => {
        const savedMap = {
            connectorIdsBySourceLinkId: { [sourceLinkId]: targetConnectorId },
            publicationLinkIds: { [sourceLinkId]: targetLinkId },
            linkVersionsBySourceLinkId: { [sourceLinkId]: 1 }
        }
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('SELECT application.settings')) {
                return [
                    {
                        settings: {
                            suiteArchiveImportStaging: {
                                operationId,
                                archiveSha256,
                                sourceApplicationId: applicationId,
                                compositionIdMap: savedMap
                            }
                        }
                    }
                ]
            }
            if (sql.includes('SELECT connector.id AS')) {
                return [
                    {
                        connectorId: targetConnectorId,
                        linkId: targetLinkId,
                        linkVersion: 1,
                        connectorSortOrder: 0,
                        linkSortOrder: 0,
                        schemaOptions: {}
                    }
                ]
            }
            return []
        })
        const executor = {
            query,
            transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(executor))
        } as unknown as DbExecutor

        const result = await remapSuiteArchiveApplication({
            executor,
            userId,
            targetApplicationId: applicationId,
            operationId,
            archiveSha256,
            source: buildSourceAnalysis(),
            loadPublishedApplicationSyncContext,
            idMap: {
                metahubIds: { [sourceMetahubId]: targetMetahubId },
                publicationIds: { [sourcePublicationId]: targetPublicationId },
                publicationVersionIds: { [sourceVersionId]: targetVersionId },
                sources: {
                    [sourceId]: {
                        metahubId: targetMetahubId,
                        publicationId: targetPublicationId,
                        publicationVersionId: targetVersionId,
                        snapshotHash: targetSnapshotHash,
                        restoreMappings: emptyRestoreMappings
                    }
                }
            }
        })

        expect(result.compositionIdMap).toEqual(savedMap)
        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO'))).toBe(false)
    })

    it('fails closed when a persisted connector link version differs from the checkpoint', async () => {
        const savedMap = {
            connectorIdsBySourceLinkId: { [sourceLinkId]: targetConnectorId },
            publicationLinkIds: { [sourceLinkId]: targetLinkId },
            linkVersionsBySourceLinkId: { [sourceLinkId]: 1 }
        }
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('SELECT application.settings')) {
                return [
                    {
                        settings: {
                            suiteArchiveImportStaging: {
                                operationId,
                                archiveSha256,
                                sourceApplicationId: applicationId,
                                compositionIdMap: savedMap
                            }
                        }
                    }
                ]
            }
            if (sql.includes('SELECT connector.id AS')) {
                return [
                    {
                        connectorId: targetConnectorId,
                        linkId: targetLinkId,
                        linkVersion: 2,
                        connectorSortOrder: 0,
                        linkSortOrder: 0,
                        schemaOptions: {}
                    }
                ]
            }
            return []
        })
        const executor = {
            query,
            transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(executor))
        } as unknown as DbExecutor

        await expect(
            remapSuiteArchiveApplication({
                executor,
                userId,
                targetApplicationId: applicationId,
                operationId,
                archiveSha256,
                source: buildSourceAnalysis(),
                loadPublishedApplicationSyncContext,
                idMap: {
                    metahubIds: { [sourceMetahubId]: targetMetahubId },
                    publicationIds: { [sourcePublicationId]: targetPublicationId },
                    publicationVersionIds: { [sourceVersionId]: targetVersionId },
                    sources: {
                        [sourceId]: {
                            metahubId: targetMetahubId,
                            publicationId: targetPublicationId,
                            publicationVersionId: targetVersionId,
                            snapshotHash: targetSnapshotHash,
                            restoreMappings: emptyRestoreMappings
                        }
                    }
                }
            })
        ).rejects.toMatchObject({ recoveryState: 'connector-mapping-target-missing-or-changed' })
    })

    it('fails closed when connector rows exist without a durable operation mapping', async () => {
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('SELECT application.settings')) {
                return [
                    {
                        settings: {
                            suiteArchiveImportStaging: {
                                operationId,
                                archiveSha256,
                                sourceApplicationId: applicationId
                            }
                        }
                    }
                ]
            }
            if (sql.includes('SELECT id') && sql.includes('FROM applications.obj_connectors')) return [{ id: targetConnectorId }]
            return []
        })
        const executor = {
            query,
            transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(executor))
        } as unknown as DbExecutor

        await expect(
            remapSuiteArchiveApplication({
                executor,
                userId,
                targetApplicationId: applicationId,
                operationId,
                archiveSha256,
                source: buildSourceAnalysis(),
                loadPublishedApplicationSyncContext,
                idMap: {
                    metahubIds: { [sourceMetahubId]: targetMetahubId },
                    publicationIds: { [sourcePublicationId]: targetPublicationId },
                    publicationVersionIds: { [sourceVersionId]: targetVersionId },
                    sources: {
                        [sourceId]: {
                            metahubId: targetMetahubId,
                            publicationId: targetPublicationId,
                            publicationVersionId: targetVersionId,
                            snapshotHash: targetSnapshotHash,
                            restoreMappings: emptyRestoreMappings
                        }
                    }
                }
            })
        ).rejects.toMatchObject({ recoveryState: 'connector-rows-exist-without-operation-mapping' })

        expect(query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO'))).toBe(false)
    })
})
