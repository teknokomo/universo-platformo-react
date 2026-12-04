import {
    isPortablePlayCanvasRuntimeDataUrl,
    isPortablePlayCanvasScriptDataUrl,
    playCanvasRuntimeManifestSchema,
    type PlayCanvasRuntimeManifest
} from '@universo-react/types'
import {
    canonicalizePlayCanvasRuntimeManifest,
    computePlayCanvasRuntimeManifestChecksum,
    getPlayCanvasRuntimeManifestChecksumPayload
} from '@universo-react/utils/serialization/playCanvasRuntimeManifest'

export { canonicalizePlayCanvasRuntimeManifest, computePlayCanvasRuntimeManifestChecksum, getPlayCanvasRuntimeManifestChecksumPayload }

export interface PlayCanvasRuntimeManifestRowIdentity {
    /** Project UUID stored alongside the published manifest row. */
    sourceProjectId: string
    /** Optional scene UUID stored alongside the published manifest row. */
    sourceSceneId: string | null
    /** Lowercase hexadecimal checksum stored alongside the published manifest row. */
    manifestChecksum: string
}

/** Reject runtime URLs that could escape the portable data-URL contract. */
export const assertPlayCanvasRuntimeManifestUrls = (manifest: PlayCanvasRuntimeManifest): void => {
    for (const asset of manifest.assets) {
        if (asset.url && !isPortablePlayCanvasRuntimeDataUrl(asset.url)) {
            throw new Error('Published PlayCanvas runtime manifest contains an unapproved asset URL')
        }
    }
    for (const script of manifest.scripts) {
        if (script.artifactUrl && !isPortablePlayCanvasScriptDataUrl(script.artifactUrl)) {
            throw new Error('Published PlayCanvas runtime manifest contains an unapproved script artifact URL')
        }
    }
}

/** Parse, checksum-validate, identity-check, and URL-validate a published manifest. */
export const parseAndValidatePlayCanvasRuntimeManifest = (
    value: unknown,
    expectedIdentity?: PlayCanvasRuntimeManifestRowIdentity
): PlayCanvasRuntimeManifest => {
    const parsed = playCanvasRuntimeManifestSchema.safeParse(value)
    if (!parsed.success) {
        throw new Error('Published PlayCanvas runtime manifest is invalid')
    }

    const manifest = parsed.data
    const computedChecksum = computePlayCanvasRuntimeManifestChecksum(manifest)
    if (manifest.checksum !== computedChecksum) {
        throw new Error('Published PlayCanvas runtime manifest checksum is invalid')
    }
    if (
        expectedIdentity &&
        (expectedIdentity.manifestChecksum !== computedChecksum ||
            expectedIdentity.sourceProjectId !== manifest.projectId ||
            expectedIdentity.sourceSceneId !== (manifest.sceneId ?? null))
    ) {
        throw new Error('Published PlayCanvas runtime manifest row identity is invalid')
    }

    assertPlayCanvasRuntimeManifestUrls(manifest)
    return manifest
}
