import type { DbExecutor } from '@universo-react/utils'
import { acquireAdvisoryXactLock, withTransactionSavepoint } from '@universo-react/utils/database'
import {
    economyMineResponseSchema,
    economyMiningStateSchema,
    economySummarySchema,
    economyTradeResponseSchema,
    type EconomyMineRequest,
    type EconomyMineResponse,
    type EconomyMiningState,
    type EconomySummary,
    type EconomyTradeRequest,
    type EconomyTradeResponse
} from '@universo-react/types'
import { describeFlightContext } from './runtimeFlightRoomBridge'
import {
    IDENTIFIER_REGEX,
    RUNTIME_WRITABLE_TYPES,
    quoteIdentifier,
    UpdateFailure,
    type RuntimeSchemaContext
} from '../shared/runtimeHelpers'
import { findRuntimeAttrByFieldKey, resolveRuntimeRecordOwnerColumnName } from './runtimeRowSupport/objectMetadata'
import { RuntimeLedgerService } from './runtimeLedgersService'
import { lockRuntimeMmoommInventory } from './runtimeMmoommInventoryLedger'
import { RuntimePostingMovementService } from './runtimePostingMovements'
import { normalizeRuntimeRecordBehavior, RuntimeRecordCommandService } from './runtimeRecordBehavior'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import type { RuntimeLifecycleDispatchRequest } from './runtimeLifecycleDispatch'
import {
    EconomyIdempotencyReplayError,
    runIdempotencyGateInTx,
    saveIdempotentResponseInTx,
    type EconomyIdempotencyScope
} from './runtimeEconomyIdempotency'
import { createRecordStateCommandHandlers } from '../controllers/runtimeRowCommandHandlers/posting'
import type { RuntimeRowCommandHandlerDeps } from '../controllers/runtimeRowCommandHandlers/types'
import {
    buildCreateScalarColumnValues,
    executeCreateRowTransaction,
    validateCreatePendingRow
} from '../controllers/runtimeRowWriteHandlers/create'
import { collectTouchedComponentIds } from '../controllers/runtimeRowSupport/rows'
import {
    buildEconomyActiveCondition,
    buildMarketEntries,
    buildRecentOperations,
    computeCargo,
    computeWalletBalance,
    INVENTORY_LEDGER_CODE,
    loadAsteroidByCodeForUpdate,
    loadAsteroidStateRows,
    lockAndReadLastMiningTimestamp,
    loadFirstStationRow,
    loadNomenclatureRowsByCode,
    logEconomyEvent,
    NOMENCLATURE_ENTITY_CODE,
    OPERATION_ENTITY_CODE,
    readNumberConstant,
    readStringConstant,
    requireAttr,
    resolveAttrValueByCodename,
    resolveEconomyConstants,
    resolveEconomyObjectCollection,
    resolveMiningConfig,
    resolveOperationTypeValueId,
    resolveStationProximity,
    REQUIRED_CONSTANT_CODES,
    STATION_ENTITY_CODE,
    throwEconomyFailure,
    throwEconomyPolicyFailure,
    type AsteroidRuntimeRow,
    WALLET_ENTITY_CODE,
    WALLET_LEDGER_CODE,
    type EconomyCollection,
    type EconomyResolvedConfig,
    type EconomyTradeKind
} from './runtimeEconomySupport'
import {
    isProductRuntimeEconomyPolicySuccess,
    type ProductRuntimeEconomyPolicy,
    unwrapProductRuntimeEconomyPolicyResult
} from '../realtime/productRuntimeAdapterTypes'
import { loadRuntimeMmoommPilotSkillEffects } from './runtimeMmoommPilotSkillEffects'

/**
 * Runtime economy service (MMOOMM plan B4/B4a/B5, decisions D5/D6/D7/D11),
 * extended with the mining belt flows (mining plan B3, TZ DOC-2026-006).
 * Pure resolution/reading helpers live in `runtimeEconomySupport.ts`; the
 * idempotency codecs/gate/save live in `runtimeEconomyIdempotency.ts` (B0
 * mechanical extraction); this module owns the transactional flows.
 *
 * Ledger movements are NOT composed here: Operation rows are posted through the
 * shared `runRecordStateCommandCore` (D5) so the authored
 * `MmoommEconomyPostingModule.beforePost` lifecycle module produces the
 * WalletLedger/InventoryLedger facts exactly as the HTTP posting shell does.
 *
 * Lifecycle note for module authors: `runRecordStateCommandCore` passes the raw
 * SQL row into `payload.previousRow` — keys are the physical column names
 * (`cmp_<fieldId>` per `_app_components.column_name`) plus system columns
 * (`id`, `_upl_*`, `_app_*`). Codename-keyed rows (`payload.previousRow?.learner`
 * style) are only produced by the module Record API
 * (`RuntimeModulesService.getRecordById` → `buildModuleRecordPayload`).
 */

const STARTER_GRANT_TYPE_CODE = 'StarterGrant'
const WALLET_ACTIVE_STATUS_CODE = 'Active'
const POLICY_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
    ECONOMY_NOT_AT_STATION: 'Trading requires being docked at a station',
    ECONOMY_UNKNOWN_NOMENCLATURE: 'Nomenclature is not available',
    ECONOMY_INVALID_QUANTITY: 'Trade quantity must be greater than zero',
    ECONOMY_INSUFFICIENT_CARGO: 'Not enough cargo to sell',
    ECONOMY_INSUFFICIENT_FUNDS: 'Not enough funds to buy',
    ECONOMY_CAPACITY_EXCEEDED: 'Cargo capacity would be exceeded',
    ECONOMY_MARKET_DISABLED: 'The station market is disabled',
    MINING_TARGET_NOT_FOUND: 'Asteroid is not available',
    MINING_NO_FLIGHT_SESSION: 'Mining requires an active flight session',
    MINING_OUT_OF_RANGE: 'Asteroid is out of range',
    MINING_DEPLETED: 'Asteroid is depleted',
    MINING_COOLDOWN: 'Laser is recharging',
    MINING_POSTING_FAILED: 'Mining could not be completed'
}

const throwPolicyFailure = (code: string): never =>
    throwEconomyPolicyFailure(code, POLICY_FAILURE_MESSAGES[code] ?? 'Product policy rejected the request')

const toPolicyAsteroid = (asteroid: AsteroidRuntimeRow) => ({
    code: asteroid.code,
    name: asteroid.name,
    resourceCode: asteroid.resourceCode,
    position: asteroid.position,
    scale: asteroid.scale,
    totalQuantityKg: asteroid.totalQuantityKg,
    remainingQuantityKg: asteroid.remainingQuantityKg,
    status: asteroid.status,
    visualVariant: asteroid.visualVariant,
    chunkMinKg: asteroid.chunkMinKg,
    chunkMaxKg: asteroid.chunkMaxKg
})

export { type EconomyTradeKind } from './runtimeEconomySupport'

// Trade response shape (TZ §8.2) lives in @universo-react/types so the backend
// gate and the client API surface validate against ONE shared contract.
export { economyTradeResponseSchema, type EconomyTradeResponse }

// Idempotency machinery lives in `runtimeEconomyIdempotency.ts` (B0); these
// re-exports keep the controller/test import surface stable.
export {
    fingerprintEconomyTradeBody,
    fingerprintLegacyEconomyTradeBody,
    hashEconomyIdempotencyKey,
    hashLegacyEconomyIdempotencyKey,
    parseEconomyIdempotencyKey,
    purgeEconomyIdempotencyFailSoft,
    type EconomyIdempotencyScope
} from './runtimeEconomyIdempotency'

export type EconomyTradeOutcome =
    | { kind: 'executed'; status: number; body: EconomyTradeResponse; afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] }
    | { kind: 'replayed'; status: number; body: unknown }

export type EconomyMineOutcome =
    | { kind: 'executed'; status: number; body: EconomyMineResponse; afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] }
    | { kind: 'replayed'; status: number; body: unknown }

export type EconomySummaryResult = {
    summary: EconomySummary
    afterLifecycleRequests: RuntimeLifecycleDispatchRequest[]
}

/**
 * NFR §13 observability counters (mining TZ §12: "счётчики успешных/
 * отклонённых") — in-memory process counters; structured logs carry the ids.
 */
export const miningMetrics = { firesSucceeded: 0, firesDeclined: 0 }

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export type RuntimeEconomyServiceDeps = {
    getDbExecutor: () => DbExecutor
    query: <TRow = unknown>(req: import('express').Request, sql: string, parameters?: unknown[]) => Promise<TRow[]>
    economyPolicy: ProductRuntimeEconomyPolicy
    shouldBootstrapStarterGrant?: (executor: DbExecutor, ctx: RuntimeSchemaContext) => Promise<boolean>
    pilotSkillEffectsPolicy?: {
        calculateMmoommPilotSkillEffects: (input: { state: unknown; catalog: unknown }) => unknown
    }
}

export function createRuntimeEconomyService({
    getDbExecutor,
    query,
    economyPolicy,
    shouldBootstrapStarterGrant,
    pilotSkillEffectsPolicy
}: RuntimeEconomyServiceDeps) {
    const ledgerService = new RuntimeLedgerService()
    const recordCommandService = new RuntimeRecordCommandService()
    const postingMovementService = new RuntimePostingMovementService()
    // The record-state posting core is shared with the HTTP shell (D5): posting
    // from the economy service must fire the authored posting module identically.
    const handlerDeps: RuntimeRowCommandHandlerDeps = { getDbExecutor, query, recordCommandService, postingMovementService }
    const { runRecordStateCommandCore } = createRecordStateCommandHandlers(handlerDeps)

    const resolveLedgerIdByCodename = async (executor: DbExecutor, ctx: RuntimeSchemaContext, ledgerCodename: string): Promise<string> => {
        const ledgers = await ledgerService.listLedgers({ executor, schemaName: ctx.schemaName })
        const ledger = ledgers.find((item) => item.codename.trim().toLowerCase() === ledgerCodename.toLowerCase())
        if (!ledger) throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Economy ledger ${ledgerCodename} is not configured`)
        return ledger.id
    }

    const resolveEconomyConfig = async (executor: DbExecutor, ctx: RuntimeSchemaContext): Promise<EconomyResolvedConfig> => {
        const constants = await resolveEconomyConstants(executor, ctx)
        for (const requiredCode of REQUIRED_CONSTANT_CODES) {
            if (!constants.has(requiredCode)) {
                throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Economy constant ${requiredCode} is not configured`)
            }
        }

        const [nomenclature, wallet, operation, station] = await Promise.all([
            resolveEconomyObjectCollection(executor, ctx.schemaIdent, NOMENCLATURE_ENTITY_CODE),
            resolveEconomyObjectCollection(executor, ctx.schemaIdent, WALLET_ENTITY_CODE),
            resolveEconomyObjectCollection(executor, ctx.schemaIdent, OPERATION_ENTITY_CODE),
            resolveEconomyObjectCollection(executor, ctx.schemaIdent, STATION_ENTITY_CODE)
        ])

        const [walletLedgerId, inventoryLedgerId] = await Promise.all([
            resolveLedgerIdByCodename(executor, ctx, WALLET_LEDGER_CODE),
            resolveLedgerIdByCodename(executor, ctx, INVENTORY_LEDGER_CODE)
        ])

        const priceByConstant = new Map([
            ['OrePricePerKg', readNumberConstant(constants, 'OrePricePerKg')],
            ['FuelPricePerLiter', readNumberConstant(constants, 'FuelPricePerLiter')]
        ])
        return {
            currencyCode: readStringConstant(constants, 'CurrencyCode'),
            startingBalance: readNumberConstant(constants, 'StartingBalance'),
            startingOreKg: readNumberConstant(constants, 'StartingOreKg'),
            marketRadiusMeters: readNumberConstant(constants, 'MarketRadiusMeters'),
            maxCargoMassKg: readNumberConstant(constants, 'MaxCargoMassKg'),
            priceByConstant,
            nomenclature,
            wallet,
            operation,
            station,
            walletLedgerId,
            inventoryLedgerId
        }
    }

    const createEconomyRow = async (
        executor: DbExecutor,
        ctx: RuntimeSchemaContext,
        applicationId: string,
        collection: EconomyCollection,
        data: Record<string, unknown>
    ): Promise<{ rowId: string; afterCreateLifecycleRequest: RuntimeLifecycleDispatchRequest }> => {
        const runtimeRowCondition = buildEconomyActiveCondition(ctx, collection)
        const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(collection.table_name)}`
        // The economy service is the trusted writer of server-owned economy
        // fields (Quantity/UnitPrice/TotalPrice are flagged server-owned so the
        // generic rows API cannot supply caller-chosen amounts): unlike the
        // generic rows API, this trusted flow writes exactly the fields it
        // names in `data`, including server-owned ones.
        const safeAttrs = collection.attrs.filter(
            (attr) => IDENTIFIER_REGEX.test(attr.column_name) && RUNTIME_WRITABLE_TYPES.has(attr.data_type) && attr.data_type !== 'TABLE'
        )
        const scalarResult = await buildCreateScalarColumnValues({
            manager: executor,
            schemaIdent: ctx.schemaIdent,
            data,
            safeAttrs
        })
        if (scalarResult.kind === 'failure') throw new UpdateFailure(scalarResult.statusCode, scalarResult.body)
        const pendingResult = await validateCreatePendingRow({
            ctx,
            objectCollection: collection,
            attrs: collection.attrs,
            safeAttrs,
            columnValues: scalarResult.columnValues
        })
        if (pendingResult.kind === 'failure') throw new UpdateFailure(pendingResult.statusCode, pendingResult.body)

        const recordBehavior = normalizeRuntimeRecordBehavior(collection.config)
        const result = await executeCreateRowTransaction({
            executor,
            ctx,
            applicationId,
            objectCollection: collection,
            attrs: collection.attrs,
            data,
            runtimeRowCondition,
            dataTableIdent,
            columnValues: pendingResult.columnValues,
            touchedComponentIds: collectTouchedComponentIds(collection.attrs, data),
            recordBehavior,
            tableDataEntries: [],
            recordCommandService
        })
        return { rowId: result.parentId, afterCreateLifecycleRequest: result.afterCreateLifecycleRequest }
    }

    const postOperationRow = async (
        executor: DbExecutor,
        ctx: RuntimeSchemaContext,
        applicationId: string,
        economy: EconomyResolvedConfig,
        rowId: string
    ): Promise<RuntimeLifecycleDispatchRequest | null> => {
        let coreResult: Awaited<ReturnType<typeof runRecordStateCommandCore>>
        try {
            coreResult = await runRecordStateCommandCore({
                ctx,
                applicationId,
                objectCollection: economy.operation,
                attrs: economy.operation.attrs,
                rowId,
                command: 'post'
            })
        } catch (error) {
            if (error instanceof UpdateFailure) throw error
            // Non-mapped posting failures must never leak SQL/internals (TZ §11).
            throw new UpdateFailure(500, { error: 'Economy posting failed', code: 'ECONOMY_POSTING_FAILED' })
        }
        return coreResult.afterLifecycleRequest
    }

    const ensureWalletForUserInTx = async (
        executor: DbExecutor,
        ctx: RuntimeSchemaContext,
        applicationId: string,
        walletCollection: EconomyCollection,
        currencyCode: string,
        afterLifecycleRequests: RuntimeLifecycleDispatchRequest[]
    ): Promise<{ walletId: string; created: boolean }> => {
        const ownerColumnName = resolveRuntimeRecordOwnerColumnName(walletCollection.attrs, walletCollection.config) ?? '_upl_created_by'
        const currencyAttr = findRuntimeAttrByFieldKey(walletCollection.attrs, 'Currency')
        const currencyColumnValid = currencyAttr && IDENTIFIER_REGEX.test(currencyAttr.column_name)
        const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(walletCollection.table_name)}`

        const currencyClause = currencyColumnValid ? ` AND ${quoteIdentifier(currencyAttr.column_name)} = $2` : ''
        const existingRows = (await executor.query(
            `
      SELECT id
      FROM ${dataTableIdent}
      WHERE ${buildEconomyActiveCondition(ctx, walletCollection)}
        AND ${quoteIdentifier(ownerColumnName)} = $1${currencyClause}
      LIMIT 1
    `,
            currencyClause ? [ctx.userId, currencyCode] : [ctx.userId]
        )) as Array<{ id: string }>

        const existingId = existingRows[0]?.id
        if (existingId) return { walletId: String(existingId), created: false }

        const data: Record<string, unknown> = { OwnerKey: ctx.userId, Currency: currencyCode }
        const statusAttr = findRuntimeAttrByFieldKey(walletCollection.attrs, 'Status')
        if (statusAttr) {
            const statusValue = await resolveAttrValueByCodename(executor, ctx, statusAttr, WALLET_ACTIVE_STATUS_CODE)
            if (statusValue !== undefined) data.Status = statusValue
        }

        const created = await createEconomyRow(executor, ctx, applicationId, walletCollection, data)
        afterLifecycleRequests.push(created.afterCreateLifecycleRequest)
        return { walletId: created.rowId, created: true }
    }

    const ensureStarterGrantInTx = async (
        executor: DbExecutor,
        ctx: RuntimeSchemaContext,
        applicationId: string,
        economy: EconomyResolvedConfig,
        walletId: string,
        afterLifecycleRequests: RuntimeLifecycleDispatchRequest[]
    ): Promise<void> => {
        const grantTypeValueId = await resolveOperationTypeValueId(executor, ctx, economy, STARTER_GRANT_TYPE_CODE)

        // Once-only is defined over ALL rows, including soft-deleted ones, and
        // deliberately ignores the wallet id: a deleteContent holder who removes
        // the grant Operation (or the wallet row) must not be able to re-trigger
        // the grant by escaping the active-row condition.
        const typeAttr = requireAttr(economy.operation, 'OperationType')
        const ownerColumnName = resolveRuntimeRecordOwnerColumnName(economy.operation.attrs, economy.operation.config) ?? '_upl_created_by'
        const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(economy.operation.table_name)}`
        const grantRows = (await executor.query(
            `
      SELECT id
      FROM ${dataTableIdent}
      WHERE ${quoteIdentifier(ownerColumnName)} = $1
        AND ${quoteIdentifier(typeAttr.column_name)} = $2
      LIMIT 1
    `,
            [ctx.userId, grantTypeValueId]
        )) as Array<{ id: string }>
        if (grantRows[0]?.id) return

        const starterNomenclatureCode = economyPolicy.defaultMiningResourceCode
        const oreRows = await loadNomenclatureRowsByCode(executor, ctx, economy, [starterNomenclatureCode])
        const oreRow = oreRows[0]
        if (!oreRow) {
            throwEconomyFailure('ECONOMY_UNKNOWN_NOMENCLATURE', `Nomenclature ${starterNomenclatureCode} is not configured`)
        }

        const stationRows = (await executor.query(
            `
      SELECT id
      FROM ${ctx.schemaIdent}.${quoteIdentifier(economy.station.table_name)}
      WHERE ${buildEconomyActiveCondition(ctx, economy.station)}
      ORDER BY _upl_created_at ASC NULLS LAST, id ASC
      LIMIT 1
    `,
            []
        )) as Array<{ id: string }>
        const stationId = stationRows[0]?.id
        if (!stationId) throwEconomyFailure('ECONOMY_MARKET_DISABLED', 'No flight station is available for the starter grant')

        // Operation entity validation requires Station/Nomenclature REFs — the
        // grant posts Quantity=StartingOreKg, UnitPrice=0 and TotalPrice=
        // StartingBalance (server-resolved constants); the posting module
        // composes the actual ledger movements from those row fields.
        // TZ §10.3: new rows carry the server-stamped `OperationKind` so the
        // posting module classifies by kind, not by the UnitPrice heuristic.
        const grant = await createEconomyRow(executor, ctx, applicationId, economy.operation, {
            OperationType: grantTypeValueId,
            OperationKind: STARTER_GRANT_TYPE_CODE,
            Wallet: walletId,
            Station: String(stationId),
            Nomenclature: oreRow.id,
            Quantity: economy.startingOreKg,
            UnitPrice: 0,
            TotalPrice: economy.startingBalance,
            OccurredAt: new Date().toISOString()
        })
        afterLifecycleRequests.push(grant.afterCreateLifecycleRequest)
        const posted = await postOperationRow(executor, ctx, applicationId, economy, grant.rowId)
        if (posted) afterLifecycleRequests.push(posted)
        logEconomyEvent('starter grant issued', {
            applicationId,
            operationId: grant.rowId
        })
    }

    const ensureEligibleStarterGrantInTx = async (
        executor: DbExecutor,
        ctx: RuntimeSchemaContext,
        applicationId: string,
        economy: EconomyResolvedConfig,
        walletId: string,
        afterLifecycleRequests: RuntimeLifecycleDispatchRequest[]
    ): Promise<void> => {
        if (!shouldBootstrapStarterGrant || !(await shouldBootstrapStarterGrant(executor, ctx))) return
        await ensureStarterGrantInTx(executor, ctx, applicationId, economy, walletId, afterLifecycleRequests)
    }

    const bootstrapStarterGrant = async (
        executor: DbExecutor,
        ctx: RuntimeSchemaContext,
        applicationId: string,
        economy: EconomyResolvedConfig
    ): Promise<RuntimeLifecycleDispatchRequest[]> => {
        const requests: RuntimeLifecycleDispatchRequest[] = []
        await lockRuntimeMmoommInventory({
            executor,
            applicationId,
            schemaName: ctx.schemaName,
            actorId: ctx.userId,
            workspaceId: ctx.currentWorkspaceId
        })
        // D6: one advisory transaction lock per (application, user, currency)
        // guards the wallet check-then-create AND the once-only StarterGrant check.
        await acquireAdvisoryXactLock(executor, `${applicationId}:${ctx.userId}:${economy.currencyCode}`)
        const wallet = await ensureWalletForUserInTx(executor, ctx, applicationId, economy.wallet, economy.currencyCode, requests)
        await ensureEligibleStarterGrantInTx(executor, ctx, applicationId, economy, wallet.walletId, requests)
        return requests
    }

    /**
     * Plan B4 public wallet ensure: check-then-create under the per-(user,
     * currency) advisory transaction lock (D6). The returned
     * `afterCreateLifecycleRequest` is dispatched post-commit by the caller
     * boundary (`dispatchRuntimeLifecycleAfterCommit`), mirroring `create.ts`.
     * `applicationId` is required because the afterCreate lifecycle dispatch
     * request must carry it.
     */
    const ensureWalletForUser = async (
        ctx: RuntimeSchemaContext,
        applicationId: string,
        currency: string
    ): Promise<{ walletId: string; created: boolean; afterCreateLifecycleRequest: RuntimeLifecycleDispatchRequest | null }> => {
        const walletCollection = await resolveEconomyObjectCollection(ctx.manager, ctx.schemaIdent, WALLET_ENTITY_CODE)
        return withTransactionSavepoint(ctx.manager, async (tx) => {
            await acquireAdvisoryXactLock(tx, `${applicationId}:${ctx.userId}:${currency}`)
            const requests: RuntimeLifecycleDispatchRequest[] = []
            const wallet = await ensureWalletForUserInTx(tx, ctx, applicationId, walletCollection, currency, requests)
            return { walletId: wallet.walletId, created: wallet.created, afterCreateLifecycleRequest: requests[0] ?? null }
        })
    }

    const grantMissionRewardInTransaction = async (params: {
        executor: DbExecutor
        ctx: RuntimeSchemaContext
        applicationId: string
        credits: number
        nowMs: number
    }): Promise<{ operationId: string; afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] }> => {
        const { executor, ctx, applicationId, credits, nowMs } = params
        if (
            !Number.isSafeInteger(credits) ||
            credits < 1 ||
            credits > 1_000_000 ||
            !Number.isSafeInteger(nowMs) ||
            nowMs < 0 ||
            !ctx.userId
        ) {
            throwEconomyFailure('ECONOMY_POSTING_FAILED', 'Mission reward is invalid')
        }

        const economy = await resolveEconomyConfig(executor, ctx)
        await acquireAdvisoryXactLock(executor, `${applicationId}:${ctx.userId}:${economy.currencyCode}`)
        const afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] = []
        const wallet = await ensureWalletForUserInTx(
            executor,
            ctx,
            applicationId,
            economy.wallet,
            economy.currencyCode,
            afterLifecycleRequests
        )
        const operationTypeValueId = await resolveOperationTypeValueId(executor, ctx, economy, 'MissionReward')
        const operation = await createEconomyRow(executor, ctx, applicationId, economy.operation, {
            OperationType: operationTypeValueId,
            OperationKind: 'MissionReward',
            Wallet: wallet.walletId,
            Quantity: 0,
            UnitPrice: 0,
            TotalPrice: credits,
            OccurredAt: new Date(nowMs).toISOString()
        })
        afterLifecycleRequests.push(operation.afterCreateLifecycleRequest)
        const posted = await postOperationRow(executor, ctx, applicationId, economy, operation.rowId)
        if (posted) afterLifecycleRequests.push(posted)
        logEconomyEvent('mission reward posted', { applicationId, operationId: operation.rowId, kind: 'mission' })
        return { operationId: operation.rowId, afterLifecycleRequests }
    }

    const getEconomySummary = async (ctx: RuntimeSchemaContext, applicationId: string): Promise<EconomySummaryResult> => {
        const economy = await resolveEconomyConfig(ctx.manager, ctx)

        // The summary may arrive before first-flight onboarding. Keep the
        // StarterGrant bootstrap idempotent, but release it only after the
        // server-validated start selection has been persisted.
        const afterLifecycleRequests = await withTransactionSavepoint(ctx.manager, (tx) =>
            bootstrapStarterGrant(tx, ctx, applicationId, economy)
        )

        const [balance, cargo, market, operations, proximity] = await Promise.all([
            computeWalletBalance(ledgerService, ctx.manager, ctx, economy),
            computeCargo(ledgerService, ctx.manager, ctx, economy, economyPolicy),
            buildMarketEntries(ctx.manager, ctx, economy, economyPolicy),
            buildRecentOperations(ctx.manager, ctx, economy),
            resolveStationProximity(ctx.manager, ctx, applicationId, economy, economyPolicy)
        ])

        const summary = economySummarySchema.parse({
            wallet: { currency: economy.currencyCode, balance },
            cargo: cargo.entries,
            capacity: { usedKg: cargo.usedKg, maxKg: economy.maxCargoMassKg },
            market,
            operations,
            atStation: proximity.atStation,
            stationName: proximity.stationName
        })
        return { summary, afterLifecycleRequests }
    }

    const executeTrade = async (
        ctx: RuntimeSchemaContext,
        applicationId: string,
        kind: Exclude<EconomyTradeKind, 'mine'>,
        body: EconomyTradeRequest,
        idempotency?: EconomyIdempotencyScope
    ): Promise<EconomyTradeOutcome> => {
        try {
            // ONE transaction for the whole trade (B5) — every failure throws
            // `UpdateFailure` and rolls the savepoint back (no partial facts).
            return await withTransactionSavepoint(ctx.manager, async (tx) => {
                // ① Idempotency gate: scoped lookup + same-key serialization.
                if (idempotency) {
                    const stored = await runIdempotencyGateInTx(tx, idempotency)
                    if (stored) {
                        logEconomyEvent('trade replayed from stored response', {
                            applicationId
                        })
                        return { kind: 'replayed' as const, status: stored.statusCode, body: stored.response }
                    }
                }

                // Inventory writes share this lock with ship operations, remote factories,
                // repairs, organization storage, and structure placement.
                await lockRuntimeMmoommInventory({
                    executor: tx,
                    applicationId,
                    schemaName: ctx.schemaName,
                    actorId: ctx.userId,
                    workspaceId: ctx.currentWorkspaceId
                })

                // ② Resolve economy config + entities.
                const economy = await resolveEconomyConfig(tx, ctx)

                // ③ Proximity: the authoritative ship position comes from the live
                // flight room (never the client); no session or too far → 409.
                const proximity = await resolveStationProximity(tx, ctx, applicationId, economy, economyPolicy)

                // ④ Wallet ensure FIRST — the per-(application, user, currency)
                // advisory lock is held before any balance read (TOCTOU guard).
                const afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] = []
                await acquireAdvisoryXactLock(tx, `${applicationId}:${ctx.userId}:${economy.currencyCode}`)
                const wallet = await ensureWalletForUserInTx(
                    tx,
                    ctx,
                    applicationId,
                    economy.wallet,
                    economy.currencyCode,
                    afterLifecycleRequests
                )

                const nomenclatureRows = await loadNomenclatureRowsByCode(tx, ctx, economy, [body.nomenclatureCode])
                const nomenclatureRow = nomenclatureRows[0]
                const marketResult = economyPolicy.buildMarketEntries(
                    nomenclatureRow ? [{ code: nomenclatureRow.code, name: nomenclatureRow.name, unit: nomenclatureRow.unit }] : [],
                    Object.fromEntries(economy.priceByConstant)
                )
                const marketEntry = marketResult.ok ? marketResult.value[0] ?? null : null

                // ⑥ Once-only StarterGrant BEFORE balance/cargo validation: the grant
                // posts the starting ore synchronously inside this transaction, so a
                // user's very first direct trade (no prior summary GET) can sell the
                // granted starting inventory instead of failing on an empty cargo.
                await ensureEligibleStarterGrantInTx(tx, ctx, applicationId, economy, wallet.walletId, afterLifecycleRequests)

                // ⑦ Balance/cargo validation computed AFTER the grant: all reads
                // observe the grant facts and every committed concurrent trade for
                // this user (advisory lock held since ④).
                const [balance, cargo] = await Promise.all([
                    computeWalletBalance(ledgerService, tx, ctx, economy),
                    computeCargo(ledgerService, tx, ctx, economy, economyPolicy)
                ])
                const decision = economyPolicy.evaluateTrade({
                    kind,
                    request: body,
                    nomenclature: nomenclatureRow ? { code: nomenclatureRow.code, massPerUnitKg: nomenclatureRow.massPerUnit } : null,
                    marketEntry: marketEntry
                        ? {
                              nomenclatureCode: marketEntry.nomenclatureCode,
                              side: marketEntry.side,
                              price: marketEntry.price
                          }
                        : null,
                    atStation: proximity.atStation,
                    marketEnabled: proximity.marketEnabled,
                    walletBalance: balance,
                    cargoQuantityByCode: Object.fromEntries(cargo.quantityByCode),
                    cargoUsedKg: cargo.usedKg,
                    maxCargoMassKg: economy.maxCargoMassKg
                })
                const intent = unwrapProductRuntimeEconomyPolicyResult(decision, (code) =>
                    throwEconomyPolicyFailure(
                        code,
                        code === 'ECONOMY_NOT_AT_STATION'
                            ? 'Trading requires being docked at a station'
                            : code === 'ECONOMY_INSUFFICIENT_CARGO'
                            ? 'Not enough cargo to sell'
                            : code === 'ECONOMY_INSUFFICIENT_FUNDS'
                            ? 'Not enough funds to buy'
                            : code === 'ECONOMY_CAPACITY_EXCEEDED'
                            ? 'Cargo capacity would be exceeded'
                            : code === 'ECONOMY_INVALID_QUANTITY'
                            ? 'Trade quantity must be greater than zero'
                            : 'Trade is unavailable'
                    )
                )

                // ⑧ Create the Operation row (prices from the server-side market):
                // UnitPrice = constant-driven per-unit price, TotalPrice = positive
                // monetary magnitude the posting module turns into signed ledger
                // movements (wallet credit/debit, inventory cost).
                const operationTypeValueId = await resolveOperationTypeValueId(tx, ctx, economy, intent.operationTypeCode)
                const created = await createEconomyRow(tx, ctx, applicationId, economy.operation, {
                    OperationType: operationTypeValueId,
                    OperationKind: intent.operationKind,
                    Wallet: wallet.walletId,
                    Station: proximity.stationId,
                    Nomenclature: nomenclatureRow.id,
                    Quantity: intent.quantity,
                    UnitPrice: intent.unitPrice,
                    TotalPrice: intent.totalPrice,
                    OccurredAt: new Date().toISOString()
                })
                afterLifecycleRequests.push(created.afterCreateLifecycleRequest)

                // ⑧ Post through the shared core — movements come from the authored
                // MmoommEconomyPostingModule, never from this service.
                const posted = await postOperationRow(tx, ctx, applicationId, economy, created.rowId)
                if (posted) afterLifecycleRequests.push(posted)

                // ⑨ Fresh summary values for the response (TZ §8.2).
                const tradeResponse = economyTradeResponseSchema.parse({
                    operationId: created.rowId,
                    walletBalance: await computeWalletBalance(ledgerService, tx, ctx, economy),
                    cargo: (await computeCargo(ledgerService, tx, ctx, economy, economyPolicy)).entries
                })

                if (idempotency) {
                    await saveIdempotentResponseInTx(tx, idempotency, tradeResponse)
                }
                logEconomyEvent('trade executed', {
                    applicationId,
                    operationId: created.rowId,
                    kind
                })
                return { kind: 'executed' as const, status: 200, body: tradeResponse, afterLifecycleRequests }
            })
        } catch (error) {
            if (error instanceof EconomyIdempotencyReplayError) {
                logEconomyEvent('trade replayed after scoped-unique race', {
                    applicationId
                })
                return { kind: 'replayed' as const, status: error.replay.statusCode, body: error.replay.response }
            }
            throw error
        }
    }

    // -------------------------------------------------------------------------
    // Mining belt flows (mining plan B3, TZ DOC-2026-006 §8/§9)
    // -------------------------------------------------------------------------

    /**
     * Belt snapshot for the 2 s client poll (TZ §8.1): asteroid rows + mining
     * constants, remainders rounded to 0.1 kg, no cache (five rows; TZ §9.6
     * cache is optional). Read-only — no lifecycle dispatch.
     */
    const getMiningState = async (ctx: RuntimeSchemaContext): Promise<EconomyMiningState> => {
        const mining = await resolveMiningConfig(ctx.manager, ctx)
        const validation = economyPolicy.validateMiningConfig(mining.constants)
        if (!validation.ok) throwPolicyFailure(validation.code)
        const asteroids = await loadAsteroidStateRows(ctx.manager, ctx, mining, economyPolicy)
        return economyMiningStateSchema.parse({
            asteroids,
            constants: {
                miningRadiusMeters: mining.constants.miningRadiusMeters,
                miningCooldownMs: mining.constants.miningCooldownMs,
                chunkMassMinKg: mining.constants.chunkMassMinKg,
                chunkMassMaxKg: mining.constants.chunkMassMaxKg,
                chunkVisualLifetimeMs: mining.constants.chunkVisualLifetimeMs,
                statePollMs: mining.constants.statePollMs
            }
        })
    }

    /**
     * Server-authoritative fire (TZ §9.1 order): member/auth/permission are
     * route-level; this flow checks the flight session, the target, distance,
     * cooldown and capacity, then runs the TZ §9.4 transaction — asteroid
     * `SELECT … FOR UPDATE` + re-check → Operation row (stamped
     * `OperationKind`/`AsteroidCode`) → posting (InventoryLedger-only via the
     * authored module) → remainder/status/LastMinedAt update with `RETURNING`
     * fail-closed. The wallet is ensured (Operation.Wallet is a required REF)
     * but receives no ledger movement from `Mine`.
     */
    const executeMiningFire = async (
        ctx: RuntimeSchemaContext,
        applicationId: string,
        body: EconomyMineRequest,
        idempotency?: EconomyIdempotencyScope
    ): Promise<EconomyMineOutcome> => {
        try {
            return await withTransactionSavepoint(ctx.manager, async (tx) => {
                // ① Idempotency gate: scoped lookup + same-key serialization; the
                // fingerprint binds kind 'mine' + { asteroidCode } (D5).
                if (idempotency) {
                    const stored = await runIdempotencyGateInTx(tx, idempotency)
                    if (stored) {
                        logEconomyEvent('mining fire replayed from stored response', {
                            applicationId
                        })
                        return { kind: 'replayed' as const, status: stored.statusCode, body: stored.response }
                    }
                }

                await lockRuntimeMmoommInventory({
                    executor: tx,
                    applicationId,
                    schemaName: ctx.schemaName,
                    actorId: ctx.userId,
                    workspaceId: ctx.currentWorkspaceId
                })

                // ② Economy + mining configs (Operation attrs for the cooldown
                // query; asteroid collection for the belt read).
                const economy = await resolveEconomyConfig(tx, ctx)
                const mining = await resolveMiningConfig(tx, ctx)
                const miningConfigValidation = economyPolicy.validateMiningConfig(mining.constants)
                if (!miningConfigValidation.ok) throwPolicyFailure(miningConfigValidation.code)

                // ④ Target: FOR UPDATE row + re-check under the lock (TZ §9.4
                // steps 1-2 — the TOCTOU guard). Unknown code ⇒ 404.
                const asteroid = await loadAsteroidByCodeForUpdate(tx, ctx, mining, body.asteroidCode, economyPolicy)
                if (!asteroid) {
                    throwEconomyFailure('MINING_TARGET_NOT_FOUND', POLICY_FAILURE_MESSAGES.MINING_TARGET_NOT_FOUND)
                }

                const pilotSkillStore = createMmoommDomainStore({
                    executor: tx,
                    schemaName: ctx.schemaName,
                    workspaceId: ctx.currentWorkspaceId,
                    workspacesEnabled: ctx.workspacesEnabled,
                    actorId: ctx.userId
                })
                let miningPilotSkillEffects: { miningYieldBonusBps: number } | undefined
                if (pilotSkillEffectsPolicy) {
                    const pilotSkillEffects = await loadRuntimeMmoommPilotSkillEffects({
                        store: pilotSkillStore,
                        applicationId,
                        actorId: ctx.userId,
                        workspaceId: ctx.currentWorkspaceId,
                        policy: pilotSkillEffectsPolicy,
                        onInvalid: () => throwEconomyFailure('MINING_POSTING_FAILED', 'Pilot skill effects are unavailable')
                    })
                    if (pilotSkillEffects.hasState) {
                        miningPilotSkillEffects = { miningYieldBonusBps: pilotSkillEffects.miningYieldBonusBps }
                    }
                }

                // ③ Flight session via the read-only room bridge (never the client).
                // Read AFTER the asteroid lock so the range check below uses the
                // freshest authoritative ship position (CodeRabbit, PR #934): a
                // pre-lock read lets a ship that already flew out of range still
                // land a shot.
                const flightContext = await describeFlightContext(applicationId, ctx.userId, ctx.currentWorkspaceId)
                if (!flightContext?.position) {
                    const decision = economyPolicy.evaluateMiningFire({
                        asteroid: toPolicyAsteroid(asteroid),
                        shipPosition: null,
                        config: mining.constants,
                        lastMinedAtMs: null,
                        nowMs: Date.now(),
                        cargoUsedKg: 0,
                        cargoCapacityKg: economy.maxCargoMassKg,
                        random: Math.random,
                        ...(miningPilotSkillEffects ? { pilotSkillEffects: miningPilotSkillEffects } : {})
                    })
                    if (!isProductRuntimeEconomyPolicySuccess(decision)) throwPolicyFailure(decision.code)
                    throwEconomyFailure('MINING_POSTING_FAILED', 'Product policy accepted a mining shot without a flight session')
                }

                // The host serializes cooldown reads, while the product policy
                // decides range, cooldown, capacity and the authoritative shot.
                const lastMinedAtMs = await lockAndReadLastMiningTimestamp(tx, ctx, applicationId, economy, economyPolicy)
                const cargo = await computeCargo(ledgerService, tx, ctx, economy, economyPolicy)
                const miningDecision = economyPolicy.evaluateMiningFire({
                    asteroid: toPolicyAsteroid(asteroid),
                    shipPosition: flightContext.position,
                    config: mining.constants,
                    lastMinedAtMs,
                    nowMs: Date.now(),
                    cargoUsedKg: cargo.usedKg,
                    cargoCapacityKg: economy.maxCargoMassKg,
                    random: Math.random,
                    ...(miningPilotSkillEffects ? { pilotSkillEffects: miningPilotSkillEffects } : {})
                })
                const miningIntent = unwrapProductRuntimeEconomyPolicyResult(miningDecision, (code) => {
                    miningMetrics.firesDeclined += 1
                    return throwPolicyFailure(code)
                })

                // ⑨ Wallet ensure — Operation.Wallet is a required REF; the wallet
                // gets NO ledger movement from Mine (TZ FR-012). The trade lock key
                // is reused so concurrent trade/mine cannot interleave wallet rows.
                const afterLifecycleRequests: RuntimeLifecycleDispatchRequest[] = []
                await acquireAdvisoryXactLock(tx, `${applicationId}:${ctx.userId}:${economy.currencyCode}`)
                const wallet = await ensureWalletForUserInTx(
                    tx,
                    ctx,
                    applicationId,
                    economy.wallet,
                    economy.currencyCode,
                    afterLifecycleRequests
                )

                const [oreRow] = await loadNomenclatureRowsByCode(tx, ctx, economy, [miningIntent.nomenclatureCode])
                if (!oreRow) {
                    throwEconomyFailure('ECONOMY_UNKNOWN_NOMENCLATURE', 'Nomenclature is not available')
                }
                const mineTypeValueId = await resolveOperationTypeValueId(tx, ctx, economy, miningIntent.operationTypeCode)

                // TZ §7.6/§10.2: the InventoryLedger `StationCode` dimension is
                // required, so the Mine fact stamps the first active station row
                // (trade fallback, D2) — no station row ⇒ fail closed, never null.
                const stationRow = await loadFirstStationRow(tx, ctx, economy)
                if (!stationRow) {
                    throwEconomyFailure('MINING_POSTING_FAILED', 'No flight station is available for mining')
                }

                // ⑩ Create + post the Mine Operation: UnitPrice/TotalPrice are 0
                // and Quantity is the server-computed chunk sum; the posting module
                // branches on `OperationKind = 'Mine'` and returns the
                // InventoryLedger-only movement group (wallet untouched, TZ FR-012).
                const created = await createEconomyRow(tx, ctx, applicationId, economy.operation, {
                    OperationType: mineTypeValueId,
                    OperationKind: miningIntent.operationKind,
                    AsteroidCode: miningIntent.asteroidCode,
                    Wallet: wallet.walletId,
                    Station: stationRow.id,
                    Nomenclature: oreRow.id,
                    Quantity: miningIntent.quantity,
                    UnitPrice: miningIntent.unitPrice,
                    TotalPrice: miningIntent.totalPrice,
                    OccurredAt: new Date().toISOString()
                })
                afterLifecycleRequests.push(created.afterCreateLifecycleRequest)
                const posted = await postOperationRow(tx, ctx, applicationId, economy, created.rowId)
                if (posted) afterLifecycleRequests.push(posted)

                // Remainder/status/LastMinedAt update remains in the same host
                // transaction; status is supplied by the trusted product decision.
                const remainingAttr = requireAttr(mining.asteroid, 'RemainingQuantityKg')
                const statusAttr = requireAttr(mining.asteroid, 'Status')
                const lastMinedAttr = findRuntimeAttrByFieldKey(mining.asteroid.attrs, 'LastMinedAt')
                if (!lastMinedAttr || !IDENTIFIER_REGEX.test(lastMinedAttr.column_name)) {
                    throwEconomyFailure('MINING_POSTING_FAILED', 'Asteroid entity is missing the LastMinedAt field')
                }
                const updateResult = (await tx.query(
                    `
      UPDATE ${ctx.schemaIdent}.${quoteIdentifier(mining.asteroid.table_name)}
      SET ${quoteIdentifier(remainingAttr.column_name)} = ${quoteIdentifier(remainingAttr.column_name)} - $1,
          ${quoteIdentifier(statusAttr.column_name)} = CASE
          WHEN $2::boolean THEN $3
              ELSE ${quoteIdentifier(statusAttr.column_name)} END,
          ${quoteIdentifier(lastMinedAttr.column_name)} = NOW()
      WHERE id = $4
        AND ${quoteIdentifier(remainingAttr.column_name)} >= $1
      RETURNING id, ${quoteIdentifier(remainingAttr.column_name)} AS remaining_quantity
    `,
                    [miningIntent.quantity, miningIntent.asteroidStatus === 'Depleted', mining.depletedValueId, asteroid!.rowId]
                )) as Array<{ id: string; remaining_quantity: unknown }>
                const updatedRow = updateResult[0]
                if (!updatedRow) {
                    throwEconomyFailure('MINING_POSTING_FAILED', 'Mining update did not affect any row')
                }
                const remainingAfterMine = economyPolicy.roundMiningMass(Math.max(0, Number(updatedRow.remaining_quantity) || 0))
                if (remainingAfterMine !== miningIntent.remainingQuantityKg) {
                    throwEconomyFailure('MINING_POSTING_FAILED', 'Product mining decision did not match the persisted asteroid remainder')
                }

                // ⑫ Fresh reads for the response (TZ §8.2) — remainder from the
                // RETURNING row, cargo/wallet re-read post-posting.
                const [walletBalance, freshCargo] = await Promise.all([
                    computeWalletBalance(ledgerService, tx, ctx, economy),
                    computeCargo(ledgerService, tx, ctx, economy, economyPolicy)
                ])
                const mineResponse = economyMineResponseSchema.parse({
                    operationId: created.rowId,
                    asteroid: {
                        code: miningIntent.asteroidCode,
                        remainingQuantityKg: remainingAfterMine,
                        status: miningIntent.asteroidStatus
                    },
                    chunks: miningIntent.chunks,
                    cargo: { usedKg: economyPolicy.roundMiningMass(freshCargo.usedKg), capacityKg: economy.maxCargoMassKg },
                    wallet: { balance: walletBalance, currency: economy.currencyCode }
                })

                if (idempotency) {
                    await saveIdempotentResponseInTx(tx, idempotency, mineResponse)
                }
                miningMetrics.firesSucceeded += 1
                logEconomyEvent('mining fire executed', {
                    applicationId,
                    operationId: created.rowId,
                    asteroidCode: asteroid.code
                })
                return { kind: 'executed' as const, status: 200, body: mineResponse, afterLifecycleRequests }
            })
        } catch (error) {
            if (error instanceof EconomyIdempotencyReplayError) {
                logEconomyEvent('mining fire replayed after scoped-unique race', {
                    applicationId
                })
                return { kind: 'replayed' as const, status: error.replay.statusCode, body: error.replay.response }
            }
            throw error
        }
    }

    return { getEconomySummary, executeTrade, getMiningState, executeMiningFire, ensureWalletForUser, grantMissionRewardInTransaction }
}
