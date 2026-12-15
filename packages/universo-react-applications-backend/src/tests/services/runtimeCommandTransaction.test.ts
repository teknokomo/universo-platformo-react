import type { DbExecutor } from '@universo-react/utils'
import type { RequestDbContext } from '@universo-react/utils'
import type { Request } from 'express'
import {
    createRuntimeCommandTransactionService,
    createRuntimeCommandRequestExecutor,
    executeRuntimeCommandForRequest,
    RuntimeCommandTransactionError,
    type RuntimeCommandTransactionDependencies
} from '../../services/runtimeCommandTransaction'
import type { EnqueueRuntimeCommandOutboxEventInput, RuntimeCommandOutboxEvent } from '../../realtime/runtimeCommandOutboxStore'

const scope = {
    operationId: '019b0000-0000-7000-8000-000000000001',
    applicationId: '019b0000-0000-7000-8000-000000000002',
    actorId: '019b0000-0000-7000-8000-000000000003',
    workspaceId: '019b0000-0000-7000-8000-000000000004',
    commandName: 'mmoomm.gate.reserve',
    requestFingerprint: 'a'.repeat(64)
}

const outboxEvent: EnqueueRuntimeCommandOutboxEventInput = {
    operationId: scope.operationId,
    applicationId: scope.applicationId,
    workspaceId: scope.workspaceId,
    aggregateType: 'ship',
    aggregateId: '019b0000-0000-7000-8000-000000000005',
    eventType: 'mmoomm.gate.transfer.reserved',
    payload: { transferId: '019b0000-0000-7000-8000-000000000006' }
}

const createEvent = (): RuntimeCommandOutboxEvent => ({
    ...outboxEvent,
    workspaceId: scope.workspaceId,
    id: '019b0000-0000-7000-8000-000000000007',
    status: 'pending',
    attemptCount: 0,
    nextAttemptAt: '2026-12-05T00:00:00.000Z',
    leaseToken: null,
    leaseExpiresAt: null,
    lastErrorCode: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    deliveredAt: null
})

const response = {
    contractVersion: 1,
    operationId: scope.operationId,
    status: 'completed',
    result: { transferId: '019b0000-0000-7000-8000-000000000006', status: 'reserved' }
}

const createHarness = () => {
    const transaction = {
        query: jest.fn(),
        transaction: jest.fn(),
        isReleased: () => false
    } as unknown as DbExecutor
    const claim = jest.fn().mockResolvedValue({ kind: 'claimed' as const })
    const complete = jest.fn().mockResolvedValue(undefined)
    const enqueue = jest.fn().mockResolvedValue(createEvent())
    const withSavepoint = jest.fn(
        <T>(_executor: DbExecutor, work: (transaction: DbExecutor) => Promise<T>): Promise<T> => work(transaction)
    )
    const dependencies: RuntimeCommandTransactionDependencies = {
        acquireLock: jest.fn().mockResolvedValue(undefined),
        withSavepoint,
        createReceiptStore: jest.fn(() => ({ claim, complete })),
        createOutboxStore: jest.fn(() => ({ enqueue }))
    }
    return {
        transaction,
        claim,
        complete,
        enqueue,
        withSavepoint,
        dependencies,
        service: createRuntimeCommandTransactionService(dependencies)
    }
}

describe('runtime command transaction service', () => {
    it('uses the live authenticated request executor and binds actor and application to the request', async () => {
        const executor = {
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: () => false
        } as unknown as DbExecutor
        const requestDbContext = {
            isReleased: () => false,
            executor
        } as RequestDbContext
        const req = {
            dbContext: requestDbContext,
            user: { id: scope.actorId },
            params: { applicationId: scope.applicationId }
        } as unknown as Request
        const domainWork = jest.fn().mockResolvedValue({ response })
        const executeInTransaction = jest.fn().mockResolvedValue({ kind: 'completed', response })
        const executeForRequest = createRuntimeCommandRequestExecutor(executeInTransaction)

        await expect(executeForRequest(req, scope, domainWork)).resolves.toEqual({ kind: 'completed', response })

        expect(executeInTransaction).toHaveBeenCalledWith(executor, scope, domainWork)
        expect(domainWork).not.toHaveBeenCalled()
    })

    it.each(['actor', 'application'] as const)('rejects a request with a different authenticated %s scope', (kind) => {
        const requestDbContext = {
            isReleased: () => false,
            executor: { isReleased: () => false }
        } as unknown as RequestDbContext
        const req = {
            dbContext: requestDbContext,
            user: { id: kind === 'actor' ? '019b0000-0000-7000-8000-000000000099' : scope.actorId },
            params: { applicationId: kind === 'application' ? '019b0000-0000-7000-8000-000000000099' : scope.applicationId }
        } as unknown as Request
        const executeInTransaction = jest.fn()

        expect(() => createRuntimeCommandRequestExecutor(executeInTransaction)(req, scope, async () => ({ response }))).toThrow(
            new RuntimeCommandTransactionError('REQUEST_SCOPE_MISMATCH')
        )
        expect(executeInTransaction).not.toHaveBeenCalled()
    })

    it.each(['missing', 'released', 'released-executor'] as const)(
        'rejects a %s request-scoped executor without using a pool fallback',
        (kind) => {
            const requestDbContext =
                kind === 'missing'
                    ? undefined
                    : ({
                          isReleased: () => kind === 'released',
                          executor: { isReleased: () => kind === 'released-executor' }
                      } as unknown as RequestDbContext)
            const req = { ...(requestDbContext ? { dbContext: requestDbContext } : {}) } as Request

            expect(() => executeRuntimeCommandForRequest(req, scope, async () => ({ response }))).toThrow(
                new RuntimeCommandTransactionError('REQUEST_SCOPE_REQUIRED')
            )
        }
    )

    it('writes the response receipt and outbox event under the same savepoint', async () => {
        const harness = createHarness()
        const execute = jest.fn().mockResolvedValue({ response, outboxEvent })

        const result = await harness.service.execute({} as DbExecutor, scope, execute)

        expect(result).toEqual({ kind: 'completed', response })
        expect(harness.dependencies.acquireLock).toHaveBeenCalledWith(harness.transaction, `runtime-command:${scope.operationId}`)
        expect(harness.withSavepoint).toHaveBeenCalledTimes(1)
        expect(execute).toHaveBeenCalledWith(harness.transaction)
        expect(harness.enqueue).toHaveBeenCalledWith(outboxEvent)
        expect(harness.complete).toHaveBeenCalledWith({ ...scope, result: response })
        expect(harness.enqueue.mock.invocationCallOrder[0]).toBeLessThan(harness.complete.mock.invocationCallOrder[0])
    })

    it('returns the persisted response without reapplying a completed command', async () => {
        const harness = createHarness()
        const storedResponse = { status: 'completed', operationId: scope.operationId }
        harness.claim.mockResolvedValue({ kind: 'replayed', result: storedResponse })
        const execute = jest.fn()

        const result = await harness.service.execute({} as DbExecutor, scope, execute)

        expect(result).toEqual({ kind: 'replayed', response: storedResponse })
        expect(execute).not.toHaveBeenCalled()
        expect(harness.enqueue).not.toHaveBeenCalled()
        expect(harness.complete).not.toHaveBeenCalled()
    })

    it('rejects an outbox event outside the authenticated receipt scope', async () => {
        const harness = createHarness()
        const mismatchedEvent = { ...outboxEvent, applicationId: '019b0000-0000-7000-8000-000000000099' }

        await expect(
            harness.service.execute({} as DbExecutor, scope, async () => ({ response, outboxEvent: mismatchedEvent }))
        ).rejects.toMatchObject({ code: 'OUTBOX_SCOPE_MISMATCH' } satisfies Partial<RuntimeCommandTransactionError>)
        expect(harness.enqueue).not.toHaveBeenCalled()
        expect(harness.complete).not.toHaveBeenCalled()
    })

    it('does not persist a receipt or event when domain execution fails', async () => {
        const harness = createHarness()
        const execute = jest.fn().mockRejectedValue(new Error('domain failure'))

        await expect(harness.service.execute({} as DbExecutor, scope, execute)).rejects.toThrow('domain failure')

        expect(harness.enqueue).not.toHaveBeenCalled()
        expect(harness.complete).not.toHaveBeenCalled()
    })
})
