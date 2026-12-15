import type { DbExecutor } from '@universo-react/utils'
import { getApplicationConnectorPublicationSourceOrder } from '../../persistence/connectorsStore'

const makeExecutor = (rows: unknown[] = []) =>
    ({ query: jest.fn().mockResolvedValue(rows) } as unknown as DbExecutor & { query: jest.Mock })

describe('application connector publication source order persistence', () => {
    const applicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312269'

    it('derives the next order from active publication-linked connectors', async () => {
        const executor = makeExecutor([{ lastSortOrder: '1350' }])

        await expect(getApplicationConnectorPublicationSourceOrder(executor, applicationId)).resolves.toBe(1351)

        const [sql, parameters] = executor.query.mock.calls[0] as [string, unknown[]]
        expect(sql).toContain('MAX(c.sort_order)')
        expect(sql).toContain('applications.obj_connectors c')
        expect(sql).toContain('applications.rel_connector_publications cp')
        expect(sql).toContain('c.application_id = $1')
        expect(parameters).toEqual([applicationId])
    })

    it('starts at zero when there are no active publication sources', async () => {
        const executor = makeExecutor([{ lastSortOrder: null }])

        await expect(getApplicationConnectorPublicationSourceOrder(executor, applicationId)).resolves.toBe(0)
    })

    it('rejects invalid persisted sort-order values', async () => {
        const executor = makeExecutor([{ lastSortOrder: 'not-an-integer' }])

        await expect(getApplicationConnectorPublicationSourceOrder(executor, applicationId)).rejects.toThrow(
            'Invalid application connector publication source order'
        )
    })
})
