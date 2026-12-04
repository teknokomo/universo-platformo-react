import { AsyncLocalStorage } from 'node:async_hooks'
import { type DbTransactionOutcome, type DbTransactionOutcomeHook } from '@universo-react/utils/database'

type TransactionOutcome<T> = { status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown }

export type RlsOperationFailure = { kind: 'database'; reason: unknown } | { kind: 'transaction'; reason: unknown }

type TransactionFailure = {
    failed: boolean
    reason: unknown
}

export interface TransactionOutcomeHookRegistry {
    register(hook: DbTransactionOutcomeHook, key?: string): void
    hasKey(key: string): boolean
    seal(): void
    mergeInto(parent: TransactionOutcomeHookRegistry): void
    finalize(outcome: DbTransactionOutcome): Promise<void>
    hasHooks(): boolean
}

export interface RlsOperationScope {
    closeAdmission(): void
    closeAndDrain(): Promise<RlsOperationFailure[]>
    isClosed(): boolean
    registerTransactionOutcomeHook(hook: DbTransactionOutcomeHook, key?: string): void
    hasTransactionOutcomeHooks(): boolean
    finalizeTransactionOutcome(outcome: DbTransactionOutcome): Promise<void>
    mergeTransactionOutcomeHooksInto(parent: RlsOperationScope): void
    recordFailure(error: unknown): void
    run<T>(operation: () => Promise<T>): Promise<T>
    runSerializedTransaction<T>(
        operation: () => Promise<T>,
        runWithLease?: <TResult>(operation: () => Promise<TResult>) => Promise<TResult>
    ): { outcome: Promise<TransactionOutcome<T>>; promise: Promise<T> }
}

const activeOperationScope = new AsyncLocalStorage<RlsOperationScope>()
const outcomeHookRegistries = new WeakMap<object, TransactionOutcomeHookRegistry>()

type RegisteredTransactionOutcomeHook = { hook: DbTransactionOutcomeHook; key?: string }
type InternalOutcomeHookRegistry = TransactionOutcomeHookRegistry & {
    addMergedHook(registered: RegisteredTransactionOutcomeHook): void
}

function createOutcomeHookFinalizationError(failures: readonly unknown[]): Error & { failures: readonly unknown[] } {
    const error = new Error(`${failures.length} transaction outcome hook${failures.length === 1 ? '' : 's'} failed`) as Error & {
        failures: readonly unknown[]
    }
    error.name = 'DbTransactionOutcomeHookError'
    error.failures = failures
    return error
}

function getSafeErrorType(error: unknown): string {
    const candidate = error instanceof Error ? error.name : typeof error
    return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(candidate) ? candidate : 'Error'
}

/** Creates a transaction outcome registry with savepoint-aware deduplication. */
export function createTransactionOutcomeHookRegistry(parent?: TransactionOutcomeHookRegistry): TransactionOutcomeHookRegistry {
    let state: 'open' | 'sealed' | 'merged' | 'finalized' = 'open'
    const hooks: RegisteredTransactionOutcomeHook[] = []
    const keys = new Set<string>()

    const addMergedHook = ({ hook, key }: RegisteredTransactionOutcomeHook) => {
        if (state === 'finalized' || state === 'merged') {
            throw new Error(`Cannot merge transaction outcome hooks into a ${state} scope`)
        }
        if (key !== undefined && (keys.has(key) || parent?.hasKey(key))) return
        if (key !== undefined) keys.add(key)
        hooks.push({ hook, ...(key !== undefined ? { key } : {}) })
    }

    const registry: InternalOutcomeHookRegistry = {
        addMergedHook,
        register(hook, key) {
            if (state !== 'open') throw new Error('Transaction outcome hook scope is closed')
            if (key !== undefined && (keys.has(key) || parent?.hasKey(key))) return
            if (key !== undefined) keys.add(key)
            hooks.push({ hook, ...(key !== undefined ? { key } : {}) })
        },
        hasKey(key) {
            return keys.has(key) || Boolean(parent?.hasKey(key))
        },
        seal() {
            if (state === 'open') state = 'sealed'
        },
        mergeInto(target) {
            if (state === 'merged' || state === 'finalized') {
                throw new Error(`Cannot merge transaction outcome hooks from a ${state} scope`)
            }
            const internalTarget = target as InternalOutcomeHookRegistry
            for (const registered of hooks) {
                if (typeof internalTarget.addMergedHook === 'function') internalTarget.addMergedHook(registered)
                else target.register(registered.hook, registered.key)
            }
            hooks.length = 0
            state = 'merged'
        },
        async finalize(outcome) {
            if (state === 'merged' || state === 'finalized') {
                throw new Error(`Cannot finalize transaction outcome hooks from a ${state} scope`)
            }
            state = 'finalized'
            const failures: unknown[] = []
            for (const { hook } of hooks) {
                try {
                    await hook(outcome)
                } catch (error) {
                    failures.push(error)
                }
            }
            hooks.length = 0
            if (failures.length > 0) {
                if (outcome.status === 'committed') {
                    // The database mutation is already durable. Returning an error
                    // here would encourage callers to retry and duplicate it.
                    console.error('[Database] Transaction outcome hooks failed after confirmed commit', {
                        failureCount: failures.length,
                        errorTypes: failures.map(getSafeErrorType)
                    })
                    return
                }
                throw createOutcomeHookFinalizationError(failures)
            }
        },
        hasHooks() {
            return hooks.length > 0
        }
    }

    return registry
}

/** Returns the transaction scope inherited by the current async call chain. */
export function getActiveRlsOperationScope(): RlsOperationScope | undefined {
    return activeOperationScope.getStore()
}

/** Runs transaction work with its operation scope available to request-bound session queries. */
export function runWithRlsOperationScope<T>(scope: RlsOperationScope, operation: () => Promise<T>): Promise<T> {
    return activeOperationScope.run(scope, operation)
}

/** Runs a session query in the active transaction scope, or in the request scope outside a transaction. */
export function runInRlsOperationScope<T>(fallbackScope: RlsOperationScope, operation: () => Promise<T>): Promise<T> {
    const scope = activeOperationScope.getStore() ?? fallbackScope
    return scope.run(async () => {
        try {
            return await operation()
        } catch (error) {
            scope.recordFailure(error)
            throw error
        }
    })
}

/** Serializes transaction lifetimes while leaving ordinary queries concurrent. */
export function createSerialQueue() {
    let tail = Promise.resolve()

    return async <T>(operation: () => Promise<T>): Promise<T> => {
        const previous = tail
        let release!: () => void
        tail = new Promise<void>((resolve) => {
            release = resolve
        })
        await previous
        try {
            return await operation()
        } finally {
            release()
        }
    }
}

/** Tracks query work, fences parent queries outside savepoint lifetimes, and drains admitted work. */
export function createRlsOperationScope(
    options: { trackTransactionFailures?: boolean; parent?: RlsOperationScope } = {}
): RlsOperationScope {
    let acceptingOperations = true
    let activeOperations = 0
    let activeQueries = 0
    let queuedTransactions = 0
    const operationFailures: RlsOperationFailure[] = []
    const transactionFailures: TransactionFailure[] = []
    let resolveOperationsDrained: (() => void) | null = null
    let resolveQueriesDrained: (() => void) | null = null
    let drainPromise: Promise<RlsOperationFailure[]> | null = null
    const resolveQueryWaiters: Array<() => void> = []
    const runTransactionQueue = createSerialQueue()
    const trackTransactionFailures = options.trackTransactionFailures !== false
    const outcomeHookRegistry = createTransactionOutcomeHookRegistry(options.parent ? outcomeHookRegistries.get(options.parent) : undefined)

    const notifyOperationsDrained = () => {
        if (activeOperations !== 0) return
        const resolve = resolveOperationsDrained
        resolveOperationsDrained = null
        resolve?.()
    }

    const notifyQueriesDrained = () => {
        if (activeQueries !== 0) return
        const resolve = resolveQueriesDrained
        resolveQueriesDrained = null
        resolve?.()
    }

    const notifyQueryWaiters = () => {
        if (queuedTransactions !== 0) return
        for (const resolve of resolveQueryWaiters.splice(0)) resolve()
    }

    const waitForQuerySlot = async () => {
        while (queuedTransactions > 0) {
            await new Promise<void>((resolve) => resolveQueryWaiters.push(resolve))
        }
    }

    const waitForQueriesToDrain = async () => {
        while (activeQueries > 0) {
            await new Promise<void>((resolve) => {
                resolveQueriesDrained = resolve
            })
        }
    }

    const scope: RlsOperationScope = {
        closeAdmission: () => {
            acceptingOperations = false
            outcomeHookRegistry.seal()
        },
        closeAndDrain: (): Promise<RlsOperationFailure[]> => {
            acceptingOperations = false
            outcomeHookRegistry.seal()
            if (!drainPromise) {
                drainPromise = (async () => {
                    while (activeOperations > 0) {
                        await new Promise<void>((resolve) => {
                            resolveOperationsDrained = resolve
                        })
                    }
                    return [
                        ...operationFailures,
                        ...transactionFailures
                            .filter((failure) => failure.failed)
                            .map((failure) => ({ kind: 'transaction' as const, reason: failure.reason }))
                    ]
                })()
            }
            return drainPromise
        },
        isClosed: () => !acceptingOperations,
        registerTransactionOutcomeHook: (hook: DbTransactionOutcomeHook, key?: string) => outcomeHookRegistry.register(hook, key),
        hasTransactionOutcomeHooks: () => outcomeHookRegistry.hasHooks(),
        finalizeTransactionOutcome: (outcome: DbTransactionOutcome) => outcomeHookRegistry.finalize(outcome),
        mergeTransactionOutcomeHooksInto: (parent: RlsOperationScope) => {
            const parentRegistry = outcomeHookRegistries.get(parent)
            if (!parentRegistry) throw new Error('RLS operation scope has no transaction outcome registry')
            outcomeHookRegistry.mergeInto(parentRegistry)
        },
        recordFailure: (error: unknown) => operationFailures.push({ kind: 'database', reason: error }),
        run: async <T>(operation: () => Promise<T>): Promise<T> => {
            if (!acceptingOperations) throw new Error('RLS transaction scope is closed')
            activeOperations += 1
            try {
                do {
                    await waitForQuerySlot()
                } while (queuedTransactions > 0)
                activeQueries += 1
                try {
                    return await operation()
                } finally {
                    activeQueries -= 1
                    notifyQueriesDrained()
                }
            } finally {
                activeOperations -= 1
                notifyOperationsDrained()
            }
        },
        runSerializedTransaction: <T>(
            operation: () => Promise<T>,
            runWithLease: <TResult>(leasedOperation: () => Promise<TResult>) => Promise<TResult> = (leasedOperation) => leasedOperation()
        ) => {
            if (!acceptingOperations) {
                const reason = new Error('RLS transaction scope is closed')
                const outcome = Promise.resolve<TransactionOutcome<T>>({ status: 'rejected', reason })
                return {
                    outcome,
                    promise: Promise.reject<T>(reason)
                }
            }

            const failure: TransactionFailure = { failed: false, reason: undefined }
            if (trackTransactionFailures) transactionFailures.push(failure)
            activeOperations += 1
            queuedTransactions += 1

            let resolveOutcome!: (result: TransactionOutcome<T>) => void
            let executionStarted = false
            let settled = false
            const outcome = new Promise<TransactionOutcome<T>>((resolve) => {
                resolveOutcome = resolve
            })

            const settle = (result: TransactionOutcome<T>) => {
                if (settled) return
                settled = true
                if (result.status === 'rejected') {
                    failure.failed = true
                    failure.reason = result.reason
                }
                activeOperations -= 1
                notifyOperationsDrained()
                resolveOutcome(result)
            }

            const execute = () => {
                executionStarted = true
                const execution = runTransactionQueue(async () => {
                    await waitForQueriesToDrain()
                    try {
                        return await operation()
                    } finally {
                        queuedTransactions -= 1
                        notifyQueryWaiters()
                    }
                })
                void execution.then(
                    (value) => settle({ status: 'fulfilled', value }),
                    (reason: unknown) => settle({ status: 'rejected', reason })
                )
                return outcome
            }

            let leasedOutcome: Promise<TransactionOutcome<T>>
            try {
                leasedOutcome = Promise.resolve(runWithLease(execute)).catch((reason: unknown) => {
                    if (!executionStarted) {
                        queuedTransactions -= 1
                        notifyQueryWaiters()
                    }
                    settle({ status: 'rejected', reason })
                    return { status: 'rejected', reason }
                })
            } catch (reason) {
                queuedTransactions -= 1
                notifyQueryWaiters()
                settle({ status: 'rejected', reason })
                leasedOutcome = Promise.resolve({ status: 'rejected', reason })
            }

            return {
                outcome: leasedOutcome,
                promise: leasedOutcome.then((result) => {
                    if (result.status === 'rejected') throw result.reason
                    return result.value
                })
            }
        }
    }

    outcomeHookRegistries.set(scope, outcomeHookRegistry)
    return scope
}
