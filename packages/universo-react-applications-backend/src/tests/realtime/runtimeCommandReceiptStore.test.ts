import { generateUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import {
    createRuntimeCommandReceiptStore,
    RuntimeCommandReceiptStoreError,
    type CompleteRuntimeCommandReceiptInput,
    type RuntimeCommandReceiptInput
} from '../../realtime/runtimeCommandReceiptStore'

const buildInput = (overrides: Partial<RuntimeCommandReceiptInput> = {}): RuntimeCommandReceiptInput => ({
    operationId: generateUuidV7(),
    applicationId: generateUuidV7(),
    actorId: generateUuidV7(),
    workspaceId: generateUuidV7(),
    commandName: 'mmoomm.gate.reserve',
    requestFingerprint: 'a'.repeat(64),
    ...overrides
})

const buildRow = (
    input: RuntimeCommandReceiptInput,
    overrides: Partial<{
        operationId: string
        applicationId: string
        actorId: string
        workspaceId: string | null
        commandName: string
        requestFingerprint: string
        status: string
        result: unknown
        resultIsSqlNull: boolean
    }> = {}
) => ({
    operationId: input.operationId,
    applicationId: input.applicationId,
    actorId: input.actorId,
    workspaceId: input.workspaceId,
    commandName: input.commandName,
    requestFingerprint: input.requestFingerprint,
    status: 'completed',
    result: { accepted: true },
    resultIsSqlNull: false,
    ...overrides
})

const createExecutor = (runQuery: (sql: string, parameters?: unknown[]) => Promise<unknown[]>) => {
    const query = jest.fn(runQuery)
    let executor: DbExecutor
    executor = {
        query: async <T>(sql: string, parameters?: unknown[]) => (await query(sql, parameters)) as T[],
        transaction: jest.fn(async <T>(callback: (transactionExecutor: DbExecutor) => Promise<T>) => callback(executor)),
        isReleased: () => false
    }
    return { executor, query }
}

describe('runtime command receipt store', () => {
    it('claims a new operation with schema-qualified parameterized SQL and no transaction wrapper', async () => {
        const input = buildInput()
        const { executor, query } = createExecutor(async (sql) =>
            sql.includes('INSERT INTO applications.obj_runtime_command_receipts') ? [{ operationId: input.operationId }] : []
        )

        await expect(createRuntimeCommandReceiptStore(executor).claim(input)).resolves.toEqual({ kind: 'claimed' })

        expect(query).toHaveBeenCalledTimes(1)
        const [sql, parameters] = query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('INSERT INTO applications.obj_runtime_command_receipts')
        expect(sql).toContain('actor_id')
        expect(sql).toContain("VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'processing', NULL)")
        expect(sql).toContain('ON CONFLICT (operation_id) DO NOTHING')
        expect(sql).toContain('RETURNING operation_id::text AS "operationId"')
        expect(sql).not.toContain(input.operationId)
        expect(sql).not.toContain(input.requestFingerprint)
        expect(parameters).toEqual([
            input.operationId,
            input.applicationId,
            input.actorId,
            input.workspaceId,
            input.commandName,
            input.requestFingerprint
        ])
        expect(executor.transaction).not.toHaveBeenCalled()
    })

    it('returns a completed result only when operation scope and fingerprint exactly match', async () => {
        const input = buildInput({ workspaceId: null })
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('INSERT INTO applications.obj_runtime_command_receipts')) return []
            if (sql.includes('SELECT operation_id::text')) return [buildRow(input, { result: { gate: 'arrived', world: 'world-b' } })]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).claim(input)).resolves.toEqual({
            kind: 'replayed',
            result: { gate: 'arrived', world: 'world-b' }
        })

        expect(query).toHaveBeenCalledTimes(2)
        const [selectSql, selectParameters] = query.mock.calls[1] as [string, unknown[]]
        expect(selectSql).toContain('FROM applications.obj_runtime_command_receipts')
        expect(selectSql).toContain('actor_id::text AS "actorId"')
        expect(selectSql).toContain('WHERE operation_id = $1::uuid')
        expect(selectSql).toContain('FOR UPDATE')
        expect(selectParameters).toEqual([input.operationId])
        expect(executor.transaction).not.toHaveBeenCalled()
    })

    it('replays a completed JSON null result without confusing it with SQL NULL', async () => {
        const input = buildInput()
        const { executor } = createExecutor(async (sql) => {
            if (sql.includes('INSERT INTO applications.obj_runtime_command_receipts')) return []
            if (sql.includes('SELECT operation_id::text')) return [buildRow(input, { result: null, resultIsSqlNull: false })]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).claim(input)).resolves.toEqual({ kind: 'replayed', result: null })
    })

    it.each([
        ['application', (input: RuntimeCommandReceiptInput) => ({ ...input, applicationId: generateUuidV7() })],
        ['actor', (input: RuntimeCommandReceiptInput) => ({ ...input, actorId: generateUuidV7() })],
        ['workspace', (input: RuntimeCommandReceiptInput) => ({ ...input, workspaceId: null })],
        ['command', (input: RuntimeCommandReceiptInput) => ({ ...input, commandName: 'mmoomm.gate.commit' })],
        ['fingerprint', (input: RuntimeCommandReceiptInput) => ({ ...input, requestFingerprint: 'b'.repeat(64) })]
    ])('fails closed when an operation ID is reused with a different %s', async (_field, alterInput) => {
        const input = buildInput()
        const existing = buildRow(input)
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('INSERT INTO applications.obj_runtime_command_receipts')) return []
            if (sql.includes('SELECT operation_id::text')) return [existing]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).claim(alterInput(input))).rejects.toMatchObject({
            code: 'OPERATION_CONFLICT'
        } satisfies Partial<RuntimeCommandReceiptStoreError>)
        expect(query).toHaveBeenCalledTimes(2)
    })

    it('rejects a committed matching processing receipt instead of claiming it twice', async () => {
        const input = buildInput()
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('INSERT INTO applications.obj_runtime_command_receipts')) return []
            if (sql.includes('SELECT operation_id::text'))
                return [buildRow(input, { status: 'processing', result: null, resultIsSqlNull: true })]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).claim(input)).rejects.toMatchObject({ code: 'INCOMPLETE_RECEIPT' })
        expect(query).toHaveBeenCalledTimes(2)
    })

    it('completes a matching processing receipt with deterministic bounded JSON', async () => {
        const input = buildInput({ workspaceId: null })
        const completion: CompleteRuntimeCommandReceiptInput = {
            ...input,
            result: { z: [3, { second: true, first: 'ok' }], a: 'done' }
        }
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('SELECT operation_id::text'))
                return [buildRow(input, { status: 'processing', result: null, resultIsSqlNull: true })]
            if (sql.includes('UPDATE applications.obj_runtime_command_receipts')) return [{ operationId: input.operationId }]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).complete(completion)).resolves.toBeUndefined()

        expect(query).toHaveBeenCalledTimes(2)
        const [selectSql] = query.mock.calls[0] as [string, unknown[]]
        expect(selectSql).toContain('FOR UPDATE')
        const [updateSql, parameters] = query.mock.calls[1] as [string, unknown[]]
        expect(updateSql).toContain('UPDATE applications.obj_runtime_command_receipts')
        expect(updateSql).toContain("status = 'completed'")
        expect(updateSql).toContain('completed_at = NOW()')
        expect(updateSql).toContain("AND status = 'processing'")
        expect(updateSql).toContain('workspace_id IS NOT DISTINCT FROM $4::uuid')
        expect(updateSql).toContain('actor_id = $3::uuid')
        expect(updateSql).toContain('request_fingerprint = $6')
        expect(updateSql).toContain('RETURNING operation_id::text AS "operationId"')
        expect(parameters).toEqual([
            input.operationId,
            input.applicationId,
            input.actorId,
            null,
            input.commandName,
            input.requestFingerprint,
            '{"a":"done","z":[3,{"first":"ok","second":true}]}'
        ])
        expect(executor.transaction).not.toHaveBeenCalled()
    })

    it('accepts the bounded maximum-shape snapshot used by the structure-placement contract', async () => {
        const input = buildInput({ commandName: 'mmoomm.structure-placement.snapshot' })
        const localizedText = { en: 'E'.repeat(120), ru: 'Р'.repeat(120) }
        const blueprints = Array.from({ length: 64 }, (_, blueprintIndex) => ({
            blueprintCode: `blueprint-${blueprintIndex}`,
            name: localizedText,
            description: localizedText,
            availableAtCurrentPosition: true,
            costs: Array.from({ length: 32 }, (_, costIndex) => ({
                itemName: localizedText,
                requiredQuantity: costIndex + 1,
                availableQuantity: costIndex
            }))
        }))
        const placements = Array.from({ length: 500 }, (_, index) => ({
            placementId: generateUuidV7(),
            blueprintCode: 'habitat',
            zoneCode: 'frontier',
            position: { x: index, y: 0, z: 0 },
            collisionRadiusMm: 1000,
            name: localizedText,
            placedAtMs: index
        }))
        const completion: CompleteRuntimeCommandReceiptInput = {
            ...input,
            result: { revision: 1, serverNowMs: 1, worldName: localizedText, blueprints, placements }
        }
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('SELECT operation_id::text'))
                return [buildRow(input, { status: 'processing', result: null, resultIsSqlNull: true })]
            if (sql.includes('UPDATE applications.obj_runtime_command_receipts')) return [{ operationId: input.operationId }]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).complete(completion)).resolves.toBeUndefined()

        expect(query).toHaveBeenCalledTimes(2)
        const parameters = query.mock.calls[1]?.[1] as unknown[]
        expect(JSON.parse(parameters[6] as string)).toMatchObject({
            placements: expect.arrayContaining([expect.objectContaining({ blueprintCode: 'habitat' })])
        })
        expect(Buffer.byteLength(parameters[6] as string, 'utf8')).toBeGreaterThan(512 * 1024)
        expect(JSON.parse(parameters[6] as string).blueprints).toHaveLength(64)
        expect(JSON.parse(parameters[6] as string).placements).toHaveLength(500)
    })

    it('refuses completion when the stored scope differs and does not issue an update', async () => {
        const input = buildInput()
        const completion: CompleteRuntimeCommandReceiptInput = { ...input, result: { ok: true } }
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('SELECT operation_id::text')) return [buildRow(input, { actorId: generateUuidV7(), status: 'processing' })]
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).complete(completion)).rejects.toMatchObject({ code: 'OPERATION_CONFLICT' })
        expect(query).toHaveBeenCalledTimes(1)
    })

    it('refuses to complete a receipt that is already completed', async () => {
        const input = buildInput()
        const { executor, query } = createExecutor(async (sql) =>
            sql.includes('SELECT operation_id::text') ? [buildRow(input, { status: 'completed' })] : []
        )

        await expect(createRuntimeCommandReceiptStore(executor).complete({ ...input, result: { changed: true } })).rejects.toMatchObject({
            code: 'OPERATION_CONFLICT'
        })
        expect(query).toHaveBeenCalledTimes(1)
    })

    it('verifies exactly one row was completed', async () => {
        const input = buildInput()
        const completion: CompleteRuntimeCommandReceiptInput = { ...input, result: null }
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('SELECT operation_id::text'))
                return [buildRow(input, { status: 'processing', result: null, resultIsSqlNull: true })]
            if (sql.includes('UPDATE applications.obj_runtime_command_receipts')) return []
            return []
        })

        await expect(createRuntimeCommandReceiptStore(executor).complete(completion)).rejects.toMatchObject({ code: 'OPERATION_CONFLICT' })
        expect(query).toHaveBeenCalledTimes(2)
    })

    it('validates UUIDs, command names and fingerprints before issuing SQL', async () => {
        const { executor, query } = createExecutor(async () => [])
        const valid = buildInput()
        const invalidInputs = [
            { ...valid, operationId: '550e8400-e29b-41d4-a716-446655440000' },
            { ...valid, applicationId: 'application-id' },
            { ...valid, actorId: 'actor-id' },
            { ...valid, workspaceId: 'workspace-id' },
            { ...valid, commandName: 'Mmoomm.Gate.Reserve' },
            { ...valid, commandName: 'mmoomm..gate' },
            { ...valid, commandName: `${valid.commandName}\n` },
            { ...valid, requestFingerprint: 'A'.repeat(64) },
            { ...valid, requestFingerprint: 'f'.repeat(63) },
            { ...valid, requestFingerprint: `${'f'.repeat(64)}\n` }
        ]

        for (const invalid of invalidInputs) {
            await expect(createRuntimeCommandReceiptStore(executor).claim(invalid)).rejects.toBeInstanceOf(RuntimeCommandReceiptStoreError)
        }
        expect(query).not.toHaveBeenCalled()
    })

    it('accepts a null workspace and stores a JSON null result distinctly from SQL NULL', async () => {
        const input = buildInput({ workspaceId: null })
        const completion: CompleteRuntimeCommandReceiptInput = { ...input, result: null }
        const { executor, query } = createExecutor(async (sql) => {
            if (sql.includes('SELECT operation_id::text'))
                return [buildRow(input, { status: 'processing', result: null, resultIsSqlNull: true })]
            if (sql.includes('UPDATE applications.obj_runtime_command_receipts')) return [{ operationId: input.operationId }]
            return []
        })

        await createRuntimeCommandReceiptStore(executor).complete(completion)

        const parameters = query.mock.calls[1]?.[1] as unknown[]
        expect(parameters[3]).toBeNull()
        expect(parameters[6]).toBe('null')
    })

    it('accepts a valid non-v7 UUID for workspace while still requiring UUID v7 operation IDs', async () => {
        const input = buildInput({ workspaceId: '550e8400-e29b-41d4-a716-446655440000' })
        const { executor, query } = createExecutor(async (sql) =>
            sql.includes('INSERT INTO applications.obj_runtime_command_receipts') ? [{ operationId: input.operationId }] : []
        )

        await expect(createRuntimeCommandReceiptStore(executor).claim(input)).resolves.toEqual({ kind: 'claimed' })
        expect(query.mock.calls[0]?.[1]?.[3]).toBe(input.workspaceId)
    })

    it('rejects unsupported, cyclic, accessor-based and oversized result values without invoking getters', async () => {
        const input = buildInput()
        const getter = jest.fn(() => 'must-not-run')
        const accessorResult = Object.defineProperty({}, 'value', { enumerable: true, get: getter })
        const cyclicResult: Record<string, unknown> = {}
        cyclicResult.self = cyclicResult
        const invalidResults = [undefined, Number.NaN, new Date(), cyclicResult, accessorResult, 'x'.repeat(16 * 1024)]
        const { executor, query } = createExecutor(async () => [])

        for (const result of invalidResults) {
            await expect(createRuntimeCommandReceiptStore(executor).complete({ ...input, result })).rejects.toMatchObject({
                code: 'INVALID_INPUT'
            })
        }
        expect(getter).not.toHaveBeenCalled()
        expect(query).not.toHaveBeenCalled()
    })

    it('fails closed for malformed persisted results and does not expose database error details', async () => {
        const input = buildInput()
        const { executor } = createExecutor(async (sql) => {
            if (sql.includes('INSERT INTO applications.obj_runtime_command_receipts')) return []
            if (sql.includes('SELECT operation_id::text')) {
                return [buildRow(input, { result: undefined, resultIsSqlNull: false })]
            }
            throw new Error('private database detail with token=do-not-leak')
        })

        await expect(createRuntimeCommandReceiptStore(executor).claim(input)).rejects.toMatchObject({ code: 'INVALID_STORED_RECEIPT' })

        const failingExecutor = createExecutor(async () => {
            throw new Error('private database detail with token=do-not-leak')
        })
        try {
            await createRuntimeCommandReceiptStore(failingExecutor.executor).claim(input)
            throw new Error('expected claim to fail')
        } catch (error) {
            expect(error).toBeInstanceOf(RuntimeCommandReceiptStoreError)
            expect(String(error)).not.toContain('do-not-leak')
            expect(String(error)).toContain('STORAGE_FAILURE')
        }
    })
})
