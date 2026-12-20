import { createHash } from 'node:crypto'
import {
    MAX_SUITE_DATA_TRANSFER_FILE_BYTES,
    MAX_SUITE_DATA_TRANSFER_FILE_RECORDS,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_APPLICATIONS,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_COMPRESSED_BYTES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_DATA_MANIFEST_BYTES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_FILES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES,
    MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES,
    SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
    SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_PATH,
    SUITE_DATA_TRANSFER_PACKAGE_VERSION,
    suiteDataTransferManifestSchema,
    suiteDataTransferPackageSchema,
    type SuiteDataTransferManifest,
    type SuiteDataTransferPackage
} from '@teknokomo/platformo-react-contracts/archive'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { SuiteArchiveZipError, SUITE_ARCHIVE_ZIP_LIMITS } from './suiteArchiveZip'

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

type PackageApplication = SuiteDataTransferPackage['applications'][number]

export interface SuiteDataTransferPackageZipApplicationInput {
    readonly sourceApplicationId: PackageApplication['sourceApplicationId']
    readonly sourceRelease: PackageApplication['sourceRelease']
    readonly sourceSnapshot: PackageApplication['sourceSnapshot']
}

export interface SuiteDataTransferPackageZipDatasetInput {
    readonly datasetKey: string
    readonly sourceDatasetId: string
    readonly bytes: Uint8Array
    readonly recordCount: number
}

export interface SuiteDataTransferPackageZipDataManifestInput {
    readonly sourceApplicationId: string
    readonly manifest: SuiteDataTransferManifest
    readonly datasets: readonly SuiteDataTransferPackageZipDatasetInput[]
}

export interface SuiteDataTransferPackageZipWriterInput {
    readonly configurationArchive: Uint8Array
    readonly applications: readonly SuiteDataTransferPackageZipApplicationInput[]
    readonly dataManifests: readonly SuiteDataTransferPackageZipDataManifestInput[]
}

export interface SuiteDataTransferPackageZipWriteResult {
    readonly archive: Uint8Array
    readonly manifest: SuiteDataTransferPackage
}

type PendingPackageFile =
    | {
          readonly path: string
          readonly kind: 'configuration-suite-archive-v1'
          readonly bytes: Uint8Array
      }
    | {
          readonly path: string
          readonly kind: 'data-transfer-manifest-v1'
          readonly sourceApplicationId: string
          readonly bytes: Uint8Array
      }
    | {
          readonly path: string
          readonly kind: 'jsonl-dataset'
          readonly sourceApplicationId: string
          readonly datasetKey: string
          readonly sourceDatasetId: string
          readonly sourceDataFileId: string
          readonly recordCount: number
          readonly bytes: Uint8Array
      }

interface ZipEntryMetadata {
    readonly filename: string
    readonly compressedSize: number
    readonly uncompressedSize: number
}

const fail = (code: ConstructorParameters<typeof SuiteArchiveZipError>[0], message: string): never => {
    throw new SuiteArchiveZipError(code, message)
}

const comparePaths = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const assertExactKeys = (value: unknown, keys: readonly string[], label: string): void => {
    if (!isRecord(value)) fail('INVALID_INPUT', `${label} must be an object`)
    const actual = Object.keys(value as Record<string, unknown>)
    if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) {
        fail('INVALID_INPUT', `${label} contains missing or unsupported fields`)
    }
}

const assertByteArray = (value: unknown, label: string): void => {
    if (!(value instanceof Uint8Array)) fail('INVALID_INPUT', `${label} must be a Uint8Array`)
}

const matchesRelease = (
    left: PackageApplication['sourceRelease'],
    right: SuiteDataTransferManifest['snapshot']['sourceRelease']
): boolean =>
    left.releaseVersion === right.releaseVersion && left.sourceKind === right.sourceKind && left.snapshotHash === right.snapshotHash

const matchesSnapshot = (left: PackageApplication['sourceSnapshot'], right: SuiteDataTransferManifest['snapshot']): boolean =>
    left.snapshotId === right.snapshotId &&
    left.sourceSnapshotId === right.sourceSnapshotId &&
    left.sourceSnapshotSha256 === right.sourceSnapshotSha256 &&
    left.consistency === right.consistency

const countJsonlRecords = (bytes: Uint8Array): number => {
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        return fail('INVALID_INPUT', 'A JSONL dataset must contain valid UTF-8')
    }

    if (text.length === 0) return fail('INVALID_INPUT', 'A JSONL dataset cannot be empty')

    let recordCount = 0
    let start = 0
    while (start < text.length) {
        const newline = text.indexOf('\n', start)
        const end = newline < 0 ? text.length : newline
        const line = text.slice(start, end).replace(/\r$/u, '')
        if (line.length === 0) return fail('INVALID_INPUT', 'A JSONL dataset cannot contain blank records')

        let value: unknown
        try {
            value = JSON.parse(line) as unknown
        } catch {
            return fail('INVALID_INPUT', 'A JSONL dataset contains invalid JSON')
        }
        if (!isRecord(value)) return fail('INVALID_INPUT', 'Each JSONL dataset record must be a JSON object')

        recordCount += 1
        if (recordCount > MAX_SUITE_DATA_TRANSFER_FILE_RECORDS) {
            return fail('ENTRY_LIMIT_EXCEEDED', 'A JSONL dataset exceeds its record-count limit')
        }

        if (newline < 0 || newline === text.length - 1) break
        start = newline + 1
    }

    return recordCount
}

const validateApplicationBindings = (
    applications: readonly SuiteDataTransferPackageZipApplicationInput[],
    dataManifests: readonly SuiteDataTransferPackageZipDataManifestInput[]
): Array<{
    readonly application: PackageApplication
    readonly manifest: SuiteDataTransferManifest
    readonly datasets: readonly SuiteDataTransferPackageZipDatasetInput[]
}> => {
    if (
        !Array.isArray(applications) ||
        applications.length === 0 ||
        applications.length > MAX_SUITE_DATA_TRANSFER_PACKAGE_APPLICATIONS ||
        !Array.isArray(dataManifests) ||
        dataManifests.length !== applications.length
    ) {
        fail('INVALID_INPUT', 'Each package application must have exactly one data-transfer manifest')
    }

    const applicationById = new Map<string, SuiteDataTransferPackageZipApplicationInput>()
    for (const application of applications) {
        assertExactKeys(application, ['sourceApplicationId', 'sourceRelease', 'sourceSnapshot'], 'An application entry')
        assertExactKeys(application.sourceRelease, ['releaseVersion', 'sourceKind', 'snapshotHash'], 'An application release')
        assertExactKeys(
            application.sourceSnapshot,
            ['snapshotId', 'sourceSnapshotId', 'sourceSnapshotSha256', 'consistency'],
            'An application snapshot'
        )
        if (typeof application.sourceApplicationId !== 'string' || !UUID_V7_PATTERN.test(application.sourceApplicationId)) {
            fail('INVALID_INPUT', 'Application IDs must be UUID v7 values')
        }
        if (applicationById.has(application.sourceApplicationId)) {
            fail('INVALID_INPUT', 'Application IDs must be unique')
        }
        applicationById.set(application.sourceApplicationId, application)
    }

    const manifestById = new Map<string, SuiteDataTransferPackageZipDataManifestInput>()
    for (const dataManifestInput of dataManifests) {
        assertExactKeys(dataManifestInput, ['sourceApplicationId', 'manifest', 'datasets'], 'A data-manifest entry')
        if (
            typeof dataManifestInput.sourceApplicationId !== 'string' ||
            !Array.isArray(dataManifestInput.datasets) ||
            !applicationById.has(dataManifestInput.sourceApplicationId)
        ) {
            fail('INVALID_INPUT', 'A data-manifest entry must reference a declared application')
        }
        if (manifestById.has(dataManifestInput.sourceApplicationId)) {
            fail('INVALID_INPUT', 'Each application may provide only one data-transfer manifest')
        }

        let parsedManifest: SuiteDataTransferManifest
        try {
            parsedManifest = suiteDataTransferManifestSchema.parse(dataManifestInput.manifest)
        } catch {
            return fail('INVALID_MANIFEST', 'A data-transfer manifest failed strict schema validation')
        }
        manifestById.set(dataManifestInput.sourceApplicationId, { ...dataManifestInput, manifest: parsedManifest })
    }

    return [...applicationById.entries()]
        .sort(([left], [right]) => comparePaths(left, right))
        .map(([sourceApplicationId, applicationInput]) => {
            const dataManifestInput = manifestById.get(sourceApplicationId)
            if (!dataManifestInput) return fail('INVALID_INPUT', 'An application is missing its data-transfer manifest')

            const manifest = dataManifestInput.manifest
            if (
                manifest.snapshot.sourceApplicationId !== sourceApplicationId ||
                !matchesRelease(applicationInput.sourceRelease, manifest.snapshot.sourceRelease) ||
                !matchesSnapshot(applicationInput.sourceSnapshot, manifest.snapshot)
            ) {
                fail('INVALID_MANIFEST', 'A data-transfer manifest does not match its application release and snapshot')
            }

            return {
                application: {
                    sourceApplicationId,
                    manifestPath: `data-manifests/${sourceApplicationId}.json`,
                    sourceRelease: applicationInput.sourceRelease,
                    sourceSnapshot: applicationInput.sourceSnapshot
                },
                manifest,
                datasets: dataManifestInput.datasets
            }
        })
}

const preparePackageFiles = (
    configurationArchive: Uint8Array,
    applications: readonly {
        readonly application: PackageApplication
        readonly manifest: SuiteDataTransferManifest
        readonly datasets: readonly SuiteDataTransferPackageZipDatasetInput[]
    }[]
): PendingPackageFile[] => {
    assertByteArray(configurationArchive, 'The nested configuration archive')
    if (configurationArchive.byteLength === 0) fail('INVALID_INPUT', 'The nested configuration archive cannot be empty')

    const pendingFiles: PendingPackageFile[] = [
        {
            path: SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
            kind: 'configuration-suite-archive-v1',
            bytes: configurationArchive
        }
    ]
    let totalUncompressedBytes = configurationArchive.byteLength
    if (totalUncompressedBytes > MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES) {
        fail('ARCHIVE_TOO_LARGE', 'The data-transfer package exceeds its uncompressed byte limit')
    }

    const addBoundedFile = (file: PendingPackageFile): void => {
        if (pendingFiles.length >= MAX_SUITE_DATA_TRANSFER_PACKAGE_FILES) {
            fail('ENTRY_LIMIT_EXCEEDED', 'The data-transfer package exceeds its file-count limit')
        }
        totalUncompressedBytes += file.bytes.byteLength
        if (!Number.isSafeInteger(totalUncompressedBytes) || totalUncompressedBytes > MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES) {
            fail('ARCHIVE_TOO_LARGE', 'The data-transfer package exceeds its uncompressed byte limit')
        }
        pendingFiles.push(file)
    }

    for (const { application, manifest, datasets } of applications) {
        const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest))
        if (manifestBytes.byteLength > MAX_SUITE_DATA_TRANSFER_PACKAGE_DATA_MANIFEST_BYTES) {
            fail('ARCHIVE_TOO_LARGE', 'A data-transfer manifest exceeds its byte limit')
        }
        addBoundedFile({
            path: application.manifestPath,
            kind: 'data-transfer-manifest-v1',
            sourceApplicationId: application.sourceApplicationId,
            bytes: manifestBytes
        })

        const declarations = [...manifest.files].sort((left, right) => comparePaths(left.path, right.path))
        if (datasets.length !== declarations.length) {
            fail('INVALID_INPUT', 'JSONL dataset inputs must match the data-transfer manifest file inventory')
        }

        for (const dataset of datasets) {
            assertExactKeys(dataset, ['datasetKey', 'sourceDatasetId', 'bytes', 'recordCount'], 'A JSONL dataset input')
            assertByteArray(dataset.bytes, 'JSONL dataset bytes')
            if (dataset.bytes.byteLength === 0 || dataset.bytes.byteLength > MAX_SUITE_DATA_TRANSFER_FILE_BYTES) {
                fail('ARCHIVE_TOO_LARGE', 'A JSONL dataset exceeds its per-file byte limit')
            }
            if (!Number.isSafeInteger(dataset.recordCount) || dataset.recordCount < 1) {
                fail('INVALID_INPUT', 'A JSONL dataset requires a positive record count')
            }

            const actualSha256 = sha256(dataset.bytes)
            const declarationIndex = declarations.findIndex(
                (declaration) =>
                    declaration.datasetKey === dataset.datasetKey &&
                    declaration.sourceDatasetId === dataset.sourceDatasetId &&
                    declaration.size === dataset.bytes.byteLength &&
                    declaration.sha256 === actualSha256 &&
                    declaration.recordCount === dataset.recordCount
            )
            if (declarationIndex < 0) {
                fail('INTEGRITY_MISMATCH', 'A JSONL dataset input does not match its data-manifest declaration')
            }

            const [declaration] = declarations.splice(declarationIndex, 1)
            if (!declaration) fail('INVALID_INPUT', 'A JSONL dataset declaration could not be resolved')
            if (countJsonlRecords(dataset.bytes) !== declaration.recordCount) {
                fail('INTEGRITY_MISMATCH', 'A JSONL dataset record count does not match its declaration')
            }

            addBoundedFile({
                path: `applications/${application.sourceApplicationId}/${declaration.path}`,
                kind: 'jsonl-dataset',
                sourceApplicationId: application.sourceApplicationId,
                datasetKey: declaration.datasetKey,
                sourceDatasetId: declaration.sourceDatasetId,
                sourceDataFileId: declaration.sourceDataFileId,
                recordCount: declaration.recordCount,
                bytes: dataset.bytes
            })
        }

        if (declarations.length > 0) fail('INVALID_INPUT', 'A data-transfer manifest has unmatched JSONL file declarations')
    }

    return pendingFiles.sort((left, right) => comparePaths(left.path, right.path))
}

const createFileDeclaration = (file: PendingPackageFile, compressedSize: number): SuiteDataTransferPackage['files'][number] => {
    const base = {
        path: file.path,
        size: file.bytes.byteLength,
        compressedSize,
        sha256: sha256(file.bytes)
    }
    if (file.kind === 'configuration-suite-archive-v1') {
        return {
            path: SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
            kind: file.kind,
            size: file.bytes.byteLength,
            compressedSize,
            sha256: sha256(file.bytes)
        }
    }
    if (file.kind === 'data-transfer-manifest-v1') {
        return { ...base, kind: file.kind, sourceApplicationId: file.sourceApplicationId }
    }
    return {
        ...base,
        kind: file.kind,
        sourceApplicationId: file.sourceApplicationId,
        datasetKey: file.datasetKey,
        sourceDatasetId: file.sourceDatasetId,
        sourceDataFileId: file.sourceDataFileId,
        recordCount: file.recordCount
    }
}

const validateWrittenEntry = (metadata: ZipEntryMetadata, file: PendingPackageFile): number => {
    if (
        metadata.filename !== file.path ||
        metadata.uncompressedSize !== file.bytes.byteLength ||
        !Number.isSafeInteger(metadata.compressedSize) ||
        metadata.compressedSize < 1
    ) {
        fail('SIZE_MISMATCH', 'A written ZIP entry does not match its input file')
    }
    if (file.bytes.byteLength / metadata.compressedSize > SUITE_ARCHIVE_ZIP_LIMITS.compressionRatio) {
        fail('COMPRESSION_RATIO_EXCEEDED', 'A written ZIP entry exceeds the allowed compression ratio')
    }
    return metadata.compressedSize
}

/** Write a bounded version-1 suite data-transfer package with measured ZIP inventory metadata. */
export const writeSuiteDataTransferPackageZip = async (
    input: SuiteDataTransferPackageZipWriterInput
): Promise<SuiteDataTransferPackageZipWriteResult> => {
    assertExactKeys(input, ['configurationArchive', 'applications', 'dataManifests'], 'The package writer input')
    assertByteArray(input.configurationArchive, 'The nested configuration archive')
    const validatedApplications = validateApplicationBindings(input.applications, input.dataManifests)
    const pendingFiles = preparePackageFiles(input.configurationArchive, validatedApplications)

    const zipOutput = new Uint8ArrayWriter()
    const zipWriter = new ZipWriter(zipOutput)
    const fileDeclarations: SuiteDataTransferPackage['files'][number][] = []
    let totalCompressedBytes = 0
    let totalUncompressedBytes = 0
    let didFail = false
    let closeFailed = false
    let archive: Uint8Array | undefined
    let finalManifest: SuiteDataTransferPackage | undefined

    try {
        for (const file of pendingFiles) {
            const metadata = (await zipWriter.add(file.path, new Uint8ArrayReader(file.bytes), {
                level: 6,
                useCompressionStream: false
            })) as ZipEntryMetadata
            const compressedSize = validateWrittenEntry(metadata, file)
            totalCompressedBytes += compressedSize
            totalUncompressedBytes += file.bytes.byteLength
            if (
                !Number.isSafeInteger(totalCompressedBytes) ||
                totalCompressedBytes > MAX_SUITE_DATA_TRANSFER_PACKAGE_COMPRESSED_BYTES ||
                !Number.isSafeInteger(totalUncompressedBytes) ||
                totalUncompressedBytes > MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES
            ) {
                fail('ARCHIVE_TOO_LARGE', 'The data-transfer package exceeds its aggregate byte limit')
            }
            fileDeclarations.push(createFileDeclaration(file, compressedSize))
        }

        try {
            finalManifest = suiteDataTransferPackageSchema.parse({
                packageVersion: SUITE_DATA_TRANSFER_PACKAGE_VERSION,
                applications: validatedApplications.map(({ application }) => application),
                files: fileDeclarations.sort((left, right) => comparePaths(left.path, right.path)),
                totals: {
                    applicationCount: validatedApplications.length,
                    fileCount: fileDeclarations.length,
                    dataFileCount: fileDeclarations.filter((file) => file.kind === 'jsonl-dataset').length,
                    recordCount: fileDeclarations.reduce(
                        (total, file) => total + (file.kind === 'jsonl-dataset' ? file.recordCount : 0),
                        0
                    ),
                    byteCount: totalUncompressedBytes,
                    compressedByteCount: totalCompressedBytes
                }
            })
        } catch {
            fail('INVALID_MANIFEST', 'The generated data-transfer package manifest failed strict validation')
        }

        const manifestBytes = new TextEncoder().encode(JSON.stringify(finalManifest))
        if (
            manifestBytes.byteLength > MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES ||
            totalUncompressedBytes + manifestBytes.byteLength >
                Math.min(
                    MAX_SUITE_DATA_TRANSFER_PACKAGE_UNCOMPRESSED_BYTES + MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES,
                    SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes + MAX_SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_BYTES
                )
        ) {
            fail('ARCHIVE_TOO_LARGE', 'The generated package manifest exceeds its byte limit')
        }

        const manifestMetadata = (await zipWriter.add(SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_PATH, new Uint8ArrayReader(manifestBytes), {
            level: 6,
            useCompressionStream: false
        })) as ZipEntryMetadata
        if (
            manifestMetadata.filename !== SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_PATH ||
            manifestMetadata.uncompressedSize !== manifestBytes.byteLength ||
            !Number.isSafeInteger(manifestMetadata.compressedSize) ||
            manifestMetadata.compressedSize < 1
        ) {
            fail('SIZE_MISMATCH', 'The package manifest ZIP entry has invalid measured sizes')
        }
        if (manifestBytes.byteLength / manifestMetadata.compressedSize > SUITE_ARCHIVE_ZIP_LIMITS.compressionRatio) {
            fail('COMPRESSION_RATIO_EXCEEDED', 'The package manifest exceeds the allowed compression ratio')
        }
    } catch (error) {
        didFail = true
        if (error instanceof SuiteArchiveZipError) throw error
        throw new SuiteArchiveZipError('WRITE_FAILED', 'The suite data-transfer ZIP archive could not be written')
    } finally {
        try {
            archive = await zipWriter.close()
        } catch {
            closeFailed = true
        }
    }

    if (closeFailed && !didFail) fail('WRITE_FAILED', 'The suite data-transfer ZIP archive could not be finalized')
    if (!(archive instanceof Uint8Array)) return fail('WRITE_FAILED', 'The completed data-transfer ZIP archive is unavailable')
    if (archive.byteLength > Math.min(MAX_SUITE_DATA_TRANSFER_PACKAGE_COMPRESSED_BYTES, SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes)) {
        return fail('ARCHIVE_TOO_LARGE', 'The completed data-transfer ZIP archive exceeds its compressed byte limit')
    }
    if (!finalManifest) return fail('WRITE_FAILED', 'The suite data-transfer ZIP manifest was not finalized')

    return { archive, manifest: finalManifest }
}
