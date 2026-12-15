import type { DbExecutor } from '@universo-react/utils'
import { getRequestDbContext } from '@universo-react/utils'
import { acquireAdvisoryXactLock, withTransactionSavepoint } from '@universo-react/utils/database'
import type { Request } from 'express'
import {
    createRuntimeCommandOutboxStore,
    type EnqueueRuntimeCommandOutboxEventInput,
    type RuntimeCommandOutboxEvent
} from '../realtime/runtimeCommandOutboxStore'
import { createRuntimeCommandReceiptStore } from '../realtime/runtimeCommandReceiptStore'

export interface RuntimeCommandReceiptScope {
    operationId: string
    applicationId: string
    actorId: string
    workspaceId: string | null
    commandName: string
    requestFingerprint: string
}

export interface RuntimeCommandExecutionOutcome {
    response: unknown
    outboxEvent?: EnqueueRuntimeCommandOutboxEventInput
}

export interface RuntimeCommandExecutionResult {
    kind: 'completed' | 'replayed'
    response: unknown
}

interface RuntimeCommandReceiptStorePort {
    claim(input: RuntimeCommandReceiptScope): Promise<{ kind: 'claimed' } | { kind: 'replayed'; result: unknown }>
    complete(input: RuntimeCommandReceiptScope & { result: unknown }): Promise<void>
}

interface RuntimeCommandOutboxStorePort {
    enqueue(input: EnqueueRuntimeCommandOutboxEventInput): Promise<RuntimeCommandOutboxEvent>
}

export interface RuntimeCommandTransactionDependencies {
    acquireLock(executor: Pick<DbExecutor, 'query'>, lockKey: string): Promise<void>
    withSavepoint<T>(executor: DbExecutor, work: (transaction: DbExecutor) => Promise<T>): Promise<T>
    createReceiptStore(executor: DbExecutor): RuntimeCommandReceiptStorePort
    createOutboxStore(executor: DbExecutor): RuntimeCommandOutboxStorePort
}

export class RuntimeCommandTransactionError extends Error {
    constructor(readonly code: 'OUTBOX_SCOPE_MISMATCH' | 'REQUEST_SCOPE_REQUIRED' | 'REQUEST_SCOPE_MISMATCH') {
        super(code)
        this.name = 'RuntimeCommandTransactionError'
    }
}

const defaultDependencies: RuntimeCommandTransactionDependencies = {
    acquireLock: acquireAdvisoryXactLock,
    withSavepoint: withTransactionSavepoint,
    createReceiptStore: createRuntimeCommandReceiptStore,
    createOutboxStore: createRuntimeCommandOutboxStore
}

/**
 * Runs one host-owned command under the request transaction's savepoint.
 * The receipt, domain writes performed by `execute`, and optional outbox event
 * therefore commit or roll back together. Product policies receive only the
 * DTOs supplied by `execute`; this service never passes them a DbExecutor.
 */
export const createRuntimeCommandTransactionService = (dependencies: RuntimeCommandTransactionDependencies = defaultDependencies) => ({
    execute: async (
        executor: DbExecutor,
        scope: RuntimeCommandReceiptScope,
        execute: (transaction: DbExecutor) => Promise<RuntimeCommandExecutionOutcome>
    ): Promise<RuntimeCommandExecutionResult> =>
        dependencies.withSavepoint(executor, async (transaction) => {
            // The lock is global to the UUID so a reused operation ID cannot
            // race across applications or principals before the scope check.
            await dependencies.acquireLock(transaction, `runtime-command:${scope.operationId}`)

            const receipts = dependencies.createReceiptStore(transaction)
            const receipt = await receipts.claim(scope)
            if (receipt.kind === 'replayed') {
                return { kind: 'replayed', response: receipt.result }
            }

            const outcome = await execute(transaction)
            if (outcome.outboxEvent) {
                const event = outcome.outboxEvent
                if (
                    event.operationId !== scope.operationId ||
                    event.applicationId !== scope.applicationId ||
                    (event.workspaceId ?? null) !== scope.workspaceId
                ) {
                    throw new RuntimeCommandTransactionError('OUTBOX_SCOPE_MISMATCH')
                }
                await dependencies.createOutboxStore(transaction).enqueue(event)
            }

            await receipts.complete({ ...scope, result: outcome.response })
            return { kind: 'completed', response: outcome.response }
        })
})

export const executeRuntimeCommandInTransaction = createRuntimeCommandTransactionService().execute

/**
 * Executes a command only on the live RLS executor attached by ensureAuthWithRls.
 * This deliberately rejects the pool fallback exposed by getRequestDbExecutor.
 */
export const createRuntimeCommandRequestExecutor =
    (
        executeInTransaction = executeRuntimeCommandInTransaction
    ): ((
        req: Request,
        scope: RuntimeCommandReceiptScope,
        execute: (transaction: DbExecutor) => Promise<RuntimeCommandExecutionOutcome>
    ) => Promise<RuntimeCommandExecutionResult>) =>
    (req, scope, execute) => {
        const requestDbContext = getRequestDbContext(req)
        if (!requestDbContext || requestDbContext.isReleased() || requestDbContext.executor.isReleased()) {
            throw new RuntimeCommandTransactionError('REQUEST_SCOPE_REQUIRED')
        }

        const authenticatedRequest = req as Request & { user?: { id?: unknown }; params: { applicationId?: string } }
        if (
            typeof authenticatedRequest.user?.id !== 'string' ||
            authenticatedRequest.user.id.toLowerCase() !== scope.actorId.toLowerCase() ||
            authenticatedRequest.params.applicationId?.toLowerCase() !== scope.applicationId.toLowerCase()
        ) {
            throw new RuntimeCommandTransactionError('REQUEST_SCOPE_MISMATCH')
        }

        return executeInTransaction(requestDbContext.executor, scope, execute)
    }

export const executeRuntimeCommandForRequest = createRuntimeCommandRequestExecutor()
