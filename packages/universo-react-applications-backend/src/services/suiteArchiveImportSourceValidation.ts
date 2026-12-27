import { z } from 'zod'
import { uuidV7Schema } from '@universo-react/types'
import type { SuiteArchiveManifest } from '@teknokomo/platformo-react-contracts/archive'
import type {
    ProductRuntimeAdapterRegistry,
    ProductRuntimeMetahubArchiveSnapshotPreparation
} from '../realtime/productRuntimeAdapterRegistry'
import type { PublishedApplicationSnapshot } from './applicationSyncContracts'
import { resolveApplicationReleaseSnapshotHash } from './applicationReleaseBundle'
import {
    createSuiteArchiveMetahubSnapshotPublicationProjection,
    parseSuiteArchiveMetahubSnapshotFile
} from './suiteArchiveMetahubSnapshotFile'
import type { SuiteArchiveImportBlocker } from './suiteArchiveImportSchema'
import { SuiteArchiveImportValidationError, type JsonRecord, type SuiteArchiveImportMetahubSnapshot } from './suiteArchiveImportContracts'
import {
    assertNoDuplicateJsonObjectKeys,
    assertJsonPayloadComplexity,
    scanJsonPayload,
    validatePlayCanvasRestoreFileReferences,
    SHA256_PATTERN
} from './suiteArchiveImportPayloadValidation'
import { addBlocker, asArray, asRecord, stableJson } from './suiteArchiveImportValidationUtils'

const TRUSTABLE_PRODUCT_SNAPSHOT_ROOT_SECTIONS = new Set(['modules', 'playcanvasprojects', 'playcanvasruntimemanifests', 'runtimepolicy'])

const MAX_TRUSTED_PRODUCT_CONTENT_PATHS = 10_000

const stringSetsMatch = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
    left.size === right.size && [...left].every((value) => right.has(value))

const sourceNamespaceSchema = z
    .string()
    .min(1)
    .max(96)
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u)

const metahubPublicationSourceGraphSchema = z
    .object({
        schemaVersion: z.literal(1),
        sourceId: uuidV7Schema,
        namespace: sourceNamespaceSchema,
        owner: z.object({ kind: z.literal('user'), id: z.string().uuid() }).strict(),
        dependencies: z
            .array(
                z
                    .object({
                        sourceId: uuidV7Schema,
                        namespace: sourceNamespaceSchema,
                        sourceMetahubId: uuidV7Schema,
                        publicationId: uuidV7Schema,
                        publicationVersionId: uuidV7Schema,
                        snapshotHash: z.string().regex(SHA256_PATTERN),
                        required: z.boolean()
                    })
                    .strict()
            )
            .max(1_000)
    })
    .strict()
    .superRefine((source, context) => {
        const sourceIds = new Set<string>()
        const namespaces = new Set<string>()
        source.dependencies.forEach((dependency, index) => {
            if (sourceIds.has(dependency.sourceId)) {
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['dependencies', index, 'sourceId'],
                    message: 'Source IDs must be unique'
                })
            }
            if (namespaces.has(dependency.namespace)) {
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['dependencies', index, 'namespace'],
                    message: 'Source namespaces must be unique'
                })
            }
            sourceIds.add(dependency.sourceId)
            namespaces.add(dependency.namespace)
        })
    })

export const getApplicationLockSources = (application: JsonRecord): JsonRecord[] => {
    const lock = asRecord(application.sourceCompositionLock)
    return asArray(lock?.sources)
        .map(asRecord)
        .filter((source): source is JsonRecord => source !== null)
}

const compareSourceBaseLock = (left: JsonRecord, right: JsonRecord): boolean => {
    const keys = [
        'sourceId',
        'namespace',
        'owner',
        'sourceMetahubId',
        'publicationId',
        'publicationVersionId',
        'snapshotHash',
        'dependencies'
    ]
    const leftBase = Object.fromEntries(keys.map((key) => [key, left[key]]))
    const rightBase = Object.fromEntries(keys.map((key) => [key, right[key]]))
    return stableJson(leftBase) === stableJson(rightBase)
}

/** Re-checks that every app source and dependency resolves to the exact archived metahub lock. */
export const validateSuiteArchiveSourceGraphProjection = (value: unknown): SuiteArchiveImportBlocker[] => {
    const manifest = asRecord(value)
    const blockers: SuiteArchiveImportBlocker[] = []
    if (!manifest) return [{ code: 'INVALID_SOURCE_LOCK_MANIFEST', message: 'The archive source-lock manifest is invalid.' }]
    const metahubs = asArray(manifest.metahubs)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
    const metahubsBySourceId = new Map<string, JsonRecord>()
    for (const metahub of metahubs) {
        if (typeof metahub.sourceId === 'string') {
            if (metahubsBySourceId.has(metahub.sourceId)) {
                addBlocker(
                    blockers,
                    'METAHUB_SOURCE_ID_DUPLICATE',
                    'The archive declares more than one metahub snapshot for the same source identity.'
                )
            } else {
                metahubsBySourceId.set(metahub.sourceId, metahub)
            }
        }
    }

    const applications = asArray(manifest.applications)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
    const lockSourcesById = new Map<string, JsonRecord>()
    const expectedRoots = new Set<string>()
    let hasRichSourceLocks = false

    for (const application of applications) {
        const sourceKind = application.sourceKind
        const sources = getApplicationLockSources(application)
        for (const source of sources) {
            if (
                typeof source.sourceId === 'string' &&
                Array.isArray(source.dependencies) &&
                asRecord(source.owner) !== null &&
                typeof source.namespace === 'string'
            ) {
                hasRichSourceLocks = true
                const sourceId = source.sourceId
                const previous = lockSourcesById.get(sourceId)
                if (previous && !compareSourceBaseLock(previous, source)) {
                    addBlocker(
                        blockers,
                        'APPLICATION_SOURCE_LOCK_CONFLICT',
                        'Applications in this archive declare different exact locks for the same source ID.'
                    )
                } else if (!previous) {
                    lockSourcesById.set(sourceId, source)
                }
                const origin = asRecord(source.origin)
                if (origin?.kind === 'connector') expectedRoots.add(sourceId)

                const archived = metahubsBySourceId.get(sourceId)
                if (!archived || !compareSourceBaseLock(source, archived)) {
                    addBlocker(
                        blockers,
                        'APPLICATION_SOURCE_LOCK_MISMATCH',
                        'An application source or its dependency lock does not match the archived metahub node.'
                    )
                }
            }
        }

        if (sourceKind === 'publication' && !sources.some((source) => typeof source.sourceId === 'string')) {
            addBlocker(
                blockers,
                'APPLICATION_SOURCE_LOCK_MISSING',
                'A publication-backed application must carry its complete exact source lock.'
            )
        }
    }

    if (hasRichSourceLocks) {
        if (
            lockSourcesById.size !== metahubsBySourceId.size ||
            [...lockSourcesById.keys()].some((sourceId) => !metahubsBySourceId.has(sourceId)) ||
            [...metahubsBySourceId.keys()].some((sourceId) => !lockSourcesById.has(sourceId))
        ) {
            addBlocker(
                blockers,
                'METAHUB_SOURCE_INVENTORY_MISMATCH',
                'The metahub source inventory does not exactly match the deduplicated application source locks.'
            )
        }

        for (const [sourceId, source] of lockSourcesById) {
            const seenDependencies = new Set<string>()
            for (const dependencyValue of asArray(source.dependencies)) {
                const dependency = asRecord(dependencyValue)
                if (!dependency || typeof dependency.sourceId !== 'string' || seenDependencies.has(dependency.sourceId)) {
                    addBlocker(blockers, 'SOURCE_DEPENDENCY_INVALID', 'A source lock contains a missing or duplicate dependency identity.')
                    continue
                }
                const dependencyId = dependency.sourceId
                seenDependencies.add(dependencyId)
                const archivedDependency = metahubsBySourceId.get(dependencyId)
                if (
                    dependencyId === sourceId ||
                    !archivedDependency ||
                    dependency.namespace !== archivedDependency.namespace ||
                    dependency.sourceMetahubId !== archivedDependency.sourceMetahubId ||
                    dependency.publicationId !== archivedDependency.publicationId ||
                    dependency.publicationVersionId !== archivedDependency.publicationVersionId ||
                    dependency.snapshotHash !== archivedDependency.snapshotHash
                ) {
                    addBlocker(
                        blockers,
                        'SOURCE_DEPENDENCY_CLOSURE_INCOMPLETE',
                        'Every source dependency must resolve to the exact archived source revision and digest.'
                    )
                }
            }
        }

        const traversalState = new Map<string, 0 | 1 | 2>()
        let cycleFound = false
        const visitSource = (sourceId: string): void => {
            const state = traversalState.get(sourceId) ?? 0
            if (state === 2 || cycleFound) return
            if (state === 1) {
                cycleFound = true
                return
            }
            traversalState.set(sourceId, 1)
            for (const dependencyValue of asArray(lockSourcesById.get(sourceId)?.dependencies)) {
                const dependencyId = asRecord(dependencyValue)?.sourceId
                if (typeof dependencyId === 'string' && lockSourcesById.has(dependencyId)) visitSource(dependencyId)
            }
            traversalState.set(sourceId, 2)
        }
        for (const sourceId of lockSourcesById.keys()) visitSource(sourceId)
        if (cycleFound) {
            addBlocker(blockers, 'SOURCE_DEPENDENCY_CYCLE', 'The application source dependency graph must be acyclic.')
        }

        const rootIds = asArray(manifest.metahubRootSourceIds).filter((value): value is string => typeof value === 'string')
        if (stableJson([...rootIds].sort()) !== stableJson([...expectedRoots].sort())) {
            addBlocker(
                blockers,
                'METAHUB_ROOT_LOCK_MISMATCH',
                'The archived metahub roots do not match the directly linked application sources.'
            )
        }
    } else if (metahubs.length > 0) {
        addBlocker(
            blockers,
            'METAHUB_DEPENDENCY_LOCK_INCOMPLETE',
            'Metahub dependencies cannot be proven from this archive format because its application source locks do not carry the complete dependency graph.'
        )
    }
    return blockers
}

const validateSnapshotPackageBindings = (
    snapshot: JsonRecord,
    packageLocks: SuiteArchiveManifest['packages'],
    blockers: SuiteArchiveImportBlocker[]
): boolean => {
    if (snapshot.packages === undefined) return true
    if (!Array.isArray(snapshot.packages)) {
        addBlocker(
            blockers,
            'METAHUB_SNAPSHOT_PACKAGE_LOCK_MISMATCH',
            'The metahub snapshot package list does not match the archive package locks.'
        )
        return false
    }

    const matchesLock = (value: unknown): boolean => {
        const item = asRecord(value)
        const source = asRecord(item?.source)
        if (!item || !source) return false
        const packageName = source.upstreamPackageName ?? source.packageName ?? item.packageName
        const version = source.upstreamVersion ?? item.version
        const integrity = source.integrity ?? item.integrity
        if (typeof packageName !== 'string' || typeof version !== 'string' || typeof integrity !== 'string') return false
        return (
            packageLocks.filter((lock) => lock.name === packageName && lock.version === version && lock.integrity === integrity).length ===
            1
        )
    }

    if (snapshot.packages.every(matchesLock)) return true
    addBlocker(
        blockers,
        'METAHUB_SNAPSHOT_PACKAGE_LOCK_MISMATCH',
        'A metahub snapshot package is absent from or differs from the archive package locks.'
    )
    return false
}

const validateTrustedProductArchiveSourceBindings = (
    archiveMetahubs: readonly JsonRecord[],
    registry: ProductRuntimeAdapterRegistry | undefined,
    trustedProductIds: ReadonlySet<string>,
    blockers: SuiteArchiveImportBlocker[]
): void => {
    if (!registry || trustedProductIds.size === 0) return

    let adapters: ReturnType<ProductRuntimeAdapterRegistry['list']>
    try {
        adapters = registry.list()
    } catch {
        addBlocker(
            blockers,
            'PRODUCT_ADAPTER_REGISTRY_UNAVAILABLE',
            'The installed product runtime registry could not be read to validate required suite archive sources.'
        )
        return
    }

    const requiredNamespaceOwners = new Map<string, string>()
    for (const adapter of adapters) {
        const productId = adapter?.manifest?.productId
        if (typeof productId !== 'string' || !trustedProductIds.has(productId)) continue

        const declaredSources = adapter.manifest.suiteArchiveSources
        if (declaredSources === undefined) continue
        if (!Array.isArray(declaredSources) || declaredSources.length > 32) {
            addBlocker(
                blockers,
                'PRODUCT_ARCHIVE_SOURCE_BINDING_INVALID',
                `Product adapter ${productId} declares an invalid suite archive source list.`
            )
            continue
        }

        const adapterNamespaces = new Set<string>()
        for (const declaredSource of declaredSources) {
            const namespace = declaredSource?.namespace
            if (
                typeof namespace !== 'string' ||
                namespace.length === 0 ||
                namespace.length > 256 ||
                namespace.trim() !== namespace ||
                /\p{Cc}/u.test(namespace)
            ) {
                addBlocker(
                    blockers,
                    'PRODUCT_ARCHIVE_SOURCE_BINDING_INVALID',
                    `Product adapter ${productId} declares an invalid suite archive source namespace.`
                )
                continue
            }
            if (adapterNamespaces.has(namespace)) {
                addBlocker(
                    blockers,
                    'PRODUCT_ARCHIVE_SOURCE_BINDING_AMBIGUOUS',
                    `Product adapter ${productId} declares the suite archive source ${namespace} more than once.`
                )
                continue
            }
            adapterNamespaces.add(namespace)

            const previousOwner = requiredNamespaceOwners.get(namespace)
            if (previousOwner && previousOwner !== productId) {
                addBlocker(
                    blockers,
                    'PRODUCT_ARCHIVE_SOURCE_BINDING_AMBIGUOUS',
                    `Multiple trusted product adapters claim the suite archive source ${namespace}.`
                )
                continue
            }
            requiredNamespaceOwners.set(namespace, productId)

            const matchingSources = archiveMetahubs.filter((metahub) => metahub.namespace === namespace)
            if (matchingSources.length !== 1) {
                addBlocker(
                    blockers,
                    'PRODUCT_ARCHIVE_SOURCE_BINDING_MISMATCH',
                    `Product adapter ${productId} requires exactly one archived metahub source named ${namespace}.`
                )
                continue
            }
            if (!adapter.prepareSuiteArchiveMetahubSnapshot) {
                addBlocker(
                    blockers,
                    'PRODUCT_ARCHIVE_SOURCE_BINDING_INVALID',
                    `Product adapter ${productId} cannot prepare its required suite archive source ${namespace}.`
                )
            }
        }
    }
}

const prepareTrustedProductMetahubSnapshot = (
    snapshot: JsonRecord,
    registry: ProductRuntimeAdapterRegistry | undefined,
    trustedProductIds: ReadonlySet<string>
):
    | {
          snapshot: JsonRecord
          trustedRootSections: ReadonlySet<string>
          trustedContentPaths: ReadonlySet<string>
      }
    | undefined => {
    if (!registry || trustedProductIds.size === 0) return undefined
    const preparations: ProductRuntimeMetahubArchiveSnapshotPreparation[] = []
    const snapshotNamespace = asRecord(snapshot.sourceGraph)?.namespace
    for (const adapter of registry.list()) {
        if (!trustedProductIds.has(adapter.manifest.productId)) continue
        const isRequiredSource =
            typeof snapshotNamespace === 'string' &&
            adapter.manifest.suiteArchiveSources?.some(({ namespace }) => namespace === snapshotNamespace) === true
        if (!adapter.prepareSuiteArchiveMetahubSnapshot) {
            if (isRequiredSource) throw new Error('TRUSTED_PRODUCT_REQUIRED_SNAPSHOT_PREPARER_MISSING')
            continue
        }
        const adapterInput = JSON.parse(stableJson(snapshot)) as JsonRecord
        const result = adapter.prepareSuiteArchiveMetahubSnapshot(adapterInput)
        if (result) preparations.push(result)
        else if (isRequiredSource) throw new Error('TRUSTED_PRODUCT_REQUIRED_SNAPSHOT_PREPARATION_MISSING')
    }
    if (preparations.length === 0) return undefined
    if (preparations.length !== 1) throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARER_AMBIGUOUS')

    const result = preparations[0]!
    const preparedSnapshot = asRecord(result.snapshot)
    if (
        !preparedSnapshot ||
        !Array.isArray(result.trustedRootSections) ||
        result.trustedRootSections.length === 0 ||
        result.trustedRootSections.length > TRUSTABLE_PRODUCT_SNAPSHOT_ROOT_SECTIONS.size ||
        !Array.isArray(result.trustedContentPaths) ||
        result.trustedContentPaths.length === 0 ||
        result.trustedContentPaths.length > MAX_TRUSTED_PRODUCT_CONTENT_PATHS
    ) {
        throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARATION_INVALID')
    }
    const trustedRootSections = new Set<string>()
    for (const section of result.trustedRootSections) {
        if (typeof section !== 'string') throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARATION_INVALID')
        const normalized = section.toLowerCase().replace(/[-_]/gu, '')
        if (!TRUSTABLE_PRODUCT_SNAPSHOT_ROOT_SECTIONS.has(normalized) || trustedRootSections.has(normalized)) {
            throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARATION_INVALID')
        }
        trustedRootSections.add(normalized)
    }

    const trustedContentPaths = new Set<string>()
    const readSnapshotPath = (path: readonly (string | number)[]): unknown => {
        let current: unknown = preparedSnapshot
        for (const segment of path) {
            if (typeof segment === 'number') {
                if (!Number.isSafeInteger(segment) || segment < 0 || !Array.isArray(current) || segment >= current.length) return undefined
                current = current[segment]
                continue
            }
            const record = asRecord(current)
            if (!record || !Object.prototype.hasOwnProperty.call(record, segment)) return undefined
            current = record[segment]
        }
        return current
    }
    const isAllowedTrustedContentPath = (path: readonly (string | number)[]): boolean => {
        const isArrayIndex = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        return (
            (path.length === 3 && path[0] === 'modules' && isArrayIndex(path[1]) && path[2] === 'sourceCode') ||
            (path.length === 5 &&
                path[0] === 'playcanvasProjects' &&
                path[1] === 'assets' &&
                isArrayIndex(path[2]) &&
                path[3] === 'file' &&
                path[4] === 'snapshotContentBase64') ||
            (path.length === 5 &&
                path[0] === 'playcanvasProjects' &&
                path[1] === 'scenes' &&
                isArrayIndex(path[2]) &&
                path[3] === 'payloadFile' &&
                path[4] === 'snapshotContentBase64') ||
            (path.length === 5 &&
                path[0] === 'playcanvasProjects' &&
                path[1] === 'sourceFiles' &&
                isArrayIndex(path[2]) &&
                path[3] === 'file' &&
                path[4] === 'snapshotContentBase64')
        )
    }
    for (const pathValue of result.trustedContentPaths) {
        if (
            !Array.isArray(pathValue) ||
            pathValue.length < 3 ||
            pathValue.length > 5 ||
            !isAllowedTrustedContentPath(pathValue) ||
            typeof pathValue[0] !== 'string' ||
            !trustedRootSections.has(pathValue[0].toLowerCase().replace(/[-_]/gu, '')) ||
            typeof readSnapshotPath(pathValue) !== 'string'
        ) {
            throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARATION_INVALID')
        }
        const key = JSON.stringify(pathValue)
        if (trustedContentPaths.has(key)) throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARATION_INVALID')
        trustedContentPaths.add(key)
    }

    const keys = new Set([...Object.keys(snapshot), ...Object.keys(preparedSnapshot)])
    for (const key of keys) {
        const normalized = key.toLowerCase().replace(/[-_]/gu, '')
        if (trustedRootSections.has(normalized)) continue
        if (stableJson(snapshot[key]) !== stableJson(preparedSnapshot[key])) {
            throw new Error('TRUSTED_PRODUCT_SNAPSHOT_CHANGED_UNATTESTED_SECTION')
        }
    }
    if (
        snapshot.metahubId !== preparedSnapshot.metahubId ||
        stableJson(snapshot.sourceGraph) !== stableJson(preparedSnapshot.sourceGraph)
    ) {
        throw new Error('TRUSTED_PRODUCT_SNAPSHOT_IDENTITY_MISMATCH')
    }
    return { snapshot: preparedSnapshot, trustedRootSections, trustedContentPaths }
}

export const validateMetahubSnapshotFiles = (
    manifest: SuiteArchiveManifest,
    fileDeclarations: JsonRecord[],
    archiveFiles: ReadonlyMap<string, Uint8Array>,
    blockers: SuiteArchiveImportBlocker[],
    hostTrust: {
        productRuntimeAdapterRegistry?: ProductRuntimeAdapterRegistry
        trustedProductIds: ReadonlySet<string>
    }
): SuiteArchiveImportMetahubSnapshot[] => {
    const metahubs = asArray(manifest.metahubs)
        .map(asRecord)
        .filter((item): item is JsonRecord => item !== null)
    validateTrustedProductArchiveSourceBindings(metahubs, hostTrust.productRuntimeAdapterRegistry, hostTrust.trustedProductIds, blockers)
    const validatedSnapshots: SuiteArchiveImportMetahubSnapshot[] = []
    const snapshotFiles = fileDeclarations.filter((file) => file.kind === 'metahub-snapshot')
    if (snapshotFiles.length !== metahubs.length) {
        addBlocker(
            blockers,
            'METAHUB_SNAPSHOT_FILE_INVENTORY_MISMATCH',
            'Every exact metahub source lock must have one declared snapshot file, and no extra snapshot file may be present.'
        )
    }

    for (const metahub of metahubs) {
        const sourceId = metahub.sourceId
        if (typeof sourceId !== 'string') continue
        const matches = snapshotFiles.filter((file) => file.sourceId === sourceId)
        if (matches.length !== 1) {
            addBlocker(
                blockers,
                'METAHUB_SNAPSHOT_FILE_IDENTITY_MISMATCH',
                'A metahub source lock must resolve to exactly one snapshot file with the same source ID.'
            )
            continue
        }

        const file = matches[0]!
        const path = file.path
        const bytes = typeof path === 'string' ? archiveFiles.get(path) : undefined
        if (!bytes) {
            addBlocker(blockers, 'METAHUB_SNAPSHOT_FILE_MISSING', 'A declared metahub snapshot file is missing from the archive.')
            continue
        }
        const dependencies = asArray(metahub.dependencies)
            .map(asRecord)
            .filter((dependency): dependency is JsonRecord => dependency !== null)
        const expectedReferences = [
            ...new Set(
                dependencies
                    .map((dependency) => dependency.publicationId)
                    .filter((publicationId): publicationId is string => typeof publicationId === 'string')
            )
        ].sort()
        const actualReferences = asArray(file.references)
            .filter((reference): reference is string => typeof reference === 'string')
            .sort()
        if (
            typeof path !== 'string' ||
            !/^metahubs\/[0-9]{6}\/snapshot\.json$/u.test(path) ||
            file.mediaType !== 'application/json' ||
            file.ownerId !== metahub.sourceMetahubId ||
            file.revision !== metahub.publicationVersionId ||
            stableJson(actualReferences) !== stableJson(expectedReferences)
        ) {
            addBlocker(
                blockers,
                'METAHUB_SNAPSHOT_FILE_IDENTITY_MISMATCH',
                'The metahub snapshot file path, owner, revision, media type, or dependency references do not match its source lock.'
            )
        }

        let snapshot: JsonRecord
        let archivedRestoreSnapshot: JsonRecord | null = null
        let sourceDisplayName: SuiteArchiveImportMetahubSnapshot['sourceDisplayName']
        try {
            const snapshotText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
            assertNoDuplicateJsonObjectKeys(
                snapshotText,
                'DUPLICATE_METAHUB_SNAPSHOT_KEY',
                'METAHUB_SNAPSHOT_COMPLEXITY_LIMIT_EXCEEDED',
                'INVALID_METAHUB_SNAPSHOT_JSON'
            )
            const parsed: unknown = JSON.parse(snapshotText)
            const snapshotFile = parseSuiteArchiveMetahubSnapshotFile(parsed)
            if (!snapshotFile) throw new SuiteArchiveImportValidationError(422, 'INVALID_METAHUB_SNAPSHOT_JSON')
            snapshot = { ...snapshotFile.publicationSnapshot }
            archivedRestoreSnapshot = snapshotFile.restoreSnapshot ? { ...snapshotFile.restoreSnapshot } : null
            sourceDisplayName = snapshotFile.sourceDisplayName
        } catch (error) {
            if (error instanceof SuiteArchiveImportValidationError) throw error
            throw new SuiteArchiveImportValidationError(422, 'INVALID_METAHUB_SNAPSHOT_JSON')
        }

        assertJsonPayloadComplexity(snapshot)
        if (archivedRestoreSnapshot) assertJsonPayloadComplexity(archivedRestoreSnapshot)

        const sourceGraph = metahubPublicationSourceGraphSchema.safeParse(snapshot.sourceGraph)
        if (!sourceGraph.success || snapshot.metahubId !== metahub.sourceMetahubId) {
            scanJsonPayload(snapshot, blockers, false, true)
            addBlocker(
                blockers,
                'METAHUB_SNAPSHOT_SOURCE_GRAPH_INVALID',
                'The archived snapshot must carry the exact supported source graph metadata and metahub identity.'
            )
            continue
        }

        let sourceGraphMatches = true
        const restoreSnapshotMatches =
            !archivedRestoreSnapshot ||
            (archivedRestoreSnapshot.metahubId === snapshot.metahubId &&
                stableJson(archivedRestoreSnapshot.sourceGraph) === stableJson(snapshot.sourceGraph))
        if (!restoreSnapshotMatches) {
            sourceGraphMatches = false
            addBlocker(
                blockers,
                'METAHUB_RESTORE_SNAPSHOT_IDENTITY_MISMATCH',
                'The metahub restore snapshot must preserve the exact publication source identity and dependency graph.'
            )
        }
        const snapshotSourceLock = {
            sourceId: sourceGraph.data.sourceId,
            namespace: sourceGraph.data.namespace,
            owner: sourceGraph.data.owner,
            sourceMetahubId: snapshot.metahubId,
            publicationId: metahub.publicationId,
            publicationVersionId: metahub.publicationVersionId,
            snapshotHash: metahub.snapshotHash,
            dependencies: sourceGraph.data.dependencies
        }
        if (!compareSourceBaseLock(snapshotSourceLock, metahub)) {
            sourceGraphMatches = false
            addBlocker(
                blockers,
                'METAHUB_SNAPSHOT_SOURCE_GRAPH_MISMATCH',
                'The source graph embedded in a metahub snapshot differs from its manifest source lock.'
            )
        }
        let snapshotHashMatches = false
        try {
            const snapshotHash = resolveApplicationReleaseSnapshotHash(snapshot as PublishedApplicationSnapshot, null, 'publication')
            if (snapshotHash !== metahub.snapshotHash) {
                addBlocker(
                    blockers,
                    'METAHUB_SNAPSHOT_HASH_MISMATCH',
                    'The metahub snapshot content does not match the exact hash in its source lock.'
                )
            } else {
                snapshotHashMatches = true
            }
        } catch {
            addBlocker(
                blockers,
                'METAHUB_SNAPSHOT_HASH_UNVERIFIABLE',
                'The metahub snapshot cannot be normalized to verify its exact source hash.'
            )
        }

        const publicationPackageBindingsMatch = validateSnapshotPackageBindings(snapshot, manifest.packages, blockers)
        const restorePackageBindingsMatch = archivedRestoreSnapshot
            ? validateSnapshotPackageBindings(archivedRestoreSnapshot, manifest.packages, blockers)
            : true
        const packageBindingsMatch = publicationPackageBindingsMatch && restorePackageBindingsMatch
        let publicationProductPreparation: ReturnType<typeof prepareTrustedProductMetahubSnapshot> = undefined
        let restoreProductPreparation: ReturnType<typeof prepareTrustedProductMetahubSnapshot> = undefined
        let productPreparationFailed = false
        if (sourceGraphMatches && snapshotHashMatches && packageBindingsMatch) {
            try {
                publicationProductPreparation = prepareTrustedProductMetahubSnapshot(
                    snapshot,
                    hostTrust.productRuntimeAdapterRegistry,
                    hostTrust.trustedProductIds
                )
                if (archivedRestoreSnapshot) {
                    restoreProductPreparation = prepareTrustedProductMetahubSnapshot(
                        archivedRestoreSnapshot,
                        hostTrust.productRuntimeAdapterRegistry,
                        hostTrust.trustedProductIds
                    )
                }
                if (
                    archivedRestoreSnapshot &&
                    ((publicationProductPreparation && !restoreProductPreparation) ||
                        (!publicationProductPreparation && restoreProductPreparation) ||
                        (publicationProductPreparation &&
                            restoreProductPreparation &&
                            (!stringSetsMatch(
                                publicationProductPreparation.trustedRootSections,
                                restoreProductPreparation.trustedRootSections
                            ) ||
                                !stringSetsMatch(
                                    publicationProductPreparation.trustedContentPaths,
                                    restoreProductPreparation.trustedContentPaths
                                ))))
                ) {
                    throw new Error('TRUSTED_PRODUCT_SNAPSHOT_PREPARATION_MISMATCH')
                }
            } catch {
                productPreparationFailed = true
                publicationProductPreparation = undefined
                restoreProductPreparation = undefined
                addBlocker(
                    blockers,
                    'PRODUCT_METAHUB_SNAPSHOT_ATTESTATION_FAILED',
                    'The installed product adapter rejected the archived metahub authoring snapshot.'
                )
            }
        }

        const publicationComparisonSnapshot = publicationProductPreparation?.snapshot ?? snapshot
        const restoreComparisonSnapshot = restoreProductPreparation?.snapshot ?? archivedRestoreSnapshot
        const restoreSnapshotPublicationContentMatches =
            !restoreComparisonSnapshot ||
            stableJson(createSuiteArchiveMetahubSnapshotPublicationProjection(restoreComparisonSnapshot)) ===
                stableJson(createSuiteArchiveMetahubSnapshotPublicationProjection(publicationComparisonSnapshot))
        if (!restoreSnapshotPublicationContentMatches) {
            addBlocker(
                blockers,
                'METAHUB_RESTORE_SNAPSHOT_PUBLICATION_CONTENT_MISMATCH',
                'The metahub restore snapshot must preserve all publication-backed content outside trusted PlayCanvas authoring and regenerated runtime sections.'
            )
        }

        const restoreSnapshot = restoreProductPreparation?.snapshot ?? publicationProductPreparation?.snapshot
        validatePlayCanvasRestoreFileReferences(restoreSnapshot ?? archivedRestoreSnapshot ?? snapshot, blockers)
        if (publicationProductPreparation && !productPreparationFailed) {
            scanJsonPayload(
                publicationProductPreparation.snapshot,
                blockers,
                false,
                true,
                publicationProductPreparation.trustedRootSections,
                publicationPackageBindingsMatch,
                publicationProductPreparation.trustedContentPaths,
                hostTrust.trustedProductIds
            )
            if (restoreProductPreparation) {
                scanJsonPayload(
                    restoreProductPreparation.snapshot,
                    blockers,
                    false,
                    true,
                    restoreProductPreparation.trustedRootSections,
                    restorePackageBindingsMatch,
                    restoreProductPreparation.trustedContentPaths,
                    hostTrust.trustedProductIds
                )
            }
        } else {
            scanJsonPayload(snapshot, blockers, false, true, undefined, publicationPackageBindingsMatch)
            if (archivedRestoreSnapshot) {
                scanJsonPayload(archivedRestoreSnapshot, blockers, false, true, undefined, restorePackageBindingsMatch)
            }
        }
        validatedSnapshots.push({
            sourceLock: metahub,
            snapshot,
            ...(restoreSnapshotPublicationContentMatches && restoreSnapshot ? { restoreSnapshot } : {}),
            ...(sourceDisplayName ? { sourceDisplayName } : {})
        })
    }

    return validatedSnapshots
}
