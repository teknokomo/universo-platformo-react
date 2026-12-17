import type { Knex } from 'knex'
import { createKnexExecutor, qColumn, qSchema, qSchemaTable } from '@universo-react/database'
import { generateUuidV7, isUuidV7 } from '@universo-react/utils'
import { MmoommDomainStoreError, createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import { createTransactionBoundExecutor, createIntegrationKnex, describeIntegration } from './applicationBotBindings.integrationSupport'

const schemaName = `app_${generateUuidV7().replaceAll('-', '')}`
const objectId = generateUuidV7()
const actorId = generateUuidV7()
const otherActorId = generateUuidV7()
const ownerId = generateUuidV7()
const workspaceA = generateUuidV7()
const workspaceB = generateUuidV7()
const rowA = generateUuidV7()
const rowB = generateUuidV7()
const concurrentRow = generateUuidV7()
const otherActorRow = generateUuidV7()
const nomenclatureId = generateUuidV7()
const otherNomenclatureId = generateUuidV7()
const objectTable = 'obj_flight_ships'
const objectCodename = 'FlightShip'

const codenameJson = (content: string): string => JSON.stringify({ _primary: 'en', locales: { en: { content } } })

const createStore = (
    executor: import('@universo-react/utils').DbExecutor,
    workspaceId: string | null = workspaceA,
    storeActorId = actorId
) =>
    createMmoommDomainStore({
        executor,
        schemaName,
        workspaceId,
        workspacesEnabled: true,
        actorId: storeActorId
    })

describeIntegration('MMOOMM runtime domain store PostgreSQL invariants', () => {
    jest.setTimeout(30_000)

    let knex: Knex

    beforeAll(async () => {
        knex = await createIntegrationKnex()
        await knex.raw(`CREATE SCHEMA ${qSchema(schemaName)}`)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, '_app_objects')} (
                id UUID PRIMARY KEY,
                kind TEXT NOT NULL,
                codename JSONB NOT NULL,
                table_name TEXT NULL,
                config JSONB NOT NULL DEFAULT '{}'::jsonb,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, '_app_components')} (
                id UUID PRIMARY KEY,
                object_id UUID NOT NULL,
                parent_component_id UUID NULL,
                codename JSONB NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                column_name TEXT NOT NULL,
                data_type TEXT NOT NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, objectTable)} (
                id UUID PRIMARY KEY,
                owner_user_id UUID NOT NULL,
                controller_id TEXT NULL,
                controller_fencing_token BIGINT NOT NULL DEFAULT 0,
                quantity NUMERIC NOT NULL DEFAULT 0,
                operation_kind TEXT NULL,
                nomenclature_id UUID NULL,
                workspace_id UUID NOT NULL,
                _upl_version INTEGER NOT NULL DEFAULT 1,
                _upl_created_by UUID NULL,
                _upl_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                _upl_updated_by UUID NULL,
                _upl_archived BOOLEAN NOT NULL DEFAULT false,
                _upl_deleted BOOLEAN NOT NULL DEFAULT false,
                _app_archived BOOLEAN NOT NULL DEFAULT false,
                _app_deleted BOOLEAN NOT NULL DEFAULT false
            )
        `)
        await knex.raw(
            `INSERT INTO ${qSchemaTable(schemaName, '_app_objects')} (id, kind, codename, table_name)
             VALUES (?, 'object', ?::jsonb, ?)`,
            [objectId, codenameJson(objectCodename), objectTable]
        )
        const components = [
            { codename: 'OwnerUserId', column: 'owner_user_id', type: 'STRING' },
            { codename: 'ControllerId', column: 'controller_id', type: 'STRING' },
            { codename: 'ControllerFencingToken', column: 'controller_fencing_token', type: 'NUMBER' },
            { codename: 'Quantity', column: 'quantity', type: 'NUMBER' },
            { codename: 'OperationKind', column: 'operation_kind', type: 'STRING' },
            { codename: 'Nomenclature', column: 'nomenclature_id', type: 'REF' }
        ]
        for (const [sortOrder, component] of components.entries()) {
            await knex.raw(
                `INSERT INTO ${qSchemaTable(schemaName, '_app_components')}
                    (id, object_id, codename, sort_order, column_name, data_type)
                 VALUES (?, ?, ?::jsonb, ?, ?, ?)`,
                [generateUuidV7(), objectId, codenameJson(component.codename), sortOrder, component.column, component.type]
            )
        }
        await knex.raw(
            `INSERT INTO ${qSchemaTable(schemaName, objectTable)}
                (id, owner_user_id, workspace_id, _upl_created_by, quantity, operation_kind, nomenclature_id)
             VALUES
                (?, ?, ?, ?, ?, ?, ?),
                (?, ?, ?, ?, ?, ?, ?),
                (?, ?, ?, ?, ?, ?, ?),
                (?, ?, ?, ?, ?, ?, ?)`,
            [
                rowA,
                ownerId,
                workspaceA,
                actorId,
                2.4,
                'Mine',
                nomenclatureId,
                rowB,
                ownerId,
                workspaceB,
                actorId,
                1000,
                'Mine',
                nomenclatureId,
                concurrentRow,
                ownerId,
                workspaceA,
                actorId,
                5,
                'Mine',
                otherNomenclatureId,
                otherActorRow,
                ownerId,
                workspaceA,
                otherActorId,
                50,
                'Mine',
                nomenclatureId
            ]
        )
    })

    afterAll(async () => {
        await knex?.raw(`DROP SCHEMA IF EXISTS ${qSchema(schemaName)} CASCADE`)
        await knex?.destroy()
    })

    it('scopes generated Object rows by workspace and performs version-checked writes', async () => {
        const store = createStore(createKnexExecutor(knex))
        const otherWorkspaceStore = createStore(createKnexExecutor(knex), workspaceB)
        const initial = await store.findById(objectCodename, rowA, false)
        const otherWorkspaceRow = await otherWorkspaceStore.findById(objectCodename, rowB, false)

        expect(initial).toMatchObject({
            id: rowA,
            version: 1,
            fields: { OwnerUserId: ownerId, ControllerId: null }
        })
        expect(otherWorkspaceRow.id).toBe(rowB)
        await expect(store.findById(objectCodename, rowB, false)).rejects.toMatchObject({
            name: 'MmoommDomainStoreError',
            code: 'ROW_NOT_FOUND'
        } satisfies Partial<MmoommDomainStoreError>)

        const inserted = await store.insert({
            codename: objectCodename,
            values: { OwnerUserId: ownerId, ControllerId: 'controller-a', ControllerFencingToken: 1 }
        })
        expect(isUuidV7(inserted.id)).toBe(true)
        expect(inserted.version).toBe(1)
        expect(inserted.fields).toMatchObject({ OwnerUserId: ownerId, ControllerId: 'controller-a' })
        expect(Number(inserted.fields.ControllerFencingToken)).toBe(1)
        await expect(store.findById(objectCodename, inserted.id, false)).resolves.toMatchObject({
            id: inserted.id,
            version: 1,
            fields: { ControllerId: 'controller-a' }
        })
        await expect(otherWorkspaceStore.findById(objectCodename, inserted.id, false)).rejects.toMatchObject({
            code: 'ROW_NOT_FOUND'
        } satisfies Partial<MmoommDomainStoreError>)

        const updated = await store.update({
            codename: objectCodename,
            rowId: rowA,
            expectedVersion: 1,
            values: { ControllerId: 'controller-a', ControllerFencingToken: 1 }
        })
        expect(updated.version).toBe(2)
        expect(updated.fields).toMatchObject({ ControllerId: 'controller-a' })
        await expect(
            store.update({
                codename: objectCodename,
                rowId: rowA,
                expectedVersion: 1,
                values: { ControllerFencingToken: 2 }
            })
        ).rejects.toMatchObject({ code: 'ROW_CONFLICT' } satisfies Partial<MmoommDomainStoreError>)
        const afterStaleUpdate = await store.findById(objectCodename, rowA, false)
        expect(afterStaleUpdate.version).toBe(2)
        expect(Number(afterStaleUpdate.fields.ControllerFencingToken)).toBe(1)

        await expect(
            otherWorkspaceStore.update({
                codename: objectCodename,
                rowId: rowA,
                expectedVersion: 2,
                values: { ControllerFencingToken: 3 }
            })
        ).rejects.toMatchObject({ code: 'ROW_CONFLICT' } satisfies Partial<MmoommDomainStoreError>)
        const afterCrossWorkspaceUpdate = await store.findById(objectCodename, rowA, false)
        expect(afterCrossWorkspaceUpdate.version).toBe(2)
        expect(Number(afterCrossWorkspaceUpdate.fields.ControllerFencingToken)).toBe(1)
    })

    it('lists and aggregates only actor-owned rows inside the active workspace', async () => {
        const store = createStore(createKnexExecutor(knex))
        const rows = await store.list({ codename: objectCodename, limit: 10, orderBy: 'Quantity', direction: 'asc' })
        const ownedRows = await store.listOwned({ codename: objectCodename, limit: 10 })
        const minedOre = await store.sumOwnedField({
            codename: objectCodename,
            sumField: 'Quantity',
            filters: [
                { fieldCodename: 'OperationKind', value: 'Mine' },
                { fieldCodename: 'Nomenclature', value: nomenclatureId }
            ]
        })

        expect(rows).toHaveLength(4)
        expect(ownedRows.map((row) => row.id)).toEqual(expect.arrayContaining([rowA, concurrentRow]))
        expect(ownedRows).toHaveLength(3)
        expect(minedOre).toBe(2.4)
    })

    it('allows only one concurrent writer to commit the same expected version', async () => {
        let readyCount = 0
        let releaseReaders!: () => void
        const bothRead = new Promise<void>((resolve) => {
            releaseReaders = resolve
        })
        const backendIds: string[] = []
        const observedVersions: number[] = []
        const updateInTransaction = (token: number) =>
            knex.transaction(async (transaction) => {
                try {
                    const executor = await createTransactionBoundExecutor(knex, transaction)
                    const backend = await transaction.raw('SELECT pg_backend_pid() AS pid')
                    backendIds.push(String(backend.rows[0]?.pid))
                    const store = createStore(executor)
                    const snapshot = await store.findById(objectCodename, concurrentRow, false)
                    observedVersions.push(snapshot.version)
                    expect(snapshot.version).toBe(1)
                    readyCount += 1
                    if (readyCount === 2) releaseReaders()
                    await bothRead
                    return store.update({
                        codename: objectCodename,
                        rowId: concurrentRow,
                        expectedVersion: snapshot.version,
                        values: { ControllerFencingToken: token }
                    })
                } catch (error) {
                    releaseReaders()
                    throw error
                }
            })

        const outcomes = await Promise.allSettled([updateInTransaction(10), updateInTransaction(20)])
        expect(new Set(backendIds).size).toBe(2)
        expect(observedVersions).toEqual([1, 1])
        const successes = outcomes.filter((outcome) => outcome.status === 'fulfilled')
        const conflicts = outcomes.filter((outcome) => outcome.status === 'rejected')
        expect(successes).toHaveLength(1)
        expect(conflicts).toHaveLength(1)
        expect(conflicts[0]).toMatchObject({ reason: { code: 'ROW_CONFLICT' } })

        const final = await createStore(createKnexExecutor(knex)).findById(objectCodename, concurrentRow, false)
        expect(final.version).toBe(2)
        expect([10, 20]).toContain(Number(final.fields.ControllerFencingToken))
    })

    it('excludes archived domain rows from runtime reads and version-checked writes', async () => {
        const executor = createKnexExecutor(knex)
        const storeA = createStore(executor, workspaceA)
        const storeB = createStore(executor, workspaceB)
        const rowASnapshot = await storeA.findById(objectCodename, rowA, false)
        const rowBSnapshot = await storeB.findById(objectCodename, rowB, false)

        await knex.raw(
            `UPDATE ${qSchemaTable(schemaName, objectTable)}
                SET ${qColumn('_upl_archived')} = true
              WHERE id IN (?, ?)`,
            [rowA, rowB]
        )
        await knex.raw(
            `UPDATE ${qSchemaTable(schemaName, objectTable)}
                SET ${qColumn('_app_archived')} = true
              WHERE id = ?`,
            [rowB]
        )

        await expect(storeA.findById(objectCodename, rowA, false)).rejects.toMatchObject({ code: 'ROW_NOT_FOUND' })
        await expect(storeB.findById(objectCodename, rowB, false)).rejects.toMatchObject({ code: 'ROW_NOT_FOUND' })
        expect((await storeA.list({ codename: objectCodename, limit: 10 })).map((row) => row.id)).not.toContain(rowA)
        expect(
            (
                await storeA.listByField({
                    codename: objectCodename,
                    fieldCodename: 'OwnerUserId',
                    fieldValue: ownerId,
                    limit: 10
                })
            ).map((row) => row.id)
        ).not.toContain(rowA)
        expect((await storeA.listOwned({ codename: objectCodename, limit: 10 })).map((row) => row.id)).not.toContain(rowA)
        expect((await storeB.list({ codename: objectCodename, limit: 10 })).map((row) => row.id)).not.toContain(rowB)
        await expect(
            storeA.update({
                codename: objectCodename,
                rowId: rowA,
                expectedVersion: rowASnapshot.version,
                values: { ControllerFencingToken: 9 }
            })
        ).rejects.toMatchObject({ code: 'ROW_CONFLICT' })
        await expect(
            storeB.update({
                codename: objectCodename,
                rowId: rowB,
                expectedVersion: rowBSnapshot.version,
                values: { ControllerFencingToken: 9 }
            })
        ).rejects.toMatchObject({ code: 'ROW_CONFLICT' })
        await expect(
            storeA.sumOwnedField({
                codename: objectCodename,
                sumField: 'Quantity',
                filters: [
                    { fieldCodename: 'OperationKind', value: 'Mine' },
                    { fieldCodename: 'Nomenclature', value: nomenclatureId }
                ]
            })
        ).resolves.toBe(0)
    })
})
