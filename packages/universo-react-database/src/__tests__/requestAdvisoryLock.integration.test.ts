import type { Knex } from 'knex'
import { randomUUID } from 'node:crypto'
import { tryAcquireAdvisoryXactLock } from '@universo-react/utils/database'
import { createRlsExecutor } from '../knexExecutor'

const DATABASE_TEST_URL = process.env.DATABASE_TEST_URL
const describeIntegration = DATABASE_TEST_URL ? describe : describe.skip

describeIntegration('Request-scoped advisory lock integration (requires PG)', () => {
    let knex: Knex

    beforeAll(async () => {
        const knexModule = await import('knex')
        knex = knexModule.default({
            client: 'pg',
            connection: DATABASE_TEST_URL,
            pool: { min: 0, max: 2 }
        })
    })

    afterAll(async () => {
        if (knex) await knex.destroy()
    })

    it('holds a request lock until its middleware-owned transaction commits', async () => {
        const requestConnection = await knex.client.acquireConnection()
        const contenderConnection = await knex.client.acquireConnection()
        const lockKey = `suite-archive-import-test:${randomUUID()}`
        try {
            await knex.raw('BEGIN').connection(requestConnection)
            const requestExecutor = createRlsExecutor(knex, requestConnection, { inTransaction: true })
            const contenderExecutor = createRlsExecutor(knex, contenderConnection)

            await expect(tryAcquireAdvisoryXactLock(requestExecutor, lockKey)).resolves.toBe(true)
            await expect(tryAcquireAdvisoryXactLock(contenderExecutor, lockKey)).resolves.toBe(false)

            await knex.raw('COMMIT').connection(requestConnection)
            await expect(tryAcquireAdvisoryXactLock(contenderExecutor, lockKey)).resolves.toBe(true)
        } finally {
            try {
                await knex.raw('ROLLBACK').connection(requestConnection)
            } catch {
                // The request transaction may already have committed above.
            }
            await knex.client.releaseConnection(requestConnection)
            await knex.client.releaseConnection(contenderConnection)
        }
    })
})
