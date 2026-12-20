import type { DbExecutor } from '@universo-react/utils'
import {
    createSuiteArchiveImportDataTransferObjectStore,
    SuiteArchiveImportDataTransferStoreError
} from '../../persistence/suiteArchiveImportDataTransferObjectStore'

const targetOwnerId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const objectId = '019ccefc-2f7b-7b36-82f4-85cdb1312269'
const rowId = '019ccefc-2f7b-7b36-82f4-85cdb1312270'

const storageBinding = {
    objectCodename: 'MmoommPlayerProfile',
    ownerFieldCodename: 'OwnerUserId',
    revisionFieldCodename: 'Revision',
    stateFieldCodename: 'StateJson'
} as const

const targetRow = (overrides: Record<string, unknown> = {}) => ({
    id: rowId,
    _upl_version: 3,
    owner_user_id: targetOwnerId,
    revision: 2,
    state_json: JSON.stringify({ ownerUserId: targetOwnerId, revision: 2, selection: {}, settings: {} }),
    ...overrides
})

const createExecutor = (options: { readonly targetRows?: readonly Record<string, unknown>[] } = {}) => {
    const calls: Array<{ readonly sql: string; readonly parameters: unknown[] }> = []
    const targetRows = options.targetRows ?? [targetRow()]
    const executor = {
        async query<T>(sql: string, parameters: unknown[] = []): Promise<T[]> {
            calls.push({ sql, parameters })
            if (sql.includes('FROM "app_123e4567e89b42d3a456426614174002"."_app_objects"'))
                return [{ id: objectId, table_name: 'obj_player_profiles' } as T]
            if (sql.includes('FROM "app_123e4567e89b42d3a456426614174002"."_app_components"')) {
                return [
                    { codename: 'OwnerUserId', column_name: 'owner_user_id', data_type: 'STRING' },
                    { codename: 'Revision', column_name: 'revision', data_type: 'NUMBER' },
                    { codename: 'StateJson', column_name: 'state_json', data_type: 'STRING' }
                ] as T[]
            }
            if (sql.includes('FROM "app_123e4567e89b42d3a456426614174002"."obj_player_profiles"')) return [...targetRows] as T[]
            if (sql.startsWith('UPDATE "app_123e4567e89b42d3a456426614174002"."obj_player_profiles"')) {
                return [targetRow({ revision: parameters[0], state_json: parameters[1], _upl_version: 4 })] as T[]
            }
            if (sql.startsWith('INSERT INTO "app_123e4567e89b42d3a456426614174002"."obj_player_profiles"')) {
                return [
                    targetRow({
                        id: parameters[0],
                        owner_user_id: parameters[1],
                        revision: parameters[2],
                        state_json: parameters[3]
                    })
                ] as T[]
            }
            if (sql.includes('pg_advisory_xact_lock')) return []
            throw new Error(`Unexpected SQL in test: ${sql}`)
        },
        async transaction<T>(callback: (tx: DbExecutor) => Promise<T>): Promise<T> {
            return callback(executor as DbExecutor)
        },
        isReleased: () => false
    }
    return { executor: executor as DbExecutor, calls }
}

const createStore = (executor: DbExecutor) =>
    createSuiteArchiveImportDataTransferObjectStore({
        executor,
        schemaName: 'app_123e4567e89b42d3a456426614174002',
        actorUserId: targetOwnerId,
        storageBinding
    })

describe('suiteArchiveImportDataTransferObjectStore', () => {
    it('locks and resolves only an active profile owned by the authenticated importer', async () => {
        const { executor, calls } = createExecutor()
        const store = createStore(executor)

        const row = await store.findOwned(targetOwnerId)

        expect(row).toMatchObject({ id: rowId, ownerUserId: targetOwnerId, revision: 2, version: 3 })
        const targetQuery = calls.find(({ sql }) => sql.includes('FROM "app_123e4567e89b42d3a456426614174002"."obj_player_profiles"'))
        expect(targetQuery?.sql).toContain('"owner_user_id" = $1')
        expect(targetQuery?.sql).toContain('FOR UPDATE')
        expect(targetQuery?.parameters).toEqual([targetOwnerId])
    })

    it('fails closed when the owner lookup is ambiguous', async () => {
        const { executor } = createExecutor({ targetRows: [targetRow(), targetRow({ id: '019ccefc-2f7b-7b36-82f4-85cdb1312271' })] })
        const store = createStore(executor)

        await expect(store.findOwned(targetOwnerId)).rejects.toMatchObject({
            code: 'TARGET_ROW_AMBIGUOUS'
        } satisfies Partial<SuiteArchiveImportDataTransferStoreError>)
    })

    it('includes the authenticated owner and optimistic version in UPDATE predicates', async () => {
        const { executor, calls } = createExecutor()
        const store = createStore(executor)

        const updated = await store.updateOwned({
            rowId,
            ownerUserId: targetOwnerId,
            expectedVersion: 3,
            revision: 3,
            stateJson: JSON.stringify({ ownerUserId: targetOwnerId, revision: 3, selection: {}, settings: { theme: 'dark' } })
        })

        const update = calls.find(({ sql }) => sql.startsWith('UPDATE "app_123e4567e89b42d3a456426614174002"."obj_player_profiles"'))
        expect(update?.sql).toContain('"owner_user_id" = $5')
        expect(update?.sql).toContain('COALESCE("_upl_version", 1) = $6')
        expect(update?.parameters.slice(3)).toEqual([rowId, targetOwnerId, 3])
        expect(updated.version).toBe(4)
    })

    it('creates a platform UUID v7 row bound to the importing principal', async () => {
        const { executor, calls } = createExecutor({ targetRows: [] })
        const store = createStore(executor)

        const inserted = await store.insertOwned({
            rowId,
            ownerUserId: targetOwnerId,
            revision: 0,
            stateJson: JSON.stringify({ ownerUserId: targetOwnerId, revision: 0, selection: {}, settings: {} })
        })

        const insert = calls.find(({ sql }) => sql.startsWith('INSERT INTO "app_123e4567e89b42d3a456426614174002"."obj_player_profiles"'))
        expect(inserted.id).toBe(rowId)
        expect(insert?.parameters[0]).toBe(rowId)
        expect(insert?.parameters[1]).toBe(targetOwnerId)
        expect(insert?.sql).toContain('RETURNING *')
    })

    it('rejects a target row ID that is not UUID v7', async () => {
        const { executor, calls } = createExecutor({ targetRows: [] })
        const store = createStore(executor)

        await expect(
            store.insertOwned({
                rowId: '123e4567-e89b-42d3-a456-426614174000',
                ownerUserId: targetOwnerId,
                revision: 0,
                stateJson: JSON.stringify({ ownerUserId: targetOwnerId, revision: 0, selection: {}, settings: {} })
            })
        ).rejects.toMatchObject({ code: 'OBJECT_SCHEMA_INVALID' } satisfies Partial<SuiteArchiveImportDataTransferStoreError>)
        expect(calls).toHaveLength(0)
    })
})
