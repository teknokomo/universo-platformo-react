import { generateUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import {
    createRuntimeCommandOutboxStore,
    RuntimeCommandOutboxStoreError,
    type EnqueueRuntimeCommandOutboxEventInput,
    validateRuntimeCommandOutboxPayload
} from '../../realtime/runtimeCommandOutboxStore'

const buildInput = (overrides: Partial<EnqueueRuntimeCommandOutboxEventInput> = {}): EnqueueRuntimeCommandOutboxEventInput => ({
    operationId: generateUuidV7(),
    applicationId: generateUuidV7(),
    workspaceId: generateUuidV7(),
    aggregateType: 'ship',
    aggregateId: 'ship-42',
    eventType: 'ship.updated',
    payload: { status: 'docked', revision: 3 },
    ...overrides
})

const buildRow = (input: EnqueueRuntimeCommandOutboxEventInput, id: string) => ({
    id,
    operationId: input.operationId,
    applicationId: input.applicationId,
    workspaceId: input.workspaceId ?? null,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    eventType: input.eventType,
    payload: input.payload,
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

describe('runtime command outbox store', () => {
    it('revalidates stored payloads into detached JSON and rejects accessors without invoking them', () => {
        const source = { state: { worldId: 'world-b', version: 4 } }
        const validated = validateRuntimeCommandOutboxPayload(source)
        expect(validated).toEqual(source)
        expect(validated).not.toBe(source)
        expect(validated.state).not.toBe(source.state)

        const getter = jest.fn(() => 'must-not-run')
        const accessor = Object.defineProperty({}, 'secret', { enumerable: true, get: getter })
        expect(() => validateRuntimeCommandOutboxPayload({ nested: accessor })).toThrow(RuntimeCommandOutboxStoreError)
        expect(getter).not.toHaveBeenCalled()
        expect(
            validateRuntimeCommandOutboxPayload({
                runtimeScopeId:
                    '01a246f2-6965-7d3a-8499-224c63d6e798:member:01a246f2-6967-7acc-af2c-809c41618c92:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:product:f65e659c7cb92154',
                shipStateVersion: 3
            })
        ).toMatchObject({ runtimeScopeId: expect.any(String) })
    })

    it('inserts a UUID v7 event using schema-qualified parameterized SQL', async () => {
        const input = buildInput()
        const { executor, query } = createExecutor(async (_sql, parameters) => [buildRow(input, String(parameters?.[0]))])

        const event = await createRuntimeCommandOutboxStore(executor).enqueue(input)

        expect(event.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
        expect(query).toHaveBeenCalledTimes(1)
        expect(query.mock.calls[0]?.[0]).toContain('INSERT INTO applications.obj_runtime_command_outbox')
        expect(query.mock.calls[0]?.[0]).toContain('$8::jsonb')
        const parameters = query.mock.calls[0]?.[1]
        expect(parameters?.slice(0, 7)).toEqual([
            event.id,
            input.operationId,
            input.applicationId,
            input.workspaceId,
            input.aggregateType,
            input.aggregateId,
            input.eventType
        ])
        expect(JSON.parse(String(parameters?.[7]))).toEqual(input.payload)
    })

    it('rejects payload fields that could persist credentials or personal data', async () => {
        const query = jest.fn(async () => [])
        const { executor } = createExecutor(query)
        const input = buildInput({ payload: { authToken: 'secret-value' } })
        const personalDataInput = buildInput({ payload: { note: 'contact +1 (212) 555-0199 or owner@example.test' } })

        await expect(createRuntimeCommandOutboxStore(executor).enqueue(input)).rejects.toMatchObject({
            code: 'INVALID_INPUT'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)
        await expect(createRuntimeCommandOutboxStore(executor).enqueue(personalDataInput)).rejects.toMatchObject({
            code: 'INVALID_INPUT',
            validationStage: 'payload'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)
        expect(query).not.toHaveBeenCalled()
    })

    it('rejects prototype-sensitive keys before enqueueing an event', async () => {
        const query = jest.fn(async () => [])
        const { executor } = createExecutor(query)
        const payloads: EnqueueRuntimeCommandOutboxEventInput['payload'][] = [
            JSON.parse('{"__proto__":{"polluted":true}}') as EnqueueRuntimeCommandOutboxEventInput['payload'],
            { prototype: { polluted: true } },
            { constructor: { prototype: { polluted: true } } }
        ]

        for (const payload of payloads) {
            await expect(createRuntimeCommandOutboxStore(executor).enqueue(buildInput({ payload }))).rejects.toMatchObject({
                code: 'INVALID_INPUT'
            } satisfies Partial<RuntimeCommandOutboxStoreError>)
        }

        expect(query).not.toHaveBeenCalled()
    })

    it('identifies rejected UUID fields without exposing their values', async () => {
        const query = jest.fn(async () => [])
        const { executor } = createExecutor(query)
        const input = buildInput({ workspaceId: '00000000-0000-4000-8000-000000000001' })

        await expect(createRuntimeCommandOutboxStore(executor).enqueue(input)).rejects.toMatchObject({
            code: 'INVALID_INPUT',
            validationStage: 'workspace-id'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)
        expect(query).not.toHaveBeenCalled()
    })

    it('accepts only canonical opaque runtime scope IDs with digit-heavy hashes', async () => {
        const input = buildInput({
            payload: {
                runtimeScopeId: [
                    generateUuidV7(),
                    'member',
                    generateUuidV7(),
                    '12345678901234567890123456789012',
                    'product',
                    '1234567890123456'
                ].join(':'),
                shipStateVersion: 3
            }
        })
        const { executor, query } = createExecutor(async (_sql, parameters) => [buildRow(input, String(parameters?.[0]))])

        await expect(createRuntimeCommandOutboxStore(executor).enqueue(input)).resolves.toMatchObject({ payload: input.payload })
        expect(validateRuntimeCommandOutboxPayload(input.payload)).toEqual(input.payload)
        expect(query).toHaveBeenCalledTimes(1)

        const malformedScope = buildInput({ payload: { runtimeScopeId: '+1 (212) 555-0199' } })
        await expect(createRuntimeCommandOutboxStore(executor).enqueue(malformedScope)).rejects.toMatchObject({
            code: 'INVALID_INPUT'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)
        expect(query).toHaveBeenCalledTimes(1)
    })

    it('accepts a canonical UUID v7 controller ID without weakening phone-number rejection', async () => {
        const controllerId = generateUuidV7()
        const input = buildInput({ payload: { controllerId, fencingToken: 1 } })
        const { executor, query } = createExecutor(async (_sql, parameters) => [buildRow(input, String(parameters?.[0]))])

        await expect(createRuntimeCommandOutboxStore(executor).enqueue(input)).resolves.toMatchObject({ payload: input.payload })
        expect(validateRuntimeCommandOutboxPayload(input.payload)).toEqual(input.payload)

        const phoneLikeController = buildInput({ payload: { controllerId: '+1 (212) 555-0199', fencingToken: 1 } })
        await expect(createRuntimeCommandOutboxStore(executor).enqueue(phoneLikeController)).rejects.toMatchObject({
            code: 'INVALID_INPUT',
            validationStage: 'payload'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)
        expect(query).toHaveBeenCalledTimes(1)
    })

    it('accepts UUID v7 domain IDs without weakening sensitive-key or phone-number rejection', async () => {
        const input = buildInput({
            payload: {
                productionStateId: '019b0000-0000-7000-8000-000000000020',
                facilityId: '019b0000-0000-7000-8000-000000000019',
                worldId: '019b0000-0000-7000-8000-000000000006',
                jobId: '019b0000-0000-7000-8000-000000000021',
                status: 'reserved',
                revision: 1
            }
        })
        const { executor, query } = createExecutor(async (_sql, parameters) => [buildRow(input, String(parameters?.[0]))])

        await expect(createRuntimeCommandOutboxStore(executor).enqueue(input)).resolves.toMatchObject({ payload: input.payload })
        expect(validateRuntimeCommandOutboxPayload(input.payload)).toEqual(input.payload)

        const sensitiveUuid = buildInput({ payload: { userId: '019b0000-0000-7000-8000-000000000022' } })
        await expect(createRuntimeCommandOutboxStore(executor).enqueue(sensitiveUuid)).rejects.toMatchObject({
            code: 'INVALID_INPUT',
            validationStage: 'payload'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)

        const phoneLikeFacilityId = buildInput({ payload: { facilityId: '+1 (212) 555-0199' } })
        await expect(createRuntimeCommandOutboxStore(executor).enqueue(phoneLikeFacilityId)).rejects.toMatchObject({
            code: 'INVALID_INPUT',
            validationStage: 'payload'
        } satisfies Partial<RuntimeCommandOutboxStoreError>)

        expect(query).toHaveBeenCalledTimes(1)
    })

    it('rolls back the domain mutation and outbox insert in the same transaction', async () => {
        let persistedOutboxRows = 0
        let domainMutationApplied = false
        const input = buildInput()
        let executor: DbExecutor
        const query = jest.fn(async (sql: string, parameters?: unknown[]) => {
            if (sql.includes('UPDATE applications.obj_applications')) {
                domainMutationApplied = true
                return []
            }
            if (sql.includes('INSERT INTO applications.obj_runtime_command_outbox')) {
                persistedOutboxRows += 1
                return [buildRow(input, String(parameters?.[0]))]
            }
            return []
        })

        executor = {
            query: async <T>(sql: string, parameters?: unknown[]) => (await query(sql, parameters)) as T[],
            transaction: async <T>(callback: (transactionExecutor: DbExecutor) => Promise<T>) => {
                const previousOutboxRows = persistedOutboxRows
                const previousDomainMutation = domainMutationApplied
                try {
                    return await callback(executor)
                } catch (error) {
                    persistedOutboxRows = previousOutboxRows
                    domainMutationApplied = previousDomainMutation
                    throw error
                }
            },
            isReleased: () => false
        }

        await expect(
            executor.transaction(async (transactionExecutor) => {
                await transactionExecutor.query('UPDATE applications.obj_applications SET description = $1 WHERE id = $2', [
                    '{}',
                    input.applicationId
                ])
                await createRuntimeCommandOutboxStore(transactionExecutor).enqueue(input)
                throw new Error('force rollback')
            })
        ).rejects.toThrow('force rollback')

        expect(domainMutationApplied).toBe(false)
        expect(persistedOutboxRows).toBe(0)
    })

    it('dead-letters exhausted expired claims before selecting eligible work', async () => {
        const { executor, query } = createExecutor(async () => [])

        await expect(createRuntimeCommandOutboxStore(executor).claimBatch({ limit: 5, leaseMs: 30_000, maxAttempts: 2 })).resolves.toEqual(
            []
        )

        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls[0]?.[0]).toContain("last_error_code = 'ATTEMPTS_EXHAUSTED'")
        expect(query.mock.calls[0]?.[1]).toEqual([2])
        expect(query.mock.calls[1]?.[0]).toContain('FOR UPDATE SKIP LOCKED')
        expect(query.mock.calls[1]?.[0]).toContain('attempt_count < $3')
        expect(query.mock.calls[1]?.[1]).toEqual([5, 30_000, 2])
    })
})
