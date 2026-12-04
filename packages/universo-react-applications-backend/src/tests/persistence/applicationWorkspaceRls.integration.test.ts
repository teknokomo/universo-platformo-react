import type { Knex } from 'knex'
import { createKnexExecutor, qColumn, qSchema, qSchemaTable } from '@universo-react/database'
import { generateUuidV7 } from '@universo-react/utils'

import { ensureWorkspaceScopedPolicies } from '../../ddl/applicationWorkspacesSchema'

const DATABASE_TEST_URL = process.env.DATABASE_TEST_URL?.trim()
if (process.env.REQUIRE_DATABASE_TESTS === '1' && !DATABASE_TEST_URL) {
    throw new Error('DATABASE_TEST_URL is required for application workspace RLS PostgreSQL integration tests')
}

const describeIntegration = DATABASE_TEST_URL ? describe : describe.skip
const rollbackSignal = new Error('rollback application workspace RLS integration fixture')
const tableName = 'obj_workspace_rls_probe'

type RlsFixture = {
    schemaName: string
    workspaceA: string
    workspaceB: string
    rowA: string
    rowB: string
    userId: string
}

const withRlsFixture = async <T>(knex: Knex, callback: (trx: Knex.Transaction, fixture: RlsFixture) => Promise<T>): Promise<T> => {
    let result!: T
    try {
        await knex.transaction(async (trx) => {
            const fixture: RlsFixture = {
                schemaName: `app_${generateUuidV7().replaceAll('-', '')}`,
                workspaceA: generateUuidV7(),
                workspaceB: generateUuidV7(),
                rowA: generateUuidV7(),
                rowB: generateUuidV7(),
                userId: generateUuidV7()
            }
            const table = qSchemaTable(fixture.schemaName, tableName)
            const workspaceColumn = qColumn('workspace_id')
            const deletedColumn = qColumn('_upl_deleted')
            const appDeletedColumn = qColumn('_app_deleted')

            await trx.raw(`CREATE SCHEMA ${qSchema(fixture.schemaName)}`)
            await trx.raw(`
                CREATE TABLE ${table} (
                    id UUID PRIMARY KEY,
                    ${workspaceColumn} UUID NOT NULL,
                    name TEXT NOT NULL,
                    ${deletedColumn} BOOLEAN NOT NULL DEFAULT false,
                    ${appDeletedColumn} BOOLEAN NOT NULL DEFAULT false
                )
            `)
            await trx.raw(`GRANT USAGE ON SCHEMA ${qSchema(fixture.schemaName)} TO authenticated`)
            await trx.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${table} TO authenticated`)
            await ensureWorkspaceScopedPolicies(createKnexExecutor(trx), fixture.schemaName, tableName)
            await trx.raw(
                `INSERT INTO ${table} (id, ${workspaceColumn}, name)
                 VALUES (?, ?, 'workspace-a'), (?, ?, 'workspace-b')`,
                [fixture.rowA, fixture.workspaceA, fixture.rowB, fixture.workspaceB]
            )

            await callback(trx, fixture)
            throw rollbackSignal
        })
    } catch (error) {
        if (error !== rollbackSignal) throw error
    }
    return result
}

const setAuthenticatedWorkspaceContext = async (trx: Knex.Transaction, userId: string, workspaceId: string | null): Promise<void> => {
    await trx.raw(`SELECT set_config('request.jwt.claims', ?, true)`, [JSON.stringify({ sub: userId, role: 'authenticated' })])
    await trx.raw(`SELECT set_config('app.current_workspace_id', ?, true)`, [workspaceId ?? ''])
    await trx.raw('SET LOCAL ROLE authenticated')
}

const expectRlsDenied = async (trx: Knex.Transaction, operation: (savepoint: Knex.Transaction) => Promise<unknown>): Promise<void> => {
    await expect(trx.transaction(operation)).rejects.toMatchObject({ code: '42501' })
}

describeIntegration('application dynamic table workspace RLS PostgreSQL integration', () => {
    let knex: Knex

    beforeAll(async () => {
        const knexModule = await import('knex')
        knex = knexModule.default({ client: 'pg', connection: DATABASE_TEST_URL, pool: { min: 1, max: 2 } })
    })

    afterAll(async () => {
        await knex?.destroy()
    })

    it('installs all workspace policies and keeps JWT/workspace context on one authenticated connection', async () => {
        await withRlsFixture(knex, async (trx, fixture) => {
            const table = qSchemaTable(fixture.schemaName, tableName)
            const security = await trx.raw(
                `SELECT c.relrowsecurity AS "rowSecurity"
                   FROM pg_class c
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = ? AND c.relname = ?`,
                [fixture.schemaName, tableName]
            )
            expect(security.rows).toEqual([{ rowSecurity: true }])

            const policies = await trx.raw(
                `SELECT policyname
                   FROM pg_policies
                  WHERE schemaname = ? AND tablename = ?
                  ORDER BY policyname`,
                [fixture.schemaName, tableName]
            )
            expect(policies.rows.map((row: { policyname: string }) => row.policyname)).toEqual([
                'workspace_delete',
                'workspace_insert',
                'workspace_select',
                'workspace_update'
            ])

            const before = await trx.raw('SELECT pg_backend_pid() AS pid')
            await setAuthenticatedWorkspaceContext(trx, fixture.userId, fixture.workspaceA)
            const after = await trx.raw(`
                SELECT pg_backend_pid() AS pid,
                       current_user::text AS "currentUser",
                       session_user::text AS "sessionUser",
                       current_setting('request.jwt.claims', true) AS claims,
                       current_setting('app.current_workspace_id', true) AS "workspaceId"
            `)
            expect(after.rows[0]?.pid).toBe(before.rows[0]?.pid)
            expect(after.rows[0]?.currentUser).toBe('authenticated')
            expect(after.rows[0]?.sessionUser).toBe('postgres')
            expect(JSON.parse(after.rows[0]?.claims)).toMatchObject({ sub: fixture.userId, role: 'authenticated' })
            expect(after.rows[0]?.workspaceId).toBe(fixture.workspaceA)

            const visible = await trx.raw(`SELECT id FROM ${table} ORDER BY id`)
            expect(visible.rows.map((row: { id: string }) => row.id)).toEqual([fixture.rowA])
        })
    })

    it('denies reads and every mutation when workspace context is absent', async () => {
        await withRlsFixture(knex, async (trx, fixture) => {
            const table = qSchemaTable(fixture.schemaName, tableName)
            await setAuthenticatedWorkspaceContext(trx, fixture.userId, null)

            const selected = await trx.raw(`SELECT id FROM ${table}`)
            expect(selected.rows).toEqual([])

            const updated = await trx.raw(`UPDATE ${table} SET name = 'no-context' WHERE id = ?`, [fixture.rowA])
            expect(updated.rowCount).toBe(0)
            const deleted = await trx.raw(`DELETE FROM ${table} WHERE id = ?`, [fixture.rowA])
            expect(deleted.rowCount).toBe(0)
            await expectRlsDenied(trx, (savepoint) =>
                savepoint.raw(`INSERT INTO ${table} (id, ${qColumn('workspace_id')}, name) VALUES (?, ?, 'no-context')`, [
                    generateUuidV7(),
                    fixture.workspaceA
                ])
            )
        })
    })

    it('denies other-workspace reads and mutations and rejects cross-workspace inserts', async () => {
        await withRlsFixture(knex, async (trx, fixture) => {
            const table = qSchemaTable(fixture.schemaName, tableName)
            await setAuthenticatedWorkspaceContext(trx, fixture.userId, fixture.workspaceB)

            const selected = await trx.raw(`SELECT id FROM ${table} ORDER BY id`)
            expect(selected.rows.map((row: { id: string }) => row.id)).toEqual([fixture.rowB])

            const updated = await trx.raw(`UPDATE ${table} SET name = 'stolen' WHERE id = ?`, [fixture.rowA])
            expect(updated.rowCount).toBe(0)
            const deleted = await trx.raw(`DELETE FROM ${table} WHERE id = ?`, [fixture.rowA])
            expect(deleted.rowCount).toBe(0)
            await expectRlsDenied(trx, (savepoint) =>
                savepoint.raw(`INSERT INTO ${table} (id, ${qColumn('workspace_id')}, name) VALUES (?, ?, 'cross-workspace')`, [
                    generateUuidV7(),
                    fixture.workspaceA
                ])
            )
        })
    })

    it('allows correct-workspace read, insert, update and delete but not moving a row across workspaces', async () => {
        await withRlsFixture(knex, async (trx, fixture) => {
            const table = qSchemaTable(fixture.schemaName, tableName)
            await setAuthenticatedWorkspaceContext(trx, fixture.userId, fixture.workspaceA)

            const selected = await trx.raw(`SELECT id, name FROM ${table} ORDER BY id`)
            expect(selected.rows).toEqual([{ id: fixture.rowA, name: 'workspace-a' }])

            const insertedId = generateUuidV7()
            const inserted = await trx.raw(
                `INSERT INTO ${table} (id, ${qColumn('workspace_id')}, name)
                 VALUES (?, ?, 'created-in-a') RETURNING id`,
                [insertedId, fixture.workspaceA]
            )
            expect(inserted.rows).toEqual([{ id: insertedId }])

            const updated = await trx.raw(`UPDATE ${table} SET name = 'updated-in-a' WHERE id = ? RETURNING name`, [fixture.rowA])
            expect(updated.rows).toEqual([{ name: 'updated-in-a' }])

            await expectRlsDenied(trx, (savepoint) =>
                savepoint.raw(`UPDATE ${table} SET ${qColumn('workspace_id')} = ? WHERE id = ?`, [fixture.workspaceB, fixture.rowA])
            )

            const deleted = await trx.raw(`DELETE FROM ${table} WHERE id = ? RETURNING id`, [insertedId])
            expect(deleted.rows).toEqual([{ id: insertedId }])
            const remaining = await trx.raw(`SELECT id FROM ${table} ORDER BY id`)
            expect(remaining.rows.map((row: { id: string }) => row.id)).toEqual([fixture.rowA])
        })
    })
})
