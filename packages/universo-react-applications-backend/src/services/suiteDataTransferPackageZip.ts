import {
    MAX_SUITE_DATA_TRANSFER_FILE_RECORDS,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_FILES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_COMPRESSED_BYTES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES,
    suiteDataTransferManifestSchema,
    suiteDataTransferPackageSchema,
    type SuiteDataTransferManifest,
    type SuiteDataTransferPackage
} from '@teknokomo/platformo-react-contracts/archive'
import { readBoundedZipArchive, SuiteArchiveZipError, SUITE_ARCHIVE_ZIP_LIMITS, type BoundedZipArchiveReadResult } from './suiteArchiveZip'

export interface SuiteDataTransferPackageZipReadResult extends BoundedZipArchiveReadResult<SuiteDataTransferPackage> {
    readonly dataManifests: ReadonlyMap<string, SuiteDataTransferManifest>
    readonly dataFileRecordCounts: ReadonlyMap<string, number>
}

const parsePackageManifest = (value: unknown): SuiteDataTransferPackage => {
    const parsed = suiteDataTransferPackageSchema.safeParse(value)
    if (!parsed.success) throw new SuiteArchiveZipError('INVALID_MANIFEST', 'The data-transfer package manifest is invalid')
    return parsed.data
}

const failInvalidPackage = (message: string): never => {
    throw new SuiteArchiveZipError('INVALID_MANIFEST', message)
}

const parseDataManifest = (bytes: Uint8Array): SuiteDataTransferManifest => {
    let value: unknown
    try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as unknown
    } catch {
        return failInvalidPackage('A data-transfer manifest is not valid UTF-8 JSON')
    }

    const parsed = suiteDataTransferManifestSchema.safeParse(value)
    if (!parsed.success) return failInvalidPackage('A data-transfer manifest failed strict validation')
    return parsed.data
}

const countJsonlRecords = (bytes: Uint8Array): number => {
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        return failInvalidPackage('A JSONL dataset is not valid UTF-8')
    }

    if (text.length === 0) return failInvalidPackage('A JSONL dataset cannot be empty')

    let recordCount = 0
    let start = 0
    while (start < text.length) {
        const newline = text.indexOf('\n', start)
        const end = newline < 0 ? text.length : newline
        const line = text.slice(start, end).replace(/\r$/u, '')
        if (line.length === 0) return failInvalidPackage('A JSONL dataset cannot contain blank records')

        let record: unknown
        try {
            record = JSON.parse(line) as unknown
        } catch {
            return failInvalidPackage('A JSONL dataset contains an invalid JSON record')
        }
        if (record === null || typeof record !== 'object' || Array.isArray(record)) {
            return failInvalidPackage('Each JSONL dataset record must be a JSON object')
        }

        recordCount += 1
        if (recordCount > MAX_SUITE_DATA_TRANSFER_FILE_RECORDS) {
            return failInvalidPackage('A JSONL dataset exceeds its record limit')
        }

        if (newline < 0 || newline === text.length - 1) break
        start = newline + 1
    }

    return recordCount
}

const sourceReleaseMatches = (
    left: SuiteDataTransferPackage['applications'][number]['sourceRelease'],
    right: SuiteDataTransferManifest['snapshot']['sourceRelease']
): boolean =>
    left.releaseVersion === right.releaseVersion && left.sourceKind === right.sourceKind && left.snapshotHash === right.snapshotHash

const sourceSnapshotMatches = (
    left: SuiteDataTransferPackage['applications'][number]['sourceSnapshot'],
    right: SuiteDataTransferManifest['snapshot']
): boolean =>
    left.snapshotId === right.snapshotId &&
    left.sourceSnapshotId === right.sourceSnapshotId &&
    left.sourceSnapshotSha256 === right.sourceSnapshotSha256 &&
    left.consistency === right.consistency

const validateDataTransferContents = (
    archive: BoundedZipArchiveReadResult<SuiteDataTransferPackage>
): SuiteDataTransferPackageZipReadResult => {
    const applicationBindings = new Map(archive.manifest.applications.map((application) => [application.sourceApplicationId, application]))
    const dataFileDeclarations = new Map(
        archive.manifest.files
            .filter((file) => file.kind === 'jsonl-dataset')
            .map((file) => [`${file.sourceApplicationId}\u0000${file.sourceDataFileId}`, file])
    )
    const dataFileCountsByApplication = new Map<string, number>()
    for (const file of archive.manifest.files) {
        if (file.kind === 'jsonl-dataset') {
            dataFileCountsByApplication.set(file.sourceApplicationId, (dataFileCountsByApplication.get(file.sourceApplicationId) ?? 0) + 1)
        }
    }

    const dataManifests = new Map<string, SuiteDataTransferManifest>()
    const dataFileRecordCounts = new Map<string, number>()

    for (const file of archive.manifest.files) {
        if (file.kind !== 'data-transfer-manifest-v1') continue
        const bytes = archive.files.get(file.path)
        if (!bytes) return failInvalidPackage('A declared data-transfer manifest is missing from the ZIP archive')

        const dataManifest = parseDataManifest(bytes)
        const application = applicationBindings.get(file.sourceApplicationId)
        if (
            !application ||
            dataManifest.snapshot.sourceApplicationId !== file.sourceApplicationId ||
            !sourceSnapshotMatches(application.sourceSnapshot, dataManifest.snapshot) ||
            !sourceReleaseMatches(application.sourceRelease, dataManifest.snapshot.sourceRelease)
        ) {
            return failInvalidPackage('A data-transfer manifest does not match its application source snapshot and release binding')
        }
        dataManifests.set(file.sourceApplicationId, dataManifest)

        const matchedDataFiles = new Set<string>()
        for (const dataFile of dataManifest.files) {
            const identity = `${file.sourceApplicationId}\u0000${dataFile.sourceDataFileId}`
            const packageFile = dataFileDeclarations.get(identity)
            const expectedPath = `applications/${file.sourceApplicationId}/${dataFile.path}`
            if (
                !packageFile ||
                packageFile.path !== expectedPath ||
                packageFile.datasetKey !== dataFile.datasetKey ||
                packageFile.sourceDatasetId !== dataFile.sourceDatasetId ||
                packageFile.size !== dataFile.size ||
                packageFile.sha256 !== dataFile.sha256 ||
                packageFile.recordCount !== dataFile.recordCount
            ) {
                return failInvalidPackage('A JSONL dataset does not match its data-transfer manifest declaration')
            }

            const payload = archive.files.get(packageFile.path)
            if (!payload) return failInvalidPackage('A declared JSONL dataset is missing from the ZIP archive')
            const actualRecordCount = countJsonlRecords(payload)
            if (actualRecordCount !== packageFile.recordCount) {
                return failInvalidPackage('A JSONL dataset does not match its declared record count')
            }

            matchedDataFiles.add(packageFile.path)
            dataFileRecordCounts.set(packageFile.path, actualRecordCount)
        }

        if (matchedDataFiles.size !== (dataFileCountsByApplication.get(file.sourceApplicationId) ?? 0)) {
            return failInvalidPackage('The package contains JSONL datasets not declared by its data-transfer manifest')
        }
    }

    const declaredDataManifestCount = archive.manifest.files.filter((file) => file.kind === 'data-transfer-manifest-v1').length
    if (dataManifests.size !== archive.manifest.applications.length || declaredDataManifestCount !== archive.manifest.applications.length) {
        return failInvalidPackage('The package is missing a data-transfer manifest for an application')
    }

    const configurationFile = archive.manifest.files.find((file) => file.kind === 'configuration-suite-archive-v1')
    if (!configurationFile || !archive.files.has(configurationFile.path)) {
        return failInvalidPackage('The package is missing its configuration-only suite archive')
    }

    return { ...archive, dataManifests, dataFileRecordCounts }
}

/** Validate every outer entry and JSONL row count before callers inspect the nested configuration archive. */
export const readSuiteDataTransferPackageZip = async (archiveBytes: Uint8Array): Promise<SuiteDataTransferPackageZipReadResult> => {
    const archive = await readBoundedZipArchive(
        archiveBytes,
        parsePackageManifest,
        (manifest) => ({
            files: manifest.files,
            totalCompressedBytes: manifest.totals.compressedByteCount,
            totalUncompressedBytes: manifest.totals.byteCount
        }),
        {
            compressedArchiveBytes: Math.min(
                MAX_SUITE_DATA_TRANSFER_PACKAGE_COMPRESSED_BYTES,
                SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes
            ),
            uncompressedBytes: Math.min(
                MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES + MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES,
                SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes + MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES
            ),
            manifestBytes: MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES,
            fileBytes: MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES,
            files: MAX_SUITE_DATA_TRANSFER_PACKAGE_FILES
        }
    )

    return validateDataTransferContents(archive)
}
