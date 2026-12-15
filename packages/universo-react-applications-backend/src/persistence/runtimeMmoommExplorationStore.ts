import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { isUuidV7 } from '@universo-react/utils'

const SCAN_LIMITS_TABLE = qSchemaTable('applications', 'obj_runtime_mmoomm_exploration_scan_limits')
const JOURNAL_TABLE = qSchemaTable('applications', 'obj_runtime_mmoomm_exploration_journal')
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const WORLD_CODE_PATTERN = /^[A-Z][A-Z0-9_-]{0,63}$/u
const SITE_CODE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u
const MAX_REWARD_EXPERIENCE = 1_000_000

export type RuntimeMmoommExplorationScope = Readonly<{
    applicationId: string
    actorId: string
    workspaceId: string | null
}>

export type RuntimeMmoommExplorationDiscoveryInput = RuntimeMmoommExplorationScope &
    Readonly<{
        operationId: string
        worldCode: string
        siteCode: string
        nameEn: string
        nameRu: string
        rewardExperience: number
        occurredAtMs: number
    }>

export type RuntimeMmoommExplorationJournalEntry = Readonly<{
    name: Readonly<{ en: string; ru: string }>
    rewardExperience: number
    occurredAtMs: number
}>

export type RuntimeMmoommExplorationStore = ReturnType<typeof createRuntimeMmoommExplorationStore>

export class RuntimeMmoommExplorationStoreError extends Error {
    constructor(readonly code: 'INVALID_INPUT' | 'STORAGE_FAILURE') {
        super(code)
        this.name = 'RuntimeMmoommExplorationStoreError'
    }
}

type RetryRow = Readonly<{ nextAllowedAtMs: string | number }>
type JournalRow = Readonly<{ nameEn: unknown; nameRu: unknown; rewardExperience: unknown; occurredAtMs: string | number }>

const invalidInput = (): RuntimeMmoommExplorationStoreError => new RuntimeMmoommExplorationStoreError('INVALID_INPUT')

const normalizeScope = (scope: RuntimeMmoommExplorationScope): { applicationId: string; actorId: string; workspaceScope: string } => {
    if (
        !scope ||
        !UUID_PATTERN.test(scope.applicationId) ||
        !UUID_PATTERN.test(scope.actorId) ||
        (scope.workspaceId !== null && !UUID_PATTERN.test(scope.workspaceId))
    ) {
        throw invalidInput()
    }
    return {
        applicationId: scope.applicationId.toLowerCase(),
        actorId: scope.actorId.toLowerCase(),
        workspaceScope: scope.workspaceId?.toLowerCase() ?? 'global'
    }
}

const parseSafeInteger = (value: unknown): number => {
    const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : NaN
    if (!Number.isSafeInteger(number) || number < 0) throw new RuntimeMmoommExplorationStoreError('STORAGE_FAILURE')
    return number
}

const validateJournalInput = (input: RuntimeMmoommExplorationDiscoveryInput): void => {
    normalizeScope(input)
    if (
        !isUuidV7(input.operationId) ||
        !WORLD_CODE_PATTERN.test(input.worldCode) ||
        !SITE_CODE_PATTERN.test(input.siteCode) ||
        typeof input.nameEn !== 'string' ||
        input.nameEn.trim().length < 1 ||
        input.nameEn.length > 256 ||
        typeof input.nameRu !== 'string' ||
        input.nameRu.trim().length < 1 ||
        input.nameRu.length > 256 ||
        !Number.isSafeInteger(input.rewardExperience) ||
        input.rewardExperience < 0 ||
        input.rewardExperience > MAX_REWARD_EXPERIENCE ||
        !Number.isSafeInteger(input.occurredAtMs) ||
        input.occurredAtMs < 0
    ) {
        throw invalidInput()
    }
}

export const createRuntimeMmoommExplorationStore = (executor: DbExecutor) => ({
    /** Atomically consumes a scan attempt, including scans that later find no signal. */
    consumeScanAttempt: async (
        scope: RuntimeMmoommExplorationScope,
        nowMs: number,
        cooldownMs: number
    ): Promise<{ allowed: true } | { allowed: false; retryAfterMs: number }> => {
        const normalized = normalizeScope(scope)
        if (
            !Number.isSafeInteger(nowMs) ||
            nowMs < 0 ||
            !Number.isSafeInteger(cooldownMs) ||
            cooldownMs < 1 ||
            cooldownMs > 60_000 ||
            !Number.isSafeInteger(nowMs + cooldownMs)
        ) {
            throw invalidInput()
        }

        const allowedRows = await executor.query<RetryRow>(
            `INSERT INTO ${SCAN_LIMITS_TABLE} AS scan_limit (application_id, actor_id, workspace_scope, next_allowed_at_ms)
             VALUES ($1::uuid, $2::uuid, $3, $4::bigint + $5::bigint)
             ON CONFLICT (application_id, actor_id, workspace_scope) DO UPDATE
                SET next_allowed_at_ms = EXCLUDED.next_allowed_at_ms,
                    updated_at = now()
              WHERE scan_limit.next_allowed_at_ms <= $4::bigint
             RETURNING next_allowed_at_ms AS "nextAllowedAtMs"`,
            [normalized.applicationId, normalized.actorId, normalized.workspaceScope, nowMs, cooldownMs]
        )
        if (allowedRows.length === 1) return { allowed: true }
        if (allowedRows.length > 1) throw new RuntimeMmoommExplorationStoreError('STORAGE_FAILURE')

        const blockedRows = await executor.query<RetryRow>(
            `SELECT next_allowed_at_ms AS "nextAllowedAtMs"
               FROM ${SCAN_LIMITS_TABLE}
              WHERE application_id = $1::uuid
                AND actor_id = $2::uuid
                AND workspace_scope = $3
              LIMIT 1`,
            [normalized.applicationId, normalized.actorId, normalized.workspaceScope]
        )
        const nextAllowedAtMs = blockedRows[0] ? parseSafeInteger(blockedRows[0].nextAllowedAtMs) : null
        if (nextAllowedAtMs === null || nextAllowedAtMs <= nowMs) {
            throw new RuntimeMmoommExplorationStoreError('STORAGE_FAILURE')
        }
        return { allowed: false, retryAfterMs: nextAllowedAtMs - nowMs }
    },

    /** The unique discovery and operation constraints make journal reward recording exact-once. */
    recordDiscovery: async (input: RuntimeMmoommExplorationDiscoveryInput): Promise<boolean> => {
        validateJournalInput(input)
        const normalized = normalizeScope(input)
        const rows = await executor.query<{ id: string }>(
            `INSERT INTO ${JOURNAL_TABLE} (
                application_id, actor_id, workspace_scope, operation_id, world_code, site_code,
                name_en, name_ru, reward_experience, occurred_at_ms
             ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9, $10::bigint)
             ON CONFLICT DO NOTHING
             RETURNING id::text AS id`,
            [
                normalized.applicationId,
                normalized.actorId,
                normalized.workspaceScope,
                input.operationId.toLowerCase(),
                input.worldCode,
                input.siteCode,
                input.nameEn.trim(),
                input.nameRu.trim(),
                input.rewardExperience,
                input.occurredAtMs
            ]
        )
        if (rows.length === 0) return false
        if (rows.length !== 1 || !isUuidV7(rows[0].id)) throw new RuntimeMmoommExplorationStoreError('STORAGE_FAILURE')
        return true
    },

    /** Returns only discoveries already owned by this application, actor, and workspace. */
    listDiscoveries: async (scope: RuntimeMmoommExplorationScope, limit = 100): Promise<RuntimeMmoommExplorationJournalEntry[]> => {
        const normalized = normalizeScope(scope)
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalidInput()
        const rows = await executor.query<JournalRow>(
            `SELECT name_en AS "nameEn", name_ru AS "nameRu", reward_experience AS "rewardExperience",
                    occurred_at_ms AS "occurredAtMs"
               FROM ${JOURNAL_TABLE}
              WHERE application_id = $1::uuid
                AND actor_id = $2::uuid
                AND workspace_scope = $3
              ORDER BY occurred_at_ms DESC, id DESC
              LIMIT $4`,
            [normalized.applicationId, normalized.actorId, normalized.workspaceScope, limit]
        )
        return rows.map((row) => {
            if (
                typeof row.nameEn !== 'string' ||
                row.nameEn.length < 1 ||
                row.nameEn.length > 256 ||
                typeof row.nameRu !== 'string' ||
                row.nameRu.length < 1 ||
                row.nameRu.length > 256
            ) {
                throw new RuntimeMmoommExplorationStoreError('STORAGE_FAILURE')
            }
            const rewardExperience = parseSafeInteger(row.rewardExperience)
            if (rewardExperience > MAX_REWARD_EXPERIENCE) throw new RuntimeMmoommExplorationStoreError('STORAGE_FAILURE')
            return {
                name: { en: row.nameEn, ru: row.nameRu },
                rewardExperience,
                occurredAtMs: parseSafeInteger(row.occurredAtMs)
            }
        })
    }
})
