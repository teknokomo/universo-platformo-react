import { execFile } from 'node:child_process'
import fs from 'fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const importFile = async (filename) => import(pathToFileURL(filename).href)
const execFileAsync = promisify(execFile)

const IMMUTABLE_PRODUCT_LOCK_SPECS = ['mmoomm-mvp-plus-suite-generator.spec.ts', 'mmoomm-mvp-plus-suite-import.spec.ts']

export const requiresMmoommProductAdapter = (playwrightArgs, environment = process.env) =>
    playwrightArgs.some((argument) => argument.toLowerCase().includes('mmoomm')) || Boolean(environment.MMOOMM_SHADOW_PLAN_PATH?.trim())

export const requiresImmutableMmoommProductLock = (playwrightArgs, environment = process.env) =>
    environment.MMOOMM_REQUIRE_IMMUTABLE_PRODUCT_LOCK === '1' ||
    playwrightArgs.some((argument) => IMMUTABLE_PRODUCT_LOCK_SPECS.some((spec) => argument.toLowerCase().includes(spec)))

const readGit = async (productRoot, args) => {
    const { stdout } = await execFileAsync('git', ['-C', productRoot, ...args], { encoding: 'utf8' })
    return stdout.trim()
}

const loadGitProductSource = async (productRoot, integrity) => {
    const [repositoryUrl, revision, status] = await Promise.all([
        readGit(productRoot, ['remote', 'get-url', 'origin']),
        readGit(productRoot, ['rev-parse', 'HEAD']),
        readGit(productRoot, ['status', '--porcelain', '--untracked-files=all'])
    ])
    if (!/^https:\/\/[^\s]+$/u.test(repositoryUrl)) throw new Error('MMOOMM product origin must be an HTTPS Git repository')
    if (!/^[a-f0-9]{40}$/u.test(revision)) throw new Error('MMOOMM product checkout has no immutable Git revision')
    if (status) throw new Error('MMOOMM product checkout must be clean before generating or importing an immutable suite archive')
    return { kind: 'git', repositoryUrl, revision, artifactPath: productRoot, integrity }
}

export const loadMmoommProductAdapterEnvironment = async ({
    repoRoot,
    productRoot,
    environment = process.env,
    importModule = importFile,
    requireGitProvenance = false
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
    const source = requireGitProvenance
        ? await loadGitProductSource(resolvedProductRoot, integrity)
        : { kind: 'file', artifactPath: resolvedProductRoot, integrity }
    return {
        PRODUCT_RUNTIME_ADAPTER_PACKAGE: packageJson.name,
        PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID: manifest.productId,
        PRODUCT_RUNTIME_ADAPTER_VERSION: manifest.productVersion,
        PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION: String(manifest.protocolVersion),
        PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT: manifest.schemaFingerprint,
        PRODUCT_RUNTIME_ADAPTER_ALLOWLIST: JSON.stringify(source)
    }
}
