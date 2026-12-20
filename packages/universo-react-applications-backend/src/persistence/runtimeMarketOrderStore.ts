import { qColumn, qSchemaTable } from '@universo-react/database'
import { isUuidV7, isValidUuid, type DbExecutor, type SqlQueryable } from '@universo-react/utils'
import { acquireAdvisoryXactLock, withTransactionSavepoint } from '@universo-react/utils/database'

const ORDERS_TABLE = qSchemaTable('applications', 'obj_runtime_market_orders')
const FILLS_TABLE = qSchemaTable('applications', 'obj_runtime_market_fills')
const EVENTS_TABLE = qSchemaTable('applications', 'obj_runtime_market_order_events')

const ORDER_COLUMNS = [
    'id',
    'application_id',
    'workspace_id',
    'market_code',
    'asset_code',
    'currency_code',
    'account_type',
    'account_id',
    'actor_user_id',
    'side',
    'limit_price_minor_units',
    'original_quantity',
    'remaining_quantity',
    'status',
    'event_sequence',
    'version',
    'created_at',
    'updated_at'
] as const

const FILL_COLUMNS = [
    'id',
    'settlement_key',
    'application_id',
    'workspace_id',
    'market_code',
    'asset_code',
    'currency_code',
    'maker_order_id',
    'taker_order_id',
    'price_minor_units',
    'quantity',
    'created_at'
] as const

const EVENT_COLUMNS = [
    'id',
    'application_id',
    'order_id',
    'sequence_no',
    'event_type',
    'actor_user_id',
    'event_payload',
    'created_at'
] as const

const selectColumns = (columns: readonly string[]): string =>
    columns.map((column) => `${qColumn(column)} AS "${toCamelCase(column)}"`).join(',\n')

const toCamelCase = (value: string): string => value.replace(/_([a-z])/gu, (_match, letter: string) => letter.toUpperCase())

const UUID_V7_LABEL = 'must be a UUID v7'
const MAX_INT64 = '9223372036854775807'
const INTEGER_PATTERN = /^(0|[1-9][0-9]{0,18})$/u
const MARKET_CODE_PATTERN = /^[A-Z][A-Z0-9._-]{0,63}$/u
const CURRENCY_CODE_PATTERN = /^[A-Z][A-Z0-9._-]{0,15}$/u
const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/u
const MAX_EVENT_PAYLOAD_BYTES = 16 * 1024
const MAX_BOOK_PAGE_SIZE = 500

export type RuntimeMarketOrderSide = 'buy' | 'sell'
export type RuntimeMarketOrderAccountType = 'player' | 'organization'
export type RuntimeMarketOrderStatus = 'open' | 'partially_filled' | 'filled' | 'cancelled' | 'expired'

export interface RuntimeMarketBookScope {
    applicationId: string
    workspaceId: string | null
    marketCode: string
    assetCode: string
    currencyCode: string
}

export interface RuntimeMarketOrder extends RuntimeMarketBookScope {
    id: string
    accountType: RuntimeMarketOrderAccountType
    accountId: string
    actorUserId: string
    side: RuntimeMarketOrderSide
    limitPriceMinorUnits: string
    originalQuantity: string
    remainingQuantity: string
    status: RuntimeMarketOrderStatus
    eventSequence: string
    version: number
    createdAt: string
    updatedAt: string
}

export interface CreateRuntimeMarketOrderInput extends RuntimeMarketBookScope {
    id?: string
    accountType: RuntimeMarketOrderAccountType
    accountId: string
    actorUserId: string
    side: RuntimeMarketOrderSide
    limitPriceMinorUnits: string
    quantity: string
}

export interface RuntimeMarketOrderStateUpdate {
    applicationId: string
    orderId: string
    expectedVersion: number
    remainingQuantity: string
    status: RuntimeMarketOrderStatus
}

export interface RuntimeMarketFill extends RuntimeMarketBookScope {
    id: string
    settlementKey: string
    makerOrderId: string
    takerOrderId: string
    priceMinorUnits: string
    quantity: string
    createdAt: string
}

export interface CreateRuntimeMarketFillInput extends RuntimeMarketBookScope {
    settlementKey: string
    makerOrderId: string
    takerOrderId: string
    priceMinorUnits: string
    quantity: string
}

export interface RuntimeMarketOrderEvent {
    id: string
    applicationId: string
    orderId: string
    sequenceNo: string
    eventType: string
    actorUserId: string
    eventPayload: Record<string, unknown>
    createdAt: string
}

export interface AppendRuntimeMarketOrderEventInput {
    applicationId: string
    orderId: string
    actorUserId: string
    eventType: string
    eventPayload: Readonly<Record<string, unknown>>
}

export class RuntimeMarketOrderNotFoundError extends Error {
    constructor() {
        super('Runtime market order was not found')
        this.name = 'RuntimeMarketOrderNotFoundError'
    }
}

export class RuntimeMarketOrderWriteConflictError extends Error {
    constructor() {
        super('Runtime market order changed before the write could be applied')
        this.name = 'RuntimeMarketOrderWriteConflictError'
    }
}

export class RuntimeMarketOrderIntegrityError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'RuntimeMarketOrderIntegrityError'
    }
}

export class RuntimeMarketFillSettlementConflictError extends Error {
    constructor() {
        super('Settlement key already exists with different fill data')
        this.name = 'RuntimeMarketFillSettlementConflictError'
    }
}

const assertUuid = (value: string, label: string): void => {
    if (!isValidUuid(value)) throw new TypeError(`${label} must be a UUID`)
}

function assertUuidV7(value: unknown, label: string): asserts value is string {
    if (!isUuidV7(value)) throw new TypeError(`${label} ${UUID_V7_LABEL}`)
}

const assertApplicationId = (value: string): void => assertUuidV7(value, 'applicationId')

const assertWorkspaceId = (value: string | null): void => {
    if (value !== null) assertUuidV7(value, 'workspaceId')
}

const assertOrderId = (value: string): void => assertUuidV7(value, 'orderId')

const assertBookScope = (scope: RuntimeMarketBookScope): void => {
    assertApplicationId(scope.applicationId)
    assertWorkspaceId(scope.workspaceId)
    assertCode(scope.marketCode, MARKET_CODE_PATTERN, 'marketCode')
    assertCode(scope.assetCode, MARKET_CODE_PATTERN, 'assetCode')
    assertCode(scope.currencyCode, CURRENCY_CODE_PATTERN, 'currencyCode')
}

const assertCode = (value: string, pattern: RegExp, label: string): void => {
    if (!pattern.test(value)) throw new TypeError(`${label} has an invalid format`)
}

const assertUuidValue = (value: string, label: string): void => assertUuid(value, label)

const assertInteger = (value: string, label: string, allowZero = false): void => {
    if (!INTEGER_PATTERN.test(value)) throw new TypeError(`${label} must be a canonical integer string`)
    if ((!allowZero && value === '0') || value.length > MAX_INT64.length || (value.length === MAX_INT64.length && value > MAX_INT64)) {
        throw new RangeError(`${label} is outside the supported range`)
    }
}

const assertOrderState = (status: RuntimeMarketOrderStatus, remaining: string): void => {
    const isOpen = status === 'open' || status === 'partially_filled'
    if (isOpen && remaining === '0') throw new TypeError('Open market orders must have remaining quantity')
    if (!isOpen && remaining !== '0') throw new TypeError('Terminal market orders must have zero remaining quantity')
}

const assertAccountType = (value: RuntimeMarketOrderAccountType): void => {
    if (value !== 'player' && value !== 'organization') throw new TypeError('accountType must be player or organization')
}

const assertSide = (value: RuntimeMarketOrderSide): void => {
    if (value !== 'buy' && value !== 'sell') throw new TypeError('side must be buy or sell')
}

const assertStatus = (value: RuntimeMarketOrderStatus): void => {
    if (!['open', 'partially_filled', 'filled', 'cancelled', 'expired'].includes(value)) {
        throw new TypeError('status is not a supported market order state')
    }
}

const assertReturnedUuidV7 = <T extends { id: string }>(record: T, label: string): T => {
    assertUuidV7(record.id, `${label} id`)
    return record
}

const assertSingleReturnedRow = <T>(rows: T[], message: string): T => {
    const [row] = rows
    if (!row) throw new RuntimeMarketOrderIntegrityError(message)
    return row
}

const assertOrderInput = (input: CreateRuntimeMarketOrderInput): void => {
    assertBookScope(input)
    if (input.id !== undefined) assertOrderId(input.id)
    assertAccountType(input.accountType)
    assertUuidValue(input.accountId, 'accountId')
    assertUuidValue(input.actorUserId, 'actorUserId')
    assertSide(input.side)
    assertInteger(input.limitPriceMinorUnits, 'limitPriceMinorUnits')
    assertInteger(input.quantity, 'quantity')
}

const assertFillInput = (input: CreateRuntimeMarketFillInput): void => {
    assertBookScope(input)
    assertUuidV7(input.settlementKey, 'settlementKey')
    assertOrderId(input.makerOrderId)
    assertOrderId(input.takerOrderId)
    if (input.makerOrderId === input.takerOrderId) throw new TypeError('makerOrderId and takerOrderId must differ')
    assertInteger(input.priceMinorUnits, 'priceMinorUnits')
    assertInteger(input.quantity, 'quantity')
}

const assertFillMatchesInput = (fill: RuntimeMarketFill, input: CreateRuntimeMarketFillInput): void => {
    if (
        fill.applicationId !== input.applicationId ||
        fill.workspaceId !== input.workspaceId ||
        fill.marketCode !== input.marketCode ||
        fill.assetCode !== input.assetCode ||
        fill.currencyCode !== input.currencyCode ||
        fill.makerOrderId !== input.makerOrderId ||
        fill.takerOrderId !== input.takerOrderId ||
        fill.priceMinorUnits !== input.priceMinorUnits ||
        fill.quantity !== input.quantity
    ) {
        throw new RuntimeMarketFillSettlementConflictError()
    }
}

const serializeEventPayload = (payload: Readonly<Record<string, unknown>>): string => {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new TypeError('eventPayload must be an object')
    }

    let serialized: string | undefined
    try {
        serialized = JSON.stringify(payload)
    } catch {
        throw new TypeError('eventPayload must be JSON serializable')
    }
    if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > MAX_EVENT_PAYLOAD_BYTES) {
        throw new RangeError('eventPayload exceeds the maximum size')
    }
    return serialized
}

/** Acquire this exact book's advisory lock while the caller's transaction is active. */
export async function lockRuntimeMarketBook(executor: DbExecutor, scope: RuntimeMarketBookScope): Promise<void> {
    assertBookScope(scope)
    const key = JSON.stringify([
        'runtime-market-book',
        scope.applicationId,
        scope.workspaceId,
        scope.marketCode,
        scope.assetCode,
        scope.currencyCode
    ])
    await acquireAdvisoryXactLock(executor, key)
}

export async function createRuntimeMarketOrder(executor: SqlQueryable, input: CreateRuntimeMarketOrderInput): Promise<RuntimeMarketOrder> {
    assertOrderInput(input)
    const hasExplicitId = input.id !== undefined
    const columns = hasExplicitId
        ? `${qColumn('id')}, ${qColumn('application_id')}, ${qColumn('workspace_id')}, ${qColumn('market_code')},
            ${qColumn('asset_code')}, ${qColumn('currency_code')}, ${qColumn('account_type')},
            ${qColumn('account_id')}, ${qColumn('actor_user_id')}, ${qColumn('side')},
            ${qColumn('limit_price_minor_units')}, ${qColumn('original_quantity')}, ${qColumn('remaining_quantity')}`
        : `${qColumn('application_id')}, ${qColumn('workspace_id')}, ${qColumn('market_code')},
            ${qColumn('asset_code')}, ${qColumn('currency_code')}, ${qColumn('account_type')},
            ${qColumn('account_id')}, ${qColumn('actor_user_id')}, ${qColumn('side')},
            ${qColumn('limit_price_minor_units')}, ${qColumn('original_quantity')}, ${qColumn('remaining_quantity')}`
    const values = hasExplicitId
        ? '($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)'
        : '($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)'
    const parameters = [
        ...(hasExplicitId ? [input.id] : []),
        input.applicationId,
        input.workspaceId,
        input.marketCode,
        input.assetCode,
        input.currencyCode,
        input.accountType,
        input.accountId,
        input.actorUserId,
        input.side,
        input.limitPriceMinorUnits,
        input.quantity
    ]
    const rows = await executor.query<RuntimeMarketOrder>(
        `
        INSERT INTO ${ORDERS_TABLE} (
            ${columns}
        )
        VALUES ${values}
        RETURNING ${selectColumns(ORDER_COLUMNS)}
        `,
        parameters
    )
    return assertReturnedUuidV7(assertSingleReturnedRow(rows, 'Market order insert did not return a row'), 'Market order')
}

export async function getRuntimeMarketOrder(
    executor: SqlQueryable,
    applicationId: string,
    orderId: string
): Promise<RuntimeMarketOrder | null> {
    assertApplicationId(applicationId)
    assertOrderId(orderId)
    const rows = await executor.query<RuntimeMarketOrder>(
        `
        SELECT ${selectColumns(ORDER_COLUMNS)}
        FROM ${ORDERS_TABLE}
        WHERE ${qColumn('application_id')} = $1 AND ${qColumn('id')} = $2
        LIMIT 1
        `,
        [applicationId, orderId]
    )
    return rows[0] ? assertReturnedUuidV7(rows[0], 'Market order') : null
}

export async function listRuntimeMarketBookOrders(
    executor: SqlQueryable,
    scope: RuntimeMarketBookScope,
    side: RuntimeMarketOrderSide,
    limit = 100
): Promise<RuntimeMarketOrder[]> {
    assertBookScope(scope)
    assertSide(side)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BOOK_PAGE_SIZE) {
        throw new RangeError(`limit must be an integer between 1 and ${MAX_BOOK_PAGE_SIZE}`)
    }
    const rows = await executor.query<RuntimeMarketOrder>(
        `
        SELECT ${selectColumns(ORDER_COLUMNS)}
        FROM ${ORDERS_TABLE}
        WHERE ${qColumn('application_id')} = $1
          AND ${qColumn('workspace_id')} IS NOT DISTINCT FROM $2
          AND ${qColumn('market_code')} = $3
          AND ${qColumn('asset_code')} = $4
          AND ${qColumn('currency_code')} = $5
          AND ${qColumn('side')} = $6
          AND ${qColumn('status')} IN ('open', 'partially_filled')
        ORDER BY
          CASE WHEN $6 = 'buy' THEN ${qColumn('limit_price_minor_units')} END DESC,
          CASE WHEN $6 = 'sell' THEN ${qColumn('limit_price_minor_units')} END ASC,
          ${qColumn('created_at')} ASC,
          ${qColumn('id')} ASC
        LIMIT $7
        `,
        [scope.applicationId, scope.workspaceId, scope.marketCode, scope.assetCode, scope.currencyCode, side, limit]
    )
    return rows.map((row) => assertReturnedUuidV7(row, 'Market order'))
}

/** Lock one order row. The caller must hold a transaction for the row lock to be useful. */
export async function lockRuntimeMarketOrder(executor: DbExecutor, applicationId: string, orderId: string): Promise<RuntimeMarketOrder> {
    assertApplicationId(applicationId)
    assertOrderId(orderId)
    const rows = await executor.query<RuntimeMarketOrder>(
        `
        SELECT ${selectColumns(ORDER_COLUMNS)}
        FROM ${ORDERS_TABLE}
        WHERE ${qColumn('application_id')} = $1 AND ${qColumn('id')} = $2
        FOR UPDATE
        `,
        [applicationId, orderId]
    )
    if (!rows[0]) throw new RuntimeMarketOrderNotFoundError()
    return assertReturnedUuidV7(rows[0], 'Market order')
}

export async function updateRuntimeMarketOrderState(
    executor: SqlQueryable,
    input: RuntimeMarketOrderStateUpdate
): Promise<RuntimeMarketOrder> {
    assertApplicationId(input.applicationId)
    assertOrderId(input.orderId)
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw new TypeError('expectedVersion must be a positive safe integer')
    }
    assertStatus(input.status)
    assertInteger(input.remainingQuantity, 'remainingQuantity', true)
    assertOrderState(input.status, input.remainingQuantity)

    const rows = await executor.query<RuntimeMarketOrder>(
        `
        UPDATE ${ORDERS_TABLE}
        SET ${qColumn('remaining_quantity')} = $4,
            ${qColumn('status')} = $5,
            ${qColumn('version')} = ${qColumn('version')} + 1,
            ${qColumn('updated_at')} = now()
        WHERE ${qColumn('application_id')} = $1
          AND ${qColumn('id')} = $2
          AND ${qColumn('version')} = $3
          AND (
            ($5 = 'open' AND $4::bigint = ${qColumn('original_quantity')})
            OR ($5 = 'partially_filled' AND $4::bigint > 0 AND $4::bigint < ${qColumn('original_quantity')})
            OR ($5 IN ('filled', 'cancelled', 'expired') AND $4::bigint = 0)
          )
        RETURNING ${selectColumns(ORDER_COLUMNS)}
        `,
        [input.applicationId, input.orderId, input.expectedVersion, input.remainingQuantity, input.status]
    )
    if (!rows[0]) throw new RuntimeMarketOrderWriteConflictError()
    return assertReturnedUuidV7(rows[0], 'Updated market order')
}

export async function createRuntimeMarketFill(
    executor: SqlQueryable,
    input: CreateRuntimeMarketFillInput
): Promise<{ created: boolean; fill: RuntimeMarketFill }> {
    assertFillInput(input)
    const inserted = await executor.query<RuntimeMarketFill>(
        `
        INSERT INTO ${FILLS_TABLE} (
            ${qColumn('settlement_key')}, ${qColumn('application_id')}, ${qColumn('workspace_id')},
            ${qColumn('market_code')}, ${qColumn('asset_code')}, ${qColumn('currency_code')},
            ${qColumn('maker_order_id')}, ${qColumn('taker_order_id')},
            ${qColumn('price_minor_units')}, ${qColumn('quantity')}
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (${qColumn('settlement_key')}) DO NOTHING
        RETURNING ${selectColumns(FILL_COLUMNS)}
        `,
        [
            input.settlementKey,
            input.applicationId,
            input.workspaceId,
            input.marketCode,
            input.assetCode,
            input.currencyCode,
            input.makerOrderId,
            input.takerOrderId,
            input.priceMinorUnits,
            input.quantity
        ]
    )
    if (inserted[0]) {
        return { created: true, fill: assertReturnedUuidV7(inserted[0], 'Market fill') }
    }

    const existing = await executor.query<RuntimeMarketFill>(
        `
        SELECT ${selectColumns(FILL_COLUMNS)}
        FROM ${FILLS_TABLE}
        WHERE ${qColumn('settlement_key')} = $1
        LIMIT 1
        `,
        [input.settlementKey]
    )
    const fill = assertReturnedUuidV7(
        assertSingleReturnedRow(existing, 'Fill settlement conflict did not resolve to a stored fill'),
        'Market fill'
    )
    assertFillMatchesInput(fill, input)
    return { created: false, fill }
}

export async function appendRuntimeMarketOrderEvent(
    executor: DbExecutor,
    input: AppendRuntimeMarketOrderEventInput
): Promise<RuntimeMarketOrderEvent> {
    assertApplicationId(input.applicationId)
    assertOrderId(input.orderId)
    assertUuidValue(input.actorUserId, 'actorUserId')
    assertCode(input.eventType, EVENT_TYPE_PATTERN, 'eventType')
    const payload = serializeEventPayload(input.eventPayload)

    return withTransactionSavepoint(executor, async (tx) => {
        const advanced = await tx.query<{ eventSequence: string }>(
            `
            UPDATE ${ORDERS_TABLE}
            SET ${qColumn('event_sequence')} = ${qColumn('event_sequence')} + 1,
                ${qColumn('updated_at')} = now()
            WHERE ${qColumn('application_id')} = $1 AND ${qColumn('id')} = $2
            RETURNING ${qColumn('event_sequence')} AS "eventSequence"
            `,
            [input.applicationId, input.orderId]
        )
        const sequenceNo = advanced[0]?.eventSequence
        if (sequenceNo === undefined) throw new RuntimeMarketOrderNotFoundError()
        assertInteger(sequenceNo, 'eventSequence')

        const inserted = await tx.query<RuntimeMarketOrderEvent>(
            `
            INSERT INTO ${EVENTS_TABLE} (
                ${qColumn('application_id')}, ${qColumn('order_id')}, ${qColumn('sequence_no')},
                ${qColumn('event_type')}, ${qColumn('actor_user_id')}, ${qColumn('event_payload')}
            )
            VALUES ($1, $2, $3, $4, $5, $6::jsonb)
            RETURNING ${selectColumns(EVENT_COLUMNS)}
            `,
            [input.applicationId, input.orderId, sequenceNo, input.eventType, input.actorUserId, payload]
        )
        return assertReturnedUuidV7(assertSingleReturnedRow(inserted, 'Order event insert did not return a row'), 'Market order event')
    })
}
