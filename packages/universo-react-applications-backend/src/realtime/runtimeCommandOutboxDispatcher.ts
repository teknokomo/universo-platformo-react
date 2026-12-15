import type { DbExecutor } from '@universo-react/utils'
import { RuntimeCommandOutboxRoomDeliveryError } from './runtimeCommandOutboxRoomDelivery'
import {
    createRuntimeCommandOutboxStore,
    type ClaimedRuntimeCommandOutboxEvent,
    type RuntimeCommandOutboxDispatchEvent
} from './runtimeCommandOutboxStore'

export interface RuntimeCommandOutboxDispatcherOptions {
    executor: DbExecutor
    /** Must apply idempotently using event.id or event.operationId as its deduplication key. */
    applyIdempotently: (event: RuntimeCommandOutboxDispatchEvent) => Promise<void>
    batchSize: number
    leaseMs: number
    maxAttempts: number
    baseBackoffMs: number
    maxBackoffMs: number
}

export interface RuntimeCommandOutboxDispatchBatchResult {
    claimed: number
    acknowledged: number
    retryScheduled: number
    dead: number
    stale: number
}

const MAX_ATTEMPTS = 20
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000

const validateOptions = (options: RuntimeCommandOutboxDispatcherOptions): void => {
    if (
        !Number.isSafeInteger(options.batchSize) ||
        options.batchSize < 1 ||
        options.batchSize > 100 ||
        !Number.isSafeInteger(options.leaseMs) ||
        options.leaseMs < 1000 ||
        options.leaseMs > 5 * 60 * 1000 ||
        !Number.isSafeInteger(options.maxAttempts) ||
        options.maxAttempts < 1 ||
        options.maxAttempts > MAX_ATTEMPTS ||
        !Number.isSafeInteger(options.baseBackoffMs) ||
        options.baseBackoffMs < 1 ||
        !Number.isSafeInteger(options.maxBackoffMs) ||
        options.maxBackoffMs < options.baseBackoffMs ||
        options.maxBackoffMs > MAX_BACKOFF_MS
    ) {
        throw new Error('INVALID_RUNTIME_COMMAND_OUTBOX_DISPATCHER_OPTIONS')
    }
}

const calculateBackoffMs = (attemptCount: number, baseBackoffMs: number, maxBackoffMs: number): number => {
    const exponent = Math.min(Math.max(attemptCount - 1, 0), 30)
    return Math.min(maxBackoffMs, baseBackoffMs * 2 ** exponent)
}

const toDispatchEvent = (event: ClaimedRuntimeCommandOutboxEvent): RuntimeCommandOutboxDispatchEvent => ({
    id: event.id,
    operationId: event.operationId,
    applicationId: event.applicationId,
    workspaceId: event.workspaceId,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    eventType: event.eventType,
    payload: event.payload,
    createdAt: event.createdAt,
    trustedActorId: event.trustedActorId
})

/**
 * Builds a bounded at-least-once dispatcher. The room adapter receives only
 * the safe event DTO plus a transient receipt-derived actor id for private
 * product routing; that id is not part of the outbox payload or event JSON.
 */
export const createRuntimeCommandOutboxDispatcher = (options: RuntimeCommandOutboxDispatcherOptions) => {
    validateOptions(options)
    const store = createRuntimeCommandOutboxStore(options.executor)

    return {
        async dispatchBatch(): Promise<RuntimeCommandOutboxDispatchBatchResult> {
            const claimed = await store.claimBatch({
                limit: options.batchSize,
                leaseMs: options.leaseMs,
                maxAttempts: options.maxAttempts
            })
            const result: RuntimeCommandOutboxDispatchBatchResult = {
                claimed: claimed.length,
                acknowledged: 0,
                retryScheduled: 0,
                dead: 0,
                stale: 0
            }

            for (const event of claimed) {
                try {
                    await options.applyIdempotently(toDispatchEvent(event))
                } catch (error) {
                    const noActiveRoom = error instanceof RuntimeCommandOutboxRoomDeliveryError && error.code === 'NO_ACTIVE_ROOM'
                    const safeCode = noActiveRoom ? 'NO_ACTIVE_ROOM' : 'ROOM_APPLY_FAILED'
                    const delayMs = noActiveRoom
                        ? Math.min(Math.max(30_000, options.baseBackoffMs), options.maxBackoffMs)
                        : calculateBackoffMs(event.attemptCount, options.baseBackoffMs, options.maxBackoffMs)
                    const retryResult = await store.scheduleRetry({
                        eventId: event.id,
                        leaseToken: event.leaseToken,
                        safeCode,
                        delayMs,
                        maxAttempts: options.maxAttempts
                    })
                    if (retryResult === 'retry_scheduled') result.retryScheduled += 1
                    else if (retryResult === 'dead') result.dead += 1
                    else result.stale += 1
                    continue
                }

                const acknowledged = await store.acknowledge(event.id, event.leaseToken)
                if (acknowledged) result.acknowledged += 1
                else result.stale += 1
            }

            return result
        }
    }
}
