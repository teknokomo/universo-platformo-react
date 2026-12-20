import { createHash } from 'node:crypto'
import { suiteArchiveManifestSchema } from '@teknokomo/platformo-react-contracts/archive'
import type { DbExecutor } from '@universo-react/utils'
import type { ApplicationSchemaSyncSource } from '../routes/sync/syncTypes'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { buildApplicationSyncSourceFromBundle } from '../routes/sync/syncReleaseBundleSources'
import { readSuiteArchiveZip, SuiteArchiveZipError, SUITE_ARCHIVE_ZIP_LIMITS } from './suiteArchiveZip'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'
import { verifySuiteArchiveHostTrust } from './suiteArchiveImportHostTrust'
import { SuiteArchiveImportValidationError } from './suiteArchiveImportContracts'
import type { JsonRecord, SuiteArchiveImportAnalysis, SuiteArchiveImportApplicationAnalysis } from './suiteArchiveImportContracts'
import { addBlocker, asArray, asRecord, sha256, stableJson } from './suiteArchiveImportValidationUtils'
import { assertNoDuplicateJsonObjectKeys, parseReleaseBundle } from './suiteArchiveImportPayloadValidation'
import {
    getApplicationLockSources,
    validateSuiteArchiveSourceGraphProjection,
    validateMetahubSnapshotFiles
} from './suiteArchiveImportSourceValidation'
import {
    validateArchiveLocks,
    validateApplicationItem,
    validateFileDeclaration,
    validateManifestCategories
} from './suiteArchiveImportManifestValidation'

export { SuiteArchiveImportValidationError } from './suiteArchiveImportContracts'
export type {
    SuiteArchiveImportAnalysis,
    SuiteArchiveImportApplicationAnalysis,
    SuiteArchiveImportMetahubSnapshot,
    SuiteArchiveMetahubRestoreHost,
    SuiteArchiveMetahubRestoreIdMap,
    SuiteArchiveMetahubRestoreIdMappings,
    SuiteArchiveMetahubRestoreJournalEntry,
    SuiteArchiveMetahubRestoreResult
} from './suiteArchiveImportContracts'
export { validateSuiteArchiveSourceGraphProjection }

export const createSuiteArchiveImportOperationId = (input: {
    targetApplicationId: string
    sourceApplicationId: string
    archiveSha256: string
}): string =>
    createHash('sha256')
        .update(`suite-archive-import/v1\u0000${input.targetApplicationId}\u0000${input.sourceApplicationId}\u0000${input.archiveSha256}`)
        .digest('hex')

export const calculateSuiteArchiveImportPreviewFingerprint = (input: {
    archiveSha256: string
    sourceApplicationId: string
    targetApplication: {
        id: string
        version: number
        updatedAt: Date
        schemaName: string | null
        schemaStatus: string | null
        schemaError: string | null
        schemaSnapshot: Record<string, unknown> | null
        lastSyncedPublicationVersionId: string | null
        installedReleaseMetadata?: Record<string, unknown> | null
        appStructureVersion: number | null
    }
}): string => {
    const { targetApplication } = input
    const targetState = {
        id: targetApplication.id,
        version: targetApplication.version,
        updatedAt: targetApplication.updatedAt,
        schemaName: targetApplication.schemaName,
        schemaStatus: targetApplication.schemaStatus,
        schemaError: targetApplication.schemaError,
        schemaSnapshot: targetApplication.schemaSnapshot,
        lastSyncedPublicationVersionId: targetApplication.lastSyncedPublicationVersionId,
        installedReleaseMetadata: targetApplication.installedReleaseMetadata ?? null,
        appStructureVersion: targetApplication.appStructureVersion
    }
    return createHash('sha256')
        .update(stableJson({ archiveSha256: input.archiveSha256, sourceApplicationId: input.sourceApplicationId, targetState }))
        .digest('hex')
}

export const analyzeSuiteArchiveForImport = async (
    archiveBytes: Uint8Array,
    selectedSourceApplicationId: string | undefined,
    hostTrust?: {
        executor?: Pick<DbExecutor, 'query'>
        productRuntimeAdapterRegistry?: ProductRuntimeAdapterRegistry
        metahubRestoreHostAvailable?: boolean
    }
): Promise<SuiteArchiveImportAnalysis> => {
    if (!(archiveBytes instanceof Uint8Array) || archiveBytes.byteLength === 0) {
        throw new SuiteArchiveImportValidationError(400, 'ARCHIVE_BODY_REQUIRED')
    }
    if (archiveBytes.byteLength > SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes) {
        throw new SuiteArchiveImportValidationError(413, 'SUITE_ARCHIVE_SIZE_LIMIT_EXCEEDED')
    }

    let readArchive: Awaited<ReturnType<typeof readSuiteArchiveZip>>
    try {
        readArchive = await readSuiteArchiveZip(archiveBytes, (value) => suiteArchiveManifestSchema.parse(value))
    } catch (error) {
        if (error instanceof SuiteArchiveZipError && error.code === 'ARCHIVE_TOO_LARGE') {
            throw new SuiteArchiveImportValidationError(413, 'SUITE_ARCHIVE_SIZE_LIMIT_EXCEEDED')
        }
        if (error instanceof SuiteArchiveZipError) {
            throw new SuiteArchiveImportValidationError(422, `SUITE_ARCHIVE_${error.code}`)
        }
        throw error
    }

    const manifest = readArchive.manifest
    const manifestText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readArchive.manifestBytes)
    assertNoDuplicateJsonObjectKeys(manifestText, 'DUPLICATE_SUITE_ARCHIVE_MANIFEST_KEY', 'ARCHIVE_MANIFEST_COMPLEXITY_LIMIT_EXCEEDED')
    const manifestRecord = asRecord(manifest)
    if (!manifestRecord) throw new SuiteArchiveImportValidationError(422, 'INVALID_SUITE_ARCHIVE_MANIFEST')
    const blockers: SuiteArchiveImportBlocker[] = []
    const trustedProductIds = new Set<string>()
    validateArchiveLocks(manifestRecord, blockers)
    blockers.push(
        ...(await verifySuiteArchiveHostTrust({
            manifest,
            executor: hostTrust?.executor,
            productRuntimeAdapterRegistry: hostTrust?.productRuntimeAdapterRegistry,
            trustedProductIds
        }))
    )
    validateManifestCategories(manifestRecord, blockers)
    blockers.push(...validateSuiteArchiveSourceGraphProjection(manifestRecord))
    const applicationItems = asArray(manifestRecord.applications)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
    if (applicationItems.length === 0) throw new SuiteArchiveImportValidationError(422, 'ARCHIVE_HAS_NO_APPLICATIONS')
    const fileDeclarations = asArray(manifestRecord.files)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
    const appFiles = fileDeclarations.filter((file) => file.kind === 'application-release')
    if (appFiles.length !== applicationItems.length) {
        throw new SuiteArchiveImportValidationError(422, 'APPLICATION_FILE_INVENTORY_MISMATCH')
    }
    for (const file of fileDeclarations) {
        const path = file.path
        if (
            typeof path !== 'string' ||
            path.length > SUITE_ARCHIVE_ZIP_LIMITS.pathLength ||
            path.split('/').length > SUITE_ARCHIVE_ZIP_LIMITS.pathDepth
        ) {
            throw new SuiteArchiveImportValidationError(422, 'ARCHIVE_PATH_LIMIT_EXCEEDED')
        }
        if (!/^applications\/[0-9]{6}\/release\.json$/u.test(path) && file.kind === 'application-release') {
            throw new SuiteArchiveImportValidationError(422, 'UNEXPECTED_APPLICATION_RELEASE_PATH')
        }
        const bytes = typeof path === 'string' ? readArchive.files.get(path) : undefined
        if (!bytes) throw new SuiteArchiveImportValidationError(422, 'ARCHIVE_FILE_INVENTORY_MISMATCH')
        validateFileDeclaration(file, bytes, blockers)
    }

    const metahubSnapshots = validateMetahubSnapshotFiles(manifest, fileDeclarations, readArchive.files, blockers, {
        productRuntimeAdapterRegistry: hostTrust?.productRuntimeAdapterRegistry,
        trustedProductIds
    })

    const applicationAnalyses: SuiteArchiveImportApplicationAnalysis[] = []
    for (const item of applicationItems) {
        const sourceApplicationId = item.sourceApplicationId
        if (typeof sourceApplicationId !== 'string') throw new SuiteArchiveImportValidationError(422, 'INVALID_APPLICATION_IDENTITY')
        const matchingFiles = appFiles.filter((file) => file.sourceId === sourceApplicationId)
        if (matchingFiles.length !== 1) throw new SuiteArchiveImportValidationError(422, 'APPLICATION_FILE_IDENTITY_MISMATCH')
        const file = matchingFiles[0]!
        const path = file.path as string
        const bytes = readArchive.files.get(path)
        if (!bytes) throw new SuiteArchiveImportValidationError(422, 'ARCHIVE_FILE_INVENTORY_MISMATCH')

        const bundle = parseReleaseBundle(bytes, blockers)
        validateApplicationItem(item, file, bundle, blockers, Boolean(hostTrust?.metahubRestoreHostAvailable))
        let syncSource: ApplicationSchemaSyncSource
        try {
            syncSource = buildApplicationSyncSourceFromBundle(bundle)
        } catch {
            throw new SuiteArchiveImportValidationError(422, 'RELEASE_BUNDLE_ARTIFACT_VALIDATION_FAILED')
        }
        const bundleSourceKind = asRecord(bundle.manifest)?.sourceKind
        applicationAnalyses.push({
            sourceApplicationId,
            applicationKey: String(item.applicationKey),
            sourceKind: bundleSourceKind === 'publication' ? 'publication' : 'application',
            bundle,
            syncSource
        })
    }

    const selectedApplication =
        selectedSourceApplicationId === undefined
            ? applicationAnalyses[0]
            : applicationAnalyses.find(({ sourceApplicationId }) => sourceApplicationId === selectedSourceApplicationId)
    if (!selectedApplication) throw new SuiteArchiveImportValidationError(400, 'SELECTED_SOURCE_APPLICATION_NOT_FOUND')

    if (asArray(manifestRecord.metahubs).length > 0 && !hostTrust?.metahubRestoreHostAvailable) {
        addBlocker(
            blockers,
            'METAHUB_IMPORT_HOST_SERVICE_UNAVAILABLE',
            'The suite importer requires the metahub restore host adapter to remap source, publication, and version identities.'
        )
    }

    const archiveSha256 = sha256(archiveBytes)
    const categories = asArray(manifestRecord.dataCategories)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
        .map((item) => ({
            category: String(item.category),
            state: String(item.state),
            itemCount: Number(item.itemCount)
        }))
    const selectedApplicationItem = applicationItems.find((item) => item.sourceApplicationId === selectedApplication.sourceApplicationId)
    const selectedSourceIds = new Set(
        selectedApplicationItem
            ? getApplicationLockSources(selectedApplicationItem)
                  .map((source) => source.sourceId)
                  .filter((sourceId): sourceId is string => typeof sourceId === 'string')
            : []
    )
    const allSourceIds = new Set(
        applicationItems.flatMap((application) =>
            getApplicationLockSources(application)
                .map((source) => source.sourceId)
                .filter((sourceId): sourceId is string => typeof sourceId === 'string')
        )
    )
    const selectedMetahubFileCount = fileDeclarations.filter(
        (file) => file.kind === 'metahub-snapshot' && typeof file.sourceId === 'string' && selectedSourceIds.has(file.sourceId)
    ).length
    const includedClasses = [
        'application-schema',
        ...(applicationAnalyses.some(({ sourceKind }) => sourceKind === 'publication') ? ['publication-source-lock'] : []),
        ...(allSourceIds.size > 0 ? ['metahub-publication-snapshots'] : [])
    ]

    return {
        archiveSha256,
        trustedProductIds: [...trustedProductIds].sort(),
        operationSourceApplicationId: selectedApplication.sourceApplicationId,
        manifest,
        selectedApplication,
        applications: applicationAnalyses,
        metahubs: metahubSnapshots,
        applicationCount: applicationItems.length,
        metahubCount: asArray(manifestRecord.metahubs).length,
        fileCount: fileDeclarations.length,
        selectedFileCount:
            appFiles.filter((file) => file.sourceId === selectedApplication.sourceApplicationId).length + selectedMetahubFileCount,
        includedClasses,
        excludedCategories: categories.filter(({ state, itemCount }) => itemCount === 0 && state !== 'present-empty'),
        blockers
    }
}
