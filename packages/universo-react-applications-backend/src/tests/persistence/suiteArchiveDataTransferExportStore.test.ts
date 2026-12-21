import type { DbExecutor } from '@universo-react/utils'
import { createSuiteArchiveDataTransferExportStore } from '../../persistence/suiteArchiveDataTransferExportStore'

const schemaName = 'app_123e4567e89b42d3a456426614174002'
const ownerId = '123e4567-e89b-42d3-a456-426614174002'

describe('suiteArchiveDataTransferExportStore', () => {
    it('selects owned row IDs when the allowlisted projection has no extra columns', async () => {
        const query = jest
            .fn<Promise<unknown[]>, [string, readonly unknown[] | undefined]>()
            .mockResolvedValue([{ id: '019ccefc-2f7b-7b36-82f4-85cdb1312291' }])
        const store = createSuiteArchiveDataTransferExportStore({ query } as unknown as DbExecutor)

        const rows = await store.listOwnedActiveRows({
            schemaName,
            tableName: 'mmoomm_player_profile',
            ownerColumnName: 'owner_user_id',
            projectedColumnNames: [],
            ownerId,
            maxRecords: 0
        })

        expect(rows).toEqual([{ id: '019ccefc-2f7b-7b36-82f4-85cdb1312291' }])
        expect(query).toHaveBeenCalledWith(expect.stringMatching(/SELECT source_row\."id" AS id\s+FROM/u), [ownerId, 1])
    })
})
