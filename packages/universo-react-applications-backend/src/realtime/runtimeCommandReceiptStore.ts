import { timingSafeEqual } from 'node:crypto'
import { isUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'

const RECEIPT_TABLE = 'applications.obj_runtime_command_receipts'
const UUID_PATTERN = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$(?![\s\S])/iu
const COMMAND_NAME_PATTERN = /^(?:[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*)$(?![\s\S])/u
const REQUEST_FINGERPRINT_PATTERN = /^(?:[0-9a-f]{64})$(?![\s\S])/u
const MAX_RESULT_BYTES = 2 * 1024 * 1024
const MAX_RESULT_DEPTH = 8
const MAX_RESULT_NODES = 32_768
const MAX_RESULT_STRING_LENGTH = 4096
const MAX_RESULT_ARRAY_LENGTH = 512
const MAX_RESULT_OBJECT_PROPERTIES = 64
const MAX_RESULT_KEY_LENGTH = 128

export interface RuntimeCommandReceiptInput {
    operationId: string
    applicationId: string
    actorId: string
    workspaceId: string | null
    commandName: string
    requestFingerprint: string
}

export interface CompleteRuntimeCommandReceiptInput extends RuntimeCommandReceiptInput {
    result: unknown
}

export type ClaimRuntimeCommandReceiptResult = { kind: 'claimed' } | { kind: 'replayed'; result: unknown }

export interface RuntimeCommandReceiptStore {
    /**
     * Claims an operation or returns its completed result for an exact replay.
     * The caller must already hold the operation advisory lock in its transaction.
     */
    claim(input: RuntimeCommandReceiptInput): Promise<ClaimRuntimeCommandReceiptResult>
    /** Completes only the matching processing row in the caller's transaction. */
    complete(input: CompleteRuntimeCommandReceiptInput): Promise<void>
}

export type RuntimeCommandReceiptStoreErrorCode =
    | 'INVALID_INPUT'
    | 'OPERATION_CONFLICT'
    | 'INCOMPLETE_RECEIPT'
    | 'INVALID_STORED_RECEIPT'
    | 'STORAGE_FAILURE'

export class RuntimeCommandReceiptStoreError extends Error {
    constructor(readonly code: RuntimeCommandReceiptStoreErrorCode) {
        super(code)
        this.name = 'RuntimeCommandReceiptStoreError'
    }
}

interface NormalizedReceiptInput {
    operationId: string
    applicationId: string
    actorId: string
    workspaceId: string | null
    commandName: string
    requestFingerprint: string
    result?: unknown
}

interface RuntimeCommandReceiptRow {
    operationId: unknown
    applicationId: unknown
    actorId: unknown
    workspaceId: unknown
    commandName: unknown
    requestFingerprint: unknown
    status: unknown
    result: unknown
    resultIsSqlNull: unknown
}

interface RuntimeCommandReceiptJsonObject {
    readonly [key: string]: RuntimeCommandReceiptJsonValue
}

type RuntimeCommandReceiptJsonValue =
    | null
    | boolean
    | number
    | string
    | readonly RuntimeCommandReceiptJsonValue[]
    | RuntimeCommandReceiptJsonObject

const invalidInput = (): RuntimeCommandReceiptStoreError => new RuntimeCommandReceiptStoreError('INVALID_INPUT')

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

const readExactDataRecord = (value: unknown, expectedKeys: readonly string[]): Record<string, unknown> => {
    if (!isPlainRecord(value)) throw invalidInput()

    const ownKeys = Reflect.ownKeys(value)
    if (ownKeys.length !== expectedKeys.length || ownKeys.some((key) => typeof key !== 'string' || !expectedKeys.includes(key))) {
        throw invalidInput()
    }

    const record: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    for (const key of expectedKeys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw invalidInput()
        record[key] = descriptor.value
    }
    return record
}

const normalizeUuid = (value: unknown, requireV7 = false): string => {
    if (typeof value !== 'string' || (requireV7 ? !isUuidV7(value) : !UUID_PATTERN.test(value))) throw invalidInput()
    return value.toLowerCase()
}

const normalizeReceiptInput = (input: unknown, includeResult: boolean): NormalizedReceiptInput => {
    try {
        const keys = ['operationId', 'applicationId', 'actorId', 'workspaceId', 'commandName', 'requestFingerprint']
        const record = readExactDataRecord(input, includeResult ? [...keys, 'result'] : keys)
        const commandName = record.commandName
        const requestFingerprint = record.requestFingerprint
        if (typeof commandName !== 'string' || commandName.length > 80 || !COMMAND_NAME_PATTERN.test(commandName)) throw invalidInput()
        if (typeof requestFingerprint !== 'string' || !REQUEST_FINGERPRINT_PATTERN.test(requestFingerprint)) throw invalidInput()

        return {
            operationId: normalizeUuid(record.operationId, true),
            applicationId: normalizeUuid(record.applicationId),
            actorId: normalizeUuid(record.actorId),
            workspaceId: record.workspaceId === null ? null : normalizeUuid(record.workspaceId),
            commandName,
            requestFingerprint,
            ...(includeResult ? { result: record.result } : {})
        }
    } catch {
        throw invalidInput()
    }
}

const stableJson = (value: RuntimeCommandReceiptJsonValue): string => {
    if (value === null || typeof value !== 'object') {
        const serialized = JSON.stringify(value)
        if (serialized === undefined) throw invalidInput()
        return serialized
    }
    if (Array.isArray(value)) return `[${value.map((entry) => stableJson(entry)).join(',')}]`
    const record = value as RuntimeCommandReceiptJsonObject
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key]!)}`).join(',')}}`
}

const canonicalizeResult = (input: unknown): { value: RuntimeCommandReceiptJsonValue; json: string } => {
    let nodeCount = 0
    const activeObjects = new WeakSet<object>()

    const visit = (value: unknown, depth: number): RuntimeCommandReceiptJsonValue => {
        if (depth > MAX_RESULT_DEPTH) throw invalidInput()
        nodeCount += 1
        if (nodeCount > MAX_RESULT_NODES) throw invalidInput()

        if (value === null || typeof value === 'boolean') return value
        if (typeof value === 'string') {
            if (value.length > MAX_RESULT_STRING_LENGTH) throw invalidInput()
            return value
        }
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) throw invalidInput()
            return Object.is(value, -0) ? 0 : value
        }
        if (typeof value !== 'object' || activeObjects.has(value)) throw invalidInput()

        activeObjects.add(value)
        try {
            if (Array.isArray(value)) {
                if (Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_RESULT_ARRAY_LENGTH) throw invalidInput()
                const ownKeys = Reflect.ownKeys(value)
                if (ownKeys.length !== value.length + 1 || ownKeys.some((key) => typeof key !== 'string')) throw invalidInput()

                const items: RuntimeCommandReceiptJsonValue[] = []
                for (let index = 0; index < value.length; index += 1) {
                    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
                    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw invalidInput()
                    items.push(visit(descriptor.value, depth + 1))
                }
                return items
            }

            const prototype = Object.getPrototypeOf(value)
            if (prototype !== Object.prototype && prototype !== null) throw invalidInput()
            const ownKeys = Reflect.ownKeys(value)
            if (ownKeys.length > MAX_RESULT_OBJECT_PROPERTIES || ownKeys.some((key) => typeof key !== 'string')) throw invalidInput()

            const result: Record<string, RuntimeCommandReceiptJsonValue> = Object.create(null) as Record<
                string,
                RuntimeCommandReceiptJsonValue
            >
            for (const key of ownKeys as string[]) {
                if (key === '__proto__' || key.length > MAX_RESULT_KEY_LENGTH) throw invalidInput()
                const descriptor = Object.getOwnPropertyDescriptor(value, key)
                if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw invalidInput()
                Object.defineProperty(result, key, {
                    value: visit(descriptor.value, depth + 1),
                    enumerable: true,
                    configurable: true,
                    writable: true
                })
            }
            return result
        } finally {
            activeObjects.delete(value)
        }
    }

    try {
        const value = visit(input, 0)
        const json = stableJson(value)
        if (Buffer.byteLength(json, 'utf8') > MAX_RESULT_BYTES) throw invalidInput()
        return { value, json }
    } catch {
        throw invalidInput()
    }
}

const fingerprintsMatch = (left: unknown, right: string): boolean => {
    if (typeof left !== 'string' || !REQUEST_FINGERPRINT_PATTERN.test(left)) return false
    return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'))
}

const scopeMatches = (row: RuntimeCommandReceiptRow, input: NormalizedReceiptInput): boolean => {
    try {
        return (
            normalizeUuid(row.operationId, true) === input.operationId &&
            normalizeUuid(row.applicationId) === input.applicationId &&
            normalizeUuid(row.actorId) === input.actorId &&
            (row.workspaceId === null ? null : normalizeUuid(row.workspaceId)) === input.workspaceId &&
            row.commandName === input.commandName &&
            fingerprintsMatch(row.requestFingerprint, input.requestFingerprint)
        )
    } catch {
        return false
    }
}

const readExistingReceipt = async (executor: DbExecutor, operationId: string): Promise<RuntimeCommandReceiptRow | null> => {
    let rows: RuntimeCommandReceiptRow[]
    try {
        rows = await executor.query<RuntimeCommandReceiptRow>(
            `
            SELECT operation_id::text AS "operationId",
                   application_id::text AS "applicationId",
                   actor_id::text AS "actorId",
                   workspace_id::text AS "workspaceId",
                   command_name AS "commandName",
                   request_fingerprint AS "requestFingerprint",
                   status,
                   result,
                   result IS NULL AS "resultIsSqlNull"
            FROM ${RECEIPT_TABLE}
            WHERE operation_id = $1::uuid
            FOR UPDATE
            `,
            [operationId]
        )
    } catch {
        throw new RuntimeCommandReceiptStoreError('STORAGE_FAILURE')
    }

    if (!Array.isArray(rows)) throw new RuntimeCommandReceiptStoreError('STORAGE_FAILURE')
    if (rows.length > 1) throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
    return rows[0] ?? null
}

const assertMatchingScope = (row: RuntimeCommandReceiptRow | null, input: NormalizedReceiptInput): RuntimeCommandReceiptRow => {
    if (!row || !scopeMatches(row, input)) throw new RuntimeCommandReceiptStoreError('OPERATION_CONFLICT')
    return row
}

const getReplayedResult = (row: RuntimeCommandReceiptRow): unknown => {
    if (row.status === 'processing') throw new RuntimeCommandReceiptStoreError('INCOMPLETE_RECEIPT')
    if (row.status !== 'completed' || row.resultIsSqlNull !== false) {
        throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
    }
    try {
        return canonicalizeResult(row.result).value
    } catch {
        throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
    }
}

/**
 * Creates a receipt store bound to a caller-owned executor.
 * Both methods use only that executor's parameterized SQL queries and never open a transaction.
 * The caller must hold the per-operation advisory lock and keep receipt claim/completion,
 * domain writes, and runtime outbox enqueue on the same transaction executor.
 */
export const createRuntimeCommandReceiptStore = (executor: DbExecutor): RuntimeCommandReceiptStore => ({
    async claim(input) {
        const scope = normalizeReceiptInput(input, false)
        let insertedRows: Array<{ operationId: unknown }>
        try {
            insertedRows = await executor.query<{ operationId: unknown }>(
                `
                INSERT INTO ${RECEIPT_TABLE} (
                    operation_id,
                    application_id,
                    actor_id,
                    workspace_id,
                    command_name,
                    request_fingerprint,
                    status,
                    result
                ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'processing', NULL)
                ON CONFLICT (operation_id) DO NOTHING
                RETURNING operation_id::text AS "operationId"
                `,
                [scope.operationId, scope.applicationId, scope.actorId, scope.workspaceId, scope.commandName, scope.requestFingerprint]
            )
        } catch {
            throw new RuntimeCommandReceiptStoreError('STORAGE_FAILURE')
        }

        if (!Array.isArray(insertedRows)) throw new RuntimeCommandReceiptStoreError('STORAGE_FAILURE')
        if (insertedRows.length === 1) {
            try {
                if (normalizeUuid(insertedRows[0]?.operationId, true) !== scope.operationId) {
                    throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
                }
            } catch {
                throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
            }
            return { kind: 'claimed' }
        }
        if (insertedRows.length > 1) throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')

        const row = assertMatchingScope(await readExistingReceipt(executor, scope.operationId), scope)
        return { kind: 'replayed', result: getReplayedResult(row) }
    },

    async complete(input) {
        const scope = normalizeReceiptInput(input, true)
        let resultJson: string
        try {
            resultJson = canonicalizeResult(scope.result).json
        } catch {
            throw invalidInput()
        }

        const row = assertMatchingScope(await readExistingReceipt(executor, scope.operationId), scope)
        if (row.status !== 'processing') throw new RuntimeCommandReceiptStoreError('OPERATION_CONFLICT')

        let updatedRows: Array<{ operationId: unknown }>
        try {
            updatedRows = await executor.query<{ operationId: unknown }>(
                `
                UPDATE ${RECEIPT_TABLE}
                SET result = $7::jsonb,
                    status = 'completed',
                    completed_at = NOW()
                WHERE operation_id = $1::uuid
                  AND application_id = $2::uuid
                  AND actor_id = $3::uuid
                  AND workspace_id IS NOT DISTINCT FROM $4::uuid
                  AND command_name = $5
                  AND request_fingerprint = $6
                  AND status = 'processing'
                RETURNING operation_id::text AS "operationId"
                `,
                [
                    scope.operationId,
                    scope.applicationId,
                    scope.actorId,
                    scope.workspaceId,
                    scope.commandName,
                    scope.requestFingerprint,
                    resultJson
                ]
            )
        } catch {
            throw new RuntimeCommandReceiptStoreError('STORAGE_FAILURE')
        }

        if (!Array.isArray(updatedRows)) throw new RuntimeCommandReceiptStoreError('STORAGE_FAILURE')
        if (updatedRows.length !== 1) throw new RuntimeCommandReceiptStoreError('OPERATION_CONFLICT')
        try {
            if (normalizeUuid(updatedRows[0]?.operationId, true) !== scope.operationId) {
                throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
            }
        } catch {
            throw new RuntimeCommandReceiptStoreError('INVALID_STORED_RECEIPT')
        }
    }
})
