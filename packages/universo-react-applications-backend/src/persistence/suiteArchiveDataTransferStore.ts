import { qColumn, qSchemaTable } from '@universo-react/database'
import { isUuidV7, type DbExecutor } from '@universo-react/utils'

const RECEIPTS_TABLE = qSchemaTable('applications', 'obj_suite_archive_data_transfer_receipts')
const SHA256_PATTERN = /^[a-f0-9]{64}(?![\s\S])/u
const DATASET_KEY_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*(?![\s\S])/u

/** Immutable hash-only mapping receipt for one imported source record. */
export interface SuiteArchiveDataTransferReceipt {
    targetApplicationId: string
    operationId: string
    datasetKey: string
    sourceRecordSha256: string
    targetRecordId: string
    payloadSha256: string
    mappingSha256: string
    createdAt: string
}

type SuiteArchiveDataTransferReceiptKey = Pick<
    SuiteArchiveDataTransferReceipt,
    'targetApplicationId' | 'operationId' | 'datasetKey' | 'sourceRecordSha256'
>

type NewSuiteArchiveDataTransferReceipt = Omit<SuiteArchiveDataTransferReceipt, 'createdAt'>

interface SuiteArchiveDataTransferReceiptRow extends Omit<SuiteArchiveDataTransferReceipt, 'createdAt'> {
    createdAt: Date | string
}

const RECEIPT_COLUMNS = [
    `${qColumn('target_application_id')} AS "targetApplicationId"`,
    `${qColumn('operation_id')} AS "operationId"`,
    `${qColumn('dataset_key')} AS "datasetKey"`,
    `${qColumn('source_record_sha256')} AS "sourceRecordSha256"`,
    `${qColumn('target_record_id')} AS "targetRecordId"`,
    `${qColumn('payload_sha256')} AS "payloadSha256"`,
    `${qColumn('mapping_sha256')} AS "mappingSha256"`,
    `${qColumn('created_at')} AS "createdAt"`
].join(',\n')

/** Signals that an idempotency key already has a different immutable mapping or payload. */
class SuiteArchiveDataTransferReceiptConflictError extends Error {
    constructor() {
        super('Suite archive data transfer receipt conflicts with the persisted mapping')
        this.name = 'SuiteArchiveDataTransferReceiptConflictError'
    }
}

const normalizeReceiptKey = (key: SuiteArchiveDataTransferReceiptKey): SuiteArchiveDataTransferReceiptKey => {
    if (!isUuidV7(key.targetApplicationId)) throw new TypeError('targetApplicationId must be a UUID v7')
    if (!SHA256_PATTERN.test(key.operationId)) throw new TypeError('operationId must be a lowercase SHA-256 hex digest')
    if (!DATASET_KEY_PATTERN.test(key.datasetKey) || key.datasetKey.length > 160) {
        throw new TypeError('datasetKey must be a stable dataset key of at most 160 characters')
    }
    if (!SHA256_PATTERN.test(key.sourceRecordSha256)) throw new TypeError('sourceRecordSha256 must be a lowercase SHA-256 hex digest')

    return { ...key, targetApplicationId: key.targetApplicationId.toLowerCase() }
}

const normalizeNewReceipt = (input: NewSuiteArchiveDataTransferReceipt): NewSuiteArchiveDataTransferReceipt => {
    const key = normalizeReceiptKey(input)
    if (!isUuidV7(input.targetRecordId)) throw new TypeError('targetRecordId must be a UUID v7')
    if (!SHA256_PATTERN.test(input.payloadSha256)) throw new TypeError('payloadSha256 must be a lowercase SHA-256 hex digest')
    if (!SHA256_PATTERN.test(input.mappingSha256)) throw new TypeError('mappingSha256 must be a lowercase SHA-256 hex digest')

    return {
        ...key,
        targetRecordId: input.targetRecordId.toLowerCase(),
        payloadSha256: input.payloadSha256,
        mappingSha256: input.mappingSha256
    }
}

const mapReceipt = (row: SuiteArchiveDataTransferReceiptRow): SuiteArchiveDataTransferReceipt => ({
    targetApplicationId: row.targetApplicationId.toLowerCase(),
    operationId: row.operationId,
    datasetKey: row.datasetKey,
    sourceRecordSha256: row.sourceRecordSha256,
    targetRecordId: row.targetRecordId.toLowerCase(),
    payloadSha256: row.payloadSha256,
    mappingSha256: row.mappingSha256,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : new Date(row.createdAt).toISOString()
})

const assertReceiptMatchesInput = (receipt: SuiteArchiveDataTransferReceipt, input: NewSuiteArchiveDataTransferReceipt): void => {
    if (
        receipt.targetApplicationId !== input.targetApplicationId ||
        receipt.operationId !== input.operationId ||
        receipt.datasetKey !== input.datasetKey ||
        receipt.sourceRecordSha256 !== input.sourceRecordSha256 ||
        receipt.targetRecordId !== input.targetRecordId ||
        receipt.payloadSha256 !== input.payloadSha256 ||
        receipt.mappingSha256 !== input.mappingSha256
    ) {
        throw new SuiteArchiveDataTransferReceiptConflictError()
    }
}

/** Finds a receipt by target application and hash-only import identity using the caller's transaction. */
export async function findSuiteArchiveDataTransferReceipt(
    executor: DbExecutor,
    input: SuiteArchiveDataTransferReceiptKey
): Promise<SuiteArchiveDataTransferReceipt | null> {
    const key = normalizeReceiptKey(input)
    const rows = await executor.query<SuiteArchiveDataTransferReceiptRow>(
        `
        SELECT ${RECEIPT_COLUMNS}
        FROM ${RECEIPTS_TABLE}
        WHERE ${qColumn('target_application_id')} = $1
          AND ${qColumn('operation_id')} = $2
          AND ${qColumn('dataset_key')} = $3
          AND ${qColumn('source_record_sha256')} = $4
        LIMIT 2
        `,
        [key.targetApplicationId, key.operationId, key.datasetKey, key.sourceRecordSha256]
    )

    if (rows.length > 1) throw new Error('Suite archive data transfer receipt key returned multiple rows')
    return rows[0] ? mapReceipt(rows[0]) : null
}

/** Inserts an immutable receipt or returns an identical existing receipt after a unique-key conflict. */
export async function insertSuiteArchiveDataTransferReceipt(
    executor: DbExecutor,
    input: NewSuiteArchiveDataTransferReceipt
): Promise<SuiteArchiveDataTransferReceipt> {
    const receipt = normalizeNewReceipt(input)
    const inserted = await executor.query<SuiteArchiveDataTransferReceiptRow>(
        `
        INSERT INTO ${RECEIPTS_TABLE} (
            ${qColumn('target_application_id')},
            ${qColumn('operation_id')},
            ${qColumn('dataset_key')},
            ${qColumn('source_record_sha256')},
            ${qColumn('target_record_id')},
            ${qColumn('payload_sha256')},
            ${qColumn('mapping_sha256')}
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (
            ${qColumn('target_application_id')},
            ${qColumn('operation_id')},
            ${qColumn('dataset_key')},
            ${qColumn('source_record_sha256')}
        ) DO NOTHING
        RETURNING ${RECEIPT_COLUMNS}
        `,
        [
            receipt.targetApplicationId,
            receipt.operationId,
            receipt.datasetKey,
            receipt.sourceRecordSha256,
            receipt.targetRecordId,
            receipt.payloadSha256,
            receipt.mappingSha256
        ]
    )

    if (inserted.length > 1) throw new Error('Suite archive data transfer receipt insert returned multiple rows')
    if (inserted[0]) {
        const insertedReceipt = mapReceipt(inserted[0])
        assertReceiptMatchesInput(insertedReceipt, receipt)
        return insertedReceipt
    }

    const existing = await findSuiteArchiveDataTransferReceipt(executor, receipt)
    if (!existing) throw new Error('Suite archive data transfer receipt was not visible after a uniqueness conflict')
    assertReceiptMatchesInput(existing, receipt)
    return existing
}
