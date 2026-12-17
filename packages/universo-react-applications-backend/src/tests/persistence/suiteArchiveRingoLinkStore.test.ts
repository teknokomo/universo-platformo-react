import type { DbExecutor } from '@universo-react/utils'
import { listSuiteArchiveRingoProviderLinks } from '../../persistence/suiteArchiveRingoLinkStore'

const consumerApplicationIds = ['019ccefc-2f7b-7b36-82f4-85cdb1312268', '019ccefc-2f7b-7b36-82f4-85cdb1312291']

describe('suite archive Ringo link store', () => {
    it('returns no rows without querying for an empty consumer set', async () => {
        const query = jest.fn()
        const executor = { query } as unknown as DbExecutor

        await expect(listSuiteArchiveRingoProviderLinks(executor, [])).resolves.toEqual([])
        expect(query).not.toHaveBeenCalled()
    })

    it('loads all active links for the selected consumers with a bound UUID array', async () => {
        const rows = [
            {
                consumerApplicationId: consumerApplicationIds[0],
                providerApplicationId: consumerApplicationIds[1],
                capability: 'messaging.conversations',
                contractVersion: '2',
                consumerWorkspaceId: null,
                providerWorkspaceId: null
            }
        ]
        const query = jest.fn().mockResolvedValue(rows)
        const executor = { query } as unknown as DbExecutor

        await expect(listSuiteArchiveRingoProviderLinks(executor, consumerApplicationIds)).resolves.toEqual(rows)
        expect(query).toHaveBeenCalledTimes(1)
        expect(query.mock.calls[0]?.[0]).toContain('consumer_application_id = ANY($1::uuid[])')
        expect(query.mock.calls[0]?.[0]).toContain("access_state = 'active'")
        expect(query.mock.calls[0]?.[1]).toEqual([consumerApplicationIds])
    })
})
