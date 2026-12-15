import { generateUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import { createRuntimeCommandOutboxDispatcher } from '../../realtime/runtimeCommandOutboxDispatcher'
import { RuntimeCommandOutboxRoomDeliveryError } from '../../realtime/runtimeCommandOutboxRoomDelivery'

const buildClaimedRow = (attemptCount: number) => ({
    id: generateUuidV7(),
    operationId: generateUuidV7(),
    applicationId: generateUuidV7(),
    workspaceId: generateUuidV7(),
    aggregateType: 'ship',
    aggregateId: 'ship-42',
    eventType: 'ship.updated',
    payload: { status: 'docked' },
    status: 'claimed',
    attemptCount,
    nextAttemptAt: '2026-12-05T00:00:00.000Z',
    leaseToken: generateUuidV7(),
    leaseExpiresAt: '2026-12-05T00:01:00.000Z',
    lastErrorCode: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    deliveredAt: null
})

const createExecutor = (runQuery: (sql: string, parameters?: unknown[]) => Promise<unknown[]>) => {
    const query = jest.fn(runQuery)
    let executor: DbExecutor
    executor = {
        query: async <T>(sql: string, parameters?: unknown[]) => (await query(sql, parameters)) as T[],
        transaction: async <T>(callback: (transactionExecutor: DbExecutor) => Promise<T>) => callback(executor),
        isReleased: () => false
    }
    return { executor, query }
}

const buildDispatcherOptions = (executor: DbExecutor, applyIdempotently: (event: { id: string }) => Promise<void>) => ({
    executor,
    applyIdempotently,
    batchSize: 5,
    leaseMs: 30_000,
    maxAttempts: 3,
    baseBackoffMs: 500,
    maxBackoffMs: 2_000
})

describe('runtime command outbox dispatcher', () => {
    it('acknowledges only after idempotent room application succeeds', async () => {
        const claimedRow = buildClaimedRow(1)
        const events: string[] = []
        const { executor } = createExecutor(async (sql) => {
            if (sql.includes('WITH claim_candidates')) return [claimedRow]
            if (sql.includes("SET status = 'delivered'")) {
                events.push('acknowledged')
                return [{ id: claimedRow.id }]
            }
            return []
        })

        const dispatcher = createRuntimeCommandOutboxDispatcher(
            buildDispatcherOptions(executor, async (event) => {
                expect(event.id).toBe(claimedRow.id)
                expect(event).not.toHaveProperty('leaseToken')
                events.push('applied')
            })
        )

        await expect(dispatcher.dispatchBatch()).resolves.toEqual({
            claimed: 1,
            acknowledged: 1,
            retryScheduled: 0,
            dead: 0,
            stale: 0
        })
        expect(events).toEqual(['applied', 'acknowledged'])
    })

    it('persists only a bounded safe code when room application throws internal data', async () => {
        const claimedRow = buildClaimedRow(2)
        const rawInternalError = 'room failed: token=super-secret user@example.test stack=private'
        let retryParameters: unknown[] | undefined
        const { executor, query } = createExecutor(async (sql, parameters) => {
            if (sql.includes('WITH claim_candidates')) return [claimedRow]
            if (sql.includes('SET status = CASE')) {
                retryParameters = parameters
                return [{ status: 'pending' }]
            }
            return []
        })

        const dispatcher = createRuntimeCommandOutboxDispatcher(
            buildDispatcherOptions(executor, async () => {
                throw new Error(rawInternalError)
            })
        )

        await expect(dispatcher.dispatchBatch()).resolves.toEqual({
            claimed: 1,
            acknowledged: 0,
            retryScheduled: 1,
            dead: 0,
            stale: 0
        })
        expect(retryParameters).toEqual([claimedRow.id, claimedRow.leaseToken, 'ROOM_APPLY_FAILED', 1000, 3])
        expect(JSON.stringify(query.mock.calls)).not.toContain(rawInternalError)
    })

    it('marks an apply failure dead on the final permitted attempt', async () => {
        const claimedRow = buildClaimedRow(3)
        const { executor } = createExecutor(async (sql) => {
            if (sql.includes('WITH claim_candidates')) return [claimedRow]
            if (sql.includes('SET status = CASE')) return [{ status: 'dead' }]
            return []
        })

        const dispatcher = createRuntimeCommandOutboxDispatcher(
            buildDispatcherOptions(executor, async () => {
                throw new Error('temporary room failure')
            })
        )

        await expect(dispatcher.dispatchBatch()).resolves.toMatchObject({ claimed: 1, dead: 1, retryScheduled: 0 })
    })

    it('defers events without an active room without consuming failure attempts', async () => {
        const claimedRow = buildClaimedRow(3)
        let retryParameters: unknown[] | undefined
        const { executor } = createExecutor(async (sql, parameters) => {
            if (sql.includes('WITH claim_candidates')) return [claimedRow]
            if (sql.includes('SET status = CASE')) {
                retryParameters = parameters
                return [{ status: 'pending' }]
            }
            return []
        })
        const dispatcher = createRuntimeCommandOutboxDispatcher(
            buildDispatcherOptions(executor, async () => {
                throw new RuntimeCommandOutboxRoomDeliveryError('NO_ACTIVE_ROOM')
            })
        )

        await expect(dispatcher.dispatchBatch()).resolves.toEqual({
            claimed: 1,
            acknowledged: 0,
            retryScheduled: 1,
            dead: 0,
            stale: 0
        })
        expect(retryParameters).toEqual([claimedRow.id, claimedRow.leaseToken, 'NO_ACTIVE_ROOM', 2000, 3])
    })
})
