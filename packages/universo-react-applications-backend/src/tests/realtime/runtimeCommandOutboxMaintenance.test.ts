import { startRuntimeCommandOutboxPolling, type RuntimeCommandOutboxDispatcherLike } from '../../services/runtimeCommandOutboxMaintenance'

const EMPTY_BATCH = { claimed: 0, acknowledged: 0, retryScheduled: 0, dead: 0, stale: 0 }

describe('runtime command outbox polling maintenance', () => {
    afterEach(() => {
        jest.useRealTimers()
        jest.restoreAllMocks()
    })

    it('runs recovery immediately and serializes overlapping timer ticks', async () => {
        jest.useFakeTimers()
        let completeRun: ((value: typeof EMPTY_BATCH) => void) | undefined
        let calls = 0
        const dispatchBatch = jest.fn(() => {
            calls += 1
            if (calls > 1) return Promise.resolve(EMPTY_BATCH)
            return new Promise<typeof EMPTY_BATCH>((resolve) => {
                completeRun = resolve
            })
        })
        const dispatcher: RuntimeCommandOutboxDispatcherLike = { dispatchBatch }
        const maintenance = startRuntimeCommandOutboxPolling(dispatcher, { intervalMs: 250 })

        expect(dispatchBatch).toHaveBeenCalledTimes(1)
        await jest.advanceTimersByTimeAsync(1000)
        expect(dispatchBatch).toHaveBeenCalledTimes(1)

        completeRun?.(EMPTY_BATCH)
        await Promise.resolve()
        await jest.advanceTimersByTimeAsync(250)
        expect(dispatchBatch).toHaveBeenCalledTimes(2)

        await maintenance.stop()
    })

    it('retries on later ticks after a failed batch and reports only the error object to the callback', async () => {
        jest.useFakeTimers()
        const error = new Error('database password=private')
        const dispatchBatch = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(EMPTY_BATCH)
        const onError = jest.fn()
        const onBatch = jest.fn()
        const maintenance = startRuntimeCommandOutboxPolling({ dispatchBatch }, { intervalMs: 250, onError, onBatch })

        await Promise.resolve()
        await Promise.resolve()
        expect(onError).toHaveBeenCalledWith(error)
        expect(onBatch).not.toHaveBeenCalled()

        await jest.advanceTimersByTimeAsync(250)
        expect(onBatch).toHaveBeenCalledWith(EMPTY_BATCH)

        await maintenance.stop()
    })

    it('stops polling and waits for the active batch to settle', async () => {
        jest.useFakeTimers()
        let finish: (() => void) | undefined
        const dispatchBatch = jest.fn(
            () =>
                new Promise<typeof EMPTY_BATCH>((resolve) => {
                    finish = () => resolve(EMPTY_BATCH)
                })
        )
        const maintenance = startRuntimeCommandOutboxPolling({ dispatchBatch }, { intervalMs: 250 })

        let stopped = false
        const stoppedPromise = maintenance.stop().then(() => {
            stopped = true
        })
        await Promise.resolve()
        expect(stopped).toBe(false)
        finish?.()
        await stoppedPromise

        await jest.advanceTimersByTimeAsync(1000)
        expect(dispatchBatch).toHaveBeenCalledTimes(1)
        expect(stopped).toBe(true)
    })

    it('rejects intervals outside the bounded polling range', () => {
        const dispatcher: RuntimeCommandOutboxDispatcherLike = { dispatchBatch: jest.fn().mockResolvedValue(EMPTY_BATCH) }

        expect(() => startRuntimeCommandOutboxPolling(dispatcher, { intervalMs: 99 })).toThrow(
            'INVALID_RUNTIME_COMMAND_OUTBOX_POLL_INTERVAL'
        )
        expect(() => startRuntimeCommandOutboxPolling(dispatcher, { intervalMs: 60_001 })).toThrow(
            'INVALID_RUNTIME_COMMAND_OUTBOX_POLL_INTERVAL'
        )
        expect(dispatcher.dispatchBatch).not.toHaveBeenCalled()
    })
})
