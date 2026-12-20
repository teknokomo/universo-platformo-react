import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { appendCreatedMetahub, appendUniqueResource } from './run-manifest.mjs'

describe('E2E run manifest resource identity', () => {
    it('keeps distinct metahubs that share a codename but have different durable ids', () => {
        const manifest = {
            createdMetahubs: [{ id: 'metahub-a', codename: 'UniversoMmoomm' }]
        }
        const merged = appendUniqueResource(manifest, 'createdMetahubs', { id: 'metahub-b', codename: 'UniversoMmoomm' }, ['id'])
        assert.deepEqual(merged.createdMetahubs, [
            { id: 'metahub-a', codename: 'UniversoMmoomm' },
            { id: 'metahub-b', codename: 'UniversoMmoomm' }
        ])
    })

    it('deduplicates a retried resource by its durable id', () => {
        const manifest = {
            createdMetahubs: [{ id: 'metahub-a', codename: 'first-name' }]
        }
        const merged = appendUniqueResource(manifest, 'createdMetahubs', { id: 'metahub-a', codename: 'updated-name' }, ['id'])
        assert.deepEqual(merged.createdMetahubs, [{ id: 'metahub-a', codename: 'first-name' }])
    })

    it('records metahubs in the root cleanup inventory without nesting the manifest', () => {
        const manifest = {
            runId: 'e2e-run',
            createdMetahubs: [{ id: 'metahub-a', codename: 'UniversoMmoomm' }]
        }

        const merged = appendCreatedMetahub(manifest, { id: 'metahub-b', codename: 'UniversoMmoomm' })

        assert.deepEqual(merged, {
            runId: 'e2e-run',
            createdMetahubs: [
                { id: 'metahub-a', codename: 'UniversoMmoomm' },
                { id: 'metahub-b', codename: 'UniversoMmoomm' }
            ]
        })
    })
})
