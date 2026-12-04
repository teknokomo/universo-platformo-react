import { describe, expect, it, jest } from '@jest/globals'
import { createInFlightEditorAssetDocumentIndexLoader } from '../../../domains/playcanvas-projects/realtime/inFlightEditorAssetDocumentIndex'

const scope = { metahubId: 'metahub-a', projectId: 'project-a', sceneId: 'scene-a', userId: 'user-a' }

describe('createInFlightEditorAssetDocumentIndexLoader', () => {
    it('shares one index build for concurrent requests with the same full scope', async () => {
        const loadIndex = createInFlightEditorAssetDocumentIndexLoader()
        let resolveIndex: ((ids: readonly number[]) => void) | undefined
        const load = jest.fn(
            () =>
                new Promise<readonly number[]>((resolve) => {
                    resolveIndex = resolve
                })
        )

        const first = loadIndex(scope, load)
        const second = loadIndex(scope, load)
        await Promise.resolve()
        resolveIndex?.([101, 202, 303])

        const [firstIds, secondIds] = await Promise.all([first, second])
        expect(load).toHaveBeenCalledTimes(1)
        expect([...firstIds]).toEqual([101, 202, 303])
        expect(secondIds).toBe(firstIds)
    })

    it('does not share index builds across users or scenes', async () => {
        const loadIndex = createInFlightEditorAssetDocumentIndexLoader()
        const load = jest.fn(async () => [101])

        await Promise.all([
            loadIndex(scope, load),
            loadIndex({ ...scope, userId: 'user-b' }, load),
            loadIndex({ ...scope, sceneId: 'scene-b' }, load)
        ])

        expect(load).toHaveBeenCalledTimes(3)
    })

    it('evicts settled and rejected builds so later requests read fresh data or retry', async () => {
        const loadIndex = createInFlightEditorAssetDocumentIndexLoader()
        const load = jest
            .fn<() => Promise<readonly number[]>>()
            .mockRejectedValueOnce(new Error('temporary read failure'))
            .mockResolvedValueOnce([101])
            .mockResolvedValueOnce([202])

        await expect(loadIndex(scope, load)).rejects.toThrow('temporary read failure')
        await expect(loadIndex(scope, load)).resolves.toEqual(new Set([101]))
        await expect(loadIndex(scope, load)).resolves.toEqual(new Set([202]))
        expect(load).toHaveBeenCalledTimes(3)
    })
})
