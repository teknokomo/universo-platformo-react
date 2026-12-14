import { describe, expect, it } from 'vitest'
import { applicationPublicationSourceGraphSnapshotSchema } from '../common/applicationPublicationComposition'

const sourceId = '019ccefc-2f7b-7b36-82f4-85cdb1312282'
const externalUserId = '123e4567-e89b-42d3-a456-426614174006'

const sourceGraph = {
    schemaVersion: 1 as const,
    sourceId,
    namespace: 'metahub.test',
    owner: { kind: 'user' as const, id: externalUserId },
    dependencies: []
}

describe('application publication source graph owner identity', () => {
    it('accepts an external canonical user UUID', () => {
        expect(applicationPublicationSourceGraphSnapshotSchema.parse(sourceGraph)).toEqual(sourceGraph)
    })

    it('keeps managed owner identities on UUID v7', () => {
        expect(
            applicationPublicationSourceGraphSnapshotSchema.safeParse({
                ...sourceGraph,
                owner: { kind: 'workspace', id: externalUserId }
            }).success
        ).toBe(false)
    })
})
