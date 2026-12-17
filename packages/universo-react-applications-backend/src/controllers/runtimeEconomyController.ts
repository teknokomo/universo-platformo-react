import type { Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import { economyMineRequestSchema, economyTradeRequestSchema } from '@universo-react/types'
import {
    createQueryHelper,
    ensureRuntimePermission,
    resolveRuntimeSchema,
    UpdateFailure,
    type RuntimeSchemaContext
} from '../shared/runtimeHelpers'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { dispatchRuntimeLifecycleAfterCommit } from '../services/runtimeLifecycleDispatch'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { hasCompletedMmoommStartSelection } from '../services/runtimeMmoommOnboardingState'
import {
    createRuntimeEconomyService,
    fingerprintEconomyTradeBody,
    fingerprintLegacyEconomyTradeBody,
    hashEconomyIdempotencyKey,
    hashLegacyEconomyIdempotencyKey,
    parseEconomyIdempotencyKey,
    purgeEconomyIdempotencyFailSoft,
    type EconomyTradeKind
} from '../services/runtimeEconomyService'
import { resolveRuntimeEconomyPolicy, resolveRuntimeEconomyPolicySelection } from '../services/runtimeEconomyPolicySelection'

/**
 * Runtime economy controller (MMOOMM plan B6), extended with the mining routes
 * (mining plan B4, TZ DOC-2026-006 §8).
 *
 * - summary: runtime read convention (no content permission) — the payload is
 *   server-scoped to `ctx.userId` through ownerOnly filters.
 * - sell/buy: `editContent` permission (posting precedent), strict body schema,
 *   server-injected prices/balances, `Idempotency-Key` replay protection.
 * - mining/state: auth-only read (belt snapshot + constants), member-only via
 *   `resolveRuntimeSchema`.
 * - mining/fire: `editContent` permission, TZ §8.2 400/422 split, strict body
 *   schema, server-authoritative amounts, optional `Idempotency-Key`.
 */
const FORBIDDEN_TRADE_BODY_KEYS: ReadonlySet<string> = new Set(['ownerkey', 'walletid', 'balance', 'price', 'status'])
// Mining TZ §8.2 row MINING_INVALID_PAYLOAD: any server-owned economic field in
// the fire body is rejected (never ignored) — 422 before any economy DB work.
const FORBIDDEN_MINING_BODY_KEYS: ReadonlySet<string> = new Set([
    'quantity',
    'mass',
    'masskg',
    'yield',
    'price',
    'unitprice',
    'totalprice',
    'remaining',
    'remainingquantitykg',
    'cargo',
    'walletid',
    'balance',
    'status'
])

const hasForbiddenBodyKey = (body: unknown, forbidden: ReadonlySet<string>): boolean => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false
    return Object.keys(body).some((key) => forbidden.has(key.trim().toLowerCase()))
}

const mapUpdateFailure = (res: Response, error: unknown): boolean => {
    if (error instanceof UpdateFailure) {
        res.status(error.statusCode).json(error.body)
        return true
    }
    return false
}

/**
 * Non-contract failures stay opaque: the stable D9 codes carry all user-facing
 * meaning, so internal error messages never reach the client (ids only are
 * logged server-side).
 */
const respondUnexpectedFailure = (res: Response, error: unknown): void => {
    // Thermos logging rule: never persist raw internal error text — it can
    // embed SQL fragments or user-supplied values. The error class name plus
    // the opaque response is the observable surface.
    console.error('[runtimeEconomy] unexpected failure', {
        name: error instanceof Error ? error.name : 'UnknownError'
    })
    res.status(500).json({ error: 'Internal server error', code: 'ECONOMY_POSTING_FAILED' })
}

export function createRuntimeEconomyController(getDbExecutor: () => DbExecutor) {
    const query = createQueryHelper(getDbExecutor)
    const createServiceForRequest = async (req: Request, ctx: RuntimeSchemaContext, includePilotSkillEffectsPolicy = false) => {
        const registry = req.app.locals.productRuntimeAdapterRegistry as ProductRuntimeAdapterRegistry | undefined
        const policySelection = includePilotSkillEffectsPolicy
            ? await resolveRuntimeEconomyPolicySelection(ctx.manager, ctx.schemaName, registry)
            : { economyPolicy: await resolveRuntimeEconomyPolicy(ctx.manager, ctx.schemaName, registry) }
        return createRuntimeEconomyService({
            getDbExecutor,
            query,
            economyPolicy: policySelection.economyPolicy,
            shouldBootstrapStarterGrant: async (executor, currentCtx) => {
                const onboardingStore = createMmoommDomainStore({
                    executor,
                    schemaName: currentCtx.schemaName,
                    workspaceId: currentCtx.currentWorkspaceId,
                    workspacesEnabled: currentCtx.workspacesEnabled,
                    actorId: currentCtx.userId
                })
                const profile = await onboardingStore.findByField('MmoommPlayerProfile', 'OwnerUserId', currentCtx.userId, false)
                return hasCompletedMmoommStartSelection(profile, currentCtx.userId)
            },
            ...(policySelection.pilotSkillEffectsPolicy ? { pilotSkillEffectsPolicy: policySelection.pilotSkillEffectsPolicy } : {})
        })
    }

    const getSummary = async (req: Request, res: Response) => {
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return
        if (!ctx.userId) return res.status(401).json({ error: 'Current user is required' })

        try {
            const service = await createServiceForRequest(req, ctx)
            const { summary, afterLifecycleRequests } = await service.getEconomySummary(ctx, applicationId)
            // AfterCreate/afterPost hooks run after the commit boundary, mirroring
            // the runtime create handler (`create.ts` dispatch pattern).
            for (const request of afterLifecycleRequests) dispatchRuntimeLifecycleAfterCommit(ctx.manager, request)
            return res.json(summary)
        } catch (error) {
            if (mapUpdateFailure(res, error)) return
            respondUnexpectedFailure(res, error)
        }
    }

    const createTradeHandler = (kind: Exclude<EconomyTradeKind, 'mine'>) => async (req: Request, res: Response) => {
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return
        if (!ctx.userId) return res.status(401).json({ error: 'Current user is required' })
        if (!ensureRuntimePermission(res, ctx, 'editContent')) return

        // TZ FR-023: any client-supplied server-owned economic field is rejected
        // 422 before any economy DB work (D9 maps INVALID_QUANTITY to 422).
        if (hasForbiddenBodyKey(req.body, FORBIDDEN_TRADE_BODY_KEYS)) {
            return res.status(422).json({ error: 'Trade payload contains server-owned fields', code: 'ECONOMY_INVALID_QUANTITY' })
        }

        const parsedBody = economyTradeRequestSchema.safeParse(req.body ?? {})
        if (!parsedBody.success) {
            return res.status(400).json({ error: 'Invalid trade payload', details: parsedBody.error.flatten() })
        }

        // TZ §6.2: absent Idempotency-Key → no replay protection (still allowed);
        // a malformed key → 400 before any economy DB work.
        const parsedKey = parseEconomyIdempotencyKey(req.header('Idempotency-Key'))
        if (parsedKey.kind === 'malformed') {
            return res.status(400).json({ error: 'Invalid Idempotency-Key header format', code: 'ECONOMY_IDEMPOTENCY_KEY_INVALID' })
        }
        const idempotency =
            parsedKey.kind === 'ok'
                ? {
                      applicationId,
                      userId: ctx.userId,
                      workspaceId: ctx.currentWorkspaceId,
                      keyHash: hashEconomyIdempotencyKey(parsedKey.key, ctx.currentWorkspaceId),
                      legacyKeyHash: hashLegacyEconomyIdempotencyKey(parsedKey.key),
                      // Fingerprint is computed over the workspace + trade kind +
                      // the VALIDATED body so semantically equal payloads (different
                      // key order) replay instead of conflicting, while a key reused
                      // across workspaces or /sell and /buy never crosses scope.
                      fingerprint: fingerprintEconomyTradeBody(kind, parsedBody.data, ctx.currentWorkspaceId),
                      legacyFingerprint: fingerprintLegacyEconomyTradeBody(kind, parsedBody.data)
                  }
                : undefined

        try {
            const service = await createServiceForRequest(req, ctx)
            if (idempotency) await purgeEconomyIdempotencyFailSoft(ctx.manager)
            const outcome = await service.executeTrade(ctx, applicationId, kind, parsedBody.data, idempotency)
            if (outcome.kind === 'replayed') {
                return res.status(outcome.status).json(outcome.body)
            }
            for (const request of outcome.afterLifecycleRequests) dispatchRuntimeLifecycleAfterCommit(ctx.manager, request)
            return res.status(outcome.status).json(outcome.body)
        } catch (error) {
            if (mapUpdateFailure(res, error)) return
            respondUnexpectedFailure(res, error)
        }
    }

    const getMiningState = async (req: Request, res: Response) => {
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return
        if (!ctx.userId) return res.status(401).json({ error: 'Current user is required' })

        try {
            // Belt snapshot + constants (TZ §8.1): member-only read, no
            // `editContent` required, remainders rounded to 0.1 kg server-side.
            const service = await createServiceForRequest(req, ctx)
            const state = await service.getMiningState(ctx)
            return res.json(state)
        } catch (error) {
            if (mapUpdateFailure(res, error)) return
            respondUnexpectedFailure(res, error)
        }
    }

    const fireMining = async (req: Request, res: Response) => {
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return
        if (!ctx.userId) return res.status(401).json({ error: 'Current user is required' })
        if (!ensureRuntimePermission(res, ctx, 'editContent')) return

        // TZ §8.2 400/422 split (D5): a missing/invalid asteroidCode is row 1
        // (400 MINING_INVALID_TARGET); server-owned/forbidden fields and unknown
        // keys are MINING_INVALID_PAYLOAD (422) — never ignored. safeParse keeps
        // ZodError from escaping as an unmapped 500 (trade uses a codeless 400
        // here; mining maps it deliberately per the documented codes).
        const rawAsteroidCode = typeof req.body?.asteroidCode === 'string' ? req.body.asteroidCode.trim() : ''
        // TZ §8.2 row 1 covers an INVALID code too: an overlong value is a bad
        // target (400 MINING_INVALID_TARGET), not a payload-shape error — the
        // schema's max(64) would otherwise surface it as 422 (CodeRabbit,
        // PR #934).
        if (!rawAsteroidCode || rawAsteroidCode.length > 64) {
            return res.status(400).json({ error: 'Choose an asteroid', code: 'MINING_INVALID_TARGET' })
        }
        if (hasForbiddenBodyKey(req.body, FORBIDDEN_MINING_BODY_KEYS)) {
            return res.status(422).json({ error: 'Invalid mining payload', code: 'MINING_INVALID_PAYLOAD' })
        }
        const parsedBody = economyMineRequestSchema.safeParse(req.body ?? {})
        if (!parsedBody.success) {
            return res.status(422).json({ error: 'Invalid mining payload', code: 'MINING_INVALID_PAYLOAD' })
        }

        // TZ §8.3: absent Idempotency-Key → no replay protection (allowed, the
        // cooldown + asteroid lock protect the belt); malformed → 400.
        const parsedKey = parseEconomyIdempotencyKey(req.header('Idempotency-Key'))
        if (parsedKey.kind === 'malformed') {
            return res.status(400).json({ error: 'Invalid Idempotency-Key header format', code: 'ECONOMY_IDEMPOTENCY_KEY_INVALID' })
        }
        const idempotency =
            parsedKey.kind === 'ok'
                ? {
                      applicationId,
                      userId: ctx.userId,
                      workspaceId: ctx.currentWorkspaceId,
                      keyHash: hashEconomyIdempotencyKey(parsedKey.key, ctx.currentWorkspaceId),
                      legacyKeyHash: hashLegacyEconomyIdempotencyKey(parsedKey.key),
                      // Fingerprint binds workspace + kind 'mine' + the VALIDATED
                      // body — a key reused in another workspace or with a different
                      // asteroid never crosses scope.
                      fingerprint: fingerprintEconomyTradeBody('mine', parsedBody.data, ctx.currentWorkspaceId),
                      legacyFingerprint: fingerprintLegacyEconomyTradeBody('mine', parsedBody.data)
                  }
                : undefined

        try {
            const service = await createServiceForRequest(req, ctx, true)
            if (idempotency) await purgeEconomyIdempotencyFailSoft(ctx.manager)
            const outcome = await service.executeMiningFire(ctx, applicationId, parsedBody.data, idempotency)
            if (outcome.kind === 'replayed') {
                return res.status(outcome.status).json(outcome.body)
            }
            for (const request of outcome.afterLifecycleRequests) dispatchRuntimeLifecycleAfterCommit(ctx.manager, request)
            return res.status(outcome.status).json(outcome.body)
        } catch (error) {
            if (mapUpdateFailure(res, error)) return
            respondUnexpectedFailure(res, error)
        }
    }

    return {
        getSummary,
        sellTrade: createTradeHandler('sell'),
        buyTrade: createTradeHandler('buy'),
        getMiningState,
        fireMining
    }
}
