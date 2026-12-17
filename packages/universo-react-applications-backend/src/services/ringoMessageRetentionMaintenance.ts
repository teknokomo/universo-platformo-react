import type { DbExecutor } from '@universo-react/utils'
import { deleteExpiredRingoReadBuckets, redactExpiredRingoMessages } from '../persistence/ringoPolicyStore'

const CLEANUP_BATCH_SIZE = 500
const DEFAULT_CLEANUP_INTERVAL_MS = 15 * 60 * 1000

export async function runRingoMessageRetentionCleanup(executor: DbExecutor): Promise<number> {
    let redactedCount = 0

    for (;;) {
        const batchCount = await redactExpiredRingoMessages(executor, CLEANUP_BATCH_SIZE)
        redactedCount += batchCount
        if (batchCount < CLEANUP_BATCH_SIZE) break
    }

    for (;;) {
        const deletedCount = await deleteExpiredRingoReadBuckets(executor, CLEANUP_BATCH_SIZE)
        if (deletedCount < CLEANUP_BATCH_SIZE) return redactedCount
    }
}

export type RingoMessageRetentionCleanupHandle = { stop: () => Promise<void> }

export function startRingoMessageRetentionCleanup(
    getExecutor: () => DbExecutor,
    options: {
        intervalMs?: number
        onCleanup?: (redactedCount: number) => void
        onError?: (error: unknown) => void
    } = {}
): RingoMessageRetentionCleanupHandle {
    const intervalMs = options.intervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS
    let stopped = false
    let activeRun: Promise<void> | null = null

    const run = (): Promise<void> => {
        if (stopped || activeRun) return activeRun ?? Promise.resolve()
        activeRun = runRingoMessageRetentionCleanup(getExecutor())
            .then((redactedCount) => options.onCleanup?.(redactedCount))
            .catch((error: unknown) => options.onError?.(error))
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
