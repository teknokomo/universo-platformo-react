import { execFileSync } from 'node:child_process'
import { repoRoot } from '../env/load-e2e-env.mjs'
import { MMOOMM_APP_PACKAGES } from '../mmoommAppFixtureContract.shared'
import { EDITOR_BUILD_LOCK_FILES, computeEditorBuildLockHash } from './editor-build-lock-hash.mjs'
import type { MmoommShadowPlan, PlatformCompatibility } from './types'

export { EDITOR_BUILD_LOCK_FILES, computeEditorBuildLockHash }

export const SHADOW_SUPPORTED_PRODUCT_VERSION = '0.1.0'

export type ShadowPrimitiveContract = {
    product: 'universo-mmoomm'
    productVersion: string
    platformCompatibility: PlatformCompatibility
}

/**
 * The shadow stage deliberately reuses Platformo's current browser primitives.
 * The lock hash covers the workspace lock, Editor package manifest and vendored
 * Editor artifact lock; it is reproducible before a build and fails closed when
 * any of those bytes change. This is not a canonical generator cutover.
 */
export const readShadowPrimitiveContract = (root = repoRoot): ShadowPrimitiveContract => {
    const runtimeEngine = MMOOMM_APP_PACKAGES.find((entry) => entry.packageName === '@universo-react/playcanvas-engine')?.upstreamVersion
    if (!runtimeEngine || !/^\d+\.\d+\.\d+$/.test(runtimeEngine)) {
        throw new Error('The checked-in MMOOMM package contract does not pin a compatible runtime engine')
    }
    const platformRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    return {
        product: 'universo-mmoomm',
        productVersion: SHADOW_SUPPORTED_PRODUCT_VERSION,
        platformCompatibility: {
            platformRevision,
            editor: 'v2.30.4',
            editorBuildLockHash: computeEditorBuildLockHash(root),
            runtimeEngine,
            colyseusProtocol: 1
        }
    }
}

export const assertShadowPrimitiveCompatibility = (plan: MmoommShadowPlan, contract = readShadowPrimitiveContract()): void => {
    if (plan.product !== contract.product || plan.productVersion !== contract.productVersion) {
        throw new Error(
            `Shadow primitive reuse supports ${contract.product}@${contract.productVersion}, not ${plan.product}@${plan.productVersion}`
        )
    }
    for (const key of Object.keys(contract.platformCompatibility) as Array<keyof PlatformCompatibility>) {
        if (plan.platformCompatibility[key] !== contract.platformCompatibility[key]) {
            throw new Error(
                `Shadow primitive compatibility mismatch for ${key}: plan=${String(plan.platformCompatibility[key])}, supported=${String(
                    contract.platformCompatibility[key]
                )}`
            )
        }
    }
}
