import { createHash } from 'node:crypto'
import type { DbExecutor } from '@universo-react/utils'
import type { SuiteArchiveManifest } from '@teknokomo/platformo-react-contracts/archive'
import {
    listActiveSuiteArchiveHostPackageTrustRows,
    type SuiteArchiveHostPackageRegistryRow
} from '../persistence/suiteArchiveImportTrustStore'
import type { ProductRuntimeAdapterProvenanceAttestation, ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'

type PackageLock = SuiteArchiveManifest['packages'][number]
type ProductLock = SuiteArchiveManifest['productArtifacts'][number]
type HostPackageRow = SuiteArchiveHostPackageRegistryRow
type JsonRecord = Record<string, unknown>

const SHA256_HEX = /^[a-f0-9]{64}$/u

const asRecord = (value: unknown): JsonRecord | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null

const getSource = (row: HostPackageRow): JsonRecord | null => asRecord(row.source)

const normalizeIntegrity = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    if (SHA256_HEX.test(value)) return `sha256-${Buffer.from(value, 'hex').toString('base64')}`

    const match = /^(sha256|sha512)-([A-Za-z0-9+/]+={0,2})$/u.exec(value)
    if (!match) return null
    const encodedDigest = match[2]!
    const digest = Buffer.from(encodedDigest, 'base64')
    const expectedLength = match[1] === 'sha256' ? 32 : 64
    if (digest.length !== expectedLength || digest.toString('base64') !== encodedDigest) return null
    return `${match[1]}-${encodedDigest}`
}

const integrityAsSha256Hex = (value: unknown): string | null => {
    if (typeof value === 'string' && SHA256_HEX.test(value)) return value
    const normalized = normalizeIntegrity(value)
    if (!normalized?.startsWith('sha256-')) return null
    return Buffer.from(normalized.slice('sha256-'.length), 'base64').toString('hex')
}

const packageIdentity = (row: HostPackageRow): { name: string; version: string } => {
    const source = getSource(row)
    return {
        name: typeof source?.upstreamPackageName === 'string' ? source.upstreamPackageName : row.package_name,
        version: typeof source?.upstreamVersion === 'string' ? source.upstreamVersion : row.version
    }
}

const normalizeRepositoryUrl = (value: unknown): string | null =>
    typeof value === 'string' ? value.replace(/\/+$/u, '').replace(/\.git$/u, '') : null

const matchesPackageLock = (row: HostPackageRow, lock: PackageLock): boolean => {
    const identity = packageIdentity(row)
    return (
        (row.package_name === lock.name && row.version === lock.version) ||
        (identity.name === lock.name && identity.version === lock.version)
    )
}

const addBlocker = (blockers: SuiteArchiveImportBlocker[], code: string, message: string): void => {
    if (!blockers.some((blocker) => blocker.code === code)) blockers.push({ code, message })
}

const loadHostPackageRows = async (
    executor: Pick<DbExecutor, 'query'>,
    packages: readonly PackageLock[],
    products: readonly ProductLock[]
): Promise<HostPackageRow[]> => {
    const packageNames = [...new Set(packages.map(({ name }) => name))]
    const productIds = [...new Set(products.map(({ productId }) => productId))]
    return listActiveSuiteArchiveHostPackageTrustRows(executor, packageNames, productIds)
}

const verifyPackageLocks = (
    packages: readonly PackageLock[],
    hostRows: readonly HostPackageRow[],
    blockers: SuiteArchiveImportBlocker[]
): void => {
    for (const lock of packages) {
        const candidates = hostRows.filter((row) => matchesPackageLock(row, lock))
        if (candidates.length === 0) {
            addBlocker(
                blockers,
                'PACKAGE_TRUST_RECORD_MISSING',
                `Package ${lock.name}@${lock.version} is not present in the active host package trust registry.`
            )
            continue
        }
        if (candidates.length !== 1) {
            addBlocker(
                blockers,
                'PACKAGE_TRUST_RECORD_AMBIGUOUS',
                `Package ${lock.name}@${lock.version} resolves to multiple active host trust records.`
            )
            continue
        }

        const trustedIntegrity = normalizeIntegrity(getSource(candidates[0]!)?.integrity)
        if (!trustedIntegrity || trustedIntegrity !== normalizeIntegrity(lock.integrity)) {
            addBlocker(
                blockers,
                'PACKAGE_TRUST_HASH_MISMATCH',
                `Package ${lock.name}@${lock.version} does not match the active host package integrity record.`
            )
        }
    }
}

const verifyProductLockAgainstPackageRegistry = (
    lock: ProductLock,
    adapter: ReturnType<ProductRuntimeAdapterRegistry['list']>[number],
    packages: readonly PackageLock[],
    hostRows: readonly HostPackageRow[],
    provenance: ProductRuntimeAdapterProvenanceAttestation | undefined,
    blockers: SuiteArchiveImportBlocker[]
): void => {
    const productRows = hostRows.filter((row) => getSource(row)?.productId === lock.productId)
    if (productRows.length === 0) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_TRUST_RECORD_MISSING',
            `Product adapter ${lock.productId} has no active package trust record on this host.`
        )
        return
    }

    const archiveRows = productRows.filter((row) => {
        const source = getSource(row)
        return source?.kind === 'git' && source.revision === lock.revision && integrityAsSha256Hex(source.integrity) === lock.adapterSha256
    })
    if (archiveRows.length === 0) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_TRUST_LOCK_MISMATCH',
            `Product adapter ${lock.productId} revision or SHA-256 does not match the active host package trust record.`
        )
    } else if (archiveRows.length !== 1) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_TRUST_RECORD_AMBIGUOUS',
            `Product adapter ${lock.productId} resolves to multiple active host trust records for the declared revision.`
        )
    }

    const trustedRow = archiveRows.length === 1 ? archiveRows[0] : undefined
    const source = trustedRow ? getSource(trustedRow) : null
    if (trustedRow) {
        const trustedVersion = typeof source?.upstreamVersion === 'string' ? source.upstreamVersion : trustedRow.version
        if (
            trustedVersion !== adapter.manifest.productVersion ||
            source?.protocolVersion !== adapter.manifest.protocolVersion ||
            source?.schemaFingerprint !== adapter.manifest.schemaFingerprint
        ) {
            addBlocker(
                blockers,
                'PRODUCT_ADAPTER_RUNTIME_IDENTITY_MISMATCH',
                'The installed product adapter identity does not match its active host package trust record.'
            )
        }

        const declaredPackageLocks = packages.filter((packageLock) => matchesPackageLock(trustedRow, packageLock))
        if (declaredPackageLocks.length === 0) {
            addBlocker(
                blockers,
                'PRODUCT_ADAPTER_PACKAGE_LOCK_MISSING',
                `The archive does not include the package lock for product adapter ${lock.productId}.`
            )
        } else if (!declaredPackageLocks.some(({ integrity }) => normalizeIntegrity(integrity) === normalizeIntegrity(source?.integrity))) {
            addBlocker(
                blockers,
                'PRODUCT_ADAPTER_PACKAGE_LOCK_MISMATCH',
                `The package lock for product adapter ${lock.productId} does not match its active host trust record.`
            )
        }
    }

    if (!provenance) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_RUNTIME_PROVENANCE_UNAVAILABLE',
            `The installed product adapter ${lock.productId} has no verifier-issued provenance bound to this exact registry instance.`
        )
        return
    }

    if (provenance.sourceKind !== 'git' || !provenance.sourceRevision || !provenance.sourceRepositoryUrl) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_SOURCE_PROVENANCE_UNSUPPORTED',
            `The installed product adapter ${lock.productId} has no verified Git revision and repository provenance.`
        )
    } else if (provenance.sourceRevision !== lock.revision) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_SOURCE_REVISION_MISMATCH',
            `Product adapter ${lock.productId} source revision does not match the verified loaded adapter.`
        )
    }

    if (provenance.packageIntegritySha256 !== lock.adapterSha256) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_PACKAGE_INTEGRITY_MISMATCH',
            `Product adapter ${lock.productId} package integrity does not match the verified loaded package.`
        )
    }

    const expectedAdapterArtifactSha256 = adapter.manifest.browserAdapter ? adapter.manifest.artifactHash ?? null : null
    if (
        provenance.packageVersion !== adapter.manifest.productVersion ||
        provenance.adapterArtifactSha256 !== expectedAdapterArtifactSha256
    ) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_ATTESTATION_MISMATCH',
            `Product adapter ${lock.productId} runtime identity or adapter artifact hash differs from its loader attestation.`
        )
    }

    const attestedRows = productRows.filter((row) => {
        const rowSource = getSource(row)
        return (
            row.package_name === provenance.packageName &&
            row.version === provenance.packageVersion &&
            rowSource?.kind === provenance.sourceKind &&
            rowSource.revision === provenance.sourceRevision &&
            integrityAsSha256Hex(rowSource.integrity) === provenance.packageIntegritySha256 &&
            normalizeRepositoryUrl(rowSource.repositoryUrl) === normalizeRepositoryUrl(provenance.sourceRepositoryUrl) &&
            rowSource.protocolVersion === adapter.manifest.protocolVersion &&
            rowSource.schemaFingerprint === adapter.manifest.schemaFingerprint
        )
    })
    if (attestedRows.length === 0) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_RUNTIME_TRUST_BINDING_MISMATCH',
            `The verified loaded adapter provenance does not match an active host package trust record for ${lock.productId}.`
        )
    } else if (attestedRows.length !== 1) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_TRUST_RECORD_AMBIGUOUS',
            `The verified loaded adapter provenance resolves to multiple active host package trust records for ${lock.productId}.`
        )
    }
}

const verifyBrowserUiLock = (
    lock: ProductLock,
    adapter: ReturnType<ProductRuntimeAdapterRegistry['list']>[number],
    registry: ProductRuntimeAdapterRegistry,
    blockers: SuiteArchiveImportBlocker[]
): void => {
    const descriptor = adapter.manifest.browserUi?.descriptor
    if (lock.browserUiSha256 === null) {
        if (descriptor) {
            addBlocker(
                blockers,
                'PRODUCT_BROWSER_UI_LOCK_MISMATCH',
                `Product adapter ${lock.productId} has a registered browser UI artifact that the archive does not lock.`
            )
        }
        return
    }

    if (!descriptor || descriptor.productId !== lock.productId || descriptor.artifactHash !== lock.browserUiSha256) {
        addBlocker(
            blockers,
            'PRODUCT_BROWSER_UI_LOCK_MISMATCH',
            `Product adapter ${lock.productId} browser UI hash does not match the installed host registry.`
        )
        return
    }

    try {
        const resolved = registry.resolveBrowserUiArtifact(descriptor)
        const actualHash = createHash('sha256').update(resolved.bytes).digest('hex')
        if (resolved.descriptor.artifactHash !== lock.browserUiSha256 || actualHash !== lock.browserUiSha256) {
            addBlocker(
                blockers,
                'PRODUCT_BROWSER_UI_VERIFIER_FAILED',
                `Product adapter ${lock.productId} browser UI bytes failed host registry integrity verification.`
            )
        }
    } catch {
        addBlocker(
            blockers,
            'PRODUCT_BROWSER_UI_VERIFIER_FAILED',
            `Product adapter ${lock.productId} browser UI artifact could not be verified by the host registry.`
        )
    }
}

/** Verifies archive locks only against active host registries; archived code is never loaded or executed. */
export const verifySuiteArchiveHostTrust = async (input: {
    manifest: Pick<SuiteArchiveManifest, 'packages' | 'productArtifacts'>
    executor?: Pick<DbExecutor, 'query'>
    productRuntimeAdapterRegistry?: ProductRuntimeAdapterRegistry
    trustedProductIds?: Set<string>
}): Promise<SuiteArchiveImportBlocker[]> => {
    const blockers: SuiteArchiveImportBlocker[] = []
    const { packages, productArtifacts } = input.manifest

    let hostRows: HostPackageRow[] = []
    if (packages.length > 0 || productArtifacts.length > 0) {
        if (!input.executor) {
            if (packages.length > 0) {
                addBlocker(
                    blockers,
                    'PACKAGE_TRUST_REGISTRY_UNAVAILABLE',
                    'The request-scoped executor is unavailable, so package locks cannot be checked against the active host package registry.'
                )
            }
            if (productArtifacts.length > 0) {
                addBlocker(
                    blockers,
                    'PRODUCT_ADAPTER_TRUST_REGISTRY_UNAVAILABLE',
                    'The request-scoped executor is unavailable, so product adapter source locks cannot be checked against the active host package registry.'
                )
            }
        } else {
            try {
                hostRows = await loadHostPackageRows(input.executor, packages, productArtifacts)
            } catch {
                if (packages.length > 0) {
                    addBlocker(
                        blockers,
                        'PACKAGE_TRUST_REGISTRY_UNAVAILABLE',
                        'The active host package registry could not be read, so package locks remain unverified.'
                    )
                }
                if (productArtifacts.length > 0) {
                    addBlocker(
                        blockers,
                        'PRODUCT_ADAPTER_TRUST_REGISTRY_UNAVAILABLE',
                        'The active host package registry could not be read, so product adapter source locks remain unverified.'
                    )
                }
            }
        }
    }

    if (packages.length > 0 && input.executor && !blockers.some(({ code }) => code === 'PACKAGE_TRUST_REGISTRY_UNAVAILABLE')) {
        verifyPackageLocks(packages, hostRows, blockers)
    }

    if (productArtifacts.length === 0) return blockers
    const registry = input.productRuntimeAdapterRegistry
    if (
        !registry ||
        typeof registry.list !== 'function' ||
        typeof registry.resolveBrowserUiArtifact !== 'function' ||
        typeof registry.resolveVerifiedArtifactProvenance !== 'function'
    ) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_REGISTRY_UNAVAILABLE',
            'The installed product runtime registry is unavailable, so product adapter and browser UI locks cannot be verified.'
        )
        return blockers
    }

    let adapters: ReturnType<ProductRuntimeAdapterRegistry['list']>
    try {
        adapters = registry.list()
    } catch {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_REGISTRY_UNAVAILABLE',
            'The installed product runtime registry could not be read, so product adapter and browser UI locks cannot be verified.'
        )
        return blockers
    }
    if (
        !Array.isArray(adapters) ||
        adapters.some(
            (adapter) =>
                !adapter?.manifest ||
                typeof adapter.manifest.productId !== 'string' ||
                typeof adapter.manifest.productVersion !== 'string' ||
                typeof adapter.manifest.protocolVersion !== 'number' ||
                typeof adapter.manifest.schemaFingerprint !== 'string'
        )
    ) {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_REGISTRY_UNAVAILABLE',
            'The installed product runtime registry returned invalid adapter metadata, so product locks cannot be verified.'
        )
        return blockers
    }

    const trustRegistryAvailable = !blockers.some(
        ({ code }) => code === 'PACKAGE_TRUST_REGISTRY_UNAVAILABLE' || code === 'PRODUCT_ADAPTER_TRUST_REGISTRY_UNAVAILABLE'
    )
    for (const lock of productArtifacts) {
        const matches = adapters.filter(({ manifest }) => manifest.productId === lock.productId)
        if (matches.length === 0) {
            addBlocker(
                blockers,
                'PRODUCT_ADAPTER_NOT_INSTALLED',
                `Product adapter ${lock.productId} is not installed in the host runtime registry.`
            )
            continue
        }
        if (matches.length !== 1) {
            addBlocker(
                blockers,
                'PRODUCT_ADAPTER_REGISTRY_AMBIGUOUS',
                `Product adapter ${lock.productId} has multiple entries in the host runtime registry.`
            )
            continue
        }
        const adapter = matches[0]!
        const productBlockers: SuiteArchiveImportBlocker[] = []
        verifyBrowserUiLock(lock, adapter, registry, productBlockers)
        if (input.executor && !blockers.some(({ code }) => code === 'PRODUCT_ADAPTER_TRUST_REGISTRY_UNAVAILABLE')) {
            let provenance: ProductRuntimeAdapterProvenanceAttestation | undefined
            try {
                provenance = registry.resolveVerifiedArtifactProvenance(adapter)
            } catch {
                provenance = undefined
            }
            verifyProductLockAgainstPackageRegistry(lock, adapter, packages, hostRows, provenance, productBlockers)
        } else {
            let provenance: ProductRuntimeAdapterProvenanceAttestation | undefined
            try {
                provenance = registry.resolveVerifiedArtifactProvenance(adapter)
            } catch {
                provenance = undefined
            }
            if (!provenance) {
                addBlocker(
                    productBlockers,
                    'PRODUCT_ADAPTER_RUNTIME_PROVENANCE_UNAVAILABLE',
                    `The installed product adapter ${lock.productId} has no verifier-issued provenance bound to this exact registry instance.`
                )
            }
        }
        blockers.push(...productBlockers)
        if (input.executor && trustRegistryAvailable && productBlockers.length === 0) input.trustedProductIds?.add(lock.productId)
    }

    return blockers
}
