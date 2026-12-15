import { generateUuidV7, isUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'

export type RuntimeCommandOutboxStatus = 'pending' | 'claimed' | 'delivered' | 'dead'
export type RuntimeCommandOutboxSafeErrorCode = 'ROOM_APPLY_FAILED' | 'NO_ACTIVE_ROOM' | 'ATTEMPTS_EXHAUSTED'

export type RuntimeCommandOutboxJsonValue = string | number | boolean | null | RuntimeCommandOutboxJsonValue[] | RuntimeCommandOutboxPayload

export interface RuntimeCommandOutboxPayload {
    readonly [key: string]: RuntimeCommandOutboxJsonValue
}

export interface EnqueueRuntimeCommandOutboxEventInput {
    operationId: string
    applicationId: string
    workspaceId?: string | null
    aggregateType: string
    aggregateId: string
    eventType: string
    payload: RuntimeCommandOutboxPayload
}

export interface RuntimeCommandOutboxEvent {
    id: string
    operationId: string
    applicationId: string
    workspaceId: string | null
    aggregateType: string
    aggregateId: string
    eventType: string
    payload: RuntimeCommandOutboxPayload
    status: RuntimeCommandOutboxStatus
    attemptCount: number
    nextAttemptAt: string
    leaseToken: string | null
    leaseExpiresAt: string | null
    lastErrorCode: RuntimeCommandOutboxSafeErrorCode | null
    createdAt: string
    updatedAt: string
    deliveredAt: string | null
}

export interface ClaimedRuntimeCommandOutboxEvent extends RuntimeCommandOutboxEvent {
    status: 'claimed'
    leaseToken: string
    leaseExpiresAt: string
    /** Request actor resolved from the matching receipt for transient room routing only. */
    trustedActorId: string | null
}

export interface RuntimeCommandOutboxDispatchEvent {
    id: string
    operationId: string
    applicationId: string
    workspaceId: string | null
    aggregateType: string
    aggregateId: string
    eventType: string
    payload: RuntimeCommandOutboxPayload
    createdAt: string
    /** Never persisted in the outbox payload or included in the room event JSON. */
    trustedActorId: string | null
}

export interface RuntimeCommandOutboxStore {
    /** Call with the transaction-scoped executor that owns the domain mutation. */
    enqueue(input: EnqueueRuntimeCommandOutboxEventInput): Promise<RuntimeCommandOutboxEvent>
    claimBatch(options: { limit: number; leaseMs: number; maxAttempts: number }): Promise<ClaimedRuntimeCommandOutboxEvent[]>
    acknowledge(eventId: string, leaseToken: string): Promise<boolean>
    scheduleRetry(input: {
        eventId: string
        leaseToken: string
        safeCode: 'ROOM_APPLY_FAILED' | 'NO_ACTIVE_ROOM'
        delayMs: number
        maxAttempts: number
    }): Promise<'retry_scheduled' | 'dead' | 'stale'>
}

export class RuntimeCommandOutboxStoreError extends Error {
    constructor(
        readonly code: 'INVALID_INPUT' | 'OPERATION_CONFLICT' | 'INVALID_STORED_EVENT',
        readonly validationStage?: 'operation-id' | 'application-id' | 'workspace-id' | 'event-identity' | 'payload'
    ) {
        super(code)
        this.name = 'RuntimeCommandOutboxStoreError'
    }
}

interface RuntimeCommandOutboxDbRow {
    id: string
    operationId: string
    applicationId: string
    workspaceId: string | null
    aggregateType: string
    aggregateId: string
    eventType: string
    payload: RuntimeCommandOutboxPayload | string
    status: RuntimeCommandOutboxStatus
    attemptCount: number | string
    nextAttemptAt: Date | string
    leaseToken: string | null
    leaseExpiresAt: Date | string | null
    lastErrorCode: RuntimeCommandOutboxSafeErrorCode | null
    createdAt: Date | string
    updatedAt: Date | string
    deliveredAt: Date | string | null
    trustedActorId?: string | null
}

const OUTBOX_COLUMNS = `
    id,
    operation_id AS "operationId",
    application_id AS "applicationId",
    workspace_id AS "workspaceId",
    aggregate_type AS "aggregateType",
    aggregate_id AS "aggregateId",
    event_type AS "eventType",
    payload,
    status,
    attempt_count AS "attemptCount",
    next_attempt_at AS "nextAttemptAt",
    lease_token AS "leaseToken",
    lease_expires_at AS "leaseExpiresAt",
    last_error_code AS "lastErrorCode",
    created_at AS "createdAt",
    updated_at AS "updatedAt",
    delivered_at AS "deliveredAt"
`

const MAX_BATCH_SIZE = 100
const MAX_LEASE_MS = 5 * 60 * 1000
const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000
const MAX_ATTEMPTS = 20
const MAX_PAYLOAD_BYTES = 256 * 1024
const UUID_PATTERN = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$(?![\s\S])/iu

const sensitivePayloadKeyPattern =
    /(^|_)(email|phone|address|first_name|last_name|full_name|display_name|username|user_id|actor_id|person_id|contact|password|secret|credential|authorization|auth_token|access_token|refresh_token|api_key|private_key|cookie)(_|$)/
const unsafePayloadKeys = new Set(['__proto__', 'prototype', 'constructor'])

const unsafePayloadStringPatterns = [
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    /\bBearer\s+\S+/i,
    /\b(?:password|secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token)\s*[:=]\s*\S+/i,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/
]
const phoneLikePattern = /(?:^|[^A-Za-z0-9])\+?[0-9][0-9().\s-]{7,}[0-9](?:$|[^A-Za-z0-9])/g

const isCanonicalRuntimeScopeId = (value: string): boolean => {
    const parts = value.split(':')
    if (parts.length !== 6) return false
    const [applicationId, accessMode, workspaceKey, scopeHash, productMarker, productIdentityKey] = parts
    return (
        isUuidV7(applicationId) &&
        (accessMode === 'member' || accessMode === 'public') &&
        (workspaceKey === 'global' || isUuidV7(workspaceKey)) &&
        /^[0-9a-f]{32}$/u.test(scopeHash ?? '') &&
        productMarker === 'product' &&
        /^[0-9a-f]{16}$/u.test(productIdentityKey ?? '')
    )
}

const containsUnsafePayloadString = (value: string, allowOpaqueDigitHeavyIdentifier = false): boolean =>
    unsafePayloadStringPatterns.some((pattern) => pattern.test(value)) ||
    (!allowOpaqueDigitHeavyIdentifier &&
        Array.from(value.matchAll(phoneLikePattern)).some((match) => (match[0]?.replace(/\D/g, '').length ?? 0) >= 10))

const normalizeTimestamp = (value: Date | string | null): string | null => {
    if (value === null) return null
    return value instanceof Date ? value.toISOString() : String(value)
}

const normalizePayloadKey = (key: string): string =>
    key
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .toLowerCase()

const containsControlCharacter = (value: string): boolean => {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index)
        if (code < 0x20 || code === 0x7f) return true
    }
    return false
}

const assertSafePayloadValue = (value: unknown, seen: WeakSet<object>, key?: string): void => {
    if (value === null || typeof value === 'boolean') return
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        return
    }
    if (typeof value === 'string') {
        const isOpaqueDigitHeavyIdentifier =
            (key === 'runtime_scope_id' && isCanonicalRuntimeScopeId(value)) || (key?.endsWith('_id') === true && isUuidV7(value))
        if (containsUnsafePayloadString(value, isOpaqueDigitHeavyIdentifier)) {
            throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        }
        return
    }
    if (typeof value !== 'object') throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    if (seen.has(value)) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    seen.add(value)

    if (Array.isArray(value)) {
        value.forEach((entry) => assertSafePayloadValue(entry, seen))
        seen.delete(value)
        return
    }

    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')

    for (const [key, entry] of Object.entries(value)) {
        if (unsafePayloadKeys.has(key)) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        if (sensitivePayloadKeyPattern.test(normalizePayloadKey(key))) {
            throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        }
        assertSafePayloadValue(entry, seen, normalizePayloadKey(key))
    }
    seen.delete(value)
}

const stableJson = (value: RuntimeCommandOutboxJsonValue): string => {
    if (Array.isArray(value)) return `[${value.map((entry) => stableJson(entry)).join(',')}]`
    if (value !== null && typeof value === 'object') {
        return `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stableJson(value[key]!)}`)
            .join(',')}}`
    }
    return JSON.stringify(value)
}

const serializeSafePayload = (payload: RuntimeCommandOutboxPayload): string => {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    }
    assertSafePayloadValue(payload, new WeakSet<object>())
    const serialized = stableJson(payload)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    return serialized
}

/** Revalidates a stored payload before any part of it is delivered to a room. */
export const validateRuntimeCommandOutboxPayload = (payload: unknown): RuntimeCommandOutboxPayload => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    }
    let nodes = 0
    const cloneJsonValue = (value: unknown, depth: number, seen: WeakSet<object>): RuntimeCommandOutboxJsonValue => {
        nodes += 1
        if (nodes > 20_000 || depth > 32) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
        if (typeof value === 'number' && Number.isFinite(value)) return value
        if (!value || typeof value !== 'object' || seen.has(value)) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')

        seen.add(value)
        if (Array.isArray(value)) {
            const keys = Object.keys(value)
            if (keys.length !== value.length || Object.getOwnPropertySymbols(value).length > 0) {
                throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
            }
            const entries: RuntimeCommandOutboxJsonValue[] = []
            for (let index = 0; index < value.length; index += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
                if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
                    throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
                }
                entries.push(cloneJsonValue(descriptor.value, depth + 1, seen))
            }
            seen.delete(value)
            return entries
        }

        const prototype = Object.getPrototypeOf(value)
        if ((prototype !== Object.prototype && prototype !== null) || Object.getOwnPropertySymbols(value).length > 0) {
            throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
        }
        const record: Record<string, RuntimeCommandOutboxJsonValue> = Object.create(null) as Record<string, RuntimeCommandOutboxJsonValue>
        for (const key of Object.keys(value)) {
            if (unsafePayloadKeys.has(key)) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
            const descriptor = Object.getOwnPropertyDescriptor(value, key)
            if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
                throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
            }
            record[key] = cloneJsonValue(descriptor.value, depth + 1, seen)
        }
        seen.delete(value)
        return record
    }

    const cloned = cloneJsonValue(payload, 0, new WeakSet<object>()) as RuntimeCommandOutboxPayload
    const serialized = serializeSafePayload(cloned)
    return JSON.parse(serialized) as RuntimeCommandOutboxPayload
}

const assertUuidV7 = (value: unknown, validationStage?: RuntimeCommandOutboxStoreError['validationStage']): void => {
    if (!isUuidV7(value)) throw new RuntimeCommandOutboxStoreError('INVALID_INPUT', validationStage)
}

const assertEventInput = (input: EnqueueRuntimeCommandOutboxEventInput): string => {
    assertUuidV7(input.operationId, 'operation-id')
    assertUuidV7(input.applicationId, 'application-id')
    if (input.workspaceId !== undefined && input.workspaceId !== null) assertUuidV7(input.workspaceId, 'workspace-id')
    if (
        !/^[a-z][a-z0-9_.:-]{0,63}$/.test(input.aggregateType) ||
        typeof input.aggregateId !== 'string' ||
        input.aggregateId.length < 1 ||
        input.aggregateId.length > 128 ||
        containsControlCharacter(input.aggregateId) ||
        !/^[a-z][a-z0-9_.:-]{0,127}$/.test(input.eventType)
    ) {
        throw new RuntimeCommandOutboxStoreError('INVALID_INPUT', 'event-identity')
    }
    try {
        return serializeSafePayload(input.payload)
    } catch (error) {
        if (error instanceof RuntimeCommandOutboxStoreError && error.code === 'INVALID_INPUT') {
            throw new RuntimeCommandOutboxStoreError('INVALID_INPUT', 'payload')
        }
        throw error
    }
}

const normalizeRow = (row: RuntimeCommandOutboxDbRow): RuntimeCommandOutboxEvent => {
    let payload: unknown = row.payload
    if (typeof payload === 'string') {
        try {
            payload = JSON.parse(payload)
        } catch {
            throw new RuntimeCommandOutboxStoreError('INVALID_STORED_EVENT')
        }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new RuntimeCommandOutboxStoreError('INVALID_STORED_EVENT')
    }
    return {
        id: row.id,
        operationId: row.operationId,
        applicationId: row.applicationId,
        workspaceId: row.workspaceId,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        eventType: row.eventType,
        payload: payload as RuntimeCommandOutboxPayload,
        status: row.status,
        attemptCount: Number(row.attemptCount),
        nextAttemptAt: normalizeTimestamp(row.nextAttemptAt)!,
        leaseToken: row.leaseToken,
        leaseExpiresAt: normalizeTimestamp(row.leaseExpiresAt),
        lastErrorCode: row.lastErrorCode,
        createdAt: normalizeTimestamp(row.createdAt)!,
        updatedAt: normalizeTimestamp(row.updatedAt)!,
        deliveredAt: normalizeTimestamp(row.deliveredAt)
    }
}

const validateClaimOptions = (options: { limit: number; leaseMs: number; maxAttempts: number }): void => {
    if (
        !Number.isSafeInteger(options.limit) ||
        options.limit < 1 ||
        options.limit > MAX_BATCH_SIZE ||
        !Number.isSafeInteger(options.leaseMs) ||
        options.leaseMs < 1000 ||
        options.leaseMs > MAX_LEASE_MS ||
        !Number.isSafeInteger(options.maxAttempts) ||
        options.maxAttempts < 1 ||
        options.maxAttempts > MAX_ATTEMPTS
    ) {
        throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    }
}

const validateRetryOptions = (input: {
    eventId: string
    leaseToken: string
    safeCode: 'ROOM_APPLY_FAILED' | 'NO_ACTIVE_ROOM'
    delayMs: number
    maxAttempts: number
}): void => {
    assertUuidV7(input.eventId)
    assertUuidV7(input.leaseToken)
    if (
        (input.safeCode !== 'ROOM_APPLY_FAILED' && input.safeCode !== 'NO_ACTIVE_ROOM') ||
        !Number.isSafeInteger(input.delayMs) ||
        input.delayMs < 0 ||
        input.delayMs > MAX_RETRY_DELAY_MS ||
        !Number.isSafeInteger(input.maxAttempts) ||
        input.maxAttempts < 1 ||
        input.maxAttempts > MAX_ATTEMPTS
    ) {
        throw new RuntimeCommandOutboxStoreError('INVALID_INPUT')
    }
}

const eventMatchesInput = (event: RuntimeCommandOutboxEvent, input: EnqueueRuntimeCommandOutboxEventInput): boolean =>
    event.operationId === input.operationId &&
    event.applicationId === input.applicationId &&
    event.workspaceId === (input.workspaceId ?? null) &&
    event.aggregateType === input.aggregateType &&
    event.aggregateId === input.aggregateId &&
    event.eventType === input.eventType &&
    stableJson(event.payload) === stableJson(input.payload)

/**
 * Creates the host-owned runtime command outbox store.
 * `enqueue` intentionally does not open a transaction: call it with the
 * transaction-scoped executor that also performs the durable domain mutation.
 */
export const createRuntimeCommandOutboxStore = (executor: DbExecutor): RuntimeCommandOutboxStore => ({
    async enqueue(input) {
        const serializedPayload = assertEventInput(input)
        const eventId = generateUuidV7()
        const insertRows = await executor.query<RuntimeCommandOutboxDbRow>(
            `
                INSERT INTO applications.obj_runtime_command_outbox (
                    id, operation_id, application_id, workspace_id, aggregate_type,
                    aggregate_id, event_type, payload, status, attempt_count,
                    next_attempt_at, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'pending', 0, now(), now(), now())
                ON CONFLICT (operation_id) DO NOTHING
                RETURNING ${OUTBOX_COLUMNS}
            `,
            [
                eventId,
                input.operationId,
                input.applicationId,
                input.workspaceId ?? null,
                input.aggregateType,
                input.aggregateId,
                input.eventType,
                serializedPayload
            ]
        )
        if (insertRows[0]) return normalizeRow(insertRows[0])

        const existingRows = await executor.query<RuntimeCommandOutboxDbRow>(
            `SELECT ${OUTBOX_COLUMNS} FROM applications.obj_runtime_command_outbox WHERE operation_id = $1`,
            [input.operationId]
        )
        const existing = existingRows[0] ? normalizeRow(existingRows[0]) : null
        if (!existing || !eventMatchesInput(existing, input)) throw new RuntimeCommandOutboxStoreError('OPERATION_CONFLICT')
        return existing
    },

    async claimBatch(options) {
        validateClaimOptions(options)
        return executor.transaction(async (transactionExecutor) => {
            await transactionExecutor.query(
                `
                    UPDATE applications.obj_runtime_command_outbox
                    SET status = 'dead',
                        lease_token = NULL,
                        lease_expires_at = NULL,
                        last_error_code = 'ATTEMPTS_EXHAUSTED',
                        updated_at = clock_timestamp()
                    WHERE attempt_count >= $1
                      AND (
                          (status = 'claimed' AND lease_expires_at <= clock_timestamp())
                          OR (status = 'pending' AND next_attempt_at <= clock_timestamp())
                      )
                `,
                [options.maxAttempts]
            )
            const rows = await transactionExecutor.query<RuntimeCommandOutboxDbRow>(
                `
                    WITH claim_candidates AS (
                        SELECT id
                        FROM applications.obj_runtime_command_outbox
                        WHERE attempt_count < $3
                          AND (
                              (status = 'pending' AND next_attempt_at <= clock_timestamp())
                              OR (status = 'claimed' AND lease_expires_at <= clock_timestamp())
                          )
                        ORDER BY next_attempt_at ASC, created_at ASC, id ASC
                        LIMIT $1
                        FOR UPDATE SKIP LOCKED
                    ), claimed AS (
                        UPDATE applications.obj_runtime_command_outbox AS outbox
                        SET status = 'claimed',
                            attempt_count = outbox.attempt_count + 1,
                            lease_token = public.uuid_generate_v7(),
                            lease_expires_at = clock_timestamp() + ($2 * INTERVAL '1 millisecond'),
                            updated_at = clock_timestamp()
                        FROM claim_candidates
                        WHERE outbox.id = claim_candidates.id
                        RETURNING outbox.*
                    )
                    SELECT
                        claimed.id,
                        claimed.operation_id AS "operationId",
                        claimed.application_id AS "applicationId",
                        claimed.workspace_id AS "workspaceId",
                        claimed.aggregate_type AS "aggregateType",
                        claimed.aggregate_id AS "aggregateId",
                        claimed.event_type AS "eventType",
                        claimed.payload,
                        claimed.status,
                        claimed.attempt_count AS "attemptCount",
                        claimed.next_attempt_at AS "nextAttemptAt",
                        claimed.lease_token AS "leaseToken",
                        claimed.lease_expires_at AS "leaseExpiresAt",
                        claimed.last_error_code AS "lastErrorCode",
                        claimed.created_at AS "createdAt",
                        claimed.updated_at AS "updatedAt",
                        claimed.delivered_at AS "deliveredAt",
                        receipt.actor_id AS "trustedActorId"
                    FROM claimed
                    LEFT JOIN applications.obj_runtime_command_receipts AS receipt
                      ON receipt.operation_id = claimed.operation_id
                     AND receipt.application_id = claimed.application_id
                     AND receipt.workspace_id IS NOT DISTINCT FROM claimed.workspace_id
                    ORDER BY "createdAt" ASC, claimed.id ASC
                `,
                [options.limit, options.leaseMs, options.maxAttempts]
            )
            return rows.map((row) => {
                const event = normalizeRow(row)
                if (event.status !== 'claimed' || !event.leaseToken || !event.leaseExpiresAt) {
                    throw new RuntimeCommandOutboxStoreError('INVALID_STORED_EVENT')
                }
                const actorId = row.trustedActorId
                if (actorId !== undefined && actorId !== null && (typeof actorId !== 'string' || !UUID_PATTERN.test(actorId))) {
                    throw new RuntimeCommandOutboxStoreError('INVALID_STORED_EVENT')
                }
                return {
                    ...(event as ClaimedRuntimeCommandOutboxEvent),
                    trustedActorId: typeof actorId === 'string' ? actorId.toLowerCase() : null
                }
            })
        })
    },

    async acknowledge(eventId, leaseToken) {
        assertUuidV7(eventId)
        assertUuidV7(leaseToken)
        return executor.transaction(async (transactionExecutor) => {
            const rows = await transactionExecutor.query<{ id: string }>(
                `
                    UPDATE applications.obj_runtime_command_outbox
                    SET status = 'delivered',
                        delivered_at = clock_timestamp(),
                        lease_token = NULL,
                        lease_expires_at = NULL,
                        last_error_code = NULL,
                        updated_at = clock_timestamp()
                    WHERE id = $1
                      AND lease_token = $2
                      AND status = 'claimed'
                      AND lease_expires_at > clock_timestamp()
                    RETURNING id
                `,
                [eventId, leaseToken]
            )
            return rows.length > 0
        })
    },

    async scheduleRetry(input) {
        validateRetryOptions(input)
        return executor.transaction(async (transactionExecutor) => {
            const rows = await transactionExecutor.query<{ status: 'pending' | 'dead' }>(
                `
                    UPDATE applications.obj_runtime_command_outbox
                    SET status = CASE
                            WHEN $3 = 'NO_ACTIVE_ROOM' THEN 'pending'
                            WHEN attempt_count >= $5 THEN 'dead'
                            ELSE 'pending'
                        END,
                        attempt_count = CASE
                            WHEN $3 = 'NO_ACTIVE_ROOM' THEN GREATEST(attempt_count - 1, 0)
                            ELSE attempt_count
                        END,
                        next_attempt_at = CASE
                            WHEN $3 = 'NO_ACTIVE_ROOM' THEN clock_timestamp() + ($4 * INTERVAL '1 millisecond')
                            WHEN attempt_count >= $5 THEN next_attempt_at
                            ELSE clock_timestamp() + ($4 * INTERVAL '1 millisecond')
                        END,
                        lease_token = NULL,
                        lease_expires_at = NULL,
                        last_error_code = $3,
                        updated_at = clock_timestamp()
                    WHERE id = $1
                      AND lease_token = $2
                      AND status = 'claimed'
                      AND lease_expires_at > clock_timestamp()
                    RETURNING status
                `,
                [input.eventId, input.leaseToken, input.safeCode, input.delayMs, input.maxAttempts]
            )
            const status = rows[0]?.status
            if (!status) return 'stale'
            return status === 'dead' ? 'dead' : 'retry_scheduled'
        })
    }
})
