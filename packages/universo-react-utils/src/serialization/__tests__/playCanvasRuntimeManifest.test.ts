import { describe, expect, it } from 'vitest'
import {
    canonicalizePlayCanvasRuntimeManifest,
    computePlayCanvasRuntimeManifestChecksum,
    getPlayCanvasRuntimeManifestChecksumPayload
} from '../playCanvasRuntimeManifest'

describe('PlayCanvas runtime manifest checksum', () => {
    it('excludes only the checksum field and canonicalizes key order', () => {
        const payload = getPlayCanvasRuntimeManifestChecksumPayload({ checksum: 'old', projectId: 'project', sceneId: 'scene' })
        expect(payload).toEqual({ projectId: 'project', sceneId: 'scene' })
        expect(canonicalizePlayCanvasRuntimeManifest({ sceneId: 'scene', projectId: 'project' })).toBe(
            '{"projectId":"project","sceneId":"scene"}'
        )
    })

    it('computes stable SHA-256 regardless of object key order', () => {
        const first = computePlayCanvasRuntimeManifestChecksum({ projectId: 'project', scripts: [], assets: [] })
        const second = computePlayCanvasRuntimeManifestChecksum({ assets: [], scripts: [], projectId: 'project', checksum: 'ignored' })
        expect(first).toBe(second)
        expect(first).toMatch(/^[a-f0-9]{64}$/u)
    })
})
