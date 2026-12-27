import { createHash } from 'node:crypto'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { suiteArchiveManifestSchema } from '@teknokomo/platformo-react-contracts/archive'
import type { ApplicationPublicationCompositionLock } from '@universo-react/types'
import type {
    ProductRuntimeAdapterProvenanceAttestation,
    ProductRuntimeAdapterRegistry
} from '../../realtime/productRuntimeAdapterRegistry'
import { calculateCanonicalApplicationReleaseSnapshotHash, createApplicationReleaseBundle } from '../../services/applicationReleaseBundle'
import { createSuiteArchiveManifestDraft } from '../../services/suiteArchiveManifest'
import { createSuiteArchiveMetahubSnapshotFile } from '../../services/suiteArchiveMetahubSnapshotFile'
import { readSuiteArchiveZip, writeSuiteArchiveZip } from '../../services/suiteArchiveZip'
import { analyzeSuiteArchiveForImport, validateSuiteArchiveSourceGraphProjection } from '../../services/suiteArchiveImportService'
import type { PublishedApplicationSnapshot } from '../../services/applicationSyncContracts'

const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const connectorId = '019ccefc-2f7b-7b36-82f4-85cdb1312279'
const linkId = '019ccefc-2f7b-7b36-82f4-85cdb1312281'
const sourceId = '019ccefc-2f7b-7b36-82f4-85cdb1312282'
const dependencySourceId = '019ccefc-2f7b-7b36-82f4-85cdb1312283'
const sourceMetahubId = '019ccefc-2f7b-7b36-82f4-85cdb1312284'
const dependencyMetahubId = '019ccefc-2f7b-7b36-82f4-85cdb1312285'
const publicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312286'
const dependencyPublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312287'
const publicationVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312288'
const dependencyPublicationVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312289'
const ownerId = '019ccefc-2f7b-7b36-82f4-85cdb1312290'
const externalUserId = '123e4567-e89b-42d3-a456-426614174003'
const trustedProductId = 'universo-mmoomm'
const trustedProductRevision = 'a'.repeat(40)
const trustedProductAdapterSha256 = 'b'.repeat(64)
const trustedProductPackageName = '@trusted/mmoomm-adapter'
const trustedProductVersion = '1.2.3'
const trustedProductRepositoryUrl = 'https://github.com/trusted/mmoomm-adapter.git'
const trustedProductPackageIntegrity = `sha256-${Buffer.from(trustedProductAdapterSha256, 'hex').toString('base64')}`
const trustedModuleSource = 'export const trustedModule = true;'
const trustedModuleSourceSha256 = createHash('sha256').update(trustedModuleSource).digest('hex')
const secondApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312291'
const schemaLock: Parameters<typeof createSuiteArchiveManifestDraft>[0]['applications'][number]['sourceCompositionLock'] = {
    schemaVersion: 1,
    orderPolicy: 'connector-publication-topological-order-v1',
    sources: [],
    defaultLayoutSourceLinkId: null
}

const encode = (value: string): Uint8Array => new TextEncoder().encode(value)

const buildArchive = async (
    snapshot: PublishedApplicationSnapshot = {
        versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
        entities: {}
    },
    rewriteReleaseJson?: (releaseJson: string) => string,
    options: {
        asset?: { path: string; mediaType: string; bytes: Uint8Array }
        assetCategoryState?: 'not-selected' | 'not-exported' | 'present-empty'
        additionalApplication?: { id: string; key: string }
    } = {}
): Promise<Uint8Array> => {
    const bundle = createApplicationReleaseBundle({
        applicationId,
        applicationKey: 'portable-schema-only-app',
        releaseVersion: 'release-1',
        sourceKind: 'application',
        snapshot,
        generatedAt: '2026-12-06T10:00:00.000Z'
    })
    const serializedBundle = JSON.stringify(bundle)
    const releaseBytes = encode(rewriteReleaseJson ? rewriteReleaseJson(serializedBundle) : serializedBundle)
    const archiveFiles: Parameters<typeof createSuiteArchiveManifestDraft>[0]['files'][number][] = [
        {
            path: 'applications/000001/release.json',
            kind: 'application-release',
            mediaType: 'application/json',
            sourceId: applicationId,
            revision: bundle.releaseVersion,
            ownerId: applicationId,
            references: [],
            bytes: releaseBytes
        }
    ]
    const archiveApplications: Parameters<typeof createSuiteArchiveManifestDraft>[0]['applications'][number][] = [
        {
            sourceApplicationId: applicationId,
            applicationKey: bundle.applicationKey,
            sourceKind: 'application',
            sourceCompositionLock: schemaLock
        }
    ]
    if (options.additionalApplication) {
        const additionalBundle = createApplicationReleaseBundle({
            applicationId: options.additionalApplication.id,
            applicationKey: options.additionalApplication.key,
            releaseVersion: 'release-2',
            sourceKind: 'application',
            snapshot,
            generatedAt: '2026-12-06T10:00:00.000Z'
        })
        archiveApplications.push({
            sourceApplicationId: options.additionalApplication.id,
            applicationKey: additionalBundle.applicationKey,
            sourceKind: 'application',
            sourceCompositionLock: schemaLock
        })
        archiveFiles.push({
            path: 'applications/000002/release.json',
            kind: 'application-release',
            mediaType: 'application/json',
            sourceId: options.additionalApplication.id,
            revision: additionalBundle.releaseVersion,
            ownerId: options.additionalApplication.id,
            references: [],
            bytes: new TextEncoder().encode(JSON.stringify(additionalBundle))
        })
    }
    if (options.asset) {
        archiveFiles.push({
            path: options.asset.path,
            kind: 'asset',
            mediaType: options.asset.mediaType,
            sourceId: applicationId,
            revision: 'asset-revision-1',
            ownerId: applicationId,
            references: [],
            bytes: options.asset.bytes
        })
    }

    const draft = createSuiteArchiveManifestDraft({
        archiveVersion: 1,
        generatedAt: '2026-12-06T10:00:00.000Z',
        platformContractAbiVersion: 3,
        productArtifacts: [],
        packages: [],
        sourceLocks: [],
        applications: archiveApplications,
        metahubs: [],
        metahubRootSourceIds: [],
        dataCategories: [
            { category: 'metahub-publications', state: 'present-empty', itemCount: 0 },
            { category: 'applications', state: 'present', itemCount: archiveApplications.length },
            { category: 'application-records', state: 'not-exported', itemCount: 0 },
            { category: 'workspace-records', state: 'not-exported', itemCount: 0 },
            {
                category: 'assets',
                state: options.asset ? 'present' : options.assetCategoryState ?? 'not-exported',
                itemCount: options.asset ? 1 : 0
            },
            { category: 'authored-content', state: 'not-exported', itemCount: 0 },
            { category: 'identity-and-permissions', state: 'not-exported', itemCount: 0 },
            { category: 'credentials-and-secrets', state: 'not-exported', itemCount: 0 }
        ],
        files: archiveFiles
    })
    return (await writeSuiteArchiveZip(draft.manifest, draft.files)).archive
}

const buildPublicationArchive = async (
    options: {
        mutateRootSnapshot?: (snapshot: Record<string, unknown>) => Record<string, unknown>
        mutateRootRestoreSnapshot?: (snapshot: Record<string, unknown>) => Record<string, unknown>
        rootSnapshotFields?: Record<string, unknown>
        rootRestoreSnapshotFields?: Record<string, unknown>
        rootNamespace?: string
        dependencyNamespace?: string
        productArtifacts?: Parameters<typeof createSuiteArchiveManifestDraft>[0]['productArtifacts']
        packages?: Parameters<typeof createSuiteArchiveManifestDraft>[0]['packages']
    } = {}
): Promise<Uint8Array> => {
    const rootNamespace = options.rootNamespace ?? 'metahub.application'
    const dependencyNamespace = options.dependencyNamespace ?? 'metahub.shared'
    const dependencySnapshot: Record<string, unknown> = {
        version: 1,
        versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
        metahubId: dependencyMetahubId,
        entities: {},
        sourceGraph: {
            schemaVersion: 1,
            sourceId: dependencySourceId,
            namespace: dependencyNamespace,
            owner: { kind: 'user', id: externalUserId },
            dependencies: []
        }
    }
    const dependencyHash = calculateCanonicalApplicationReleaseSnapshotHash(
        dependencySnapshot as unknown as PublishedApplicationSnapshot,
        'publication'
    )
    const rootSnapshot: Record<string, unknown> = {
        version: 1,
        versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
        metahubId: sourceMetahubId,
        entities: {},
        ...(options.rootSnapshotFields ?? {}),
        sourceGraph: {
            schemaVersion: 1,
            sourceId,
            namespace: rootNamespace,
            owner: { kind: 'user', id: externalUserId },
            dependencies: [
                {
                    sourceId: dependencySourceId,
                    namespace: dependencyNamespace,
                    sourceMetahubId: dependencyMetahubId,
                    publicationId: dependencyPublicationId,
                    publicationVersionId: dependencyPublicationVersionId,
                    snapshotHash: dependencyHash,
                    required: true
                }
            ]
        }
    }
    const rootHash = calculateCanonicalApplicationReleaseSnapshotHash(
        rootSnapshot as unknown as PublishedApplicationSnapshot,
        'publication'
    )
    const archivedRootSnapshot = options.mutateRootSnapshot ? options.mutateRootSnapshot(rootSnapshot) : rootSnapshot
    const rootRestoreSnapshot = options.rootRestoreSnapshotFields
        ? { ...archivedRootSnapshot, ...options.rootRestoreSnapshotFields }
        : undefined
    const archivedRootRestoreSnapshot = rootRestoreSnapshot
        ? options.mutateRootRestoreSnapshot?.(rootRestoreSnapshot) ?? rootRestoreSnapshot
        : undefined
    const rootRuntimeSnapshot = {
        versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
        entities: {}
    } as PublishedApplicationSnapshot
    const runtimeRootHash = calculateCanonicalApplicationReleaseSnapshotHash(rootRuntimeSnapshot, 'publication')
    const simpleLock: ApplicationPublicationCompositionLock = {
        schemaVersion: 1,
        orderPolicy: 'connector-publication-sort-order-v1',
        sources: [
            {
                connectorId,
                linkId,
                publicationId,
                publicationVersionId,
                snapshotHash: runtimeRootHash,
                connectorSortOrder: 0,
                publicationSortOrder: 0
            }
        ],
        defaultLayoutSourceLinkId: linkId
    }
    const releaseBundle = createApplicationReleaseBundle({
        applicationId,
        applicationKey: 'publication-backed-app',
        releaseVersion: 'release-source-1',
        sourceKind: 'publication',
        snapshot: rootRuntimeSnapshot,
        snapshotHash: runtimeRootHash,
        publicationId,
        publicationVersionId,
        sourceCompositionLock: simpleLock
    })

    const dependencyBaseLock = {
        sourceId: dependencySourceId,
        namespace: dependencyNamespace,
        owner: { kind: 'user' as const, id: externalUserId },
        sourceMetahubId: dependencyMetahubId,
        publicationId: dependencyPublicationId,
        publicationVersionId: dependencyPublicationVersionId,
        snapshotHash: dependencyHash,
        dependencies: []
    }
    const rootBaseLock = {
        sourceId,
        namespace: rootNamespace,
        owner: { kind: 'user' as const, id: externalUserId },
        sourceMetahubId,
        publicationId,
        publicationVersionId,
        snapshotHash: rootHash,
        dependencies: [
            {
                sourceId: dependencySourceId,
                namespace: dependencyBaseLock.namespace,
                sourceMetahubId: dependencyBaseLock.sourceMetahubId,
                publicationId: dependencyBaseLock.publicationId,
                publicationVersionId: dependencyBaseLock.publicationVersionId,
                snapshotHash: dependencyBaseLock.snapshotHash,
                required: true
            }
        ]
    }
    const richLock: Parameters<typeof createSuiteArchiveManifestDraft>[0]['applications'][number]['sourceCompositionLock'] = {
        schemaVersion: 1,
        orderPolicy: 'connector-publication-topological-order-v1',
        sources: [
            {
                ...dependencyBaseLock,
                origin: { kind: 'dependency' as const },
                accessState: 'available' as const,
                updatePolicy: 'pinned' as const
            },
            {
                ...rootBaseLock,
                origin: {
                    kind: 'connector' as const,
                    connectorId,
                    linkId,
                    connectorSortOrder: 0,
                    publicationSortOrder: 0
                },
                accessState: 'available' as const,
                updatePolicy: 'pinned' as const
            }
        ],
        defaultLayoutSourceLinkId: linkId
    }
    const metahubFiles: Parameters<typeof createSuiteArchiveManifestDraft>[0]['files'] = [
        {
            path: 'metahubs/000001/snapshot.json',
            kind: 'metahub-snapshot',
            mediaType: 'application/json',
            sourceId: sourceId,
            revision: publicationVersionId,
            ownerId: sourceMetahubId,
            references: [dependencyPublicationId],
            bytes: encode(
                JSON.stringify(
                    createSuiteArchiveMetahubSnapshotFile(archivedRootSnapshot, archivedRootRestoreSnapshot, {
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
                    })
                )
            )
        },
        {
            path: 'metahubs/000002/snapshot.json',
            kind: 'metahub-snapshot',
            mediaType: 'application/json',
            sourceId: dependencySourceId,
            revision: dependencyPublicationVersionId,
            ownerId: dependencyMetahubId,
            references: [],
            bytes: encode(JSON.stringify(dependencySnapshot))
        }
    ]
    const releaseBytes = encode(JSON.stringify(releaseBundle))
    const draft = createSuiteArchiveManifestDraft({
        archiveVersion: 1,
        generatedAt: '2026-12-06T10:00:00.000Z',
        platformContractAbiVersion: 3,
        productArtifacts: options.productArtifacts ?? [],
        packages: options.packages ?? [],
        sourceLocks: [],
        applications: [
            {
                sourceApplicationId: applicationId,
                applicationKey: releaseBundle.applicationKey,
                sourceKind: 'publication',
                sourceCompositionLock: richLock
            }
        ],
        metahubs: [rootBaseLock, dependencyBaseLock],
        metahubRootSourceIds: [sourceId],
        dataCategories: [
            { category: 'metahub-publications', state: 'present', itemCount: 2 },
            { category: 'applications', state: 'present', itemCount: 1 },
            { category: 'application-records', state: 'not-exported', itemCount: 0 },
            { category: 'workspace-records', state: 'not-exported', itemCount: 0 },
            { category: 'assets', state: 'not-exported', itemCount: 0 },
            { category: 'authored-content', state: 'not-exported', itemCount: 0 },
            { category: 'identity-and-permissions', state: 'not-exported', itemCount: 0 },
            { category: 'credentials-and-secrets', state: 'not-exported', itemCount: 0 }
        ],
        files: [
            {
                path: 'applications/000001/release.json',
                kind: 'application-release',
                mediaType: 'application/json',
                sourceId: applicationId,
                revision: releaseBundle.releaseVersion,
                ownerId: applicationId,
                references: [publicationId, dependencyPublicationId].sort(),
                bytes: releaseBytes
            },
            ...metahubFiles
        ]
    })
    return (await writeSuiteArchiveZip(draft.manifest, draft.files)).archive
}

const createTrustedMmoommArchiveHost = (mutateUntrustedSnapshotData = false) => {
    const packageLock = {
        name: trustedProductPackageName,
        version: trustedProductVersion,
        integrity: trustedProductPackageIntegrity
    }
    const productLock = {
        productId: trustedProductId,
        revision: trustedProductRevision,
        adapterSha256: trustedProductAdapterSha256,
        browserUiSha256: null,
        contractAbiVersion: 3
    }
    const packageRow = {
        package_name: trustedProductPackageName,
        version: trustedProductVersion,
        source: {
            kind: 'git',
            upstreamPackageName: trustedProductPackageName,
            upstreamVersion: trustedProductVersion,
            repositoryUrl: trustedProductRepositoryUrl,
            productId: trustedProductId,
            revision: trustedProductRevision,
            integrity: trustedProductAdapterSha256,
            protocolVersion: 7,
            schemaFingerprint: 'mmoomm-schema-v1'
        }
    }
    const provenance: ProductRuntimeAdapterProvenanceAttestation = {
        sourceKind: 'git',
        sourceRevision: trustedProductRevision,
        sourceRepositoryUrl: trustedProductRepositoryUrl,
        packageName: trustedProductPackageName,
        packageVersion: trustedProductVersion,
        packageIntegritySha256: trustedProductAdapterSha256,
        adapterArtifactSha256: null
    }
    const adapter = {
        manifest: {
            productId: trustedProductId,
            productVersion: trustedProductVersion,
            protocolVersion: 7,
            schemaFingerprint: 'mmoomm-schema-v1',
            suiteArchiveSources: [{ namespace: 'metahub.application' }]
        },
        prepareSuiteArchiveMetahubSnapshot: (snapshot: Readonly<Record<string, unknown>>) => {
            const modules = Array.isArray(snapshot.modules) ? snapshot.modules : []
            const projects = snapshot.playcanvasProjects
            if (modules.length === 0 && projects === undefined) return undefined
            if (mutateUntrustedSnapshotData) (snapshot as Record<string, unknown>).entities = { modifiedByAdapter: true }
            const module = modules[0] as Record<string, unknown> | undefined
            if (
                typeof module?.sourceCode !== 'string' ||
                createHash('sha256').update(module.sourceCode).digest('hex') !== trustedModuleSourceSha256
            ) {
                throw new Error('TRUSTED_MODULE_SOURCE_MISMATCH')
            }
            const hasRuntimePolicy = snapshot.runtimePolicy !== undefined
            if (hasRuntimePolicy && JSON.stringify(snapshot.runtimePolicy) !== JSON.stringify({ workspaceMode: 'optional' })) {
                throw new Error('TRUSTED_RUNTIME_POLICY_MISMATCH')
            }
            const preparedModules = modules.map((value) => {
                const { serverBundle: _serverBundle, clientBundle: _clientBundle, ...sourceModule } = value as Record<string, unknown>
                return sourceModule
            })
            const preparedProjects = projects && typeof projects === 'object' && !Array.isArray(projects) ? { ...projects } : projects
            if (preparedProjects && typeof preparedProjects === 'object' && !Array.isArray(preparedProjects)) {
                delete (preparedProjects as Record<string, unknown>).generatedArtifacts
                delete (preparedProjects as Record<string, unknown>).runtimeManifests
            }
            const sanitized: Record<string, unknown> = { ...snapshot, modules: preparedModules, playcanvasProjects: preparedProjects }
            delete sanitized.playcanvasRuntimeManifests
            return {
                snapshot: sanitized,
                trustedRootSections: [
                    'modules',
                    'playcanvasProjects',
                    'playcanvasRuntimeManifests',
                    ...(hasRuntimePolicy ? ['runtimePolicy'] : [])
                ],
                trustedContentPaths: [['modules', 0, 'sourceCode']]
            }
        }
    }
    const registry = {
        list: () => [adapter],
        resolveBrowserUiArtifact: () => {
            throw new Error('No browser UI artifact is configured')
        },
        resolveVerifiedArtifactProvenance: () => provenance
    } as unknown as ProductRuntimeAdapterRegistry
    const executor = { query: jest.fn(async () => [packageRow]) }
    return { packageLock, productLock, registry, executor }
}

describe('suite archive import service', () => {
    it('discovers an archive inventory without a caller-supplied application identity', async () => {
        const analysis = await analyzeSuiteArchiveForImport(await buildArchive())

        expect(analysis.selectedApplication.sourceApplicationId).toBe(applicationId)
        expect(analysis.operationSourceApplicationId).toBe(applicationId)
        expect(analysis.selectedFileCount).toBe(1)
    })

    it('accepts a verified schema-only archive with no product or package dependencies', async () => {
        const analysis = await analyzeSuiteArchiveForImport(await buildArchive(), applicationId)

        expect(analysis.applicationCount).toBe(1)
        expect(analysis.metahubCount).toBe(0)
        expect(analysis.selectedApplication.sourceKind).toBe('application')
        expect(analysis.archiveSha256).toMatch(/^[a-f0-9]{64}$/u)
        expect(analysis.blockers).toEqual([])
    })

    it('rejects unbounded or structured localized layout metadata in an application archive', async () => {
        const layout = (name?: Record<string, unknown>, description?: Record<string, unknown>) => ({
            id: '019ccefc-2f7b-7b36-82f4-85cdb1312298',
            templateKey: 'messenger-app',
            scopeKind: 'global',
            scopeEntityId: null,
            ...(name !== undefined ? { name } : {}),
            ...(description !== undefined ? { description } : {}),
            config: {},
            sourceKind: 'application',
            sourceLayoutId: null,
            compositionMode: 'independent',
            baseLayoutId: null,
            isActive: true,
            isDefault: true,
            sortOrder: 0,
            widgets: []
        })
        const invalidLayouts = [
            layout({ en: { apiKey: 'untrusted' } }),
            layout({ en: 'Messenger' }, { ru: { privateKey: 'untrusted' } }),
            layout({ en: 'Messenger' }, { en: 'x'.repeat(4_097) }),
            layout({ en: 'Unsafe\u0001 label' })
        ]

        const validArchive = await buildArchive(undefined, (releaseJson) => {
            const bundle = JSON.parse(releaseJson) as Record<string, unknown>
            bundle.applicationLayoutState = {
                layouts: [layout({ en: 'Messenger', ru: 'Мессенджер' }, { en: 'Conversations', ru: 'Беседы' })]
            }
            return JSON.stringify(bundle)
        })
        const validAnalysis = await analyzeSuiteArchiveForImport(validArchive, applicationId)
        expect(validAnalysis.blockers).toEqual([])

        const unnamedArchive = await buildArchive(undefined, (releaseJson) => {
            const bundle = JSON.parse(releaseJson) as Record<string, unknown>
            bundle.applicationLayoutState = { layouts: [layout()] }
            return JSON.stringify(bundle)
        })
        const unnamedAnalysis = await analyzeSuiteArchiveForImport(unnamedArchive, applicationId)
        expect(unnamedAnalysis.blockers).toEqual([])

        for (const invalidLayout of invalidLayouts) {
            const archive = await buildArchive(undefined, (releaseJson) => {
                const bundle = JSON.parse(releaseJson) as Record<string, unknown>
                bundle.applicationLayoutState = { layouts: [invalidLayout] }
                return JSON.stringify(bundle)
            })

            await expect(analyzeSuiteArchiveForImport(archive, applicationId)).rejects.toMatchObject({
                code: 'INVALID_APPLICATION_LAYOUT_ARCHIVE_STATE'
            })
        }
    })

    it('validates a transitive publication source graph and snapshot bytes before host restoration is available', async () => {
        const analysis = await analyzeSuiteArchiveForImport(await buildPublicationArchive(), applicationId)
        const blockerCodes = analysis.blockers.map(({ code }) => code)

        expect(analysis.metahubCount).toBe(2)
        expect(analysis.metahubs.find(({ sourceLock }) => sourceLock.sourceId === sourceId)?.sourceDisplayName).toMatchObject({
            locales: {
                en: { content: 'Flight Operations' },
                ru: { content: 'Управление полётом' }
            }
        })
        expect(analysis.selectedFileCount).toBe(3)
        expect(analysis.includedClasses).toEqual(['application-schema', 'publication-source-lock', 'metahub-publication-snapshots'])
        expect(blockerCodes).toEqual(
            expect.arrayContaining(['PUBLICATION_APPLICATION_IMPORT_UNSUPPORTED', 'METAHUB_IMPORT_HOST_SERVICE_UNAVAILABLE'])
        )
        expect(blockerCodes).not.toEqual(
            expect.arrayContaining([
                'APPLICATION_SOURCE_LOCK_MISMATCH',
                'APPLICATION_SOURCE_LOCK_PROJECTION_MISMATCH',
                'APPLICATION_SOURCE_LOCK_MISSING',
                'METAHUB_SNAPSHOT_SOURCE_GRAPH_INVALID',
                'METAHUB_SNAPSHOT_SOURCE_GRAPH_MISMATCH',
                'METAHUB_SNAPSHOT_HASH_MISMATCH',
                'METAHUB_SNAPSHOT_FILE_IDENTITY_MISMATCH',
                'METAHUB_SNAPSHOT_FILE_INVENTORY_MISMATCH',
                'SOURCE_DEPENDENCY_CLOSURE_INCOMPLETE'
            ])
        )
    })

    it('provides the validated source snapshots to an available metahub restore host without claiming publisher authenticity', async () => {
        const analysis = await analyzeSuiteArchiveForImport(await buildPublicationArchive(), applicationId, {
            metahubRestoreHostAvailable: true
        })
        const blockerCodes = analysis.blockers.map(({ code }) => code)

        expect(analysis.metahubs).toHaveLength(2)
        expect(
            analysis.metahubs.every(
                ({ sourceLock, snapshot }) => typeof sourceLock.sourceId === 'string' && typeof snapshot.metahubId === 'string'
            )
        ).toBe(true)
        expect(blockerCodes).not.toEqual(
            expect.arrayContaining([
                'PUBLICATION_APPLICATION_IMPORT_UNSUPPORTED',
                'METAHUB_IMPORT_HOST_SERVICE_UNAVAILABLE',
                'METAHUB_SOURCE_PROVENANCE_UNVERIFIED'
            ])
        )
    })

    it('prepares a sanitized restore snapshot only after the installed product source lock is verified', async () => {
        const host = createTrustedMmoommArchiveHost()
        const rootSnapshotFields = {
            runtimePolicy: { workspaceMode: 'optional' },
            packages: [
                {
                    packageName: trustedProductPackageName,
                    version: trustedProductVersion,
                    source: {
                        upstreamPackageName: trustedProductPackageName,
                        upstreamVersion: trustedProductVersion,
                        integrity: trustedProductPackageIntegrity
                    }
                }
            ],
            modules: [{ sourceCode: trustedModuleSource, serverBundle: 'compiled-server', clientBundle: 'compiled-client' }]
        }
        const rootRestoreSnapshotFields = {
            playcanvasProjects: {
                schemaVersion: 1,
                projects: [],
                scenes: [],
                assets: [{ metadata: { editorDocument: { source: false } } }],
                scriptAssets: [],
                sceneScriptBindings: [],
                generatedArtifacts: [{ sourceCode: 'derived artifact' }],
                runtimeManifests: [{ dataUrl: 'data:application/javascript;base64,Y29tcGlsZWQ=' }]
            },
            playcanvasRuntimeManifests: [{ productId: trustedProductId, dataUrl: 'data:application/javascript;base64,Y29tcGlsZWQ=' }]
        }
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields,
                rootRestoreSnapshotFields,
                mutateRootRestoreSnapshot: (snapshot) => ({
                    ...snapshot,
                    modules: (snapshot.modules as Array<Record<string, unknown>>).map(
                        ({ serverBundle: _serverBundle, clientBundle: _clientBundle, ...module }) => module
                    )
                }),
                productArtifacts: [host.productLock],
                packages: [host.packageLock]
            }),
            applicationId,
            {
                executor: host.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
                productRuntimeAdapterRegistry: host.registry,
                metahubRestoreHostAvailable: true
            }
        )
        const original = analysis.metahubs.find(({ sourceLock }) => sourceLock.sourceId === sourceId)

        expect(analysis.blockers).toEqual([])
        expect(original?.snapshot.modules).toEqual(rootSnapshotFields.modules)
        expect((original?.restoreSnapshot?.modules as Array<Record<string, unknown>>)[0]).toEqual({ sourceCode: trustedModuleSource })
        expect(original?.restoreSnapshot?.runtimePolicy).toEqual({ workspaceMode: 'optional' })
        expect(original?.restoreSnapshot?.playcanvasRuntimeManifests).toBeUndefined()
        expect((original?.restoreSnapshot?.playcanvasProjects as Record<string, unknown>).generatedArtifacts).toBeUndefined()

        const rejected = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    ...rootSnapshotFields,
                    modules: [{ sourceCode: 'export const untrusted = true;', serverBundle: 'compiled-server' }]
                },
                rootRestoreSnapshotFields,
                productArtifacts: [host.productLock],
                packages: [host.packageLock]
            }),
            applicationId,
            {
                executor: host.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
                productRuntimeAdapterRegistry: host.registry,
                metahubRestoreHostAvailable: true
            }
        )

        expect(rejected.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['PRODUCT_METAHUB_SNAPSHOT_ATTESTATION_FAILED', 'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED'])
        )
        expect(rejected.metahubs.find(({ sourceLock }) => sourceLock.sourceId === sourceId)?.restoreSnapshot).toBeUndefined()

        const policyRejected = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: { ...rootSnapshotFields, runtimePolicy: { workspaceMode: 'required' } },
                rootRestoreSnapshotFields,
                productArtifacts: [host.productLock],
                packages: [host.packageLock]
            }),
            applicationId,
            {
                executor: host.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
                productRuntimeAdapterRegistry: host.registry,
                metahubRestoreHostAvailable: true
            }
        )
        expect(policyRejected.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['PRODUCT_METAHUB_SNAPSHOT_ATTESTATION_FAILED', 'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED'])
        )

        const mutatingHost = createTrustedMmoommArchiveHost(true)
        const mutationRejected = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields,
                rootRestoreSnapshotFields,
                productArtifacts: [mutatingHost.productLock],
                packages: [mutatingHost.packageLock]
            }),
            applicationId,
            {
                executor: mutatingHost.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
                productRuntimeAdapterRegistry: mutatingHost.registry,
                metahubRestoreHostAvailable: true
            }
        )
        expect(mutationRejected.blockers.map(({ code }) => code)).toContain('PRODUCT_METAHUB_SNAPSHOT_ATTESTATION_FAILED')
        expect(mutationRejected.metahubs.find(({ sourceLock }) => sourceLock.sourceId === sourceId)?.snapshot.entities).toEqual({})
    })

    it('requires an adapter-bound product source and a successful authoring preparation', async () => {
        const host = createTrustedMmoommArchiveHost()
        const hostOptions = {
            executor: host.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
            productRuntimeAdapterRegistry: host.registry,
            metahubRestoreHostAvailable: true
        }
        const trustedArchiveOptions = {
            productArtifacts: [host.productLock],
            packages: [host.packageLock]
        }

        const mismatched = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({ ...trustedArchiveOptions, rootNamespace: 'metahub.foreign' }),
            applicationId,
            hostOptions
        )
        expect(mismatched.blockers.map(({ code }) => code)).toContain('PRODUCT_ARCHIVE_SOURCE_BINDING_MISMATCH')

        await expect(
            buildPublicationArchive({
                ...trustedArchiveOptions,
                dependencyNamespace: 'metahub.application'
            })
        ).rejects.toThrow('strict validation')

        const missingAuthoring = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive(trustedArchiveOptions),
            applicationId,
            hostOptions
        )
        expect(missingAuthoring.blockers.map(({ code }) => code)).toContain('PRODUCT_METAHUB_SNAPSHOT_ATTESTATION_FAILED')
    })

    it('continues scanning untrusted metadata inside product-attested PlayCanvas sections', async () => {
        const host = createTrustedMmoommArchiveHost()
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    modules: [{ sourceCode: trustedModuleSource }],
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [],
                        scenes: [],
                        assets: [
                            {
                                metadata: {
                                    wasm: 'untrusted binary metadata',
                                    editorDocument: { source: 'data:application/javascript;base64,Y29tcGlsZWQ=' }
                                }
                            }
                        ],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: []
                    }
                },
                productArtifacts: [host.productLock],
                packages: [host.packageLock]
            }),
            applicationId,
            {
                executor: host.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
                productRuntimeAdapterRegistry: host.registry,
                metahubRestoreHostAvailable: true
            }
        )

        expect(analysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['ARCHIVED_BINARY_CONTENT_UNSUPPORTED', 'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED'])
        )
    })

    it('accepts only the attested product ID inside trusted PlayCanvas metadata', async () => {
        const host = createTrustedMmoommArchiveHost()
        const buildTrustedMetadataArchive = (productId: string) =>
            buildPublicationArchive({
                rootSnapshotFields: {
                    modules: [{ sourceCode: trustedModuleSource }],
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [{ metadata: { productId } }],
                        scenes: [],
                        assets: [],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: []
                    }
                },
                productArtifacts: [host.productLock],
                packages: [host.packageLock]
            })
        const hostOptions = {
            executor: host.executor as unknown as Parameters<typeof analyzeSuiteArchiveForImport>[2]['executor'],
            productRuntimeAdapterRegistry: host.registry,
            metahubRestoreHostAvailable: true
        }

        const trusted = await analyzeSuiteArchiveForImport(await buildTrustedMetadataArchive(trustedProductId), applicationId, hostOptions)
        expect(trusted.blockers).toEqual([])

        const foreign = await analyzeSuiteArchiveForImport(await buildTrustedMetadataArchive('foreign-product'), applicationId, hostOptions)
        expect(foreign.blockers.map(({ code }) => code)).toContain('ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED')
    })

    it('accepts defaultLayoutId in a published application snapshot', async () => {
        const defaultLayoutId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                layouts: [
                    {
                        id: defaultLayoutId,
                        templateKey: 'dashboard',
                        name: { en: 'Default layout' },
                        config: {},
                        isDefault: true,
                        isActive: true,
                        sortOrder: 0,
                        compositionMode: 'independent',
                        baseLayoutId: null
                    }
                ],
                layoutZoneWidgets: [],
                scopedLayouts: [],
                layoutWidgetOverrides: [],
                settings: [],
                defaultLayoutId
            }),
            applicationId
        )

        expect(analysis.blockers.map(({ code }) => code)).not.toContain('UNSUPPORTED_APPLICATION_SNAPSHOT_SECTION')
        expect(analysis.blockers).toEqual([])
    })

    it('accepts schema capability and lifecycle metadata while still scanning their nested values', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                settings: [
                    {
                        capabilities: {
                            actions: { create: true },
                            modules: { inventory: true }
                        },
                        lifecycleContract: {
                            archive: { enabled: true }
                        }
                    }
                ]
            }),
            applicationId
        )

        expect(analysis.blockers).toEqual([])

        const maliciousAnalysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                settings: [
                    {
                        capabilities: {
                            actions: { script: 'console.log("blocked")' }
                        },
                        lifecycleContract: {
                            archive: { base64: 'AA==' }
                        }
                    }
                ]
            }),
            applicationId
        )

        expect(maliciousAnalysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED', 'ARCHIVED_BINARY_CONTENT_UNSUPPORTED'])
        )
    })

    it('accepts domain Code fields in root elements while still scanning nested unsafe content', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                elements: {
                    '019ccefc-2f7b-7b36-82f4-85cdb1312292': [{ data: { Code: 'ORE' } }, { data: { Code: 'GATE-SOL-FRONTIER' } }]
                }
            }),
            applicationId
        )

        expect(analysis.blockers).toEqual([])

        const maliciousAnalysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                elements: {
                    '019ccefc-2f7b-7b36-82f4-85cdb1312292': [
                        {
                            data: {
                                Code: {
                                    label: 'ORE',
                                    script: 'console.log("blocked")',
                                    payload: 'data:application/octet-stream;base64,AA=='
                                }
                            }
                        }
                    ]
                }
            }),
            applicationId
        )

        expect(maliciousAnalysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED', 'ARCHIVED_BINARY_CONTENT_UNSUPPORTED'])
        )
    })

    it('accepts inert PlayCanvas project metadata for restore through the trusted metahub host', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [],
                        scenes: [],
                        assets: [],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: [],
                        runtimeManifests: []
                    }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )

        expect(analysis.blockers.map(({ code }) => code)).not.toEqual(
            expect.arrayContaining([
                'PRODUCT_SNAPSHOT_IMPORT_UNSUPPORTED',
                'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED',
                'ARCHIVED_BINARY_CONTENT_UNSUPPORTED'
            ])
        )
        expect(analysis.blockers).toEqual([])
    })

    it('accepts only the canonical root metahub runtime policy while rejecting foreign runtime policy shapes', async () => {
        const accepted = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    runtimePolicy: { workspaceMode: 'optional' }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )

        expect(accepted.blockers).toEqual([])

        const nested = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    settings: [{ runtimePolicy: { workspaceMode: 'optional' } }]
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )
        expect(nested.blockers.map(({ code }) => code)).toContain('ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED')

        const malformed = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    runtimePolicy: {
                        workspaceMode: 'optional',
                        script: 'console.log("blocked")'
                    }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )
        expect(malformed.blockers.map(({ code }) => code)).toContain('ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED')
    })

    it('accepts bounded, hash-verified JSON scene files while scanning their decoded content', async () => {
        const projectId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
        const sceneId = '019ccefc-2f7b-7b36-82f4-85cdb1312293'
        const scenePayload = { entities: { root: { children: [] } } }
        const sceneBytes = encode(JSON.stringify(scenePayload))
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [{ id: projectId }],
                        scenes: [
                            {
                                id: sceneId,
                                projectId,
                                payload: scenePayload,
                                payloadFile: {
                                    provider: 'local',
                                    root: 'playcanvas-projects',
                                    path: `playcanvas-projects/${projectId}/scenes/main.json`,
                                    hash: createHash('sha256').update(sceneBytes).digest('hex'),
                                    size: sceneBytes.byteLength,
                                    mime: 'application/json',
                                    snapshotContentBase64: Buffer.from(sceneBytes).toString('base64')
                                }
                            }
                        ],
                        assets: [],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: []
                    }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )

        expect(analysis.blockers).toEqual([])
    })

    it('rejects PlayCanvas sections in an application release snapshot because they restore from the metahub snapshot', async () => {
        const projectId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                playcanvasProjects: {
                    schemaVersion: 1,
                    projects: [{ id: projectId }],
                    scenes: [],
                    assets: [],
                    scriptAssets: [],
                    sceneScriptBindings: [],
                    generatedArtifacts: [],
                    runtimeManifests: []
                },
                playcanvasRuntimeManifests: [
                    {
                        schemaVersion: '1',
                        projectId,
                        checksum: 'd'.repeat(64),
                        metadata: {
                            productId: 'universo-mmoomm',
                            productVersion: '0.1.0',
                            schemaFingerprint: 'mmoomm:schema-v1'
                        }
                    }
                ]
            }),
            applicationId
        )

        expect(analysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining([
                'PRODUCT_SNAPSHOT_IMPORT_UNSUPPORTED',
                'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED',
                'ARCHIVED_BINARY_CONTENT_UNSUPPORTED',
                'UNSUPPORTED_APPLICATION_SNAPSHOT_SECTION'
            ])
        )
    })

    it('rejects executable source and inline file bytes inside PlayCanvas project metadata', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootSnapshotFields: {
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [],
                        scenes: [{ payload: { sourceCode: 'globalThis.compromised = true' } }],
                        assets: [],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: [],
                        sourceFiles: [{ file: { snapshotContentBase64: 'Y29kZQ==' } }]
                    }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )

        expect(analysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED', 'ARCHIVED_BINARY_CONTENT_UNSUPPORTED'])
        )
    })

    it('scans untrusted authoring carried only by the restore snapshot', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootRestoreSnapshotFields: {
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [],
                        scenes: [{ payload: { sourceCode: 'globalThis.untrusted = true' } }],
                        assets: [],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: [],
                        sourceFiles: [{ file: { snapshotContentBase64: 'Y29kZQ==' } }]
                    }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )

        expect(analysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED', 'ARCHIVED_BINARY_CONTENT_UNSUPPORTED'])
        )
    })

    it('blocks remote PlayCanvas restore file references during archive analysis', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootRestoreSnapshotFields: {
                    playcanvasProjects: {
                        schemaVersion: 1,
                        projects: [],
                        scenes: [],
                        assets: [
                            {
                                file: {
                                    provider: 's3',
                                    root: 'playcanvas-projects',
                                    path: 'playcanvas-projects/019ccefc-2f7b-7b36-82f4-85cdb1312292/assets/mesh.json',
                                    hash: 'a'.repeat(64),
                                    size: 16,
                                    mime: 'application/json'
                                }
                            }
                        ],
                        scriptAssets: [],
                        sceneScriptBindings: [],
                        generatedArtifacts: [],
                        sourceFiles: []
                    }
                }
            }),
            applicationId,
            { metahubRestoreHostAvailable: true }
        )

        expect(analysis.blockers.map(({ code }) => code)).toContain('ARCHIVED_BINARY_CONTENT_UNSUPPORTED')
        expect(analysis.metahubs[0]?.restoreSnapshot).toBeUndefined()
    })

    it('blocks a metahub snapshot whose embedded dependency graph disagrees with the archive lock', async () => {
        const archive = await buildPublicationArchive({
            mutateRootSnapshot: (snapshot) => {
                const sourceGraph = snapshot.sourceGraph as Record<string, unknown>
                return {
                    ...snapshot,
                    sourceGraph: { ...sourceGraph, namespace: 'metahub.tampered' }
                }
            }
        })
        const analysis = await analyzeSuiteArchiveForImport(archive, applicationId)

        expect(analysis.blockers.map(({ code }) => code)).toContain('METAHUB_SNAPSHOT_SOURCE_GRAPH_MISMATCH')
    })

    it('blocks metahub snapshot bytes that no longer match the exact source hash', async () => {
        const archive = await buildPublicationArchive({
            mutateRootSnapshot: (snapshot) => ({ ...snapshot, version: 2 })
        })
        const analysis = await analyzeSuiteArchiveForImport(archive, applicationId)

        expect(analysis.blockers.map(({ code }) => code)).toContain('METAHUB_SNAPSHOT_HASH_MISMATCH')
    })

    it('blocks restore snapshots that change publication-backed content even when the archive file hashes are valid', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildPublicationArchive({
                rootRestoreSnapshotFields: { ordinaryConfig: { enabled: true } },
                mutateRootRestoreSnapshot: (snapshot) => ({ ...snapshot, ordinaryConfig: { enabled: false } })
            }),
            applicationId
        )

        expect(analysis.blockers.map(({ code }) => code)).toContain('METAHUB_RESTORE_SNAPSHOT_PUBLICATION_CONTENT_MISMATCH')
        expect(analysis.metahubs.find(({ sourceLock }) => sourceLock.sourceId === sourceId)?.restoreSnapshot).toBeUndefined()
    })

    it('does not treat an empty product lock as compatible when a PlayCanvas product marker is present', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive({
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {},
                playcanvasRuntimeManifests: [{ productId: 'universo-mmoomm' }]
            }),
            applicationId
        )

        expect(analysis.blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['PRODUCT_SNAPSHOT_IMPORT_UNSUPPORTED', 'ARCHIVED_EXECUTABLE_CONTENT_UNSUPPORTED'])
        )
    })

    it('rejects duplicate JSON object keys in an application release bundle', async () => {
        const archive = await buildArchive(undefined, (releaseJson) =>
            releaseJson.replace(
                '"applicationKey":"portable-schema-only-app"',
                '"applicationKey":"ambiguous","applicationKey":"portable-schema-only-app"'
            )
        )

        await expect(analyzeSuiteArchiveForImport(archive, applicationId)).rejects.toMatchObject({
            code: 'DUPLICATE_RELEASE_BUNDLE_KEY'
        })
    })

    it('rejects duplicate JSON object keys in the manifest before using its parsed object', async () => {
        const original = await buildArchive()
        const parsed = await readSuiteArchiveZip(original, (value) => suiteArchiveManifestSchema.parse(value))
        const zipWriter = new ZipWriter(new Uint8ArrayWriter())
        const compressedSizes = new Map<string, number>()

        for (const [path, bytes] of parsed.files) {
            const metadata = await zipWriter.add(path, new Uint8ArrayReader(bytes), { level: 0 })
            compressedSizes.set(path, metadata.compressedSize)
        }
        const manifestForRepack = {
            ...parsed.manifest,
            files: parsed.manifest.files.map((file) => ({ ...file, compressedSize: compressedSizes.get(file.path)! }))
        }
        const manifestText = JSON.stringify({
            ...manifestForRepack,
            totalCompressedBytes: manifestForRepack.files.reduce((total, file) => total + file.compressedSize, 0)
        })
        const duplicateManifestText = manifestText.replace('"archiveVersion":1', '"archiveVersion":1,"archiveVersion":1')
        await zipWriter.add('manifest.json', new Uint8ArrayReader(new TextEncoder().encode(duplicateManifestText)), { level: 0 })
        const archive = await zipWriter.close()

        await expect(analyzeSuiteArchiveForImport(archive, applicationId)).rejects.toMatchObject({
            code: 'DUPLICATE_SUITE_ARCHIVE_MANIFEST_KEY'
        })
    })

    it('rejects dependency projections that omit an exact dependency from an app source lock', () => {
        const dependency = {
            sourceId: dependencySourceId,
            namespace: 'shared-world',
            owner: { kind: 'platform', id: ownerId },
            sourceMetahubId: dependencyMetahubId,
            publicationId: dependencyPublicationId,
            publicationVersionId: dependencyPublicationVersionId,
            snapshotHash: 'b'.repeat(64),
            dependencies: [],
            origin: { kind: 'dependency' },
            accessState: 'available',
            updatePolicy: 'pinned'
        }
        const source = {
            sourceId,
            namespace: 'mmoomm',
            owner: { kind: 'platform', id: ownerId },
            sourceMetahubId,
            publicationId,
            publicationVersionId,
            snapshotHash: 'a'.repeat(64),
            dependencies: [
                {
                    sourceId: dependencySourceId,
                    namespace: dependency.namespace,
                    sourceMetahubId: dependency.sourceMetahubId,
                    publicationId: dependency.publicationId,
                    publicationVersionId: dependency.publicationVersionId,
                    snapshotHash: dependency.snapshotHash,
                    required: true
                }
            ],
            origin: { kind: 'connector', connectorId, linkId, connectorSortOrder: 0, publicationSortOrder: 0 },
            accessState: 'available',
            updatePolicy: 'pinned'
        }
        const blockers = validateSuiteArchiveSourceGraphProjection({
            applications: [{ sourceKind: 'publication', sourceCompositionLock: { sources: [source, dependency] } }],
            metahubRootSourceIds: [sourceId],
            metahubs: [
                { ...source, dependencies: [] },
                { ...dependency, origin: undefined, accessState: undefined, updatePolicy: undefined }
            ]
        })

        expect(blockers.map(({ code }) => code)).toContain('APPLICATION_SOURCE_LOCK_MISMATCH')
    })

    it('deduplicates the same exact transitive source graph shared by multiple applications', () => {
        const dependency = {
            sourceId: dependencySourceId,
            namespace: 'shared-world',
            owner: { kind: 'platform', id: ownerId },
            sourceMetahubId: dependencyMetahubId,
            publicationId: dependencyPublicationId,
            publicationVersionId: dependencyPublicationVersionId,
            snapshotHash: 'b'.repeat(64),
            dependencies: []
        }
        const root = {
            sourceId,
            namespace: 'mmoomm',
            owner: { kind: 'platform', id: ownerId },
            sourceMetahubId,
            publicationId,
            publicationVersionId,
            snapshotHash: 'a'.repeat(64),
            dependencies: [
                {
                    sourceId: dependencySourceId,
                    namespace: dependency.namespace,
                    sourceMetahubId: dependency.sourceMetahubId,
                    publicationId: dependency.publicationId,
                    publicationVersionId: dependency.publicationVersionId,
                    snapshotHash: dependency.snapshotHash,
                    required: true
                }
            ],
            origin: { kind: 'connector', connectorId, linkId, connectorSortOrder: 0, publicationSortOrder: 0 },
            accessState: 'available',
            updatePolicy: 'pinned'
        }
        const lock = {
            sources: [root, { ...dependency, origin: { kind: 'dependency' }, accessState: 'available', updatePolicy: 'pinned' }]
        }
        const blockers = validateSuiteArchiveSourceGraphProjection({
            applications: [
                { sourceKind: 'publication', sourceCompositionLock: lock },
                { sourceKind: 'publication', sourceCompositionLock: lock }
            ],
            metahubRootSourceIds: [sourceId],
            metahubs: [root, dependency]
        })

        expect(blockers).toEqual([])
    })

    it('blocks a selected empty unsupported category instead of interpreting it as an omitted category', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive(undefined, undefined, { assetCategoryState: 'present-empty' }),
            applicationId
        )

        expect(analysis.blockers.map(({ code }) => code)).toContain('UNSUPPORTED_DATA_CATEGORY')
    })

    it('rejects nested ZIP payloads before any import application can be selected', async () => {
        const analysisPromise = analyzeSuiteArchiveForImport(
            await buildArchive(undefined, undefined, {
                asset: {
                    path: 'assets/inner.zip',
                    mediaType: 'application/zip',
                    bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])
                }
            }),
            applicationId
        )

        await expect(analysisPromise).rejects.toMatchObject({ code: 'NESTED_ARCHIVE_UNSUPPORTED' })
    })

    it('detects nested archive signatures when path and media type disguise the ZIP payload', async () => {
        const analysisPromise = analyzeSuiteArchiveForImport(
            await buildArchive(undefined, undefined, {
                asset: {
                    path: 'assets/data.bin',
                    mediaType: 'application/octet-stream',
                    bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])
                }
            }),
            applicationId
        )

        await expect(analysisPromise).rejects.toMatchObject({ code: 'NESTED_ARCHIVE_UNSUPPORTED' })
    })

    it('returns every validated schema-only application for the atomic suite importer', async () => {
        const analysis = await analyzeSuiteArchiveForImport(
            await buildArchive(undefined, undefined, {
                additionalApplication: { id: secondApplicationId, key: 'second-schema-app' }
            }),
            applicationId
        )

        expect(analysis.applicationCount).toBe(2)
        expect(analysis.applications.map(({ sourceApplicationId }) => sourceApplicationId)).toEqual([applicationId, secondApplicationId])
        expect(analysis.applications.map(({ applicationKey }) => applicationKey)).toEqual(['portable-schema-only-app', 'second-schema-app'])
        expect(analysis.blockers).toEqual([])
    })

    it('blocks a source graph whose dependency is not present in the archive', () => {
        const root = {
            sourceId,
            namespace: 'mmoomm',
            owner: { kind: 'platform', id: ownerId },
            sourceMetahubId,
            publicationId,
            publicationVersionId,
            snapshotHash: 'a'.repeat(64),
            dependencies: [
                {
                    sourceId: dependencySourceId,
                    namespace: 'shared-world',
                    sourceMetahubId: dependencyMetahubId,
                    publicationId: dependencyPublicationId,
                    publicationVersionId: dependencyPublicationVersionId,
                    snapshotHash: 'b'.repeat(64),
                    required: true
                }
            ],
            origin: { kind: 'connector', connectorId, linkId, connectorSortOrder: 0, publicationSortOrder: 0 },
            accessState: 'available',
            updatePolicy: 'pinned'
        }
        const blockers = validateSuiteArchiveSourceGraphProjection({
            applications: [{ sourceKind: 'publication', sourceCompositionLock: { sources: [root] } }],
            metahubRootSourceIds: [sourceId],
            metahubs: [root]
        })

        expect(blockers.map(({ code }) => code)).toEqual(expect.arrayContaining(['SOURCE_DEPENDENCY_CLOSURE_INCOMPLETE']))
    })
})
