import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import { findApplicationCopySource } from '../persistence/applicationsStore'
import { listSuiteArchiveRingoProviderLinks } from '../persistence/suiteArchiveRingoLinkStore'
import { RINGO_CONVERSATION_CAPABILITY, RINGO_CONTRACT_VERSION } from '../persistence/ringoStore'
import { ensureApplicationAccess } from '../routes/guards'
import { resolveUserId } from '../shared/runtimeHelpers'
import {
    createSuiteArchiveManifestDraft,
    SuiteArchiveManifestError,
    type SuiteArchiveManifestDraftInput
} from '../services/suiteArchiveManifest'
import { SUITE_ARCHIVE_ZIP_LIMITS, SuiteArchiveZipError, writeSuiteArchiveZip } from '../services/suiteArchiveZip'
import { captureSuiteArchiveDataTransfer } from '../services/suiteArchiveDataTransferExport'
import { writeSuiteDataTransferPackageZip } from '../services/suiteDataTransferPackageZipWriter'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { LoadSuiteArchiveMetahubAuthoringSnapshot, LoadPublishedApplicationSyncContext } from '../services/applicationSyncContracts'
import type { SyncableApplicationRecord } from '../routes/sync/syncTypes'
import {
    APPLICATION_ADMIN_ROLES,
    EMPTY_ARCHIVE_COMPOSITION_LOCK,
    PLATFORM_CONTRACT_ABI_VERSION,
    SAFE_ARCHIVE_FILENAME,
    MAX_SUITE_ARCHIVE_SOURCE_NODES,
    SuiteArchiveExportError,
    buildArchiveSourceCompositionLock,
    buildReleaseBundle,
    bytesEqual,
    compareIdentifiers,
    createDataCategoryStates,
    encodeJson,
    ensureCurrentGraph,
    exportRequestSchema,
    failSourceGraph,
    loadPublicationGraph,
    projectPublicationReleaseForArchive,
    projectSuiteArchiveRuntimeLocks,
    publicationGraphFingerprint,
    releaseFingerprint,
    statusOf,
    stringifyJson,
    type LoadedMetahubSourceNode,
    type PreparedApplication
} from '../services/suiteArchiveExportPlanning'
import { createSuiteArchiveMetahubSnapshotFile, parseSuiteArchiveMetahubSnapshotFile } from '../services/suiteArchiveMetahubSnapshotFile'
export { SuiteArchiveExportError }

export function createSuiteArchiveController(
    getRequestDbExecutor: (req: Request) => DbExecutor,
    loadPublishedApplicationSyncContext: LoadPublishedApplicationSyncContext,
    loadSuiteArchiveMetahubAuthoringSnapshot?: LoadSuiteArchiveMetahubAuthoringSnapshot
) {
    return {
        async export(req: Request, res: Response) {
            const userId = resolveUserId(req)
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const parsedRequest = exportRequestSchema.safeParse(req.body)
            if (!parsedRequest.success) return res.status(400).json({ error: 'Invalid application ID set' })

            const executor = getRequestDbExecutor(req)
            const applicationIds = [...parsedRequest.data.applicationIds].sort()
            const applications: SyncableApplicationRecord[] = []

            for (const applicationId of applicationIds) {
                try {
                    await ensureApplicationAccess(executor, userId, applicationId, [...APPLICATION_ADMIN_ROLES])
                } catch (error) {
                    const status = statusOf(error)
                    if (status === 403) return res.status(403).json({ error: 'Access denied' })
                    if (status === 404) return res.status(404).json({ error: 'Application not found' })
                    throw error
                }
            }

            const supportsSelectedApplicationRecords =
                parsedRequest.data.mode === 'configuration+selected-runtime-data' &&
                parsedRequest.data.selectedDataCategories.length === 1 &&
                parsedRequest.data.selectedDataCategories[0] === 'application-records'
            if (parsedRequest.data.mode !== 'configuration-only' && !supportsSelectedApplicationRecords) {
                return res.status(501).json({
                    error: 'SUITE_ARCHIVE_EXPORT_MODE_UNAVAILABLE',
                    mode: parsedRequest.data.mode,
                    supportedModes: ['configuration-only', 'configuration+selected-runtime-data'],
                    supportedSelectedDataCategories: ['application-records'],
                    selectedDataCategories: parsedRequest.data.selectedDataCategories
                })
            }

            for (const applicationId of applicationIds) {
                const application = await findApplicationCopySource(executor, applicationId)
                if (!application) return res.status(404).json({ error: 'Application not found' })
                applications.push(application)
            }

            try {
                const preparedApplications: PreparedApplication[] = []
                const payloadBudget = { totalBytes: 0 }
                const sourceLinkBudget = { totalLinks: 0, totalSourceContextLoads: 0 }
                const productRuntimeAdapterRegistry = req.app?.locals?.productRuntimeAdapterRegistry as
                    | ProductRuntimeAdapterRegistry
                    | undefined

                for (const application of applications) {
                    const graph = await loadPublicationGraph(
                        executor,
                        application.id,
                        userId,
                        loadPublishedApplicationSyncContext,
                        sourceLinkBudget,
                        loadSuiteArchiveMetahubAuthoringSnapshot,
                        productRuntimeAdapterRegistry
                    )
                    const releaseBundle = await buildReleaseBundle(executor, application, graph)
                    const archiveReleaseBundle = projectPublicationReleaseForArchive(releaseBundle)
                    const sourceCompositionLock = graph.lock ? buildArchiveSourceCompositionLock(graph) : EMPTY_ARCHIVE_COMPOSITION_LOCK
                    const releaseBytes = encodeJson(stringifyJson(archiveReleaseBundle))
                    payloadBudget.totalBytes += releaseBytes.byteLength
                    if (payloadBudget.totalBytes > SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes) {
                        throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SIZE_LIMIT_EXCEEDED')
                    }
                    preparedApplications.push({
                        application,
                        releaseFingerprint: releaseFingerprint(releaseBundle),
                        releaseVersion: releaseBundle.releaseVersion,
                        applicationKey: releaseBundle.applicationKey,
                        sourceKind: graph.lock ? 'publication' : 'application',
                        sourceCompositionLock,
                        releaseBundle,
                        archiveReleaseBundle,
                        releaseBytes,
                        graphFingerprint: publicationGraphFingerprint(graph),
                        sourceNodes: graph.sourceNodes
                    })
                }

                const files: SuiteArchiveManifestDraftInput['files'][number][] = []
                const archiveApplications: SuiteArchiveManifestDraftInput['applications'][number][] = []
                const archiveMetahubNodes = new Map<string, LoadedMetahubSourceNode>()
                const metahubRootSourceIds = new Set<string>()
                for (const prepared of preparedApplications) {
                    for (const node of prepared.sourceNodes) {
                        const previous = archiveMetahubNodes.get(node.sourceLock.sourceId)
                        if (
                            previous &&
                            (stringifyJson(previous.sourceLock) !== stringifyJson(node.sourceLock) ||
                                previous.publicationId !== node.publicationId ||
                                previous.publicationVersionId !== node.publicationVersionId ||
                                previous.snapshotHash !== node.snapshotHash ||
                                previous.sourceSnapshotSha256 !== node.sourceSnapshotSha256 ||
                                !bytesEqual(previous.snapshotBytes, node.snapshotBytes) ||
                                (previous.sourceDisplayName &&
                                    node.sourceDisplayName &&
                                    stringifyJson(previous.sourceDisplayName) !== stringifyJson(node.sourceDisplayName)))
                        ) {
                            failSourceGraph()
                        }
                        if (!previous) {
                            archiveMetahubNodes.set(node.sourceLock.sourceId, node)
                        } else if (!previous.sourceDisplayName && node.sourceDisplayName) {
                            archiveMetahubNodes.set(node.sourceLock.sourceId, { ...previous, sourceDisplayName: node.sourceDisplayName })
                        }
                    }
                    for (const source of prepared.sourceCompositionLock.sources) {
                        if (source.origin.kind === 'connector') metahubRootSourceIds.add(source.sourceId)
                    }
                }
                if (archiveMetahubNodes.size > MAX_SUITE_ARCHIVE_SOURCE_NODES) {
                    throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SOURCE_GRAPH_LIMIT_EXCEEDED')
                }

                const appKeyById = new Map(preparedApplications.map(({ application, applicationKey }) => [application.id, applicationKey]))
                const applicationLinks: NonNullable<SuiteArchiveManifestDraftInput['applicationLinks']> = []
                const ringoProviderLinks = await listSuiteArchiveRingoProviderLinks(executor, applicationIds)
                for (const link of ringoProviderLinks) {
                    if (link.capability !== RINGO_CONVERSATION_CAPABILITY || link.contractVersion !== RINGO_CONTRACT_VERSION) {
                        throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_RINGO_LINK_CONTRACT_UNSUPPORTED')
                    }
                    if (link.consumerWorkspaceId !== null || link.providerWorkspaceId !== null) {
                        throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_RINGO_WORKSPACE_LINK_UNSUPPORTED')
                    }
                    const consumerApplicationKey = appKeyById.get(link.consumerApplicationId)
                    const providerApplicationKey = appKeyById.get(link.providerApplicationId)
                    if (!consumerApplicationKey || !providerApplicationKey) {
                        throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_RINGO_PROVIDER_OUTSIDE_SUITE')
                    }
                    applicationLinks.push({
                        consumerApplicationKey,
                        providerApplicationKey,
                        capability: RINGO_CONVERSATION_CAPABILITY,
                        contractVersion: RINGO_CONTRACT_VERSION
                    })
                }
                applicationLinks.sort(
                    (left, right) =>
                        compareIdentifiers(left.consumerApplicationKey, right.consumerApplicationKey) ||
                        compareIdentifiers(left.providerApplicationKey, right.providerApplicationKey)
                )

                preparedApplications.forEach(
                    ({ application, releaseVersion, applicationKey, sourceKind, sourceCompositionLock, releaseBytes }, index) => {
                        const path = `applications/${String(index + 1).padStart(6, '0')}/release.json`
                        const references = [...new Set(sourceCompositionLock.sources.map((source) => source.publicationId))].sort(
                            compareIdentifiers
                        )
                        files.push({
                            path,
                            kind: 'application-release',
                            mediaType: 'application/json',
                            sourceId: application.id,
                            revision: releaseVersion,
                            ownerId: application.id,
                            references,
                            bytes: releaseBytes
                        })
                        archiveApplications.push({
                            sourceApplicationId: application.id,
                            applicationKey,
                            sourceKind,
                            sourceCompositionLock
                        })
                    }
                )

                const manifestMetahubs: SuiteArchiveManifestDraftInput['metahubs'][number][] = []
                for (const [index, node] of [...archiveMetahubNodes.values()]
                    .sort((left, right) => compareIdentifiers(left.sourceLock.sourceId, right.sourceLock.sourceId))
                    .entries()) {
                    const { sourceLock } = node
                    const parsedSnapshot = parseSuiteArchiveMetahubSnapshotFile(JSON.parse(new TextDecoder().decode(node.snapshotBytes)))
                    const snapshotFile = parsedSnapshot ?? failSourceGraph()
                    const snapshotBytes = encodeJson(
                        stringifyJson(
                            createSuiteArchiveMetahubSnapshotFile(
                                snapshotFile.publicationSnapshot,
                                snapshotFile.restoreSnapshot ?? undefined,
                                node.sourceDisplayName
                            )
                        )
                    )
                    payloadBudget.totalBytes += snapshotBytes.byteLength
                    if (payloadBudget.totalBytes > SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes) {
                        throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SIZE_LIMIT_EXCEEDED')
                    }
                    files.push({
                        path: `metahubs/${String(index + 1).padStart(6, '0')}/snapshot.json`,
                        kind: 'metahub-snapshot',
                        mediaType: 'application/json',
                        sourceId: sourceLock.sourceId,
                        revision: sourceLock.publicationVersionId,
                        ownerId: sourceLock.sourceMetahubId,
                        references: [...new Set(sourceLock.dependencies.map((dependency) => dependency.publicationId))].sort(
                            compareIdentifiers
                        ),
                        bytes: snapshotBytes
                    })
                    manifestMetahubs.push(sourceLock)
                }
                const runtimeLocks = projectSuiteArchiveRuntimeLocks(
                    preparedApplications.map(({ releaseBundle }) => releaseBundle.snapshot),
                    req
                )

                const generatedAt = new Date().toISOString()
                const manifestInput: SuiteArchiveManifestDraftInput = {
                    archiveVersion: 1,
                    generatedAt,
                    platformContractAbiVersion: PLATFORM_CONTRACT_ABI_VERSION,
                    productArtifacts: runtimeLocks.productArtifacts,
                    packages: runtimeLocks.packages,
                    sourceLocks: [],
                    applications: archiveApplications,
                    applicationLinks,
                    metahubs: manifestMetahubs,
                    metahubRootSourceIds: [...metahubRootSourceIds].sort(compareIdentifiers),
                    dataCategories: createDataCategoryStates(archiveApplications.length, manifestMetahubs.length),
                    files
                }
                const draft = createSuiteArchiveManifestDraft(manifestInput)
                const { archive } = await writeSuiteArchiveZip(draft.manifest, draft.files)

                const revalidationSourceLinkBudget = { totalLinks: 0, totalSourceContextLoads: 0 }
                for (const prepared of preparedApplications) {
                    await ensureCurrentGraph(
                        executor,
                        userId,
                        loadPublishedApplicationSyncContext,
                        prepared,
                        revalidationSourceLinkBudget,
                        loadSuiteArchiveMetahubAuthoringSnapshot,
                        productRuntimeAdapterRegistry
                    )
                }

                let responseArchive = archive
                if (supportsSelectedApplicationRecords) {
                    const exportedData = await captureSuiteArchiveDataTransfer({
                        executor,
                        authenticatedOwnerId: userId,
                        preparedApplications,
                        productArtifacts: runtimeLocks.productArtifacts,
                        registry: productRuntimeAdapterRegistry,
                        selectedDataCategories: parsedRequest.data.selectedDataCategories
                    })
                    const dataTransferPackage = await writeSuiteDataTransferPackageZip({
                        configurationArchive: archive,
                        applications: exportedData.map(({ application }) => ({
                            sourceApplicationId: application.sourceApplicationId,
                            sourceRelease: application.sourceRelease,
                            sourceSnapshot: application.sourceSnapshot
                        })),
                        dataManifests: exportedData.map(({ application, manifest, datasets }) => ({
                            sourceApplicationId: application.sourceApplicationId,
                            manifest,
                            datasets: datasets.map((dataset) => ({
                                datasetKey: dataset.datasetKey,
                                sourceDatasetId: dataset.sourceDatasetId,
                                bytes: dataset.bytes,
                                recordCount: dataset.recordCount
                            }))
                        }))
                    })
                    responseArchive = dataTransferPackage.archive
                }

                res.status(200)
                res.setHeader('Content-Type', 'application/zip')
                res.setHeader('Content-Disposition', `attachment; filename="${SAFE_ARCHIVE_FILENAME}"`)
                res.setHeader('Content-Length', String(responseArchive.byteLength))
                return res.send(Buffer.from(responseArchive))
            } catch (error) {
                if (process.env.MMOOMM_SUITE_EXPORT_DIAGNOSTICS === '1') {
                    console.error('[suite-archive-export-error]', error)
                }
                if (error instanceof SuiteArchiveExportError) {
                    return res.status(error.statusCode).json({ error: error.code })
                }
                if (error instanceof SuiteArchiveZipError && error.code === 'ARCHIVE_TOO_LARGE') {
                    return res.status(413).json({ error: 'SUITE_ARCHIVE_SIZE_LIMIT_EXCEEDED' })
                }
                if (error instanceof SuiteArchiveManifestError || error instanceof SuiteArchiveZipError) {
                    return res.status(422).json({ error: 'SUITE_ARCHIVE_VALIDATION_FAILED' })
                }
                throw error
            }
        }
    }
}
