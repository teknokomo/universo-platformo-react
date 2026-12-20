import {
    appendRuntimeMarketOrderEvent,
    createRuntimeMarketFill,
    createRuntimeMarketOrder,
    getRuntimeMarketOrder,
    listRuntimeMarketBookOrders,
    lockRuntimeMarketBook,
    lockRuntimeMarketOrder,
    RuntimeMarketFillSettlementConflictError,
    RuntimeMarketOrderIntegrityError,
    RuntimeMarketOrderNotFoundError,
    RuntimeMarketOrderWriteConflictError,
    updateRuntimeMarketOrderState
} from '../../persistence/runtimeMarketOrderStore'
import type {
    AppendRuntimeMarketOrderEventInput,
    CreateRuntimeMarketFillInput,
    CreateRuntimeMarketOrderInput,
    RuntimeMarketFill,
    RuntimeMarketOrder,
    RuntimeMarketOrderEvent,
    RuntimeMarketOrderStateUpdate
} from '../../persistence/runtimeMarketOrderStore'
import { createMockDbExecutor } from '../utils/dbMocks'

const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const actorUserId = '550e8400-e29b-41d4-a716-446655440000'
const accountId = '019ccefc-2f7b-7b36-82f4-85cdb1312270'
const orderId = '019ccefc-2f7b-7b36-82f4-85cdb1312271'
const secondOrderId = '019ccefc-2f7b-7b36-82f4-85cdb1312272'
const settlementKey = '019ccefc-2f7b-7b36-82f4-85cdb1312273'

const scope = {
    applicationId,
    workspaceId: null,
    marketCode: 'SOL',
    assetCode: 'ALLOY',
    currencyCode: 'CREDITS'
}

const orderInput: CreateRuntimeMarketOrderInput = {
    ...scope,
    accountType: 'player',
    accountId,
    actorUserId,
    side: 'buy',
    limitPriceMinorUnits: '12500',
    quantity: '3'
}

const orderRow: RuntimeMarketOrder = {
    ...scope,
    id: orderId,
    accountType: orderInput.accountType,
    accountId: orderInput.accountId,
    actorUserId: orderInput.actorUserId,
    side: orderInput.side,
    limitPriceMinorUnits: orderInput.limitPriceMinorUnits,
    originalQuantity: '3',
    remainingQuantity: '3',
    status: 'open',
    eventSequence: '0',
    version: 1,
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z'
}

const fillInput: CreateRuntimeMarketFillInput = {
    ...scope,
    settlementKey,
    makerOrderId: orderId,
    takerOrderId: secondOrderId,
    priceMinorUnits: '12000',
    quantity: '1'
}

const fillRow: RuntimeMarketFill = {
    ...fillInput,
    id: '019ccefc-2f7b-7b36-82f4-85cdb1312274',
    createdAt: '2026-12-18T10:01:00.000Z'
}

const eventInput: AppendRuntimeMarketOrderEventInput = {
    applicationId,
    orderId,
    actorUserId,
    eventType: 'order.partially_filled',
    eventPayload: { fillId: '019ccefc-2f7b-7b36-82f4-85cdb1312274', quantity: '1' }
}

const eventRow: RuntimeMarketOrderEvent = {
    id: '019ccefc-2f7b-7b36-82f4-85cdb1312275',
    applicationId,
    orderId,
    sequenceNo: '1',
    eventType: eventInput.eventType,
    actorUserId,
    eventPayload: eventInput.eventPayload,
    createdAt: '2026-12-18T10:02:00.000Z'
}

describe('runtime market order store', () => {
    it('creates orders with database-generated UUID v7 identities and bound values', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValue([orderRow])

        await expect(createRuntimeMarketOrder(executor, orderInput)).resolves.toEqual(orderRow)

        const [sql, parameters] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('INSERT INTO "applications"."obj_runtime_market_orders"')
        expect(sql.split(')')[0]).not.toContain('"id"')
        expect(sql).toContain('RETURNING "id" AS "id"')
        expect(sql).toContain('VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)')
        expect(sql).not.toContain(applicationId)
        expect(parameters).toEqual([applicationId, null, 'SOL', 'ALLOY', 'CREDITS', 'player', accountId, actorUserId, 'buy', '12500', '3'])
    })

    it('persists the exact trusted-policy order UUID when supplied', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValue([orderRow])

        await expect(createRuntimeMarketOrder(executor, { ...orderInput, id: orderId })).resolves.toEqual(orderRow)

        const [sql, parameters] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(sql.split(')')[0]).toContain('"id"')
        expect(sql).toContain('VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)')
        expect(parameters).toEqual([
            orderId,
            applicationId,
            null,
            'SOL',
            'ALLOY',
            'CREDITS',
            'player',
            accountId,
            actorUserId,
            'buy',
            '12500',
            '3'
        ])
    })

    it('rejects a non-v7 identity returned from an order insert', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValue([{ ...orderRow, id: actorUserId }])

        await expect(createRuntimeMarketOrder(executor, orderInput)).rejects.toThrow('Market order id must be a UUID v7')
    })

    it('validates a book scope and acquires its transaction-scoped advisory lock with a bound key', async () => {
        const { executor } = createMockDbExecutor()

        await lockRuntimeMarketBook(executor, scope)

        const [sql, parameters] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('pg_advisory_xact_lock(hashtextextended($1::text, 0))')
        expect(parameters).toEqual([JSON.stringify(['runtime-market-book', applicationId, null, 'SOL', 'ALLOY', 'CREDITS'])])
        await expect(lockRuntimeMarketBook(executor, { ...scope, marketCode: 'SOL; DROP TABLE' })).rejects.toThrow(
            'marketCode has an invalid format'
        )
    })

    it('reads an application-scoped order and lists a bounded price-time-priority book page', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([orderRow]).mockResolvedValueOnce([orderRow])

        await expect(getRuntimeMarketOrder(executor, applicationId, orderId)).resolves.toEqual(orderRow)
        await expect(listRuntimeMarketBookOrders(executor, scope, 'buy', 25)).resolves.toEqual([orderRow])

        const [readSql, readParams] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(readSql).toContain('FROM "applications"."obj_runtime_market_orders"')
        expect(readSql).toContain('"application_id" = $1 AND "id" = $2')
        expect(readParams).toEqual([applicationId, orderId])

        const [bookSql, bookParams] = executor.query.mock.calls[1] as [string, unknown[]]
        expect(bookSql).toContain('"workspace_id" IS NOT DISTINCT FROM $2')
        expect(bookSql).toContain('CASE WHEN $6 = \'buy\' THEN "limit_price_minor_units" END DESC')
        expect(bookSql).toContain('"created_at" ASC')
        expect(bookSql).toContain('LIMIT $7')
        expect(bookParams).toEqual([applicationId, null, 'SOL', 'ALLOY', 'CREDITS', 'buy', 25])
    })

    it('locks an existing order row and fails closed when the order is missing', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([orderRow]).mockResolvedValueOnce([])

        await expect(lockRuntimeMarketOrder(executor, applicationId, orderId)).resolves.toEqual(orderRow)
        await expect(lockRuntimeMarketOrder(executor, applicationId, secondOrderId)).rejects.toBeInstanceOf(RuntimeMarketOrderNotFoundError)

        expect(executor.query.mock.calls[0][0]).toContain('FOR UPDATE')
        expect(executor.query.mock.calls[0][1]).toEqual([applicationId, orderId])
    })

    it('uses optimistic version checks and fails closed when UPDATE RETURNING has no row', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValue([])
        const update: RuntimeMarketOrderStateUpdate = {
            applicationId,
            orderId,
            expectedVersion: 4,
            remainingQuantity: '2',
            status: 'partially_filled'
        }

        await expect(updateRuntimeMarketOrderState(executor, update)).rejects.toBeInstanceOf(RuntimeMarketOrderWriteConflictError)

        const [sql, parameters] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('"version" = "version" + 1')
        expect(sql).toContain('AND "version" = $3')
        expect(sql).toContain('RETURNING')
        expect(parameters).toEqual([applicationId, orderId, 4, '2', 'partially_filled'])
    })

    it('rejects unsafe integer amounts and invalid order identities before querying', async () => {
        const { executor } = createMockDbExecutor()

        await expect(createRuntimeMarketOrder(executor, { ...orderInput, quantity: '01' })).rejects.toThrow(
            'quantity must be a canonical integer string'
        )
        await expect(getRuntimeMarketOrder(executor, applicationId, actorUserId)).rejects.toThrow('orderId must be a UUID v7')
        expect(executor.query).not.toHaveBeenCalled()
    })

    it('writes one fill per UUID v7 settlement key and replays only an identical fill', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([fillRow]).mockResolvedValueOnce([]).mockResolvedValueOnce([fillRow])

        await expect(createRuntimeMarketFill(executor, fillInput)).resolves.toEqual({ created: true, fill: fillRow })
        await expect(createRuntimeMarketFill(executor, fillInput)).resolves.toEqual({ created: false, fill: fillRow })

        const [insertSql, insertParams] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(insertSql).toContain('INSERT INTO "applications"."obj_runtime_market_fills"')
        expect(insertSql).toContain('ON CONFLICT ("settlement_key") DO NOTHING')
        expect(insertSql).toContain('RETURNING "id" AS "id"')
        expect(insertParams).toEqual([settlementKey, applicationId, null, 'SOL', 'ALLOY', 'CREDITS', orderId, secondOrderId, '12000', '1'])
        expect(executor.query.mock.calls[2][0]).toContain('WHERE "settlement_key" = $1')
    })

    it('rejects a reused settlement key with different immutable fill data', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...fillRow, quantity: '2' }])

        await expect(createRuntimeMarketFill(executor, fillInput)).rejects.toBeInstanceOf(RuntimeMarketFillSettlementConflictError)
    })

    it('allocates the next event sequence and inserts the event in a savepoint transaction', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([{ eventSequence: '1' }]).mockResolvedValueOnce([eventRow])

        await expect(appendRuntimeMarketOrderEvent(executor, eventInput)).resolves.toEqual(eventRow)

        const [incrementSql, incrementParams] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(incrementSql).toContain('SET "event_sequence" = "event_sequence" + 1')
        expect(incrementSql).toContain('RETURNING "event_sequence" AS "eventSequence"')
        expect(incrementParams).toEqual([applicationId, orderId])

        const [insertSql, insertParams] = executor.query.mock.calls[1] as [string, unknown[]]
        expect(insertSql).toContain('INSERT INTO "applications"."obj_runtime_market_order_events"')
        expect(insertSql).toContain('VALUES ($1, $2, $3, $4, $5, $6::jsonb)')
        expect(insertSql).toContain('RETURNING "id" AS "id"')
        expect(insertParams).toEqual([
            applicationId,
            orderId,
            '1',
            'order.partially_filled',
            actorUserId,
            JSON.stringify(eventInput.eventPayload)
        ])
        expect(executor.transaction).toHaveBeenCalledTimes(1)
    })

    it('rolls back the event-sequence increment when INSERT RETURNING has no row', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([{ eventSequence: '1' }]).mockResolvedValueOnce([])

        await expect(appendRuntimeMarketOrderEvent(executor, eventInput)).rejects.toBeInstanceOf(RuntimeMarketOrderIntegrityError)
        expect(executor.query).toHaveBeenCalledTimes(2)
        expect(executor.transaction).toHaveBeenCalledTimes(1)
    })
})
