import { createHash } from 'node:crypto'
import {
    MAX_SUITE_ARCHIVE_BYTES,
    MAX_SUITE_ARCHIVE_COMPRESSION_RATIO,
    MAX_SUITE_ARCHIVE_FILE_BYTES,
    MAX_SUITE_ARCHIVE_FILES,
    type SuiteArchiveFileEntry,
    type SuiteArchiveManifest,
    suiteArchiveManifestSchema
} from '@teknokomo/platformo-react-contracts/archive'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'

const MANIFEST_PATH = 'manifest.json'
const RUNTIME_MAX_COMPRESSED_ARCHIVE_BYTES = 512 * 1024 * 1024
const RUNTIME_MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024
const RUNTIME_MAX_MANIFEST_BYTES = 4 * 1024 * 1024
const MAX_ARCHIVE_ENTRY_COUNT = MAX_SUITE_ARCHIVE_FILES + 1
const MAX_ARCHIVE_PATH_LENGTH = 512
const MAX_ARCHIVE_PATH_DEPTH = 8
const ZIP_END_OF_CENTRAL_DIRECTORY_BYTES = 22
const ZIP_MAX_COMMENT_BYTES = 0xffff
const ZIP_CENTRAL_DIRECTORY_ENTRY_BYTES = 46
const SHA256_PATTERN = /^[a-f0-9]{64}$/u

export const SUITE_ARCHIVE_ZIP_LIMITS = Object.freeze({
    compressedArchiveBytes: Math.min(MAX_SUITE_ARCHIVE_BYTES, RUNTIME_MAX_COMPRESSED_ARCHIVE_BYTES),
    uncompressedBytes: Math.min(MAX_SUITE_ARCHIVE_BYTES, RUNTIME_MAX_UNCOMPRESSED_BYTES),
    manifestBytes: RUNTIME_MAX_MANIFEST_BYTES,
    fileBytes: MAX_SUITE_ARCHIVE_FILE_BYTES,
    fileCount: MAX_SUITE_ARCHIVE_FILES,
    compressionRatio: MAX_SUITE_ARCHIVE_COMPRESSION_RATIO,
    pathLength: MAX_ARCHIVE_PATH_LENGTH,
    pathDepth: MAX_ARCHIVE_PATH_DEPTH
})

export type SuiteArchiveZipErrorCode =
    | 'INVALID_INPUT'
    | 'INVALID_ARCHIVE'
    | 'INVALID_MANIFEST'
    | 'UNSAFE_PATH'
    | 'UNSUPPORTED_ENTRY'
    | 'ARCHIVE_TOO_LARGE'
    | 'ENTRY_LIMIT_EXCEEDED'
    | 'COMPRESSION_RATIO_EXCEEDED'
    | 'SIZE_MISMATCH'
    | 'INTEGRITY_MISMATCH'
    | 'WRITE_FAILED'

export class SuiteArchiveZipError extends Error {
    public readonly code: SuiteArchiveZipErrorCode

    public constructor(code: SuiteArchiveZipErrorCode, message: string) {
        super(message)
        this.name = 'SuiteArchiveZipError'
        this.code = code
    }
}

export interface SuiteArchiveZipFileInput {
    readonly path: string
    readonly bytes: Uint8Array
}

export interface SuiteArchiveZipWriteResult {
    readonly archive: Uint8Array
    readonly manifest: SuiteArchiveManifest
}

export interface BoundedZipArchiveReadResult<TManifest> {
    readonly manifest: TManifest
    readonly manifestBytes: Uint8Array
    readonly files: ReadonlyMap<string, Uint8Array>
}

export type SuiteArchiveZipReadResult<TManifest extends SuiteArchiveManifest> = BoundedZipArchiveReadResult<TManifest>

export interface BoundedZipArchiveFileDeclaration {
    readonly path: string
    readonly size: number
    readonly compressedSize: number
    readonly sha256: string
}

export interface BoundedZipArchiveInventory {
    readonly files: readonly BoundedZipArchiveFileDeclaration[]
    readonly totalCompressedBytes: number
    readonly totalUncompressedBytes: number
}

export interface BoundedZipArchiveReadLimits {
    readonly compressedArchiveBytes?: number
    readonly uncompressedBytes?: number
    readonly manifestBytes?: number
    readonly fileBytes?: number
    readonly files?: number
}

const SUITE_ARCHIVE_READ_LIMITS: Required<BoundedZipArchiveReadLimits> = {
    compressedArchiveBytes: SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes,
    uncompressedBytes: SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes,
    manifestBytes: SUITE_ARCHIVE_ZIP_LIMITS.manifestBytes,
    fileBytes: SUITE_ARCHIVE_ZIP_LIMITS.fileBytes,
    files: SUITE_ARCHIVE_ZIP_LIMITS.fileCount
}

export type BoundedZipArchiveManifestParser<TManifest> = (value: unknown) => TManifest

export type SuiteArchiveManifestParser<TManifest extends SuiteArchiveManifest> = (value: unknown) => TManifest

interface ZipEntryMetadata {
    readonly filename: string
    readonly rawFilename?: Uint8Array
    readonly compressedSize: number
    readonly uncompressedSize: number
    readonly compressionMethod: number
    readonly encrypted: boolean
    readonly directory?: boolean
    readonly symlink?: boolean
    readonly unixMode?: number
}

interface ReadableZipEntry extends ZipEntryMetadata {
    getData(writer: WritableStream<Uint8Array>): Promise<unknown>
}

class CappedZipEntryWriter {
    private readonly chunks: Uint8Array[] = []
    private byteLength = 0
    private cappedWriterInitialized = false
    public readonly writable: WritableStream<Uint8Array>
    public initialized = false

    public constructor(private readonly maximumBytes: number) {
        this.writable = new WritableStream<Uint8Array>({
            write: (bytes) => this.writeUint8Array(bytes)
        })
    }

    public init(size?: number): void {
        if (this.cappedWriterInitialized) fail('INVALID_ARCHIVE', 'A ZIP entry writer cannot be initialized more than once')
        if (
            !Number.isSafeInteger(this.maximumBytes) ||
            this.maximumBytes < 0 ||
            (size !== undefined && (!Number.isSafeInteger(size) || size < 0 || size > this.maximumBytes))
        ) {
            fail('ARCHIVE_TOO_LARGE', 'A ZIP entry exceeds its actual uncompressed size limit')
        }
        this.cappedWriterInitialized = true
        this.initialized = true
    }

    public writeUint8Array(bytes: Uint8Array): void {
        if (!this.cappedWriterInitialized) fail('INVALID_ARCHIVE', 'A ZIP entry writer must be initialized before writing')
        if (!(bytes instanceof Uint8Array)) fail('INVALID_ARCHIVE', 'A ZIP entry yielded invalid decompressed bytes')
        const nextByteLength = this.byteLength + bytes.byteLength
        if (!Number.isSafeInteger(nextByteLength) || nextByteLength > this.maximumBytes) {
            fail('ARCHIVE_TOO_LARGE', 'A ZIP entry exceeds its actual uncompressed size limit')
        }
        this.chunks.push(bytes.slice())
        this.byteLength = nextByteLength
    }

    public getData(): Uint8Array {
        const result = new Uint8Array(this.byteLength)
        let offset = 0
        for (const chunk of this.chunks) {
            result.set(chunk, offset)
            offset += chunk.byteLength
        }
        return result
    }
}

/** @internal Exposed for focused tests of the untrusted-entry output limit. */
export const createBoundedSuiteArchiveEntryWriter = (maximumBytes: number): CappedZipEntryWriter => new CappedZipEntryWriter(maximumBytes)

interface PreflightEntry {
    readonly metadata: ZipEntryMetadata
    readonly path: string
}

const fail = (code: SuiteArchiveZipErrorCode, message: string): never => {
    throw new SuiteArchiveZipError(code, message)
}

const preflightCentralDirectory = (archiveBytes: Uint8Array): void => {
    if (archiveBytes.byteLength < ZIP_END_OF_CENTRAL_DIRECTORY_BYTES) {
        fail('INVALID_ARCHIVE', 'The ZIP archive is missing its end-of-central-directory record')
    }

    const view = new DataView(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength)
    const earliestEocdOffset = Math.max(0, archiveBytes.byteLength - ZIP_END_OF_CENTRAL_DIRECTORY_BYTES - ZIP_MAX_COMMENT_BYTES)
    let eocdOffset = -1
    for (let offset = archiveBytes.byteLength - ZIP_END_OF_CENTRAL_DIRECTORY_BYTES; offset >= earliestEocdOffset; offset -= 1) {
        if (view.getUint32(offset, true) !== 0x06054b50) continue
        const commentLength = view.getUint16(offset + 20, true)
        if (offset + ZIP_END_OF_CENTRAL_DIRECTORY_BYTES + commentLength === archiveBytes.byteLength) {
            eocdOffset = offset
            break
        }
    }
    if (eocdOffset < 0) fail('INVALID_ARCHIVE', 'The ZIP archive has no valid end-of-central-directory record')

    const diskNumber = view.getUint16(eocdOffset + 4, true)
    const centralDirectoryDisk = view.getUint16(eocdOffset + 6, true)
    const entriesOnDisk = view.getUint16(eocdOffset + 8, true)
    const totalEntries = view.getUint16(eocdOffset + 10, true)
    const centralDirectoryBytes = view.getUint32(eocdOffset + 12, true)
    const centralDirectoryOffset = view.getUint32(eocdOffset + 16, true)

    if (diskNumber !== 0 || centralDirectoryDisk !== 0 || entriesOnDisk !== totalEntries) {
        fail('UNSUPPORTED_ENTRY', 'Multi-disk ZIP archives are not supported')
    }
    if (totalEntries === 0xffff || centralDirectoryBytes === 0xffffffff || centralDirectoryOffset === 0xffffffff) {
        fail('UNSUPPORTED_ENTRY', 'ZIP64 archives are not supported by the bounded suite reader')
    }
    if (totalEntries > MAX_ARCHIVE_ENTRY_COUNT) {
        fail('ENTRY_LIMIT_EXCEEDED', 'The ZIP archive exceeds its entry-count limit')
    }

    const centralDirectoryEnd = centralDirectoryOffset + centralDirectoryBytes
    if (!Number.isSafeInteger(centralDirectoryEnd) || centralDirectoryOffset > eocdOffset || centralDirectoryEnd > eocdOffset) {
        fail('INVALID_ARCHIVE', 'The ZIP central directory has invalid bounds')
    }

    let cursor = centralDirectoryOffset
    let actualEntries = 0
    while (cursor < centralDirectoryEnd) {
        if (centralDirectoryEnd - cursor < ZIP_CENTRAL_DIRECTORY_ENTRY_BYTES || view.getUint32(cursor, true) !== 0x02014b50) {
            fail('INVALID_ARCHIVE', 'The ZIP central directory contains a malformed entry')
        }
        const filenameBytes = view.getUint16(cursor + 28, true)
        const extraBytes = view.getUint16(cursor + 30, true)
        const commentBytes = view.getUint16(cursor + 32, true)
        const next = cursor + ZIP_CENTRAL_DIRECTORY_ENTRY_BYTES + filenameBytes + extraBytes + commentBytes
        if (next > centralDirectoryEnd) fail('INVALID_ARCHIVE', 'A ZIP central-directory entry exceeds its bounds')

        if (filenameBytes === 0 || filenameBytes > MAX_ARCHIVE_PATH_LENGTH * 4) {
            fail('UNSAFE_PATH', 'The archive contains an invalid or overlong path')
        }
        const filenameStart = cursor + ZIP_CENTRAL_DIRECTORY_ENTRY_BYTES
        const filename = (() => {
            try {
                return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
                    archiveBytes.subarray(filenameStart, filenameStart + filenameBytes)
                )
            } catch {
                return fail('UNSAFE_PATH', 'ZIP entry filenames must use valid UTF-8')
            }
        })()
        validateArchivePath(filename)

        actualEntries += 1
        if (actualEntries > MAX_ARCHIVE_ENTRY_COUNT) {
            fail('ENTRY_LIMIT_EXCEEDED', 'The ZIP archive exceeds its entry-count limit')
        }
        cursor = next
    }

    if (cursor !== centralDirectoryEnd || actualEntries !== totalEntries) {
        fail('INVALID_ARCHIVE', 'The ZIP central directory does not match its declared entry count')
    }
}

const hashBytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const parseSuiteArchiveManifest = (value: unknown): SuiteArchiveManifest => {
    const parsed = suiteArchiveManifestSchema.safeParse(value)
    if (!parsed.success) return fail('INVALID_MANIFEST', 'The suite manifest failed strict validation')
    return parsed.data
}

const comparePaths = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
const containsControlCharacter = (value: string): boolean =>
    [...value].some((character) => {
        const codePoint = character.codePointAt(0)
        return codePoint !== undefined && (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f))
    })

const validateArchivePath = (path: string): string => {
    if (
        path.length === 0 ||
        path.length > MAX_ARCHIVE_PATH_LENGTH ||
        path !== path.normalize('NFC') ||
        path.startsWith('/') ||
        /^[a-z]:/iu.test(path) ||
        path.includes('\\') ||
        /[:?#%]/u.test(path) ||
        containsControlCharacter(path)
    ) {
        return fail('UNSAFE_PATH', 'The archive contains an unsafe path')
    }

    const segments = path.split('/')
    if (
        segments.length > MAX_ARCHIVE_PATH_DEPTH ||
        segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..' || segment !== segment.trim())
    ) {
        return fail('UNSAFE_PATH', 'The archive contains an unsafe path')
    }

    return path
}

const collisionKey = (path: string): string => path.normalize('NFC').toLowerCase()

const assertUniquePaths = (paths: readonly string[]): void => {
    const completePaths = new Set<string>()
    const directoryPrefixes = new Set<string>()

    for (const path of paths) {
        const key = collisionKey(path)
        if (completePaths.has(key)) {
            fail('UNSAFE_PATH', 'Archive paths must be unique after case folding and Unicode normalization')
        }
        if (directoryPrefixes.has(key)) {
            fail('UNSAFE_PATH', 'An archive file path conflicts with a parent directory path')
        }

        const segments = key.split('/')
        let prefix = ''
        for (const segment of segments.slice(0, -1)) {
            prefix = prefix.length === 0 ? segment : `${prefix}/${segment}`
            if (completePaths.has(prefix)) {
                fail('UNSAFE_PATH', 'An archive file path conflicts with a parent directory path')
            }
            directoryPrefixes.add(prefix)
        }

        completePaths.add(key)
    }
}

const validateUtf8Name = (entry: ZipEntryMetadata): string => {
    const rawFilename = entry.rawFilename
    if (!(rawFilename instanceof Uint8Array)) {
        return fail('INVALID_ARCHIVE', 'ZIP entry filename bytes are unavailable')
    }

    let decodedFilename: string
    try {
        decodedFilename = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawFilename)
    } catch {
        return fail('UNSAFE_PATH', 'ZIP entry filenames must use valid UTF-8')
    }

    if (decodedFilename !== entry.filename) {
        return fail('UNSAFE_PATH', 'ZIP entry filenames must match their UTF-8 bytes')
    }

    return validateArchivePath(entry.filename)
}

const assertSafeManifestFile = (file: SuiteArchiveFileEntry): void => {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || typeof file.sha256 !== 'string') {
        fail('INVALID_MANIFEST', 'The suite manifest contains an invalid file declaration')
    }
    validateArchivePath(file.path)
    if (
        file.path === MANIFEST_PATH ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        file.size > SUITE_ARCHIVE_ZIP_LIMITS.fileBytes ||
        !Number.isSafeInteger(file.compressedSize) ||
        file.compressedSize < 0 ||
        file.compressedSize > SUITE_ARCHIVE_ZIP_LIMITS.fileBytes ||
        !SHA256_PATTERN.test(file.sha256)
    ) {
        fail('INVALID_MANIFEST', 'The suite manifest contains an invalid file declaration')
    }
}

const assertEntryMetadata = (entry: ZipEntryMetadata, path: string, limits: Required<BoundedZipArchiveReadLimits>): void => {
    if (entry.encrypted !== false || entry.directory === true || entry.symlink === true) {
        fail('UNSUPPORTED_ENTRY', 'Encrypted, directory, and symbolic-link entries are not supported')
    }

    if (entry.unixMode !== undefined) {
        const fileType = entry.unixMode & 0o170000
        if (fileType !== 0 && fileType !== 0o100000) {
            fail('UNSUPPORTED_ENTRY', 'Only regular ZIP file entries are supported')
        }
    }

    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
        fail('UNSUPPORTED_ENTRY', 'The ZIP entry uses an unsupported compression method')
    }

    if (
        !Number.isSafeInteger(entry.compressedSize) ||
        entry.compressedSize < 0 ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0
    ) {
        fail('INVALID_ARCHIVE', 'The ZIP entry declares an invalid size')
    }

    const isManifest = path === MANIFEST_PATH
    const perEntryUncompressedLimit = isManifest ? limits.manifestBytes : limits.fileBytes
    if (entry.compressedSize > limits.compressedArchiveBytes || entry.uncompressedSize > perEntryUncompressedLimit) {
        fail('ARCHIVE_TOO_LARGE', 'A ZIP entry exceeds its size limit')
    }

    if (
        entry.uncompressedSize > 0 &&
        (entry.compressedSize === 0 || entry.uncompressedSize > entry.compressedSize * SUITE_ARCHIVE_ZIP_LIMITS.compressionRatio)
    ) {
        fail('COMPRESSION_RATIO_EXCEEDED', 'A ZIP entry exceeds the allowed compression ratio')
    }
}

const preflightArchiveEntries = (entries: readonly ZipEntryMetadata[], limits: Required<BoundedZipArchiveReadLimits>): PreflightEntry[] => {
    if (entries.length === 0 || entries.length > MAX_ARCHIVE_ENTRY_COUNT) {
        fail('ENTRY_LIMIT_EXCEEDED', 'The ZIP archive has an invalid number of entries')
    }

    const preflightEntries: PreflightEntry[] = []
    let compressedTotal = 0
    let uncompressedTotal = 0
    let manifestCount = 0

    for (const metadata of entries) {
        const path = validateUtf8Name(metadata)
        assertEntryMetadata(metadata, path, limits)
        if (path === MANIFEST_PATH) manifestCount += 1

        compressedTotal += metadata.compressedSize
        uncompressedTotal += metadata.uncompressedSize
        if (
            !Number.isSafeInteger(compressedTotal) ||
            compressedTotal > limits.compressedArchiveBytes ||
            !Number.isSafeInteger(uncompressedTotal) ||
            uncompressedTotal > limits.uncompressedBytes
        ) {
            fail('ARCHIVE_TOO_LARGE', 'The ZIP archive exceeds its aggregate size limit')
        }

        preflightEntries.push({ metadata, path })
    }

    if (manifestCount !== 1) {
        fail('INVALID_MANIFEST', 'The ZIP archive must contain exactly one root manifest.json')
    }

    assertUniquePaths(preflightEntries.map(({ path }) => path))
    return preflightEntries
}

const readEntryBytes = async (entry: ZipEntryMetadata, maximumBytes: number): Promise<Uint8Array> => {
    const readableEntry = entry as ReadableZipEntry
    const writer = createBoundedSuiteArchiveEntryWriter(maximumBytes)
    writer.init(entry.uncompressedSize)
    await readableEntry.getData(writer.writable)
    const bytes = writer.getData()
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== entry.uncompressedSize) {
        fail('SIZE_MISMATCH', 'A ZIP entry did not match its declared uncompressed size')
    }
    return bytes
}

const validateBoundedArchiveInventory = (
    inventory: BoundedZipArchiveInventory,
    limits: Required<BoundedZipArchiveReadLimits>
): readonly BoundedZipArchiveFileDeclaration[] => {
    if (!Array.isArray(inventory.files) || inventory.files.length > limits.files) {
        fail('INVALID_MANIFEST', 'The archive manifest has an invalid file inventory')
    }

    const paths = [MANIFEST_PATH]
    let totalCompressedBytes = 0
    let totalUncompressedBytes = 0
    for (const file of inventory.files) {
        if (
            !file ||
            typeof file.path !== 'string' ||
            typeof file.sha256 !== 'string' ||
            file.path === MANIFEST_PATH ||
            !Number.isSafeInteger(file.size) ||
            file.size < 0 ||
            file.size > limits.fileBytes ||
            !Number.isSafeInteger(file.compressedSize) ||
            file.compressedSize < 0 ||
            file.compressedSize > limits.compressedArchiveBytes ||
            !SHA256_PATTERN.test(file.sha256)
        ) {
            fail('INVALID_MANIFEST', 'The archive manifest contains an invalid file declaration')
        }

        validateArchivePath(file.path)
        paths.push(file.path)
        totalCompressedBytes += file.compressedSize
        totalUncompressedBytes += file.size
        if (
            !Number.isSafeInteger(totalCompressedBytes) ||
            totalCompressedBytes > limits.compressedArchiveBytes ||
            !Number.isSafeInteger(totalUncompressedBytes) ||
            totalUncompressedBytes > limits.uncompressedBytes
        ) {
            fail('ARCHIVE_TOO_LARGE', 'The archive manifest exceeds its declared payload limits')
        }

        if (file.size > 0 && (file.compressedSize === 0 || file.size > file.compressedSize * SUITE_ARCHIVE_ZIP_LIMITS.compressionRatio)) {
            fail('COMPRESSION_RATIO_EXCEEDED', 'An archive file exceeds the allowed compression ratio')
        }
    }

    assertUniquePaths(paths)
    if (inventory.totalCompressedBytes !== totalCompressedBytes || inventory.totalUncompressedBytes !== totalUncompressedBytes) {
        fail('INVALID_MANIFEST', 'The archive manifest totals do not match its file declarations')
    }
    return inventory.files
}

const prepareWriteFiles = (
    manifest: SuiteArchiveManifest,
    inputs: readonly SuiteArchiveZipFileInput[]
): Array<{ readonly declaration: SuiteArchiveFileEntry; readonly bytes: Uint8Array }> => {
    if (
        !manifest ||
        typeof manifest !== 'object' ||
        !Array.isArray(manifest.files) ||
        manifest.files.length > MAX_SUITE_ARCHIVE_FILES ||
        !Array.isArray(inputs) ||
        inputs.length !== manifest.files.length
    ) {
        fail('INVALID_INPUT', 'The provided files do not match the suite manifest')
    }

    const declarations = new Map<string, SuiteArchiveFileEntry>()
    for (const declaration of manifest.files) {
        assertSafeManifestFile(declaration)
        if (declarations.has(declaration.path)) fail('UNSAFE_PATH', 'Archive paths must be unique')
        declarations.set(declaration.path, declaration)
    }

    const paths = [MANIFEST_PATH]
    const prepared: Array<{ declaration: SuiteArchiveFileEntry; bytes: Uint8Array }> = []
    let totalUncompressedBytes = 0

    for (const input of inputs) {
        if (!input || typeof input.path !== 'string' || !(input.bytes instanceof Uint8Array)) {
            fail('INVALID_INPUT', 'Each archive file must provide a path and Uint8Array bytes')
        }

        const path = validateArchivePath(input.path)
        const declaration = declarations.get(path)
        if (!declaration) return fail('INVALID_INPUT', 'The provided files do not match the suite manifest')
        declarations.delete(path)
        paths.push(path)

        if (input.bytes.byteLength !== declaration.size || hashBytes(input.bytes) !== declaration.sha256) {
            fail('INTEGRITY_MISMATCH', 'A provided file does not match its manifest size or SHA-256')
        }

        totalUncompressedBytes += input.bytes.byteLength
        if (!Number.isSafeInteger(totalUncompressedBytes) || totalUncompressedBytes > SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes) {
            fail('ARCHIVE_TOO_LARGE', 'The suite archive exceeds its uncompressed size limit')
        }

        prepared.push({ declaration, bytes: input.bytes })
    }

    if (declarations.size > 0) fail('INVALID_INPUT', 'The provided files do not match the suite manifest')
    assertUniquePaths(paths)
    if (totalUncompressedBytes !== manifest.totalUncompressedBytes) {
        fail('INVALID_MANIFEST', 'The suite manifest total uncompressed size is inconsistent')
    }

    return prepared.sort((left, right) => comparePaths(left.declaration.path, right.declaration.path))
}

const validateWrittenEntry = (entry: ZipEntryMetadata, path: string): void => {
    assertEntryMetadata(entry, path, SUITE_ARCHIVE_READ_LIMITS)
    if (entry.uncompressedSize > entry.compressedSize * SUITE_ARCHIVE_ZIP_LIMITS.compressionRatio && entry.uncompressedSize > 0) {
        fail('COMPRESSION_RATIO_EXCEEDED', 'A written ZIP entry exceeds the allowed compression ratio')
    }
}

/** Write payloads in path order and append the root manifest with measured ZIP sizes. */
export const writeSuiteArchiveZip = async (
    manifest: SuiteArchiveManifest,
    inputs: readonly SuiteArchiveZipFileInput[]
): Promise<SuiteArchiveZipWriteResult> => {
    const validatedManifest = parseSuiteArchiveManifest(manifest)
    const preparedFiles = prepareWriteFiles(validatedManifest, inputs)
    const zipOutput = new Uint8ArrayWriter()
    const zipWriter = new ZipWriter(zipOutput)
    const compressedSizes = new Map<string, number>()
    let totalCompressedBytes = 0
    let totalUncompressedBytes = 0
    let didFail = false
    let closeFailed = false
    let archive: Uint8Array | undefined
    let finalManifest: SuiteArchiveManifest | undefined

    try {
        for (const { declaration, bytes } of preparedFiles) {
            const metadata = await zipWriter.add(declaration.path, new Uint8ArrayReader(bytes), {
                level: 6,
                useCompressionStream: false
            })
            const entry = metadata as ZipEntryMetadata
            validateWrittenEntry(entry, declaration.path)
            compressedSizes.set(declaration.path, entry.compressedSize)
            totalCompressedBytes += entry.compressedSize
            totalUncompressedBytes += bytes.byteLength

            if (
                !Number.isSafeInteger(totalCompressedBytes) ||
                totalCompressedBytes > SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes ||
                totalCompressedBytes > MAX_SUITE_ARCHIVE_BYTES
            ) {
                fail('ARCHIVE_TOO_LARGE', 'The suite archive exceeds its compressed size limit')
            }
        }

        finalManifest = parseSuiteArchiveManifest({
            ...validatedManifest,
            files: validatedManifest.files
                .map((file) => ({ ...file, compressedSize: compressedSizes.get(file.path) as number }))
                .sort((left, right) => comparePaths(left.path, right.path)),
            totalCompressedBytes,
            totalUncompressedBytes
        })
        const manifestBytes = new TextEncoder().encode(JSON.stringify(finalManifest))
        if (
            manifestBytes.byteLength > SUITE_ARCHIVE_ZIP_LIMITS.manifestBytes ||
            totalUncompressedBytes + manifestBytes.byteLength > SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes
        ) {
            fail('ARCHIVE_TOO_LARGE', 'The suite manifest exceeds its runtime size limit')
        }

        const manifestMetadata = (await zipWriter.add(MANIFEST_PATH, new Uint8ArrayReader(manifestBytes), {
            level: 6,
            useCompressionStream: false
        })) as ZipEntryMetadata
        validateWrittenEntry(manifestMetadata, MANIFEST_PATH)
    } catch (error) {
        didFail = true
        if (error instanceof SuiteArchiveZipError) throw error
        throw new SuiteArchiveZipError('WRITE_FAILED', 'The suite ZIP archive could not be written')
    } finally {
        try {
            archive = await zipWriter.close()
        } catch {
            closeFailed = true
        }
    }

    if (closeFailed && !didFail) return fail('WRITE_FAILED', 'The suite ZIP archive could not be finalized')

    if (!(archive instanceof Uint8Array) || archive.byteLength > SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes) {
        return fail('ARCHIVE_TOO_LARGE', 'The completed ZIP archive exceeds its compressed size limit')
    }
    if (!finalManifest) return fail('WRITE_FAILED', 'The suite ZIP archive manifest was not finalized')

    return { archive, manifest: finalManifest }
}

/** Read a bounded ZIP only after validating all central-directory metadata; files are extracted sequentially. */
export const readBoundedZipArchive = async <TManifest>(
    archiveBytes: Uint8Array,
    parseManifest: BoundedZipArchiveManifestParser<TManifest>,
    getInventory: (manifest: TManifest) => BoundedZipArchiveInventory,
    requestedLimits: BoundedZipArchiveReadLimits = {}
): Promise<BoundedZipArchiveReadResult<TManifest>> => {
    const limits: Required<BoundedZipArchiveReadLimits> = {
        compressedArchiveBytes: Math.min(
            requestedLimits.compressedArchiveBytes ?? RUNTIME_MAX_COMPRESSED_ARCHIVE_BYTES,
            RUNTIME_MAX_COMPRESSED_ARCHIVE_BYTES
        ),
        uncompressedBytes: Math.min(
            requestedLimits.uncompressedBytes ?? SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes,
            RUNTIME_MAX_UNCOMPRESSED_BYTES + RUNTIME_MAX_MANIFEST_BYTES
        ),
        manifestBytes: Math.min(
            requestedLimits.manifestBytes ?? SUITE_ARCHIVE_ZIP_LIMITS.manifestBytes,
            SUITE_ARCHIVE_ZIP_LIMITS.manifestBytes
        ),
        fileBytes: Math.min(requestedLimits.fileBytes ?? RUNTIME_MAX_UNCOMPRESSED_BYTES, RUNTIME_MAX_UNCOMPRESSED_BYTES),
        files: Math.min(requestedLimits.files ?? SUITE_ARCHIVE_ZIP_LIMITS.fileCount, SUITE_ARCHIVE_ZIP_LIMITS.fileCount)
    }

    if (!(archiveBytes instanceof Uint8Array) || archiveBytes.byteLength > limits.compressedArchiveBytes) {
        fail('ARCHIVE_TOO_LARGE', 'The supplied ZIP archive exceeds its compressed size limit')
    }

    preflightCentralDirectory(archiveBytes)
    const zipReader = new ZipReader(new Uint8ArrayReader(archiveBytes))
    let closeFailed = false
    let result: BoundedZipArchiveReadResult<TManifest> | undefined

    try {
        const zipEntries = await zipReader.getEntries({ checkAmbiguity: true, filenameValidation: 'strict' })
        const preflightEntries = preflightArchiveEntries(zipEntries as unknown as readonly ZipEntryMetadata[], limits)
        const manifestEntry = preflightEntries.find(({ path }) => path === MANIFEST_PATH)
        if (!manifestEntry) return fail('INVALID_MANIFEST', 'The ZIP archive has no root manifest.json')

        const manifestBytes = await readEntryBytes(manifestEntry.metadata, limits.manifestBytes)
        let decodedManifest: unknown
        try {
            const jsonText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(manifestBytes)
            decodedManifest = JSON.parse(jsonText) as unknown
        } catch {
            fail('INVALID_MANIFEST', 'The root manifest is not valid UTF-8 JSON')
        }

        const manifest = (() => {
            try {
                return parseManifest(decodedManifest)
            } catch {
                return fail('INVALID_MANIFEST', 'The root manifest failed strict validation')
            }
        })()

        const inventory = getInventory(manifest)
        const manifestFiles = validateBoundedArchiveInventory(inventory, limits)
        const payloadEntries = preflightEntries.filter(({ path }) => path !== MANIFEST_PATH)
        if (payloadEntries.length !== manifestFiles.length) {
            fail('INVALID_MANIFEST', 'The ZIP entries do not match the root manifest file list')
        }

        const manifestFilesByPath = new Map(manifestFiles.map((file) => [file.path, file]))
        let archiveCompressedTotal = 0
        let archiveUncompressedTotal = 0

        for (const { metadata, path } of payloadEntries) {
            const declaration = manifestFilesByPath.get(path)
            if (!declaration || declaration.size !== metadata.uncompressedSize || declaration.compressedSize !== metadata.compressedSize) {
                fail('INVALID_MANIFEST', 'A ZIP entry does not match its manifest declaration')
            }
            archiveCompressedTotal += metadata.compressedSize
            archiveUncompressedTotal += metadata.uncompressedSize
        }

        if (archiveCompressedTotal !== inventory.totalCompressedBytes || archiveUncompressedTotal !== inventory.totalUncompressedBytes) {
            fail('INVALID_MANIFEST', 'The manifest totals do not match the ZIP entry metadata')
        }

        const files = new Map<string, Uint8Array>()
        let actualUncompressedTotal = manifestBytes.byteLength
        for (const { metadata, path } of payloadEntries) {
            const bytes = await readEntryBytes(metadata, limits.fileBytes)
            const declaration = manifestFilesByPath.get(path)
            if (!declaration) return fail('INVALID_MANIFEST', 'A ZIP entry has no manifest declaration')
            if (bytes.byteLength !== declaration.size) {
                fail('SIZE_MISMATCH', 'An extracted file does not match its manifest size')
            }
            if (hashBytes(bytes) !== declaration.sha256) {
                fail('INTEGRITY_MISMATCH', 'An extracted file does not match its manifest SHA-256')
            }

            actualUncompressedTotal += bytes.byteLength
            if (actualUncompressedTotal > limits.uncompressedBytes) {
                fail('ARCHIVE_TOO_LARGE', 'Extracted files exceed the runtime size limit')
            }
            files.set(path, bytes)
        }

        result = { manifest, manifestBytes, files }
    } catch (error) {
        if (error instanceof SuiteArchiveZipError) throw error
        throw new SuiteArchiveZipError('INVALID_ARCHIVE', 'The suite ZIP archive is invalid or unreadable')
    } finally {
        try {
            await zipReader.close()
        } catch {
            closeFailed = true
        }
    }

    if (closeFailed) return fail('INVALID_ARCHIVE', 'The suite ZIP reader could not be closed')
    if (!result) return fail('INVALID_ARCHIVE', 'The suite ZIP reader did not produce an archive result')
    return result
}

/** Read a suite ZIP using the shared bounded archive reader and the suite v1 inventory. */
export const readSuiteArchiveZip = async <TManifest extends SuiteArchiveManifest>(
    archiveBytes: Uint8Array,
    parseManifest: SuiteArchiveManifestParser<TManifest>
): Promise<SuiteArchiveZipReadResult<TManifest>> =>
    readBoundedZipArchive(
        archiveBytes,
        parseManifest,
        (manifest) => ({
            files: manifest.files,
            totalCompressedBytes: manifest.totalCompressedBytes,
            totalUncompressedBytes: manifest.totalUncompressedBytes
        }),
        { fileBytes: SUITE_ARCHIVE_ZIP_LIMITS.fileBytes, files: MAX_SUITE_ARCHIVE_FILES }
    )
