import { createHash } from 'node:crypto'
import {
    MAX_SUITE_ARCHIVE_FILE_BYTES,
    MAX_SUITE_ARCHIVE_FILES,
    SUITE_ARCHIVE_DATA_CATEGORIES,
    suiteArchiveManifestSchema,
    type SuiteArchiveDataCategory,
    type SuiteArchiveFileEntry,
    type SuiteArchiveManifest
} from '@teknokomo/platformo-react-contracts/archive'
import { SUITE_ARCHIVE_ZIP_LIMITS } from './suiteArchiveZip'

export type SuiteArchiveManifestFileInput = Omit<SuiteArchiveFileEntry, 'size' | 'compressedSize' | 'sha256'> & {
    bytes: Uint8Array
}

export type SuiteArchiveManifestDraftInput = Omit<
    SuiteArchiveManifest,
    'generatedAt' | 'files' | 'totalCompressedBytes' | 'totalUncompressedBytes'
> & {
    generatedAt?: string
    files: readonly SuiteArchiveManifestFileInput[]
}

export type SuiteArchiveManifestDraft = Readonly<{
    manifest: SuiteArchiveManifest
    files: readonly Readonly<{ path: string; bytes: Uint8Array }>[]
}>

export class SuiteArchiveManifestError extends Error {
    public constructor(message: string) {
        super(message)
        this.name = 'SuiteArchiveManifestError'
    }
}

const digestBytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const collisionKey = (path: string): string => path.normalize('NFC').toLowerCase()

const assertDataCategories = (categories: readonly SuiteArchiveDataCategory[]): void => {
    if (!Array.isArray(categories)) throw new SuiteArchiveManifestError('Every suite data category requires an explicit export state')
    const selected = new Set<string>()
    for (const item of categories) {
        if (!item || typeof item.category !== 'string') throw new SuiteArchiveManifestError('A suite data category is invalid')
        if (selected.has(item.category)) throw new SuiteArchiveManifestError('Suite data categories must be unique')
        selected.add(item.category)
    }
    for (const category of SUITE_ARCHIVE_DATA_CATEGORIES) {
        if (!selected.has(category)) throw new SuiteArchiveManifestError('Every suite data category requires an explicit export state')
    }
}

/** Create a content-addressed manifest draft; the ZIP writer replaces conservative compressed-size estimates. */
export const createSuiteArchiveManifestDraft = (input: SuiteArchiveManifestDraftInput): SuiteArchiveManifestDraft => {
    if (!input || !Array.isArray(input.files) || input.files.length > MAX_SUITE_ARCHIVE_FILES) {
        throw new SuiteArchiveManifestError('The suite archive contains an invalid number of files')
    }
    assertDataCategories(input.dataCategories)

    const seenPaths = new Set<string>()
    let totalBytes = 0
    const prepared = input.files.map((file) => {
        if (
            !file ||
            typeof file.path !== 'string' ||
            !Array.isArray(file.references) ||
            !(file.bytes instanceof Uint8Array) ||
            file.bytes.byteLength > MAX_SUITE_ARCHIVE_FILE_BYTES
        ) {
            throw new SuiteArchiveManifestError('A suite archive file is invalid or exceeds its size limit')
        }
        totalBytes += file.bytes.byteLength
        if (!Number.isSafeInteger(totalBytes) || totalBytes > SUITE_ARCHIVE_ZIP_LIMITS.uncompressedBytes) {
            throw new SuiteArchiveManifestError('The suite archive exceeds its uncompressed size limit')
        }
        if (file.path === 'manifest.json') throw new SuiteArchiveManifestError('The root manifest path is reserved')
        const key = collisionKey(file.path)
        if (seenPaths.has(key)) throw new SuiteArchiveManifestError('Suite archive paths must be unique after normalization')
        seenPaths.add(key)
        return {
            declaration: {
                path: file.path,
                kind: file.kind,
                mediaType: file.mediaType,
                size: file.bytes.byteLength,
                // The ZIP writer replaces this 1:1 estimate with measured output sizes.
                compressedSize: file.bytes.byteLength,
                sha256: digestBytes(file.bytes),
                sourceId: file.sourceId,
                revision: file.revision,
                ownerId: file.ownerId,
                references: [...file.references]
            } satisfies SuiteArchiveFileEntry,
            payload: { path: file.path, bytes: file.bytes }
        }
    })

    const estimatedCompressedBytes = prepared.reduce((total, item) => total + item.declaration.compressedSize, 0)
    if (!Number.isSafeInteger(estimatedCompressedBytes) || estimatedCompressedBytes > SUITE_ARCHIVE_ZIP_LIMITS.compressedArchiveBytes) {
        throw new SuiteArchiveManifestError('The suite archive exceeds its compressed size limit')
    }
    const candidate: SuiteArchiveManifest = {
        ...input,
        generatedAt: input.generatedAt ?? new Date().toISOString(),
        files: prepared.map((item) => item.declaration),
        totalCompressedBytes: estimatedCompressedBytes,
        totalUncompressedBytes: totalBytes
    }
    const parsed = suiteArchiveManifestSchema.safeParse(candidate)
    if (!parsed.success) throw new SuiteArchiveManifestError('The suite archive manifest failed strict validation')

    const sorted = prepared.sort((left, right) =>
        left.payload.path < right.payload.path ? -1 : left.payload.path > right.payload.path ? 1 : 0
    )
    return {
        manifest: {
            ...parsed.data,
            files: [...parsed.data.files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
        },
        files: sorted.map((item) => item.payload)
    }
}
