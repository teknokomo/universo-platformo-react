import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import type { ApplicationLayoutSnapshot } from '@universo-react/types'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import {
    SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
    SUITE_DATA_TRANSFER_PACKAGE_VERSION,
    suiteDataTransferPackageSchema,
    type SuiteDataTransferManifest,
    type SuiteDataTransferPackage
} from '@teknokomo/platformo-react-contracts/archive'

const mockResolveUserId = jest.fn()
const mockEnsureApplicationAccess = jest.fn()
const mockFindApplicationCopySource = jest.fn()
const mockUpdateApplicationSyncFields = jest.fn()
const mockStageSuiteArchiveImportTargets = jest.fn()
const mockActivateSuiteArchiveImportTargets = jest.fn()
const mockVerifySuiteArchiveImportActivation = jest.fn()
const mockPrepareSuiteArchiveMetahubRestore = jest.fn()
const mockCheckpointSuiteArchiveMetahubRestore = jest.fn()
const mockCompleteSuiteArchiveMetahubRestore = jest.fn()
const mockSyncApplicationSchemaFromSource = jest.fn()
const mockApplyRlsContext = jest.fn()
const mockWaitForRlsRequestTransactionCleanup = jest.fn(async (response: Response) => {
    if (response.writableFinished || response.destroyed) return
    await new Promise<void>((resolve) => {
        response.once('finish', resolve)
        response.once('close', resolve)
    })
})
const mockRestoreApplicationLayoutArchiveState = jest.fn()
const mockRequestExecutorQuery = jest.fn(async (_sql?: string, _parameters?: unknown[]) => [{ acquired: true }])
const mockRootTransactionQuery = jest.fn(async (_sql?: string, _parameters?: unknown[]) => [{ acquired: true }])

jest.mock('../../shared/runtimeHelpers', () => ({ resolveUserId: (...args: unknown[]) => mockResolveUserId(...args) }))
jest.mock('@universo-react/auth-backend', () => ({
    applyRlsContext: (...args: unknown[]) => mockApplyRlsContext(...args),
    waitForRlsRequestTransactionCleanup: (response: Response) => mockWaitForRlsRequestTransactionCleanup(response)
}))
jest.mock('../../routes/guards', () => ({ ensureApplicationAccess: (...args: unknown[]) => mockEnsureApplicationAccess(...args) }))
jest.mock('../../persistence/applicationsStore', () => ({
    findApplicationCopySource: (...args: unknown[]) => mockFindApplicationCopySource(...args),
    updateApplicationSyncFields: (...args: unknown[]) => mockUpdateApplicationSyncFields(...args)
}))
jest.mock('../../persistence/suiteArchiveImportStore', () => ({
    stageSuiteArchiveImportTargets: (...args: unknown[]) => mockStageSuiteArchiveImportTargets(...args),
    activateSuiteArchiveImportTargets: (...args: unknown[]) => mockActivateSuiteArchiveImportTargets(...args),
    verifySuiteArchiveImportActivation: (...args: unknown[]) => mockVerifySuiteArchiveImportActivation(...args),
    prepareSuiteArchiveMetahubRestore: (...args: unknown[]) => mockPrepareSuiteArchiveMetahubRestore(...args),
    checkpointSuiteArchiveMetahubRestore: (...args: unknown[]) => mockCheckpointSuiteArchiveMetahubRestore(...args),
    completeSuiteArchiveMetahubRestore: (...args: unknown[]) => mockCompleteSuiteArchiveMetahubRestore(...args)
}))
jest.mock('../../routes/sync/syncEngine', () => ({
    syncApplicationSchemaFromSource: (...args: unknown[]) => mockSyncApplicationSchemaFromSource(...args)
}))
jest.mock('../../persistence/applicationLayoutArchiveStateStore', () => ({
    restoreApplicationLayoutArchiveState: (...args: unknown[]) => mockRestoreApplicationLayoutArchiveState(...args)
}))

import { buildInstalledReleaseMetadataFromBundle, createApplicationReleaseBundle } from '../../services/applicationReleaseBundle'
import { createSuiteArchiveManifestDraft, type SuiteArchiveManifestDraftInput } from '../../services/suiteArchiveManifest'
import { writeSuiteArchiveZip } from '../../services/suiteArchiveZip'
import type { ApplicationSchemaSyncSource } from '../../routes/sync/syncTypes'
import { createSuiteArchiveImportController } from '../../controllers/suiteArchiveImportController'
import { analyzeSuiteArchiveForImport } from '../../services/suiteArchiveImportService'

const sourceApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const secondSourceApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312291'
const targetApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312272'
const newSuiteTargetId = '00000000-0000-7000-8000-000000000000'
const userId = '019ccefc-2f7b-7b36-82f4-85cdb1312283'
const executor = {
    query: mockRequestExecutorQuery,
    transaction: jest.fn(),
    isReleased: jest.fn(() => false)
} as unknown as DbExecutor
const stagedTransactionExecutor = {
    query: mockRootTransactionQuery,
    transaction: jest.fn(),
    isReleased: jest.fn(() => false)
} as unknown as DbExecutor
let rootTransactionCallCount = 0
let firstRootTransactionCompleted = false
const rootExecutor = {
    transaction: jest.fn(async <T>(work: (executor: DbExecutor) => Promise<T>) => {
        const transactionIndex = rootTransactionCallCount++
        try {
            return await work(stagedTransactionExecutor)
        } finally {
            if (transactionIndex === 0) firstRootTransactionCompleted = true
        }
    })
} as unknown as DbExecutor
const getAdvisoryLockKeys = (): unknown[] =>
    mockRootTransactionQuery.mock.calls.flatMap(([sql, parameters]) =>
        sql?.includes('pg_try_advisory_xact_lock') ? [parameters?.[0]] : []
    )
const emptyApplicationSourceLock: SuiteArchiveManifestDraftInput['applications'][number]['sourceCompositionLock'] = {
    schemaVersion: 1,
    orderPolicy: 'connector-publication-topological-order-v1',
    sources: [],
    defaultLayoutSourceLinkId: null
}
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

const createArchive = async (
    includeSecondApplication = false,
    applicationLinks: NonNullable<SuiteArchiveManifestDraftInput['applicationLinks']> = [],
    firstApplicationLayoutState?: ApplicationLayoutSnapshot
): Promise<Uint8Array> => {
    const bundle = createApplicationReleaseBundle({
        applicationId: sourceApplicationId,
        applicationKey: 'schema-only-app',
        applicationSurface: firstApplicationLayoutState ? 'runtime' : 'configuration',
        applicationDisplayName: {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: 'Schema-only application',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-06T10:00:00.000Z',
                    updatedAt: '2026-12-06T10:00:00.000Z'
                },
                ru: {
                    content: 'Приложение только со схемой',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-06T10:00:00.000Z',
                    updatedAt: '2026-12-06T10:00:00.000Z'
                }
            }
        },
        releaseVersion: 'release-1',
        sourceKind: 'application',
        snapshot: {
            versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
            entities: {}
        },
        applicationLayoutState: firstApplicationLayoutState,
        generatedAt: '2026-12-06T10:00:00.000Z'
    })
    const bytes = new TextEncoder().encode(JSON.stringify(bundle))
    const applications: SuiteArchiveManifestDraftInput['applications'] = [
        {
            sourceApplicationId,
            applicationKey: bundle.applicationKey,
            sourceKind: 'application',
            sourceCompositionLock: emptyApplicationSourceLock
        }
    ]
    const files: SuiteArchiveManifestDraftInput['files'] = [
        {
            path: 'applications/000001/release.json',
            kind: 'application-release',
            mediaType: 'application/json',
            sourceId: sourceApplicationId,
            revision: bundle.releaseVersion,
            ownerId: sourceApplicationId,
            references: [],
            bytes
        }
    ]
    if (includeSecondApplication) {
        const secondBundle = createApplicationReleaseBundle({
            applicationId: secondSourceApplicationId,
            applicationKey: 'second-schema-app',
            releaseVersion: 'release-2',
            sourceKind: 'application',
            snapshot: {
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {}
            },
            generatedAt: '2026-12-06T10:00:00.000Z'
        })
        applications.push({
            sourceApplicationId: secondSourceApplicationId,
            applicationKey: secondBundle.applicationKey,
            sourceKind: 'application',
            sourceCompositionLock: emptyApplicationSourceLock
        })
        files.push({
            path: 'applications/000002/release.json',
            kind: 'application-release',
            mediaType: 'application/json',
            sourceId: secondSourceApplicationId,
            revision: secondBundle.releaseVersion,
            ownerId: secondSourceApplicationId,
            references: [],
            bytes: new TextEncoder().encode(JSON.stringify(secondBundle))
        })
    }
    const draft = createSuiteArchiveManifestDraft({
        archiveVersion: 1,
        generatedAt: '2026-12-06T10:00:00.000Z',
        platformContractAbiVersion: 3,
        productArtifacts: [],
        packages: [],
        sourceLocks: [],
        applications,
        applicationLinks,
        metahubs: [],
        metahubRootSourceIds: [],
        dataCategories: [
            { category: 'metahub-publications', state: 'present-empty', itemCount: 0 },
            { category: 'applications', state: 'present', itemCount: applications.length },
            { category: 'application-records', state: 'not-exported', itemCount: 0 },
            { category: 'workspace-records', state: 'not-exported', itemCount: 0 },
            { category: 'assets', state: 'not-exported', itemCount: 0 },
            { category: 'authored-content', state: 'not-exported', itemCount: 0 },
            { category: 'identity-and-permissions', state: 'not-exported', itemCount: 0 },
            { category: 'credentials-and-secrets', state: 'not-exported', itemCount: 0 }
        ],
        files
    })
    return (await writeSuiteArchiveZip(draft.manifest, draft.files)).archive
}

const createDataTransferArchive = async (configurationArchive: Uint8Array): Promise<Uint8Array> => {
    const configuration = await analyzeSuiteArchiveForImport(configurationArchive, sourceApplicationId, {
        executor,
        metahubRestoreHostAvailable: false
    })
    const selected = configuration.selectedApplication
    const sourceRelease = {
        releaseVersion: selected.bundle.releaseVersion,
        sourceKind: selected.sourceKind,
        snapshotHash: selected.syncSource.snapshotHash
    }
    const sourceSnapshot = {
        snapshotId: '019ccefc-2f7b-7b36-82f4-85cdb1312301',
        sourceSnapshotId: '019ccefc-2f7b-7b36-82f4-85cdb1312302',
        sourceSnapshotSha256: createHash('sha256').update('suite-data-source-snapshot').digest('hex'),
        consistency: 'immutable-source-revision' as const
    }
    const dataManifest: SuiteDataTransferManifest = {
        dataTransferVersion: 1,
        snapshot: {
            ...sourceSnapshot,
            sourceApplicationId,
            sourceRelease,
            capturedAt: '2026-12-19T00:00:00.000Z'
        },
        datasets: [],
        files: [],
        totals: { datasetCount: 0, fileCount: 0, recordCount: 0, byteCount: 0 }
    }
    const dataManifestBytes = new TextEncoder().encode(JSON.stringify(dataManifest))
    const archiveWriter = new ZipWriter(new Uint8ArrayWriter())
    const configurationMetadata = await archiveWriter.add(
        SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
        new Uint8ArrayReader(configurationArchive),
        { level: 0 }
    )
    const dataManifestPath = `data-manifests/${sourceApplicationId}.json`
    const dataManifestMetadata = await archiveWriter.add(dataManifestPath, new Uint8ArrayReader(dataManifestBytes), { level: 0 })
    const files: SuiteDataTransferPackage['files'] = [
        {
            path: SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
            kind: 'configuration-suite-archive-v1',
            size: configurationArchive.byteLength,
            compressedSize: configurationMetadata.compressedSize,
            sha256: createHash('sha256').update(configurationArchive).digest('hex')
        },
        {
            path: dataManifestPath,
            kind: 'data-transfer-manifest-v1',
            sourceApplicationId,
            size: dataManifestBytes.byteLength,
            compressedSize: dataManifestMetadata.compressedSize,
            sha256: createHash('sha256').update(dataManifestBytes).digest('hex')
        }
    ]
    const manifest = suiteDataTransferPackageSchema.parse({
        packageVersion: SUITE_DATA_TRANSFER_PACKAGE_VERSION,
        applications: [{ sourceApplicationId, manifestPath: dataManifestPath, sourceRelease, sourceSnapshot }],
        files,
        totals: {
            applicationCount: 1,
            fileCount: files.length,
            dataFileCount: 0,
            recordCount: 0,
            byteCount: files.reduce((total, file) => total + file.size, 0),
            compressedByteCount: files.reduce((total, file) => total + file.compressedSize, 0)
        }
    })
    await archiveWriter.add('manifest.json', new Uint8ArrayReader(new TextEncoder().encode(JSON.stringify(manifest))), { level: 0 })
    return archiveWriter.close()
}

const createResponse = (autoFinish = true) => {
    const response = new EventEmitter() as unknown as Response & { status: jest.Mock; json: jest.Mock }
    response.status = jest.fn()
    response.json = jest.fn(() => {
        Object.defineProperty(response, 'headersSent', { configurable: true, value: true })
        if (autoFinish) setImmediate(() => response.emit('finish'))
        return response
    })
    response.status.mockReturnValue(response)
    return response
}

describe('suite archive import controller', () => {
    const application = {
        id: targetApplicationId,
        schemaName: null,
        schemaStatus: 'draft',
        schemaError: null,
        schemaSnapshot: null,
        lastSyncedPublicationVersionId: null,
        installedReleaseMetadata: null,
        appStructureVersion: null,
        version: 1,
        updatedAt: new Date('2026-12-06T10:00:00.000Z')
    }

    beforeEach(() => {
        jest.clearAllMocks()
        mockFindApplicationCopySource.mockReset()
        mockUpdateApplicationSyncFields.mockReset()
        mockStageSuiteArchiveImportTargets.mockReset()
        mockActivateSuiteArchiveImportTargets.mockReset()
        mockVerifySuiteArchiveImportActivation.mockReset()
        mockSyncApplicationSchemaFromSource.mockReset()
        mockRequestExecutorQuery.mockReset().mockResolvedValue([{ acquired: true }])
        mockRootTransactionQuery.mockReset().mockResolvedValue([{ acquired: true }])
        rootTransactionCallCount = 0
        firstRootTransactionCompleted = false
        mockResolveUserId.mockReturnValue(userId)
        mockEnsureApplicationAccess.mockResolvedValue(undefined)
        mockFindApplicationCopySource.mockResolvedValue(application)
        mockUpdateApplicationSyncFields.mockResolvedValue(application)
        mockPrepareSuiteArchiveMetahubRestore.mockResolvedValue({ state: 'restore' })
        mockCheckpointSuiteArchiveMetahubRestore.mockResolvedValue(undefined)
        mockCompleteSuiteArchiveMetahubRestore.mockResolvedValue(undefined)
        mockApplyRlsContext.mockResolvedValue(undefined)
        mockRestoreApplicationLayoutArchiveState.mockReset()
        mockRestoreApplicationLayoutArchiveState.mockResolvedValue(undefined)
    })

    it('returns a ready dry-run for a schema-only archive without calling the schema sync engine', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const res = createResponse()
        const req = {
            params: { targetApplicationId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive
        } as unknown as Request

        await controller.importArchive(req, res)

        expect(mockEnsureApplicationAccess).toHaveBeenCalledWith(executor, userId, targetApplicationId, ['owner', 'admin'])
        expect(res.status).toHaveBeenCalledWith(200)
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'ready',
                mode: 'dry-run',
                blockers: []
            })
        )
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
        expect(mockRequestExecutorQuery).not.toHaveBeenCalled()
    })

    it('previews a clean multi-application suite without requiring an existing target application', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive(
            true,
            [
                {
                    consumerApplicationKey: 'schema-only-app',
                    providerApplicationKey: 'second-schema-app',
                    capability: 'messaging.conversations',
                    contractVersion: '2'
                }
            ],
            applicationLayoutState
        )
        const res = createResponse()
        const req = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive,
            app: { locals: {} }
        } as unknown as Request

        await controller.importArchive(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'ready',
                mode: 'dry-run',
                targetApplicationId: null,
                summary: expect.objectContaining({
                    applications: 2,
                    runtimeApplications: 1,
                    configurationApplications: 1,
                    targetApplications: 2,
                    files: 2,
                    selectedFiles: 1,
                    selectedApplicationDisplayName: expect.objectContaining({
                        locales: expect.objectContaining({
                            en: expect.objectContaining({ content: 'Schema-only application' }),
                            ru: expect.objectContaining({ content: 'Приложение только со схемой' })
                        })
                    })
                }),
                blockers: []
            })
        )
        expect(mockEnsureApplicationAccess).not.toHaveBeenCalled()
        expect(mockFindApplicationCopySource).not.toHaveBeenCalled()
        expect(mockUpdateApplicationSyncFields).not.toHaveBeenCalled()
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
        expect(mockRequestExecutorQuery).not.toHaveBeenCalled()
    })

    it('inspects and previews the outer data-transfer package while preserving its nested configuration archive', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const configurationArchive = await createArchive()
        const archive = await createDataTransferArchive(configurationArchive)
        const inspectResponse = createResponse()
        const inspectRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'inspect', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive,
            app: { locals: {} }
        } as unknown as Request

        await controller.importArchive(inspectRequest, inspectResponse)

        expect(inspectResponse.status).toHaveBeenCalledWith(200)
        expect(inspectResponse.json).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'inspectable',
                inventory: expect.objectContaining({
                    dataTransfer: {
                        applications: 1,
                        datasets: 0,
                        files: 0,
                        records: 0,
                        recordCategories: [],
                        targetScopes: [],
                        ownerRoles: []
                    }
                })
            })
        )

        const previewResponse = createResponse()
        const previewRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'preview', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive,
            app: { locals: {} }
        } as unknown as Request

        await controller.importArchive(previewRequest, previewResponse)

        expect(previewResponse.status).toHaveBeenCalledWith(200)
        expect(previewResponse.json).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'ready',
                summary: expect.objectContaining({
                    dataTransfer: {
                        applications: 1,
                        datasets: 0,
                        files: 0,
                        records: 0,
                        recordCategories: [],
                        targetScopes: [],
                        ownerRoles: []
                    }
                }),
                blockers: []
            })
        )
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
    })

    it('upgrades archived Ringo v1 links while staging and activating a clean schema-only suite', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive(
            true,
            [
                {
                    consumerApplicationKey: 'schema-only-app',
                    providerApplicationKey: 'second-schema-app',
                    capability: 'messaging.conversations',
                    contractVersion: '1'
                }
            ],
            applicationLayoutState
        )
        const previewResponse = createResponse()
        const previewRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive,
            app: { locals: {} }
        } as unknown as Request
        await controller.importArchive(previewRequest, previewResponse)
        const preview = previewResponse.json.mock.calls[0]?.[0] as {
            previewFingerprint: string
            operationId: string
            archiveSha256: string
        }

        const firstTargetId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
        const secondTargetId = '019ccefc-2f7b-7b36-82f4-85cdb1312293'
        const makeStagedTarget = (id: string, archivedSourceId: string) => ({
            id,
            name: { locales: { en: { content: 'Imported app' } } },
            description: null,
            settings: {
                suiteArchiveImportStaging: {
                    operationId: preview.operationId,
                    archiveSha256: preview.archiveSha256,
                    sourceApplicationId: archivedSourceId,
                    createdTarget: true
                }
            } as Record<string, unknown>,
            isPublic: false,
            showInAppList: false,
            workspacesEnabled: false,
            schemaName: `app_${id.replaceAll('-', '')}`,
            schemaStatus: 'draft',
            schemaError: null,
            schemaSnapshot: null,
            lastSyncedPublicationVersionId: null,
            installedReleaseMetadata: null as Record<string, unknown> | null,
            appStructureVersion: null,
            version: 1,
            updatedAt: new Date('2026-12-06T10:00:00.000Z')
        })
        const firstTarget = makeStagedTarget(firstTargetId, sourceApplicationId)
        const secondTarget = makeStagedTarget(secondTargetId, secondSourceApplicationId)
        const targets = new Map([
            [firstTargetId, firstTarget],
            [secondTargetId, secondTarget]
        ])
        mockStageSuiteArchiveImportTargets.mockResolvedValue({
            targets: [
                { sourceApplicationId, application: firstTarget, createdByThisImport: true, stagedByThisImport: true },
                {
                    sourceApplicationId: secondSourceApplicationId,
                    application: secondTarget,
                    createdByThisImport: true,
                    stagedByThisImport: true
                }
            ],
            newlyCreatedTargetIds: [firstTargetId, secondTargetId]
        })
        mockFindApplicationCopySource.mockImplementation(async (_executor: DbExecutor, id: string) => targets.get(id) ?? null)
        mockSyncApplicationSchemaFromSource.mockImplementation(
            async ({
                application: target,
                source
            }: {
                application: ReturnType<typeof makeStagedTarget>
                source: ApplicationSchemaSyncSource
            }) => {
                target.schemaStatus = 'synced'
                target.installedReleaseMetadata = buildInstalledReleaseMetadataFromBundle(
                    source.bundle,
                    source.installSourceKind
                ) as unknown as Record<string, unknown>
                return { statusCode: 200, body: { status: 'created' } }
            }
        )
        mockUpdateApplicationSyncFields.mockImplementation(
            async (_executor: DbExecutor, input: { applicationId: string; installedReleaseMetadata: Record<string, unknown> }) => {
                const target = targets.get(input.applicationId)
                if (!target) return null
                target.installedReleaseMetadata = input.installedReleaseMetadata
                return target
            }
        )
        mockActivateSuiteArchiveImportTargets.mockImplementation(
            async (_executor: DbExecutor, input: { newlyCreatedApplicationIds: string[] }) => {
                for (const id of input.newlyCreatedApplicationIds) {
                    const target = targets.get(id)
                    if (target) {
                        target.showInAppList = true
                        delete target.settings.suiteArchiveImportStaging
                    }
                }
            }
        )

        const applyResponse = createResponse(false)
        let notifyResponseCommitted!: () => void
        const responseCommitRequested = new Promise<void>((resolve) => {
            notifyResponseCommitted = resolve
        })
        applyResponse.json.mockImplementation(() => {
            notifyResponseCommitted()
            return applyResponse
        })
        const applyRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: {
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: preview.previewFingerprint,
                confirmImport: 'true'
            },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive,
            app: { locals: {} }
        } as unknown as Request
        const applyPromise = controller.importArchive(applyRequest, applyResponse)
        await responseCommitRequested
        expect(applyResponse.headersSent).not.toBe(true)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(mockWaitForRlsRequestTransactionCleanup).toHaveBeenCalledWith(applyResponse)
        applyResponse.emit('finish')
        await applyPromise

        expect(mockStageSuiteArchiveImportTargets).toHaveBeenCalledTimes(1)
        expect(mockStageSuiteArchiveImportTargets).toHaveBeenCalledWith(stagedTransactionExecutor, expect.any(Object))
        expect(mockApplyRlsContext).toHaveBeenCalledWith(
            expect.objectContaining({
                query: stagedTransactionExecutor.query,
                isReleased: stagedTransactionExecutor.isReleased
            }),
            'suite-import-test-token'
        )
        expect(mockSyncApplicationSchemaFromSource).toHaveBeenCalledTimes(2)
        expect(mockSyncApplicationSchemaFromSource).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                exec: rootExecutor,
                userId,
                application: firstTarget
            })
        )
        expect(mockSyncApplicationSchemaFromSource).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                exec: rootExecutor,
                userId,
                application: secondTarget
            })
        )
        expect(mockEnsureApplicationAccess).toHaveBeenCalledWith(rootExecutor, userId, firstTargetId, ['owner', 'admin'])
        expect(mockEnsureApplicationAccess).toHaveBeenCalledWith(rootExecutor, userId, secondTargetId, ['owner', 'admin'])
        expect(mockRestoreApplicationLayoutArchiveState).toHaveBeenCalledTimes(1)
        expect(mockRestoreApplicationLayoutArchiveState).toHaveBeenCalledWith({
            executor: rootExecutor,
            schemaName: firstTarget.schemaName,
            applicationId: firstTargetId,
            userId,
            snapshot: applicationLayoutState
        })
        expect(mockActivateSuiteArchiveImportTargets).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({
                applicationIds: [firstTargetId, secondTargetId],
                newlyCreatedApplicationIds: [firstTargetId, secondTargetId],
                applicationLinks: [
                    {
                        consumerApplicationId: firstTargetId,
                        providerApplicationId: secondTargetId,
                        capability: 'messaging.conversations',
                        contractVersion: '2'
                    }
                ]
            })
        )
        expect(getAdvisoryLockKeys()).toEqual([
            'suite-archive-import:global',
            `suite-archive-import:${preview.operationId}`,
            `app-sync:${firstTargetId}`,
            `app-sync:${secondTargetId}`
        ])
        expect(applyResponse.status).toHaveBeenCalledWith(200)
        expect(applyResponse.json).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'imported',
                applications: [
                    { sourceApplicationId, targetApplicationId: firstTargetId },
                    { sourceApplicationId: secondSourceApplicationId, targetApplicationId: secondTargetId }
                ]
            })
        )
        expect((firstTarget.installedReleaseMetadata as Record<string, unknown> | null)?.suiteArchiveImport).toEqual(
            expect.objectContaining({
                applicationSurface: 'runtime',
                createdTarget: true,
                compositionIdMap: {
                    connectorIdsBySourceLinkId: {},
                    publicationLinkIds: {},
                    linkVersionsBySourceLinkId: {}
                }
            })
        )
        expect((secondTarget.installedReleaseMetadata as Record<string, unknown> | null)?.suiteArchiveImport).toEqual(
            expect.objectContaining({
                applicationSurface: 'configuration',
                createdTarget: true,
                compositionIdMap: {
                    connectorIdsBySourceLinkId: {},
                    publicationLinkIds: {},
                    linkVersionsBySourceLinkId: {}
                }
            })
        )
    })

    it('keeps coordinator locks until durable staging stops after the HTTP response closes', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const previewResponse = createResponse()
        const previewRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive,
            app: { locals: {} }
        } as unknown as Request
        await controller.importArchive(previewRequest, previewResponse)
        const preview = previewResponse.json.mock.calls[0]?.[0] as { previewFingerprint: string; operationId: string }

        let markStageStarted!: () => void
        let releaseStage!: () => void
        const stageStarted = new Promise<void>((resolve) => {
            markStageStarted = resolve
        })
        const stageGate = new Promise<void>((resolve) => {
            releaseStage = resolve
        })
        mockStageSuiteArchiveImportTargets.mockImplementation(async () => {
            markStageStarted()
            await stageGate
            throw new Error('staging interrupted for coordinator-lock test')
        })

        const applyRequest = {
            ...previewRequest,
            query: {
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: preview.previewFingerprint,
                confirmImport: 'true'
            }
        } as unknown as Request
        const applyResponse = createResponse(false)
        const applyPromise = controller.importArchive(applyRequest, applyResponse)
        await stageStarted

        expect(getAdvisoryLockKeys()).toEqual(['suite-archive-import:global', `suite-archive-import:${preview.operationId}`])
        expect(rootTransactionCallCount).toBe(2)
        expect(firstRootTransactionCompleted).toBe(false)

        Object.defineProperty(applyResponse, 'destroyed', { configurable: true, value: true })
        applyResponse.emit('close')
        expect(firstRootTransactionCompleted).toBe(false)

        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        try {
            releaseStage()
            await expect(applyPromise).rejects.toThrow('staging interrupted for coordinator-lock test')
            expect(firstRootTransactionCompleted).toBe(true)
        } finally {
            consoleError.mockRestore()
        }
    })

    it('replays a completed suite by verifying its stored mappings and applicationLinks without writes', async () => {
        const applicationLinks = [
            {
                consumerApplicationKey: 'schema-only-app',
                providerApplicationKey: 'second-schema-app',
                capability: 'messaging.conversations' as const,
                contractVersion: '2' as const
            }
        ]
        const archive = await createArchive(true, applicationLinks)
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const previewResponse = createResponse()
        const previewRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive,
            app: { locals: {} }
        } as unknown as Request
        await controller.importArchive(previewRequest, previewResponse)
        const preview = previewResponse.json.mock.calls[0]?.[0] as {
            operationId: string
            archiveSha256: string
            previewFingerprint: string
        }

        const firstTargetId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
        const secondTargetId = '019ccefc-2f7b-7b36-82f4-85cdb1312293'
        const buildInstalledTarget = (id: string, archivedSourceId: string, applicationKey: string, releaseVersion: string) => {
            const bundle = createApplicationReleaseBundle({
                applicationId: archivedSourceId,
                applicationKey,
                releaseVersion,
                sourceKind: 'application',
                snapshot: {
                    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                    entities: {}
                },
                generatedAt: '2026-12-06T10:00:00.000Z'
            })
            const releaseMetadata = buildInstalledReleaseMetadataFromBundle(
                bundle,
                'release_bundle',
                '2026-12-06T10:00:00.000Z'
            ) as unknown as Record<string, unknown>
            return {
                id,
                name: { locales: { en: { content: 'Imported app' } } },
                description: null,
                settings: {},
                isPublic: false,
                showInAppList: true,
                workspacesEnabled: false,
                schemaName: `app_${id.replaceAll('-', '')}`,
                schemaStatus: 'synced',
                schemaError: null,
                schemaSnapshot: null,
                lastSyncedPublicationVersionId: null,
                installedReleaseMetadata: {
                    ...releaseMetadata,
                    releaseSchemaSnapshot: {
                        ...(releaseMetadata.releaseSchemaSnapshot as Record<string, unknown>),
                        generatedAt: '2026-12-05T10:00:00.000Z'
                    },
                    suiteArchiveImport: {
                        operationId: preview.operationId,
                        archiveSha256: preview.archiveSha256,
                        sourceApplicationId: archivedSourceId,
                        applicationSurface: 'configuration',
                        createdTarget: true,
                        compositionIdMap: {
                            connectorIdsBySourceLinkId: {},
                            publicationLinkIds: {},
                            linkVersionsBySourceLinkId: {}
                        }
                    }
                },
                appStructureVersion: null,
                version: 3,
                updatedAt: new Date('2026-12-06T10:00:00.000Z')
            }
        }
        const firstTarget = buildInstalledTarget(firstTargetId, sourceApplicationId, 'schema-only-app', 'release-1')
        const secondTarget = buildInstalledTarget(secondTargetId, secondSourceApplicationId, 'second-schema-app', 'release-2')
        const installedTargets = new Map([
            [firstTargetId, firstTarget],
            [secondTargetId, secondTarget]
        ])
        mockFindApplicationCopySource.mockImplementation(async (_executor: DbExecutor, id: string) => installedTargets.get(id) ?? null)
        mockStageSuiteArchiveImportTargets.mockResolvedValue({
            targets: [
                { sourceApplicationId, application: firstTarget, createdByThisImport: true, stagedByThisImport: false },
                {
                    sourceApplicationId: secondSourceApplicationId,
                    application: secondTarget,
                    createdByThisImport: true,
                    stagedByThisImport: false
                }
            ],
            newlyCreatedTargetIds: []
        })
        mockVerifySuiteArchiveImportActivation.mockResolvedValue(undefined)

        const response = createResponse()
        const request = {
            params: { targetApplicationId: newSuiteTargetId },
            query: {
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: preview.previewFingerprint,
                confirmImport: 'true'
            },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive,
            app: { locals: {} }
        } as unknown as Request
        await controller.importArchive(request, response)

        expect(response.status).toHaveBeenCalledWith(200)
        expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'already-imported' }))
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
        expect(mockActivateSuiteArchiveImportTargets).not.toHaveBeenCalled()
        expect(mockUpdateApplicationSyncFields).not.toHaveBeenCalled()
        expect(mockVerifySuiteArchiveImportActivation).toHaveBeenCalledWith(
            executor,
            expect.objectContaining({
                operationId: preview.operationId,
                applicationLinks: [
                    {
                        consumerApplicationId: firstTargetId,
                        providerApplicationId: secondTargetId,
                        capability: 'messaging.conversations',
                        contractVersion: '2'
                    }
                ]
            })
        )
    })

    it('inspects archive inventory without reading or mutating the target application', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const res = createResponse()
        const req = {
            params: { targetApplicationId },
            query: { mode: 'inspect', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive
        } as unknown as Request

        await controller.importArchive(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                mode: 'inspect',
                inventory: expect.objectContaining({
                    applications: [
                        expect.objectContaining({
                            sourceApplicationId,
                            applicationKey: 'schema-only-app',
                            applicationSurface: 'configuration',
                            applicationDisplayName: expect.objectContaining({
                                locales: expect.objectContaining({
                                    en: expect.objectContaining({ content: 'Schema-only application' }),
                                    ru: expect.objectContaining({ content: 'Приложение только со схемой' })
                                })
                            })
                        })
                    ]
                })
            })
        )
        expect(mockFindApplicationCopySource).not.toHaveBeenCalled()
        expect(mockUpdateApplicationSyncFields).not.toHaveBeenCalled()
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
        expect(mockRequestExecutorQuery).not.toHaveBeenCalled()
    })

    it('treats dry-run as a target-aware preview and performs no writes', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const res = createResponse()
        const req = {
            params: { targetApplicationId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive
        } as unknown as Request

        await controller.importArchive(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ mode: 'dry-run', targetApplicationId }))
        expect(mockUpdateApplicationSyncFields).not.toHaveBeenCalled()
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
        expect(mockRequestExecutorQuery).not.toHaveBeenCalled()
    })

    it('blocks preview when the target carries an unfinished import marker from another operation', async () => {
        mockFindApplicationCopySource.mockResolvedValueOnce({
            ...application,
            settings: {
                suiteArchiveImportStaging: {
                    operationId: 'previous-import',
                    archiveSha256: 'e'.repeat(64),
                    sourceApplicationId: secondSourceApplicationId,
                    createdTarget: false
                }
            }
        })
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const res = createResponse()
        const req = {
            params: { targetApplicationId },
            query: { mode: 'dry-run', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            body: archive
        } as unknown as Request

        await controller.importArchive(req, res)

        expect(res.status).toHaveBeenCalledWith(200)
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'blocked',
                blockers: expect.arrayContaining([expect.objectContaining({ code: 'TARGET_APPLICATION_RECOVERY_REQUIRED' })])
            })
        )
        expect(mockStageSuiteArchiveImportTargets).not.toHaveBeenCalled()
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
    })

    it('fails apply closed when its dry-run fingerprint is stale', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const res = createResponse()
        const req = {
            params: { targetApplicationId },
            query: {
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: 'a'.repeat(64),
                confirmImport: 'true'
            },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive
        } as unknown as Request

        await controller.importArchive(req, res)

        expect(res.status).toHaveBeenCalledWith(409)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'SUITE_ARCHIVE_PREVIEW_STALE' }))
        const advisoryLockKeys = getAdvisoryLockKeys()
        expect(advisoryLockKeys).toHaveLength(2)
        expect(advisoryLockKeys[0]).toBe('suite-archive-import:global')
        expect(advisoryLockKeys[1]).toEqual(expect.stringMatching(/^suite-archive-import:/))
        expect(mockSyncApplicationSchemaFromSource).not.toHaveBeenCalled()
    })

    it('rejects apply before acquiring locks or staging when the configured pool is below the import requirement', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor,
            undefined,
            undefined,
            () => 4
        )
        const archive = await createArchive()
        const previewResponse = createResponse()
        const previewRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'preview', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive
        } as unknown as Request
        await controller.importArchive(previewRequest, previewResponse)
        const preview = previewResponse.json.mock.calls[0]?.[0] as { previewFingerprint: string }
        const applyResponse = createResponse()
        const applyRequest = {
            ...previewRequest,
            query: {
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: preview.previewFingerprint,
                confirmImport: 'true'
            }
        } as unknown as Request

        await controller.importArchive(applyRequest, applyResponse)

        expect(applyResponse.status).toHaveBeenCalledWith(503)
        expect(applyResponse.json).toHaveBeenCalledWith({
            error: 'DATABASE_POOL_CAPACITY_INSUFFICIENT',
            effectivePoolMax: 4,
            requiredPoolMax: 5
        })
        expect(getAdvisoryLockKeys()).toEqual([])
        expect(rootExecutor.transaction).not.toHaveBeenCalled()
        expect(mockStageSuiteArchiveImportTargets).not.toHaveBeenCalled()
    })

    it('does not report an unknown metahub restore when a staged archive has no metahubs', async () => {
        const controller = createSuiteArchiveImportController(
            () => executor,
            () => rootExecutor
        )
        const archive = await createArchive()
        const previewResponse = createResponse()
        const previewRequest = {
            params: { targetApplicationId: newSuiteTargetId },
            query: { mode: 'preview', sourceApplicationId },
            header: jest.fn(() => 'application/zip'),
            headers: { authorization: 'Bearer suite-import-test-token' },
            body: archive,
            app: { locals: {} }
        } as unknown as Request
        await controller.importArchive(previewRequest, previewResponse)
        const preview = previewResponse.json.mock.calls[0]?.[0] as { previewFingerprint: string }
        mockStageSuiteArchiveImportTargets.mockResolvedValue({ targets: [], newlyCreatedTargetIds: [] })

        const applyResponse = createResponse()
        const applyRequest = {
            ...previewRequest,
            query: {
                mode: 'apply',
                sourceApplicationId,
                previewFingerprint: preview.previewFingerprint,
                confirmImport: 'true'
            }
        } as unknown as Request
        await controller.importArchive(applyRequest, applyResponse)

        expect(mockPrepareSuiteArchiveMetahubRestore).not.toHaveBeenCalled()
        expect(applyResponse.status).toHaveBeenCalledWith(503)
        expect(applyResponse.json).toHaveBeenCalledWith(
            expect.objectContaining({
                error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                status: 'recovery-required',
                operationId: expect.any(String)
            })
        )
        expect(applyResponse.json.mock.calls[0]?.[0]).not.toHaveProperty('recoveryState', 'metahub-restore-outcome-unknown')
    })
})
