import type { PlayCanvasAsset } from '@universo-react/types'
import {
    assertNoHistoricalPlayCanvasEditorAssetDocumentIdCollision,
    createPlayCanvasEditorNumericAssetIdResolver
} from '../../domains/playcanvas-projects/services/playCanvasProjectsServiceAssetHelpers'

const asset = (id: string, metadata: Record<string, unknown> = {}): PlayCanvasAsset =>
    ({
        id,
        projectId: '019e8afa-0000-7000-8000-000000000001',
        stableAssetId: id,
        type: 'json',
        name: id,
        virtualPath: [id],
        file: null,
        metadata,
        publish: true
    } as PlayCanvasAsset)

describe('PlayCanvas Editor asset document identity history', () => {
    it('reserves deleted document ids while resolving active unpinned assets', () => {
        const candidate = asset('019e8afa-0000-7000-8000-000000000002')
        const firstResolver = createPlayCanvasEditorNumericAssetIdResolver([candidate])
        const originalId = firstResolver(candidate)

        const resolverWithHistory = createPlayCanvasEditorNumericAssetIdResolver([candidate], new Set([originalId]))

        expect(resolverWithHistory(candidate)).not.toBe(originalId)
    })

    it('fails closed when a persisted identity belongs to a different historical asset', () => {
        const active = asset('019e8afa-0000-7000-8000-000000000002', { editorDocumentId: 9001 })

        expect(() =>
            assertNoHistoricalPlayCanvasEditorAssetDocumentIdCollision(
                [active],
                [{ assetId: '019e8afa-0000-7000-8000-000000000003', documentId: 9001 }],
                active.projectId
            )
        ).toThrow('PlayCanvas Editor asset document identity conflicts with its history')
    })

    it('allows the historical identity to remain on the same asset', () => {
        const active = asset('019e8afa-0000-7000-8000-000000000002', { editorDocumentId: 9001 })

        expect(() =>
            assertNoHistoricalPlayCanvasEditorAssetDocumentIdCollision(
                [active],
                [{ assetId: active.id, documentId: 9001 }],
                active.projectId
            )
        ).not.toThrow()
    })
})
