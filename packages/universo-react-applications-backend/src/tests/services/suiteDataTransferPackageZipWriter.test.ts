import { createHash } from 'node:crypto'
import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js'
import {
    MAX_SUITE_DATA_TRANSFER_FILE_BYTES,
    SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
    SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_PATH,
    type SuiteDataTransferManifest
} from '@teknokomo/platformo-react-contracts/archive'
import { readSuiteDataTransferPackageZip } from '../../services/suiteDataTransferPackageZip'
import {
    writeSuiteDataTransferPackageZip,
    type SuiteDataTransferPackageZipWriterInput
} from '../../services/suiteDataTransferPackageZipWriter'

const uuidV7 = (value: number): string => `018f12ab-1234-7abc-9abc-${value.toString(16).padStart(12, '0')}`
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const encode = (value: string): Uint8Array => new TextEncoder().encode(value)

const sourceApplicationId = uuidV7(2)
const sourceDatasetId = uuidV7(3)
const sourceDataFileId = uuidV7(4)
const sourceOwnerScopeId = uuidV7(5)
const sourceRelease = {
    releaseVersion: 'seed-1',
    sourceKind: 'application' as const,
    snapshotHash: 'a'.repeat(64)
}
const sourceSnapshot = {
    snapshotId: uuidV7(6),
    sourceSnapshotId: uuidV7(7),
    sourceSnapshotSha256: 'b'.repeat(64),
    consistency: 'immutable-source-revision' as const
}

const createInput = (
    datasetBytes = encode('{"id":"019f0000-0000-7000-8000-000000000001","Code":"ORE"}\n')
): SuiteDataTransferPackageZipWriterInput => {
    const dataManifest: SuiteDataTransferManifest = {
        dataTransferVersion: 1,
        snapshot: {
            snapshotId: sourceSnapshot.snapshotId,
            sourceApplicationId,
            sourceSnapshotId: sourceSnapshot.sourceSnapshotId,
            sourceSnapshotSha256: sourceSnapshot.sourceSnapshotSha256,
            sourceRelease,
            capturedAt: '2026-12-19T00:00:00.000Z',
            consistency: sourceSnapshot.consistency
        },
        datasets: [
            {
                datasetKey: 'mmoomm.seed.item-catalog',
                category: 'seed',
                sourceDatasetId,
                schema: { schemaId: 'mmoomm.item-definition', version: 1, sha256: 'c'.repeat(64) },
                scopeMapping: { sourceScope: { id: sourceOwnerScopeId, kind: 'application' }, targetScope: 'mapped-application' },
                recordOwnerFieldMapping: null,
                idRemapping: {
                    strategy: 'persisted-import-operation-map',
                    sourceRecordIdField: 'id',
                    targetRecordIdField: 'id',
                    targetIdFormat: 'uuidv7',
                    mappingKey: 'snapshot-dataset-source-record',
                    retryBehavior: 'reuse-existing-map'
                },
                recordReferenceMappings: [],
                recordCount: 1,
                byteCount: datasetBytes.byteLength
            }
        ],
        files: [
            {
                path: 'data/item-catalog.jsonl',
                kind: 'jsonl-dataset',
                format: 'jsonl',
                encoding: 'utf-8',
                datasetKey: 'mmoomm.seed.item-catalog',
                sourceDatasetId,
                sourceDataFileId,
                size: datasetBytes.byteLength,
                sha256: digest(datasetBytes),
                recordCount: 1
            }
        ],
        totals: { datasetCount: 1, fileCount: 1, recordCount: 1, byteCount: datasetBytes.byteLength }
    }

    return {
        configurationArchive: encode('opaque nested configuration archive bytes'),
        applications: [{ sourceApplicationId, sourceRelease, sourceSnapshot }],
        dataManifests: [
            {
                sourceApplicationId,
                manifest: dataManifest,
                datasets: [
                    {
                        datasetKey: 'mmoomm.seed.item-catalog',
                        sourceDatasetId,
                        bytes: datasetBytes,
                        recordCount: 1
                    }
                ]
            }
        ]
    }
}

describe('suiteDataTransferPackageZipWriter', () => {
    it('writes a version-1 package that round-trips through the bounded reader', async () => {
        const written = await writeSuiteDataTransferPackageZip(createInput())
        const read = await readSuiteDataTransferPackageZip(written.archive)

        expect(written.manifest.packageVersion).toBe(1)
        expect(written.manifest.applications).toHaveLength(1)
        expect(read.manifest).toEqual(written.manifest)
        expect(read.files.get(SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH)).toEqual(encode('opaque nested configuration archive bytes'))
        expect(read.dataFileRecordCounts.get(`applications/${sourceApplicationId}/data/item-catalog.jsonl`)).toBe(1)
    })

    it('sorts payload paths and records measured ZIP inventory sizes', async () => {
        const written = await writeSuiteDataTransferPackageZip(createInput())
        const zipEntries = await new ZipReader(new Uint8ArrayReader(written.archive)).getEntries()
        const actualEntries = new Map(zipEntries.map((entry) => [entry.filename, entry]))
        const paths = written.manifest.files.map((file) => file.path)

        expect(paths).toEqual([...paths].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)))
        expect(zipEntries.map((entry) => entry.filename)).toEqual([...paths, SUITE_DATA_TRANSFER_PACKAGE_MANIFEST_PATH])
        expect(written.manifest.totals.byteCount).toBe(written.manifest.files.reduce((sum, file) => sum + file.size, 0))
        expect(written.manifest.totals.compressedByteCount).toBe(written.manifest.files.reduce((sum, file) => sum + file.compressedSize, 0))

        for (const file of written.manifest.files) {
            const actual = actualEntries.get(file.path)
            expect(actual?.uncompressedSize).toBe(file.size)
            expect(actual?.compressedSize).toBe(file.compressedSize)
            expect(file.sha256).toMatch(/^[a-f0-9]{64}$/u)
        }
    })

    it('rejects malformed or mismatched data manifests', async () => {
        const input = createInput()
        const [manifestInput] = input.dataManifests
        const malformedManifest = {
            ...manifestInput!.manifest,
            unsupported: true
        } as unknown as SuiteDataTransferManifest

        await expect(
            writeSuiteDataTransferPackageZip({
                ...input,
                dataManifests: [{ ...manifestInput!, manifest: malformedManifest }]
            })
        ).rejects.toMatchObject({ code: 'INVALID_MANIFEST' })

        await expect(
            writeSuiteDataTransferPackageZip({
                ...input,
                applications: [{ ...input.applications[0]!, sourceSnapshot: { ...sourceSnapshot, sourceSnapshotSha256: 'd'.repeat(64) } }]
            })
        ).rejects.toMatchObject({ code: 'INVALID_MANIFEST' })
    })

    it('rejects JSONL payloads that exceed the per-file input bound', async () => {
        const input = createInput()
        const manifestInput = input.dataManifests[0]!
        const oversizedPayload = new Uint8Array(MAX_SUITE_DATA_TRANSFER_FILE_BYTES + 1)

        await expect(
            writeSuiteDataTransferPackageZip({
                ...input,
                dataManifests: [
                    {
                        ...manifestInput,
                        datasets: [{ ...manifestInput.datasets[0]!, bytes: oversizedPayload }]
                    }
                ]
            })
        ).rejects.toMatchObject({ code: 'ARCHIVE_TOO_LARGE' })
    })

    it('rejects payloads whose measured compression ratio exceeds the package limit', async () => {
        const compressibleJsonl = encode(`{"value":"${'x'.repeat(512 * 1024)}"}\n`)

        await expect(writeSuiteDataTransferPackageZip(createInput(compressibleJsonl))).rejects.toMatchObject({
            code: 'COMPRESSION_RATIO_EXCEEDED'
        })
    })
})
