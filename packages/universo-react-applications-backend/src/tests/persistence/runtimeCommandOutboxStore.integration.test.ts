import type { Knex } from 'knex'
import { createKnexExecutor } from '@universo-react/database'
import { generateUuidV7 } from '@universo-react/utils'
import {
    createIntegrationKnex,
    createTransactionBoundExecutor,
    deleteCommittedApplicationFixture,
    describeIntegration,
    insertCommittedApplication,
    withRollback
} from './applicationBotBindings.integrationSupport'
import { createRuntimeCommandOutboxDispatcher } from '../../realtime/runtimeCommandOutboxDispatcher'
import { createRuntimeCommandOutboxStore, type EnqueueRuntimeCommandOutboxEventInput } from '../../realtime/runtimeCommandOutboxStore'
import { createRuntimeCommandTransactionService, type RuntimeCommandReceiptScope } from '../../services/runtimeCommandTransaction'

const buildInput = (applicationId: string, overrides: Partial<EnqueueRuntimeCommandOutboxEventInput> = {}) => ({
    operationId: generateUuidV7(),
    applicationId,
    workspaceId: generateUuidV7(),
    aggregateType: 'ship',
    aggregateId: 'ship-42',
    eventType: 'ship.updated',
    payload: { status: 'docked', revision: 3 },
    ...overrides
})

describeIntegration('runtime command outbox PostgreSQL invariants', () => {
    jest.setTimeout(30_000)

    let knex: Knex

    beforeAll(async () => {
        knex = await createIntegrationKnex()
    })

    afterAll(async () => {
        await knex?.destroy()
    })

    it('rolls back the outbox event with the host domain mutation', async () => {
        const applicationId = await insertCommittedApplication(knex)
        const input = buildInput(applicationId)

        try {
            const initialRows = await knex('applications.obj_applications').select('description').where({ id: applicationId })

            await withRollback(knex, async (trx) => {
                const executor = await createTransactionBoundExecutor(knex, trx)
                const updatedRows = await executor.query<{ id: string }>(
                    'UPDATE applications.obj_applications SET description = $1::jsonb WHERE id = $2 RETURNING id',
                    [JSON.stringify({ mutation: 'should-rollback' }), applicationId]
                )
                expect(updatedRows).toHaveLength(1)

                const event = await createRuntimeCommandOutboxStore(executor).enqueue(input)
                expect(event.operationId).toBe(input.operationId)

                const persistedInTransaction = await executor.query<{ description: unknown }>(
                    'SELECT description FROM applications.obj_applications WHERE id = $1',
                    [applicationId]
                )
                const outboxInTransaction = await executor.query<{ count: number }>(
                    'SELECT COUNT(*)::int AS count FROM applications.obj_runtime_command_outbox WHERE operation_id = $1',
                    [input.operationId]
                )
                expect(persistedInTransaction[0]?.description).toEqual({ mutation: 'should-rollback' })
                expect(outboxInTransaction[0]?.count).toBe(1)
            })

            const hostExecutor = createKnexExecutor(knex)
            const persistedAfterRollback = await hostExecutor.query<{ description: unknown }>(
                'SELECT description FROM applications.obj_applications WHERE id = $1',
                [applicationId]
            )
            const outboxAfterRollback = await hostExecutor.query<{ count: number }>(
                'SELECT COUNT(*)::int AS count FROM applications.obj_runtime_command_outbox WHERE operation_id = $1',
                [input.operationId]
            )

            expect(persistedAfterRollback[0]?.description).toEqual(initialRows[0]?.description)
            expect(outboxAfterRollback[0]?.count).toBe(0)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('allows only one of two concurrent workers to claim an event', async () => {
        const applicationId = await insertCommittedApplication(knex)
        let firstTransaction: Knex.Transaction | undefined
        let secondTransaction: Knex.Transaction | undefined
        let firstFinished = false
        let secondFinished = false

        try {
            const rootExecutor = createKnexExecutor(knex)
            const event = await rootExecutor.transaction((transactionExecutor) =>
                createRuntimeCommandOutboxStore(transactionExecutor).enqueue(buildInput(applicationId))
            )

            firstTransaction = await knex.transaction()
            secondTransaction = await knex.transaction()
            const firstExecutor = await createTransactionBoundExecutor(knex, firstTransaction)
            const secondExecutor = await createTransactionBoundExecutor(knex, secondTransaction)

            const firstClaim = await createRuntimeCommandOutboxStore(firstExecutor).claimBatch({
                limit: 1,
                leaseMs: 30_000,
                maxAttempts: 3
            })
            const secondClaim = await createRuntimeCommandOutboxStore(secondExecutor).claimBatch({
                limit: 1,
                leaseMs: 30_000,
                maxAttempts: 3
            })

            expect(firstClaim.map((row) => row.id)).toEqual([event.id])
            expect(secondClaim).toEqual([])
            await secondTransaction.commit()
            secondFinished = true
            await firstTransaction.commit()
            firstFinished = true
        } finally {
            if (secondTransaction && !secondFinished) await secondTransaction.rollback().catch(() => undefined)
            if (firstTransaction && !firstFinished) await firstTransaction.rollback().catch(() => undefined)
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('reclaims an expired lease and rejects the stale worker acknowledgement', async () => {
        const applicationId = await insertCommittedApplication(knex)
        try {
            const executor = createKnexExecutor(knex)
            const event = await executor.transaction((transactionExecutor) =>
                createRuntimeCommandOutboxStore(transactionExecutor).enqueue(buildInput(applicationId))
            )
            const store = createRuntimeCommandOutboxStore(executor)
            const [firstClaim] = await store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 3 })
            expect(firstClaim?.attemptCount).toBe(1)

            await executor.transaction((transactionExecutor) =>
                transactionExecutor.query(
                    `UPDATE applications.obj_runtime_command_outbox
                     SET lease_expires_at = clock_timestamp() - INTERVAL '1 second'
                     WHERE id = $1`,
                    [event.id]
                )
            )

            const [secondClaim] = await store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 3 })
            expect(secondClaim?.id).toBe(event.id)
            expect(secondClaim?.attemptCount).toBe(2)
            expect(secondClaim?.leaseToken).not.toBe(firstClaim?.leaseToken)
            await expect(store.acknowledge(event.id, firstClaim!.leaseToken)).resolves.toBe(false)
            await expect(store.acknowledge(event.id, secondClaim!.leaseToken)).resolves.toBe(true)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('dead-letters an expired final attempt instead of retrying after every restart', async () => {
        const applicationId = await insertCommittedApplication(knex)
        try {
            const executor = createKnexExecutor(knex)
            const event = await executor.transaction((transactionExecutor) =>
                createRuntimeCommandOutboxStore(transactionExecutor).enqueue(buildInput(applicationId))
            )
            const store = createRuntimeCommandOutboxStore(executor)
            const [firstClaim] = await store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 2 })

            await expect(
                store.scheduleRetry({
                    eventId: event.id,
                    leaseToken: firstClaim!.leaseToken,
                    safeCode: 'ROOM_APPLY_FAILED',
                    delayMs: 0,
                    maxAttempts: 2
                })
            ).resolves.toBe('retry_scheduled')

            const [finalClaim] = await store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 2 })
            expect(finalClaim?.attemptCount).toBe(2)
            await executor.transaction((transactionExecutor) =>
                transactionExecutor.query(
                    `UPDATE applications.obj_runtime_command_outbox
                     SET lease_expires_at = clock_timestamp() - INTERVAL '1 second'
                     WHERE id = $1`,
                    [event.id]
                )
            )

            await expect(store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 2 })).resolves.toEqual([])
            const [persisted] = await executor.query<{ status: string; attemptCount: number; lastErrorCode: string }>(
                `SELECT status, attempt_count AS "attemptCount", last_error_code AS "lastErrorCode"
                 FROM applications.obj_runtime_command_outbox WHERE id = $1`,
                [event.id]
            )
            expect(persisted).toEqual({ status: 'dead', attemptCount: 2, lastErrorCode: 'ATTEMPTS_EXHAUSTED' })
            await expect(store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 2 })).resolves.toEqual([])
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('keeps events pending without an active room and does not consume failure attempts', async () => {
        const applicationId = await insertCommittedApplication(knex)
        try {
            const executor = createKnexExecutor(knex)
            const event = await executor.transaction((transactionExecutor) =>
                createRuntimeCommandOutboxStore(transactionExecutor).enqueue(buildInput(applicationId))
            )
            const store = createRuntimeCommandOutboxStore(executor)
            const [claim] = await store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 1 })
            expect(claim?.attemptCount).toBe(1)

            await expect(
                store.scheduleRetry({
                    eventId: event.id,
                    leaseToken: claim!.leaseToken,
                    safeCode: 'NO_ACTIVE_ROOM',
                    delayMs: 0,
                    maxAttempts: 1
                })
            ).resolves.toBe('retry_scheduled')

            const [persisted] = await executor.query<{ status: string; attemptCount: number; lastErrorCode: string }>(
                `SELECT status, attempt_count AS "attemptCount", last_error_code AS "lastErrorCode"
                 FROM applications.obj_runtime_command_outbox WHERE id = $1`,
                [event.id]
            )
            expect(persisted).toEqual({ status: 'pending', attemptCount: 0, lastErrorCode: 'NO_ACTIVE_ROOM' })

            const [reclaimed] = await store.claimBatch({ limit: 1, leaseMs: 30_000, maxAttempts: 1 })
            expect(reclaimed?.id).toBe(event.id)
            expect(reclaimed?.attemptCount).toBe(1)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('persists only a safe error code when the room apply callback throws', async () => {
        const applicationId = await insertCommittedApplication(knex)
        const internalFailure = 'token=private bearer secret owner@example.test'
        try {
            const executor = createKnexExecutor(knex)
            const event = await executor.transaction((transactionExecutor) =>
                createRuntimeCommandOutboxStore(transactionExecutor).enqueue(buildInput(applicationId))
            )
            const dispatcher = createRuntimeCommandOutboxDispatcher({
                executor,
                applyIdempotently: async () => {
                    throw new Error(internalFailure)
                },
                batchSize: 1,
                leaseMs: 30_000,
                maxAttempts: 3,
                baseBackoffMs: 100,
                maxBackoffMs: 1000
            })

            await expect(dispatcher.dispatchBatch()).resolves.toMatchObject({ claimed: 1, retryScheduled: 1 })
            const [persisted] = await executor.query<{ status: string; lastErrorCode: string; payload: unknown }>(
                `SELECT status, last_error_code AS "lastErrorCode", payload
                 FROM applications.obj_runtime_command_outbox WHERE id = $1`,
                [event.id]
            )
            expect(persisted?.status).toBe('pending')
            expect(persisted?.lastErrorCode).toBe('ROOM_APPLY_FAILED')
            expect(JSON.stringify(persisted)).not.toContain(internalFailure)
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('persists and replays a command receipt only within its application, actor, and workspace scope', async () => {
        const applicationId = await insertCommittedApplication(knex)
        const scope: RuntimeCommandReceiptScope = {
            operationId: generateUuidV7(),
            applicationId,
            actorId: generateUuidV7(),
            workspaceId: generateUuidV7(),
            commandName: 'mmoomm.gate.reserve',
            requestFingerprint: 'a'.repeat(64)
        }
        const response = { contractVersion: 1, operationId: scope.operationId, status: 'completed', result: { status: 'reserved' } }
        const event = buildInput(applicationId, {
            operationId: scope.operationId,
            workspaceId: scope.workspaceId,
            eventType: 'mmoomm.gate.transfer.reserved',
            payload: { status: 'reserved' }
        })
        const executor = createKnexExecutor(knex)
        const execute = jest.fn(async (transaction: import('@universo-react/utils').DbExecutor) => {
            await transaction.query('UPDATE applications.obj_applications SET description = $1::jsonb WHERE id = $2 RETURNING id', [
                JSON.stringify({ lastCommand: scope.operationId }),
                applicationId
            ])
            return { response, outboxEvent: event }
        })
        const service = createRuntimeCommandTransactionService()

        try {
            await expect(service.execute(executor, scope, execute)).resolves.toEqual({ kind: 'completed', response })
            await expect(service.execute(executor, scope, execute)).resolves.toEqual({ kind: 'replayed', response })
            expect(execute).toHaveBeenCalledTimes(1)

            const [receipt] = await executor.query<{ status: string; result: unknown }>(
                `SELECT status, result FROM applications.obj_runtime_command_receipts WHERE operation_id = $1`,
                [scope.operationId]
            )
            const [outbox] = await executor.query<{ count: number }>(
                `SELECT COUNT(*)::int AS count FROM applications.obj_runtime_command_outbox WHERE operation_id = $1`,
                [scope.operationId]
            )
            expect(receipt).toEqual({ status: 'completed', result: response })
            expect(outbox?.count).toBe(1)

            const conflictingScope = { ...scope, actorId: generateUuidV7() }
            await expect(service.execute(executor, conflictingScope, execute)).rejects.toMatchObject({ code: 'OPERATION_CONFLICT' })
            expect(execute).toHaveBeenCalledTimes(1)
        } finally {
            await executor.query('DELETE FROM applications.obj_runtime_command_receipts WHERE operation_id = $1', [scope.operationId])
            await executor.query('DELETE FROM applications.obj_runtime_command_outbox WHERE operation_id = $1', [scope.operationId])
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })

    it('rolls back the receipt and outbox when domain execution fails inside the savepoint', async () => {
        const applicationId = await insertCommittedApplication(knex)
        const scope: RuntimeCommandReceiptScope = {
            operationId: generateUuidV7(),
            applicationId,
            actorId: generateUuidV7(),
            workspaceId: generateUuidV7(),
            commandName: 'mmoomm.gate.reserve',
            requestFingerprint: 'b'.repeat(64)
        }
        const service = createRuntimeCommandTransactionService()

        try {
            await withRollback(knex, async (trx) => {
                const executor = await createTransactionBoundExecutor(knex, trx)
                const initial = await executor.query<{ description: unknown }>(
                    'SELECT description FROM applications.obj_applications WHERE id = $1',
                    [applicationId]
                )

                await expect(
                    service.execute(executor, scope, async (transaction) => {
                        await transaction.query('UPDATE applications.obj_applications SET description = $1::jsonb WHERE id = $2', [
                            JSON.stringify({ shouldRollback: true }),
                            applicationId
                        ])
                        throw new Error('domain rejected')
                    })
                ).rejects.toThrow('domain rejected')

                const afterFailure = await executor.query<{ description: unknown }>(
                    'SELECT description FROM applications.obj_applications WHERE id = $1',
                    [applicationId]
                )
                const receipts = await executor.query<{ count: number }>(
                    'SELECT COUNT(*)::int AS count FROM applications.obj_runtime_command_receipts WHERE operation_id = $1',
                    [scope.operationId]
                )
                const outbox = await executor.query<{ count: number }>(
                    'SELECT COUNT(*)::int AS count FROM applications.obj_runtime_command_outbox WHERE operation_id = $1',
                    [scope.operationId]
                )
                expect(afterFailure[0]?.description).toEqual(initial[0]?.description)
                expect(receipts[0]?.count).toBe(0)
                expect(outbox[0]?.count).toBe(0)
            })
        } finally {
            await deleteCommittedApplicationFixture(knex, applicationId)
        }
    })
})
