import {
    applyMetahubPublicationForkUpdateInTransaction,
    createMetahubPublicationForkOrigin,
    findMetahubPublicationForkOrigin,
    findMetahubPublicationForkOriginForUpdate,
    lockMetahubPublicationForkUpdateBranch,
    lockMetahubPublicationForkUpdateMetahub,
    type ApplyMetahubPublicationForkUpdateInput,
    type CreateMetahubPublicationForkOriginInput
} from '../../persistence/metahubPublicationForkOriginsStore'

const input: CreateMetahubPublicationForkOriginInput = {
    forkMetahubId: '018f8a78-7b8f-7c1d-a111-222233334401',
    targetBranchId: '018f8a78-7b8f-7c1d-a111-222233334402',
    sourceMetahubId: '018f8a78-7b8f-7c1d-a111-222233334403',
    publicationId: '018f8a78-7b8f-7c1d-a111-222233334404',
    publicationVersionId: '018f8a78-7b8f-7c1d-a111-222233334405',
    publicationVersionNumber: 4,
    sourceSnapshotHash: 'a'.repeat(64),
    sourceGraphFingerprint: 'b'.repeat(64),
    sourceToForkIds: {
        entityIds: { '018f8a78-7b8f-7c1d-a111-222233334406': '018f8a78-7b8f-7c1d-a111-222233334407' },
        playCanvasProjectIds: {},
        playCanvasSceneIds: {},
        runtimeManifestChecksums: {}
    },
    baseBranchVersion: 1,
    baseSnapshotFingerprint: 'c'.repeat(64),
    userId: '018f8a78-7b8f-7c1d-a111-222233334408'
}

describe('metahub publication fork origins store', () => {
    it('persists the exact source pin, target base, and restore mappings with parameterized SQL', async () => {
        const created = { id: '018f8a78-7b8f-7c1d-a111-222233334409' }
        const query = jest.fn(async () => [created])

        await expect(createMetahubPublicationForkOrigin({ query } as never, input)).resolves.toBe(created)

        const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
        expect(sql).toContain('INSERT INTO "metahubs"."rel_metahub_publication_fork_origins"')
        expect(sql).toContain('RETURNING')
        expect(sql).not.toContain('INSERT INTO "metahubs"."rel_metahub_publication_fork_origins" (id,')
        expect(params).toEqual([
            input.forkMetahubId,
            input.targetBranchId,
            input.sourceMetahubId,
            input.publicationId,
            input.publicationVersionId,
            input.publicationVersionNumber,
            input.sourceSnapshotHash,
            input.sourceGraphFingerprint,
            JSON.stringify(input.sourceToForkIds),
            input.baseBranchVersion,
            input.baseSnapshotFingerprint,
            input.userId
        ])
    })

    it('reads only the origin row for the requested fork metahub', async () => {
        const row = { forkMetahubId: input.forkMetahubId }
        const query = jest.fn(async () => [row])

        await expect(findMetahubPublicationForkOrigin({ query } as never, input.forkMetahubId)).resolves.toBe(row)
        expect(query.mock.calls[0]?.[0]).toContain('WHERE o.fork_metahub_id = $1')
        expect(query.mock.calls[0]?.[1]).toEqual([input.forkMetahubId])
    })

    it('locks the selected origin and target branch before an update', async () => {
        const originQuery = jest.fn(async () => [{ forkMetahubId: input.forkMetahubId }])
        const branchQuery = jest.fn(async () => [{ id: input.targetBranchId }])
        const metahubQuery = jest.fn(async () => [{ id: input.forkMetahubId }])

        await expect(findMetahubPublicationForkOriginForUpdate({ query: originQuery } as never, input.forkMetahubId)).resolves.toEqual({
            forkMetahubId: input.forkMetahubId
        })
        await expect(
            lockMetahubPublicationForkUpdateBranch({ query: branchQuery } as never, input.forkMetahubId, input.targetBranchId)
        ).resolves.toBe(true)
        await expect(lockMetahubPublicationForkUpdateMetahub({ query: metahubQuery } as never, input.forkMetahubId)).resolves.toBe(true)

        expect(originQuery.mock.calls[0]?.[0]).toContain('FOR UPDATE')
        expect(originQuery.mock.calls[0]?.[1]).toEqual([input.forkMetahubId])
        expect(branchQuery.mock.calls[0]?.[0]).toContain('FOR UPDATE')
        expect(branchQuery.mock.calls[0]?.[1]).toEqual([input.targetBranchId, input.forkMetahubId])
        expect(metahubQuery.mock.calls[0]?.[0]).toContain('FOR UPDATE')
        expect(metahubQuery.mock.calls[0]?.[1]).toEqual([input.forkMetahubId])
    })

    it('advances the branch and exact source pin in one transaction with optimistic guards', async () => {
        const updateInput: ApplyMetahubPublicationForkUpdateInput = {
            forkMetahubId: input.forkMetahubId,
            targetBranchId: input.targetBranchId,
            expectedBranchVersion: 1,
            originId: '018f8a78-7b8f-7c1d-a111-222233334409',
            expectedOriginVersion: 1,
            sourceMetahubId: input.sourceMetahubId,
            publicationId: input.publicationId,
            expectedBasePublicationVersionId: input.publicationVersionId,
            expectedBaseSnapshotHash: input.sourceSnapshotHash,
            expectedSourceGraphFingerprint: input.sourceGraphFingerprint,
            expectedBaseSnapshotFingerprint: input.baseSnapshotFingerprint,
            publicationVersionId: '018f8a78-7b8f-7c1d-a111-222233334410',
            publicationVersionNumber: 5,
            sourceSnapshotHash: 'd'.repeat(64),
            sourceGraphFingerprint: 'e'.repeat(64),
            sourceToForkIds: input.sourceToForkIds,
            baseSnapshotFingerprint: 'f'.repeat(64),
            userId: input.userId
        }
        const updatedOrigin = { ...updateInput, version: 2 }
        const query = jest
            .fn()
            .mockResolvedValueOnce([{ version: 2 }])
            .mockResolvedValueOnce([updatedOrigin])

        await expect(applyMetahubPublicationForkUpdateInTransaction({ query } as never, updateInput)).resolves.toEqual({
            branchVersion: 2,
            origin: updatedOrigin
        })

        expect(query).toHaveBeenCalledTimes(2)
        const [branchSql, branchParams] = query.mock.calls[0] as unknown as [string, unknown[]]
        const [originSql, originParams] = query.mock.calls[1] as unknown as [string, unknown[]]
        expect(branchSql).toContain('UPDATE metahubs.obj_metahub_branches')
        expect(branchSql).toContain('b._upl_version = $3')
        expect(branchParams).toEqual([input.targetBranchId, input.forkMetahubId, 1, input.userId])
        expect(originSql).toContain('publication_version_id = $9')
        expect(originSql).toContain('o.publication_id = $5')
        expect(originSql).toContain('o.publication_version_id = $6')
        expect(originSql).toContain('o.source_snapshot_hash = $7')
        expect(originSql).toContain('o.source_graph_fingerprint IS NOT DISTINCT FROM $8')
        expect(originParams).toEqual([
            updateInput.originId,
            updateInput.forkMetahubId,
            updateInput.targetBranchId,
            updateInput.sourceMetahubId,
            updateInput.publicationId,
            updateInput.expectedBasePublicationVersionId,
            updateInput.expectedBaseSnapshotHash,
            updateInput.expectedSourceGraphFingerprint,
            updateInput.publicationVersionId,
            updateInput.publicationVersionNumber,
            updateInput.sourceSnapshotHash,
            updateInput.sourceGraphFingerprint,
            JSON.stringify(updateInput.sourceToForkIds),
            2,
            updateInput.baseSnapshotFingerprint,
            updateInput.userId,
            updateInput.expectedBranchVersion,
            updateInput.expectedBaseSnapshotFingerprint,
            updateInput.expectedOriginVersion
        ])
    })

    it('fails closed when the origin compare-and-swap does not match', async () => {
        const updateInput: ApplyMetahubPublicationForkUpdateInput = {
            forkMetahubId: input.forkMetahubId,
            targetBranchId: input.targetBranchId,
            expectedBranchVersion: 1,
            originId: '018f8a78-7b8f-7c1d-a111-222233334409',
            expectedOriginVersion: 1,
            sourceMetahubId: input.sourceMetahubId,
            publicationId: input.publicationId,
            expectedBasePublicationVersionId: input.publicationVersionId,
            expectedBaseSnapshotHash: input.sourceSnapshotHash,
            expectedSourceGraphFingerprint: input.sourceGraphFingerprint,
            expectedBaseSnapshotFingerprint: input.baseSnapshotFingerprint,
            publicationVersionId: '018f8a78-7b8f-7c1d-a111-222233334410',
            publicationVersionNumber: 5,
            sourceSnapshotHash: 'd'.repeat(64),
            sourceGraphFingerprint: 'e'.repeat(64),
            sourceToForkIds: input.sourceToForkIds,
            baseSnapshotFingerprint: 'f'.repeat(64),
            userId: input.userId
        }
        const query = jest
            .fn()
            .mockResolvedValueOnce([{ version: 2 }])
            .mockResolvedValueOnce([])

        await expect(applyMetahubPublicationForkUpdateInTransaction({ query } as never, updateInput)).rejects.toThrow(
            'METAHUB_PUBLICATION_FORK_ORIGIN_CHANGED'
        )
        expect(query).toHaveBeenCalledTimes(2)
    })

    it('fails closed when INSERT returns no row', async () => {
        const query = jest.fn(async () => [])
        await expect(createMetahubPublicationForkOrigin({ query } as never, input)).rejects.toThrow(
            'METAHUB_PUBLICATION_FORK_ORIGIN_CREATE_FAILED'
        )
    })
})
