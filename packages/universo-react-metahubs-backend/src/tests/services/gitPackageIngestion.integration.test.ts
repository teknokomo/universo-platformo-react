import { randomBytes } from 'node:crypto'
import type { Knex } from 'knex'
import { createKnexExecutor } from '@universo-react/database'
import { createCodenameVLC, createLocalizedContent } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils/database'
import { ingestGitPackage } from '../../domains/packages/services/gitPackageIngestion'
import { attachMetahubPackage, findPackageByNameVersion, listMetahubPackages } from '../../persistence/packagesStore'
import { createMetahub } from '../../persistence/metahubsStore'

const DATABASE_TEST_URL = process.env.DATABASE_TEST_URL?.trim()
const describeIntegration = DATABASE_TEST_URL ? describe : describe.skip

describeIntegration('verified Git package catalog ingestion and attach (requires PostgreSQL)', () => {
    let knex: Knex
    let executor: DbExecutor
    const suffix = randomBytes(6).toString('hex')
    const userId = `018f8a78-7b8f-7c1d-a111-${suffix}`
    const metahubId = `018f8a78-7b8f-7c1d-b111-${suffix}`
    const packageName = `@teknokomo/qa-${suffix}`
    const version = '0.1.0'

    beforeAll(async () => {
        const knexModule = await import('knex')
        knex = knexModule.default({ client: 'pg', connection: DATABASE_TEST_URL, pool: { min: 1, max: 2 } })
        executor = createKnexExecutor(knex)
    })

    afterAll(async () => {
        if (!knex) return
        await knex('metahubs.rel_metahub_packages').where({ metahub_id: metahubId }).del()
        await knex('metahubs.obj_packages').where({ package_name: packageName, version }).del()
        await knex('metahubs.obj_metahubs').where({ id: metahubId }).del()
        await knex.destroy()
    })

    it('registers exact verified metadata and attaches it to a newly created metahub', async () => {
        const integrity = 'b'.repeat(64)
        const artifactPath = `/opt/universo/products/qa-${suffix}`
        const productId = `qa-product-${suffix}`
        const schemaFingerprint = `qa:${suffix}`
        await createMetahub(executor, {
            id: metahubId,
            name: createLocalizedContent('en', `QA ${suffix}`),
            codename: createCodenameVLC('en', `qa-${suffix}`),
            userId
        })
        const registered = await ingestGitPackage(executor, {
            packageName,
            version,
            repositoryUrl: 'https://github.com/teknokomo/universo-mmoomm-playcanvas',
            revision: 'a'.repeat(40),
            integrity,
            artifactPath,
            productId,
            protocolVersion: 1,
            schemaFingerprint,
            runtimeTargets: ['server'],
            userId
        })
        expect(registered.source).toMatchObject({
            kind: 'git',
            revision: 'a'.repeat(40),
            integrity,
            artifactPath,
            productId,
            protocolVersion: 1,
            schemaFingerprint
        })
        expect(await findPackageByNameVersion(executor, packageName, version)).toMatchObject({ packageName, version })
        const attachment = await attachMetahubPackage(executor, { metahubId, packageName, version, userId })
        expect(attachment).toMatchObject({ metahubId, packageName, version })
        expect(await listMetahubPackages(executor, metahubId)).toEqual([
            expect.objectContaining({ packageName, version, source: expect.objectContaining({ integrity, revision: 'a'.repeat(40) }) })
        ])
    })
})
