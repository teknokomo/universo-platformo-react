import { createHash } from 'node:crypto'
import type { DbExecutor } from '@universo-react/utils'
import { verifySuiteArchiveHostTrust } from '../../services/suiteArchiveImportHostTrust'
import type {
    ProductRuntimeAdapterProvenanceAttestation,
    ProductRuntimeAdapterRegistry
} from '../../realtime/productRuntimeAdapterRegistry'

const productId = 'universo-mmoomm'
const productRevision = 'a'.repeat(40)
const adapterSha256 = 'b'.repeat(64)
const packageName = '@universo/mmoomm-adapter'
const packageVersion = '1.2.3'
const browserUiBytes = Buffer.from('trusted browser ui artifact')
const browserUiSha256 = createHash('sha256').update(browserUiBytes).digest('hex')
const browserAdapterSha256 = 'd'.repeat(64)
const repositoryUrl = 'https://github.com/universo/mmoomm-adapter.git'
const packageIntegrity = (digest: string): string => `sha256-${Buffer.from(digest, 'hex').toString('base64')}`

const productLock = {
    productId,
    revision: productRevision,
    adapterSha256,
    browserUiSha256,
    contractAbiVersion: 3
}

const packageLock = {
    name: packageName,
    version: packageVersion,
    integrity: packageIntegrity(adapterSha256)
}

const hostPackageRow = (overrides: { revision?: string; integrity?: string } = {}) => ({
    package_name: packageName,
    version: packageVersion,
    source: {
        kind: 'git',
        upstreamPackageName: packageName,
        upstreamVersion: packageVersion,
        repositoryUrl,
        productId,
        revision: overrides.revision ?? productRevision,
        integrity: overrides.integrity ?? adapterSha256,
        protocolVersion: 7,
        schemaFingerprint: 'mmoomm-schema-v1'
    }
})

const matchingProvenance: ProductRuntimeAdapterProvenanceAttestation = {
    sourceKind: 'git',
    sourceRevision: productRevision,
    sourceRepositoryUrl: repositoryUrl,
    packageName,
    packageVersion,
    packageIntegritySha256: adapterSha256,
    adapterArtifactSha256: browserAdapterSha256
}

const createRegistry = (
    uiHash = browserUiSha256,
    uiBytes = browserUiBytes,
    provenance: ProductRuntimeAdapterProvenanceAttestation | null = matchingProvenance
): ProductRuntimeAdapterRegistry => {
    const descriptor = {
        artifactType: 'mmoomm-browser-ui',
        browserUiAbiVersion: 1,
        productId,
        productVersion: packageVersion,
        hostContractVersion: 'test-host-contract',
        moduleFormat: 'esm',
        artifactHash: uiHash
    }
    return {
        list: () => [
            {
                manifest: {
                    productId,
                    productVersion: packageVersion,
                    protocolVersion: 7,
                    schemaFingerprint: 'mmoomm-schema-v1',
                    artifactHash: browserAdapterSha256,
                    browserAdapter: { artifactPath: 'browser-adapter.js', adapterAbiVersion: 1 },
                    browserUi: { artifactPath: 'browser-ui.mjs', descriptor }
                }
            }
        ],
        resolveBrowserUiArtifact: () => ({ descriptor, bytes: uiBytes }),
        resolveVerifiedArtifactProvenance: () => provenance ?? undefined
    } as unknown as ProductRuntimeAdapterRegistry
}

const createExecutor = (rows: unknown[]) => ({ query: jest.fn(async () => rows) } as unknown as Pick<DbExecutor, 'query'>)

describe('suite archive import host trust verifier', () => {
    it('checks loaded source, package, adapter, and browser UI hashes as distinct host locks', async () => {
        const executor = createExecutor([hostPackageRow()])
        const registry = createRegistry()
        const trustedProductIds = new Set<string>()

        const blockers = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] },
            executor,
            productRuntimeAdapterRegistry: registry,
            trustedProductIds
        })

        expect(blockers).toEqual([])
        expect(trustedProductIds).toEqual(new Set([productId]))
        expect(matchingProvenance.packageIntegritySha256).not.toBe(matchingProvenance.adapterArtifactSha256)
        expect(executor.query).toHaveBeenCalledWith(expect.stringContaining('"metahubs"."obj_packages"'), [[packageName], [productId]])
        expect(executor.query).toHaveBeenCalledWith(expect.stringContaining('AND _upl_archived = false'), [[packageName], [productId]])
        expect(executor.query).toHaveBeenCalledWith(expect.stringContaining('AND _app_archived = false'), [[packageName], [productId]])
    })

    it('blocks package hash mismatches against active host trust records', async () => {
        const blockers = await verifySuiteArchiveHostTrust({
            manifest: {
                packages: [{ ...packageLock, integrity: packageIntegrity('c'.repeat(64)) }],
                productArtifacts: []
            },
            executor: createExecutor([hostPackageRow()])
        })

        expect(blockers.map(({ code }) => code)).toContain('PACKAGE_TRUST_HASH_MISMATCH')
    })

    it('blocks product revision and browser UI hash mismatches while never trusting archived bytes', async () => {
        const lock = { ...productLock, revision: 'f'.repeat(40), browserUiSha256: 'd'.repeat(64) }
        const trustedProductIds = new Set<string>()
        const blockers = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [lock] },
            executor: createExecutor([hostPackageRow()]),
            productRuntimeAdapterRegistry: createRegistry(),
            trustedProductIds
        })

        expect(blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining([
                'PRODUCT_ADAPTER_TRUST_LOCK_MISMATCH',
                'PRODUCT_ADAPTER_SOURCE_REVISION_MISMATCH',
                'PRODUCT_BROWSER_UI_LOCK_MISMATCH'
            ])
        )
        expect(trustedProductIds).toEqual(new Set())
    })

    it('blocks when the runtime registry returns browser UI bytes that do not match its descriptor', async () => {
        const blockers = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] },
            executor: createExecutor([hostPackageRow()]),
            productRuntimeAdapterRegistry: createRegistry(browserUiSha256, Buffer.from('different browser ui bytes'))
        })

        expect(blockers.map(({ code }) => code)).toContain('PRODUCT_BROWSER_UI_VERIFIER_FAILED')
    })

    it('blocks when the loaded adapter provenance is missing or differs from the active package record', async () => {
        const missing = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] },
            executor: createExecutor([hostPackageRow()]),
            productRuntimeAdapterRegistry: createRegistry(browserUiSha256, browserUiBytes, null)
        })
        const mismatched = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] },
            executor: createExecutor([hostPackageRow()]),
            productRuntimeAdapterRegistry: createRegistry(browserUiSha256, browserUiBytes, {
                ...matchingProvenance,
                packageIntegritySha256: 'c'.repeat(64)
            })
        })

        expect(missing.map(({ code }) => code)).toContain('PRODUCT_ADAPTER_RUNTIME_PROVENANCE_UNAVAILABLE')
        expect(mismatched.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['PRODUCT_ADAPTER_PACKAGE_INTEGRITY_MISMATCH', 'PRODUCT_ADAPTER_RUNTIME_TRUST_BINDING_MISMATCH'])
        )
    })

    it('keeps browser adapter artifact hash distinct from verified package integrity', async () => {
        const blockers = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] },
            executor: createExecutor([hostPackageRow()]),
            productRuntimeAdapterRegistry: createRegistry(browserUiSha256, browserUiBytes, {
                ...matchingProvenance,
                adapterArtifactSha256: 'c'.repeat(64)
            })
        })

        expect(blockers.map(({ code }) => code)).toContain('PRODUCT_ADAPTER_ATTESTATION_MISMATCH')
        expect(matchingProvenance.packageIntegritySha256).toBe(productLock.adapterSha256)
        expect(matchingProvenance.adapterArtifactSha256).toBe(browserAdapterSha256)
    })

    it('fails closed for verified local-file provenance when the suite lock requires Git source identity', async () => {
        const blockers = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] },
            executor: createExecutor([hostPackageRow()]),
            productRuntimeAdapterRegistry: createRegistry(browserUiSha256, browserUiBytes, {
                ...matchingProvenance,
                sourceKind: 'file',
                sourceRevision: null,
                sourceRepositoryUrl: null
            })
        })

        expect(blockers.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['PRODUCT_ADAPTER_SOURCE_PROVENANCE_UNSUPPORTED', 'PRODUCT_ADAPTER_RUNTIME_TRUST_BINDING_MISMATCH'])
        )
    })

    it('fails closed when package or runtime trust registries are absent', async () => {
        const withoutExecutor = await verifySuiteArchiveHostTrust({
            manifest: { packages: [packageLock], productArtifacts: [productLock] }
        })
        const withoutRuntimeRegistry = await verifySuiteArchiveHostTrust({
            manifest: { packages: [], productArtifacts: [productLock] },
            executor: createExecutor([hostPackageRow()])
        })

        expect(withoutExecutor.map(({ code }) => code)).toEqual(
            expect.arrayContaining(['PACKAGE_TRUST_REGISTRY_UNAVAILABLE', 'PRODUCT_ADAPTER_TRUST_REGISTRY_UNAVAILABLE'])
        )
        expect(withoutRuntimeRegistry.map(({ code }) => code)).toContain('PRODUCT_ADAPTER_REGISTRY_UNAVAILABLE')
    })
})
