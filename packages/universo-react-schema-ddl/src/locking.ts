import type { Knex } from 'knex'
import { buildSetLocalStatementTimeoutSql } from '@universo-react/utils/database'

export type AdvisoryLockKey = number | string

type LockEntry = {
    connection: any
    knex: Knex
    mapKeys: readonly string[]
}

const lockConnections = new Map<string, LockEntry>()
const pendingLockAcquires = new Set<string>()

const DEBUG_LOG_LEVELS = new Set(['debug', 'verbose', 'silly', 'trace'])

const isDebugLoggingEnabled = (): boolean => {
    const logLevel = String(process.env.LOG_LEVEL ?? 'info').toLowerCase()
    return DEBUG_LOG_LEVELS.has(logLevel)
}

const logLockDebug = (message: string, payload?: unknown): void => {
    if (!isDebugLoggingEnabled()) return
    if (payload !== undefined) {
        console.log(message, payload)
        return
    }
    console.log(message)
}

/**
 * Builds a stable advisory lock key for a string resource.
 * Returned key is resolved to bigint inside PostgreSQL via hashtextextended().
 *
 * @param resourceKey - UUID, schema name, or namespaced resource ID
 * @returns String key for advisory lock hashing in PostgreSQL
 */
export function uuidToLockKey(resourceKey: string): string {
    const key = resourceKey.trim()
    if (!key) {
        throw new Error('Lock resource key must be non-empty')
    }
    return key
}

const getMapKey = (lockKey: AdvisoryLockKey): string => {
    return typeof lockKey === 'number' ? `n:${lockKey}` : `s:${lockKey}`
}

const buildLockSql = (lockKey: AdvisoryLockKey): { sql: string; params: unknown[] } => {
    if (typeof lockKey === 'number') {
        return { sql: `SELECT pg_try_advisory_xact_lock(?)`, params: [lockKey] }
    }

    return { sql: `SELECT pg_try_advisory_xact_lock(hashtextextended(?, 0))`, params: [lockKey] }
}

const validateTimeout = (timeoutMs: number): number => {
    const timeout = Number(timeoutMs)
    if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 300000) {
        throw new Error('Invalid timeout value: must be a positive integer <= 300000ms')
    }
    return timeout
}

const validateLockKey = (lockKey: AdvisoryLockKey): void => {
    if (typeof lockKey !== 'number' && (!lockKey || lockKey.trim().length === 0 || lockKey.length > 2048)) {
        throw new Error('Invalid lock key: string key must be non-empty and <= 2048 chars')
    }
}

const normalizeLockKeys = (lockKeys: readonly AdvisoryLockKey[]): Array<{ lockKey: AdvisoryLockKey; mapKey: string }> => {
    const unique = new Map<string, AdvisoryLockKey>()
    for (const lockKey of lockKeys) {
        validateLockKey(lockKey)
        unique.set(getMapKey(lockKey), lockKey)
    }
    return [...unique.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([mapKey, lockKey]) => ({ lockKey, mapKey }))
}

const acquireAdvisoryLockGroup = async (knex: Knex, lockKeys: readonly AdvisoryLockKey[], timeoutMs: number): Promise<boolean> => {
    const timeout = validateTimeout(timeoutMs)
    const normalized = normalizeLockKeys(lockKeys)
    if (normalized.length === 0) return true

    const startedAt = Date.now()
    const pollIntervalMs = 150
    const mapKeys = normalized.map(({ mapKey }) => mapKey)

    while (Date.now() - startedAt < timeout) {
        if (mapKeys.some((mapKey) => lockConnections.has(mapKey))) {
            logLockDebug('[schema-ddl:lock] lock group already held in-process, waiting', {
                lockKeys,
                elapsedMs: Date.now() - startedAt
            })
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
            continue
        }

        let connection: any | null = null
        for (const mapKey of mapKeys) pendingLockAcquires.add(mapKey)
        try {
            connection = await knex.client.acquireConnection()
            await knex.raw('BEGIN').connection(connection)
            await knex.raw(buildSetLocalStatementTimeoutSql(timeout)).connection(connection)

            let acquiredAll = true
            for (const { lockKey } of normalized) {
                const { sql, params } = buildLockSql(lockKey)
                const result = await knex.raw<{ rows: { pg_try_advisory_xact_lock: boolean }[] }>(sql, params).connection(connection)
                if (result.rows[0]?.pg_try_advisory_xact_lock !== true) {
                    acquiredAll = false
                    break
                }
            }

            if (acquiredAll) {
                const entry: LockEntry = { connection, knex, mapKeys }
                for (const mapKey of mapKeys) lockConnections.set(mapKey, entry)
                logLockDebug('[schema-ddl:lock] lock group acquired', {
                    lockKeys,
                    elapsedMs: Date.now() - startedAt
                })
                return true
            }

            await knex.raw('ROLLBACK').connection(connection)
            await knex.client.releaseConnection(connection)
            connection = null
        } catch (error) {
            console.error('[schema-ddl] Failed to acquire advisory lock:', error)
            try {
                if (connection) {
                    await knex.raw('ROLLBACK').connection(connection)
                }
            } catch {
                // Ignore rollback failures for broken connections.
            }
            if (connection) {
                await knex.client.releaseConnection(connection)
            }
            throw error
        } finally {
            for (const mapKey of mapKeys) pendingLockAcquires.delete(mapKey)
        }

        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    }

    logLockDebug('[schema-ddl:lock] lock group acquire timeout', {
        lockKeys,
        timeoutMs: timeout
    })
    return false
}

/**
 * Acquire a transaction-level advisory lock for DDL operations.
 * The lock is held within a transaction on a pinned connection and auto-releases
 * on COMMIT/ROLLBACK via releaseAdvisoryLock().
 *
 * @param knex - Knex instance to use for the query
 * @param lockKey - Numeric lock key or string resource key
 * @param timeoutMs - How long to wait for the lock (default: 30s)
 * @returns true if lock acquired, false if timeout
 */
export async function acquireAdvisoryLock(knex: Knex, lockKey: AdvisoryLockKey, timeoutMs = 30000): Promise<boolean> {
    logLockDebug('[schema-ddl:lock] acquire requested', { lockKey, timeoutMs })
    return acquireAdvisoryLockGroup(knex, [lockKey], timeoutMs)
}

/**
 * Acquire multiple transaction-level advisory locks on one pinned connection.
 * Keys are de-duplicated and acquired in deterministic order to avoid deadlocks.
 */
export async function acquireAdvisoryLocks(knex: Knex, lockKeys: readonly AdvisoryLockKey[], timeoutMs = 30000): Promise<boolean> {
    logLockDebug('[schema-ddl:lock] batch acquire requested', { lockKeys, timeoutMs })
    return acquireAdvisoryLockGroup(knex, lockKeys, timeoutMs)
}

const releaseLockEntry = async (fallbackKnex: Knex, entry: LockEntry | undefined): Promise<void> => {
    if (!entry) return
    const { connection, knex: effectiveKnex, mapKeys } = entry
    try {
        await effectiveKnex.raw('COMMIT').connection(connection)
    } catch (error) {
        console.error('[schema-ddl] Failed to release advisory lock (COMMIT):', error)
        try {
            await effectiveKnex.raw('ROLLBACK').connection(connection)
        } catch {
            /* best-effort rollback */
        }
    } finally {
        for (const mapKey of mapKeys) {
            pendingLockAcquires.delete(mapKey)
            if (lockConnections.get(mapKey) === entry) lockConnections.delete(mapKey)
        }
        await (effectiveKnex ?? fallbackKnex).client.releaseConnection(connection)
        logLockDebug('[schema-ddl:lock] lock group released', { mapKeys })
    }
}

/**
 * Release an advisory lock by committing the holding transaction.
 * Transaction-level advisory locks auto-release on COMMIT/ROLLBACK.
 *
 * @param knex - Knex instance (used as fallback if entry not found)
 * @param lockKey - The same key used to acquire the lock
 */
export async function releaseAdvisoryLock(knex: Knex, lockKey: AdvisoryLockKey): Promise<void> {
    const mapKey = getMapKey(lockKey)
    const entry = lockConnections.get(mapKey)
    await releaseLockEntry(knex, entry)
}

/**
 * Release one or more advisory-lock groups referenced by the provided keys.
 * A batch acquired by acquireAdvisoryLocks is committed and released once.
 */
export async function releaseAdvisoryLocks(knex: Knex, lockKeys: readonly AdvisoryLockKey[]): Promise<void> {
    const normalized = normalizeLockKeys(lockKeys)
    const entries = new Set<LockEntry>()
    for (const { mapKey } of normalized) {
        const entry = lockConnections.get(mapKey)
        if (entry) entries.add(entry)
    }
    for (const entry of entries) {
        await releaseLockEntry(knex, entry)
    }
}
