import { SUITE_ARCHIVE_ZIP_LIMITS } from './suiteArchiveZip'
import type { ApplicationReleaseBundle } from './applicationReleaseBundle'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'
import { SuiteArchiveImportValidationError, type JsonRecord } from './suiteArchiveImportContracts'
import { addBlocker, asArray, asRecord, sha256, stableJson } from './suiteArchiveImportValidationUtils'
import { NESTED_ARCHIVE_MEDIA_TYPES, SHA256_PATTERN } from './suiteArchiveImportPayloadValidation'

const PLATFORM_CONTRACT_ABI_VERSION = 3

export const validateFileDeclaration = (file: JsonRecord, bytes: Uint8Array, blockers: SuiteArchiveImportBlocker[]): void => {
    const path = file.path
    if (
        typeof path !== 'string' ||
        path.length > SUITE_ARCHIVE_ZIP_LIMITS.pathLength ||
        path.split('/').length > SUITE_ARCHIVE_ZIP_LIMITS.pathDepth
    ) {
        throw new SuiteArchiveImportValidationError(422, 'ARCHIVE_PATH_LIMIT_EXCEEDED')
    }
    if (
        !Number.isSafeInteger(file.size) ||
        file.size !== bytes.byteLength ||
        typeof file.sha256 !== 'string' ||
        !SHA256_PATTERN.test(file.sha256) ||
        file.sha256 !== sha256(bytes)
    ) {
        throw new SuiteArchiveImportValidationError(422, 'ARCHIVE_FILE_INTEGRITY_MISMATCH')
    }
    if (file.kind !== 'application-release' && file.kind !== 'metahub-snapshot') {
        addBlocker(blockers, 'UNSUPPORTED_ARCHIVE_FILE_CLASS', `The archive contains the unsupported ${String(file.kind)} file class.`)
    }
    const pathLower = path.toLowerCase()
    const mediaType = typeof file.mediaType === 'string' ? file.mediaType.toLowerCase() : ''
    const hasZipSignature =
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
            (bytes[2] === 0x05 && bytes[3] === 0x06) ||
            (bytes[2] === 0x07 && bytes[3] === 0x08) ||
            (bytes[2] === 0x06 && (bytes[3] === 0x06 || bytes[3] === 0x07)))
    const hasOtherArchiveSignature =
        (bytes[0] === 0x1f && bytes[1] === 0x8b) ||
        (bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc && bytes[3] === 0xaf) ||
        (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) ||
        (bytes[0] === 0x42 && bytes[1] === 0x5a && bytes[2] === 0x68) ||
        (bytes[0] === 0xfd && bytes[1] === 0x37 && bytes[2] === 0x7a && bytes[3] === 0x58 && bytes[4] === 0x5a && bytes[5] === 0x00) ||
        (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) ||
        (bytes.byteLength >= 262 && new TextDecoder().decode(bytes.subarray(257, 262)) === 'ustar')
    if (
        /\.(?:zip|tar|tgz|gz|7z|rar|bz2|xz|zst)$/u.test(pathLower) ||
        NESTED_ARCHIVE_MEDIA_TYPES.has(mediaType) ||
        hasZipSignature ||
        hasOtherArchiveSignature
    ) {
        throw new SuiteArchiveImportValidationError(422, 'NESTED_ARCHIVE_UNSUPPORTED')
    }
}

export const validateManifestCategories = (manifest: JsonRecord, blockers: SuiteArchiveImportBlocker[]): void => {
    const categories = asArray(manifest.dataCategories)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
    const stateByCategory = new Map(categories.map((entry) => [String(entry.category), entry]))
    const apps = asArray(manifest.applications)
    const metahubs = asArray(manifest.metahubs)
    const expected = new Map<string, number>([
        ['applications', apps.length],
        ['metahub-publications', metahubs.length]
    ])

    for (const [category, expectedCount] of expected) {
        const entry = stateByCategory.get(category)
        const expectedState = expectedCount === 0 ? 'present-empty' : 'present'
        if (!entry || entry.itemCount !== expectedCount || entry.state !== expectedState) {
            addBlocker(blockers, 'DATA_CATEGORY_INVENTORY_MISMATCH', `The ${category} data category does not match the archive inventory.`)
        }
    }

    for (const entry of categories) {
        if (
            (entry.state === 'present' || entry.state === 'present-empty') &&
            entry.category !== 'applications' &&
            entry.category !== 'metahub-publications'
        ) {
            addBlocker(
                blockers,
                'UNSUPPORTED_DATA_CATEGORY',
                `The archive selects the unsupported ${String(entry.category)} data category.`
            )
        }
    }
}

export const validateApplicationItem = (
    item: JsonRecord,
    file: JsonRecord,
    bundle: ApplicationReleaseBundle,
    blockers: SuiteArchiveImportBlocker[],
    metahubRestoreHostAvailable: boolean
): void => {
    const sourceApplicationId = item.sourceApplicationId
    const manifest = asRecord(bundle.manifest)
    if (
        typeof sourceApplicationId !== 'string' ||
        file.sourceId !== sourceApplicationId ||
        file.ownerId !== sourceApplicationId ||
        file.mediaType !== 'application/json' ||
        file.revision !== bundle.releaseVersion ||
        bundle.applicationKey !== item.applicationKey ||
        manifest?.applicationId !== sourceApplicationId ||
        manifest.applicationKey !== item.applicationKey
    ) {
        throw new SuiteArchiveImportValidationError(422, 'APPLICATION_FILE_IDENTITY_MISMATCH')
    }

    const archiveSourceKind = item.sourceKind
    const bundleSourceKind = manifest?.sourceKind
    if (archiveSourceKind === undefined || !asRecord(item.sourceCompositionLock)) {
        addBlocker(
            blockers,
            'APPLICATION_SOURCE_LOCK_MISSING',
            'Every application must explicitly declare its source kind and source composition lock; a missing or null lock is not treated as an empty compatible lock.'
        )
    }
    if (
        (archiveSourceKind !== undefined && archiveSourceKind !== bundleSourceKind) ||
        (bundleSourceKind !== 'application' && bundleSourceKind !== 'publication')
    ) {
        throw new SuiteArchiveImportValidationError(422, 'APPLICATION_SOURCE_KIND_MISMATCH')
    }

    const sourceLock = asRecord(item.sourceCompositionLock)
    const bundleSourceLock = manifest?.sourceCompositionLock ?? null
    const sourceLockIsEmpty = sourceLock !== null && Array.isArray(sourceLock.sources) && sourceLock.sources.length === 0
    const lockSources = asArray(sourceLock?.sources)
        .map(asRecord)
        .filter((source): source is JsonRecord => source !== null)
    const expectedFileReferences = [
        ...new Set(
            lockSources
                .map((source) => source.publicationId)
                .filter((publicationId): publicationId is string => typeof publicationId === 'string')
        )
    ].sort()
    if (stableJson([...asArray(file.references)].sort()) !== stableJson(expectedFileReferences)) {
        addBlocker(
            blockers,
            'APPLICATION_FILE_REFERENCE_MISMATCH',
            'The application release file references do not match its declared exact publication locks.'
        )
    }
    if (bundleSourceKind === 'application' && (!sourceLockIsEmpty || bundleSourceLock !== null)) {
        addBlocker(
            blockers,
            'APPLICATION_SOURCE_LOCK_MISMATCH',
            'An independent application must have an empty suite source lock and no publication source lock in its release bundle.'
        )
    }

    if (bundleSourceKind === 'publication') {
        // The archive lock hashes immutable serialized metahub snapshots; the legacy
        // release lock hashes runtime-projected source snapshots. Bind the two layers
        // by exact publication/version and connector identity, then verify each hash
        // against its own payload in its respective validation path.
        const archiveRoots = lockSources
            .filter((source) => asRecord(source.origin)?.kind === 'connector')
            .map((source) => {
                const origin = asRecord(source.origin)!
                return {
                    connectorId: origin.connectorId,
                    linkId: origin.linkId,
                    publicationId: source.publicationId,
                    publicationVersionId: source.publicationVersionId,
                    connectorSortOrder: origin.connectorSortOrder,
                    publicationSortOrder: origin.publicationSortOrder
                }
            })
            .sort((left, right) => (String(left.linkId) < String(right.linkId) ? -1 : String(left.linkId) > String(right.linkId) ? 1 : 0))
        const legacyLock = asRecord(bundleSourceLock)
        const legacySources = asArray(legacyLock?.sources)
        const legacyRoots = legacySources
            .map(asRecord)
            .filter((source): source is JsonRecord => source !== null)
            .map((source) => ({
                connectorId: source.connectorId,
                linkId: source.linkId,
                publicationId: source.publicationId,
                publicationVersionId: source.publicationVersionId,
                connectorSortOrder: source.connectorSortOrder,
                publicationSortOrder: source.publicationSortOrder
            }))
            .sort((left, right) => (String(left.linkId) < String(right.linkId) ? -1 : String(left.linkId) > String(right.linkId) ? 1 : 0))
        const primaryLegacySource = asRecord(legacySources[0])
        const archiveRootProjectionMatches =
            legacyLock?.schemaVersion === 1 &&
            legacyLock.orderPolicy === 'connector-publication-sort-order-v1' &&
            legacyLock.defaultLayoutSourceLinkId === sourceLock?.defaultLayoutSourceLinkId &&
            stableJson(archiveRoots) === stableJson(legacyRoots) &&
            manifest?.publicationId === primaryLegacySource?.publicationId &&
            manifest?.publicationVersionId === primaryLegacySource?.publicationVersionId
        if (!archiveRootProjectionMatches) {
            addBlocker(
                blockers,
                'APPLICATION_SOURCE_LOCK_PROJECTION_MISMATCH',
                'The rich archive roots do not match the release bundle connector links and exact publication versions.'
            )
        }
        if (!metahubRestoreHostAvailable) {
            addBlocker(
                blockers,
                'PUBLICATION_APPLICATION_IMPORT_UNSUPPORTED',
                'Publication-backed applications require the metahub restore host adapter.'
            )
        }
    }
}

export const validateArchiveLocks = (manifest: JsonRecord, blockers: SuiteArchiveImportBlocker[]): void => {
    const sourceLocks = asArray(manifest.sourceLocks)
    if (!Array.isArray(manifest.sourceLocks) || !Array.isArray(manifest.metahubRootSourceIds)) {
        addBlocker(
            blockers,
            'ARCHIVE_SOURCE_LOCK_INVENTORY_MISSING',
            'The archive must explicitly include application source-lock and metahub-root inventories, including empty inventories.'
        )
    }
    // Empty locks are valid for schema-only archives. parseReleaseBundle scans the full
    // release payload and blocks product/runtime/package markers before any apply path.
    if (sourceLocks.length > 0) {
        addBlocker(
            blockers,
            'ARCHIVED_SOURCE_LOCKS_UNSUPPORTED',
            'The archive declares additional immutable source locks that this schema-only import path cannot apply.'
        )
    }
    if (manifest.platformContractAbiVersion !== PLATFORM_CONTRACT_ABI_VERSION) {
        addBlocker(blockers, 'PLATFORM_CONTRACT_ABI_MISMATCH', 'The archive was created for an unsupported Platformo contract ABI.')
    }
}
