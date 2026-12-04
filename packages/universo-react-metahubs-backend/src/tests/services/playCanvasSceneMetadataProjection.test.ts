import type { PlayCanvasEditorScenePayload } from '@universo-react/types'
import { normalizeEditorCompatibilityScenePayloadForSave } from '../../domains/playcanvas-projects/services/playCanvasProjectsServiceHelpers'

const editorPayload = (metadata: Record<string, unknown>): PlayCanvasEditorScenePayload =>
    ({
        schemaVersion: '1',
        metadata,
        entities: [
            {
                id: 'ship-1',
                name: 'MMOOMM Ship',
                parentId: 'root',
                enabled: true,
                position: [1, 2, 3],
                scale: [8, 4, 4],
                components: {
                    render: { type: 'box' },
                    script: { scripts: { flightControl: { enabled: true, attributes: { speed: 36 } } } }
                }
            },
            {
                id: 'station-1',
                name: 'MMOOMM Station',
                parentId: 'root',
                enabled: true,
                position: [72, 0, -48],
                scale: [48, 16, 16],
                components: { render: { type: 'box' } }
            }
        ]
    } as unknown as PlayCanvasEditorScenePayload)

describe('PlayCanvas scene metadata projection boundary', () => {
    it('preserves opaque metadata and script bindings when no product adapter is configured', () => {
        const metadata = {
            productId: 'universo-mmoomm',
            opaque: { owner: 'product', value: 7 },
            mmoomm: { scene: { controlledObjectId: 'existing-ship' } }
        }

        const normalized = normalizeEditorCompatibilityScenePayloadForSave(editorPayload(metadata))

        expect(normalized.metadata).toEqual(metadata)
        expect(normalized.entities.find(({ id }) => id === 'ship-1')?.components?.script).toEqual({
            scripts: { flightControl: { enabled: true, attributes: { speed: 36 } } }
        })
    })

    it('passes only neutral entity summaries to the configured product projector', () => {
        const metadata = { opaque: { retained: true } }
        const projector = jest.fn(({ metadata: inputMetadata }: { metadata: unknown; entities: readonly unknown[] }) => ({
            ...((inputMetadata ?? {}) as Record<string, unknown>),
            projected: true
        }))

        const normalized = normalizeEditorCompatibilityScenePayloadForSave(editorPayload(metadata), projector)

        expect(projector).toHaveBeenCalledTimes(1)
        const projectionInput = projector.mock.calls[0][0]
        expect(projectionInput.metadata).toEqual(metadata)
        expect(projectionInput.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    id: 'ship-1',
                    name: 'MMOOMM Ship',
                    enabled: true,
                    renderable: true,
                    position: [1, 2, 3],
                    scale: [8, 4, 4]
                })
            ])
        )
        expect(projectionInput.entities.every((entity) => !('components' in (entity as Record<string, unknown>)))).toBe(true)
        expect(normalized.metadata).toEqual({ opaque: { retained: true }, projected: true })
        expect(normalized.entities.find(({ id }) => id === 'ship-1')?.components?.script).toEqual({
            scripts: { flightControl: { enabled: true, attributes: { speed: 36 } } }
        })
    })

    it('fails closed when the trusted projector returns non-JSON metadata', () => {
        const cyclic: Record<string, unknown> = {}
        cyclic.self = cyclic

        expect(() => normalizeEditorCompatibilityScenePayloadForSave(editorPayload({ opaque: true }), () => cyclic)).toThrow(
            'PlayCanvas Editor scene metadata could not be safely projected'
        )
    })
})
