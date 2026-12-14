import type { SqlQueryable } from '@universo-react/utils'
import { hasMetahubSourceDependents } from '../../persistence/metahubSourceDependenciesStore'

const sourceMetahubId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f904'
const excludedDependencyId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f903'

describe('metahubSourceDependenciesStore', () => {
    it('excludes the dependency being removed when probing for remaining dependents', async () => {
        const query = jest.fn(async () => [])
        const executor = { query } as unknown as SqlQueryable

        await expect(hasMetahubSourceDependents(executor, sourceMetahubId, excludedDependencyId)).resolves.toBe(false)

        expect(query).toHaveBeenCalledTimes(1)
        const [sql, params] = query.mock.calls[0] ?? []
        expect(String(sql)).toContain('source_metahub_id = $1')
        expect(String(sql)).toContain('id <> $2')
        expect(String(sql)).toContain('_upl_deleted = false')
        expect(String(sql)).toContain('_upl_archived = false')
        expect(params).toEqual([sourceMetahubId, excludedDependencyId])
    })
})
