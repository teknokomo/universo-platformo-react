import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { artifactsDir, repoRoot } from '../env/load-e2e-env.mjs'

const EXPECTED_CATALOG_EXPORT = './mmoomm-mvp-plus-suite'
const EXPECTED_CATALOG_IMPORT = './packages/authoring/src/generator/mmoommMvpPlusSuite.mjs'
const EXPECTED_CATALOG_TYPES = './packages/authoring/src/generator/mmoommMvpPlusSuite.d.ts'

export type ProductSuiteCatalog = {
    catalogId: 'mmoomm.mvp-plus.application-suite'
    catalogVersion: string
    productPackage: '@teknokomo/mmoomm-playcanvas'
    minimumApplicationCount: number
    sources: ReadonlyArray<{
        key: string
        productId: string
        templateCodename: 'basic' | 'empty' | 'playcanvas'
        sourceIdentity: string
        name: { en: string; ru: string }
        purpose: { en: string; ru: string }
    }>
    applications: ReadonlyArray<{
        key: string
        role: string
        productId: string
        renderer: 'playcanvas-full-window' | 'platformo-mui'
        templateKey: 'playcanvas' | 'dashboard' | 'messenger-app'
        sourceKeys: readonly string[]
        sourceIdentity: string
        name: { en: string; ru: string }
        purpose: { en: string; ru: string }
        requiredLinks: ReadonlyArray<{
            kind: 'application-provider'
            targetApplicationKey: string
            sourceKey: string
        }>
    }>
}

export type LoadedProductCatalog = {
    catalog: ProductSuiteCatalog
    productRoot: string
    productVersion: string
    catalogSha256: string
    protocolVersion: string
    schemaFingerprint: string
    runtimeArtifactIntegrity: string
}

const resolveProductRoot = (): string => {
    const configured = process.env.MMOOMM_PRODUCT_REPO_PATH?.trim()
    return configured ? path.resolve(repoRoot, configured) : path.resolve(repoRoot, '..', 'universo-mmoomm-playcanvas')
}

const requireString = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} is unavailable`)
    return value
}

export const loadMmoommMvpPlusSuiteCatalog = async (): Promise<LoadedProductCatalog> => {
    const productRoot = resolveProductRoot()
    const packagePath = path.join(productRoot, 'package.json')
    const packageManifest = JSON.parse(await fs.readFile(packagePath, 'utf8')) as {
        name?: unknown
        version?: unknown
        exports?: Record<string, { import?: unknown; types?: unknown }>
    }
    const productPackage = requireString(packageManifest.name, 'MMOOMM package name')
    const productVersion = requireString(packageManifest.version, 'MMOOMM package version')
    if (productPackage !== '@teknokomo/mmoomm-playcanvas') throw new Error('Configured MMOOMM root is not the expected product package')

    const catalogExport = packageManifest.exports?.[EXPECTED_CATALOG_EXPORT]
    if (catalogExport?.import !== EXPECTED_CATALOG_IMPORT || catalogExport.types !== EXPECTED_CATALOG_TYPES) {
        throw new Error(`MMOOMM package export ${EXPECTED_CATALOG_EXPORT} does not resolve to the catalog module and declaration`)
    }

    if (process.env.PRODUCT_RUNTIME_ADAPTER_PACKAGE !== productPackage) {
        throw new Error('MMOOMM catalog root differs from the exact product package selected for the runtime adapter')
    }
    if (process.env.PRODUCT_RUNTIME_ADAPTER_VERSION !== productVersion) {
        throw new Error('MMOOMM catalog version differs from the exact product version selected for the runtime adapter')
    }

    const protocolVersion = requireString(process.env.PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION, 'Pinned MMOOMM protocol version')
    const schemaFingerprint = requireString(process.env.PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT, 'Pinned MMOOMM Schema fingerprint')
    const allowlist = JSON.parse(
        requireString(process.env.PRODUCT_RUNTIME_ADAPTER_ALLOWLIST, 'Pinned MMOOMM runtime artifact integrity')
    ) as {
        kind?: unknown
        artifactPath?: unknown
        integrity?: unknown
    }
    if (
        (allowlist.kind !== 'file' && allowlist.kind !== 'git') ||
        typeof allowlist.artifactPath !== 'string' ||
        path.resolve(allowlist.artifactPath) !== productRoot
    ) {
        throw new Error('MMOOMM catalog root is not the root authorized by the pinned runtime artifact allowlist')
    }
    const runtimeArtifactIntegrity = requireString(allowlist.integrity, 'Pinned MMOOMM runtime artifact integrity value')

    const entryPath = path.resolve(productRoot, EXPECTED_CATALOG_IMPORT)
    const sourceBytes = await fs.readFile(entryPath)
    const productModule = (await import(pathToFileURL(entryPath).href)) as {
        MMOOMM_MVP_PLUS_SUITE_CATALOG?: unknown
        validateMmoommMvpPlusSuiteCatalog?: (input: unknown) => ProductSuiteCatalog
    }
    if (typeof productModule.validateMmoommMvpPlusSuiteCatalog !== 'function') {
        throw new Error('MMOOMM product catalog validator is missing from the exported module')
    }
    const catalog = productModule.validateMmoommMvpPlusSuiteCatalog(productModule.MMOOMM_MVP_PLUS_SUITE_CATALOG)
    if (catalog.productPackage !== productPackage) throw new Error('MMOOMM catalog product identity does not match its package root')
    if (catalog.applications.length < catalog.minimumApplicationCount) {
        throw new Error('MMOOMM product catalog contains fewer application roles than its declared minimum')
    }

    return {
        catalog,
        productRoot,
        productVersion,
        catalogSha256: createHash('sha256').update(sourceBytes).digest('hex'),
        protocolVersion,
        schemaFingerprint,
        runtimeArtifactIntegrity
    }
}

export const mmoommSuiteArtifactRoot = (): string => path.resolve(artifactsDir, 'mmoomm-mvp-plus-suite')
