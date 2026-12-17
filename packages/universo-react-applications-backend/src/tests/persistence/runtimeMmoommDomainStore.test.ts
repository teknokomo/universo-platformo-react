import type { DbExecutor } from '@universo-react/utils'
import { createMmoommDomainStore, MmoommDomainStoreError } from '../../persistence/runtimeMmoommDomainStore'

describe('MMOOMM runtime domain store active-row scope', () => {
    it('applies archive and deletion predicates to every runtime read query', async () => {
        const schemaName = 'app_019b0000000070008000000000000001'
        const objectId = '019b0000-0000-7000-8000-000000000101'
        const actorId = '019b0000-0000-7000-8000-000000000102'
        const workspaceId = '019b0000-0000-7000-8000-000000000103'
        const rowId = '019b0000-0000-7000-8000-000000000104'
        const queries: string[] = []
        const query = jest.fn(async (sql: string) => {
            queries.push(sql)
            if (sql.includes('_app_objects')) return [{ id: objectId, codename: 'FlightShip', table_name: 'obj_flight_ships' }]
            if (sql.includes('_app_components')) {
                return [
                    { codename: 'OwnerUserId', column_name: 'owner_user_id', data_type: 'STRING' },
                    { codename: 'Quantity', column_name: 'quantity', data_type: 'NUMBER' }
                ]
            }
            if (sql.includes('SUM(')) return [{ total: 0 }]
            return []
        })
        const store = createMmoommDomainStore({
            executor: { query } as unknown as DbExecutor,
            schemaName,
            workspaceId,
            workspacesEnabled: true,
            actorId
        })

        await expect(store.findById('FlightShip', rowId, false)).rejects.toMatchObject({
            name: 'MmoommDomainStoreError',
            code: 'ROW_NOT_FOUND'
        } satisfies Partial<MmoommDomainStoreError>)
        await expect(store.findByField('FlightShip', 'OwnerUserId', actorId, false)).resolves.toBeNull()
        await expect(
            store.listByField({ codename: 'FlightShip', fieldCodename: 'OwnerUserId', fieldValue: actorId, limit: 10 })
        ).resolves.toEqual([])
        await expect(store.list({ codename: 'FlightShip', limit: 10 })).resolves.toEqual([])
        await expect(store.listOwned({ codename: 'FlightShip', limit: 10 })).resolves.toEqual([])
        await expect(
            store.sumOwnedField({
                codename: 'FlightShip',
                sumField: 'Quantity',
                filters: [{ fieldCodename: 'OwnerUserId', value: actorId }]
            })
        ).resolves.toBe(0)

        const domainReads = queries.filter((sql) => sql.includes('obj_flight_ships'))
        expect(domainReads).toHaveLength(6)
        for (const sql of domainReads) {
            for (const flag of ['_upl_archived', '_upl_deleted', '_app_archived', '_app_deleted']) {
                expect(sql).toContain(`"${flag}" = false`)
            }
        }
    })

    it('supports bounded catalog reads with an overflow sentinel above 500 rows', async () => {
        const objectId = '019b0000-0000-7000-8000-000000000201'
        const calls: Array<{ sql: string; parameters: unknown[] }> = []
        const query = jest.fn(async (sql: string, parameters: unknown[] = []) => {
            calls.push({ sql, parameters })
            if (sql.includes('_app_objects')) {
                return [{ id: objectId, codename: 'MmoommItemDefinition', table_name: 'obj_item_definitions' }]
            }
            if (sql.includes('_app_components')) {
                return [{ codename: 'Code', column_name: 'code', data_type: 'STRING' }]
            }
            return []
        })
        const store = createMmoommDomainStore({
            executor: { query } as unknown as DbExecutor,
            schemaName: 'app_019b0000000070008000000000000001',
            workspaceId: null,
            workspacesEnabled: false,
            actorId: '019b0000-0000-7000-8000-000000000202'
        })

        await expect(store.list({ codename: 'MmoommItemDefinition', limit: 513, orderBy: 'Code' })).resolves.toEqual([])
        expect(calls).toHaveLength(3)
        expect(calls[2]).toMatchObject({ parameters: [513] })
        expect(calls[2]?.sql).toContain('LIMIT $1')

        await expect(store.list({ codename: 'MmoommItemDefinition', limit: 1_025 })).rejects.toMatchObject({
            name: 'MmoommDomainStoreError',
            code: 'OBJECT_SCHEMA_INVALID'
        } satisfies Partial<MmoommDomainStoreError>)
        expect(calls).toHaveLength(3)
    })
})
