import crypto from 'node:crypto'
import type { DbExecutor } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import { isUuidV7 } from '@universo-react/utils'
import {
    findEconomyIdempotency,
    findEconomyIdempotencyByKey,
    purgeExpiredEconomyIdempotency,
    saveEconomyIdempotency,
    type StoredEconomyIdempotency
} from '../persistence/economyIdempotencyStore'
import { logEconomyEvent, throwEconomyFailure, type EconomyTradeKind } from './runtimeEconomySupport'

/**
 * Idempotency machinery for the runtime economy endpoints (MMOOMM plan D7/B7,
 * guest `guestSessionIdempotency.ts` precedent) — mechanically extracted from
 * `runtimeEconomyService.ts` (mining plan B0) so the service stays focused on
 * the transactional flows. The fingerprint binds the trade kind
 * (`sell`/`buy`/`mine`) and workspace, so one key can never replay a response
 * across endpoints or workspaces.
 */

/** Replay window for stored trade/fire responses (mirrors the guest TTL approach). */
const ECONOMY_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
const IDEMPOTENCY_LOCK_PREFIX = 'economy-idem:'

export type EconomyIdempotencyScope = {
    applicationId: string
    userId: string
    workspaceId: string | null
    keyHash: string
    fingerprint: string
    /** Previous format supports verified replay and a fail-closed rolling-deploy alias. */
    legacyKeyHash?: string
    legacyFingerprint?: string
}

let developmentFallbackSecret: string | null = null

const resolveEconomyIdempotencySecret = (): string => {
    const configured = process.env.UNIVERSO_ECONOMY_IDEMPOTENCY_SECRET?.trim() || process.env.SESSION_SECRET?.trim()
    if (configured) return configured
    if (process.env.NODE_ENV === 'production') {
        throw new Error('UNIVERSO_ECONOMY_IDEMPOTENCY_SECRET or SESSION_SECRET must be configured in production')
    }
    developmentFallbackSecret ??= crypto.randomBytes(32).toString('base64url')
    return developmentFallbackSecret
}

export const parseEconomyIdempotencyKey = (
    rawKey: string | undefined
): { kind: 'absent' } | { kind: 'ok'; key: string } | { kind: 'malformed' } => {
    const trimmed = rawKey?.trim() ?? ''
    if (trimmed.length === 0) return { kind: 'absent' }
    // TZ §6.2: an absent key means no replay protection (still allowed); a
    // present key must be a UUID v7 — anything else is a client bug → 400.
    return isUuidV7(trimmed) ? { kind: 'ok', key: trimmed.toLowerCase() } : { kind: 'malformed' }
}

/** Hash a client key together with its trusted workspace scope. */
export const hashEconomyIdempotencyKey = (key: string, workspaceId: string | null): string =>
    crypto.createHash('sha256').update(JSON.stringify({ key, workspaceId }), 'utf8').digest('hex')

/** Hash the pre-workspace key format while unexpired stored responses remain. */
export const hashLegacyEconomyIdempotencyKey = (key: string): string => crypto.createHash('sha256').update(key, 'utf8').digest('hex')

const canonicalizeEconomyValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalizeEconomyValue)
    if (value && typeof value === 'object') {
        const source = value as Record<string, unknown>
        return Object.keys(source)
            .sort()
            .reduce<Record<string, unknown>>((acc, itemKey) => {
                acc[itemKey] = canonicalizeEconomyValue(source[itemKey])
                return acc
            }, {})
    }
    return value
}

/**
 * HMAC-SHA256 of the canonical JSON body under a server secret — raw keys and
 * bodies are never stored verbatim. The trade kind and workspace are bound into
 * the fingerprint so one key can never replay a response across the /sell, /buy
 * and /mining/fire endpoints or between workspaces. Application/user isolation
 * remains enforced by the key hash lookup and the existing unique constraint.
 */
export const fingerprintEconomyTradeBody = (kind: EconomyTradeKind, body: Record<string, unknown>, workspaceId: string | null): string =>
    crypto
        .createHmac('sha256', resolveEconomyIdempotencySecret())
        .update(JSON.stringify({ kind, workspaceId, body: canonicalizeEconomyValue(body) }), 'utf8')
        .digest('hex')

/** Fingerprint the pre-workspace format for bounded replay compatibility. */
export const fingerprintLegacyEconomyTradeBody = (kind: EconomyTradeKind, body: Record<string, unknown>): string =>
    crypto
        .createHmac('sha256', resolveEconomyIdempotencySecret())
        .update(JSON.stringify({ kind, body: canonicalizeEconomyValue(body) }), 'utf8')
        .digest('hex')

const matchesEconomyFingerprint = (stored: string, fingerprint: string): boolean => {
    if (!/^[a-f0-9]{64}$/u.test(stored) || !/^[a-f0-9]{64}$/u.test(fingerprint)) return false
    return crypto.timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(fingerprint, 'hex'))
}

/** Best-effort on-request purge before the gate (guest precedent). Fail-soft: a purge failure never blocks a trade. */
export const purgeEconomyIdempotencyFailSoft = async (executor: DbExecutor): Promise<void> => {
    try {
        await purgeExpiredEconomyIdempotency(executor)
    } catch {
        // Expiry is also enforced by the `expires_at > NOW()` read predicate;
        // the failure is logged as an opaque event (Thermos logging rule: raw
        // database error text never reaches logs), never surfaced to the trade.
        logEconomyEvent('idempotency purge failed', {})
    }
}

/**
 * The idempotency gate runs INSIDE the trade/fire transaction (plan B7 primary
 * pattern): legacy and workspace-scoped advisory locks → scoped and legacy
 * lookups → trade → response records, all atomic with the trade facts. A crash
 * between the trade and idempotency writes cannot commit partial state. Only
 * successful (200) trades are stored — failed trades roll back entirely and
 * stay retryable with the same key.
 */
export const runIdempotencyGateInTx = async (
    executor: DbExecutor,
    scope: EconomyIdempotencyScope
): Promise<StoredEconomyIdempotency | null> => {
    // Serialize against requests running the previous key format during a
    // rolling deployment. The previous lock used this exact key, without a
    // workspace suffix, and remains held while the compatibility alias is live.
    if (scope.legacyKeyHash) {
        await acquireAdvisoryXactLock(executor, `${IDEMPOTENCY_LOCK_PREFIX}${scope.applicationId}:${scope.userId}:${scope.legacyKeyHash}`)
    }
    // Advisory lock keys are application/user/workspace-scoped: distinct
    // applications, principals, or workspaces never contend on the same lock.
    const workspaceLockScope = scope.workspaceId ?? 'none'
    await acquireAdvisoryXactLock(
        executor,
        `${IDEMPOTENCY_LOCK_PREFIX}${scope.applicationId}:${scope.userId}:${workspaceLockScope}:${scope.keyHash}`
    )
    const stored = await findEconomyIdempotency(executor, {
        applicationId: scope.applicationId,
        userId: scope.userId,
        workspaceId: scope.workspaceId,
        keyHash: scope.keyHash
    })
    if (stored && !matchesEconomyFingerprint(stored.bodyFingerprint, scope.fingerprint)) {
        logEconomyEvent('idempotency key reuse with a different payload', {
            applicationId: scope.applicationId
        })
        throwEconomyFailure('ECONOMY_IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with a different payload')
    }
    if (stored) return stored

    if (!scope.legacyKeyHash) return null
    const legacyStored = await findEconomyIdempotencyByKey(executor, {
        applicationId: scope.applicationId,
        userId: scope.userId,
        keyHash: scope.legacyKeyHash
    })
    if (!legacyStored) return null
    if (
        legacyStored.workspaceId !== scope.workspaceId ||
        !scope.legacyFingerprint ||
        !matchesEconomyFingerprint(legacyStored.bodyFingerprint, scope.legacyFingerprint)
    ) {
        logEconomyEvent('idempotency key reuse with a different legacy payload', {
            applicationId: scope.applicationId
        })
        throwEconomyFailure('ECONOMY_IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with a different payload')
    }
    return legacyStored
}

/**
 * Signals that another transaction won the scoped-unique idempotency race.
 * Throwing it rolls the loser's savepoint back before its response is
 * replayed, so a defensive race can never commit duplicate facts.
 */
export class EconomyIdempotencyReplayError extends Error {
    readonly replay: StoredEconomyIdempotency

    constructor(replay: StoredEconomyIdempotency) {
        super('Economy idempotency response was stored by a concurrent request')
        this.name = 'EconomyIdempotencyReplayError'
        this.replay = replay
    }
}

/**
 * Persist the response for replay. Throws `EconomyIdempotencyReplayError`
 * after losing a scoped race (rolling the caller's transaction back), or fails
 * closed when the unique slot belongs to another scope.
 */
export const saveIdempotentResponseInTx = async (executor: DbExecutor, scope: EconomyIdempotencyScope, body: unknown): Promise<void> => {
    const expiresAt = new Date(Date.now() + ECONOMY_IDEMPOTENCY_TTL_MS).toISOString()
    const saved = await saveEconomyIdempotency(executor, {
        applicationId: scope.applicationId,
        userId: scope.userId,
        workspaceId: scope.workspaceId,
        keyHash: scope.keyHash,
        bodyFingerprint: scope.fingerprint,
        response: body,
        statusCode: 200,
        expiresAt
    })
    if (!saved) {
        // Lost the scoped-unique race (defensive; the advisory lock above
        // normally serializes same-key racers). Read the winner's row so the
        // caller can replay it after the loser's transaction has been rolled back.
        const stored = await findEconomyIdempotency(executor, {
            applicationId: scope.applicationId,
            userId: scope.userId,
            workspaceId: scope.workspaceId,
            keyHash: scope.keyHash
        })
        // A losing insert with no row in this workspace means the unique slot
        // is owned by another scope. Never commit an unrecorded response.
        if (!stored) {
            throwEconomyFailure('ECONOMY_IDEMPOTENCY_CONFLICT', 'Idempotency key was already used in a different scope')
        }
        if (!matchesEconomyFingerprint(stored.bodyFingerprint, scope.fingerprint)) {
            throwEconomyFailure('ECONOMY_IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with a different payload')
        }
        throw new EconomyIdempotencyReplayError(stored)
    }

    if (!scope.legacyKeyHash) return
    if (!scope.legacyFingerprint) {
        throwEconomyFailure('ECONOMY_IDEMPOTENCY_CONFLICT', 'Legacy idempotency fingerprint is required for compatibility alias')
    }

    // Older servers read the unscoped hash and compare the workspace-free
    // fingerprint. Store a different fingerprint under that hash so they see a
    // conflict and cannot replay a response from another workspace.
    const aliasFingerprint = matchesEconomyFingerprint(scope.fingerprint, scope.legacyFingerprint)
        ? `${scope.legacyFingerprint[0] === '0' ? '1' : '0'}${scope.legacyFingerprint.slice(1)}`
        : scope.fingerprint
    const aliasSaved = await saveEconomyIdempotency(
        executor,
        {
            applicationId: scope.applicationId,
            userId: scope.userId,
            workspaceId: scope.workspaceId,
            keyHash: scope.legacyKeyHash,
            bodyFingerprint: aliasFingerprint,
            response: body,
            statusCode: 200,
            expiresAt
        },
        { allowExpiredAliasReplacement: true }
    )
    if (!aliasSaved) {
        // Both rows are in the caller's trade transaction. Throwing here rolls
        // back the primary row and all trade effects if the alias cannot be saved.
        throwEconomyFailure('ECONOMY_IDEMPOTENCY_CONFLICT', 'Compatibility idempotency key could not be recorded')
    }
}
