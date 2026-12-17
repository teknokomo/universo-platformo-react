import type { DbExecutor } from '@universo-react/utils'
import { createRuntimeCommandOutboxRoomDelivery } from '../realtime/runtimeCommandOutboxRoomDelivery'
import {
    createRuntimeCommandOutboxDispatcher,
    type RuntimeCommandOutboxDispatchBatchResult,
    type RuntimeCommandOutboxDispatcherOptions
} from '../realtime/runtimeCommandOutboxDispatcher'

const DEFAULT_INTERVAL_MS = 1000
const DEFAULT_DISPATCH_OPTIONS: Omit<RuntimeCommandOutboxDispatcherOptions, 'executor' | 'applyIdempotently'> = {
    batchSize: 25,
    leaseMs: 30_000,
    maxAttempts: 12,
    baseBackoffMs: 500,
    maxBackoffMs: 60_000
}

export interface RuntimeCommandOutboxMaintenanceHandle {
    stop: () => Promise<void>
}

export interface RuntimeCommandOutboxPollingOptions {
    intervalMs?: number
    onBatch?: (result: RuntimeCommandOutboxDispatchBatchResult) => void
    onError?: (error: unknown) => void
}

export interface RuntimeCommandOutboxDispatcherLike {
    dispatchBatch: () => Promise<RuntimeCommandOutboxDispatchBatchResult>
}

const isValidInterval = (value: number): boolean => Number.isSafeInteger(value) && value >= 100 && value <= 60_000

/** Starts bounded single-flight polling and runs one recovery batch immediately. */
export const startRuntimeCommandOutboxPolling = (
    dispatcher: RuntimeCommandOutboxDispatcherLike,
    options: RuntimeCommandOutboxPollingOptions = {}
): RuntimeCommandOutboxMaintenanceHandle => {
    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    if (!isValidInterval(intervalMs)) throw new Error('INVALID_RUNTIME_COMMAND_OUTBOX_POLL_INTERVAL')

    let stopped = false
    let activeRun: Promise<void> | null = null

    const run = (): Promise<void> => {
        if (stopped) return Promise.resolve()
        if (activeRun) return activeRun

        activeRun = dispatcher
            .dispatchBatch()
            .then((result) => {
                try {
                    options.onBatch?.(result)
                } catch {
                    // Observability callbacks must never interrupt durable dispatch.
                }
            })
            .catch((error: unknown) => {
                try {
                    options.onError?.(error)
                } catch {
                    // Observability callbacks must never create an unhandled rejection.
                }
            })
            .finally(() => {
                activeRun = null
            })

        return activeRun
    }

    const timer = setInterval(() => void run(), intervalMs)
    timer.unref?.()
    void run()

    return {
        async stop() {
            stopped = true
            clearInterval(timer)
            await activeRun
        }
    }
}

/** Starts the Platformo-owned outbox recovery loop after realtime room registration. */
export const startRuntimeCommandOutboxMaintenance = (
    getExecutor: () => DbExecutor,
    options: RuntimeCommandOutboxPollingOptions = {}
): RuntimeCommandOutboxMaintenanceHandle => {
    const dispatcher = createRuntimeCommandOutboxDispatcher({
        ...DEFAULT_DISPATCH_OPTIONS,
        executor: getExecutor(),
        applyIdempotently: createRuntimeCommandOutboxRoomDelivery()
    })

    return startRuntimeCommandOutboxPolling(dispatcher, options)
}
