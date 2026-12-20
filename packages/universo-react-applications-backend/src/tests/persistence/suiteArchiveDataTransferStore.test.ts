import type { DbExecutor } from '@universo-react/utils'
import {
    findSuiteArchiveDataTransferReceipt,
    insertSuiteArchiveDataTransferReceipt,
    type SuiteArchiveDataTransferReceipt
} from '../../persistence/suiteArchiveDataTransferStore'

const input = {
    targetApplicationId: '01890f3e-7c00-7000-8000-000000000001',
    operationId: 'a'.repeat(64),
    datasetKey: 'seed.catalog-items',
    sourceRecordSha256: 'b'.repeat(64),
    targetRecordId: '01890f3e-7c00-7000-8000-000000000002',
    payloadSha256: 'c'.repeat(64),
    mappingSha256: 'd'.repeat(64)
}

const receipt: SuiteArchiveDataTransferReceipt = {
    ...input,
    createdAt: '2026-12-20T12:00:00.000Z'
}

const createExecutor = (): DbExecutor =>
    ({
        query: jest.fn(),
        transaction: jest.fn(),
        isReleased: () => false
    } as unknown as DbExecutor)

describe('suite archive data transfer receipt store', () => {
    it('finds by application and hash-only operation, dataset and source-record keys', async () => {
        const executor = createExecutor()
        const query = executor.query as jest.Mock
        query.mockResolvedValueOnce([receipt])

        await expect(
            findSuiteArchiveDataTransferReceipt(executor, {
                targetApplicationId: input.targetApplicationId,
                operationId: input.operationId,
                datasetKey: input.datasetKey,
                sourceRecordSha256: input.sourceRecordSha256
            })
        ).resolves.toEqual(receipt)

        expect(query).toHaveBeenCalledTimes(1)
        expect(query.mock.calls[0]?.[0]).toContain('"applications"."obj_suite_archive_data_transfer_receipts"')
        expect(query.mock.calls[0]?.[0]).toContain('"source_record_sha256" = $4')
        expect(query.mock.calls[0]?.[1]).toEqual([input.targetApplicationId, input.operationId, input.datasetKey, input.sourceRecordSha256])
    })

    it('inserts with RETURNING and returns the persisted target UUID v7', async () => {
        const executor = createExecutor()
        const query = executor.query as jest.Mock
        query.mockResolvedValueOnce([receipt])

        const saved = await insertSuiteArchiveDataTransferReceipt(executor, input)

        expect(saved).toEqual(receipt)
        expect(saved.targetRecordId).toBe(input.targetRecordId)
        expect(query).toHaveBeenCalledTimes(1)
        expect(query.mock.calls[0]?.[0]).toContain('RETURNING')
        expect(query.mock.calls[0]?.[0]).toContain('ON CONFLICT')
        expect(query.mock.calls[0]?.[0]).toContain('DO NOTHING')
        expect(query.mock.calls[0]?.[0]).not.toMatch(/DO\s+UPDATE/iu)
        expect(query.mock.calls[0]?.[1]).toEqual([
            input.targetApplicationId,
            input.operationId,
            input.datasetKey,
            input.sourceRecordSha256,
            input.targetRecordId,
            input.payloadSha256,
            input.mappingSha256
        ])
    })

    it('re-reads a matching unique-key conflict and rejects any changed immutable mapping', async () => {
        const executor = createExecutor()
        const query = executor.query as jest.Mock
        query.mockResolvedValueOnce([]).mockResolvedValueOnce([receipt])

        await expect(insertSuiteArchiveDataTransferReceipt(executor, input)).resolves.toEqual(receipt)
        expect(query).toHaveBeenCalledTimes(2)

        const conflictingReceipts: SuiteArchiveDataTransferReceipt[] = [
            { ...receipt, targetRecordId: '01890f3e-7c00-7000-8000-000000000003' },
            { ...receipt, payloadSha256: 'e'.repeat(64) },
            { ...receipt, mappingSha256: 'f'.repeat(64) }
        ]

        for (const conflictingReceipt of conflictingReceipts) {
            const conflictingExecutor = createExecutor()
            const conflictingQuery = conflictingExecutor.query as jest.Mock
            conflictingQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([conflictingReceipt])

            await expect(insertSuiteArchiveDataTransferReceipt(conflictingExecutor, input)).rejects.toThrow(
                'Suite archive data transfer receipt conflicts with the persisted mapping'
            )
            expect(conflictingQuery).toHaveBeenCalledTimes(2)
            expect(conflictingQuery.mock.calls[0]?.[0]).not.toMatch(/DO\s+UPDATE/iu)
        }
    })

    it('rejects a UUID operation key and a non-v7 target record before querying', async () => {
        const executor = createExecutor()
        const query = executor.query as jest.Mock

        await expect(
            findSuiteArchiveDataTransferReceipt(executor, {
                targetApplicationId: input.targetApplicationId,
                operationId: '01890f3e-7c00-7000-8000-000000000001',
                datasetKey: input.datasetKey,
                sourceRecordSha256: input.sourceRecordSha256
            })
        ).rejects.toThrow('operationId must be a lowercase SHA-256 hex digest')
        await expect(
            findSuiteArchiveDataTransferReceipt(executor, {
                targetApplicationId: input.targetApplicationId,
                operationId: `${'a'.repeat(64)}\n`,
                datasetKey: input.datasetKey,
                sourceRecordSha256: input.sourceRecordSha256
            })
        ).rejects.toThrow('operationId must be a lowercase SHA-256 hex digest')
        await expect(
            insertSuiteArchiveDataTransferReceipt(executor, {
                ...input,
                targetRecordId: '01890f3e-7c00-4000-8000-000000000002'
            })
        ).rejects.toThrow('targetRecordId must be a UUID v7')
        expect(query).not.toHaveBeenCalled()
    })
})
