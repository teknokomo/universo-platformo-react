import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import { isValidUuid, type DbExecutor } from '@universo-react/utils'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { RuntimeLedgerService, type RuntimeLedgerMetadata } from './runtimeLedgersService'

const INVENTORY_LEDGER_CODE = 'InventoryLedger'
const STOCK_BALANCE_PROJECTION = 'stockBalance'
const INVENTORY_LOCK_PREFIX = 'mmoomm-inventory'
const MAX_INVENTORY_QUANTITY = 1_000_000
const MAX_SOURCE_LENGTH = 160
const codePattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u
const stationCodePattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/u

export type RuntimeMmoommInventoryContext = Readonly<{
    executor: DbExecutor
    applicationId: string
    schemaName: string
    actorId: string
    workspaceId: string | null
}>

export type RuntimeMmoommInventoryMovement = Readonly<{
    itemCode: string
    quantityDelta: number
    stationCode: string
    sourceObjectId: string
    sourceRowId: string
    sourceLineId: string
    occurredAtMs: number
}>

const unavailable = (): never => {
    throw new UpdateFailure(503, { error: 'Inventory is temporarily unavailable', code: 'MMOOMM_INVENTORY_UNAVAILABLE' })
}

const normalizeCode = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const code = value.trim()
    return codePattern.test(code) ? code : null
}

const readQuantity = (value: unknown): number | null => {
    const quantity = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
    if (!Number.isFinite(quantity) || quantity < 0 || quantity > MAX_INVENTORY_QUANTITY) return null
    const scaled = Math.round(quantity * 1_000)
    if (!Number.isSafeInteger(scaled) || Math.abs(quantity - scaled / 1_000) > 1e-9) return null
    return scaled / 1_000
}

const assertContext = (context: RuntimeMmoommInventoryContext): void => {
    if (
        typeof context.applicationId !== 'string' ||
        !isValidUuid(context.applicationId) ||
        typeof context.actorId !== 'string' ||
        !isValidUuid(context.actorId) ||
        typeof context.schemaName !== 'string' ||
        !context.schemaName.trim() ||
        (context.workspaceId !== null && (typeof context.workspaceId !== 'string' || !isValidUuid(context.workspaceId)))
    ) {
        return unavailable()
    }
}

const isBoundedSource = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_SOURCE_LENGTH

const resolveInventoryLedger = async (executor: DbExecutor, schemaName: string): Promise<RuntimeLedgerMetadata> => {
    const service = new RuntimeLedgerService()
    const ledgers = await service.listLedgers({ executor, schemaName })
    const matches = ledgers.filter((ledger) => ledger.codename.trim().toLowerCase() === INVENTORY_LEDGER_CODE.toLowerCase())
    const ledger = matches[0]
    if (matches.length !== 1 || !ledger || !ledger.config) return unavailable()
    const fields = new Set(ledger.fields.map((field) => field.codename.trim().toLowerCase()))
    if (
        ![
            'ownerkey',
            'stationcode',
            'nomenclaturecode',
            'quantity',
            'cost',
            'occurredat',
            'sourceobjectid',
            'sourcerowid',
            'sourcelineid'
        ].every((field) => fields.has(field)) ||
        ledger.config.sourcePolicy !== 'registrar' ||
        !ledger.config.registrarKinds.some((kind) => kind.trim().toLowerCase() === 'object') ||
        !ledger.config.projections.some(
            (projection) =>
                projection.codename.trim().toLowerCase() === STOCK_BALANCE_PROJECTION.toLowerCase() &&
                projection.dimensions.some((field) => field.trim().toLowerCase() === 'ownerkey') &&
                projection.dimensions.some((field) => field.trim().toLowerCase() === 'nomenclaturecode') &&
                projection.resources.some((field) => field.trim().toLowerCase() === 'quantity')
        )
    ) {
        return unavailable()
    }
    return ledger
}

/** Serializes all mutations to a player's ledger inventory across economy and MMOOMM commands. */
export const lockRuntimeMmoommInventory = async (context: RuntimeMmoommInventoryContext): Promise<void> => {
    assertContext(context)
    await acquireAdvisoryXactLock(
        context.executor,
        `${INVENTORY_LOCK_PREFIX}:${context.applicationId}:${context.workspaceId ?? 'global'}:${context.actorId.toLowerCase()}`
    )
}

/** Reads the owner-scoped stock projection; client filters never choose an owner. */
export const readRuntimeMmoommInventory = async (context: RuntimeMmoommInventoryContext): Promise<Record<string, number>> => {
    assertContext(context)
    const ledgerService = new RuntimeLedgerService()
    const ledger = await resolveInventoryLedger(context.executor, context.schemaName)
    const projection = await ledgerService.queryProjection({
        executor: context.executor,
        schemaName: context.schemaName,
        ledgerId: ledger.id,
        currentWorkspaceId: context.workspaceId,
        projectionCodename: STOCK_BALANCE_PROJECTION,
        readScope: { userId: context.actorId.toLowerCase() },
        filters: {},
        limit: 1000
    })
    const cargo: Record<string, number> = Object.create(null)
    for (const row of projection.rows) {
        const itemCode = normalizeCode(row.NomenclatureCode)
        const quantity = readQuantity(row.Quantity)
        if (!itemCode || quantity === null || quantity < 0 || Object.prototype.hasOwnProperty.call(cargo, itemCode)) return unavailable()
        if (quantity > 0) cargo[itemCode] = quantity
    }
    return cargo
}

/** Appends a journal-linked, server-authored quantity change inside the caller's transaction. */
export const appendRuntimeMmoommInventoryMovements = async (
    context: RuntimeMmoommInventoryContext,
    movements: readonly RuntimeMmoommInventoryMovement[]
): Promise<Array<{ factId: string; idempotent: boolean }>> => {
    assertContext(context)
    if (movements.length === 0 || movements.length > 100) return unavailable()
    const normalizedMovements = movements.map((movement) => {
        const itemCode = normalizeCode(movement.itemCode)
        if (
            !itemCode ||
            !Number.isFinite(movement.quantityDelta) ||
            movement.quantityDelta === 0 ||
            Math.abs(movement.quantityDelta) > MAX_INVENTORY_QUANTITY ||
            Math.round(movement.quantityDelta * 1000) !== movement.quantityDelta * 1000 ||
            typeof movement.stationCode !== 'string' ||
            !stationCodePattern.test(movement.stationCode) ||
            !isBoundedSource(movement.sourceObjectId) ||
            !isBoundedSource(movement.sourceRowId) ||
            !isBoundedSource(movement.sourceLineId) ||
            !Number.isSafeInteger(movement.occurredAtMs) ||
            movement.occurredAtMs < 0
        ) {
            return unavailable()
        }
        return { ...movement, itemCode }
    })
    if (new Set(normalizedMovements.map((movement) => movement.sourceLineId)).size !== normalizedMovements.length) return unavailable()
    const ledger = await resolveInventoryLedger(context.executor, context.schemaName)
    const results = await new RuntimeLedgerService().appendFacts({
        executor: context.executor,
        schemaName: context.schemaName,
        ledgerId: ledger.id,
        currentWorkspaceId: context.workspaceId,
        currentUserId: context.actorId.toLowerCase(),
        writeOrigin: 'registrar',
        registrarKind: 'object',
        facts: normalizedMovements.map((movement) => ({
            data: {
                OwnerKey: context.actorId.toLowerCase(),
                StationCode: movement.stationCode,
                NomenclatureCode: movement.itemCode,
                Quantity: movement.quantityDelta,
                Cost: 0,
                OccurredAt: new Date(movement.occurredAtMs).toISOString(),
                SourceObjectId: movement.sourceObjectId,
                SourceRowId: movement.sourceRowId,
                SourceLineId: movement.sourceLineId
            }
        }))
    })
    if (results.length !== normalizedMovements.length || results.some((result) => typeof result.id !== 'string')) return unavailable()
    return results.map((result) => ({ factId: result.id, idempotent: result.idempotent === true }))
}

/** Appends one journal-linked quantity change inside the caller's transaction. */
export const appendRuntimeMmoommInventoryMovement = async (
    context: RuntimeMmoommInventoryContext,
    movement: RuntimeMmoommInventoryMovement
): Promise<{ factId: string; idempotent: boolean }> => {
    const [result] = await appendRuntimeMmoommInventoryMovements(context, [movement])
    if (!result) return unavailable()
    return result
}
