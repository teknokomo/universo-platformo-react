import fs from 'fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const importFile = async (filename) => import(pathToFileURL(filename).href)

export const requiresMmoommProductAdapter = (playwrightArgs, environment = process.env) =>
    playwrightArgs.some((argument) => argument.toLowerCase().includes('mmoomm')) || Boolean(environment.MMOOMM_SHADOW_PLAN_PATH?.trim())

export const loadMmoommProductAdapterEnvironment = async ({
    repoRoot,
    productRoot,
    environment = process.env,
    importModule = importFile
}) => {
    const configuredProductRoot = productRoot?.trim() || environment.MMOOMM_PRODUCT_REPO_PATH?.trim()
    const resolvedProductRoot = configuredProductRoot
        ? path.resolve(repoRoot, configuredProductRoot)
        : path.resolve(repoRoot, '..', 'universo-mmoomm-playcanvas')
    const packageJson = JSON.parse(await fs.readFile(path.join(resolvedProductRoot, 'package.json'), 'utf8'))
    const protocolModule = await importModule(path.join(resolvedProductRoot, 'packages/contracts/dist/esm/colyseus/protocol.js'))
    const integrityModule = await importModule(
        path.join(repoRoot, 'packages/universo-react-applications-backend/dist/realtime/productRuntimeArtifactIntegrity.js')
    )
    const manifest = protocolModule.MMOOMM_RUNTIME_ADAPTER_MANIFEST
    if (packageJson.name !== '@teknokomo/mmoomm-playcanvas' || packageJson.version !== manifest.productVersion) {
        throw new Error('MMOOMM product package and runtime adapter versions do not match')
    }
    const integrity = await integrityModule.computeProductRuntimeArtifactIntegrity(resolvedProductRoot)
    return {
        PRODUCT_RUNTIME_ADAPTER_PACKAGE: packageJson.name,
        PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID: manifest.productId,
        PRODUCT_RUNTIME_ADAPTER_VERSION: manifest.productVersion,
        PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION: String(manifest.protocolVersion),
        PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT: manifest.schemaFingerprint,
        PRODUCT_RUNTIME_ADAPTER_ALLOWLIST: JSON.stringify({ kind: 'file', artifactPath: resolvedProductRoot, integrity })
    }
}
