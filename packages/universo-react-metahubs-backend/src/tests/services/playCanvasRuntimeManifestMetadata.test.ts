import { computePlayCanvasRuntimeManifestChecksum } from '@universo-react/utils/serialization/playCanvasRuntimeManifest'
import {
    projectPlayCanvasEditorSceneMetadata,
    projectPlayCanvasRuntimeManifestMetadata,
    projectPlayCanvasRuntimeManifestsInSnapshot
} from '../../domains/playcanvas-projects/services/playCanvasRuntimeManifestMetadata'

const sourceChecksum = 'a'.repeat(64)
const hostChecksum = 'b'.repeat(64)

const expectProjectionError = (operation: () => unknown): void => {
    let caught: unknown
    try {
        operation()
    } catch (error) {
        caught = error
    }
    expect(caught).toMatchObject({ details: { messageCode: 'playcanvas.runtime.metadataProjectionInvalid' } })
}

const makeManifest = (metadata: Record<string, unknown>) => ({
    schemaVersion: '1',
    projectId: 'project-1',
    sceneId: 'scene-1',
    assets: [],
    scripts: [],
    metadata,
    checksum: 'c'.repeat(64)
})

const normalizeProductMetadata = (value: unknown): Record<string, unknown> | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const metadata = value as Record<string, unknown>
    const mmoomm = metadata.mmoomm as Record<string, unknown> | undefined
    const scene = mmoomm?.scene as Record<string, unknown> | undefined
    return {
        generatedFrom: metadata.generatedFrom,
        sourceProjectChecksum: metadata.sourceProjectChecksum,
        ...(scene?.controlledObjectId ? { mmoomm: { scene: { controlledObjectId: scene.controlledObjectId } } } : {})
    }
}

describe('PlayCanvas runtime manifest metadata projection', () => {
    it('passes neutral scene summaries through the trusted product projector boundary', () => {
        const metadata = { customMarker: true }
        const entities = [
            {
                id: 'entity-1',
                name: 'Generic renderable',
                enabled: true,
                renderable: true,
                position: [1, 2, 3],
                scale: [1, 1, 1]
            }
        ]
        const projectedMetadata = { customMarker: true, projectedBy: 'trusted-product' }
        const projector = jest.fn(() => projectedMetadata)

        expect(projectPlayCanvasEditorSceneMetadata(metadata, entities, projector)).toEqual(projectedMetadata)
        expect(projector).toHaveBeenCalledWith({ metadata, entities })
    })

    it('keeps only trusted host metadata when no product metadata is present', () => {
        expect(
            projectPlayCanvasRuntimeManifestMetadata({
                generatedFrom: 'playcanvasProjectStorageModel',
                sourceProjectChecksum: sourceChecksum
            })
        ).toEqual({
            generatedFrom: 'playcanvasProjectStorageModel',
            sourceProjectChecksum: sourceChecksum
        })
    })

    it('rejects product metadata when the verified product projector is unavailable', () => {
        expectProjectionError(() =>
            projectPlayCanvasRuntimeManifestMetadata({
                generatedFrom: 'playcanvasProjectStorageModel',
                sourceProjectChecksum: sourceChecksum,
                mmoomm: { scene: { controlledObjectId: 'ship-1' } }
            })
        )
    })

    it('projects nested manifests through the trusted callback and recomputes checksums', () => {
        const manifest = makeManifest({
            generatedFrom: 'playcanvasProjectStorageModel',
            sourceProjectChecksum: sourceChecksum,
            mmoomm: {
                scene: { controlledObjectId: 'ship-1', secret: 'private-scene-data' },
                visualLab: { internalEditorPath: '/private/editor/path' },
                credential: 'private-token'
            },
            arbitrary: 'private-metadata'
        })
        const result = projectPlayCanvasRuntimeManifestsInSnapshot(
            {
                playcanvasProjects: { runtimeManifests: [manifest] },
                playcanvasRuntimeManifests: [manifest],
                layout: { runtimeManifest: manifest }
            },
            normalizeProductMetadata
        )
        const nestedManifest = (result.snapshot as any).playcanvasProjects.runtimeManifests[0]
        const topLevelManifest = (result.snapshot as any).playcanvasRuntimeManifests[0]
        const layoutManifest = (result.snapshot as any).layout.runtimeManifest
        const { checksum, ...manifestWithoutChecksum } = nestedManifest

        expect(nestedManifest.metadata).toEqual({
            generatedFrom: 'playcanvasProjectStorageModel',
            sourceProjectChecksum: sourceChecksum,
            mmoomm: { scene: { controlledObjectId: 'ship-1' } }
        })
        expect(nestedManifest.metadata).not.toHaveProperty('arbitrary')
        expect(checksum).toBe(computePlayCanvasRuntimeManifestChecksum(manifestWithoutChecksum))
        expect(checksum).not.toBe(manifest.checksum)
        expect(topLevelManifest.checksum).toBe(checksum)
        expect(layoutManifest.checksum).toBe(checksum)
        expect(result.originalToProjectedChecksums.get(manifest.checksum)).toBe(checksum)
    })

    it('rejects a projector that throws or returns no valid metadata object', () => {
        const input = { generatedFrom: 'playcanvasProjectStorageModel', sourceProjectChecksum: hostChecksum }
        for (const normalizer of [
            () => {
                throw new Error('private adapter failure')
            },
            () => undefined
        ]) {
            expectProjectionError(() => projectPlayCanvasRuntimeManifestMetadata(input, normalizer))
        }
    })

    it('rejects cyclic and accessor-backed metadata before invoking product code', () => {
        const cyclic: Record<string, unknown> = { generatedFrom: 'playcanvasProjectStorageModel' }
        cyclic.self = cyclic
        const normalizer = jest.fn(() => ({ generatedFrom: 'playcanvasProjectStorageModel' }))
        expectProjectionError(() => projectPlayCanvasRuntimeManifestMetadata(cyclic, normalizer))
        expect(normalizer).not.toHaveBeenCalled()

        const accessor: Record<string, unknown> = { generatedFrom: 'playcanvasProjectStorageModel' }
        Object.defineProperty(accessor, 'secret', { enumerable: true, get: () => 'private' })
        expectProjectionError(() => projectPlayCanvasRuntimeManifestMetadata(accessor, normalizer))
        expect(normalizer).not.toHaveBeenCalled()
    })
})
