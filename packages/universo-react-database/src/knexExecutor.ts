import type { Knex } from 'knex'
import { type DbExecutor, type DbTransactionOutcome } from '@universo-react/utils/database'
import { convertPgBindings } from './pgBindings'
import {
    createTransactionOutcomeHookRegistry,
    createRlsOperationScope,
    getActiveRlsOperationScope,
    runInRlsOperationScope,
    runWithRlsOperationScope,
    type RlsOperationScope,
    type TransactionOutcomeHookRegistry
} from './rlsOperationScope'

function combineTransactionErrors(message: string, errors: unknown[]): unknown {
    if (errors.length === 1) return errors[0]
    const combined = new Error(message) as Error & { failures: unknown[] }
    combined.name = 'AggregateError'
    combined.failures = errors
    if (errors[0] instanceof Error) (combined as Error & { cause?: unknown }).cause = errors[0]
    return combined
}

function getSafeErrorType(error: unknown): string {
    const candidate = error instanceof Error ? error.name : typeof error
    return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(candidate) ? candidate : 'Error'
}

function createRecoveryExecutor(knex: Knex): DbExecutor {
    return createKnexExecutor(knex)
}

async function releasePoolTransactionConnection(knex: Knex, connection: unknown, discard: boolean): Promise<void> {
    if (discard && connection && typeof connection === 'object') {
        ;(connection as { __knex__disposed?: string }).__knex__disposed = 'Connection transaction outcome is unknown'
    }
    await knex.client.releaseConnection(connection)
}

type PoolTransactionExecutor = DbExecutor & {
    getTransactionFailure(): unknown
    hasTransactionFailure(): boolean
}

const poolOutcomeHookRegistries = new WeakMap<RlsOperationScope, TransactionOutcomeHookRegistry>()

function createPoolTransactionExecutor(
    knex: Knex,
    connection: unknown,
    outcomeHooks: TransactionOutcomeHookRegistry,
    markParentFailure: (error: unknown) => void,
    nextSavepointName: () => string,
    operationScope: RlsOperationScope,
    operationScopeOwner: object
): PoolTransactionExecutor {
    let transactionFailure: unknown
    let transactionFailed = false

    const getActiveScope = (): RlsOperationScope => {
        const activeScope = getActiveRlsOperationScope()
        return activeScope && operationScopeOwners.get(activeScope) === operationScopeOwner ? activeScope : operationScope
    }

    const executor: PoolTransactionExecutor = {
        query: async <T = unknown>(sql: string, params?: unknown[]) => {
            const { sql: knexSql, bindings } = convertPgBindings(sql, params)
            const activeScope = getActiveScope()
            return activeScope.run(async () => {
                try {
                    const result = await knex.raw(knexSql, bindings as Knex.RawBinding[]).connection(connection)
                    return (result.rows ?? result) as T[]
                } catch (error) {
                    activeScope.recordFailure(error)
                    if (!transactionFailed) transactionFailure = error
                    transactionFailed = true
                    throw error
                }
            })
        },
        transaction: <T>(work: (executor: DbExecutor) => Promise<T>) => {
            const parentScope = getActiveScope()
            const parentHooks = poolOutcomeHookRegistries.get(parentScope) ?? outcomeHooks
            const task = parentScope.runSerializedTransaction(async () => {
                const savepointName = nextSavepointName()
                const childHooks = createTransactionOutcomeHookRegistry(parentHooks)
                const childScope = createOwnedOperationScope(operationScopeOwner, {
                    trackTransactionFailures: false,
                    parent: parentScope
                })
                poolOutcomeHookRegistries.set(childScope, childHooks)
                try {
                    await knex.raw(`SAVEPOINT ${savepointName}`).connection(connection)
                } catch (error) {
                    childHooks.seal()
                    await childScope.closeAndDrain()
                    parentScope.recordFailure(error)
                    markParentFailure(error)
                    throw error
                }

                let result: T
                let callbackError: unknown
                let callbackFailed = false
                let childExecutor!: PoolTransactionExecutor
                try {
                    childExecutor = createPoolTransactionExecutor(
                        knex,
                        connection,
                        childHooks,
                        markParentFailure,
                        nextSavepointName,
                        childScope,
                        operationScopeOwner
                    )
                    result = await runWithRlsOperationScope(childScope, () => work(childExecutor))
                } catch (error) {
                    callbackFailed = true
                    callbackError = error
                }

                const scopeFailures = await childScope.closeAndDrain()
                if (!callbackFailed && childExecutor.hasTransactionFailure()) {
                    callbackFailed = true
                    callbackError = childExecutor.getTransactionFailure()
                }
                if (!callbackFailed && scopeFailures.length > 0) {
                    callbackFailed = true
                    callbackError = scopeFailures[0].reason
                }

                childHooks.seal()
                if (callbackFailed) {
                    let rollbackError: unknown
                    let rollbackToSucceeded = false
                    try {
                        await knex.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`).connection(connection)
                        rollbackToSucceeded = true
                        await knex.raw(`RELEASE SAVEPOINT ${savepointName}`).connection(connection)
                    } catch (error) {
                        rollbackError = error
                        parentScope.recordFailure(error)
                        markParentFailure(error)
                    }

                    const outcome: DbTransactionOutcome = {
                        status: rollbackToSucceeded ? 'rolled_back' : 'unknown',
                        error: combineTransactionErrors('Nested transaction rollback failed', [
                            callbackError,
                            ...(rollbackError !== undefined ? [rollbackError] : [])
                        ])
                    }
                    let hookError: unknown
                    let hookFailed = false
                    try {
                        await childHooks.finalize(outcome)
                    } catch (error) {
                        hookFailed = true
                        hookError = error
                        parentScope.recordFailure(error)
                        markParentFailure(error)
                    }
                    throw combineTransactionErrors('Nested transaction failed', [
                        callbackError,
                        ...(rollbackError !== undefined ? [rollbackError] : []),
                        ...(hookFailed ? [hookError] : [])
                    ])
                }

                try {
                    await knex.raw(`RELEASE SAVEPOINT ${savepointName}`).connection(connection)
                } catch (error) {
                    let rollbackError: unknown
                    let rollbackToSucceeded = false
                    try {
                        await knex.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`).connection(connection)
                        rollbackToSucceeded = true
                        await knex.raw(`RELEASE SAVEPOINT ${savepointName}`).connection(connection)
                    } catch (rollbackFailure) {
                        rollbackError = rollbackFailure
                        parentScope.recordFailure(rollbackFailure)
                        markParentFailure(rollbackFailure)
                    }
                    const outcome: DbTransactionOutcome = {
                        status: rollbackToSucceeded ? 'rolled_back' : 'unknown',
                        error: combineTransactionErrors('Savepoint release failed', [
                            error,
                            ...(rollbackError !== undefined ? [rollbackError] : [])
                        ])
                    }
                    let hookError: unknown
                    let hookFailed = false
                    try {
                        await childHooks.finalize(outcome)
                    } catch (failure) {
                        hookFailed = true
                        hookError = failure
                        parentScope.recordFailure(failure)
                        markParentFailure(failure)
                    }
                    throw combineTransactionErrors('Nested transaction finalization failed', [
                        error,
                        ...(rollbackError !== undefined ? [rollbackError] : []),
                        ...(hookFailed ? [hookError] : [])
                    ])
                }

                childHooks.mergeInto(parentHooks)
                return result!
            })
            return task.promise
        },
        isReleased: () => false,
        getTransactionFailure: () => transactionFailure,
        hasTransactionFailure: () => transactionFailed,
        registerTransactionOutcomeHook: (hook, key) => {
            const activeScope = getActiveScope()
            ;(poolOutcomeHookRegistries.get(activeScope) ?? outcomeHooks).register(hook, key)
        }
    }
    return executor
}

/**
 * Pool-level executor — acquires connections from pool per-query.
 * Transactions pin one pool connection and explicitly manage BEGIN/COMMIT/ROLLBACK
 * so outcome hooks observe the database acknowledgement before the connection is released.
 *
 * All SQL goes through convertPgBindings() so stores can use
 * either PostgreSQL-native $1 placeholders or Knex ? placeholders.
 *
 * USE FOR: non-RLS routes (admin, bootstrap, public endpoints).
 */
export function createKnexExecutor(knex: Knex): DbExecutor {
    return {
        query: async <T = unknown>(sql: string, params?: unknown[]) => {
            const { sql: knexSql, bindings } = convertPgBindings(sql, params)
            const result = await knex.raw(knexSql, bindings as Knex.RawBinding[])
            return (result.rows ?? result) as T[]
        },
        transaction: async <T>(work: (executor: DbExecutor) => Promise<T>) => {
            const connection = await knex.client.acquireConnection()
            const outcomeHooks = createTransactionOutcomeHookRegistry()
            const operationScopeOwner = {}
            const operationScope = createOwnedOperationScope(operationScopeOwner, { trackTransactionFailures: false })
            poolOutcomeHookRegistries.set(operationScope, outcomeHooks)
            let savepointId = 0
            let parentTransactionFailure: unknown
            let parentTransactionFailed = false
            let transactionResult!: T
            let transactionError: unknown
            let transactionFailed = false
            let outcome: DbTransactionOutcome | undefined
            let discardConnection = false

            try {
                await knex.raw('BEGIN').connection(connection)
                const rootExecutor = createPoolTransactionExecutor(
                    knex,
                    connection,
                    outcomeHooks,
                    (error) => {
                        if (!parentTransactionFailed) parentTransactionFailure = error
                        parentTransactionFailed = true
                    },
                    () => `pool_sp_${++savepointId}`,
                    operationScope,
                    operationScopeOwner
                )
                try {
                    transactionResult = await runWithRlsOperationScope(operationScope, () => work(rootExecutor))
                    const scopeFailures = await operationScope.closeAndDrain()
                    if (rootExecutor.hasTransactionFailure()) throw rootExecutor.getTransactionFailure()
                    if (scopeFailures.length > 0) throw scopeFailures[0].reason
                    if (parentTransactionFailed) throw parentTransactionFailure
                } catch (error) {
                    transactionFailed = true
                    transactionError = error
                }

                await operationScope.closeAndDrain()

                outcomeHooks.seal()
                if (transactionFailed) {
                    try {
                        await knex.raw('ROLLBACK').connection(connection)
                        outcome = { status: 'rolled_back', error: transactionError }
                    } catch (rollbackError) {
                        discardConnection = true
                        outcome = {
                            status: 'unknown',
                            error: combineTransactionErrors('Transaction rollback failed', [transactionError, rollbackError])
                        }
                        transactionError = outcome.error
                    }
                } else {
                    try {
                        await knex.raw('COMMIT').connection(connection)
                        outcome = { status: 'committed' }
                    } catch (commitError) {
                        let rollbackError: unknown
                        let rollbackFailed = false
                        try {
                            await knex.raw('ROLLBACK').connection(connection)
                        } catch (error) {
                            rollbackFailed = true
                            rollbackError = error
                            discardConnection = true
                        }
                        outcome = {
                            status: 'unknown',
                            error: combineTransactionErrors('COMMIT outcome is unknown', [
                                commitError,
                                ...(rollbackFailed ? [rollbackError] : [])
                            ])
                        }
                        transactionFailed = true
                        transactionError = outcome.error
                    }
                }
            } catch (error) {
                if (!transactionFailed) transactionError = error
                transactionFailed = true
                outcome ??= { status: 'unknown', error }
                discardConnection = true
            } finally {
                try {
                    await releasePoolTransactionConnection(knex, connection, discardConnection)
                } catch (releaseError) {
                    if (outcome?.status === 'committed' && !transactionFailed) {
                        console.error('[Database] Error releasing connection after confirmed commit', {
                            errorType: getSafeErrorType(releaseError)
                        })
                    } else {
                        transactionError = combineTransactionErrors('Transaction connection release failed', [
                            ...(transactionFailed ? [transactionError] : []),
                            releaseError
                        ])
                        transactionFailed = true
                    }
                }
            }

            if (outcome && outcomeHooks.hasHooks()) {
                try {
                    await outcomeHooks.finalize({ ...outcome, recoveryExecutor: createRecoveryExecutor(knex) })
                } catch (hookError) {
                    if (outcome.status === 'committed' && !transactionFailed) {
                        console.error('[Database] Transaction outcome finalization failed after confirmed commit', {
                            errorType: getSafeErrorType(hookError)
                        })
                    } else {
                        transactionError = combineTransactionErrors('Transaction outcome hooks failed', [
                            ...(transactionFailed ? [transactionError] : []),
                            hookError
                        ])
                        transactionFailed = true
                    }
                }
            }

            if (transactionFailed) throw transactionError
            return transactionResult
        },
        isReleased: () => false
    }
}

/**
 * RLS pinned-connection executor — all queries AND transactions stay on the
 * SAME pg connection where set_config('request.jwt.claims', ...) was called.
 *
 * Top-level transactions use BEGIN/COMMIT/ROLLBACK; explicit nested
 * transactions use SAVEPOINT/RELEASE SAVEPOINT on the same pinned connection.
 *
 * NEVER call knex.transaction() here — it would acquire a new pool connection
 * without RLS claims.
 *
 * USE FOR: RLS-protected routes (metahubs, applications, profile).
 *
 * Proven pattern: knex.raw(sql, params).connection(connection) — same approach
 * as locking.ts advisory locks and runner.ts session-lock queries.
 *
 * @param options.inTransaction — if true, the outer middleware already opened
 *   a BEGIN; top-level transaction() calls reuse that request transaction
 *   directly, while explicit nested transaction() calls still use SAVEPOINT.
 */
type RlsExecutorOptions = {
    inTransaction?: boolean
    /** Rejects executor work once request cleanup stops accepting operations. */
    isConnectionUnavailable?: () => boolean
    /** Holds the pinned connection lease until the complete executor operation settles. */
    runWithConnectionLease?: <T>(operation: () => Promise<T>) => Promise<T>
    /** Fails the HTTP response if PostgreSQL aborts a middleware-owned transaction. */
    onOuterTransactionFailure?: (error: unknown) => void
    /** Gives request middleware the scope drain used before finalizing its outer transaction. */
    onRequestScopeCreated?: (scope: RlsOperationScope) => void
}

const operationScopeOwners = new WeakMap<RlsOperationScope, object>()

const createOwnedOperationScope = (
    owner: object,
    options?: { trackTransactionFailures?: boolean; parent?: RlsOperationScope }
): RlsOperationScope => {
    const scope = createRlsOperationScope(options)
    operationScopeOwners.set(scope, owner)
    return scope
}

type ScopedExecutorScopeKind = 'request' | 'transaction'

export function createRlsExecutor(knex: Knex, connection: unknown, options?: RlsExecutorOptions): DbExecutor {
    const isConnectionUnavailable = options?.isConnectionUnavailable ?? (() => false)
    const runWithConnectionLease = options?.runWithConnectionLease ?? (<T>(operation: () => Promise<T>): Promise<T> => operation())
    const assertConnectionAvailable = () => {
        if (isConnectionUnavailable()) throw new Error('RLS connection is unavailable')
    }
    const reuseOuterTransaction = options?.inTransaction === true
    const operationScopeOwner = {}
    const requestOperationScope = createOwnedOperationScope(operationScopeOwner, { trackTransactionFailures: reuseOuterTransaction })
    let outerTransactionFailureReported = false
    const reportOuterTransactionFailure = (error: unknown) => {
        if (!reuseOuterTransaction || outerTransactionFailureReported) return
        outerTransactionFailureReported = true
        options?.onOuterTransactionFailure?.(error)
    }

    const executeTransaction = async <T>(
        depth: number,
        parentScope: RlsOperationScope | undefined,
        work: (executor: DbExecutor) => Promise<T>
    ): Promise<T> => {
        const operationScope = createOwnedOperationScope(operationScopeOwner, { parent: parentScope })
        if (reuseOuterTransaction && depth === 0) {
            let result: T
            let callbackError: unknown
            let callbackFailed = false
            try {
                result = await runWithRlsOperationScope(operationScope, () =>
                    work(createScopedExecutor(depth + 1, operationScope, 'transaction'))
                )
            } catch (error) {
                callbackFailed = true
                callbackError = error
            }

            const failures = await operationScope.closeAndDrain()
            const databaseFailure = failures.find((failure) => failure.kind === 'database')
            if (databaseFailure) reportOuterTransactionFailure(databaseFailure.reason)
            operationScope.mergeTransactionOutcomeHooksInto(requestOperationScope)
            if (callbackFailed) throw callbackError
            if (failures.length > 0) throw failures[0].reason
            return result!
        }

        const nextDepth = depth + 1
        const savepointName = `rls_sp_${nextDepth}`
        const useSavepoint = nextDepth > 1

        if (useSavepoint) {
            await knex.raw(`SAVEPOINT ${savepointName}`).connection(connection)
        } else {
            await knex.raw('BEGIN').connection(connection)
        }

        let result: T
        try {
            result = await runWithRlsOperationScope(operationScope, () =>
                work(createScopedExecutor(nextDepth, operationScope, 'transaction'))
            )
            const failures = await operationScope.closeAndDrain()
            if (failures.length > 0) throw failures[0].reason
        } catch (err) {
            const failures = await operationScope.closeAndDrain()
            let rollbackError: unknown
            let rollbackSucceeded = false
            try {
                if (useSavepoint) {
                    await knex.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`).connection(connection)
                    rollbackSucceeded = true
                    await knex.raw(`RELEASE SAVEPOINT ${savepointName}`).connection(connection)
                } else {
                    await knex.raw('ROLLBACK').connection(connection)
                    rollbackSucceeded = true
                }
            } catch (error) {
                rollbackError = error
            }
            const databaseFailure = failures.find((failure) => failure.kind === 'database')
            if (rollbackError !== undefined) {
                parentScope?.recordFailure(rollbackError)
                if (reuseOuterTransaction) reportOuterTransactionFailure(rollbackError)
            }
            if (databaseFailure && !useSavepoint) reportOuterTransactionFailure(databaseFailure.reason)

            const hookFinalization = await finalizeRlsTransactionOutcome(operationScope, {
                status: rollbackSucceeded ? 'rolled_back' : 'unknown',
                error: combineTransactionErrors('Transaction rollback failed', [
                    err,
                    ...(rollbackError !== undefined ? [rollbackError] : [])
                ])
            })
            if (hookFinalization.failed) {
                parentScope?.recordFailure(hookFinalization.error)
                throw combineTransactionErrors('Transaction rollback hooks failed', [
                    err,
                    ...(rollbackError !== undefined ? [rollbackError] : []),
                    hookFinalization.error
                ])
            }
            if (rollbackError !== undefined) throw combineTransactionErrors('Transaction rollback failed', [err, rollbackError])
            throw err
        }

        if (useSavepoint) {
            try {
                await knex.raw(`RELEASE SAVEPOINT ${savepointName}`).connection(connection)
            } catch (releaseError) {
                let rollbackError: unknown
                let rollbackSucceeded = false
                try {
                    await knex.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`).connection(connection)
                    rollbackSucceeded = true
                    await knex.raw(`RELEASE SAVEPOINT ${savepointName}`).connection(connection)
                } catch (error) {
                    rollbackError = error
                    parentScope?.recordFailure(error)
                    if (reuseOuterTransaction) reportOuterTransactionFailure(error)
                }
                const hookFinalization = await finalizeRlsTransactionOutcome(operationScope, {
                    status: rollbackSucceeded ? 'rolled_back' : 'unknown',
                    error: combineTransactionErrors('Savepoint release failed', [
                        releaseError,
                        ...(rollbackError !== undefined ? [rollbackError] : [])
                    ])
                })
                if (hookFinalization.failed) {
                    parentScope?.recordFailure(hookFinalization.error)
                    throw combineTransactionErrors('Savepoint rollback hooks failed', [
                        releaseError,
                        ...(rollbackError !== undefined ? [rollbackError] : []),
                        hookFinalization.error
                    ])
                }
                throw combineTransactionErrors('Savepoint release failed', [
                    releaseError,
                    ...(rollbackError !== undefined ? [rollbackError] : [])
                ])
            }

            operationScope.mergeTransactionOutcomeHooksInto(parentScope!)
            return result!
        }

        try {
            await knex.raw('COMMIT').connection(connection)
        } catch (commitError) {
            let rollbackError: unknown
            try {
                await knex.raw('ROLLBACK').connection(connection)
            } catch (error) {
                rollbackError = error
                if (reuseOuterTransaction) reportOuterTransactionFailure(error)
            }
            const hookFinalization = await finalizeRlsTransactionOutcome(operationScope, {
                status: 'unknown',
                error: combineTransactionErrors('COMMIT outcome is unknown', [
                    commitError,
                    ...(rollbackError !== undefined ? [rollbackError] : [])
                ])
            })
            throw combineTransactionErrors('COMMIT outcome is unknown', [
                commitError,
                ...(rollbackError !== undefined ? [rollbackError] : []),
                ...(hookFinalization.failed ? [hookFinalization.error] : [])
            ])
        }

        const hookFinalization = await finalizeRlsTransactionOutcome(operationScope, { status: 'committed' })
        if (hookFinalization.failed) throw hookFinalization.error
        return result!
    }

    const finalizeRlsTransactionOutcome = async (
        scope: RlsOperationScope,
        outcome: DbTransactionOutcome
    ): Promise<{ failed: false } | { failed: true; error: unknown }> => {
        if (!scope.hasTransactionOutcomeHooks()) return { failed: false }
        try {
            await scope.finalizeTransactionOutcome(outcome)
            return { failed: false }
        } catch (error) {
            return { failed: true, error }
        }
    }

    const createScopedExecutor = (depth: number, operationScope: RlsOperationScope, scopeKind: ScopedExecutorScopeKind): DbExecutor => ({
        query: async <T = unknown>(sql: string, params?: unknown[]) => {
            const executeQuery = async () => {
                const { sql: knexSql, bindings } = convertPgBindings(sql, params)
                try {
                    const result = await knex.raw(knexSql, bindings as Knex.RawBinding[]).connection(connection)
                    return (result.rows ?? result) as T[]
                } catch (error) {
                    if (scopeKind === 'transaction') operationScope.recordFailure(error)
                    if (scopeKind === 'request') reportOuterTransactionFailure(error)
                    throw error
                }
            }
            if (depth > 0) return operationScope.run(executeQuery)

            const activeScope = getActiveRlsOperationScope()
            if (activeScope && activeScope !== operationScope) {
                if (operationScopeOwners.get(activeScope) !== operationScopeOwner) {
                    return runWithConnectionLease(async () => {
                        assertConnectionAvailable()
                        return runWithRlsOperationScope(operationScope, () => operationScope.run(executeQuery))
                    })
                }
                assertConnectionAvailable()
                return runInRlsOperationScope(operationScope, executeQuery)
            }

            return runWithConnectionLease(async () => {
                assertConnectionAvailable()
                return operationScope.run(executeQuery)
            })
        },
        transaction: <T>(work: (executor: DbExecutor) => Promise<T>) => {
            const activeScope = getActiveRlsOperationScope()
            const inheritedTransactionScope =
                depth === 0 &&
                activeScope &&
                activeScope !== operationScope &&
                operationScopeOwners.get(activeScope) === operationScopeOwner
                    ? activeScope
                    : undefined
            if (inheritedTransactionScope) assertConnectionAvailable()

            const acquireRequestLease = !inheritedTransactionScope && depth === 0
            const task = (inheritedTransactionScope ?? operationScope).runSerializedTransaction(
                () =>
                    executeTransaction(
                        inheritedTransactionScope ? depth + 1 : depth,
                        inheritedTransactionScope ??
                            (depth > 0 ? operationScope : reuseOuterTransaction ? requestOperationScope : undefined),
                        work
                    ),
                acquireRequestLease
                    ? <TResult>(operation: () => Promise<TResult>) =>
                          runWithConnectionLease(async () => {
                              assertConnectionAvailable()
                              return operation()
                          })
                    : undefined
            )
            return task.promise
        },
        isReleased: () => operationScope.isClosed() || isConnectionUnavailable(),
        ...(scopeKind === 'transaction' || reuseOuterTransaction
            ? { registerTransactionOutcomeHook: operationScope.registerTransactionOutcomeHook }
            : {})
    })

    if (reuseOuterTransaction) options?.onRequestScopeCreated?.(requestOperationScope)
    return createScopedExecutor(0, requestOperationScope, 'request')
}
