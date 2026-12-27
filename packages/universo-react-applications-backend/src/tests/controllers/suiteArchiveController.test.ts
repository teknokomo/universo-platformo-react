import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import type { ApplicationLayoutSnapshot, ApplicationPublicationCompositionLock } from '@universo-react/types'
import type { EntityDefinition } from '@universo-react/schema-ddl'
import type { ApplicationConnectorPublicationLink } from '../../persistence/connectorsStore'
import type { PublishedApplicationSnapshot, PublishedApplicationSyncContext } from '../../services/applicationSyncContracts'
import type { ApplicationReleaseBundle } from '../../services/applicationReleaseBundle'

const mockResolveUserId = jest.fn()
const mockEnsureApplicationAccess = jest.fn()
const mockFindApplicationCopySource = jest.fn()
const mockListApplicationConnectorPublicationLinks = jest.fn()
const mockListSuiteArchiveRingoProviderLinks = jest.fn()
const mockComposePublishedApplicationPublications = jest.fn()
const mockCreatePublicationApplicationReleaseBundle = jest.fn()
const mockLoadApplicationRuntimeEntities = jest.fn()
const mockReadProductRuntimeAdapterEnvironment = jest.fn()
const mockBuildApplicationLayoutArchiveState = jest.fn()

jest.mock('../../shared/runtimeHelpers', () => ({ resolveUserId: (...args: unknown[]) => mockResolveUserId(...args) }))
jest.mock('../../routes/guards', () => ({ ensureApplicationAccess: (...args: unknown[]) => mockEnsureApplicationAccess(...args) }))
jest.mock('../../persistence/applicationsStore', () => ({
    findApplicationCopySource: (...args: unknown[]) => mockFindApplicationCopySource(...args)
}))
jest.mock('../../persistence/connectorsStore', () => ({
    listApplicationConnectorPublicationLinks: (...args: unknown[]) => mockListApplicationConnectorPublicationLinks(...args)
}))
jest.mock('../../persistence/suiteArchiveRingoLinkStore', () => ({
    listSuiteArchiveRingoProviderLinks: (...args: unknown[]) => mockListSuiteArchiveRingoProviderLinks(...args)
}))
jest.mock('../../routes/sync/syncDataLoader', () => ({
    loadApplicationRuntimeEntities: (...args: unknown[]) => mockLoadApplicationRuntimeEntities(...args)
}))
jest.mock('../../persistence/applicationLayoutArchiveStateStore', () => ({
    buildApplicationLayoutArchiveState: (...args: unknown[]) => mockBuildApplicationLayoutArchiveState(...args)
}))
jest.mock('../../realtime/productRuntimeAdapterLoader', () => {
    const actual = jest.requireActual('../../realtime/productRuntimeAdapterLoader')
    return {
        ...actual,
        readProductRuntimeAdapterEnvironment: (...args: unknown[]) => mockReadProductRuntimeAdapterEnvironment(...args)
    }
})
jest.mock('../../routes/sync/syncReleaseBundleSources', () => {
    const actual = jest.requireActual('../../routes/sync/syncReleaseBundleSources')
    return {
        ...actual,
        createPublicationApplicationReleaseBundle: (...args: unknown[]) => mockCreatePublicationApplicationReleaseBundle(...args)
    }
})
jest.mock('../../routes/sync/syncPublicationComposition', () => {
    const actual = jest.requireActual('../../routes/sync/syncPublicationComposition')
    return {
        ...actual,
        composePublishedApplicationPublications: (...args: unknown[]) => mockComposePublishedApplicationPublications(...args)
    }
})

import { createApplicationReleaseBundle, calculateCanonicalApplicationReleaseSnapshotHash } from '../../services/applicationReleaseBundle'
import { SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH, suiteArchiveManifestSchema } from '@teknokomo/platformo-react-contracts/archive'
import { createSuiteArchiveController } from '../../controllers/suiteArchiveController'
import { readSuiteArchiveZip } from '../../services/suiteArchiveZip'
import { readSuiteDataTransferPackageZip } from '../../services/suiteDataTransferPackageZip'

const applicationIdA = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const applicationIdB = '019ccefc-2f7b-7b36-82f4-85cdb1312272'
const publicationIdA = '019ccefc-2f7b-7b36-82f4-85cdb1312273'
const publicationIdB = '019ccefc-2f7b-7b36-82f4-85cdb1312274'
const publicationVersionIdA = '019ccefc-2f7b-7b36-82f4-85cdb1312275'
const publicationVersionIdB = '019ccefc-2f7b-7b36-82f4-85cdb1312276'
const metahubIdA = '019ccefc-2f7b-7b36-82f4-85cdb1312277'
const metahubIdB = '019ccefc-2f7b-7b36-82f4-85cdb1312278'
const connectorIdA = '019ccefc-2f7b-7b36-82f4-85cdb1312279'
const connectorIdB = '019ccefc-2f7b-7b36-82f4-85cdb1312280'
const linkIdA = '019ccefc-2f7b-7b36-82f4-85cdb1312281'
const linkIdB = '019ccefc-2f7b-7b36-82f4-85cdb1312282'
const userId = '123e4567-e89b-42d3-a456-426614174002'
const executor = {} as DbExecutor
const namespaceForMetahub = (id: string): string => `metahub.${id.replace(/-/gu, '').slice(-8)}`
const localizedProductsName = {
    _schema: '1',
    _primary: 'en',
    locales: {
        en: {
            content: 'Products',
            version: 1,
            isActive: true,
            createdAt: '1970-01-01T00:00:00.000Z',
            updatedAt: '1970-01-01T00:00:00.000Z'
        }
    }
}
const runtimeEntity = {
    id: 'object-products',
    codename: 'products',
    kind: 'object',
    presentation: { name: localizedProductsName },
    fields: [],
    physicalTableEnabled: true,
    physicalTableName: 'tbl_products',
    config: {}
} as unknown as EntityDefinition
const applicationLayoutState: ApplicationLayoutSnapshot = {
    layouts: [
        {
            id: '019ccefc-2f7b-7b36-82f4-85cdb1312298',
            templateKey: 'messenger-app',
            scopeKind: 'global',
            scopeEntityId: null,
            name: { en: 'Ringo' },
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

const createApplication = (id: string) =>
    ({
        id,
        version: 1,
        updatedAt: new Date('2026-12-06T10:00:00.000Z'),
        schemaName: 'app_runtime',
        appStructureVersion: 1,
        schemaSnapshot: null,
        lastSyncedPublicationVersionId: null,
        installedReleaseMetadata: null
    } as never)

const createLink = (publicationId: string, connectorId: string, id: string): ApplicationConnectorPublicationLink =>
    ({
        id,
        connectorId,
        publicationId,
        schemaOptions: {},
        sortOrder: 0,
        connectorSortOrder: 0,
        metahubName: {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: 'Flight Operations',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                },
                ru: {
                    content: 'Управление полётом',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                }
            }
        },
        version: 1,
        createdAt: new Date('2026-12-06T10:00:00.000Z'),
        updatedAt: new Date('2026-12-06T10:00:00.000Z')
    } as ApplicationConnectorPublicationLink)

const createPublicationContext = (
    publicationId: string,
    publicationVersionId: string,
    metahubId: string,
    options: {
        dependencies?: Array<{
            sourceId: string
            namespace: string
            sourceMetahubId: string
            publicationId: string
            publicationVersionId: string
            snapshotHash: string
            required: boolean
        }>
        includeSourceGraph?: boolean
        sourceNamespace?: string
    } = {}
): PublishedApplicationSyncContext => {
    const sourceGraph = {
        schemaVersion: 1,
        sourceId: metahubId,
        namespace: options.sourceNamespace ?? namespaceForMetahub(metahubId),
        owner: { kind: 'user', id: userId },
        dependencies: options.dependencies ?? []
    }
    const snapshot = {
        metahubId,
        entities: {},
        ...(options.includeSourceGraph === false ? {} : { sourceGraph })
    } as PublishedApplicationSnapshot
    const publicationSnapshot = {
        version: 1,
        metahubId,
        generatedAt: '2026-12-06T10:00:00.000Z',
        entities: {},
        ...(options.includeSourceGraph === false ? {} : { sourceGraph })
    }
    return {
        publicationId,
        publicationVersionId,
        snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(snapshot, 'publication'),
        snapshot,
        entities: [],
        publicationSnapshot
    }
}

const rawPublicationSnapshotHash = (context: PublishedApplicationSyncContext): string =>
    calculateCanonicalApplicationReleaseSnapshotHash(context.publicationSnapshot as unknown as PublishedApplicationSnapshot, 'publication')

const createPublicationReleaseBundle = (
    applicationId: string,
    syncContext: {
        publicationId: string
        publicationVersionId: string
        snapshotHash: string | null
        snapshot: PublishedApplicationSnapshot
        sourceCompositionLock: ApplicationPublicationCompositionLock
    }
): ApplicationReleaseBundle =>
    createApplicationReleaseBundle({
        applicationId,
        applicationKey: applicationId,
        releaseVersion: `release-${syncContext.publicationVersionId.slice(-4)}`,
        sourceKind: 'publication',
        snapshot: syncContext.snapshot,
        snapshotHash: syncContext.snapshotHash,
        publicationId: syncContext.publicationId,
        publicationVersionId: syncContext.publicationVersionId,
        sourceCompositionLock: syncContext.sourceCompositionLock
    })

const createResponse = () => {
    const response = {
        status: jest.fn(),
        json: jest.fn(),
        send: jest.fn(),
        setHeader: jest.fn()
    }
    response.status.mockReturnValue(response)
    return response as unknown as Response & typeof response
}

const sourceLockFromInputs = (
    sources: Array<{
        connectorId: string
        connectorSortOrder: number
        connectorPublicationLinkId: string
        publicationSortOrder: number
        syncContext: PublishedApplicationSyncContext
    }>
): ApplicationPublicationCompositionLock => ({
    schemaVersion: 1,
    orderPolicy: 'connector-publication-sort-order-v1',
    sources: sources.map(({ connectorId, connectorSortOrder, connectorPublicationLinkId, publicationSortOrder, syncContext }) => ({
        connectorId,
        linkId: connectorPublicationLinkId,
        publicationId: syncContext.publicationId,
        publicationVersionId: syncContext.publicationVersionId,
        snapshotHash: rawPublicationSnapshotHash(syncContext),
        connectorSortOrder,
        publicationSortOrder
    })),
    defaultLayoutSourceLinkId: sources[0]?.connectorPublicationLinkId ?? null
})

describe('suite archive export controller', () => {
    const applications = new Map([
        [applicationIdA, createApplication(applicationIdA)],
        [applicationIdB, createApplication(applicationIdB)]
    ])
    const linksByApplication = new Map<string, ApplicationConnectorPublicationLink[]>([
        [applicationIdA, [createLink(publicationIdA, connectorIdA, linkIdA)]],
        [applicationIdB, [createLink(publicationIdB, connectorIdB, linkIdB)]]
    ])
    const contextB = createPublicationContext(publicationIdB, publicationVersionIdB, metahubIdB)
    const contextsByPublication = new Map<string, PublishedApplicationSyncContext>([
        [
            publicationIdA,
            createPublicationContext(publicationIdA, publicationVersionIdA, metahubIdA, {
                dependencies: [
                    {
                        sourceId: metahubIdB,
                        namespace: namespaceForMetahub(metahubIdB),
                        sourceMetahubId: metahubIdB,
                        publicationId: publicationIdB,
                        publicationVersionId: publicationVersionIdB,
                        snapshotHash: rawPublicationSnapshotHash(contextB),
                        required: true
                    }
                ]
            })
        ],
        [publicationIdB, contextB]
    ])

    beforeEach(() => {
        jest.clearAllMocks()
        mockReadProductRuntimeAdapterEnvironment.mockReturnValue(null)
        mockBuildApplicationLayoutArchiveState.mockResolvedValue(undefined)
        mockResolveUserId.mockReturnValue(userId)
        mockEnsureApplicationAccess.mockResolvedValue(undefined)
        mockFindApplicationCopySource.mockImplementation(async (_executor: DbExecutor, id: string) => applications.get(id) ?? null)
        mockListApplicationConnectorPublicationLinks.mockImplementation(
            async (_executor: DbExecutor, id: string) => linksByApplication.get(id) ?? []
        )
        mockListSuiteArchiveRingoProviderLinks.mockResolvedValue([])
        mockComposePublishedApplicationPublications.mockImplementation((sources: Parameters<typeof sourceLockFromInputs>[0]) => ({
            snapshot: Object.fromEntries(
                Object.entries(sources[0]!.syncContext.snapshot).filter(([key]) => key !== 'sourceGraph')
            ) as PublishedApplicationSnapshot,
            entities: [],
            sourceLock: sourceLockFromInputs(sources)
        }))
        mockCreatePublicationApplicationReleaseBundle.mockImplementation(
            ({
                application,
                syncContext
            }: {
                application: { id: string }
                syncContext: Parameters<typeof createPublicationReleaseBundle>[1]
            }) => createPublicationReleaseBundle(application.id, syncContext)
        )
        mockLoadApplicationRuntimeEntities.mockResolvedValue([runtimeEntity])
    })

    it('exports a publication graph only after exact roots, dependencies, snapshots, and revalidation match', async () => {
        mockBuildApplicationLayoutArchiveState.mockResolvedValue(applicationLayoutState)
        const requestExecutorGetter = jest.fn(() => executor)
        const publishedLoader = jest.fn(
            async (_executor: DbExecutor, publicationId: string, _publicationVersionId?: string, _loadedUserId?: string) =>
                contextsByPublication.get(publicationId) ?? null
        )
        const controller = createSuiteArchiveController(requestExecutorGetter, publishedLoader)
        const res = createResponse()
        const req = { body: { applicationIds: [applicationIdB, applicationIdA] } } as Request

        await controller.export(req, res)

        expect(requestExecutorGetter).toHaveBeenCalledWith(req)
        expect(mockEnsureApplicationAccess.mock.calls.map((call) => call[2])).toEqual([applicationIdA, applicationIdB])
        expect(mockEnsureApplicationAccess.mock.calls.every(([requestExecutor]) => requestExecutor === executor)).toBe(true)
        expect(mockFindApplicationCopySource.mock.calls.every(([requestExecutor]) => requestExecutor === executor)).toBe(true)
        expect(mockListApplicationConnectorPublicationLinks.mock.calls.every(([requestExecutor]) => requestExecutor === executor)).toBe(
            true
        )
        expect(publishedLoader.mock.calls.every(([requestExecutor]) => requestExecutor === executor)).toBe(true)
        expect(publishedLoader.mock.calls.every(([, , , loadedUserId]) => loadedUserId === userId)).toBe(true)
        expect(mockComposePublishedApplicationPublications.mock.calls[0]?.[0]).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    syncContext: expect.objectContaining({
                        snapshot: expect.objectContaining({
                            sourceGraph: expect.objectContaining({ sourceId: metahubIdA })
                        })
                    })
                })
            ])
        )
        expect(res.status).toHaveBeenCalledWith(200)
        const archiveBytes = res.send.mock.calls[0]?.[0] as Uint8Array
        const archive = await readSuiteArchiveZip(archiveBytes, (value) => suiteArchiveManifestSchema.parse(value))
        expect(archive.manifest.metahubs.map(({ sourceId }) => sourceId).sort()).toEqual([metahubIdA, metahubIdB].sort())
        for (const metahub of archive.manifest.metahubs) {
            const snapshotFile = archive.manifest.files.find(
                (file) => file.kind === 'metahub-snapshot' && file.sourceId === metahub.sourceId
            )
            expect(snapshotFile).toBeDefined()
            if (!snapshotFile) throw new Error(`Snapshot file for ${metahub.sourceId} is unavailable`)
            const snapshotBytes = archive.files.get(snapshotFile.path)
            expect(snapshotBytes).toBeDefined()
            if (!snapshotBytes) throw new Error(`Snapshot bytes for ${metahub.sourceId} are unavailable`)
            expect(JSON.parse(new TextDecoder().decode(snapshotBytes))).toMatchObject({
                sourceDisplayName: {
                    locales: {
                        en: { content: 'Flight Operations' },
                        ru: { content: 'Управление полётом' }
                    }
                }
            })
        }
        expect(archive.manifest.metahubRootSourceIds.sort()).toEqual([metahubIdA, metahubIdB].sort())
        expect(archive.manifest.metahubs.find(({ sourceId }) => sourceId === metahubIdA)?.snapshotHash).toBe(
            rawPublicationSnapshotHash(contextsByPublication.get(publicationIdA)!)
        )
        expect(archive.manifest.applications[0]?.sourceKind).toBe('publication')
        expect(archive.manifest.applications[0]?.sourceCompositionLock.sources).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ sourceId: metahubIdA, origin: expect.objectContaining({ kind: 'connector', linkId: linkIdA }) }),
                expect.objectContaining({ sourceId: metahubIdB, origin: { kind: 'dependency' } })
            ])
        )
        expect(archive.manifest.applications[1]?.sourceCompositionLock.sources[0]).toEqual(
            expect.objectContaining({ sourceId: metahubIdB, origin: expect.objectContaining({ kind: 'connector', linkId: linkIdB }) })
        )
        expect([...archive.files.keys()]).toEqual(
            expect.arrayContaining(['metahubs/000001/snapshot.json', 'metahubs/000002/snapshot.json'])
        )
        const rootReleaseBytes = archive.files.get('applications/000001/release.json')
        expect(rootReleaseBytes).toBeDefined()
        const rootRelease = JSON.parse(new TextDecoder().decode(rootReleaseBytes!)) as ApplicationReleaseBundle
        expect(rootRelease.applicationSurface).toBe('runtime')
        expect(rootRelease.manifest.sourceCompositionLock?.sources[0]?.snapshotHash).toBe(
            rawPublicationSnapshotHash(contextsByPublication.get(publicationIdA)!)
        )
        expect(rootRelease.applicationLayoutState).toEqual(applicationLayoutState)
        expect(rootRelease.manifest.snapshotHash).toBe(
            calculateCanonicalApplicationReleaseSnapshotHash(rootRelease.snapshot, 'publication')
        )
        expect(res.json).not.toHaveBeenCalled()
    })

    it('pins each direct publication root to the connector active publication version', async () => {
        const activeLink = {
            ...createLink(publicationIdA, connectorIdA, linkIdA),
            activePublicationVersionId: publicationVersionIdA
        }
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([activeLink])
        const context = createPublicationContext(publicationIdA, publicationVersionIdA, metahubIdA)
        const publishedLoader = jest.fn(
            async (_executor: DbExecutor, requestedPublicationId: string, requestedPublicationVersionId?: string, _loadedUserId?: string) =>
                requestedPublicationId === publicationIdA && requestedPublicationVersionId === publicationVersionIdA ? context : null
        )
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            publishedLoader
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(publishedLoader).toHaveBeenCalledTimes(2)
        expect(publishedLoader.mock.calls.every(([, , versionId]) => versionId === publicationVersionIdA)).toBe(true)
        expect(res.json).not.toHaveBeenCalled()
    })

    it('exports a hash-bound publication snapshot beside an adapter-verified PlayCanvas restore snapshot', async () => {
        const productId = 'mmoomm'
        const productNamespace = 'metahub.universommoomm'
        const adapterRevision = 'b'.repeat(40)
        const adapterDigest = 'c'.repeat(64)
        const productContext = createPublicationContext(publicationIdA, publicationVersionIdA, metahubIdA, {
            sourceNamespace: productNamespace
        })
        const runtimeSnapshot = { ...productContext.snapshot, productId }
        const publicationSnapshot = {
            ...productContext.publicationSnapshot,
            productId,
            modules: [{ codename: 'trusted-module', sourceCode: 'export const trusted = true;' }]
        }
        const context: PublishedApplicationSyncContext = {
            ...productContext,
            snapshot: runtimeSnapshot,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(runtimeSnapshot, 'publication'),
            publicationSnapshot
        }
        const adapter = {
            manifest: {
                productId,
                productVersion: '1.2.3',
                protocolVersion: 2,
                schemaFingerprint: 'e'.repeat(64),
                suiteArchiveSources: [{ namespace: productNamespace }]
            },
            prepareSuiteArchiveMetahubSnapshot: jest.fn((snapshot: Readonly<Record<string, unknown>>) => ({
                snapshot: {
                    ...snapshot,
                    playcanvasProjects: {
                        projects: [{ id: 'trusted-project' }],
                        generatedArtifacts: []
                    }
                },
                trustedRootSections: ['modules', 'playcanvasProjects'],
                trustedContentPaths: []
            }))
        }
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([createLink(publicationIdA, connectorIdA, linkIdA)])
        mockReadProductRuntimeAdapterEnvironment.mockReturnValue({
            packageName: '@universo/mmoomm-adapter',
            expectedProductId: productId,
            expectedProductVersion: '1.2.3',
            expectedProtocolVersion: 2,
            expectedSchemaFingerprint: 'e'.repeat(64),
            source: { kind: 'git', revision: adapterRevision, integrity: adapterDigest }
        })
        mockComposePublishedApplicationPublications.mockImplementation((sources: Parameters<typeof sourceLockFromInputs>[0]) => ({
            snapshot: Object.fromEntries(
                Object.entries(sources[0]!.syncContext.snapshot).filter(([key]) => key !== 'sourceGraph')
            ) as PublishedApplicationSnapshot,
            entities: [],
            sourceLock: sourceLockFromInputs(sources)
        }))
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn(async () => context),
            jest.fn(async () => ({ projects: [{ id: 'live-project' }] }))
        )
        const res = createResponse()
        const req = {
            body: { applicationIds: [applicationIdA] },
            app: { locals: { productRuntimeAdapterRegistry: { list: () => [adapter] } } }
        } as unknown as Request

        await controller.export(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(adapter.prepareSuiteArchiveMetahubSnapshot).toHaveBeenCalledTimes(2)
        const archive = await readSuiteArchiveZip(res.send.mock.calls[0]?.[0] as Uint8Array, (value) =>
            suiteArchiveManifestSchema.parse(value)
        )
        const metahubSnapshotBytes = archive.files.get('metahubs/000001/snapshot.json')
        expect(metahubSnapshotBytes).toBeDefined()
        const archiveSnapshot = JSON.parse(new TextDecoder().decode(metahubSnapshotBytes)) as Record<string, unknown>
        expect(archiveSnapshot.publicationSnapshot).toMatchObject({ metahubId: metahubIdA, productId })
        expect(archiveSnapshot.publicationSnapshot).not.toHaveProperty('playcanvasProjects')
        expect(archiveSnapshot.restoreSnapshot).toMatchObject({
            metahubId: metahubIdA,
            playcanvasProjects: { projects: [{ id: 'trusted-project' }], generatedArtifacts: [] }
        })
        expect(archiveSnapshot.sourceDisplayName).toMatchObject({
            locales: {
                en: { content: 'Flight Operations' },
                ru: { content: 'Управление полётом' }
            }
        })
        expect(archive.manifest.metahubs[0]?.snapshotHash).toBe(rawPublicationSnapshotHash(context))
    })

    it('includes active global Ringo links only when both applications are in the exported suite', async () => {
        const requestExecutorGetter = jest.fn(() => executor)
        const publishedLoader = jest.fn(
            async (_executor: DbExecutor, publicationId: string, _publicationVersionId?: string, _loadedUserId?: string) =>
                contextsByPublication.get(publicationId) ?? null
        )
        mockListSuiteArchiveRingoProviderLinks.mockResolvedValue([
            {
                consumerApplicationId: applicationIdA,
                providerApplicationId: applicationIdB,
                capability: 'messaging.conversations',
                contractVersion: '2',
                consumerWorkspaceId: null,
                providerWorkspaceId: null
            }
        ])
        const controller = createSuiteArchiveController(requestExecutorGetter, publishedLoader)
        const res = createResponse()
        const req = { body: { applicationIds: [applicationIdA, applicationIdB] } } as Request

        await controller.export(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        const archive = await readSuiteArchiveZip(res.send.mock.calls[0]?.[0] as Uint8Array, (value) =>
            suiteArchiveManifestSchema.parse(value)
        )
        const consumer = archive.manifest.applications.find(({ sourceApplicationId }) => sourceApplicationId === applicationIdA)
        const provider = archive.manifest.applications.find(({ sourceApplicationId }) => sourceApplicationId === applicationIdB)
        expect(archive.manifest.applicationLinks).toEqual([
            {
                consumerApplicationKey: consumer?.applicationKey,
                providerApplicationKey: provider?.applicationKey,
                capability: 'messaging.conversations',
                contractVersion: '2'
            }
        ])
    })

    it('blocks export when an active Ringo provider is outside the selected suite', async () => {
        const publishedLoader = jest.fn(
            async (_executor: DbExecutor, requestedPublicationId: string) => contextsByPublication.get(requestedPublicationId) ?? null
        )
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            publishedLoader
        )
        const res = createResponse()
        mockListSuiteArchiveRingoProviderLinks.mockResolvedValue([
            {
                consumerApplicationId: applicationIdA,
                providerApplicationId: '019ccefc-2f7b-7b36-82f4-85cdb1312299',
                capability: 'messaging.conversations',
                contractVersion: '2',
                consumerWorkspaceId: null,
                providerWorkspaceId: null
            }
        ])

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'SUITE_ARCHIVE_RINGO_PROVIDER_OUTSIDE_SUITE' })
    })

    it('fails closed when a linked publication lacks a source graph', async () => {
        const contextWithoutSourceGraph = createPublicationContext(publicationIdA, publicationVersionIdA, metahubIdA, {
            includeSourceGraph: false
        })
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn(async () => contextWithoutSourceGraph)
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE' })
        expect(res.send).not.toHaveBeenCalled()
    })

    it('fails closed when a dependency resolves to a different exact snapshot hash', async () => {
        const dependencyContext = contextsByPublication.get(publicationIdB)!
        const rootContext = createPublicationContext(publicationIdA, publicationVersionIdA, metahubIdA, {
            dependencies: [
                {
                    sourceId: metahubIdB,
                    namespace: namespaceForMetahub(metahubIdB),
                    sourceMetahubId: metahubIdB,
                    publicationId: publicationIdB,
                    publicationVersionId: publicationVersionIdB,
                    snapshotHash: 'f'.repeat(64),
                    required: true
                }
            ]
        })
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn(async (_executor: DbExecutor, requestedPublicationId: string) =>
                requestedPublicationId === publicationIdA ? rootContext : dependencyContext
            )
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE' })
        expect(res.send).not.toHaveBeenCalled()
    })

    it('rejects an export if the exact source graph changes before final revalidation', async () => {
        const initialRoot = contextsByPublication.get(publicationIdA)!
        const changedRoot = createPublicationContext(publicationIdA, publicationVersionIdA, metahubIdA, {
            dependencies: [
                {
                    sourceId: metahubIdB,
                    namespace: namespaceForMetahub(metahubIdB),
                    sourceMetahubId: metahubIdB,
                    publicationId: publicationIdB,
                    publicationVersionId: publicationVersionIdB,
                    snapshotHash: rawPublicationSnapshotHash(contextsByPublication.get(publicationIdB)!),
                    required: true
                }
            ],
            sourceNamespace: 'metahub.changed'
        })
        let rootLoadCount = 0
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn(async (_executor: DbExecutor, requestedPublicationId: string) => {
                if (requestedPublicationId === publicationIdA) {
                    rootLoadCount += 1
                    return rootLoadCount === 1 ? initialRoot : changedRoot
                }
                return contextsByPublication.get(requestedPublicationId) ?? null
            })
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(rootLoadCount).toBe(2)
        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE' })
        expect(res.send).not.toHaveBeenCalled()
    })

    it('refuses a missing linked publication before sending archive bytes', async () => {
        const requestExecutorGetter = jest.fn(() => executor)
        const publishedLoader = jest.fn(async () => null)
        const controller = createSuiteArchiveController(requestExecutorGetter, publishedLoader)
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE' })
        expect(res.send).not.toHaveBeenCalled()
    })

    it('exports application schema without runtime records when there are no linked publications', async () => {
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([])
        const publishedLoader = jest.fn()
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            publishedLoader
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(mockLoadApplicationRuntimeEntities).toHaveBeenCalledTimes(2)
        expect(publishedLoader).not.toHaveBeenCalled()
        const archive = res.send.mock.calls[0]?.[0] as Uint8Array
        const parsedArchive = await readSuiteArchiveZip(archive, (value) => suiteArchiveManifestSchema.parse(value))
        expect(parsedArchive.manifest.applications[0]).toEqual({
            sourceApplicationId: applicationIdA,
            applicationKey: applicationIdA,
            sourceKind: 'application',
            sourceCompositionLock: {
                schemaVersion: 1,
                orderPolicy: 'connector-publication-topological-order-v1',
                sources: [],
                defaultLayoutSourceLinkId: null
            }
        })
        expect(parsedArchive.manifest.sourceLocks).toEqual([])
        expect(parsedArchive.manifest.metahubRootSourceIds).toEqual([])
        expect(parsedArchive.manifest.metahubs).toEqual([])
        expect(parsedArchive.manifest.productArtifacts).toEqual([])
        expect(parsedArchive.manifest.packages).toEqual([])
        const releaseFile = parsedArchive.files.get('applications/000001/release.json')
        expect(releaseFile).toBeDefined()
        const releaseBundle = JSON.parse(new TextDecoder().decode(releaseFile))
        expect(releaseBundle.applicationSurface).toBe('configuration')
        expect(releaseBundle.snapshot.entities).toHaveProperty('object-products')
        expect(releaseBundle.snapshot).not.toHaveProperty('elements')
        expect(parsedArchive.manifest.dataCategories.find(({ category }) => category === 'metahub-publications')).toEqual({
            category: 'metahub-publications',
            state: 'present-empty',
            itemCount: 0
        })
        expect(parsedArchive.manifest.dataCategories.find(({ category }) => category === 'application-records')).toEqual({
            category: 'application-records',
            state: 'not-selected',
            itemCount: 0
        })
        expect(parsedArchive.manifest.dataCategories.find(({ category }) => category === 'credentials-and-secrets')).toEqual({
            category: 'credentials-and-secrets',
            state: 'not-exported',
            itemCount: 0
        })
    })

    it('wraps the unchanged configuration archive in a repeatable-read package for selected runtime data', async () => {
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn(async (_requestExecutor: DbExecutor, publicationId: string) => contextsByPublication.get(publicationId) ?? null)
        )
        const res = createResponse()

        await controller.export(
            {
                body: {
                    applicationIds: [applicationIdA],
                    mode: 'configuration+selected-runtime-data',
                    selectedDataCategories: ['application-records']
                }
            } as Request,
            res
        )

        expect(res.status).toHaveBeenCalledWith(200)
        const outerArchiveBytes = res.send.mock.calls[0]?.[0] as Uint8Array
        expect(res.setHeader).toHaveBeenCalledWith('Content-Length', String(outerArchiveBytes.byteLength))
        const outerArchive = await readSuiteDataTransferPackageZip(outerArchiveBytes)
        expect(outerArchive.manifest.applications).toHaveLength(1)
        expect(outerArchive.dataManifests.size).toBe(1)
        const dataManifest = outerArchive.dataManifests.get(applicationIdA)
        expect(dataManifest?.datasets).toEqual([])
        expect(dataManifest?.snapshot.consistency).toBe('repeatable-read')
        const nestedArchiveBytes = outerArchive.files.get(SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH)
        expect(nestedArchiveBytes).toBeDefined()
        const nestedArchive = await readSuiteArchiveZip(nestedArchiveBytes!, (value) => suiteArchiveManifestSchema.parse(value))
        expect(nestedArchive.manifest.applications).toHaveLength(1)
        expect(nestedArchive.manifest.dataCategories.find(({ category }) => category === 'application-records')).toEqual({
            category: 'application-records',
            state: 'not-selected',
            itemCount: 0
        })
    })

    it.each([
        { mode: 'configuration+seed', selectedDataCategories: [] },
        { mode: 'configuration+selected-runtime-data', selectedDataCategories: ['workspace-records'] }
    ] as const)('fails closed instead of downgrading unsupported export mode $mode', async ({ mode, selectedDataCategories }) => {
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn()
        )
        const res = createResponse()

        await controller.export(
            {
                body: { applicationIds: [applicationIdA], mode, selectedDataCategories }
            } as Request,
            res
        )

        expect(mockEnsureApplicationAccess).toHaveBeenCalledWith(executor, userId, applicationIdA, ['owner', 'admin'])
        expect(res.status).toHaveBeenCalledWith(501)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'SUITE_ARCHIVE_EXPORT_MODE_UNAVAILABLE', mode }))
        expect(mockFindApplicationCopySource).not.toHaveBeenCalled()
        expect(mockLoadApplicationRuntimeEntities).not.toHaveBeenCalled()
        expect(res.send).not.toHaveBeenCalled()
    })

    it('rejects attempts to select credentials or secrets before reading application state', async () => {
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn()
        )
        const res = createResponse()

        await controller.export(
            {
                body: {
                    applicationIds: [applicationIdA],
                    mode: 'configuration+selected-runtime-data',
                    selectedDataCategories: ['credentials-and-secrets']
                }
            } as unknown as Request,
            res
        )

        expect(res.status).toHaveBeenCalledWith(400)
        expect(mockEnsureApplicationAccess).not.toHaveBeenCalled()
        expect(mockFindApplicationCopySource).not.toHaveBeenCalled()
    })

    it('projects exact product adapter, browser UI, and package locks without archiving adapter bytes', async () => {
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([])
        const productId = 'mmoomm'
        const adapterRevision = 'b'.repeat(40)
        const adapterDigest = 'c'.repeat(64)
        const browserUiDigest = 'd'.repeat(64)
        const sourcePackageDigest = 'a'.repeat(64)
        const adapter = {
            manifest: {
                productId,
                productVersion: '1.2.3',
                protocolVersion: 2,
                schemaFingerprint: 'e'.repeat(64),
                browserUi: {
                    descriptor: { hostContractVersion: 3, artifactHash: browserUiDigest }
                }
            }
        }
        mockReadProductRuntimeAdapterEnvironment.mockReturnValue({
            packageName: '@universo/mmoomm-adapter',
            expectedProductId: productId,
            expectedProductVersion: '1.2.3',
            expectedProtocolVersion: 2,
            expectedSchemaFingerprint: 'e'.repeat(64),
            source: { kind: 'git', revision: adapterRevision, integrity: adapterDigest }
        })
        const productRuntimeEntity = {
            ...runtimeEntity,
            config: {
                productId,
                packages: [
                    {
                        packageName: '@platformo/mmoomm-contracts',
                        version: '2.0.0',
                        source: {
                            upstreamPackageName: '@platformo/mmoomm-contracts',
                            upstreamVersion: '2.0.0',
                            integrity: sourcePackageDigest,
                            productId
                        }
                    }
                ]
            }
        } as unknown as EntityDefinition
        mockLoadApplicationRuntimeEntities.mockResolvedValue([productRuntimeEntity])
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn()
        )
        const res = createResponse()
        const req = {
            body: { applicationIds: [applicationIdA] },
            app: { locals: { productRuntimeAdapterRegistry: { list: () => [adapter] } } }
        } as unknown as Request

        await controller.export(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        const archive = res.send.mock.calls[0]?.[0] as Uint8Array
        const parsedArchive = await readSuiteArchiveZip(archive, (value) => suiteArchiveManifestSchema.parse(value))
        expect(parsedArchive.manifest.productArtifacts).toEqual([
            {
                productId,
                revision: adapterRevision,
                adapterSha256: adapterDigest,
                browserUiSha256: browserUiDigest,
                contractAbiVersion: 3
            }
        ])
        expect(parsedArchive.manifest.packages).toEqual([
            {
                name: '@platformo/mmoomm-contracts',
                version: '2.0.0',
                integrity: `sha256-${Buffer.from(sourcePackageDigest, 'hex').toString('base64')}`
            },
            {
                name: '@universo/mmoomm-adapter',
                version: '1.2.3',
                integrity: `sha256-${Buffer.from(adapterDigest, 'hex').toString('base64')}`
            }
        ])
        expect([...parsedArchive.files.keys()]).toEqual(['applications/000001/release.json'])
        expect(parsedArchive.manifest.sourceLocks).toEqual([])
        expect(parsedArchive.manifest.metahubRootSourceIds).toEqual([])
    })

    it('refuses to export an empty product lock when application metadata references a product', async () => {
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([])
        mockLoadApplicationRuntimeEntities.mockResolvedValue([
            { ...runtimeEntity, config: { productId: 'mmoomm' } } as unknown as EntityDefinition
        ])
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn()
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] }, app: { locals: {} } } as unknown as Request, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE' })
        expect(res.send).not.toHaveBeenCalled()
    })

    it('refuses conflicting package hashes for one package identity', async () => {
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([])
        mockLoadApplicationRuntimeEntities.mockResolvedValue([
            {
                ...runtimeEntity,
                config: {
                    packages: ['a', 'b'].map((digest) => ({
                        packageName: '@platformo/shared-contracts',
                        version: '2.0.0',
                        source: {
                            upstreamPackageName: '@platformo/shared-contracts',
                            upstreamVersion: '2.0.0',
                            integrity: digest.repeat(64)
                        }
                    }))
                }
            } as unknown as EntityDefinition
        ])
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn()
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] }, app: { locals: {} } } as unknown as Request, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith({ error: 'SUITE_ARCHIVE_PACKAGE_LOCK_CONFLICT' })
        expect(res.send).not.toHaveBeenCalled()
    })

    it('requires application owner or admin authorization before reading export state', async () => {
        mockEnsureApplicationAccess.mockRejectedValueOnce({ statusCode: 403 })
        const controller = createSuiteArchiveController(
            jest.fn(() => executor),
            jest.fn()
        )
        const res = createResponse()

        await controller.export({ body: { applicationIds: [applicationIdA] } } as Request, res)

        expect(res.status).toHaveBeenCalledWith(403)
        expect(mockFindApplicationCopySource).not.toHaveBeenCalled()
        expect(res.send).not.toHaveBeenCalled()
    })
})
