import {
    compareAndSetRuntimeMarketBookState,
    loadRuntimeMarketBookState,
    RuntimeMarketBookStateStoreError
} from '../../persistence/runtimeMarketBookStateStore'
import { createMockDbExecutor } from '../utils/dbMocks'

const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const workspaceId = '019ccefc-2f7b-7b36-82f4-85cdb1312269'
const stateId = '019ccefc-2f7b-7b36-82f4-85cdb131226a'

const scope = {
    applicationId,
    workspaceId,
    marketCode: 'SOL',
    assetCode: 'ALLOY',
    currencyCode: 'CREDITS'
}

const nextState = {
    bookScopeKey: 'app/workspace/SOL/ALLOY/CREDITS',
    revision: 1,
    nextSequence: 2,
    lastTransitionAtMs: 42,
    orders: [],
    operations: []
}

describe('runtime market book state store', () => {
    it('loads one scoped JSON state and returns null when no book exists', async () => {
        const { executor } = createMockDbExecutor()
        executor.query
            .mockResolvedValueOnce([{ id: stateId, state: { ...nextState, revision: 4 }, revision: '4' }])
            .mockResolvedValueOnce([])

        await expect(loadRuntimeMarketBookState(executor, scope)).resolves.toEqual({
            state: { ...nextState, revision: 4 },
            revision: 4
        })
        await expect(loadRuntimeMarketBookState(executor, scope)).resolves.toBeNull()
        const [sql, parameters] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('FROM "applications"."obj_runtime_market_book_states"')
        expect(sql).toContain('"workspace_scope" = $2')
        expect(parameters).toEqual([applicationId, workspaceId, 'SOL', 'ALLOY', 'CREDITS'])
    })

    it('creates revision one for a missing book with a transaction-scoped lock', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        txExecutor.query.mockImplementation(async (sql: string, parameters?: unknown[]) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.includes('INSERT INTO "applications"."obj_runtime_market_book_states"')) {
                return [{ id: stateId, state: JSON.parse(String(parameters?.[6])), revision: String(parameters?.[7]) }]
            }
            throw new Error(`Unexpected market-book test query: ${sql}`)
        })

        await expect(
            compareAndSetRuntimeMarketBookState(executor, {
                scope,
                expectedRevision: 0,
                nextState
            })
        ).resolves.toEqual({ state: nextState, revision: 1 })

        const insertCall = txExecutor.query.mock.calls.find(([sql]) =>
            sql.includes('INSERT INTO "applications"."obj_runtime_market_book_states"')
        )
        expect(insertCall?.[0]).toContain('ON CONFLICT')
        expect(insertCall?.[0]).toContain('"state"')
        expect(insertCall?.[1]).toEqual([
            expect.any(String),
            applicationId,
            workspaceId,
            'SOL',
            'ALLOY',
            'CREDITS',
            JSON.stringify(nextState),
            1
        ])
        expect(executor.transaction).toHaveBeenCalledTimes(1)
    })

    it('can persist state inside a caller transaction alongside order-book writes', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        txExecutor.query.mockImplementation(async (sql: string, parameters?: unknown[]) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.includes('INSERT INTO "applications"."obj_runtime_market_book_states"')) {
                return [{ id: stateId, state: JSON.parse(String(parameters?.[6])), revision: String(parameters?.[7]) }]
            }
            if (sql.includes('INSERT INTO "applications"."obj_runtime_market_orders"')) return []
            throw new Error(`Unexpected market-book test query: ${sql}`)
        })

        await executor.transaction(async (transaction) => {
            await compareAndSetRuntimeMarketBookState(transaction, { scope, expectedRevision: 0, nextState })
            await transaction.query('INSERT INTO "applications"."obj_runtime_market_orders" DEFAULT VALUES')
        })

        expect(txExecutor.transaction).toHaveBeenCalledTimes(1)
        expect(txExecutor.query.mock.calls.map(([sql]) => sql)).toEqual(
            expect.arrayContaining([
                expect.stringContaining('obj_runtime_market_book_states'),
                expect.stringContaining('obj_runtime_market_orders')
            ])
        )
    })

    it('updates only when the expected revision matches and leaves conflicting state unchanged', async () => {
        const { executor, txExecutor } = createMockDbExecutor()
        const updateState = { ...nextState, revision: 6 }
        txExecutor.query.mockImplementation(async (sql: string, parameters?: unknown[]) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.startsWith('UPDATE "applications"."obj_runtime_market_book_states"')) {
                expect(parameters?.[7]).toBe(5)
                return [{ id: stateId, state: JSON.parse(String(parameters?.[5])), revision: String(parameters?.[6]) }]
            }
            throw new Error(`Unexpected market-book test query: ${sql}`)
        })

        await expect(
            compareAndSetRuntimeMarketBookState(executor, {
                scope,
                expectedRevision: 5,
                nextState: updateState
            })
        ).resolves.toEqual({ state: updateState, revision: 6 })

        const updateCall = txExecutor.query.mock.calls.find(([sql]) =>
            sql.startsWith('UPDATE "applications"."obj_runtime_market_book_states"')
        )
        expect(updateCall?.[0]).toContain('"revision" = $8::bigint')
        expect(updateCall?.[0]).toContain('RETURNING')

        const conflict = createMockDbExecutor()
        conflict.txExecutor.query.mockImplementation(async (sql: string) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.startsWith('UPDATE "applications"."obj_runtime_market_book_states"')) return []
            throw new Error(`Unexpected market-book test query: ${sql}`)
        })
        await expect(
            compareAndSetRuntimeMarketBookState(conflict.executor, {
                scope,
                expectedRevision: 5,
                nextState: updateState
            })
        ).resolves.toBeNull()
    })

    it('rejects invalid scope and a next-state revision that is not expected plus one', async () => {
        const { executor } = createMockDbExecutor()

        await expect(loadRuntimeMarketBookState(executor, { ...scope, assetCode: 'bad code' })).rejects.toBeInstanceOf(
            RuntimeMarketBookStateStoreError
        )
        await expect(
            compareAndSetRuntimeMarketBookState(executor, {
                scope,
                expectedRevision: 0,
                nextState: { ...nextState, revision: 2 }
            })
        ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
        expect(executor.transaction).not.toHaveBeenCalled()
    })
})
