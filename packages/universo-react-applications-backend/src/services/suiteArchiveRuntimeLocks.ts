import type { Request } from 'express'
import { containsAsciiControlCharacters } from '../utils/asciiControlCharacters'
import { readProductRuntimeAdapterEnvironment } from '../realtime/productRuntimeAdapterLoader'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import type { SuiteArchiveManifestDraftInput } from './suiteArchiveManifest'

export type SuiteArchiveExportErrorConstructor = new (statusCode: 409 | 413, code: string) => Error

const MAX_SUITE_ARCHIVE_PACKAGES = 2_000
export const PLATFORM_CONTRACT_ABI_VERSION = 3
const MAX_ARCHIVE_METADATA_NODES = 250_000
const PRODUCT_RUNTIME_MARKER_KEYS = new Set([
    'product',
    'productid',
    'productversion',
    'productruntime',
    'productruntimeadapter',
    'productruntimeartifact',
    'productadapter',
    'productmanifest',
    'productartifact',
    'productartifacts',
    'productpackage',
    'productpackages',
    'productcontract',
    'productcontractversion',
    'productprotocolversion',
    'productschemafingerprint'
])

export const compareIdentifiers = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

export const isSafeIdentifier = (value: string): boolean =>
    value.length > 0 && value.length <= 160 && value.trim() === value && !containsAsciiControlCharacters(value)

export const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const normalizePackageIntegrity = (value: unknown, ExportError: SuiteArchiveExportErrorConstructor): string => {
    if (typeof value !== 'string') throw new ExportError(409, 'SUITE_ARCHIVE_PACKAGE_LOCK_UNAVAILABLE')
    if (/^[a-f0-9]{64}$/u.test(value)) return 'sha256-' + Buffer.from(value, 'hex').toString('base64')
    if (/^sha256-[A-Za-z0-9+/]{43}=$(?![\s\S])/u.test(value) || /^sha512-[A-Za-z0-9+/]{86}==(?![\s\S])/u.test(value)) {
        return value
    }
    throw new ExportError(409, 'SUITE_ARCHIVE_PACKAGE_LOCK_UNAVAILABLE')
}

const isExactSemver = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$(?![\s\S])/u.test(value)

export const projectSuiteArchiveRuntimeLocks = (
    roots: readonly unknown[],
    req: Request,
    ExportError: SuiteArchiveExportErrorConstructor
): {
    productArtifacts: SuiteArchiveManifestDraftInput['productArtifacts']
    packages: SuiteArchiveManifestDraftInput['packages']
} => {
    const requiredProductIds = new Set<string>()
    const packageCandidates: unknown[] = []
    const pending = [...roots]
    let nodeCount = 0
    let sawProductMarker = false
    let requiresBrowserUi = false
    const visited = new WeakSet<object>()

    while (pending.length > 0) {
        const current = pending.pop()
        nodeCount += 1
        if (nodeCount > MAX_ARCHIVE_METADATA_NODES) {
            throw new ExportError(413, 'SUITE_ARCHIVE_METADATA_COMPLEXITY_LIMIT_EXCEEDED')
        }
        if (!current || typeof current !== 'object') continue
        if (visited.has(current)) continue
        visited.add(current)
        const entries = Array.isArray(current)
            ? current.map((value, index) => [String(index), value] as const)
            : Object.entries(current as Record<string, unknown>)
        for (const [key, value] of entries) {
            const normalizedKey = key.toLowerCase().replace(/[-_]/gu, '')
            if (
                (PRODUCT_RUNTIME_MARKER_KEYS.has(normalizedKey) ||
                    ['browseradapter', 'browserui', 'playcanvasbrowseradapter'].includes(normalizedKey)) &&
                value != null &&
                value !== false
            ) {
                sawProductMarker = true
            }
            if (normalizedKey === 'browserui' && value != null && value !== false) requiresBrowserUi = true
            if (normalizedKey === 'productid') {
                if (typeof value !== 'string' || !isSafeIdentifier(value) || value.length > 128) {
                    throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE')
                }
                requiredProductIds.add(value)
            }
            if (normalizedKey === 'packages') {
                if (!Array.isArray(value)) throw new ExportError(409, 'SUITE_ARCHIVE_PACKAGE_LOCK_UNAVAILABLE')
                for (const packageCandidate of value) packageCandidates.push(packageCandidate)
            }
            pending.push(value)
        }
    }

    if (sawProductMarker && requiredProductIds.size === 0) {
        throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE')
    }

    const packagesByIdentity = new Map<string, { name: string; version: string; integrity: string }>()
    const addPackage = (name: unknown, version: unknown, integrity: unknown): void => {
        if (typeof name !== 'string' || !isSafeIdentifier(name) || !isExactSemver(version)) {
            throw new ExportError(409, 'SUITE_ARCHIVE_PACKAGE_LOCK_UNAVAILABLE')
        }
        const normalizedIntegrity = normalizePackageIntegrity(integrity, ExportError)
        const key = `${String(name)}\u0000${version}`
        const previous = packagesByIdentity.get(key)
        if (previous && previous.integrity !== normalizedIntegrity) {
            throw new ExportError(409, 'SUITE_ARCHIVE_PACKAGE_LOCK_CONFLICT')
        }
        if (!previous && packagesByIdentity.size >= MAX_SUITE_ARCHIVE_PACKAGES) {
            throw new ExportError(413, 'SUITE_ARCHIVE_PACKAGE_LIMIT_EXCEEDED')
        }
        packagesByIdentity.set(key, { name, version, integrity: normalizedIntegrity })
    }

    for (const candidate of packageCandidates) {
        const packageRecord = asRecord(candidate)
        const source = asRecord(packageRecord?.source)
        addPackage(
            source?.upstreamPackageName ?? packageRecord?.packageName ?? packageRecord?.name,
            source?.upstreamVersion ?? packageRecord?.version,
            source?.integrity ?? packageRecord?.integrity
        )
    }

    const productArtifacts: SuiteArchiveManifestDraftInput['productArtifacts'][number][] = []
    if (requiredProductIds.size > 0) {
        let environment: ReturnType<typeof readProductRuntimeAdapterEnvironment>
        try {
            environment = readProductRuntimeAdapterEnvironment(process.env)
        } catch {
            throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE')
        }
        const registry = req.app.locals.productRuntimeAdapterRegistry as ProductRuntimeAdapterRegistry | undefined
        if (
            requiredProductIds.size !== 1 ||
            !environment ||
            environment.source.kind !== 'git' ||
            !registry ||
            requiredProductIds.has(environment.expectedProductId) === false
        ) {
            throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE')
        }
        const adapter = registry.list().find(({ manifest }) => manifest.productId === environment.expectedProductId)
        if (
            !adapter ||
            adapter.manifest.productVersion !== environment.expectedProductVersion ||
            adapter.manifest.protocolVersion !== environment.expectedProtocolVersion ||
            adapter.manifest.schemaFingerprint !== environment.expectedSchemaFingerprint ||
            !/^[a-f0-9]{64}(?![\s\S])/u.test(environment.source.integrity) ||
            !/^[a-f0-9]{40}(?![\s\S])/u.test(environment.source.revision)
        ) {
            throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE')
        }
        const browserUi = adapter.manifest.browserUi?.descriptor
        if (requiresBrowserUi && !browserUi) {
            throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_LOCK_UNAVAILABLE')
        }
        if (
            (browserUi && browserUi.hostContractVersion !== PLATFORM_CONTRACT_ABI_VERSION) ||
            (browserUi && !/^[a-f0-9]{64}(?![\s\S])/u.test(browserUi.artifactHash))
        ) {
            throw new ExportError(409, 'SUITE_ARCHIVE_PRODUCT_CONTRACT_UNSUPPORTED')
        }
        productArtifacts.push({
            productId: adapter.manifest.productId,
            revision: environment.source.revision,
            adapterSha256: environment.source.integrity,
            browserUiSha256: browserUi?.artifactHash ?? null,
            contractAbiVersion: PLATFORM_CONTRACT_ABI_VERSION
        })
        addPackage(environment.packageName, environment.expectedProductVersion, environment.source.integrity)
    }

    return {
        productArtifacts: productArtifacts.sort((left, right) => compareIdentifiers(left.productId, right.productId)),
        packages: [...packagesByIdentity.values()].sort(
            (left, right) => compareIdentifiers(left.name, right.name) || compareIdentifiers(left.version, right.version)
        )
    }
}
