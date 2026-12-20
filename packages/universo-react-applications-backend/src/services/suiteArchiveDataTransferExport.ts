import { createHash } from 'node:crypto'
import stableStringify from 'json-stable-stringify'
import {
    MAX_SUITE_DATA_TRANSFER_FILE_BYTES,
    MAX_SUITE_DATA_TRANSFER_FILE_RECORDS,
    MAX_SUITE_DATA_TRANSFER_TOTAL_BYTES,
    MAX_SUITE_DATA_TRANSFER_TOTAL_RECORDS,
    SUITE_DATA_TRANSFER_MANIFEST_VERSION,
    suiteDataTransferAllowlistSchema,
    suiteDataTransferManifestSchema,
    validateSuiteDataTransferManifestAllowlist,
    validateSuiteDataTransferRecords,
    type SuiteDataTransferManifest
} from '@teknokomo/platformo-react-contracts/archive'
import { qColumn, qSchemaTable } from '@universo-react/database'
import { isCanonicalSchemaName } from '@universo-react/migrations-core'
import { generateUuidV7, isUuidV7, isValidUuid, type DbExecutor } from '@universo-react/utils'
import type { ProductRuntimeAdapter, ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type {
    ProductRuntimeAdapterSuiteDataTransferAllowlistEntry,
    ProductRuntimeSuiteDataTransferCodec
} from '../realtime/productRuntimeAdapterTypes'
import type { PreparedApplication } from './suiteArchiveExportPlanning'
import { SuiteArchiveExportError } from './suiteArchiveExportPlanning'
import { IDENTIFIER_REGEX, runtimeCodenameTextSql, runtimeObjectFilterSql } from '../shared/runtimeHelpers'
import { asRecord } from './suiteArchiveImportValidationUtils'

const MAX_RECORDS_PER_PRODUCT_DATASET = 1
const RUNTIME_CODENAME_REGEX = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/u
const SOURCE_ROW_ACTIVE_FILTER = [
    'source_row."_upl_archived" = false',
    'source_row."_upl_deleted" = false',
    'source_row."_app_archived" = false',
    'source_row."_app_deleted" = false'
].join(' AND ')

type SourceObjectRow = { id: string; table_name: string | null }
type SourceFieldRow = { codename: string; column_name: string; data_type: string }
type SourceObject = Readonly<{
    id: string
    tableName: string
    fields: ReadonlyMap<string, SourceFieldRow>
}>
type SourceRuntimeRow = Record<string, unknown> & { id: string }

type PackageProductArtifact = Readonly<{
    productId: string
    revision: string
    adapterSha256: string
}>

export type SuiteDataTransferExportManifestApplication = Readonly<{
    sourceApplicationId: string
    manifestPath: string
    sourceRelease: SuiteDataTransferManifest['snapshot']['sourceRelease']
    sourceSnapshot: Readonly<{
        snapshotId: string
        sourceSnapshotId: string
        sourceSnapshotSha256: string
        consistency: 'repeatable-read'
    }>
}>

export type SuiteDataTransferExportDataset = Readonly<{
    sourceApplicationId: string
    datasetKey: string
    sourceDatasetId: string
    sourceDataFileId: string
    path: string
    sha256: string
    bytes: Uint8Array
    recordCount: number
    manifestFile: SuiteDataTransferManifest['files'][number]
}>

export type SuiteDataTransferExportApplication = Readonly<{
    application: SuiteDataTransferExportManifestApplication
    manifest: SuiteDataTransferManifest
    datasets: readonly SuiteDataTransferExportDataset[]
}>

export interface CaptureSuiteArchiveDataTransferInput {
    readonly executor: DbExecutor
    readonly authenticatedOwnerId: string
    readonly preparedApplications: readonly PreparedApplication[]
    readonly productArtifacts: readonly PackageProductArtifact[]
    readonly registry?: ProductRuntimeAdapterRegistry
    readonly selectedDataCategories: readonly string[]
    readonly snapshotId?: string
    readonly capturedAt?: string
}

const sha256 = (value: Uint8Array | string): string => createHash('sha256').update(value).digest('hex')
const stableJson = (value: unknown): string => stableStringify(value) ?? ''

const failExport = (statusCode: 409 | 413, code: string): never => {
    throw new SuiteArchiveExportError(statusCode, code)
}

const productArtifactMatches = (
    adapter: ProductRuntimeAdapter,
    artifacts: readonly PackageProductArtifact[],
    registry: ProductRuntimeAdapterRegistry | undefined
): boolean => {
    const artifactMatches = artifacts.filter((artifact) => artifact.productId === adapter.manifest.productId)
    if (artifactMatches.length !== 1 || !registry) return false
    const artifact = artifactMatches[0]!
    let provenance
    try {
        provenance = registry.resolveVerifiedArtifactProvenance(adapter)
    } catch {
        return false
    }
    return Boolean(
        provenance &&
            provenance.sourceKind === 'git' &&
            provenance.sourceRevision === artifact.revision &&
            provenance.packageIntegritySha256 === artifact.adapterSha256 &&
            provenance.productId === adapter.manifest.productId &&
            provenance.productVersion === adapter.manifest.productVersion &&
            provenance.protocolVersion === adapter.manifest.protocolVersion &&
            provenance.schemaFingerprint === adapter.manifest.schemaFingerprint
    )
}

const sourceNamespacesFor = (prepared: PreparedApplication): readonly string[] => {
    const namespaces = prepared.sourceCompositionLock.sources
        .map((source) => source.namespace)
        .filter((namespace): namespace is string => typeof namespace === 'string')
    return [...new Set(namespaces)]
}

const resolveTrustedProductAdapter = (
    prepared: PreparedApplication,
    artifacts: readonly PackageProductArtifact[],
    registry: ProductRuntimeAdapterRegistry | undefined
): ProductRuntimeAdapter | null => {
    const sourceNamespaces = sourceNamespacesFor(prepared)
    if (sourceNamespaces.length === 0 || !registry) return null

    const candidates = registry.list().filter((adapter) => {
        const declared = adapter.manifest.suiteArchiveSources
        if (!Array.isArray(declared) || declared.length === 0) return false
        const declaredNamespaces = declared.map(({ namespace }) => namespace)
        if (new Set(declaredNamespaces).size !== declaredNamespaces.length) return false
        if (!declaredNamespaces.every((namespace) => sourceNamespaces.filter((source) => source === namespace).length === 1)) return false
        return true
    })
    if (candidates.length > 1) failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_POLICY_AMBIGUOUS')
    const adapter = candidates[0]
    if (!adapter) return null
    if (!productArtifactMatches(adapter, artifacts, registry)) {
        return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_ADAPTER_UNTRUSTED')
    }
    return adapter
}

const resolveSourceObject = async (input: {
    readonly executor: DbExecutor
    readonly schemaName: string
    readonly objectCodename: string
    readonly requiredFields: readonly Readonly<{ codename: string; dataType: string }>[]
}): Promise<SourceObject> => {
    if (!isCanonicalSchemaName(input.schemaName) || !RUNTIME_CODENAME_REGEX.test(input.objectCodename)) {
        return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_SCHEMA_INVALID')
    }
    const objects = await input.executor.query<SourceObjectRow>(
        `SELECT id, table_name
           FROM ${qSchemaTable(input.schemaName, '_app_objects')}
          WHERE ${runtimeObjectFilterSql('kind', 'config')}
            AND ${runtimeCodenameTextSql('codename')} = $1
            AND _upl_archived = false
            AND _upl_deleted = false
            AND _app_archived = false
            AND _app_deleted = false
          ORDER BY id ASC
          LIMIT 2`,
        [input.objectCodename]
    )
    const object = objects[0]
    if (!object || objects.length !== 1 || typeof object.table_name !== 'string' || !IDENTIFIER_REGEX.test(object.table_name)) {
        return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_OBJECT_UNAVAILABLE')
    }

    const components = await input.executor.query<SourceFieldRow>(
        `SELECT ${runtimeCodenameTextSql('codename')} AS codename, column_name, data_type
           FROM ${qSchemaTable(input.schemaName, '_app_components')}
          WHERE object_id = $1
            AND parent_component_id IS NULL
            AND _upl_archived = false
            AND _upl_deleted = false
            AND _app_archived = false
            AND _app_deleted = false
          ORDER BY sort_order ASC, id ASC`,
        [object.id]
    )
    const fields = new Map<string, SourceFieldRow>()
    const columnNames = new Set<string>()
    for (const component of components) {
        if (
            typeof component.codename !== 'string' ||
            !RUNTIME_CODENAME_REGEX.test(component.codename) ||
            typeof component.column_name !== 'string' ||
            !IDENTIFIER_REGEX.test(component.column_name) ||
            typeof component.data_type !== 'string' ||
            fields.has(component.codename) ||
            columnNames.has(component.column_name)
        ) {
            return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_SCHEMA_INVALID')
        }
        fields.set(component.codename, component)
        columnNames.add(component.column_name)
    }
    for (const required of input.requiredFields) {
        if (fields.get(required.codename)?.data_type !== required.dataType) {
            return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_SCHEMA_INVALID')
        }
    }
    return { id: object.id, tableName: object.table_name, fields }
}

const resolveIdentityAndOwnerFields = (
    entry: ProductRuntimeAdapterSuiteDataTransferAllowlistEntry
): Readonly<{ idFieldName: string; targetIdFieldName: string; ownerFieldName: string }> => {
    const identities = entry.recordSchema.fields.filter((field) => field.type === 'uuidv7')
    const owners = entry.recordSchema.fields.filter((field) => field.name === 'ownerUserId' && field.type === 'uuid')
    if (identities.length !== 1 || owners.length !== 1 || identities[0]!.targetName !== 'id') {
        return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_POLICY_UNSUPPORTED')
    }
    return {
        idFieldName: identities[0]!.name,
        targetIdFieldName: identities[0]!.targetName,
        ownerFieldName: owners[0]!.name
    }
}

const loadOwnedSourceRows = async (input: {
    readonly executor: DbExecutor
    readonly schemaName: string
    readonly authenticatedOwnerId: string
    readonly storageBinding: ProductRuntimeSuiteDataTransferCodec['storageBinding']
    readonly maxRecords: number
}): Promise<readonly Readonly<{ id: string; fields: Readonly<Record<string, unknown>> }>[]> => {
    const binding = input.storageBinding
    const object = await resolveSourceObject({
        executor: input.executor,
        schemaName: input.schemaName,
        objectCodename: binding.objectCodename,
        requiredFields: [
            { codename: binding.ownerFieldCodename, dataType: 'STRING' },
            { codename: binding.revisionFieldCodename, dataType: 'NUMBER' },
            { codename: binding.stateFieldCodename, dataType: 'STRING' }
        ]
    })
    const sourceFields = [binding.ownerFieldCodename, binding.revisionFieldCodename, binding.stateFieldCodename].map((codename) =>
        object.fields.get(codename)
    )
    if (sourceFields.some((field) => !field)) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_SCHEMA_INVALID')
    const resolvedSourceFields = sourceFields as SourceFieldRow[]
    const ownerField = resolvedSourceFields[0]!
    const projection = resolvedSourceFields.map(
        (field, index) => `source_row.${qColumn(field.column_name)} AS ${qColumn(`field_${index}`)}`
    )
    const rows = await input.executor.query<SourceRuntimeRow>(
        `SELECT source_row.${qColumn('id')} AS id, ${projection.join(', ')}
           FROM ${qSchemaTable(input.schemaName, object.tableName)} AS source_row
          WHERE ${SOURCE_ROW_ACTIVE_FILTER}
            AND LOWER(source_row.${qColumn(ownerField.column_name)}::text) = LOWER($1::text)
          ORDER BY source_row.${qColumn('id')} ASC
          LIMIT $2`,
        [input.authenticatedOwnerId, input.maxRecords + 1]
    )
    if (rows.length > input.maxRecords) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_RECORD_LIMIT_EXCEEDED')
    return rows.map((row) => {
        if (!isUuidV7(row.id)) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_RECORD_INVALID')
        const fields: Record<string, unknown> = {}
        resolvedSourceFields.forEach((field, index) => {
            fields[field.codename] = row[`field_${index}`]
        })
        return { id: row.id, fields }
    })
}

const captureDataset = async (input: {
    readonly executor: DbExecutor
    readonly authenticatedOwnerId: string
    readonly schemaName: string
    readonly applicationId: string
    readonly entry: ProductRuntimeAdapterSuiteDataTransferAllowlistEntry
    readonly codec: ProductRuntimeSuiteDataTransferCodec
}): Promise<
    Readonly<{
        manifest: SuiteDataTransferManifest['datasets'][number]
        file?: SuiteDataTransferExportDataset
    }>
> => {
    if (
        input.entry.category !== 'selected-runtime' ||
        !input.entry.allowedSourceScopeKinds.includes('application') ||
        !input.entry.allowedTargetScopes.includes('mapped-application') ||
        !input.entry.allowedTargetOwnerRoles.includes('importing-principal') ||
        input.entry.allowOwnerlessRecords
    ) {
        return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_POLICY_UNSUPPORTED')
    }
    const { idFieldName, targetIdFieldName, ownerFieldName } = resolveIdentityAndOwnerFields(input.entry)
    const maxRecords = Math.min(input.entry.maxRecordCount, MAX_RECORDS_PER_PRODUCT_DATASET)
    const rows = await loadOwnedSourceRows({
        executor: input.executor,
        schemaName: input.schemaName,
        authenticatedOwnerId: input.authenticatedOwnerId,
        storageBinding: input.codec.storageBinding,
        maxRecords
    })
    const records: Record<string, unknown>[] = []
    for (const sourceRow of rows) {
        const projected = input.codec.projectSourceRecord({ sourceRow, authenticatedSourceOwnerId: input.authenticatedOwnerId })
        if (
            !projected.ok ||
            projected.value[idFieldName] !== sourceRow.id ||
            typeof projected.value[ownerFieldName] !== 'string' ||
            !isValidUuid(projected.value[ownerFieldName]) ||
            projected.value[ownerFieldName].toLowerCase() !== input.authenticatedOwnerId.toLowerCase()
        ) {
            return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_RECORD_INVALID')
        }
        records.push({ ...projected.value })
    }
    const validation = validateSuiteDataTransferRecords(records, input.entry.recordSchema)
    if (!validation.valid) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_RECORD_INVALID')

    const sourceDatasetId = generateUuidV7()
    if (!isUuidV7(sourceDatasetId)) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_ID_INVALID')
    const bytes =
        records.length > 0 ? new TextEncoder().encode(`${records.map((record) => stableJson(record)).join('\n')}\n`) : new Uint8Array()
    if (
        records.length > MAX_SUITE_DATA_TRANSFER_FILE_RECORDS ||
        bytes.byteLength > MAX_SUITE_DATA_TRANSFER_FILE_BYTES ||
        bytes.byteLength > input.entry.maxByteCount
    ) {
        return failExport(413, 'SUITE_ARCHIVE_PRODUCT_DATASET_LIMIT_EXCEEDED')
    }

    let file: SuiteDataTransferExportDataset | undefined
    let files: SuiteDataTransferManifest['files'] = []
    if (records.length > 0) {
        const sourceDataFileId = generateUuidV7()
        if (!isUuidV7(sourceDataFileId)) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_ID_INVALID')
        const path = `data/${input.entry.datasetKey}.jsonl`
        const digest = sha256(bytes)
        files = [
            {
                path,
                kind: 'jsonl-dataset',
                format: 'jsonl',
                encoding: 'utf-8',
                datasetKey: input.entry.datasetKey,
                sourceDatasetId,
                sourceDataFileId,
                size: bytes.byteLength,
                sha256: digest,
                recordCount: records.length
            }
        ]
        file = {
            sourceApplicationId: input.applicationId,
            datasetKey: input.entry.datasetKey,
            sourceDatasetId,
            sourceDataFileId,
            path,
            sha256: digest,
            bytes,
            recordCount: records.length,
            manifestFile: files[0]!
        }
    }

    if (!idFieldName || !targetIdFieldName || !ownerFieldName) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_POLICY_UNSUPPORTED')
    return {
        manifest: {
            datasetKey: input.entry.datasetKey,
            category: input.entry.category,
            sourceDatasetId,
            schema: { ...input.entry.schema },
            scopeMapping: {
                sourceScope: { id: input.applicationId, kind: 'application' },
                targetScope: 'mapped-application'
            },
            recordOwnerFieldMapping: {
                fieldName: ownerFieldName,
                sourceOwnerScopeId: input.applicationId,
                targetOwnerRole: 'importing-principal'
            },
            idRemapping: {
                strategy: 'persisted-import-operation-map',
                sourceRecordIdField: idFieldName,
                targetRecordIdField: targetIdFieldName,
                targetIdFormat: 'uuidv7',
                mappingKey: 'snapshot-dataset-source-record',
                retryBehavior: 'reuse-existing-map'
            },
            recordReferenceMappings: [],
            recordCount: records.length,
            byteCount: bytes.byteLength
        },
        ...(file ? { file } : {})
    }
}

/** Captures only adapter-allowlisted owner-scoped application records inside the caller's repeatable-read transaction. */
export const captureSuiteArchiveDataTransfer = async (
    input: CaptureSuiteArchiveDataTransferInput
): Promise<readonly SuiteDataTransferExportApplication[]> => {
    const snapshotId = input.snapshotId ?? generateUuidV7()
    if (!isValidUuid(input.authenticatedOwnerId) || !isUuidV7(snapshotId)) {
        return failExport(409, 'SUITE_ARCHIVE_DATA_TRANSFER_CAPTURE_INVALID')
    }
    const capturedAt = input.capturedAt ?? new Date().toISOString()
    const selectedApplicationRecords = input.selectedDataCategories.includes('application-records')
    const exported: SuiteDataTransferExportApplication[] = []
    let totalRecords = 0
    let totalBytes = 0

    for (const prepared of input.preparedApplications) {
        if (!isUuidV7(prepared.application.id)) return failExport(409, 'SUITE_ARCHIVE_DATA_TRANSFER_APPLICATION_INVALID')
        const sourceRelease: SuiteDataTransferManifest['snapshot']['sourceRelease'] = {
            releaseVersion: prepared.archiveReleaseBundle.releaseVersion,
            sourceKind: prepared.archiveReleaseBundle.manifest.sourceKind,
            snapshotHash: prepared.archiveReleaseBundle.manifest.snapshotHash
        }
        const sourceSnapshotId = generateUuidV7()
        if (!isUuidV7(sourceSnapshotId)) return failExport(409, 'SUITE_ARCHIVE_DATA_TRANSFER_SNAPSHOT_INVALID')
        const adapter = selectedApplicationRecords ? resolveTrustedProductAdapter(prepared, input.productArtifacts, input.registry) : null
        const appRecord = asRecord(prepared.application)
        const schemaName = appRecord?.schemaName
        if (adapter && appRecord?.workspacesEnabled === true) {
            return failExport(409, 'SUITE_ARCHIVE_DATA_TRANSFER_WORKSPACE_SCOPE_UNSUPPORTED')
        }

        let datasets: SuiteDataTransferManifest['datasets'] = []
        let dataFiles: SuiteDataTransferExportDataset[] = []
        if (adapter) {
            const parsedAllowlist = suiteDataTransferAllowlistSchema.safeParse(adapter.manifest.suiteDataTransferAllowlist)
            if (!parsedAllowlist.success) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_POLICY_INVALID')
            const entries = parsedAllowlist.data
                .filter((entry) => entry.category === 'selected-runtime')
                .sort((left, right) => left.datasetKey.localeCompare(right.datasetKey))
            for (const entry of entries) {
                const codec = adapter.suiteDataTransferCodecs?.[entry.datasetKey]
                if (!codec) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_CODEC_UNAVAILABLE')
                if (typeof schemaName !== 'string' || !schemaName.startsWith('app_') || !isCanonicalSchemaName(schemaName)) {
                    return failExport(409, 'SUITE_ARCHIVE_DATA_TRANSFER_SCHEMA_UNAVAILABLE')
                }
                const captured = await captureDataset({
                    executor: input.executor,
                    authenticatedOwnerId: input.authenticatedOwnerId,
                    schemaName,
                    applicationId: prepared.application.id,
                    entry,
                    codec
                })
                datasets = [...datasets, captured.manifest]
                if (captured.file) dataFiles.push(captured.file)
            }
        }

        totalRecords += datasets.reduce((total, dataset) => total + dataset.recordCount, 0)
        totalBytes += datasets.reduce((total, dataset) => total + dataset.byteCount, 0)
        if (totalRecords > MAX_SUITE_DATA_TRANSFER_TOTAL_RECORDS || totalBytes > MAX_SUITE_DATA_TRANSFER_TOTAL_BYTES) {
            return failExport(413, 'SUITE_ARCHIVE_DATA_TRANSFER_LIMIT_EXCEEDED')
        }
        const sourceSnapshotSha256 = sha256(
            stableJson({
                sourceApplicationId: prepared.application.id,
                sourceRelease,
                sourceReleaseSha256: sha256(prepared.releaseBytes),
                datasets: datasets.map((dataset) => ({
                    datasetKey: dataset.datasetKey,
                    sourceDatasetId: dataset.sourceDatasetId,
                    recordCount: dataset.recordCount,
                    byteCount: dataset.byteCount,
                    sha256: dataFiles.find((file) => file.datasetKey === dataset.datasetKey)?.sha256 ?? null
                }))
            })
        )
        const sourceSnapshot = {
            snapshotId,
            sourceApplicationId: prepared.application.id,
            sourceSnapshotId,
            sourceSnapshotSha256,
            sourceRelease,
            capturedAt,
            consistency: 'repeatable-read' as const
        }
        const manifestResult = suiteDataTransferManifestSchema.safeParse({
            dataTransferVersion: SUITE_DATA_TRANSFER_MANIFEST_VERSION,
            snapshot: sourceSnapshot,
            datasets,
            files: dataFiles.map((dataFile) => dataFile.manifestFile),
            totals: {
                datasetCount: datasets.length,
                fileCount: dataFiles.length,
                recordCount: datasets.reduce((total, dataset) => total + dataset.recordCount, 0),
                byteCount: datasets.reduce((total, dataset) => total + dataset.byteCount, 0)
            }
        })
        if (!manifestResult.success) return failExport(409, 'SUITE_ARCHIVE_DATA_TRANSFER_MANIFEST_INVALID')
        const finalManifest = manifestResult.data
        const allowlistValidation = adapter
            ? validateSuiteDataTransferManifestAllowlist(finalManifest, adapter.manifest.suiteDataTransferAllowlist)
            : { allowed: true, violations: [] }
        if (!allowlistValidation.allowed) return failExport(409, 'SUITE_ARCHIVE_PRODUCT_DATASET_POLICY_INVALID')

        exported.push({
            application: {
                sourceApplicationId: prepared.application.id,
                manifestPath: `data-manifests/${prepared.application.id}.json`,
                sourceRelease,
                sourceSnapshot: {
                    snapshotId,
                    sourceSnapshotId,
                    sourceSnapshotSha256,
                    consistency: 'repeatable-read'
                }
            },
            manifest: finalManifest,
            datasets: dataFiles
        })
    }
    return exported
}
