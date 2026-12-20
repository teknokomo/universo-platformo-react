import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import { isValidUuid, type DbExecutor } from '@universo-react/utils'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { RuntimeLedgerService, type RuntimeLedgerMetadata, type RuntimeLedgerProjectionResult } from './runtimeLedgersService'

const INVENTORY_LEDGER_CODE = 'InventoryLedger'
const STOCK_BALANCE_PROJECTION = 'stockBalance'
const STOCK_BY_STATION_PROJECTION = 'stockByStation'
const INVENTORY_LOCK_PREFIX = 'mmoomm-inventory'
const WAREHOUSE_STATION_PREFIX = 'WH:'
const WAREHOUSE_OWNER_KEY_PREFIX = 'warehouse:'
const ORGANIZATION_OWNER_KEY_PREFIX = 'organization:'
const MARKET_STATION_PREFIX = 'MARKET:'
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

const resolveInventoryLedger = async (
    executor: DbExecutor,
    schemaName: string,
    requireStationProjection = false
): Promise<RuntimeLedgerMetadata> => {
    const service = new RuntimeLedgerService()
    const ledgers = await service.listLedgers({ executor, schemaName })
    const matches = ledgers.filter((ledger) => ledger.codename.trim().toLowerCase() === INVENTORY_LEDGER_CODE.toLowerCase())
    const ledger = matches[0]
    if (matches.length !== 1 || !ledger || !ledger.config) return unavailable()
    const fields = new Set(ledger.fields.map((field) => field.codename.trim().toLowerCase()))
    const stockByStation = ledger.config.projections.find(
        (projection) => projection.codename.trim().toLowerCase() === STOCK_BY_STATION_PROJECTION.toLowerCase()
    )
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
        ) ||
        (requireStationProjection &&
            (!stockByStation ||
                !['ownerkey', 'stationcode', 'nomenclaturecode'].every((field) =>
                    stockByStation.dimensions.some((dimension) => dimension.trim().toLowerCase() === field)
                ) ||
                !stockByStation.resources.some((field) => field.trim().toLowerCase() === 'quantity')))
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

const warehouseStationCode = (locationCode: string): string => {
    if (typeof locationCode !== 'string') return unavailable()
    const normalized = locationCode.trim()
    const stationCode = `${WAREHOUSE_STATION_PREFIX}${normalized}`
    if (!stationCodePattern.test(normalized) || !stationCodePattern.test(stationCode)) return unavailable()
    return stationCode
}

const warehouseOwnerKey = (actorId: string): string => `${WAREHOUSE_OWNER_KEY_PREFIX}${actorId.toLowerCase()}`

const readStationBalances = async (
    context: RuntimeMmoommInventoryContext,
    filters: Record<string, unknown>,
    allowNamespacedOwnerRead = false
): Promise<RuntimeLedgerProjectionResult> => {
    const ledger = await resolveInventoryLedger(context.executor, context.schemaName, true)
    return new RuntimeLedgerService().queryProjection({
        executor: context.executor,
        schemaName: context.schemaName,
        ledgerId: ledger.id,
        currentWorkspaceId: context.workspaceId,
        projectionCodename: STOCK_BY_STATION_PROJECTION,
        readScope: {
            userId: context.actorId.toLowerCase(),
            ...(allowNamespacedOwnerRead ? { allowCrossUserRead: true } : {})
        },
        filters,
        limit: 1000
    })
}

/** Reads the authenticated owner's global inventory balance used as ship cargo. */
export const readRuntimeMmoommInventory = async (context: RuntimeMmoommInventoryContext): Promise<Record<string, number>> => {
    assertContext(context)
    const ledger = await resolveInventoryLedger(context.executor, context.schemaName)
    const projection = await new RuntimeLedgerService().queryProjection({
        executor: context.executor,
        schemaName: context.schemaName,
        ledgerId: ledger.id,
        currentWorkspaceId: context.workspaceId,
        projectionCodename: STOCK_BALANCE_PROJECTION,
        readScope: { userId: context.actorId.toLowerCase() },
        filters: { OwnerKey: context.actorId.toLowerCase() },
        limit: 1000
    })
    const stock: Record<string, number> = Object.create(null) as Record<string, number>
    for (const row of projection.rows) {
        if (typeof row.OwnerKey !== 'string' || row.OwnerKey.toLowerCase() !== context.actorId.toLowerCase()) return unavailable()
        const itemCode = normalizeCode(row.NomenclatureCode)
        const quantity = readQuantity(row.Quantity)
        if (!itemCode || quantity === null || Object.prototype.hasOwnProperty.call(stock, itemCode)) return unavailable()
        if (quantity > 0) stock[itemCode] = quantity
    }
    return stock
}

/** Reads one server-resolved owner's warehouse balance from the canonical InventoryLedger. */
export const readRuntimeMmoommWarehouseInventory = async (
    context: RuntimeMmoommInventoryContext,
    locationCode: string
): Promise<Record<string, number>> => {
    assertContext(context)
    const stationCode = warehouseStationCode(locationCode)
    const ownerKey = warehouseOwnerKey(context.actorId)
    // The warehouse account is server-namespaced; exact owner/location filters are built from the authenticated actor.
    const projection = await readStationBalances(context, { OwnerKey: ownerKey, StationCode: stationCode }, true)
    const stock: Record<string, number> = Object.create(null)
    for (const row of projection.rows) {
        if (
            typeof row.OwnerKey !== 'string' ||
            row.OwnerKey !== ownerKey ||
            typeof row.StationCode !== 'string' ||
            row.StationCode !== stationCode
        ) {
            return unavailable()
        }
        const itemCode = normalizeCode(row.NomenclatureCode)
        const quantity = readQuantity(row.Quantity)
        if (!itemCode || quantity === null || quantity < 0 || Object.prototype.hasOwnProperty.call(stock, itemCode)) return unavailable()
        if (quantity > 0) stock[itemCode] = quantity
    }
    return stock
}

/** Reads the organization's server-owned trading inventory at one market station. */
export const readRuntimeMmoommOrganizationMarketInventory = async (
    context: RuntimeMmoommInventoryContext,
    organizationId: string,
    marketCode: string
): Promise<Record<string, number>> => {
    assertContext(context)
    if (!isValidUuid(organizationId) || !/^[A-Z][A-Z0-9._-]{0,63}$/u.test(marketCode)) return unavailable()
    const ownerKey = `${ORGANIZATION_OWNER_KEY_PREFIX}${organizationId.toLowerCase()}`
    const stationCode = `${MARKET_STATION_PREFIX}${marketCode}`
    const projection = await readStationBalances(context, { OwnerKey: ownerKey, StationCode: stationCode }, true)
    const stock: Record<string, number> = Object.create(null) as Record<string, number>
    for (const row of projection.rows) {
        if (row.OwnerKey !== ownerKey || row.StationCode !== stationCode || typeof row.NomenclatureCode !== 'string') {
            return unavailable()
        }
        const itemCode = normalizeCode(row.NomenclatureCode)
        const quantity = readQuantity(row.Quantity)
        if (!itemCode || quantity === null || quantity < 0 || Object.prototype.hasOwnProperty.call(stock, itemCode)) return unavailable()
        if (quantity > 0) stock[itemCode] = quantity
    }
    return stock
}

/** Serializes organization trading inventory movements for one application/workspace/market scope. */
export const lockRuntimeMmoommOrganizationMarketInventory = async (
    context: RuntimeMmoommInventoryContext,
    organizationId: string,
    marketCode: string
): Promise<void> => {
    assertContext(context)
    if (!isValidUuid(organizationId) || !/^[A-Z][A-Z0-9._-]{0,63}$/u.test(marketCode)) return unavailable()
    await acquireAdvisoryXactLock(
        context.executor,
        JSON.stringify([
            'mmoomm-organization-market-inventory',
            context.applicationId,
            context.workspaceId,
            organizationId.toLowerCase(),
            marketCode
        ])
    )
}

const appendInventoryMovements = async (
    context: RuntimeMmoommInventoryContext,
    movements: readonly RuntimeMmoommInventoryMovement[],
    ownerKey: string,
    requireStationProjection = false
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
    const ledger = await resolveInventoryLedger(context.executor, context.schemaName, requireStationProjection)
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
                OwnerKey: ownerKey,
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

/** Appends a journal-linked, server-authored player-inventory movement. */
export const appendRuntimeMmoommInventoryMovements = async (
    context: RuntimeMmoommInventoryContext,
    movements: readonly RuntimeMmoommInventoryMovement[]
): Promise<Array<{ factId: string; idempotent: boolean }>> => appendInventoryMovements(context, movements, context.actorId.toLowerCase())

/** Appends one journal-linked quantity change inside the caller's transaction. */
export const appendRuntimeMmoommInventoryMovement = async (
    context: RuntimeMmoommInventoryContext,
    movement: RuntimeMmoommInventoryMovement
): Promise<{ factId: string; idempotent: boolean }> => {
    const [result] = await appendRuntimeMmoommInventoryMovements(context, [movement])
    if (!result) return unavailable()
    return result
}

/** Posts a server-authorized settlement credit to a counterparty's player inventory. */
export const appendRuntimeMmoommInventoryMovementForUser = async (
    context: RuntimeMmoommInventoryContext,
    targetUserId: string,
    movement: RuntimeMmoommInventoryMovement
): Promise<{ factId: string; idempotent: boolean }> => {
    assertContext(context)
    if (!isValidUuid(targetUserId)) return unavailable()
    const [result] = await appendInventoryMovements(context, [movement], targetUserId.toLowerCase())
    if (!result) return unavailable()
    return result
}

/** Appends a server-authored movement into a world warehouse, never into ship cargo. */
export const appendRuntimeMmoommWarehouseMovement = async (
    context: RuntimeMmoommInventoryContext,
    input: Omit<RuntimeMmoommInventoryMovement, 'stationCode'> & { locationCode: string }
): Promise<{ factId: string; idempotent: boolean }> => {
    const { locationCode, ...movement } = input
    const [result] = await appendInventoryMovements(
        context,
        [
            {
                ...movement,
                stationCode: warehouseStationCode(locationCode)
            }
        ],
        warehouseOwnerKey(context.actorId),
        true
    )
    if (!result) return unavailable()
    return result
}

/** Appends a server-authored movement to an organization's scoped market inventory. */
export const appendRuntimeMmoommOrganizationMarketMovement = async (
    context: RuntimeMmoommInventoryContext,
    organizationId: string,
    marketCode: string,
    movement: Omit<RuntimeMmoommInventoryMovement, 'stationCode'>
): Promise<{ factId: string; idempotent: boolean }> => {
    assertContext(context)
    if (!isValidUuid(organizationId) || !/^[A-Z][A-Z0-9._-]{0,63}$/u.test(marketCode)) return unavailable()
    const [result] = await appendInventoryMovements(
        context,
        [{ ...movement, stationCode: `${MARKET_STATION_PREFIX}${marketCode}` }],
        `${ORGANIZATION_OWNER_KEY_PREFIX}${organizationId.toLowerCase()}`,
        true
    )
    if (!result) return unavailable()
    return result
}

/** Atomically posts the debit and credit for one item transfer between owner-scoped world warehouses. */
export const appendRuntimeMmoommWarehouseTransfer = async (
    context: RuntimeMmoommInventoryContext,
    input: {
        itemCode: string
        quantity: number
        sourceLocationCode: string
        destinationLocationCode: string
        sourceObjectId: string
        sourceRowId: string
        occurredAtMs: number
    }
): Promise<Array<{ factId: string; idempotent: boolean }>> => {
    if (input.sourceLocationCode === input.destinationLocationCode) return unavailable()
    return appendInventoryMovements(
        context,
        [
            {
                itemCode: input.itemCode,
                quantityDelta: -input.quantity,
                stationCode: warehouseStationCode(input.sourceLocationCode),
                sourceObjectId: input.sourceObjectId,
                sourceRowId: input.sourceRowId,
                sourceLineId: `warehouse-transfer:source:${input.itemCode}`,
                occurredAtMs: input.occurredAtMs
            },
            {
                itemCode: input.itemCode,
                quantityDelta: input.quantity,
                stationCode: warehouseStationCode(input.destinationLocationCode),
                sourceObjectId: input.sourceObjectId,
                sourceRowId: input.sourceRowId,
                sourceLineId: `warehouse-transfer:destination:${input.itemCode}`,
                occurredAtMs: input.occurredAtMs
            }
        ],
        warehouseOwnerKey(context.actorId),
        true
    )
}
