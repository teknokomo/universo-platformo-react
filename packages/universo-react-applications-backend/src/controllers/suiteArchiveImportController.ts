import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { createHash } from 'node:crypto'
import stableStringify from 'json-stable-stringify'
import { isValidSchemaName, uuidToLockKey } from '@universo-react/schema-ddl'
import type { DbExecutor } from '@universo-react/utils'
import { tryAcquireAdvisoryXactLock } from '@universo-react/utils/database'
import { applyRlsContext, waitForRlsRequestTransactionCleanup } from '@universo-react/auth-backend'
import { resolvePoolMaxFromEnvironment } from '@universo-react/database'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { ApplicationCopySourceRecord } from '../persistence/applicationsStore'
import { findApplicationCopySource, updateApplicationSyncFields } from '../persistence/applicationsStore'
import { RINGO_CONTRACT_VERSION } from '../persistence/ringoStore'
import {
    activateSuiteArchiveImportTargets,
    applicationRuntimeSchemaExists,
    checkpointSuiteArchiveMetahubRestore,
    completeSuiteArchiveMetahubRestore,
    prepareSuiteArchiveMetahubRestore,
    stageSuiteArchiveImportTargets,
    verifySuiteArchiveImportActivation,
    type SuiteArchiveImportApplicationLink
} from '../persistence/suiteArchiveImportStore'
import { ensureApplicationAccess, type ApplicationRole } from '../routes/guards'
import { syncApplicationSchemaFromSource } from '../routes/sync/syncEngine'
import { TARGET_APP_STRUCTURE_VERSION } from '../constants'
import {
    extractInstalledReleaseVersion,
    resolveApplicationReleaseSnapshotHash,
    resolveApplicationReleaseSurface,
    type ApplicationReleaseSurface
} from '../services/applicationReleaseBundle'
import {
    calculateSuiteArchiveImportPreviewFingerprint,
    createSuiteArchiveImportOperationId,
    analyzeSuiteArchiveForImport,
    SuiteArchiveImportValidationError,
    type SuiteArchiveMetahubRestoreIdMap,
    type SuiteArchiveMetahubRestoreJournalEntry,
    type SuiteArchiveMetahubRestoreHost,
    type SuiteArchiveMetahubRestoreResult,
    type SuiteArchiveImportAnalysis
} from '../services/suiteArchiveImportService'
import {
    suiteArchiveImportQuerySchema,
    suiteArchiveImportTargetIdSchema,
    type SuiteArchiveImportBlocker,
    type SuiteArchiveImportQuery
} from '../services/suiteArchiveImportSchema'
import { resolveUserId } from '../shared/runtimeHelpers'
import { remapSuiteArchiveApplication, type SuiteArchiveApplicationCompositionIdMap } from '../services/suiteArchiveImportRemap'
import type { LoadPublishedApplicationSyncContext } from '../services/applicationSyncContracts'
import { restoreApplicationLayoutArchiveState } from '../persistence/applicationLayoutArchiveStateStore'
import { SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH } from '@teknokomo/platformo-react-contracts/archive'
import {
    assessSuiteArchiveDataTransferPolicy,
    bindSuiteDataTransferAssessmentToPreviewFingerprint,
    createSuiteArchiveDataTransferPreviewSummary,
    getSuiteDataTransferApplyBlockers,
    validateSuiteDataTransferPackageForImport,
    type SuiteArchiveDataTransferBindingInput,
    type SuiteArchiveDataTransferPolicyAssessment,
    type SuiteArchiveDataTransferPreviewSummary
} from '../services/suiteArchiveImportDataTransfer'
import { applySuiteArchiveDataTransfer } from '../services/suiteArchiveImportDataTransferApply'
import { readSuiteDataTransferPackageZip, type SuiteDataTransferPackageZipReadResult } from '../services/suiteDataTransferPackageZip'
import { SuiteArchiveZipError } from '../services/suiteArchiveZip'

const ADMIN_ROLES: ApplicationRole[] = ['owner', 'admin']
const IMPORT_RECEIPT_KEY = 'suiteArchiveImport'
const SUITE_ARCHIVE_IMPORT_MIN_POOL_MAX = 5
const NEW_SUITE_TARGET_ID = '00000000-0000-7000-8000-000000000000'

interface ParsedImportRequest {
    readonly targetApplicationId: string
    readonly query: SuiteArchiveImportQuery
}

interface ImportPlan {
    readonly analysis: SuiteArchiveImportAnalysis
    readonly application: ApplicationCopySourceRecord | null
    readonly blockers: readonly SuiteArchiveImportBlocker[]
    readonly operationId: string
    readonly previewFingerprint: string
    readonly alreadyInstalled: boolean
    readonly requiresDestructiveConfirmation: boolean
    readonly createsSuite: boolean
    readonly dataTransferSummary: SuiteArchiveDataTransferPreviewSummary | null
}

interface SuiteArchiveImportController {
    readonly authorize: RequestHandler
    readonly importArchive: (req: Request, res: Response) => Promise<Response | void>
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const stableJson = (value: unknown): string => stableStringify(value) ?? ''

const statusOf = (error: unknown): number | undefined => {
    if (!error || typeof error !== 'object') return undefined
    const candidate = error as { status?: unknown; statusCode?: unknown }
    if (typeof candidate.statusCode === 'number') return candidate.statusCode
    return typeof candidate.status === 'number' ? candidate.status : undefined
}

const resolveBearerAccessToken = (req: Request): string | null => {
    const headerValue = req.headers.authorization ?? req.headers.Authorization
    if (typeof headerValue !== 'string') return null
    return headerValue.startsWith('Bearer ') ? headerValue.slice(7) : null
}

const applyRlsContextToExecutor = async (executor: Pick<DbExecutor, 'query' | 'isReleased'>, accessToken: string): Promise<void> => {
    await applyRlsContext(
        {
            query: executor.query,
            isReleased: executor.isReleased
        },
        accessToken
    )
}

const runCommittedRlsTransaction = async <T>(executor: DbExecutor, accessToken: string, work: (tx: DbExecutor) => Promise<T>): Promise<T> =>
    executor.transaction(async (tx) => {
        await applyRlsContextToExecutor(tx, accessToken)
        return work(tx)
    })

const parseImportRequest = (req: Request): ParsedImportRequest | null => {
    const rawTargetId = req.params.targetApplicationId
    const target =
        rawTargetId === NEW_SUITE_TARGET_ID
            ? { success: true as const, data: NEW_SUITE_TARGET_ID }
            : suiteArchiveImportTargetIdSchema.safeParse(rawTargetId)
    const query = suiteArchiveImportQuerySchema.safeParse(req.query)
    if (!target.success || !query.success) return null
    return { targetApplicationId: target.data, query: query.data }
}

const isCleanApplicationShell = async (application: ApplicationCopySourceRecord, executor: DbExecutor): Promise<boolean> => {
    if (
        (application.schemaName !== null && (!application.schemaName.startsWith('app_') || !isValidSchemaName(application.schemaName))) ||
        application.schemaSnapshot !== null ||
        application.lastSyncedPublicationVersionId !== null ||
        (application.installedReleaseMetadata !== null && application.installedReleaseMetadata !== undefined) ||
        application.schemaError !== null ||
        (application.schemaStatus !== null && application.schemaStatus !== 'draft') ||
        (application.appStructureVersion !== null && application.appStructureVersion !== TARGET_APP_STRUCTURE_VERSION)
    ) {
        return false
    }
    if (!application.schemaName) return true
    return !(await applicationRuntimeSchemaExists(executor, application.schemaName))
}

const schemaSnapshotForReleaseComparison = (snapshot: unknown): unknown => {
    const record = asRecord(snapshot)
    if (!record) return snapshot
    return Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'generatedAt'))
}

const isExactInstalledRelease = (
    application: ApplicationCopySourceRecord,
    sourceApplication: SuiteArchiveImportAnalysis['selectedApplication']
): boolean => {
    const installed = asRecord(application.installedReleaseMetadata)
    if (!installed || application.schemaStatus !== 'synced') return false

    let expectedSnapshotHash: string
    try {
        expectedSnapshotHash = resolveApplicationReleaseSnapshotHash(
            sourceApplication.bundle.snapshot,
            sourceApplication.bundle.manifest.snapshotHash,
            sourceApplication.bundle.manifest.sourceKind
        )
    } catch {
        return false
    }

    return (
        extractInstalledReleaseVersion(installed) === sourceApplication.bundle.releaseVersion &&
        installed.snapshotHash === expectedSnapshotHash &&
        stableJson(schemaSnapshotForReleaseComparison(installed.releaseSchemaSnapshot)) ===
            stableJson(schemaSnapshotForReleaseComparison(sourceApplication.syncSource.incrementalPayload.schemaSnapshot))
    )
}

const getImportReceipt = (application: ApplicationCopySourceRecord): Record<string, unknown> | null =>
    asRecord(asRecord(application.installedReleaseMetadata)?.[IMPORT_RECEIPT_KEY])

const lockSummaryStatus = (count: number, blockers: readonly SuiteArchiveImportBlocker[], prefix: string): string => {
    if (count === 0) return 'empty-unverified'
    return blockers.some(({ code }) => code.startsWith(prefix)) ? 'declared-blocked' : 'declared-verified'
}

const resolveSourceApplicationSurface = (application: SuiteArchiveImportAnalysis['applications'][number]): ApplicationReleaseSurface =>
    application.bundle.applicationSurface ?? resolveApplicationReleaseSurface(application.bundle.applicationLayoutState)

const summarizeApplicationSurfaces = (applications: SuiteArchiveImportAnalysis['applications']) => {
    const runtimeApplications = applications.filter((application) => resolveSourceApplicationSurface(application) === 'runtime').length
    return {
        runtimeApplications,
        configurationApplications: applications.length - runtimeApplications
    }
}

const buildPlan = async (
    targetApplicationId: string,
    application: ApplicationCopySourceRecord | null,
    analysis: SuiteArchiveImportAnalysis,
    userId: string,
    executor: DbExecutor,
    dataTransferPackage: SuiteArchiveDataTransferBindingInput | null = null,
    dataTransferPolicyAssessment: SuiteArchiveDataTransferPolicyAssessment | null = null
): Promise<ImportPlan> => {
    const blockers = [...analysis.blockers]
    const createsSuite = targetApplicationId === NEW_SUITE_TARGET_ID
    const operationId = createSuiteArchiveImportOperationId({
        targetApplicationId,
        sourceApplicationId: analysis.selectedApplication.sourceApplicationId,
        archiveSha256: analysis.archiveSha256
    })
    const alreadyInstalled = Boolean(application && isExactInstalledRelease(application, analysis.selectedApplication))
    const stagingMarker = asRecord(application?.settings?.suiteArchiveImportStaging)
    const isCurrentStagedTarget =
        stagingMarker?.operationId === operationId &&
        stagingMarker.archiveSha256 === analysis.archiveSha256 &&
        stagingMarker.sourceApplicationId === analysis.selectedApplication.sourceApplicationId
    const hasUnmatchedStagingMarker =
        application?.settings !== null &&
        application?.settings !== undefined &&
        Object.prototype.hasOwnProperty.call(application.settings, 'suiteArchiveImportStaging') &&
        !isCurrentStagedTarget

    if (application && application.appStructureVersion !== null && application.appStructureVersion !== TARGET_APP_STRUCTURE_VERSION) {
        blockers.push({
            code: 'TARGET_APPLICATION_STRUCTURE_UNSUPPORTED',
            message: 'The target application structure version is not supported by this importer.'
        })
    }

    if (application && analysis.applicationCount > 1) {
        blockers.push({
            code: 'MULTI_APPLICATION_IMPORT_REQUIRES_NEW_SUITE_MODE',
            message: 'A multi-application archive must use clean suite creation so every application remains hidden until group activation.'
        })
    }

    if (application && hasUnmatchedStagingMarker) {
        blockers.push({
            code: 'TARGET_APPLICATION_RECOVERY_REQUIRED',
            message: 'The target application has an unfinished suite import and must be recovered before another import can start.'
        })
    }

    const cleanShell = application ? await isCleanApplicationShell(application, executor) : false
    if (application && !cleanShell && !alreadyInstalled && !isCurrentStagedTarget && !hasUnmatchedStagingMarker) {
        blockers.push({
            code:
                application.schemaStatus === 'maintenance' || application.schemaStatus === 'error'
                    ? 'TARGET_APPLICATION_RECOVERY_REQUIRED'
                    : 'TARGET_APPLICATION_NOT_EMPTY',
            message:
                application.schemaStatus === 'maintenance' || application.schemaStatus === 'error'
                    ? 'The target application is in a maintenance or error state and requires its existing sync recovery flow.'
                    : 'This import path only applies a baseline to an empty application shell; existing target data is preserved.'
        })
    }

    const requiresDestructiveConfirmation = analysis.applications.some(
        ({ bundle }) =>
            Array.isArray(bundle.incrementalMigration.diff.destructive) && bundle.incrementalMigration.diff.destructive.length > 0
    )
    const basePreviewFingerprint = application
        ? calculateSuiteArchiveImportPreviewFingerprint({
              archiveSha256: analysis.archiveSha256,
              sourceApplicationId: analysis.selectedApplication.sourceApplicationId,
              targetApplication: application
          })
        : createHash('sha256')
              .update(
                  stableJson({
                      archiveSha256: analysis.archiveSha256,
                      selectedSourceApplicationId: analysis.selectedApplication.sourceApplicationId,
                      targetMode: 'new-suite',
                      userId,
                      applications: analysis.applications.map((source) => ({
                          sourceApplicationId: source.sourceApplicationId,
                          applicationKey: source.applicationKey,
                          releaseVersion: source.bundle.releaseVersion,
                          snapshotHash: source.syncSource.snapshotHash
                      }))
                  })
              )
              .digest('hex')
    const previewFingerprint = dataTransferPolicyAssessment
        ? bindSuiteDataTransferAssessmentToPreviewFingerprint({
              basePreviewFingerprint,
              assessment: dataTransferPolicyAssessment,
              importingUserId: userId,
              targetApplicationId
          })
        : basePreviewFingerprint

    return {
        analysis,
        application,
        blockers,
        operationId,
        previewFingerprint,
        alreadyInstalled,
        requiresDestructiveConfirmation,
        createsSuite,
        dataTransferSummary: dataTransferPackage ? createSuiteArchiveDataTransferPreviewSummary(dataTransferPackage) : null
    }
}

const addDataTransferWorkspaceBlocker = (plan: ImportPlan, workspaceEnabled: boolean): ImportPlan => {
    if (!workspaceEnabled || (plan.dataTransferSummary?.records ?? 0) === 0) return plan
    return {
        ...plan,
        blockers: [
            ...plan.blockers,
            {
                code: 'DATA_TRANSFER_WORKSPACE_SCOPE_UNSUPPORTED',
                message: 'This data-transfer target requires an explicit workspace mapping that this import flow does not provide.'
            }
        ]
    }
}

const writeImportReceipt = async (
    executor: DbExecutor,
    application: ApplicationCopySourceRecord,
    userId: string,
    plan: ImportPlan,
    sourceApplication: SuiteArchiveImportAnalysis['applications'][number],
    compositionIdMap: SuiteArchiveApplicationCompositionIdMap,
    metahubSourceMappings: SuiteArchiveMetahubRestoreIdMap | null
): Promise<boolean> => {
    const installedMetadata = asRecord(application.installedReleaseMetadata)
    if (!installedMetadata) return false
    const stagingMarker = asRecord(application.settings?.suiteArchiveImportStaging)
    const existingReceipt = asRecord(installedMetadata[IMPORT_RECEIPT_KEY])
    const nextMetadata = {
        ...installedMetadata,
        [IMPORT_RECEIPT_KEY]: {
            operationId: plan.operationId,
            archiveSha256: plan.analysis.archiveSha256,
            sourceApplicationId: sourceApplication.sourceApplicationId,
            applicationSurface: resolveSourceApplicationSurface(sourceApplication),
            createdTarget:
                stagingMarker?.operationId === plan.operationId
                    ? stagingMarker.createdTarget === true
                    : existingReceipt?.createdTarget === true,
            compositionIdMap,
            ...(metahubSourceMappings
                ? { metahubSourceMappings }
                : existingReceipt?.metahubSourceMappings
                ? { metahubSourceMappings: existingReceipt.metahubSourceMappings }
                : {}),
            completedAt: new Date().toISOString()
        }
    }
    const updated = await updateApplicationSyncFields(executor, {
        applicationId: application.id,
        installedReleaseMetadata: nextMetadata,
        userId
    })
    return updated !== null
}

const previewBody = (targetApplicationId: string, plan: ImportPlan, mode: 'preview' | 'dry-run' = 'preview') => ({
    status:
        plan.blockers.length > 0
            ? 'blocked'
            : plan.alreadyInstalled && plan.analysis.applicationCount === 1
            ? 'already-installed'
            : 'ready',
    mode,
    operationId: plan.operationId,
    archiveSha256: plan.analysis.archiveSha256,
    previewFingerprint: plan.previewFingerprint,
    targetApplicationId: plan.createsSuite ? null : targetApplicationId,
    sourceApplicationId: plan.analysis.selectedApplication.sourceApplicationId,
    target: {
        accessRequirement: plan.createsSuite ? 'authenticated-user-owns-created-applications' : 'owner-or-admin-verified',
        schemaStatus: plan.application?.schemaStatus ?? 'not-created',
        applyScope: ['all-archived-application-schema-baselines', 'archived-in-suite-application-links'],
        identityMapping: 'source-application-to-target-application-uuid-v7',
        conflictPolicy: plan.createsSuite ? 'hidden-staging-until-all-applications-are-verified' : 'selected-target-must-be-empty'
    },
    archiveManifest: plan.analysis.manifest,
    summary: {
        applications: plan.analysis.applicationCount,
        ...summarizeApplicationSurfaces(plan.analysis.applications),
        selectedApplication: plan.analysis.selectedApplication.applicationKey,
        ...(plan.analysis.selectedApplication.bundle.applicationDisplayName
            ? { selectedApplicationDisplayName: plan.analysis.selectedApplication.bundle.applicationDisplayName }
            : {}),
        metahubs: plan.analysis.metahubCount,
        files: plan.analysis.fileCount,
        selectedFiles: plan.analysis.selectedFileCount,
        targetApplications: plan.analysis.applicationCount,
        ringoProviderLinks: plan.analysis.manifest.applicationLinks?.length ?? 0,
        includedClasses: plan.analysis.includedClasses,
        excludedCategories: plan.analysis.excludedCategories,
        releaseVersion: plan.analysis.selectedApplication.bundle.releaseVersion,
        snapshotHash: plan.analysis.selectedApplication.bundle.manifest.snapshotHash,
        destructiveChanges: plan.analysis.applications.reduce(
            (total, { bundle }) => total + bundle.incrementalMigration.diff.destructive.length,
            0
        ),
        requiresDestructiveConfirmation: plan.requiresDestructiveConfirmation,
        productLocks: lockSummaryStatus(plan.analysis.manifest.productArtifacts.length, plan.blockers, 'PRODUCT_'),
        packageLocks: lockSummaryStatus(plan.analysis.manifest.packages.length, plan.blockers, 'PACKAGE_'),
        ...(plan.dataTransferSummary ? { dataTransfer: plan.dataTransferSummary } : {})
    },
    blockers: plan.blockers
})

const authorizeTarget = async (req: Request, res: Response, getRequestDbExecutor: (req: Request) => DbExecutor): Promise<boolean> => {
    const parsed = parseImportRequest(req)
    if (!parsed) {
        res.status(400).json({ error: 'INVALID_SUITE_ARCHIVE_IMPORT_REQUEST' })
        return false
    }
    const userId = resolveUserId(req)
    if (!userId) {
        res.status(401).json({ error: 'Unauthorized' })
        return false
    }
    if (parsed.targetApplicationId === NEW_SUITE_TARGET_ID) return true
    try {
        await ensureApplicationAccess(getRequestDbExecutor(req), userId, parsed.targetApplicationId, ADMIN_ROLES)
        return true
    } catch (error) {
        const status = statusOf(error)
        if (status === 403) {
            res.status(403).json({ error: 'Access denied' })
            return false
        }
        if (status === 404) {
            res.status(404).json({ error: 'Application not found' })
            return false
        }
        throw error
    }
}

const inspectBody = (analysis: SuiteArchiveImportAnalysis, dataTransferPackage: SuiteArchiveDataTransferBindingInput | null = null) => {
    const applicationDisplayNames = new Map(
        analysis.applications.map(({ sourceApplicationId, bundle }) => [sourceApplicationId, bundle.applicationDisplayName] as const)
    )
    const applicationBySourceId = new Map(
        analysis.applications.map((application) => [application.sourceApplicationId, application] as const)
    )
    return {
        status: analysis.blockers.length > 0 ? 'blocked' : 'inspectable',
        mode: 'inspect',
        archiveSha256: analysis.archiveSha256,
        archiveVersion: analysis.manifest.archiveVersion,
        platformContractAbiVersion: analysis.manifest.platformContractAbiVersion,
        inventory: {
            applications: analysis.manifest.applications.map((application) => {
                const applicationDisplayName = applicationDisplayNames.get(application.sourceApplicationId)
                return {
                    sourceApplicationId: application.sourceApplicationId,
                    applicationKey: application.applicationKey,
                    sourceKind: application.sourceKind,
                    applicationSurface: applicationBySourceId.has(application.sourceApplicationId)
                        ? resolveSourceApplicationSurface(applicationBySourceId.get(application.sourceApplicationId)!)
                        : 'configuration',
                    ...(applicationDisplayName ? { applicationDisplayName } : {})
                }
            }),
            metahubs: analysis.metahubCount,
            files: analysis.manifest.files.map((file) => ({
                path: file.path,
                kind: file.kind,
                mediaType: file.mediaType,
                size: file.size,
                sha256: file.sha256
            })),
            dataCategories: analysis.manifest.dataCategories,
            packageLocks: analysis.manifest.packages.length,
            productLocks: analysis.manifest.productArtifacts.length,
            ...(dataTransferPackage ? { dataTransfer: createSuiteArchiveDataTransferPreviewSummary(dataTransferPackage) } : {})
        },
        blockers: analysis.blockers
    }
}

export const createSuiteArchiveImportController = (
    getRequestDbExecutor: (req: Request) => DbExecutor,
    getDbExecutor: () => DbExecutor,
    restoreMetahubs?: SuiteArchiveMetahubRestoreHost,
    loadPublishedApplicationSyncContext?: LoadPublishedApplicationSyncContext,
    getDatabasePoolMax: () => number = () =>
        resolvePoolMaxFromEnvironment(process.env.DATABASE_POOL_MAX, process.env.FULL_DATABASE_RESET, process.env._FORCE_DATABASE_RESET)
): SuiteArchiveImportController => {
    const authorize: RequestHandler = (req, res, next: NextFunction) => {
        void authorizeTarget(req, res, getRequestDbExecutor)
            .then((authorized) => {
                if (authorized) next()
            })
            .catch(next)
    }

    return {
        authorize,

        async importArchive(req: Request, res: Response): Promise<Response | void> {
            const parsedRequest = parseImportRequest(req)
            if (!parsedRequest) return res.status(400).json({ error: 'INVALID_SUITE_ARCHIVE_IMPORT_REQUEST' })

            const contentType = (req.header('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase()
            if (contentType !== 'application/zip' && contentType !== 'application/x-zip-compressed') {
                return res.status(415).json({ error: 'APPLICATION_ZIP_REQUIRED' })
            }
            if (!(req.body instanceof Uint8Array) || req.body.byteLength === 0) {
                return res.status(400).json({ error: 'ARCHIVE_BODY_REQUIRED' })
            }

            const userId = resolveUserId(req)
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })
            const executor = getRequestDbExecutor(req)
            const createsSuite = parsedRequest.targetApplicationId === NEW_SUITE_TARGET_ID
            if (!createsSuite) {
                try {
                    await ensureApplicationAccess(executor, userId, parsedRequest.targetApplicationId, ADMIN_ROLES)
                } catch (error) {
                    const status = statusOf(error)
                    if (status === 403) return res.status(403).json({ error: 'Access denied' })
                    if (status === 404) return res.status(404).json({ error: 'Application not found' })
                    throw error
                }
            }

            let analysis: SuiteArchiveImportAnalysis
            let dataTransferPackage: SuiteArchiveDataTransferBindingInput | null = null
            let dataTransferPolicyAssessment: SuiteArchiveDataTransferPolicyAssessment | null = null
            try {
                let dataTransferArchive: SuiteDataTransferPackageZipReadResult | null = null
                try {
                    dataTransferArchive = await readSuiteDataTransferPackageZip(req.body)
                } catch (error) {
                    if (!(error instanceof SuiteArchiveZipError) || error.code !== 'INVALID_MANIFEST') {
                        if (error instanceof SuiteArchiveZipError) {
                            throw new SuiteArchiveImportValidationError(
                                error.code === 'ARCHIVE_TOO_LARGE' ? 413 : 422,
                                `SUITE_DATA_TRANSFER_PACKAGE_${error.code}`
                            )
                        }
                        throw error
                    }
                }

                const configurationArchiveBytes = dataTransferArchive
                    ? dataTransferArchive.files.get(SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH)
                    : req.body
                if (!configurationArchiveBytes)
                    throw new SuiteArchiveImportValidationError(422, 'DATA_TRANSFER_CONFIGURATION_ARCHIVE_MISSING')

                const configurationAnalysis = await analyzeSuiteArchiveForImport(
                    configurationArchiveBytes,
                    parsedRequest.query.sourceApplicationId,
                    {
                        executor,
                        productRuntimeAdapterRegistry: req.app?.locals?.productRuntimeAdapterRegistry as
                            | ProductRuntimeAdapterRegistry
                            | undefined,
                        metahubRestoreHostAvailable: Boolean(restoreMetahubs)
                    }
                )
                if (dataTransferArchive) {
                    const dataFiles = new Map<string, Uint8Array>()
                    for (const file of dataTransferArchive.manifest.files) {
                        if (file.kind !== 'jsonl-dataset') continue
                        const bytes = dataTransferArchive.files.get(file.path)
                        if (!bytes) throw new SuiteArchiveImportValidationError(422, 'DATA_TRANSFER_DATASET_FILE_MISSING')
                        dataFiles.set(file.path, bytes)
                    }
                    dataTransferPackage = {
                        manifest: dataTransferArchive.manifest,
                        dataManifests: dataTransferArchive.dataManifests,
                        dataFiles
                    }
                    const boundConfigurationAnalysis: SuiteArchiveImportAnalysis = {
                        ...configurationAnalysis,
                        archiveSha256: createHash('sha256').update(req.body).digest('hex'),
                        blockers: [
                            ...configurationAnalysis.blockers,
                            ...validateSuiteDataTransferPackageForImport(dataTransferPackage, configurationAnalysis)
                        ]
                    }
                    const productRuntimeAdapterRegistry = req.app?.locals?.productRuntimeAdapterRegistry as
                        | ProductRuntimeAdapterRegistry
                        | undefined
                    dataTransferPolicyAssessment = assessSuiteArchiveDataTransferPolicy(
                        dataTransferPackage,
                        boundConfigurationAnalysis,
                        productRuntimeAdapterRegistry
                    )
                    analysis = {
                        ...boundConfigurationAnalysis,
                        blockers: [
                            ...boundConfigurationAnalysis.blockers,
                            ...dataTransferPolicyAssessment.blockers,
                            ...getSuiteDataTransferApplyBlockers(dataTransferPackage)
                        ]
                    }
                } else {
                    analysis = configurationAnalysis
                }
            } catch (error) {
                if (error instanceof SuiteArchiveImportValidationError) {
                    return res.status(error.statusCode).json({ error: error.code })
                }
                throw error
            }

            const importQuery = parsedRequest.query
            if (importQuery.mode === 'inspect') return res.status(200).json(inspectBody(analysis, dataTransferPackage))

            const application = createsSuite ? null : await findApplicationCopySource(executor, parsedRequest.targetApplicationId)
            if (!createsSuite && !application) return res.status(404).json({ error: 'Application not found' })
            const plan = addDataTransferWorkspaceBlocker(
                await buildPlan(
                    parsedRequest.targetApplicationId,
                    application,
                    analysis,
                    userId,
                    executor,
                    dataTransferPackage,
                    dataTransferPolicyAssessment
                ),
                Boolean(application?.workspacesEnabled)
            )

            if (importQuery.mode === 'preview' || importQuery.mode === 'dry-run') {
                return res.status(200).json(previewBody(parsedRequest.targetApplicationId, plan, importQuery.mode))
            }
            if (importQuery.mode !== 'apply') return res.status(400).json({ error: 'INVALID_SUITE_ARCHIVE_IMPORT_REQUEST' })
            if (plan.blockers.length > 0) {
                return res.status(409).json({
                    error: 'SUITE_ARCHIVE_IMPORT_BLOCKED',
                    ...previewBody(parsedRequest.targetApplicationId, plan)
                })
            }
            if (plan.requiresDestructiveConfirmation && importQuery.confirmDestructive !== 'true') {
                return res.status(409).json({
                    error: 'DESTRUCTIVE_IMPORT_CONFIRMATION_REQUIRED',
                    ...previewBody(parsedRequest.targetApplicationId, plan)
                })
            }

            const accessToken = resolveBearerAccessToken(req)
            if (!accessToken) return res.status(401).json({ error: 'Unauthorized' })

            const databasePoolMax = getDatabasePoolMax()
            if (databasePoolMax < SUITE_ARCHIVE_IMPORT_MIN_POOL_MAX) {
                return res.status(503).json({
                    error: 'DATABASE_POOL_CAPACITY_INSUFFICIENT',
                    effectivePoolMax: databasePoolMax,
                    requiredPoolMax: SUITE_ARCHIVE_IMPORT_MIN_POOL_MAX
                })
            }

            // Hold coordinator locks on a separate pool transaction so an HTTP disconnect cannot release
            // them while an already-started committed import mutation is still running.
            return getDbExecutor().transaction(async (lockExecutor) => {
                const globalImportLockKey = uuidToLockKey('suite-archive-import:global')
                if (!(await tryAcquireAdvisoryXactLock(lockExecutor, globalImportLockKey))) {
                    return res.status(409).json({ error: 'SUITE_ARCHIVE_IMPORT_ALREADY_IN_PROGRESS' })
                }

                const operationLockKey = uuidToLockKey(`suite-archive-import:${plan.operationId}`)
                if (!(await tryAcquireAdvisoryXactLock(lockExecutor, operationLockKey))) {
                    return res.status(409).json({ error: 'SUITE_ARCHIVE_IMPORT_ALREADY_IN_PROGRESS' })
                }

                const heldSyncLocks = new Set<string>()
                let stagingStarted = false
                let restoredMetahubs: SuiteArchiveMetahubRestoreResult | null = null
                let metahubRestoreMappingDurable = false
                let metahubRestoreStarted = false
                let metahubRestoreReturned = false
                let metahubSourceMappings: SuiteArchiveMetahubRestoreIdMap | null = null
                const rollbackMetahubs = async (): Promise<void> => {
                    if (metahubRestoreMappingDurable || metahubRestoreReturned) return
                    const restored = restoredMetahubs
                    if (!restored) return
                    restoredMetahubs = null
                    await restored.rollback()
                }
                const rollbackMetahubsBeforeFailure = async (): Promise<boolean> => {
                    try {
                        await rollbackMetahubs()
                        return true
                    } catch {
                        return false
                    }
                }
                try {
                    const currentApplication = createsSuite
                        ? null
                        : await findApplicationCopySource(executor, parsedRequest.targetApplicationId)
                    if (!createsSuite && !currentApplication) return res.status(404).json({ error: 'Application not found' })
                    const currentPlan = addDataTransferWorkspaceBlocker(
                        await buildPlan(
                            parsedRequest.targetApplicationId,
                            currentApplication,
                            analysis,
                            userId,
                            executor,
                            dataTransferPackage,
                            dataTransferPolicyAssessment
                        ),
                        Boolean(currentApplication?.workspacesEnabled)
                    )
                    if (currentPlan.blockers.length > 0) {
                        return res.status(409).json({
                            error: 'SUITE_ARCHIVE_IMPORT_BLOCKED',
                            ...previewBody(parsedRequest.targetApplicationId, currentPlan)
                        })
                    }
                    if (importQuery.previewFingerprint !== currentPlan.previewFingerprint) {
                        return res.status(409).json({
                            error: 'SUITE_ARCHIVE_PREVIEW_STALE',
                            ...previewBody(parsedRequest.targetApplicationId, currentPlan)
                        })
                    }

                    const acquireSyncLock = async (applicationId: string): Promise<boolean> => {
                        const key = uuidToLockKey(`app-sync:${applicationId}`)
                        if (heldSyncLocks.has(key)) return true
                        if (!(await tryAcquireAdvisoryXactLock(lockExecutor, key))) return false
                        heldSyncLocks.add(key)
                        return true
                    }

                    if (currentApplication && !(await acquireSyncLock(currentApplication.id))) {
                        return res.status(409).json({ error: 'APPLICATION_SYNC_ALREADY_IN_PROGRESS' })
                    }

                    const runCommittedImportMutation = <T>(work: (tx: DbExecutor) => Promise<T>): Promise<T> =>
                        runCommittedRlsTransaction(getDbExecutor(), accessToken, work)
                    const staged = await runCommittedImportMutation((tx) =>
                        stageSuiteArchiveImportTargets(tx, {
                            userId,
                            operationId: currentPlan.operationId,
                            archiveSha256: analysis.archiveSha256,
                            applications: analysis.applications.map(({ sourceApplicationId, applicationKey, bundle }) => ({
                                sourceApplicationId,
                                applicationKey,
                                applicationDisplayName: bundle.applicationDisplayName
                            })),
                            ...(currentApplication
                                ? {
                                      existingTargetApplication: {
                                          sourceApplicationId: analysis.selectedApplication.sourceApplicationId,
                                          application: currentApplication
                                      }
                                  }
                                : {})
                        })
                    )
                    stagingStarted = true

                    const targetsBySourceId = new Map(staged.targets.map((target) => [target.sourceApplicationId, target]))
                    const applyDataTransferRecords = async (): Promise<void> => {
                        if (!dataTransferPackage || dataTransferPackage.manifest.totals.recordCount === 0) return
                        if (!dataTransferPolicyAssessment) throw new Error('DATA_TRANSFER_POLICY_ASSESSMENT_MISSING')
                        const productRuntimeAdapterRegistry = req.app?.locals?.productRuntimeAdapterRegistry as
                            | ProductRuntimeAdapterRegistry
                            | undefined
                        if (!productRuntimeAdapterRegistry) throw new Error('DATA_TRANSFER_TRUSTED_ADAPTER_UNAVAILABLE')

                        const dataTargets = []
                        for (const target of staged.targets) {
                            const manifest = dataTransferPackage.dataManifests.get(target.sourceApplicationId)
                            if (!manifest || manifest.totals.recordCount === 0) continue
                            await ensureApplicationAccess(executor, userId, target.application.id, ADMIN_ROLES)
                            const installedApplication = await findApplicationCopySource(executor, target.application.id)
                            if (!installedApplication) throw new Error('DATA_TRANSFER_TARGET_APPLICATION_MISSING')
                            dataTargets.push({
                                sourceApplicationId: target.sourceApplicationId,
                                application: {
                                    id: installedApplication.id,
                                    schemaName: installedApplication.schemaName,
                                    workspacesEnabled: installedApplication.workspacesEnabled
                                }
                            })
                        }
                        if (dataTargets.length === 0) throw new Error('DATA_TRANSFER_TARGET_MAPPING_MISSING')
                        await applySuiteArchiveDataTransfer({
                            dataTransfer: dataTransferPackage,
                            analysis,
                            productRuntimeAdapterRegistry,
                            expectedPolicyFingerprint: dataTransferPolicyAssessment.fingerprint,
                            operationId: currentPlan.operationId,
                            importingUserId: userId,
                            targets: dataTargets,
                            runTransaction: runCommittedImportMutation
                        })
                    }
                    const targetApplicationIdByKey = new Map<string, string>()
                    for (const sourceApplication of analysis.manifest.applications) {
                        const target = targetsBySourceId.get(sourceApplication.sourceApplicationId)
                        if (!target) throw new Error('Suite source application has no staged target mapping')
                        targetApplicationIdByKey.set(sourceApplication.applicationKey, target.application.id)
                    }
                    const applicationLinks: SuiteArchiveImportApplicationLink[] = (analysis.manifest.applicationLinks ?? []).map((link) => {
                        const consumerApplicationId = targetApplicationIdByKey.get(link.consumerApplicationKey)
                        const providerApplicationId = targetApplicationIdByKey.get(link.providerApplicationKey)
                        if (!consumerApplicationId || !providerApplicationId) {
                            throw new Error('Suite archive application link has no in-suite target mapping')
                        }
                        return {
                            consumerApplicationId,
                            providerApplicationId,
                            capability: link.capability,
                            contractVersion: RINGO_CONTRACT_VERSION
                        }
                    })
                    const syncLockBatch = [...new Set(staged.targets.map(({ application }) => uuidToLockKey(`app-sync:${application.id}`)))]
                        .filter((lockKey) => !heldSyncLocks.has(lockKey))
                        .sort()
                    for (const lockKey of syncLockBatch) {
                        if (!(await tryAcquireAdvisoryXactLock(lockExecutor, lockKey))) {
                            return res.status(409).json({
                                error: 'APPLICATION_SYNC_ALREADY_IN_PROGRESS',
                                status: 'recovery-required',
                                operationId: currentPlan.operationId
                            })
                        }
                        heldSyncLocks.add(lockKey)
                    }

                    if (analysis.metahubs.length > 0) {
                        if (!restoreMetahubs) throw new Error('METAHUB_IMPORT_HOST_SERVICE_UNAVAILABLE')
                        const anchor = targetsBySourceId.get(analysis.operationSourceApplicationId)
                        if (!anchor) throw new Error('SUITE_ARCHIVE_METAHUB_ANCHOR_MAPPING_MISSING')
                        const checkpoint = await runCommittedImportMutation((tx) =>
                            prepareSuiteArchiveMetahubRestore(tx, {
                                userId,
                                operationId: currentPlan.operationId,
                                archiveSha256: analysis.archiveSha256,
                                sourceApplicationId: analysis.operationSourceApplicationId,
                                targetApplicationId: anchor.application.id,
                                sources: analysis.metahubs.map(({ sourceLock }) => ({
                                    sourceId: String(sourceLock.sourceId),
                                    sourcePublicationId: String(sourceLock.publicationId),
                                    sourcePublicationVersionId: String(sourceLock.publicationVersionId)
                                }))
                            })
                        )
                        if (checkpoint.state === 'reuse') {
                            metahubRestoreMappingDurable = true
                            try {
                                restoredMetahubs = await restoreMetahubs({
                                    request: req,
                                    userId,
                                    nodes: analysis.metahubs,
                                    mode: 'verify',
                                    idMap: checkpoint.idMap
                                })
                            } catch {
                                const recoveryError = new Error('SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED') as Error & {
                                    code?: string
                                    statusCode?: number
                                    recoveryState?: string
                                }
                                recoveryError.code = 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED'
                                recoveryError.statusCode = 409
                                recoveryError.recoveryState = 'metahub-mapping-verification-failed'
                                throw recoveryError
                            }
                            metahubSourceMappings = restoredMetahubs.idMap
                        } else {
                            metahubRestoreStarted = true
                            const persistRestoreJournal = (journal: readonly SuiteArchiveMetahubRestoreJournalEntry[]) =>
                                runCommittedImportMutation((tx) =>
                                    checkpointSuiteArchiveMetahubRestore(tx, {
                                        userId,
                                        operationId: currentPlan.operationId,
                                        archiveSha256: analysis.archiveSha256,
                                        sourceApplicationId: analysis.operationSourceApplicationId,
                                        targetApplicationId: anchor.application.id,
                                        journal
                                    })
                                )
                            const restored = await restoreMetahubs({
                                request: req,
                                userId,
                                nodes: analysis.metahubs,
                                mode: 'restore',
                                journal: checkpoint.journal,
                                onJournalChange: persistRestoreJournal
                            })
                            metahubRestoreReturned = true
                            await restoreMetahubs({
                                request: req,
                                userId,
                                nodes: analysis.metahubs,
                                mode: 'verify',
                                idMap: restored.idMap
                            })
                            restoredMetahubs = restored
                            await runCommittedImportMutation((tx) =>
                                completeSuiteArchiveMetahubRestore(tx, {
                                    userId,
                                    operationId: currentPlan.operationId,
                                    archiveSha256: analysis.archiveSha256,
                                    sourceApplicationId: analysis.operationSourceApplicationId,
                                    targetApplicationId: anchor.application.id,
                                    idMap: restored.idMap
                                })
                            )
                            metahubSourceMappings = restored.idMap
                            metahubRestoreMappingDurable = true
                        }
                    }

                    const importApplications = []
                    for (const target of staged.targets) {
                        const sourceApplication = analysis.applications.find(
                            (candidate) => candidate.sourceApplicationId === target.sourceApplicationId
                        )
                        if (!sourceApplication) throw new Error('SUITE_ARCHIVE_SOURCE_APPLICATION_MAPPING_MISSING')
                        importApplications.push(
                            await runCommittedImportMutation((tx) =>
                                remapSuiteArchiveApplication({
                                    executor: tx,
                                    userId,
                                    targetApplicationId: target.application.id,
                                    operationId: currentPlan.operationId,
                                    archiveSha256: analysis.archiveSha256,
                                    source: sourceApplication,
                                    idMap: metahubSourceMappings,
                                    loadPublishedApplicationSyncContext
                                })
                            )
                        )
                    }
                    const importApplicationsBySourceId = new Map(
                        importApplications.map((sourceApplication) => [sourceApplication.sourceApplicationId, sourceApplication])
                    )

                    const fullyActivatedReplay = staged.targets.every((target) => {
                        if (target.stagedByThisImport) return false
                        const importedApplication = importApplicationsBySourceId.get(target.sourceApplicationId)
                        const receipt = getImportReceipt(target.application)
                        if (
                            !importedApplication ||
                            !receipt ||
                            receipt.operationId !== currentPlan.operationId ||
                            receipt.archiveSha256 !== analysis.archiveSha256 ||
                            receipt.sourceApplicationId !== target.sourceApplicationId ||
                            !isExactInstalledRelease(target.application, importedApplication)
                        ) {
                            return false
                        }
                        if (importedApplication.bundle.manifest.sourceCompositionLock !== null) {
                            return stableJson(receipt.compositionIdMap) === stableJson(importedApplication.compositionIdMap)
                        }
                        return (
                            receipt.compositionIdMap === undefined ||
                            stableJson(receipt.compositionIdMap) === stableJson(importedApplication.compositionIdMap)
                        )
                    })
                    if (fullyActivatedReplay) {
                        await applyDataTransferRecords()
                        await verifySuiteArchiveImportActivation(executor, {
                            userId,
                            operationId: currentPlan.operationId,
                            archiveSha256: analysis.archiveSha256,
                            applicationIds: staged.targets.map(({ application }) => application.id),
                            applicationMappings: staged.targets.map(({ sourceApplicationId, application }) => ({
                                applicationId: application.id,
                                sourceApplicationId
                            })),
                            newlyCreatedApplicationIds: staged.targets
                                .filter(({ createdByThisImport }) => createdByThisImport)
                                .map(({ application }) => application.id),
                            applicationLinks
                        })
                        return res.status(200).json({
                            status: 'already-imported',
                            operationId: currentPlan.operationId,
                            targetApplicationId: targetsBySourceId.get(analysis.selectedApplication.sourceApplicationId)?.application.id,
                            sourceApplicationId: analysis.selectedApplication.sourceApplicationId,
                            archiveSha256: analysis.archiveSha256,
                            applications: staged.targets.map(({ sourceApplicationId, application }) => ({
                                sourceApplicationId,
                                targetApplicationId: application.id
                            })),
                            metahubSourceMappings,
                            applicationLinks: analysis.manifest.applicationLinks ?? [],
                            applicationCompositionMappings: importApplications.map(({ sourceApplicationId, compositionIdMap }) => ({
                                sourceApplicationId,
                                ...compositionIdMap
                            })),
                            publisherAuthenticity: restoredMetahubs?.publisherAuthenticity ?? null,
                            sync: staged.targets.map(({ sourceApplicationId, application }) => ({
                                sourceApplicationId,
                                targetApplicationId: application.id,
                                status: 'already-synced'
                            }))
                        })
                    }

                    const syncResults: Array<{ sourceApplicationId: string; targetApplicationId: string; status: string }> = []
                    const syncExecutor = getDbExecutor()
                    for (const archiveApplication of analysis.applications) {
                        const sourceApplication = importApplicationsBySourceId.get(archiveApplication.sourceApplicationId)
                        if (!sourceApplication) throw new Error('SUITE_ARCHIVE_SOURCE_APPLICATION_MAPPING_MISSING')
                        const target = targetsBySourceId.get(sourceApplication.sourceApplicationId)
                        if (!target) throw new Error('Suite source application has no staged target mapping')
                        // Application schema sync intentionally runs outside the middleware-owned request RLS transaction.
                        // The sync engine persists maintenance state before opening its DDL transaction, so keeping that
                        // row update in the request transaction would make the DDL transaction block on the same row.
                        // Re-authorize every staged target before using the pool-backed sync executor.
                        await ensureApplicationAccess(syncExecutor, userId, target.application.id, ADMIN_ROLES)
                        let installedApplication = await findApplicationCopySource(executor, target.application.id)
                        if (!installedApplication) throw new Error('Staged suite target application disappeared')

                        let syncBody: Record<string, unknown> = { status: 'already-synced' }
                        if (!isExactInstalledRelease(installedApplication, sourceApplication)) {
                            const syncResult = await syncApplicationSchemaFromSource({
                                application: installedApplication,
                                exec: syncExecutor,
                                userId,
                                confirmDestructive: importQuery.confirmDestructive === 'true',
                                source: sourceApplication.syncSource
                            })
                            if (syncResult.statusCode < 200 || syncResult.statusCode >= 300) {
                                if (!(await rollbackMetahubsBeforeFailure())) {
                                    return res.status(503).json({
                                        error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                        status: 'recovery-required',
                                        operationId: currentPlan.operationId
                                    })
                                }
                                console.error('[suiteArchiveImport] application sync failed', {
                                    sourceApplicationId: sourceApplication.sourceApplicationId,
                                    targetApplicationId: target.application.id,
                                    statusCode: syncResult.statusCode,
                                    status: syncResult.body.status ?? 'failed',
                                    message: syncResult.body.message ?? null,
                                    error: syncResult.body.error ?? null,
                                    errors: syncResult.body.errors ?? null
                                })
                                return res.status(syncResult.statusCode >= 500 ? 503 : syncResult.statusCode).json({
                                    error: 'SUITE_ARCHIVE_APPLICATION_SYNC_FAILED',
                                    sourceApplicationId: sourceApplication.sourceApplicationId,
                                    targetApplicationId: target.application.id,
                                    status: syncResult.body.status ?? 'failed',
                                    recoveryRequired: true,
                                    operationId: currentPlan.operationId
                                })
                            }
                            syncBody = syncResult.body
                        }

                        installedApplication = await findApplicationCopySource(executor, target.application.id)
                        if (!installedApplication || !isExactInstalledRelease(installedApplication, sourceApplication)) {
                            if (!(await rollbackMetahubsBeforeFailure())) {
                                return res.status(503).json({
                                    error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                    status: 'recovery-required',
                                    operationId: currentPlan.operationId
                                })
                            }
                            console.error('[suiteArchiveImport] installed release unverifiable', {
                                sourceApplicationId: sourceApplication.sourceApplicationId,
                                targetApplicationId: target.application.id,
                                installed: Boolean(installedApplication)
                            })
                            return res.status(503).json({
                                error: 'SUITE_ARCHIVE_IMPORT_STATE_UNVERIFIED',
                                status: 'recovery-required',
                                sourceApplicationId: sourceApplication.sourceApplicationId,
                                targetApplicationId: target.application.id,
                                operationId: currentPlan.operationId
                            })
                        }

                        if (sourceApplication.bundle.applicationLayoutState) {
                            if (!installedApplication.schemaName || !isValidSchemaName(installedApplication.schemaName)) {
                                throw new Error('SUITE_ARCHIVE_APPLICATION_LAYOUT_SCHEMA_UNAVAILABLE')
                            }
                            await restoreApplicationLayoutArchiveState({
                                executor: syncExecutor,
                                schemaName: installedApplication.schemaName,
                                applicationId: installedApplication.id,
                                userId,
                                snapshot: sourceApplication.bundle.applicationLayoutState
                            })
                        }

                        const receiptSaved = await writeImportReceipt(
                            executor,
                            installedApplication,
                            userId,
                            currentPlan,
                            sourceApplication,
                            importApplicationsBySourceId.get(sourceApplication.sourceApplicationId)!.compositionIdMap,
                            sourceApplication.sourceApplicationId === analysis.operationSourceApplicationId ? metahubSourceMappings : null
                        )
                        if (!receiptSaved) {
                            if (!(await rollbackMetahubsBeforeFailure())) {
                                return res.status(503).json({
                                    error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                    status: 'recovery-required',
                                    operationId: currentPlan.operationId
                                })
                            }
                            console.error('[suiteArchiveImport] receipt not persisted', {
                                sourceApplicationId: sourceApplication.sourceApplicationId,
                                targetApplicationId: target.application.id
                            })
                            return res.status(503).json({
                                error: 'IMPORT_COMPLETION_RECEIPT_NOT_PERSISTED',
                                status: 'recovery-required',
                                sourceApplicationId: sourceApplication.sourceApplicationId,
                                operationId: currentPlan.operationId
                            })
                        }
                        syncResults.push({
                            sourceApplicationId: sourceApplication.sourceApplicationId,
                            targetApplicationId: target.application.id,
                            status: String(syncBody.status ?? 'synced')
                        })
                    }

                    await applyDataTransferRecords()

                    for (const target of staged.targets) {
                        const sourceApplication = importApplicationsBySourceId.get(target.sourceApplicationId)
                        const verified = await findApplicationCopySource(executor, target.application.id)
                        const receipt = verified ? getImportReceipt(verified) : null
                        if (
                            !sourceApplication ||
                            !verified ||
                            !isExactInstalledRelease(verified, sourceApplication) ||
                            receipt?.operationId !== currentPlan.operationId ||
                            receipt.archiveSha256 !== analysis.archiveSha256 ||
                            receipt.sourceApplicationId !== target.sourceApplicationId
                        ) {
                            if (!(await rollbackMetahubsBeforeFailure())) {
                                return res.status(503).json({
                                    error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                    status: 'recovery-required',
                                    operationId: currentPlan.operationId
                                })
                            }
                            console.error('[suiteArchiveImport] receipts incomplete', {
                                sourceApplicationId: target.sourceApplicationId,
                                targetApplicationId: target.application.id,
                                hasSourceApplication: Boolean(sourceApplication),
                                hasVerifiedApplication: Boolean(verified),
                                exactInstalledRelease: Boolean(
                                    sourceApplication && verified && isExactInstalledRelease(verified, sourceApplication)
                                ),
                                receiptOperationMatches: receipt?.operationId === currentPlan.operationId,
                                receiptArchiveMatches: receipt?.archiveSha256 === analysis.archiveSha256,
                                receiptSourceMatches: receipt?.sourceApplicationId === target.sourceApplicationId
                            })
                            return res.status(503).json({
                                error: 'SUITE_ARCHIVE_IMPORT_RECEIPTS_INCOMPLETE',
                                status: 'recovery-required',
                                sourceApplicationId: target.sourceApplicationId,
                                operationId: currentPlan.operationId
                            })
                        }
                    }

                    await activateSuiteArchiveImportTargets(executor, {
                        userId,
                        operationId: currentPlan.operationId,
                        archiveSha256: analysis.archiveSha256,
                        applicationIds: staged.targets.map(({ application }) => application.id),
                        applicationMappings: staged.targets.map(({ sourceApplicationId, application }) => ({
                            applicationId: application.id,
                            sourceApplicationId
                        })),
                        applicationLinks,
                        newlyCreatedApplicationIds: staged.targets
                            .filter(({ createdByThisImport }) => createdByThisImport)
                            .map(({ application }) => application.id)
                    })

                    for (const target of staged.targets) {
                        const sourceApplication = importApplicationsBySourceId.get(target.sourceApplicationId)
                        const activated = await findApplicationCopySource(executor, target.application.id)
                        if (
                            !sourceApplication ||
                            !activated ||
                            !isExactInstalledRelease(activated, sourceApplication) ||
                            activated.settings?.suiteArchiveImportStaging !== undefined ||
                            (target.createdByThisImport && !activated.showInAppList)
                        ) {
                            if (!(await rollbackMetahubsBeforeFailure())) {
                                return res.status(503).json({
                                    error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                    status: 'recovery-required',
                                    operationId: currentPlan.operationId
                                })
                            }
                            console.error('[suiteArchiveImport] activation unverifiable', {
                                sourceApplicationId: target.sourceApplicationId,
                                targetApplicationId: target.application.id,
                                hasSourceApplication: Boolean(sourceApplication),
                                hasActivatedApplication: Boolean(activated),
                                exactInstalledRelease: Boolean(
                                    sourceApplication && activated && isExactInstalledRelease(activated, sourceApplication)
                                ),
                                stagingMarkerPresent: activated?.settings?.suiteArchiveImportStaging !== undefined,
                                visibleWhenCreated: target.createdByThisImport ? activated?.showInAppList === true : true
                            })
                            return res.status(503).json({
                                error: 'SUITE_ARCHIVE_IMPORT_ACTIVATION_UNVERIFIED',
                                status: 'recovery-required',
                                sourceApplicationId: target.sourceApplicationId,
                                targetApplicationId: target.application.id,
                                operationId: currentPlan.operationId
                            })
                        }
                    }

                    return res.status(200).json({
                        status: 'imported',
                        operationId: currentPlan.operationId,
                        targetApplicationId: targetsBySourceId.get(analysis.selectedApplication.sourceApplicationId)?.application.id,
                        sourceApplicationId: analysis.selectedApplication.sourceApplicationId,
                        archiveSha256: analysis.archiveSha256,
                        applications: staged.targets.map(({ sourceApplicationId, application }) => ({
                            sourceApplicationId,
                            targetApplicationId: application.id
                        })),
                        metahubSourceMappings: restoredMetahubs?.idMap ?? null,
                        applicationLinks: analysis.manifest.applicationLinks ?? [],
                        applicationCompositionMappings: importApplications.map(({ sourceApplicationId, compositionIdMap }) => ({
                            sourceApplicationId,
                            ...compositionIdMap
                        })),
                        publisherAuthenticity: restoredMetahubs?.publisherAuthenticity ?? null,
                        sync: syncResults
                    })
                } catch (error) {
                    console.error('[suiteArchiveImport] apply failed', {
                        error: error instanceof Error ? error.message : typeof error,
                        code: typeof asRecord(error)?.code === 'string' ? asRecord(error)?.code : null,
                        recoveryState: typeof asRecord(error)?.recoveryState === 'string' ? asRecord(error)?.recoveryState : null,
                        causeCode: typeof asRecord(error)?.causeCode === 'string' ? asRecord(error)?.causeCode : null,
                        causeName: typeof asRecord(error)?.causeName === 'string' ? asRecord(error)?.causeName : null,
                        causeRecoveryState:
                            typeof asRecord(error)?.causeRecoveryState === 'string' &&
                            /^[a-z0-9-]{1,96}$/u.test(asRecord(error)?.causeRecoveryState as string)
                                ? asRecord(error)?.causeRecoveryState
                                : null,
                        rollbackErrorCode:
                            typeof asRecord(error)?.rollbackErrorCode === 'string' ? asRecord(error)?.rollbackErrorCode : null,
                        rollbackErrorName:
                            typeof asRecord(error)?.rollbackErrorName === 'string' ? asRecord(error)?.rollbackErrorName : null,
                        statusCode: statusOf(error) ?? null
                    })
                    if (stagingStarted) {
                        const recovery = asRecord(error)
                        const recoveryState = recovery?.recoveryState
                        if (typeof recoveryState === 'string') {
                            if (!metahubRestoreMappingDurable && !(await rollbackMetahubsBeforeFailure())) {
                                return res.status(503).json({
                                    error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                    status: 'recovery-required',
                                    recoveryState: 'metahub-rollback-unverified',
                                    operationId: plan.operationId
                                })
                            }
                            return res.status(statusOf(error) ?? 409).json({
                                error: typeof recovery?.code === 'string' ? recovery.code : 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                status: 'recovery-required',
                                recoveryState,
                                operationId: plan.operationId
                            })
                        }
                        if (metahubRestoreStarted && !metahubRestoreMappingDurable) {
                            if (!(await rollbackMetahubsBeforeFailure())) {
                                return res.status(503).json({
                                    error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                    status: 'recovery-required',
                                    recoveryState: 'metahub-rollback-unverified',
                                    operationId: plan.operationId
                                })
                            }
                            return res.status(503).json({
                                error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                status: 'recovery-required',
                                recoveryState: 'metahub-restore-outcome-unknown',
                                operationId: plan.operationId
                            })
                        }
                        if (!(await rollbackMetahubsBeforeFailure())) {
                            return res.status(503).json({
                                error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                                status: 'recovery-required',
                                operationId: plan.operationId
                            })
                        }
                        return res.status(503).json({
                            error: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
                            status: 'recovery-required',
                            operationId: plan.operationId
                        })
                    }
                    throw error
                } finally {
                    // Keep the request-scoped advisory locks until the response finalizes its RLS transaction.
                    if (stagingStarted) await waitForRlsRequestTransactionCleanup(res)
                }
            })
        }
    }
}
