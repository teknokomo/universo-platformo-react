// Compatibility entry point; implementation and tests live in the generic host package.
export {
    attachManifestScripts,
    computeScriptArtifactDigest,
    isPlayCanvasScriptClass,
    loadManifestScripts,
    ManifestScriptAssetError,
    rewritePlayCanvasModuleSpecifier
} from '@universo-react/playcanvas-host'
export type { ManifestScriptLoadFailureCode } from '@universo-react/playcanvas-host'
