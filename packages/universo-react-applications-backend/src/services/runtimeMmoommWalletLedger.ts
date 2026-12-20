import type { DbExecutor } from '@universo-react/utils'
import { isValidUuid } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import { RuntimeLedgerService, type RuntimeLedgerMetadata } from './runtimeLedgersService'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { MMOOMM_MARKET_PRICE_UNITS_PER_CURRENCY_UNIT } from './runtimeMmoommMarketOrderCommandContract'

const WALLET_LEDGER_CODE = 'WalletLedger'
const WALLET_BALANCE_PROJECTION = 'walletBalance'
const WALLET_MINOR_UNITS_PER_CURRENCY = MMOOMM_MARKET_PRICE_UNITS_PER_CURRENCY_UNIT
const MAX_SOURCE_LENGTH = 160
const CURRENCY_PATTERN = /^[A-Z][A-Z0-9._-]{0,15}$/u

export type RuntimeMmoommWalletContext = Readonly<{
    executor: DbExecutor
    applicationId: string
    schemaName: string
    actorId: string
    workspaceId: string | null
}>

export type RuntimeMmoommWalletMovement = Readonly<{
    walletUserId: string
    currencyCode: string
    amountUnits: number
    sourceObjectId: string
    sourceRowId: string
    sourceLineId: string
    occurredAtMs: number
}>

const unavailable = (): never => {
    throw new UpdateFailure(503, {
        error: 'Wallet accounting is temporarily unavailable',
        code: 'MMOOMM_WALLET_LEDGER_UNAVAILABLE',
        localizedMessage: {
            en: 'Wallet accounting is temporarily unavailable.',
            ru: 'Учёт кошелька временно недоступен.'
        }
    })
}

const assertContext = (context: RuntimeMmoommWalletContext): void => {
    if (
        !context ||
        !isValidUuid(context.applicationId) ||
        !isValidUuid(context.actorId) ||
        typeof context.schemaName !== 'string' ||
        !context.schemaName.trim() ||
        (context.workspaceId !== null && !isValidUuid(context.workspaceId))
    ) {
        unavailable()
    }
}

const assertCurrency = (currencyCode: string): void => {
    if (typeof currencyCode !== 'string' || !CURRENCY_PATTERN.test(currencyCode)) unavailable()
}

const findWalletLedger = async (executor: DbExecutor, schemaName: string): Promise<RuntimeLedgerMetadata> => {
    const matches = (await new RuntimeLedgerService().listLedgers({ executor, schemaName })).filter(
        (ledger) => ledger.codename.trim().toLowerCase() === WALLET_LEDGER_CODE.toLowerCase()
    )
    const ledger = matches[0]
    const fields = new Set(ledger?.fields.map((field) => field.codename.trim().toLowerCase()) ?? [])
    const projection = ledger?.config?.projections.find(
        (candidate) => candidate.codename.trim().toLowerCase() === WALLET_BALANCE_PROJECTION.toLowerCase()
    )
    if (
        matches.length !== 1 ||
        !ledger?.config ||
        !['walletkey', 'currency', 'amount', 'occurredat', 'sourceobjectid', 'sourcerowid', 'sourcelineid'].every((field) =>
            fields.has(field)
        ) ||
        ledger.config.sourcePolicy !== 'registrar' ||
        !ledger.config.registrarKinds.some((kind) => kind.trim().toLowerCase() === 'object') ||
        !projection ||
        projection.kind !== 'balance' ||
        !['walletkey', 'currency'].every((field) => projection.dimensions.some((dimension) => dimension.trim().toLowerCase() === field)) ||
        !projection.resources.some((resource) => resource.trim().toLowerCase() === 'amount')
    ) {
        return unavailable()
    }
    return ledger
}

/** Uses the same transaction lock as station trades so both paths serialize wallet mutations. */
export const lockRuntimeMmoommWallet = async (context: RuntimeMmoommWalletContext, currencyCode: string): Promise<void> => {
    assertContext(context)
    assertCurrency(currencyCode)
    await acquireAdvisoryXactLock(context.executor, `${context.applicationId}:${context.actorId.toLowerCase()}:${currencyCode}`)
}

/** Reads only the authenticated player's canonical WalletLedger projection. */
export const readRuntimeMmoommWalletBalanceUnits = async (context: RuntimeMmoommWalletContext, currencyCode: string): Promise<number> => {
    assertContext(context)
    assertCurrency(currencyCode)
    const ledger = await findWalletLedger(context.executor, context.schemaName)
    const projection = await new RuntimeLedgerService().queryProjection({
        executor: context.executor,
        schemaName: context.schemaName,
        ledgerId: ledger.id,
        currentWorkspaceId: context.workspaceId,
        projectionCodename: WALLET_BALANCE_PROJECTION,
        readScope: { userId: context.actorId.toLowerCase() },
        filters: { WalletKey: context.actorId.toLowerCase(), Currency: currencyCode },
        limit: 2
    })
    if (projection.rows.length > 1) return unavailable()
    const row = projection.rows[0]
    if (!row) return 0
    if (
        typeof row.WalletKey !== 'string' ||
        row.WalletKey.toLowerCase() !== context.actorId.toLowerCase() ||
        row.Currency !== currencyCode
    ) {
        return unavailable()
    }
    const rawBalance = typeof row.Amount === 'number' ? row.Amount : typeof row.Amount === 'string' ? Number(row.Amount) : NaN
    const balanceMinorUnits = Math.round(rawBalance * WALLET_MINOR_UNITS_PER_CURRENCY)
    if (
        !Number.isFinite(rawBalance) ||
        rawBalance < 0 ||
        !Number.isSafeInteger(balanceMinorUnits) ||
        Math.abs(rawBalance - balanceMinorUnits / WALLET_MINOR_UNITS_PER_CURRENCY) > 1e-9
    ) {
        return unavailable()
    }
    return balanceMinorUnits
}

/** Appends bounded server-authored wallet facts inside the caller's command transaction. */
export const appendRuntimeMmoommWalletMovements = async (
    context: RuntimeMmoommWalletContext,
    movements: readonly RuntimeMmoommWalletMovement[]
): Promise<Array<{ factId: string; idempotent: boolean }>> => {
    assertContext(context)
    if (movements.length < 1 || movements.length > 100) return unavailable()
    const normalized = movements.map((movement) => {
        if (
            !isValidUuid(movement.walletUserId) ||
            !Number.isSafeInteger(movement.amountUnits) ||
            movement.amountUnits === 0 ||
            !Number.isSafeInteger(movement.occurredAtMs) ||
            movement.occurredAtMs < 0 ||
            [movement.sourceObjectId, movement.sourceRowId, movement.sourceLineId].some(
                (value) => typeof value !== 'string' || !value.trim() || value.length > MAX_SOURCE_LENGTH
            )
        ) {
            return unavailable()
        }
        assertCurrency(movement.currencyCode)
        return movement
    })
    if (
        new Set(
            normalized.map(
                (movement) =>
                    `${movement.walletUserId.toLowerCase()}:${movement.sourceObjectId}:${movement.sourceRowId}:${movement.sourceLineId}`
            )
        ).size !== normalized.length
    ) {
        return unavailable()
    }

    const ledger = await findWalletLedger(context.executor, context.schemaName)
    const results = await new RuntimeLedgerService().appendFacts({
        executor: context.executor,
        schemaName: context.schemaName,
        ledgerId: ledger.id,
        currentWorkspaceId: context.workspaceId,
        currentUserId: context.actorId.toLowerCase(),
        writeOrigin: 'registrar',
        registrarKind: 'object',
        facts: normalized.map((movement) => ({
            data: {
                WalletKey: movement.walletUserId.toLowerCase(),
                Currency: movement.currencyCode,
                Amount: movement.amountUnits / WALLET_MINOR_UNITS_PER_CURRENCY,
                OccurredAt: new Date(movement.occurredAtMs).toISOString(),
                SourceObjectId: movement.sourceObjectId,
                SourceRowId: movement.sourceRowId,
                SourceLineId: movement.sourceLineId
            }
        }))
    })
    if (results.length !== normalized.length || results.some((result) => typeof result.id !== 'string')) return unavailable()
    return results.map((result) => ({ factId: result.id, idempotent: result.idempotent === true }))
}

export const appendRuntimeMmoommWalletMovement = async (
    context: RuntimeMmoommWalletContext,
    movement: RuntimeMmoommWalletMovement
): Promise<{ factId: string; idempotent: boolean }> => {
    const [result] = await appendRuntimeMmoommWalletMovements(context, [movement])
    if (!result) return unavailable()
    return result
}
