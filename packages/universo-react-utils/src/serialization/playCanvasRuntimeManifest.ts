import { createHash } from 'node:crypto'
import { stableStringify } from './stableStringify'

/** Return the manifest payload covered by the checksum, excluding the checksum itself. */
export const getPlayCanvasRuntimeManifestChecksumPayload = (manifest: unknown): Record<string, unknown> => {
    const record = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? (manifest as Record<string, unknown>) : {}
    const { checksum: _checksum, ...withoutChecksum } = record
    return withoutChecksum
}

/** Serialize a runtime manifest with the canonical key ordering used by SHA-256. */
export const canonicalizePlayCanvasRuntimeManifest = (manifest: unknown): string =>
    stableStringify(getPlayCanvasRuntimeManifestChecksumPayload(manifest))

/** Compute the lowercase hexadecimal SHA-256 checksum of a runtime manifest. */
export const computePlayCanvasRuntimeManifestChecksum = (manifest: unknown): string =>
    createHash('sha256').update(canonicalizePlayCanvasRuntimeManifest(manifest)).digest('hex')
