import { createHash } from 'node:crypto'
import {
    MAX_SUITE_ARCHIVE_FILES,
    SUITE_ARCHIVE_DATA_CATEGORIES,
    suiteArchiveManifestSchema,
    type SuiteArchiveFileEntry,
    type SuiteArchiveManifest
} from '@teknokomo/platformo-react-contracts/archive'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import {
    createBoundedSuiteArchiveEntryWriter,
    readBoundedZipArchive,
    readSuiteArchiveZip,
    writeSuiteArchiveZip,
    type BoundedZipArchiveInventory
} from '../../services/suiteArchiveZip'

const encode = (value: string): Uint8Array => new TextEncoder().encode(value)
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const MANIFEST_PATH_FOR_TEST = 'manifest.json'
const APPLICATION_ID = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const FILE_SOURCE_ID = '019ccefc-2f7b-7b36-82f4-85cdb1312279'
const EMPTY_COMPOSITION_LOCK: SuiteArchiveManifest['applications'][number]['sourceCompositionLock'] = {
    schemaVersion: 1,
    orderPolicy: 'connector-publication-topological-order-v1',
    sources: [],
    defaultLayoutSourceLinkId: null
}

const makeFileEntry = (path: string, bytes: Uint8Array, overrides: Partial<SuiteArchiveFileEntry> = {}): SuiteArchiveFileEntry => ({
    path,
    kind: 'asset',
    mediaType: 'application/octet-stream',
    size: bytes.byteLength,
    compressedSize: bytes.byteLength,
    sha256: digest(bytes),
    sourceId: FILE_SOURCE_ID,
    revision: 'revision-1',
    ownerId: APPLICATION_ID,
    references: [],
    ...overrides
})

const makeManifest = (files: SuiteArchiveFileEntry[]): SuiteArchiveManifest => ({
    archiveVersion: 1,
    generatedAt: '2026-12-06T00:00:00.000Z',
    platformContractAbiVersion: 1,
    productArtifacts: [],
    packages: [],
    sourceLocks: [],
    applications: [
        {
            sourceApplicationId: APPLICATION_ID,
            applicationKey: 'demo',
            sourceKind: 'application',
            sourceCompositionLock: EMPTY_COMPOSITION_LOCK
        }
    ],
    metahubs: [],
    metahubRootSourceIds: [],
    dataCategories: SUITE_ARCHIVE_DATA_CATEGORIES.map((category) => ({
        category,
        state: category === 'credentials-and-secrets' ? 'not-exported' : 'not-selected',
        itemCount: 0
    })),
    files,
    totalCompressedBytes: files.reduce((total, file) => total + file.compressedSize, 0),
    totalUncompressedBytes: files.reduce((total, file) => total + file.size, 0)
})

const createRawArchive = async (entries: readonly { readonly path: string; readonly bytes: Uint8Array }[]): Promise<Uint8Array> => {
    const zipWriter = new ZipWriter(new Uint8ArrayWriter())
    for (const entry of entries) {
        await zipWriter.add(entry.path, new Uint8ArrayReader(entry.bytes), { level: 0 })
    }
    return zipWriter.close()
}

const createBoundedInventoryArchive = async (
    path: string,
    bytes: Uint8Array,
    undeclaredEntries: readonly { readonly path: string; readonly bytes: Uint8Array }[] = []
): Promise<Uint8Array> => {
    const zipWriter = new ZipWriter(new Uint8ArrayWriter())
    const fileMetadata = await zipWriter.add(path, new Uint8ArrayReader(bytes), { level: 0 })
    for (const entry of undeclaredEntries) {
        await zipWriter.add(entry.path, new Uint8ArrayReader(entry.bytes), { level: 0 })
    }

    const inventory: BoundedZipArchiveInventory = {
        files: [{ path, size: bytes.byteLength, compressedSize: fileMetadata.compressedSize, sha256: digest(bytes) }],
        totalCompressedBytes: fileMetadata.compressedSize,
        totalUncompressedBytes: bytes.byteLength
    }
    await zipWriter.add(MANIFEST_PATH_FOR_TEST, new Uint8ArrayReader(encode(JSON.stringify(inventory))), { level: 0 })
    return zipWriter.close()
}

const parseBoundedInventory = (value: unknown): BoundedZipArchiveInventory => {
    if (!value || typeof value !== 'object') throw new Error('Expected an inventory object')
    return value as BoundedZipArchiveInventory
}

const createArchiveWithDeclaredDigest = async (bytes: Uint8Array, declaredDigest: string): Promise<Uint8Array> => {
    const zipWriter = new ZipWriter(new Uint8ArrayWriter())
    const payloadMetadata = await zipWriter.add('assets/payload.bin', new Uint8ArrayReader(bytes), { level: 0 })
    const file = makeFileEntry('assets/payload.bin', bytes, {
        compressedSize: payloadMetadata.compressedSize,
        sha256: declaredDigest
    })
    const manifest = makeManifest([file])
    await zipWriter.add(MANIFEST_PATH_FOR_TEST, new Uint8ArrayReader(encode(JSON.stringify(manifest))), { level: 0 })
    return zipWriter.close()
}

const understateCentralDirectoryUncompressedSize = (archive: Uint8Array, path: string, size: number): Uint8Array => {
    const result = archive.slice()
    const view = new DataView(result.buffer, result.byteOffset, result.byteLength)
    const decoder = new TextDecoder('utf-8', { fatal: true })

    for (let offset = 0; offset + 46 <= result.byteLength; offset += 1) {
        if (view.getUint32(offset, true) !== 0x02014b50) continue
        const filenameLength = view.getUint16(offset + 28, true)
        const extraLength = view.getUint16(offset + 30, true)
        const commentLength = view.getUint16(offset + 32, true)
        const filenameStart = offset + 46
        const filenameEnd = filenameStart + filenameLength
        if (filenameEnd > result.byteLength) break
        const filename = decoder.decode(result.subarray(filenameStart, filenameEnd))
        if (filename === path) {
            view.setUint32(offset + 24, size, true)
            return result
        }
        offset = filenameEnd + extraLength + commentLength - 1
    }

    throw new Error('ZIP central-directory entry not found in test archive')
}

const overstateEocdEntryCount = (archive: Uint8Array, entryCount: number): Uint8Array => {
    const result = archive.slice()
    const view = new DataView(result.buffer, result.byteOffset, result.byteLength)
    const earliestEocdOffset = Math.max(0, result.byteLength - 22 - 0xffff)

    for (let offset = result.byteLength - 22; offset >= earliestEocdOffset; offset -= 1) {
        if (view.getUint32(offset, true) !== 0x06054b50) continue
        const commentLength = view.getUint16(offset + 20, true)
        if (offset + 22 + commentLength !== result.byteLength) continue
        view.setUint16(offset + 8, entryCount, true)
        view.setUint16(offset + 10, entryCount, true)
        return result
    }

    throw new Error('ZIP end-of-central-directory record not found in test archive')
}

describe('suiteArchiveZip', () => {
    it('writes deterministic path order and reads a validated round trip', async () => {
        const firstBytes = encode('first')
        const secondBytes = encode('second')
        const manifest = makeManifest([makeFileEntry('assets/z-last.txt', secondBytes), makeFileEntry('assets/a-first.txt', firstBytes)])

        const written = await writeSuiteArchiveZip(manifest, [
            { path: 'assets/z-last.txt', bytes: secondBytes },
            { path: 'assets/a-first.txt', bytes: firstBytes }
        ])

        const zipReader = new ZipReader(new Uint8ArrayReader(written.archive))
        let entryNames: string[] = []
        try {
            entryNames = (await zipReader.getEntries()).map((entry) => entry.filename)
        } finally {
            await zipReader.close()
        }

        expect(entryNames).toEqual(['assets/a-first.txt', 'assets/z-last.txt', 'manifest.json'])
        expect(written.manifest.files.map((file) => file.path)).toEqual(['assets/a-first.txt', 'assets/z-last.txt'])

        const read = await readSuiteArchiveZip(written.archive, (value) => suiteArchiveManifestSchema.parse(value))
        expect(read.manifest).toEqual(written.manifest)
        expect([...read.files.entries()]).toEqual([
            ['assets/a-first.txt', firstBytes],
            ['assets/z-last.txt', secondBytes]
        ])
    })

    it('applies bounded-reader limits to declared payload files', async () => {
        const payload = encode('payload')
        const archive = await createBoundedInventoryArchive('configuration/suite-export.zip', payload)

        const result = await readBoundedZipArchive(archive, parseBoundedInventory, (manifest) => manifest, {
            fileBytes: payload.byteLength
        })
        expect(result.files.get('configuration/suite-export.zip')).toEqual(payload)

        await expect(
            readBoundedZipArchive(archive, parseBoundedInventory, (manifest) => manifest, { fileBytes: payload.byteLength - 1 })
        ).rejects.toMatchObject({ code: 'ARCHIVE_TOO_LARGE' })
    })

    it('rejects undeclared entries in a bounded outer archive', async () => {
        const payload = encode('configuration')
        const archive = await createBoundedInventoryArchive('configuration/suite-export.zip', payload, [
            { path: 'unexpected.bin', bytes: encode('extra') }
        ])

        await expect(readBoundedZipArchive(archive, parseBoundedInventory, (manifest) => manifest)).rejects.toMatchObject({
            code: 'INVALID_MANIFEST'
        })
    })

    it('rejects invalid path declarations and case-fold collisions when writing', async () => {
        const payload = encode('payload')
        const unsafePathManifest = makeManifest([makeFileEntry('../outside.txt', payload)])
        await expect(writeSuiteArchiveZip(unsafePathManifest, [{ path: '../outside.txt', bytes: payload }])).rejects.toMatchObject({
            code: 'INVALID_MANIFEST'
        })

        const collidingManifest = makeManifest([makeFileEntry('assets/Logo.bin', payload), makeFileEntry('assets/logo.bin', payload)])
        await expect(
            writeSuiteArchiveZip(collidingManifest, [
                { path: 'assets/Logo.bin', bytes: payload },
                { path: 'assets/logo.bin', bytes: payload }
            ])
        ).rejects.toMatchObject({ code: 'INVALID_MANIFEST' })
    })

    it('rejects backslashes before extracting archive entries', async () => {
        const archive = await createRawArchive([
            { path: 'folder\\payload.bin', bytes: encode('payload') },
            { path: 'manifest.json', bytes: encode('{}') }
        ])

        await expect(readSuiteArchiveZip(archive, (value) => suiteArchiveManifestSchema.parse(value))).rejects.toMatchObject({
            code: 'UNSAFE_PATH'
        })
    })

    it('rejects overlong and overdeep paths during central-directory preflight', async () => {
        const paths = [`assets/${'a'.repeat(510)}`, 'a/b/c/d/e/f/g/h/payload.bin']
        for (const path of paths) {
            const archive = await createRawArchive([
                { path, bytes: encode('payload') },
                { path: MANIFEST_PATH_FOR_TEST, bytes: encode('{}') }
            ])

            await expect(readSuiteArchiveZip(archive, (value) => suiteArchiveManifestSchema.parse(value))).rejects.toMatchObject({
                code: 'UNSAFE_PATH'
            })
        }
    })

    it('rejects a forged central-directory entry count before ZIP metadata parsing', async () => {
        const archive = await createRawArchive([
            { path: 'assets/payload.bin', bytes: encode('payload') },
            { path: MANIFEST_PATH_FOR_TEST, bytes: encode('{}') }
        ])
        const forgedArchive = overstateEocdEntryCount(archive, MAX_SUITE_ARCHIVE_FILES + 2)

        await expect(readSuiteArchiveZip(forgedArchive, (value) => suiteArchiveManifestSchema.parse(value))).rejects.toMatchObject({
            code: 'ENTRY_LIMIT_EXCEEDED'
        })
    })

    it('rejects non-canonical Unicode paths before resolving archive entries', async () => {
        const archive = await createRawArchive([
            { path: 'assets/cafe\u0301.bin', bytes: encode('payload') },
            { path: MANIFEST_PATH_FOR_TEST, bytes: encode('{}') }
        ])

        await expect(readSuiteArchiveZip(archive, (value) => suiteArchiveManifestSchema.parse(value))).rejects.toMatchObject({
            code: 'UNSAFE_PATH'
        })
    })

    it('checks extracted payload SHA-256 against the strictly parsed manifest', async () => {
        const payload = encode('actual payload')
        const archive = await createArchiveWithDeclaredDigest(payload, 'f'.repeat(64))

        await expect(readSuiteArchiveZip(archive, (value) => suiteArchiveManifestSchema.parse(value))).rejects.toMatchObject({
            code: 'INTEGRITY_MISMATCH'
        })
    })

    it('rejects decompressed output when the ZIP central directory understates the actual size', async () => {
        const path = 'assets/payload.bin'
        const payload = encode('actual bytes exceed the forged size')
        const file = makeFileEntry(path, payload, { size: 1, compressedSize: payload.byteLength })
        const manifest = makeManifest([file])
        const archive = await createRawArchive([
            { path, bytes: payload },
            { path: MANIFEST_PATH_FOR_TEST, bytes: encode(JSON.stringify(manifest)) }
        ])
        const forgedArchive = understateCentralDirectoryUncompressedSize(archive, path, 1)

        await expect(readSuiteArchiveZip(forgedArchive, (value) => suiteArchiveManifestSchema.parse(value))).rejects.toMatchObject({
            code: expect.stringMatching(/^(?:SIZE_MISMATCH|INVALID_ARCHIVE)$/u)
        })
    })

    it('stops a ZIP writer as soon as actual decompressed chunks exceed the entry limit', async () => {
        const writer = createBoundedSuiteArchiveEntryWriter(3)
        await writer.init(1)
        await writer.writeUint8Array(encode('abc'))

        expect(() => writer.writeUint8Array(encode('d'))).toThrow('actual uncompressed size limit')
        expect(await writer.getData()).toEqual(encode('abc'))
    })

    it('rejects writer inputs whose content does not match the manifest', async () => {
        const expected = encode('expected')
        const supplied = encode('different')
        const manifest = makeManifest([makeFileEntry('assets/payload.txt', expected)])

        await expect(writeSuiteArchiveZip(manifest, [{ path: 'assets/payload.txt', bytes: supplied }])).rejects.toMatchObject({
            code: 'INTEGRITY_MISMATCH'
        })
    })
})
