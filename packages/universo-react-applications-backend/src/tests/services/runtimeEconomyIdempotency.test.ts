import type { DbExecutor } from '@universo-react/utils'
import { createMockDbExecutor } from '../utils/dbMocks'
import {
    fingerprintLegacyEconomyTradeBody,
    fingerprintEconomyTradeBody,
    hashLegacyEconomyIdempotencyKey,
    hashEconomyIdempotencyKey,
    runIdempotencyGateInTx,
    saveIdempotentResponseInTx,
    type EconomyIdempotencyScope
} from '../../services/runtimeEconomyIdempotency'

const APPLICATION_ID = '019a0000-0000-7000-8000-0000000000b1'
const USER_ID = '019a0000-0000-7000-8000-0000000000a1'
const WORKSPACE_A = '019a0000-0000-7000-8000-0000000001a1'
const WORKSPACE_B = '019a0000-0000-7000-8000-0000000001b1'
const IDEMPOTENCY_KEY = '019a0000-0000-7000-8000-0000000000aa'
const TRADE_BODY = { nomenclatureCode: 'ORE', quantity: 5 }

const buildScope = (
    workspaceId: string | null,
    keyHash = hashEconomyIdempotencyKey(IDEMPOTENCY_KEY, workspaceId)
): EconomyIdempotencyScope => ({
    applicationId: APPLICATION_ID,
    userId: USER_ID,
    workspaceId,
    keyHash,
    fingerprint: fingerprintEconomyTradeBody('sell', TRADE_BODY, workspaceId)
})

const storedResponse = (scope: EconomyIdempotencyScope) => ({
    bodyFingerprint: scope.fingerprint,
    response: { operationId: '019a0000-0000-7000-8000-0000000000e1', walletBalance: 1000, cargo: [] },
    statusCode: 200,
    expiresAt: new Date(Date.now() + 60_000).toISOString()
})

describe('runtime economy idempotency workspace scope', () => {
    it('binds both the key hash and canonical body fingerprint to the workspace', () => {
        const hashA = hashEconomyIdempotencyKey(IDEMPOTENCY_KEY, WORKSPACE_A)
        const hashB = hashEconomyIdempotencyKey(IDEMPOTENCY_KEY, WORKSPACE_B)
        expect(hashA).toMatch(/^[a-f0-9]{64}$/)
        expect(hashA).toBe(hashEconomyIdempotencyKey(IDEMPOTENCY_KEY, WORKSPACE_A))
        expect(hashA).not.toBe(hashB)
        expect(hashA).not.toBe(hashEconomyIdempotencyKey(IDEMPOTENCY_KEY, null))

        const fingerprintA = fingerprintEconomyTradeBody('sell', TRADE_BODY, WORKSPACE_A)
        const fingerprintB = fingerprintEconomyTradeBody('sell', TRADE_BODY, WORKSPACE_B)
        expect(fingerprintA).toBe(fingerprintEconomyTradeBody('sell', { quantity: 5, nomenclatureCode: 'ORE' }, WORKSPACE_A))
        expect(fingerprintA).not.toBe(fingerprintB)
        expect(fingerprintA).not.toBe(fingerprintEconomyTradeBody('sell', TRADE_BODY, null))
    })

    it('locks and looks up within the requested workspace without replaying another workspace row', async () => {
        const { executor } = createMockDbExecutor()
        const scopeA = buildScope(WORKSPACE_A)
        const scopeB = buildScope(WORKSPACE_B, scopeA.keyHash)
        executor.query.mockImplementation(async (sql: string, params?: unknown[]) => {
            const statement = String(sql)
            if (statement.includes('pg_advisory_xact_lock')) return []
            if (statement.includes('obj_economy_idempotency') && params?.[2] === WORKSPACE_A) return [storedResponse(scopeA)]
            return []
        })

        await expect(runIdempotencyGateInTx(executor, scopeA)).resolves.toMatchObject({ response: storedResponse(scopeA).response })
        await expect(runIdempotencyGateInTx(executor, scopeB)).resolves.toBeNull()

        const lockParams = executor.query.mock.calls.find(([sql]) => String(sql).includes('pg_advisory_xact_lock'))?.[1]
        expect(lockParams).toEqual([expect.stringContaining(`:${WORKSPACE_A}:`)])
        const lookup = executor.query.mock.calls.find(
            ([sql, params]) => String(sql).includes('obj_economy_idempotency') && (params as unknown[])?.[2] === WORKSPACE_B
        )
        expect(lookup?.[0]).toContain('workspace_id IS NOT DISTINCT FROM $3')
        expect(lookup?.[1]).toEqual([APPLICATION_ID, USER_ID, WORKSPACE_B, scopeA.keyHash])
    })

    it('fails closed when a losing insert belongs to another workspace', async () => {
        const { executor } = createMockDbExecutor()
        const scopeA = buildScope(WORKSPACE_A)
        const scopeB = buildScope(WORKSPACE_B, scopeA.keyHash)
        executor.query.mockImplementation(async (sql: string) => {
            const statement = String(sql)
            if (statement.includes('INSERT INTO')) return []
            if (statement.includes('obj_economy_idempotency')) return []
            return []
        })

        await expect(saveIdempotentResponseInTx(executor as DbExecutor, scopeB, { workspace: 'B' })).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_IDEMPOTENCY_CONFLICT' }
        })
        const insertParams = executor.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO'))?.[1]
        expect(insertParams).toEqual(expect.arrayContaining([APPLICATION_ID, USER_ID, WORKSPACE_B, scopeA.keyHash]))
    })

    it('throws a rollback-carrying replay error when the scoped insert loses the race', async () => {
        const { executor } = createMockDbExecutor()
        const scope = buildScope(WORKSPACE_A)
        const stored = storedResponse(scope)
        executor.query.mockImplementation(async (sql: string) => {
            const statement = String(sql)
            if (statement.includes('INSERT INTO')) return []
            if (statement.includes('obj_economy_idempotency')) return [stored]
            return []
        })

        await expect(saveIdempotentResponseInTx(executor as DbExecutor, scope, { workspace: 'loser' })).rejects.toMatchObject({
            name: 'EconomyIdempotencyReplayError',
            replay: {
                statusCode: stored.statusCode,
                response: stored.response
            }
        })
    })

    it('writes a 24-hour unscoped alias whose fingerprint makes old servers fail closed', async () => {
        const { executor } = createMockDbExecutor()
        const legacyKeyHash = hashLegacyEconomyIdempotencyKey(IDEMPOTENCY_KEY)
        const legacyFingerprint = fingerprintLegacyEconomyTradeBody('sell', TRADE_BODY)
        const scope: EconomyIdempotencyScope = {
            ...buildScope(WORKSPACE_A),
            legacyKeyHash,
            legacyFingerprint
        }
        executor.query.mockImplementation(async (sql: string) => {
            if (String(sql).includes('INSERT INTO')) return [{ id: '019a0000-0000-7000-8000-0000000000e2' }]
            return []
        })
        const startedAt = Date.now()

        await saveIdempotentResponseInTx(executor as DbExecutor, scope, { walletBalance: 995 })

        const inserts = executor.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO'))
        expect(inserts).toHaveLength(2)
        const primaryParams = inserts[0]?.[1] as unknown[]
        const aliasParams = inserts[1]?.[1] as unknown[]
        expect(primaryParams[2]).toBe(WORKSPACE_A)
        expect(primaryParams[3]).toBe(scope.keyHash)
        expect(primaryParams[4]).toBe(scope.fingerprint)
        expect(aliasParams[2]).toBe(WORKSPACE_A)
        expect(aliasParams[3]).toBe(legacyKeyHash)
        expect(aliasParams[4]).not.toBe(legacyFingerprint)
        expect(aliasParams[4]).toBe(scope.fingerprint)
        expect(aliasParams[7]).toBe(primaryParams[7])

        const expiresAt = Date.parse(String(aliasParams[7]))
        expect(expiresAt).toBeGreaterThan(startedAt + 23 * 60 * 60 * 1000)
        expect(expiresAt).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000)
    })

    it('fails closed when the alias row cannot be saved after the primary row', async () => {
        const { executor } = createMockDbExecutor()
        const scope: EconomyIdempotencyScope = {
            ...buildScope(WORKSPACE_A),
            legacyKeyHash: hashLegacyEconomyIdempotencyKey(IDEMPOTENCY_KEY),
            legacyFingerprint: fingerprintLegacyEconomyTradeBody('sell', TRADE_BODY)
        }
        let insertCount = 0
        executor.query.mockImplementation(async (sql: string) => {
            if (!String(sql).includes('INSERT INTO')) return []
            insertCount += 1
            return insertCount === 1 ? [{ id: '019a0000-0000-7000-8000-0000000000e3' }] : []
        })

        await expect(saveIdempotentResponseInTx(executor as DbExecutor, scope, { walletBalance: 995 })).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_IDEMPOTENCY_CONFLICT' }
        })
        expect(insertCount).toBe(2)
    })

    it('replays a live pre-workspace record under its original application, user, and workspace scope', async () => {
        const { executor } = createMockDbExecutor()
        const legacyKeyHash = hashLegacyEconomyIdempotencyKey(IDEMPOTENCY_KEY)
        const legacyFingerprint = fingerprintLegacyEconomyTradeBody('sell', TRADE_BODY)
        const scope: EconomyIdempotencyScope = {
            ...buildScope(WORKSPACE_A),
            legacyKeyHash,
            legacyFingerprint
        }
        const legacyResponse = {
            ...storedResponse(scope),
            workspaceId: WORKSPACE_A,
            bodyFingerprint: legacyFingerprint
        }
        executor.query.mockImplementation(async (sql: string, params?: unknown[]) => {
            const statement = String(sql)
            if (statement.includes('pg_advisory_xact_lock')) return []
            if (statement.includes('obj_economy_idempotency') && params?.[3] === scope.keyHash) return []
            if (statement.includes('obj_economy_idempotency') && params?.[2] === legacyKeyHash) {
                return [legacyResponse]
            }
            return []
        })

        await expect(runIdempotencyGateInTx(executor, scope)).resolves.toMatchObject({
            bodyFingerprint: legacyFingerprint,
            response: legacyResponse.response
        })

        const lockKeys = executor.query.mock.calls
            .filter(([sql]) => String(sql).includes('pg_advisory_xact_lock'))
            .map(([, params]) => (params as unknown[])?.[0])
        expect(lockKeys).toEqual([
            `economy-idem:${APPLICATION_ID}:${USER_ID}:${legacyKeyHash}`,
            expect.stringContaining(`:${WORKSPACE_A}:`)
        ])
        const legacyLookup = executor.query.mock.calls.find(
            ([sql, params]) => String(sql).includes('obj_economy_idempotency') && (params as unknown[])?.[2] === legacyKeyHash
        )
        expect(legacyLookup?.[0]).not.toContain('workspace_id IS NOT DISTINCT FROM')
        expect(legacyLookup?.[1]).toEqual([APPLICATION_ID, USER_ID, legacyKeyHash])
    })

    it('rejects a live alias from another workspace before any trade mutation', async () => {
        const { executor } = createMockDbExecutor()
        const legacyKeyHash = hashLegacyEconomyIdempotencyKey(IDEMPOTENCY_KEY)
        const legacyFingerprint = fingerprintLegacyEconomyTradeBody('sell', TRADE_BODY)
        const scope: EconomyIdempotencyScope = {
            ...buildScope(WORKSPACE_B),
            legacyKeyHash,
            legacyFingerprint
        }
        executor.query.mockImplementation(async (sql: string, params?: unknown[]) => {
            const statement = String(sql)
            if (statement.includes('pg_advisory_xact_lock')) return []
            if (statement.includes('obj_economy_idempotency') && params?.[3] === scope.keyHash) return []
            if (statement.includes('obj_economy_idempotency') && params?.[2] === legacyKeyHash) {
                return [{ ...storedResponse(scope), workspaceId: WORKSPACE_A, bodyFingerprint: legacyFingerprint }]
            }
            return []
        })

        await expect(runIdempotencyGateInTx(executor, scope)).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_IDEMPOTENCY_CONFLICT' }
        })
        const legacyLookup = executor.query.mock.calls.find(
            ([sql, params]) => String(sql).includes('obj_economy_idempotency') && (params as unknown[])?.[2] === legacyKeyHash
        )
        expect(legacyLookup?.[1]).toEqual([APPLICATION_ID, USER_ID, legacyKeyHash])
        expect(executor.query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO'))).toBe(false)
    })

    it('rejects a pre-workspace idempotency key reused with a different payload', async () => {
        const { executor } = createMockDbExecutor()
        const legacyKeyHash = hashLegacyEconomyIdempotencyKey(IDEMPOTENCY_KEY)
        const legacyFingerprint = fingerprintLegacyEconomyTradeBody('sell', { ...TRADE_BODY, quantity: 3 })
        const scope: EconomyIdempotencyScope = {
            ...buildScope(WORKSPACE_A),
            legacyKeyHash,
            legacyFingerprint: fingerprintLegacyEconomyTradeBody('sell', TRADE_BODY)
        }
        executor.query.mockImplementation(async (sql: string, params?: unknown[]) => {
            const statement = String(sql)
            if (statement.includes('pg_advisory_xact_lock')) return []
            if (statement.includes('obj_economy_idempotency') && params?.[2] === legacyKeyHash) {
                return [{ ...storedResponse(scope), bodyFingerprint: legacyFingerprint }]
            }
            return []
        })

        await expect(runIdempotencyGateInTx(executor, scope)).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_IDEMPOTENCY_CONFLICT' }
        })
    })
})
