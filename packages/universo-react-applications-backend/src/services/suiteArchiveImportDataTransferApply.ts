import { createHash } from 'node:crypto'
import {
    validateSuiteDataTransferRecords,
    type SuiteDataTransferDataset,
    type SuiteDataTransferManifest
} from '@teknokomo/platformo-react-contracts/archive'
import type { DbExecutor } from '@universo-react/utils'
import { isUuidV7, isValidUuid } from '@universo-react/utils'
import { findSuiteArchiveDataTransferReceipt, insertSuiteArchiveDataTransferReceipt } from '../persistence/suiteArchiveDataTransferStore'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { ApplicationCopySourceRecord } from '../persistence/applicationsStore'
import { createSuiteArchiveImportDataTransferObjectStore } from '../persistence/suiteArchiveImportDataTransferObjectStore'
import type { SuiteArchiveImportAnalysis } from './suiteArchiveImportContracts'
import {
    assessSuiteArchiveDataTransferPolicy,
    resolveTrustedDatasetAdapter,
    type SuiteArchiveDataTransferBindingInput
} from './suiteArchiveImportDataTransfer'
import { createSuiteArchiveDataTransferTargetRecordId } from './suiteArchiveImportDataTransferIdentity'
import { asRecord, stableJson } from './suiteArchiveImportValidationUtils'

const MAX_PROFILE_STATE_BYTES = 256 * 1024
const SHA256_PATTERN = /^[a-f0-9]{64}$/u

export class SuiteArchiveImportDataTransferApplyError extends Error {
    constructor(readonly code: string) {
        super(code)
        this.name = 'SuiteArchiveImportDataTransferApplyError'
    }
}

export interface SuiteArchiveImportDataTransferTarget {
    readonly sourceApplicationId: string
    readonly application: Pick<ApplicationCopySourceRecord, 'id' | 'schemaName' | 'workspacesEnabled'>
}

export interface SuiteArchiveImportDataTransferApplyInput {
    readonly dataTransfer: SuiteArchiveDataTransferBindingInput
    readonly analysis: SuiteArchiveImportAnalysis
    readonly productRuntimeAdapterRegistry: ProductRuntimeAdapterRegistry
    readonly expectedPolicyFingerprint: string
    readonly operationId: string
    readonly importingUserId: string
    readonly targets: readonly SuiteArchiveImportDataTransferTarget[]
    readonly runTransaction: <T>(work: (tx: DbExecutor) => Promise<T>) => Promise<T>
}

const parseJsonlRecords = (bytes: Uint8Array): readonly Record<string, unknown>[] => {
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORDS_INVALID')
    }
    if (text.length === 0) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORDS_INVALID')
    const lines = text.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    const records: Record<string, unknown>[] = []
    for (const rawLine of lines) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
        if (!line) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORDS_INVALID')
        let value: unknown
        try {
            value = JSON.parse(line) as unknown
        } catch {
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORDS_INVALID')
        }
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORDS_INVALID')
        }
        records.push(value as Record<string, unknown>)
    }
    return records
}

const readValidatedDatasetRecords = (input: {
    readonly dataTransfer: SuiteArchiveDataTransferBindingInput
    readonly sourceApplicationId: string
    readonly manifest: SuiteDataTransferManifest
    readonly dataset: SuiteDataTransferDataset
    readonly recordSchema: unknown
}): readonly Record<string, unknown>[] => {
    const sourceFiles = input.manifest.files.filter((file) => file.datasetKey === input.dataset.datasetKey)
    if (sourceFiles.length === 0 && input.dataset.recordCount === 0 && input.dataset.byteCount === 0) return []
    const records: Record<string, unknown>[] = []
    let totalBytes = 0
    for (const sourceFile of sourceFiles) {
        const packageFile = input.dataTransfer.manifest.files.find(
            (file) =>
                file.kind === 'jsonl-dataset' &&
                file.sourceApplicationId === input.sourceApplicationId &&
                file.sourceDataFileId === sourceFile.sourceDataFileId &&
                file.datasetKey === input.dataset.datasetKey &&
                file.sourceDatasetId === input.dataset.sourceDatasetId
        )
        if (!packageFile || packageFile.path !== `applications/${input.sourceApplicationId}/${sourceFile.path}`) {
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_FILE_MAPPING_INVALID')
        }
        const bytes = input.dataTransfer.dataFiles.get(packageFile.path)
        if (!bytes || bytes.byteLength !== sourceFile.size || createHash('sha256').update(bytes).digest('hex') !== sourceFile.sha256) {
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_FILE_INTEGRITY_FAILED')
        }
        const fileRecords = parseJsonlRecords(bytes)
        if (fileRecords.length !== sourceFile.recordCount)
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORD_COUNT_MISMATCH')
        records.push(...fileRecords)
        totalBytes += bytes.byteLength
    }
    if (records.length !== input.dataset.recordCount || totalBytes !== input.dataset.byteCount) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_DATASET_TOTAL_MISMATCH')
    }
    if (!validateSuiteDataTransferRecords(records, input.recordSchema).valid) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECORDS_INVALID')
    }
    return records
}

const sha256Json = (value: unknown): string => createHash('sha256').update(stableJson(value)).digest('hex')

const decodeTargetState = (
    row: { readonly ownerUserId: string; readonly revision: number; readonly stateJson: string },
    targetOwnerId: string
): unknown => {
    if (row.ownerUserId !== targetOwnerId.toLowerCase() || Buffer.byteLength(row.stateJson, 'utf8') > MAX_PROFILE_STATE_BYTES) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_OWNER_MISMATCH')
    }
    let state: unknown
    try {
        state = JSON.parse(row.stateJson) as unknown
    } catch {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_STATE_INVALID')
    }
    const stateRecord = asRecord(state)
    if (
        !stateRecord ||
        typeof stateRecord.ownerUserId !== 'string' ||
        !isValidUuid(stateRecord.ownerUserId) ||
        stateRecord.ownerUserId.toLowerCase() !== targetOwnerId.toLowerCase() ||
        typeof stateRecord.revision !== 'number' ||
        !Number.isSafeInteger(stateRecord.revision) ||
        stateRecord.revision !== row.revision
    ) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_STATE_INVALID')
    }
    return state
}

const encodeMergedTargetState = (value: unknown, targetOwnerId: string): { readonly revision: number; readonly stateJson: string } => {
    const stateRecord = asRecord(value)
    if (
        !stateRecord ||
        typeof stateRecord.ownerUserId !== 'string' ||
        !isValidUuid(stateRecord.ownerUserId) ||
        stateRecord.ownerUserId.toLowerCase() !== targetOwnerId.toLowerCase() ||
        typeof stateRecord.revision !== 'number' ||
        !Number.isSafeInteger(stateRecord.revision) ||
        stateRecord.revision < 0
    ) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_CODEC_RESULT_INVALID')
    }
    const stateJson = stableJson(value)
    if (Buffer.byteLength(stateJson, 'utf8') > MAX_PROFILE_STATE_BYTES) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_CODEC_RESULT_INVALID')
    }
    return { revision: stateRecord.revision, stateJson }
}

/** Applies only trusted, owner-remapped application datasets and commits each receipt with its target-row mutation. */
export const applySuiteArchiveDataTransfer = async (input: SuiteArchiveImportDataTransferApplyInput): Promise<void> => {
    if (input.dataTransfer.manifest.totals.recordCount === 0) return
    if (
        !SHA256_PATTERN.test(input.operationId) ||
        !SHA256_PATTERN.test(input.expectedPolicyFingerprint) ||
        !isValidUuid(input.importingUserId)
    ) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_APPLY_CONTEXT_INVALID')
    }
    const policy = assessSuiteArchiveDataTransferPolicy(input.dataTransfer, input.analysis, input.productRuntimeAdapterRegistry)
    if (policy.blockedDatasets > 0 || policy.fingerprint !== input.expectedPolicyFingerprint) {
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_POLICY_CHANGED')
    }

    const targetBySourceId = new Map(input.targets.map((target) => [target.sourceApplicationId, target]))
    if (targetBySourceId.size !== input.targets.length)
        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_MAPPING_AMBIGUOUS')

    for (const [sourceApplicationId, manifest] of [...input.dataTransfer.dataManifests].sort(([left], [right]) =>
        left.localeCompare(right)
    )) {
        if (manifest.totals.recordCount === 0) continue
        const sourceApplication = input.analysis.applications.find((application) => application.sourceApplicationId === sourceApplicationId)
        const target = targetBySourceId.get(sourceApplicationId)
        if (!sourceApplication || !target) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_MAPPING_MISSING')
        if (target.application.workspacesEnabled)
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_WORKSPACE_SCOPE_UNSUPPORTED')
        const schemaName = target.application.schemaName
        if (typeof schemaName !== 'string' || !schemaName.startsWith('app_')) {
            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_SCHEMA_UNAVAILABLE')
        }
        const trustedAdapter = resolveTrustedDatasetAdapter(
            sourceApplication,
            input.analysis,
            input.productRuntimeAdapterRegistry.list(),
            input.productRuntimeAdapterRegistry
        )
        if (!trustedAdapter) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TRUSTED_ADAPTER_UNAVAILABLE')

        for (const dataset of manifest.datasets) {
            if (dataset.recordCount === 0) continue
            if (
                dataset.scopeMapping.sourceScope.kind !== 'application' ||
                dataset.scopeMapping.sourceScope.id !== sourceApplicationId ||
                dataset.scopeMapping.targetScope !== 'mapped-application' ||
                dataset.recordOwnerFieldMapping?.targetOwnerRole !== 'importing-principal' ||
                dataset.recordReferenceMappings.length > 0 ||
                dataset.idRemapping.targetIdFormat !== 'uuidv7'
            ) {
                throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_MAPPING_UNSUPPORTED')
            }
            const allowlistEntry = trustedAdapter.adapter.manifest.suiteDataTransferAllowlist?.find(
                (entry) => entry.datasetKey === dataset.datasetKey
            )
            const codec = trustedAdapter.adapter.suiteDataTransferCodecs?.[dataset.datasetKey]
            if (!allowlistEntry || !codec) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_CODEC_UNAVAILABLE')
            const records = readValidatedDatasetRecords({
                dataTransfer: input.dataTransfer,
                sourceApplicationId,
                manifest,
                dataset,
                recordSchema: allowlistEntry.recordSchema
            })
            const ownerMapping = dataset.recordOwnerFieldMapping
            if (!ownerMapping) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_OWNER_MAPPING_REQUIRED')

            for (const record of records) {
                const sourceRecordId = record[dataset.idRemapping.sourceRecordIdField]
                const sourceOwnerId = record[ownerMapping.fieldName]
                if (!isUuidV7(sourceRecordId) || typeof sourceOwnerId !== 'string' || !isValidUuid(sourceOwnerId)) {
                    throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_IDENTITY_INVALID')
                }

                const sourceRecordSha256 = sha256Json({
                    snapshotId: manifest.snapshot.snapshotId,
                    sourceApplicationId,
                    datasetKey: dataset.datasetKey,
                    sourceRecordId
                })
                const payloadSha256 = sha256Json(record)
                const mappingSha256 = sha256Json({
                    sourceApplicationId,
                    targetApplicationId: target.application.id,
                    datasetKey: dataset.datasetKey,
                    sourceScope: dataset.scopeMapping.sourceScope,
                    targetScope: dataset.scopeMapping.targetScope,
                    sourceOwnerScopeId: ownerMapping.sourceOwnerScopeId,
                    targetOwnerRole: ownerMapping.targetOwnerRole,
                    importingUserId: input.importingUserId,
                    idRemapping: dataset.idRemapping,
                    recordReferenceMappings: dataset.recordReferenceMappings
                })
                const targetRecordId = createSuiteArchiveDataTransferTargetRecordId({
                    snapshotId: manifest.snapshot.snapshotId,
                    snapshotCapturedAt: manifest.snapshot.capturedAt,
                    sourceApplicationId,
                    targetApplicationId: target.application.id,
                    datasetKey: dataset.datasetKey,
                    importingUserId: input.importingUserId,
                    sourceRecordSha256,
                    mappingSha256
                })
                await input.runTransaction(async (tx) => {
                    const objectStore = createSuiteArchiveImportDataTransferObjectStore({
                        executor: tx,
                        schemaName,
                        actorUserId: input.importingUserId,
                        storageBinding: codec.storageBinding
                    })
                    const lockKey = `suite-data-transfer:${target.application.id}:${
                        dataset.datasetKey
                    }:${input.importingUserId.toLowerCase()}`
                    await objectStore.lock(lockKey)
                    const receiptKey = {
                        targetApplicationId: target.application.id,
                        operationId: input.operationId,
                        datasetKey: dataset.datasetKey,
                        sourceRecordSha256
                    }
                    const receipt = await findSuiteArchiveDataTransferReceipt(tx, receiptKey)
                    const existing = await objectStore.findOwned(input.importingUserId)
                    if (receipt) {
                        if (receipt.payloadSha256 !== payloadSha256 || receipt.mappingSha256 !== mappingSha256) {
                            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECEIPT_CONFLICT')
                        }
                        if (!existing || receipt.targetRecordId !== existing.id) {
                            throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_MAPPING_UNVERIFIED')
                        }
                        return
                    }

                    const targetState = existing ? decodeTargetState(existing, input.importingUserId) : null
                    const merged = codec.mergeTargetRecord({
                        record,
                        authenticatedTargetOwnerId: input.importingUserId,
                        targetState
                    })
                    if (!merged.ok) throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_CODEC_REJECTED_RECORD')
                    const encoded = encodeMergedTargetState(merged.value, input.importingUserId)
                    let saved = existing
                    if (!existing) {
                        saved = await objectStore.insertOwned({
                            rowId: targetRecordId,
                            ownerUserId: input.importingUserId,
                            revision: encoded.revision,
                            stateJson: encoded.stateJson
                        })
                    } else if (stableJson(targetState) !== stableJson(merged.value)) {
                        saved = await objectStore.updateOwned({
                            rowId: existing.id,
                            ownerUserId: input.importingUserId,
                            expectedVersion: existing.version,
                            revision: encoded.revision,
                            stateJson: encoded.stateJson
                        })
                    }
                    if (!saved || saved.ownerUserId !== input.importingUserId.toLowerCase()) {
                        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_TARGET_WRITE_UNVERIFIED')
                    }
                    const insertedReceipt = await insertSuiteArchiveDataTransferReceipt(tx, {
                        ...receiptKey,
                        targetRecordId: saved.id,
                        payloadSha256,
                        mappingSha256
                    })
                    if (
                        insertedReceipt.targetRecordId !== saved.id ||
                        insertedReceipt.payloadSha256 !== payloadSha256 ||
                        insertedReceipt.mappingSha256 !== mappingSha256
                    ) {
                        throw new SuiteArchiveImportDataTransferApplyError('DATA_TRANSFER_RECEIPT_CONFLICT')
                    }
                })
            }
        }
    }
}
