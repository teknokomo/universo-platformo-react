import { createHash } from 'node:crypto'
import { suiteDataTransferManifestSchema, suiteDataTransferPackageSchema } from '@teknokomo/platformo-react-contracts/archive'
import type { SuiteArchiveImportAnalysis } from '../../services/suiteArchiveImportContracts'
import type {
    ProductRuntimeAdapter,
    ProductRuntimeAdapterProvenanceAttestation,
    ProductRuntimeAdapterRegistry
} from '../../realtime/productRuntimeAdapterRegistry'
import {
    assessSuiteArchiveDataTransferPolicy,
    bindSuiteDataTransferAssessmentToPreviewFingerprint,
    createSuiteArchiveDataTransferPreviewSummary,
    getSuiteDataTransferApplyBlockers,
    validateSuiteDataTransferPackageForImport
} from '../../services/suiteArchiveImportDataTransfer'

const uuidV7 = (value: number): string => `018f12ab-1234-7abc-9abc-${value.toString(16).padStart(12, '0')}`
const digest = 'a'.repeat(64)
const sourceApplicationId = uuidV7(2)
const sourceMetahubId = uuidV7(5)
const productId = 'universo-mmoomm'
const productNamespace = 'metahub.universommoomm'
const productRevision = 'c'.repeat(40)
const sourceRelease = { releaseVersion: 'seed-1', sourceKind: 'application' as const, snapshotHash: digest }
const sourceSnapshot = {
    snapshotId: uuidV7(3),
    sourceSnapshotId: uuidV7(4),
    sourceSnapshotSha256: 'b'.repeat(64),
    consistency: 'immutable-source-revision' as const
}

const createDataTransferBinding = () => {
    const dataManifest = suiteDataTransferManifestSchema.parse({
        dataTransferVersion: 1,
        snapshot: {
            ...sourceSnapshot,
            sourceApplicationId,
            sourceRelease,
            capturedAt: '2026-12-19T00:00:00.000Z'
        },
        datasets: [],
        files: [],
        totals: { datasetCount: 0, fileCount: 0, recordCount: 0, byteCount: 0 }
    })
    const manifest = suiteDataTransferPackageSchema.parse({
        packageVersion: 1,
        applications: [
            {
                sourceApplicationId,
                manifestPath: `data-manifests/${sourceApplicationId}.json`,
                sourceRelease,
                sourceSnapshot
            }
        ],
        files: [
            {
                path: 'configuration/suite-export.zip',
                kind: 'configuration-suite-archive-v1',
                size: 1,
                compressedSize: 1,
                sha256: digest
            },
            {
                path: `data-manifests/${sourceApplicationId}.json`,
                kind: 'data-transfer-manifest-v1',
                sourceApplicationId,
                size: 1,
                compressedSize: 1,
                sha256: digest
            }
        ],
        totals: {
            applicationCount: 1,
            fileCount: 2,
            dataFileCount: 0,
            recordCount: 0,
            byteCount: 2,
            compressedByteCount: 2
        }
    })
    return { manifest, dataManifests: new Map([[sourceApplicationId, dataManifest]]), dataFiles: new Map() }
}

const createConfigurationAnalysis = (snapshotHash = digest): SuiteArchiveImportAnalysis =>
    ({
        archiveSha256: digest,
        trustedProductIds: [],
        manifest: { productArtifacts: [] },
        applications: [
            {
                sourceApplicationId,
                sourceKind: 'application',
                bundle: {
                    releaseVersion: sourceRelease.releaseVersion,
                    manifest: {
                        sourceCompositionLock: {
                            sourceGraphLock: {
                                sources: [
                                    {
                                        namespace: productNamespace,
                                        sourceMetahubId,
                                        owner: { kind: 'workspace', id: uuidV7(6) }
                                    }
                                ]
                            }
                        }
                    }
                },
                syncSource: { snapshotHash }
            }
        ]
    } as unknown as SuiteArchiveImportAnalysis)

const trustedAnalysis = (): SuiteArchiveImportAnalysis =>
    ({
        ...createConfigurationAnalysis(),
        trustedProductIds: [productId],
        manifest: {
            productArtifacts: [
                {
                    productId,
                    revision: productRevision,
                    adapterSha256: 'd'.repeat(64),
                    browserUiSha256: null,
                    contractAbiVersion: 1
                }
            ]
        }
    } as unknown as SuiteArchiveImportAnalysis)

const allowedDataset = {
    datasetKey: 'seed.catalog-items',
    category: 'seed' as const,
    sourceDatasetId: uuidV7(7),
    schema: { schemaId: 'seed.catalog-items', version: 1, sha256: 'e'.repeat(64) },
    scopeMapping: {
        sourceScope: { id: sourceMetahubId, kind: 'metahub' as const },
        targetScope: 'mapped-metahub' as const
    },
    recordOwnerFieldMapping: {
        fieldName: 'ownerId',
        sourceOwnerScopeId: sourceMetahubId,
        targetOwnerRole: 'target-scope-owner' as const
    },
    idRemapping: {
        strategy: 'persisted-import-operation-map' as const,
        sourceRecordIdField: 'id',
        targetRecordIdField: 'targetId',
        targetIdFormat: 'uuidv7' as const,
        mappingKey: 'snapshot-dataset-source-record' as const,
        retryBehavior: 'reuse-existing-map' as const
    },
    recordReferenceMappings: [],
    recordCount: 1,
    byteCount: 12
}

const allowedDataTransferPolicy = [
    {
        datasetKey: allowedDataset.datasetKey,
        category: allowedDataset.category,
        schema: allowedDataset.schema,
        recordSchema: {
            fields: [
                { name: 'id', targetName: 'targetId', type: 'uuidv7' as const, required: true, nullable: false },
                { name: 'ownerId', targetName: 'ownerId', type: 'uuidv7' as const, required: true, nullable: false },
                { name: 'name', targetName: 'name', type: 'string' as const, required: true, nullable: false, maxLength: 80 }
            ]
        },
        allowedSourceScopeKinds: ['metahub' as const],
        allowedTargetScopes: ['mapped-metahub' as const],
        allowedTargetOwnerRoles: ['target-scope-owner' as const],
        allowOwnerlessRecords: false,
        maxRecordCount: 10,
        maxByteCount: 1_024
    }
]

const createNonEmptyDataTransferBinding = (
    dataset = allowedDataset,
    record: Readonly<Record<string, unknown>> = { id: uuidV7(9), ownerId: sourceMetahubId, name: 'Factory' }
) => {
    const records = [record]
    const payload = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8')
    const payloadSha256 = createHash('sha256').update(payload).digest('hex')
    const boundDataset = { ...dataset, recordCount: records.length, byteCount: payload.byteLength }
    const dataManifest = suiteDataTransferManifestSchema.parse({
        dataTransferVersion: 1,
        snapshot: {
            ...sourceSnapshot,
            sourceApplicationId,
            sourceRelease,
            capturedAt: '2026-12-19T00:00:00.000Z'
        },
        datasets: [boundDataset],
        files: [
            {
                path: 'data/catalog-items.jsonl',
                kind: 'jsonl-dataset',
                format: 'jsonl',
                encoding: 'utf-8',
                datasetKey: dataset.datasetKey,
                sourceDatasetId: dataset.sourceDatasetId,
                sourceDataFileId: uuidV7(8),
                size: payload.byteLength,
                sha256: payloadSha256,
                recordCount: records.length
            }
        ],
        totals: { datasetCount: 1, fileCount: 1, recordCount: records.length, byteCount: payload.byteLength }
    })
    const emptyBinding = createDataTransferBinding()
    const dataFilePath = `applications/${sourceApplicationId}/data/catalog-items.jsonl`
    const dataFile = {
        path: dataFilePath,
        kind: 'jsonl-dataset' as const,
        sourceApplicationId,
        datasetKey: boundDataset.datasetKey,
        sourceDatasetId: boundDataset.sourceDatasetId,
        sourceDataFileId: uuidV7(8),
        size: payload.byteLength,
        compressedSize: payload.byteLength,
        sha256: payloadSha256,
        recordCount: records.length
    }
    return {
        manifest: suiteDataTransferPackageSchema.parse({
            ...emptyBinding.manifest,
            files: [...emptyBinding.manifest.files, dataFile],
            totals: {
                ...emptyBinding.manifest.totals,
                fileCount: emptyBinding.manifest.totals.fileCount + 1,
                dataFileCount: 1,
                recordCount: records.length,
                byteCount: emptyBinding.manifest.totals.byteCount + payload.byteLength,
                compressedByteCount: emptyBinding.manifest.totals.compressedByteCount + payload.byteLength
            }
        }),
        dataManifests: new Map([[sourceApplicationId, dataManifest]]),
        dataFiles: new Map([[dataFilePath, payload]])
    }
}

const createTrustedAdapter = (allowlist = allowedDataTransferPolicy): ProductRuntimeAdapter =>
    ({
        policyVersion: 1,
        manifest: {
            productId,
            productVersion: '1.0.0',
            protocolVersion: 1,
            schemaFingerprint: 'schema-v1',
            suiteArchiveSources: [{ namespace: productNamespace }],
            suiteDataTransferAllowlist: allowlist
        },
        suiteDataTransferCodecs: Object.fromEntries(
            allowlist.map(({ datasetKey }) => [
                datasetKey,
                {
                    storageBinding: {
                        objectCodename: 'MmoommPlayerProfile',
                        ownerFieldCodename: 'OwnerUserId',
                        revisionFieldCodename: 'Revision',
                        stateFieldCodename: 'StateJson'
                    },
                    projectSourceRecord: () => ({ ok: true, value: {} }),
                    mergeTargetRecord: () => ({ ok: true, value: {} })
                }
            ])
        ),
        createRoomPolicy: () => ({})
    } as unknown as ProductRuntimeAdapter)

const createTrustedAdapterRegistry = (
    adapters: ProductRuntimeAdapter[],
    provenanceOverrides: Partial<ProductRuntimeAdapterProvenanceAttestation> = {}
): Pick<ProductRuntimeAdapterRegistry, 'list' | 'resolveVerifiedArtifactProvenance'> =>
    ({
        list: () => adapters,
        resolveVerifiedArtifactProvenance: (adapter: ProductRuntimeAdapter) =>
            adapters.includes(adapter)
                ? {
                      sourceKind: 'git',
                      sourceRevision: productRevision,
                      sourceRepositoryUrl: 'https://github.com/teknokomo/universo-mmoomm-playcanvas.git',
                      packageName: '@teknokomo/universo-mmoomm-playcanvas',
                      packageVersion: '1.0.0',
                      packageIntegritySha256: 'd'.repeat(64),
                      productId,
                      productVersion: '1.0.0',
                      protocolVersion: 1,
                      schemaFingerprint: 'schema-v1',
                      adapterArtifactSha256: null,
                      ...provenanceOverrides
                  }
                : undefined
    } as Pick<ProductRuntimeAdapterRegistry, 'list' | 'resolveVerifiedArtifactProvenance'>)

describe('suiteArchiveImportDataTransfer', () => {
    it('binds data manifests to the exact release from the nested configuration archive', () => {
        const dataTransfer = createDataTransferBinding()

        expect(validateSuiteDataTransferPackageForImport(dataTransfer, createConfigurationAnalysis())).toEqual([])
        expect(validateSuiteDataTransferPackageForImport(dataTransfer, createConfigurationAnalysis('c'.repeat(64)))).toEqual([
            {
                code: 'DATA_TRANSFER_CONFIGURATION_BINDING_MISMATCH',
                message: 'A data manifest does not match the application release contained in the configuration archive.'
            }
        ])
    })

    it('reports authenticated target scopes and owner roles without exposing archive identifiers', () => {
        const baseDataTransfer = createDataTransferBinding()
        const dataTransfer = {
            ...baseDataTransfer,
            manifest: {
                ...baseDataTransfer.manifest,
                totals: { ...baseDataTransfer.manifest.totals, dataFileCount: 2, recordCount: 3 }
            },
            dataManifests: new Map([
                [
                    sourceApplicationId,
                    {
                        datasets: [
                            {
                                datasetKey: 'catalog.item-definitions',
                                category: 'seed',
                                recordCount: 2,
                                scopeMapping: { targetScope: 'mapped-application' },
                                recordOwnerFieldMapping: null
                            },
                            {
                                datasetKey: 'runtime.pilot-state',
                                category: 'selected-runtime',
                                recordCount: 1,
                                scopeMapping: { targetScope: 'import-workspace' },
                                recordOwnerFieldMapping: { targetOwnerRole: 'importing-principal' }
                            }
                        ]
                    }
                ]
            ])
        } as unknown as ReturnType<typeof createDataTransferBinding>

        const summary = createSuiteArchiveDataTransferPreviewSummary(dataTransfer)
        expect(summary).toEqual({
            applications: 1,
            datasets: 2,
            files: 2,
            records: 3,
            recordCategories: [
                { category: 'seed', datasets: 1, records: 2 },
                { category: 'selected-runtime', datasets: 1, records: 1 }
            ],
            targetScopes: ['import-workspace', 'mapped-application'],
            ownerRoles: [{ role: 'importing-principal', datasets: 1 }]
        })
        expect(JSON.stringify(summary)).not.toContain(sourceApplicationId)
    })

    it('blocks unsupported mappings and allows importing-principal application scope', () => {
        const emptyDataTransfer = createDataTransferBinding()
        expect(getSuiteDataTransferApplyBlockers(emptyDataTransfer)).toEqual([])

        const nonEmptyDataTransfer = createNonEmptyDataTransferBinding()
        expect(getSuiteDataTransferApplyBlockers(nonEmptyDataTransfer)).toEqual([
            {
                code: 'DATA_TRANSFER_APPLY_UNAVAILABLE',
                message: 'This host can inspect the data package but cannot safely apply its records yet.'
            }
        ])

        const supportedApplicationDataset = {
            ...allowedDataset,
            scopeMapping: {
                sourceScope: { id: sourceApplicationId, kind: 'application' as const },
                targetScope: 'mapped-application' as const
            },
            recordOwnerFieldMapping: {
                fieldName: 'ownerId',
                sourceOwnerScopeId: sourceApplicationId,
                targetOwnerRole: 'importing-principal' as const
            }
        }
        expect(getSuiteDataTransferApplyBlockers(createNonEmptyDataTransferBinding(supportedApplicationDataset))).toEqual([])
    })

    it('accepts datasets only when the exact trusted adapter allowlist and source scope match', () => {
        const assessment = assessSuiteArchiveDataTransferPolicy(
            createNonEmptyDataTransferBinding(),
            trustedAnalysis(),
            createTrustedAdapterRegistry([createTrustedAdapter()])
        )

        expect(assessment).toMatchObject({ verifiedDatasets: 1, blockedDatasets: 0, pendingTargetMappings: 1, blockers: [] })
        expect(assessment.fingerprint).toMatch(/^[a-f0-9]{64}$/u)
    })

    it('validates every JSONL payload against the exact trusted product record schema', () => {
        const valid = createNonEmptyDataTransferBinding()
        expect(
            assessSuiteArchiveDataTransferPolicy(valid, trustedAnalysis(), createTrustedAdapterRegistry([createTrustedAdapter()]))
        ).toMatchObject({ verifiedDatasets: 1, blockedDatasets: 0, blockers: [] })

        const missingPayload = { ...valid, dataFiles: new Map() }
        expect(
            assessSuiteArchiveDataTransferPolicy(missingPayload, trustedAnalysis(), createTrustedAdapterRegistry([createTrustedAdapter()]))
        ).toMatchObject({ verifiedDatasets: 0, blockedDatasets: 1 })

        const malformedPayload = createNonEmptyDataTransferBinding(allowedDataset, { id: 'bad', ownerId: 'bad', name: 42 })
        expect(
            assessSuiteArchiveDataTransferPolicy(
                malformedPayload,
                trustedAnalysis(),
                createTrustedAdapterRegistry([createTrustedAdapter()])
            )
        ).toMatchObject({ verifiedDatasets: 0, blockedDatasets: 1 })
    })

    it('requires a trusted product codec and does not request manual mapping for importing-principal application data', () => {
        const withoutCodec = {
            ...createTrustedAdapter(),
            suiteDataTransferCodecs: undefined
        } as unknown as ProductRuntimeAdapter
        expect(
            assessSuiteArchiveDataTransferPolicy(
                createNonEmptyDataTransferBinding(),
                trustedAnalysis(),
                createTrustedAdapterRegistry([withoutCodec])
            )
        ).toMatchObject({ verifiedDatasets: 0, blockedDatasets: 1 })

        const dataset = {
            ...allowedDataset,
            scopeMapping: { ...allowedDataset.scopeMapping, targetScope: 'mapped-application' as const },
            recordOwnerFieldMapping: {
                ...allowedDataset.recordOwnerFieldMapping,
                targetOwnerRole: 'importing-principal' as const
            }
        }
        const allowlist = [
            {
                ...allowedDataTransferPolicy[0]!,
                allowedTargetScopes: ['mapped-application' as const],
                allowedTargetOwnerRoles: ['importing-principal' as const]
            }
        ]
        expect(
            assessSuiteArchiveDataTransferPolicy(
                createNonEmptyDataTransferBinding(dataset),
                trustedAnalysis(),
                createTrustedAdapterRegistry([createTrustedAdapter(allowlist)])
            )
        ).toMatchObject({ verifiedDatasets: 1, blockedDatasets: 0, pendingTargetMappings: 0, blockers: [] })
    })

    it('blocks unsupported, over-limit, or source-scope-substituted datasets without exposing source IDs', () => {
        const analysis = trustedAnalysis()
        const overLimitAssessment = assessSuiteArchiveDataTransferPolicy(
            createNonEmptyDataTransferBinding(),
            analysis,
            createTrustedAdapterRegistry([
                createTrustedAdapter([
                    {
                        ...allowedDataTransferPolicy[0]!,
                        maxByteCount: 1
                    }
                ])
            ])
        )
        const substitutedScopeAssessment = assessSuiteArchiveDataTransferPolicy(
            createNonEmptyDataTransferBinding({
                ...allowedDataset,
                scopeMapping: {
                    ...allowedDataset.scopeMapping,
                    sourceScope: { id: uuidV7(99), kind: 'metahub' }
                },
                recordOwnerFieldMapping: {
                    ...allowedDataset.recordOwnerFieldMapping,
                    sourceOwnerScopeId: uuidV7(99)
                }
            }),
            analysis,
            createTrustedAdapterRegistry([createTrustedAdapter()])
        )
        const missingAdapterAssessment = assessSuiteArchiveDataTransferPolicy(
            createNonEmptyDataTransferBinding(),
            analysis,
            createTrustedAdapterRegistry([])
        )

        for (const assessment of [overLimitAssessment, substitutedScopeAssessment, missingAdapterAssessment]) {
            expect(assessment).toMatchObject({ verifiedDatasets: 0, blockedDatasets: 1, pendingTargetMappings: 1 })
            expect(assessment.blockers).toEqual([
                {
                    code: 'PRODUCT_DATA_TRANSFER_DATASET_POLICY_BLOCKED',
                    message: 'One or more data-transfer datasets are not covered by the exact trusted product adapter policy.'
                }
            ])
            expect(JSON.stringify(assessment)).not.toContain(sourceApplicationId)
            expect(JSON.stringify(assessment)).not.toContain(sourceMetahubId)
        }
    })

    it('changes the policy fingerprint when the target mapping changes', () => {
        const dataTransfer = createNonEmptyDataTransferBinding()
        const targetScopePolicy = [
            {
                ...allowedDataTransferPolicy[0]!,
                allowedTargetScopes: ['mapped-metahub' as const, 'mapped-application' as const]
            }
        ]
        const first = assessSuiteArchiveDataTransferPolicy(
            dataTransfer,
            trustedAnalysis(),
            createTrustedAdapterRegistry([createTrustedAdapter(targetScopePolicy)])
        )
        const changedDataTransfer = createNonEmptyDataTransferBinding({
            ...allowedDataset,
            scopeMapping: { ...allowedDataset.scopeMapping, targetScope: 'mapped-application' }
        })
        const second = assessSuiteArchiveDataTransferPolicy(
            changedDataTransfer,
            trustedAnalysis(),
            createTrustedAdapterRegistry([createTrustedAdapter(targetScopePolicy)])
        )

        expect(first.verifiedDatasets).toBe(1)
        expect(second.verifiedDatasets).toBe(1)
        expect(second.fingerprint).not.toBe(first.fingerprint)
    })

    it('blocks stale adapter trust when the current registry revision, package hash, or instance changed', () => {
        const staleAdapter = createTrustedAdapter()
        const replacementAdapter = createTrustedAdapter()
        const replacedInstanceRegistry = {
            list: () => [replacementAdapter],
            resolveVerifiedArtifactProvenance: (adapter: ProductRuntimeAdapter) =>
                adapter === staleAdapter
                    ? {
                          sourceKind: 'git' as const,
                          sourceRevision: productRevision,
                          sourceRepositoryUrl: 'https://github.com/teknokomo/universo-mmoomm-playcanvas.git',
                          packageName: '@teknokomo/universo-mmoomm-playcanvas',
                          packageVersion: '1.0.0',
                          packageIntegritySha256: 'd'.repeat(64),
                          productId,
                          productVersion: '1.0.0',
                          protocolVersion: 1,
                          schemaFingerprint: 'schema-v1',
                          adapterArtifactSha256: null
                      }
                    : undefined
        } as unknown as Pick<ProductRuntimeAdapterRegistry, 'list' | 'resolveVerifiedArtifactProvenance'>
        const assessments = [
            assessSuiteArchiveDataTransferPolicy(
                createNonEmptyDataTransferBinding(),
                trustedAnalysis(),
                createTrustedAdapterRegistry([createTrustedAdapter()], { sourceRevision: 'b'.repeat(40) })
            ),
            assessSuiteArchiveDataTransferPolicy(
                createNonEmptyDataTransferBinding(),
                trustedAnalysis(),
                createTrustedAdapterRegistry([createTrustedAdapter()], { packageIntegritySha256: 'f'.repeat(64) })
            ),
            assessSuiteArchiveDataTransferPolicy(createNonEmptyDataTransferBinding(), trustedAnalysis(), replacedInstanceRegistry)
        ]

        for (const assessment of assessments) {
            expect(assessment).toMatchObject({ verifiedDatasets: 0, blockedDatasets: 1, pendingTargetMappings: 1 })
            expect(assessment.blockers).toEqual([
                {
                    code: 'PRODUCT_DATA_TRANSFER_DATASET_POLICY_BLOCKED',
                    message: 'One or more data-transfer datasets are not covered by the exact trusted product adapter policy.'
                }
            ])
        }
    })

    it('binds importing user and target application identity into the preview fingerprint', () => {
        const assessment = assessSuiteArchiveDataTransferPolicy(
            createNonEmptyDataTransferBinding(),
            trustedAnalysis(),
            createTrustedAdapterRegistry([createTrustedAdapter()])
        )
        const base = {
            basePreviewFingerprint: digest,
            assessment,
            importingUserId: uuidV7(20),
            targetApplicationId: uuidV7(21)
        }
        const fingerprint = bindSuiteDataTransferAssessmentToPreviewFingerprint(base)

        expect(bindSuiteDataTransferAssessmentToPreviewFingerprint(base)).toBe(fingerprint)
        expect(bindSuiteDataTransferAssessmentToPreviewFingerprint({ ...base, importingUserId: uuidV7(22) })).not.toBe(fingerprint)
        expect(bindSuiteDataTransferAssessmentToPreviewFingerprint({ ...base, targetApplicationId: uuidV7(23) })).not.toBe(fingerprint)
    })
})
