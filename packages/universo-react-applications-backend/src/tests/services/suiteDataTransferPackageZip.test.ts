import { createHash } from 'node:crypto'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import {
    SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
    SUITE_DATA_TRANSFER_PACKAGE_VERSION,
    suiteDataTransferPackageSchema,
    type SuiteDataTransferManifest,
    type SuiteDataTransferPackage,
    type SuiteDataTransferPackageFile
} from '@teknokomo/platformo-react-contracts/archive'
import { readSuiteDataTransferPackageZip } from '../../services/suiteDataTransferPackageZip'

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

const createOuterPackage = async (
    datasetBytes = encode('{"id":"019f0000-0000-7000-8000-000000000001","Code":"ORE"}\n'),
    addUndeclaredFile = false,
    mismatchSourceSnapshot = false
): Promise<Uint8Array> => {
    const configurationBytes = encode('the nested configuration ZIP is intentionally opaque to this reader')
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
    const dataManifestBytes = encode(JSON.stringify(dataManifest))
    const rawFiles = [
        {
            path: SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH,
            kind: 'configuration-suite-archive-v1' as const,
            bytes: configurationBytes
        },
        {
            path: `data-manifests/${sourceApplicationId}.json`,
            kind: 'data-transfer-manifest-v1' as const,
            sourceApplicationId,
            bytes: dataManifestBytes
        },
        {
            path: `applications/${sourceApplicationId}/${dataManifest.files[0]!.path}`,
            kind: 'jsonl-dataset' as const,
            sourceApplicationId,
            datasetKey: 'mmoomm.seed.item-catalog',
            sourceDatasetId,
            sourceDataFileId,
            recordCount: 1,
            bytes: datasetBytes
        }
    ]

    const zipWriter = new ZipWriter(new Uint8ArrayWriter())
    const packageFiles: SuiteDataTransferPackageFile[] = []
    for (const file of rawFiles) {
        const metadata = await zipWriter.add(file.path, new Uint8ArrayReader(file.bytes), { level: 0 })
        if (file.kind === 'configuration-suite-archive-v1') {
            packageFiles.push({
                path: file.path,
                kind: file.kind,
                size: file.bytes.byteLength,
                compressedSize: metadata.compressedSize,
                sha256: digest(file.bytes)
            })
        } else if (file.kind === 'data-transfer-manifest-v1') {
            packageFiles.push({
                path: file.path,
                kind: file.kind,
                sourceApplicationId: file.sourceApplicationId,
                size: file.bytes.byteLength,
                compressedSize: metadata.compressedSize,
                sha256: digest(file.bytes)
            })
        } else {
            packageFiles.push({
                path: file.path,
                kind: file.kind,
                sourceApplicationId: file.sourceApplicationId,
                datasetKey: file.datasetKey,
                sourceDatasetId: file.sourceDatasetId,
                sourceDataFileId: file.sourceDataFileId,
                size: file.bytes.byteLength,
                compressedSize: metadata.compressedSize,
                sha256: digest(file.bytes),
                recordCount: file.recordCount
            })
        }
    }

    if (addUndeclaredFile) await zipWriter.add('unexpected.bin', new Uint8ArrayReader(encode('extra')), { level: 0 })

    const packageManifest: SuiteDataTransferPackage = suiteDataTransferPackageSchema.parse({
        packageVersion: SUITE_DATA_TRANSFER_PACKAGE_VERSION,
        applications: [
            {
                sourceApplicationId,
                manifestPath: `data-manifests/${sourceApplicationId}.json`,
                sourceRelease,
                sourceSnapshot: mismatchSourceSnapshot ? { ...sourceSnapshot, sourceSnapshotSha256: 'd'.repeat(64) } : sourceSnapshot
            }
        ],
        files: packageFiles,
        totals: {
            applicationCount: 1,
            fileCount: packageFiles.length,
            dataFileCount: 1,
            recordCount: 1,
            byteCount: packageFiles.reduce((sum, file) => sum + file.size, 0),
            compressedByteCount: packageFiles.reduce((sum, file) => sum + file.compressedSize, 0)
        }
    })
    await zipWriter.add('manifest.json', new Uint8ArrayReader(encode(JSON.stringify(packageManifest))), { level: 0 })
    return zipWriter.close()
}

describe('suiteDataTransferPackageZip', () => {
    it('validates package inventory, data-manifest binding, and actual JSONL record counts before returning the nested archive', async () => {
        const result = await readSuiteDataTransferPackageZip(await createOuterPackage())

        expect(result.manifest.applications).toHaveLength(1)
        expect(result.dataManifests.get(sourceApplicationId)?.snapshot.sourceRelease).toEqual(sourceRelease)
        expect(result.dataFileRecordCounts.get(`applications/${sourceApplicationId}/data/item-catalog.jsonl`)).toBe(1)
        expect(result.files.get(SUITE_DATA_TRANSFER_PACKAGE_CONFIGURATION_PATH)).toEqual(
            encode('the nested configuration ZIP is intentionally opaque to this reader')
        )
    })

    it('rejects JSONL payloads whose actual record count differs from the declared count', async () => {
        const mismatchedRows = encode('{"id":"first"}\n{"id":"second"}\n')

        await expect(readSuiteDataTransferPackageZip(await createOuterPackage(mismatchedRows))).rejects.toMatchObject({
            code: 'INVALID_MANIFEST'
        })
    })

    it('rejects a data manifest bound to another source snapshot', async () => {
        await expect(readSuiteDataTransferPackageZip(await createOuterPackage(undefined, false, true))).rejects.toMatchObject({
            code: 'INVALID_MANIFEST'
        })
    })

    it.each([
        ['invalid JSON', encode('not-json\n')],
        ['non-object JSON', encode('[]\n')],
        ['blank record', encode('{"id":"first"}\n\n')],
        ['invalid UTF-8', Uint8Array.of(0xff)]
    ])('rejects %s JSONL records', async (_caseName, datasetBytes) => {
        await expect(readSuiteDataTransferPackageZip(await createOuterPackage(datasetBytes))).rejects.toMatchObject({
            code: 'INVALID_MANIFEST'
        })
    })

    it('rejects extra ZIP entries that are absent from the outer manifest', async () => {
        await expect(readSuiteDataTransferPackageZip(await createOuterPackage(undefined, true))).rejects.toMatchObject({
            code: 'INVALID_MANIFEST'
        })
    })
})
