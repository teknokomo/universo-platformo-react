import type { Request } from 'express'
import { createHash } from 'node:crypto'
import stableStringify from 'json-stable-stringify'
import { z } from 'zod'
import { SUITE_ARCHIVE_DATA_CATEGORIES } from '@teknokomo/platformo-react-contracts/archive'
import {
    CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION,
    CURRENT_METAHUB_STRUCTURE_VERSION_SEMVER,
    uuidV7Schema,
    type VersionedLocalizedContent
} from '@universo-react/types'
import { validateMarketingSnapshotTransportLayouts, validateSnapshotLayoutIdentities, type DbExecutor } from '@universo-react/utils'
import type { ApplicationConnectorPublicationLink } from '../persistence/connectorsStore'
import { findApplicationCopySource } from '../persistence/applicationsStore'
import { listApplicationConnectorPublicationLinks } from '../persistence/connectorsStore'
import {
    createApplicationReleaseBundle,
    extractInstalledReleaseVersion,
    resolveApplicationReleaseSurface,
    resolveApplicationReleaseSnapshotHash,
    validateApplicationReleaseBundleArtifacts,
    type ApplicationReleaseBundle
} from './applicationReleaseBundle'
import type { SuiteArchiveManifestDraftInput } from './suiteArchiveManifest'
import { SUITE_ARCHIVE_ZIP_LIMITS } from './suiteArchiveZip'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import {
    asRecord,
    compareIdentifiers,
    isSafeIdentifier,
    PLATFORM_CONTRACT_ABI_VERSION,
    projectSuiteArchiveRuntimeLocks as projectRuntimeLocks
} from './suiteArchiveRuntimeLocks'
import { createSuiteArchiveMetahubSnapshotFile } from './suiteArchiveMetahubSnapshotFile'
import type {
    LoadSuiteArchiveMetahubAuthoringSnapshot,
    LoadPublishedApplicationSyncContext,
    PublishedApplicationSnapshot,
    PublishedApplicationSyncContext
} from './applicationSyncContracts'
import { loadApplicationRuntimeEntities } from '../routes/sync/syncDataLoader'
import { applicationReleaseBundleSchema, type SyncableApplicationRecord } from '../routes/sync/syncTypes'
import {
    createPublicationApplicationReleaseBundle,
    resolveRuntimeApplicationReleaseBaseSnapshot,
    resolveRuntimeApplicationReleaseLineage
} from '../routes/sync/syncReleaseBundleSources'
import {
    composePublishedApplicationPublications,
    publishedApplicationCompositionLockSchema
} from '../routes/sync/syncPublicationComposition'
import { MAX_APPLICATION_PUBLICATION_SOURCES } from '../routes/sync/syncPublicationCompositionLoader'
import { buildApplicationLayoutArchiveState } from '../persistence/applicationLayoutArchiveStateStore'

export { compareIdentifiers, PLATFORM_CONTRACT_ABI_VERSION }

type LoadedCompositionLock = ReturnType<typeof publishedApplicationCompositionLockSchema.parse>

const MAX_SUITE_ARCHIVE_APPLICATIONS = 100
const MAX_SUITE_ARCHIVE_SOURCE_LINKS = 1_000
export const MAX_SUITE_ARCHIVE_SOURCE_NODES = 1_000
const MAX_SUITE_ARCHIVE_SOURCE_CONTEXT_LOADS = 10_000

const PUBLICATION_LOAD_CONCURRENCY = 4

export const EMPTY_ARCHIVE_COMPOSITION_LOCK = {
    schemaVersion: 1,
    orderPolicy: 'connector-publication-topological-order-v1',
    sources: [],
    defaultLayoutSourceLinkId: null
} satisfies SuiteArchiveManifestDraftInput['applications'][number]['sourceCompositionLock']
export const SAFE_ARCHIVE_FILENAME = 'platformo-suite-export.zip'
export const APPLICATION_ADMIN_ROLES = ['owner', 'admin'] as const
const SUITE_ARCHIVE_EXPORT_MODES = ['configuration-only', 'configuration+seed', 'configuration+selected-runtime-data'] as const
const SELECTABLE_RUNTIME_DATA_CATEGORIES = new Set<string>([
    'application-records',
    'workspace-records',
    'assets',
    'authored-content',
    'identity-and-permissions'
])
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
                        snapshotHash: z.string().regex(/^[a-f0-9]{64}$/u),
                        required: z.boolean()
                    })
                    .strict()
            )
            .max(MAX_SUITE_ARCHIVE_SOURCE_NODES)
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

export const exportRequestSchema = z
    .object({
        applicationIds: z.array(uuidV7Schema).min(1).max(MAX_SUITE_ARCHIVE_APPLICATIONS),
        mode: z.enum(SUITE_ARCHIVE_EXPORT_MODES).default('configuration-only'),
        selectedDataCategories: z.array(z.enum(SUITE_ARCHIVE_DATA_CATEGORIES)).max(SUITE_ARCHIVE_DATA_CATEGORIES.length).default([])
    })
    .strict()
    .superRefine(({ applicationIds, mode, selectedDataCategories }, context) => {
        if (new Set(applicationIds).size !== applicationIds.length) {
            context.addIssue({ code: z.ZodIssueCode.custom, path: ['applicationIds'], message: 'Application IDs must be unique' })
        }
        if (new Set(selectedDataCategories).size !== selectedDataCategories.length) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['selectedDataCategories'],
                message: 'Selected data categories must be unique'
            })
        }
        if (selectedDataCategories.includes('credentials-and-secrets')) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['selectedDataCategories'],
                message: 'Credentials and secrets cannot be exported'
            })
        }
        if (selectedDataCategories.some((category) => !SELECTABLE_RUNTIME_DATA_CATEGORIES.has(category))) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['selectedDataCategories'],
                message: 'Only runtime data categories can be selected'
            })
        }
        if (mode === 'configuration-only' && selectedDataCategories.length > 0) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['selectedDataCategories'],
                message: 'Configuration-only exports cannot select runtime data'
            })
        }
        if (mode === 'configuration+seed' && selectedDataCategories.length > 0) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['selectedDataCategories'],
                message: 'Seed exports do not accept runtime data category selections'
            })
        }
        if (mode === 'configuration+selected-runtime-data' && selectedDataCategories.length === 0) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['selectedDataCategories'],
                message: 'Selected-runtime-data exports require at least one explicit category'
            })
        }
    })

export class SuiteArchiveExportError extends Error {
    public constructor(public readonly statusCode: 409 | 413, public readonly code: string) {
        super(code)
        this.name = 'SuiteArchiveExportError'
    }
}

interface LoadedPublication {
    readonly link: ApplicationConnectorPublicationLink
    readonly syncContext: PublishedApplicationSyncContext
    readonly snapshotHash: string
    readonly sourceMetahubId: string
    readonly snapshotBytes: Uint8Array
    readonly sourceSnapshotSha256: string
}

export interface LoadedMetahubSourceNode {
    readonly sourceLock: SuiteArchiveManifestDraftInput['metahubs'][number]
    readonly publicationId: string
    readonly publicationVersionId: string
    readonly snapshotHash: string
    readonly snapshotBytes: Uint8Array
    readonly sourceSnapshotSha256: string
    readonly sourceDisplayName?: VersionedLocalizedContent<string>
}

interface LoadedPublicationGraph {
    readonly links: ApplicationConnectorPublicationLink[]
    readonly lock: LoadedCompositionLock | null
    readonly composition: ReturnType<typeof composePublishedApplicationPublications> | null
    readonly publications: LoadedPublication[]
    readonly sourceNodes: LoadedMetahubSourceNode[]
}

export interface PreparedApplication {
    readonly application: SyncableApplicationRecord
    readonly releaseFingerprint: string
    readonly releaseVersion: string
    readonly applicationKey: string
    readonly sourceKind: SuiteArchiveManifestDraftInput['applications'][number]['sourceKind']
    readonly sourceCompositionLock: SuiteArchiveManifestDraftInput['applications'][number]['sourceCompositionLock']
    readonly releaseBundle: ApplicationReleaseBundle
    readonly archiveReleaseBundle: ApplicationReleaseBundle
    readonly releaseBytes: Uint8Array
    readonly graphFingerprint: string
    readonly sourceNodes: LoadedMetahubSourceNode[]
}

interface SourceLinkBudget {
    totalLinks: number
    totalSourceContextLoads: number
}

export const failSourceGraph = (stage = 'source-graph-validation', error?: unknown): never => {
    if (process.env.MMOOMM_SUITE_EXPORT_DIAGNOSTICS === '1') {
        const caller = new Error().stack?.split('\n')[2]?.trim() ?? 'unknown'
        const errorCode =
            error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9_]{1,80}$/u.test(error.code)
                ? error.code
                : undefined
        console.error('[suite-archive-source-graph-rejected]', {
            caller,
            stage,
            ...(error instanceof Error ? { errorName: error.name } : {}),
            ...(error instanceof Error && error.stack
                ? {
                      errorFrames: error.stack
                          .split('\n')
                          .slice(1, 6)
                          .map((frame) => frame.trim().split('/home/vladimir/GigaProjects/upstream-universo-platformo-react/').join('./'))
                  }
                : {}),
            ...(errorCode ? { errorCode } : {})
        })
    }
    throw new SuiteArchiveExportError(409, 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE')
}

export const stringifyJson = (value: unknown): string => {
    const serialized = stableStringify(value)
    if (typeof serialized !== 'string') throw new Error('JSON serialization failed')
    return serialized
}

export const encodeJson = (serialized: string): Uint8Array => {
    const bytes = new TextEncoder().encode(serialized)
    if (bytes.byteLength > SUITE_ARCHIVE_ZIP_LIMITS.fileBytes) {
        throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_FILE_LIMIT_EXCEEDED')
    }
    return bytes
}

const ARCHIVE_APPLICATION_SNAPSHOT_KEYS = [
    'constants',
    'defaultLayoutId',
    'elements',
    'entities',
    'entityTypeDefinitions',
    'fixedValues',
    'layoutWidgetOverrides',
    'layoutZoneWidgets',
    'layouts',
    'optionValues',
    'scopedLayouts',
    'settings',
    'sharedComponents',
    'sharedEntityOverrides',
    'sharedFixedValues',
    'sharedOptionValues',
    'systemFields',
    'versionEnvelope'
] as const

export const projectPublicationReleaseForArchive = (bundle: ApplicationReleaseBundle): ApplicationReleaseBundle => {
    if (bundle.manifest.sourceKind !== 'publication') return bundle

    const sourceSnapshot = bundle.snapshot as unknown as Record<string, unknown>
    const projectedSnapshot: Record<string, unknown> = {}
    for (const key of ARCHIVE_APPLICATION_SNAPSHOT_KEYS) {
        if (Object.prototype.hasOwnProperty.call(sourceSnapshot, key)) projectedSnapshot[key] = sourceSnapshot[key]
    }
    if (!projectedSnapshot.entities) return failSourceGraph()

    const snapshot = projectedSnapshot as unknown as PublishedApplicationSnapshot
    const snapshotHash = resolveApplicationReleaseSnapshotHash(snapshot, null, 'publication')
    const projected = createApplicationReleaseBundle({
        applicationId: bundle.manifest.applicationId,
        applicationKey: bundle.applicationKey,
        applicationDisplayName: bundle.applicationDisplayName,
        applicationSurface: bundle.applicationSurface,
        releaseVersion: bundle.releaseVersion,
        sourceKind: 'publication',
        snapshot,
        snapshotHash,
        publicationId: bundle.manifest.publicationId,
        publicationVersionId: bundle.manifest.publicationVersionId,
        sourceCompositionLock: bundle.manifest.sourceCompositionLock,
        applicationLayoutState: bundle.applicationLayoutState,
        previousReleaseVersion: null,
        previousSchemaSnapshot: null,
        generatedAt: bundle.manifest.generatedAt,
        structureVersion: bundle.manifest.structureVersion,
        engineVersion: bundle.manifest.engineVersion
    })
    validateApplicationReleaseBundleArtifacts(projected)
    return projected
}

const fileSha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export const projectSuiteArchiveRuntimeLocks = (
    roots: readonly unknown[],
    req: Request
): {
    productArtifacts: SuiteArchiveManifestDraftInput['productArtifacts']
    packages: SuiteArchiveManifestDraftInput['packages']
} => projectRuntimeLocks(roots, req, SuiteArchiveExportError)

export const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean =>
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])

export const statusOf = (error: unknown): number | undefined => {
    if (!error || typeof error !== 'object') return undefined
    const candidate = error as { status?: unknown; statusCode?: unknown }
    if (typeof candidate.statusCode === 'number') return candidate.statusCode
    return typeof candidate.status === 'number' ? candidate.status : undefined
}

const linkFingerprint = (links: readonly ApplicationConnectorPublicationLink[]): string =>
    stringifyJson(
        links.map((link) => ({
            id: link.id,
            connectorId: link.connectorId,
            publicationId: link.publicationId,
            connectorSortOrder: link.connectorSortOrder,
            sortOrder: link.sortOrder,
            schemaOptions: link.schemaOptions,
            version: link.version,
            createdAt: link.createdAt,
            updatedAt: link.updatedAt
        }))
    )

const applicationFingerprint = (application: SyncableApplicationRecord): string =>
    stringifyJson({
        id: application.id,
        version: application.version,
        updatedAt: application.updatedAt,
        schemaName: application.schemaName,
        appStructureVersion: application.appStructureVersion,
        schemaSnapshot: application.schemaSnapshot,
        lastSyncedPublicationVersionId: application.lastSyncedPublicationVersionId,
        installedReleaseMetadata: application.installedReleaseMetadata
    })

export const releaseFingerprint = (bundle: ApplicationReleaseBundle): string =>
    stringifyJson({
        applicationId: bundle.manifest.applicationId,
        applicationKey: bundle.applicationKey,
        releaseVersion: bundle.releaseVersion,
        sourceKind: bundle.manifest.sourceKind,
        snapshotHash: bundle.manifest.snapshotHash,
        sourceCompositionLock: bundle.manifest.sourceCompositionLock,
        applicationLayoutState: bundle.applicationLayoutState ?? null
    })

export const publicationGraphFingerprint = (graph: LoadedPublicationGraph): string =>
    stringifyJson({
        links: linkFingerprint(graph.links),
        lock: graph.lock,
        publications: graph.publications.map(({ link, syncContext, snapshotHash, sourceMetahubId, sourceSnapshotSha256 }) => ({
            linkId: link.id,
            publicationId: link.publicationId,
            publicationVersionId: syncContext.publicationVersionId,
            snapshotHash,
            sourceMetahubId,
            sourceSnapshotSha256
        })),
        sourceNodes: graph.sourceNodes.map(
            ({ sourceLock, publicationId, publicationVersionId, snapshotHash, sourceSnapshotSha256, sourceDisplayName }) => ({
                sourceLock,
                publicationId,
                publicationVersionId,
                snapshotHash,
                sourceSnapshotSha256,
                sourceDisplayName
            })
        )
    })

export const loadPublicationGraph = async (
    executor: DbExecutor,
    applicationId: string,
    userId: string,
    loadPublishedApplicationSyncContext: LoadPublishedApplicationSyncContext,
    sourceLinkBudget: SourceLinkBudget,
    loadSuiteArchiveMetahubAuthoringSnapshot?: LoadSuiteArchiveMetahubAuthoringSnapshot,
    productRuntimeAdapterRegistry?: ProductRuntimeAdapterRegistry
): Promise<LoadedPublicationGraph> => {
    const links = await listApplicationConnectorPublicationLinks(executor, applicationId)
    if (links.length === 0) return { links, lock: null, composition: null, publications: [], sourceNodes: [] }
    if (links.length > MAX_APPLICATION_PUBLICATION_SOURCES) {
        throw new SuiteArchiveExportError(413, 'APPLICATION_PUBLICATION_SOURCE_LIMIT_EXCEEDED')
    }
    sourceLinkBudget.totalLinks += links.length
    if (sourceLinkBudget.totalLinks > MAX_SUITE_ARCHIVE_SOURCE_LINKS) {
        throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SOURCE_LINK_LIMIT_EXCEEDED')
    }
    sourceLinkBudget.totalSourceContextLoads += links.length
    if (sourceLinkBudget.totalSourceContextLoads > MAX_SUITE_ARCHIVE_SOURCE_CONTEXT_LOADS) {
        throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SOURCE_GRAPH_LIMIT_EXCEEDED')
    }

    const loaded: Array<{ link: ApplicationConnectorPublicationLink; syncContext: PublishedApplicationSyncContext }> = []
    for (let offset = 0; offset < links.length; offset += PUBLICATION_LOAD_CONCURRENCY) {
        const chunk = links.slice(offset, offset + PUBLICATION_LOAD_CONCURRENCY)
        let resolved: Array<{ link: ApplicationConnectorPublicationLink; syncContext: PublishedApplicationSyncContext | null }>
        try {
            resolved = await Promise.all(
                chunk.map(async (link) => {
                    const requestedVersionId =
                        link.activePublicationVersionId === undefined ? undefined : link.activePublicationVersionId || null
                    if (requestedVersionId === null) return { link, syncContext: null }
                    const syncContext = await loadPublishedApplicationSyncContext(executor, link.publicationId, requestedVersionId, userId)
                    if (
                        syncContext &&
                        (syncContext.publicationId !== link.publicationId ||
                            (requestedVersionId !== undefined && syncContext.publicationVersionId !== requestedVersionId))
                    ) {
                        return { link, syncContext: null }
                    }
                    return { link, syncContext }
                })
            )
        } catch (error) {
            return failSourceGraph('published-source-context-load', error)
        }
        if (resolved.some(({ syncContext }) => !syncContext)) failSourceGraph()
        loaded.push(...(resolved as Array<{ link: ApplicationConnectorPublicationLink; syncContext: PublishedApplicationSyncContext }>))
    }

    let composition: ReturnType<typeof composePublishedApplicationPublications>
    try {
        composition = composePublishedApplicationPublications(
            loaded.map(({ link, syncContext }) => ({
                connectorId: link.connectorId,
                connectorSortOrder: link.connectorSortOrder,
                connectorPublicationLinkId: link.id,
                publicationSortOrder: link.sortOrder,
                // Keep sourceGraph for exact source validation; the composition layer excludes this metadata from the output snapshot.
                syncContext
            }))
        )
    } catch (error) {
        return failSourceGraph('published-source-composition', error)
    }

    const parsedLock = publishedApplicationCompositionLockSchema.safeParse(composition.sourceLock)
    if (!parsedLock.success) return failSourceGraph()
    const lock = parsedLock.data
    if (lock.sources.length !== loaded.length) return failSourceGraph()

    const publications: LoadedPublication[] = loaded.map(({ link, syncContext }) => {
        const lockSource = lock.sources.find((source) => source.linkId === link.id)
        const rawSnapshot = asRecord(syncContext.publicationSnapshot)
        const runtimeSnapshot = asRecord(syncContext.snapshot)
        const sourceMetahubId = rawSnapshot?.metahubId
        if (
            !lockSource ||
            !rawSnapshot ||
            !runtimeSnapshot ||
            typeof sourceMetahubId !== 'string' ||
            !isSafeIdentifier(sourceMetahubId) ||
            runtimeSnapshot.metahubId !== sourceMetahubId ||
            syncContext.publicationId !== link.publicationId ||
            lockSource.connectorId !== link.connectorId ||
            lockSource.publicationId !== link.publicationId ||
            lockSource.connectorSortOrder !== link.connectorSortOrder ||
            lockSource.publicationSortOrder !== link.sortOrder ||
            lockSource.publicationVersionId !== syncContext.publicationVersionId
        ) {
            return failSourceGraph()
        }

        let snapshotHash: string
        let snapshotBytes: Uint8Array
        try {
            resolveApplicationReleaseSnapshotHash(syncContext.snapshot, syncContext.snapshotHash, 'publication')
            snapshotHash = resolveApplicationReleaseSnapshotHash(
                syncContext.publicationSnapshot as PublishedApplicationSnapshot,
                null,
                'publication'
            )
            snapshotBytes = encodeJson(stringifyJson(syncContext.publicationSnapshot))
        } catch (error) {
            if (error instanceof SuiteArchiveExportError) throw error
            return failSourceGraph('published-source-snapshot-integrity', error)
        }
        if (lockSource.snapshotHash !== snapshotHash) return failSourceGraph()

        return {
            link,
            syncContext,
            snapshotHash,
            sourceMetahubId,
            snapshotBytes,
            sourceSnapshotSha256: fileSha256(snapshotBytes)
        }
    })

    const contextByExactVersion = new Map<string, PublishedApplicationSyncContext>()
    const sourceDisplayNameByExactVersion = new Map<string, VersionedLocalizedContent<string>>()
    for (const { syncContext } of loaded) {
        contextByExactVersion.set(`${syncContext.publicationId}\u0000${syncContext.publicationVersionId}`, syncContext)
    }
    for (const publication of publications) {
        if (publication.link.metahubName) {
            sourceDisplayNameByExactVersion.set(
                `${publication.syncContext.publicationId}\u0000${publication.syncContext.publicationVersionId}`,
                publication.link.metahubName
            )
        }
    }
    const sourceNodeById = new Map<string, LoadedMetahubSourceNode>()
    const sourceTraversalState = new Map<string, 'visiting' | 'complete'>()

    const loadExactContext = async (publicationId: string, publicationVersionId: string): Promise<PublishedApplicationSyncContext> => {
        const key = `${publicationId}\u0000${publicationVersionId}`
        const cached = contextByExactVersion.get(key)
        if (cached) return cached
        sourceLinkBudget.totalSourceContextLoads += 1
        if (sourceLinkBudget.totalSourceContextLoads > MAX_SUITE_ARCHIVE_SOURCE_CONTEXT_LOADS) {
            throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SOURCE_GRAPH_LIMIT_EXCEEDED')
        }
        let context: PublishedApplicationSyncContext | null
        try {
            context = await loadPublishedApplicationSyncContext(executor, publicationId, publicationVersionId, userId)
        } catch (error) {
            return failSourceGraph('exact-dependency-context-load', error)
        }
        if (!context || context.publicationId !== publicationId || context.publicationVersionId !== publicationVersionId) {
            return failSourceGraph()
        }
        contextByExactVersion.set(key, context)
        return context
    }

    const loadSourceNode = async (syncContext: PublishedApplicationSyncContext): Promise<LoadedMetahubSourceNode> => {
        const rawSnapshot = asRecord(syncContext.publicationSnapshot)
        const runtimeSnapshot = asRecord(syncContext.snapshot)
        const sourceMetahubId = rawSnapshot?.metahubId
        const sourceGraph = metahubPublicationSourceGraphSchema.safeParse(rawSnapshot?.sourceGraph)
        const sourceDisplayName = sourceDisplayNameByExactVersion.get(
            `${syncContext.publicationId}\u0000${syncContext.publicationVersionId}`
        )
        if (
            !rawSnapshot ||
            !runtimeSnapshot ||
            typeof sourceMetahubId !== 'string' ||
            !isSafeIdentifier(sourceMetahubId) ||
            runtimeSnapshot.metahubId !== sourceMetahubId ||
            !sourceGraph.success ||
            sourceGraph.data.sourceId !== sourceMetahubId ||
            syncContext.publicationId.length === 0 ||
            syncContext.publicationVersionId.length === 0
        ) {
            return failSourceGraph()
        }

        let snapshotHash: string
        let snapshotBytes: Uint8Array
        try {
            // The archive source lock binds the immutable publication payload. The
            // application composition lock separately records the runtime-projected hash.
            snapshotHash = resolveApplicationReleaseSnapshotHash(
                syncContext.publicationSnapshot as PublishedApplicationSnapshot,
                null,
                'publication'
            )
            const archiveAdapters =
                productRuntimeAdapterRegistry
                    ?.list()
                    .filter(({ manifest }) =>
                        manifest.suiteArchiveSources?.some(({ namespace }) => namespace === sourceGraph.data.namespace)
                    ) ?? []
            if (archiveAdapters.length > 1) {
                throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_PRODUCT_AUTHORING_SNAPSHOT_UNAVAILABLE')
            }
            const archiveAdapter = archiveAdapters[0]
            if (archiveAdapter) {
                if (!loadSuiteArchiveMetahubAuthoringSnapshot || !archiveAdapter.prepareSuiteArchiveMetahubSnapshot) {
                    throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_PRODUCT_AUTHORING_SNAPSHOT_UNAVAILABLE')
                }
                const authoringProjects = await loadSuiteArchiveMetahubAuthoringSnapshot(executor, sourceMetahubId, userId)
                const authoringProjectRecord = asRecord(authoringProjects)
                if (
                    !authoringProjectRecord ||
                    !Array.isArray(authoringProjectRecord.projects) ||
                    authoringProjectRecord.projects.length === 0
                ) {
                    throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_PRODUCT_AUTHORING_SNAPSHOT_UNAVAILABLE')
                }
                const restoreCandidate = { ...rawSnapshot, playcanvasProjects: authoringProjectRecord }
                let preparation
                try {
                    preparation = archiveAdapter.prepareSuiteArchiveMetahubSnapshot(restoreCandidate)
                } catch (error) {
                    if (process.env.MMOOMM_SUITE_EXPORT_DIAGNOSTICS === '1') {
                        const diagnosticCode =
                            error instanceof Error
                                ? /^(MMOOMM [A-Za-z -]{1,100})(?::|$)/u.exec(error.message)?.[1] ?? 'UNCLASSIFIED_ADAPTER_ERROR'
                                : 'NON_ERROR_ADAPTER_REJECTION'
                        console.error('[suite-archive-product-authoring-rejected]', { diagnosticCode })
                    }
                    throw error
                }
                const restoreSnapshot = asRecord(preparation?.snapshot)
                if (
                    !restoreSnapshot ||
                    restoreSnapshot.metahubId !== sourceMetahubId ||
                    stringifyJson(restoreSnapshot.sourceGraph) !== stringifyJson(rawSnapshot.sourceGraph)
                ) {
                    throw new SuiteArchiveExportError(409, 'SUITE_ARCHIVE_PRODUCT_AUTHORING_SNAPSHOT_UNAVAILABLE')
                }
                snapshotBytes = encodeJson(stringifyJson(createSuiteArchiveMetahubSnapshotFile(rawSnapshot, restoreSnapshot)))
            } else {
                snapshotBytes = encodeJson(stringifyJson(syncContext.publicationSnapshot))
            }
        } catch (error) {
            if (error instanceof SuiteArchiveExportError) throw error
            return failSourceGraph('restore-capable-metahub-snapshot-preparation', error)
        }

        const sourceLock: SuiteArchiveManifestDraftInput['metahubs'][number] = {
            sourceId: sourceGraph.data.sourceId,
            namespace: sourceGraph.data.namespace,
            owner: sourceGraph.data.owner,
            sourceMetahubId,
            publicationId: syncContext.publicationId,
            publicationVersionId: syncContext.publicationVersionId,
            snapshotHash,
            dependencies: sourceGraph.data.dependencies
        }
        const candidate: LoadedMetahubSourceNode = {
            sourceLock,
            publicationId: syncContext.publicationId,
            publicationVersionId: syncContext.publicationVersionId,
            snapshotHash,
            snapshotBytes,
            sourceSnapshotSha256: fileSha256(snapshotBytes),
            ...(sourceDisplayName ? { sourceDisplayName } : {})
        }

        const traversalState = sourceTraversalState.get(sourceLock.sourceId)
        if (traversalState === 'visiting') return failSourceGraph()
        const previous = sourceNodeById.get(sourceLock.sourceId)
        if (previous) {
            if (
                stringifyJson(previous.sourceLock) !== stringifyJson(candidate.sourceLock) ||
                previous.publicationId !== candidate.publicationId ||
                previous.publicationVersionId !== candidate.publicationVersionId ||
                previous.snapshotHash !== candidate.snapshotHash ||
                !bytesEqual(previous.snapshotBytes, candidate.snapshotBytes)
            ) {
                return failSourceGraph()
            }
            return previous
        }
        if (sourceNodeById.size >= MAX_SUITE_ARCHIVE_SOURCE_NODES) {
            throw new SuiteArchiveExportError(413, 'SUITE_ARCHIVE_SOURCE_GRAPH_LIMIT_EXCEEDED')
        }

        sourceNodeById.set(sourceLock.sourceId, candidate)
        sourceTraversalState.set(sourceLock.sourceId, 'visiting')
        for (const dependency of sourceLock.dependencies) {
            const dependencyContext = await loadExactContext(dependency.publicationId, dependency.publicationVersionId)
            const loadedDependency = await loadSourceNode(dependencyContext)
            if (
                loadedDependency.sourceLock.sourceId !== dependency.sourceId ||
                loadedDependency.sourceLock.namespace !== dependency.namespace ||
                loadedDependency.sourceLock.sourceMetahubId !== dependency.sourceMetahubId ||
                loadedDependency.sourceLock.publicationId !== dependency.publicationId ||
                loadedDependency.sourceLock.publicationVersionId !== dependency.publicationVersionId ||
                loadedDependency.sourceLock.snapshotHash !== dependency.snapshotHash
            ) {
                return failSourceGraph()
            }
        }
        sourceTraversalState.set(sourceLock.sourceId, 'complete')
        return candidate
    }

    for (const publication of publications) await loadSourceNode(publication.syncContext)

    return {
        links,
        lock,
        composition,
        publications,
        sourceNodes: [...sourceNodeById.values()].sort((left, right) =>
            compareIdentifiers(left.sourceLock.sourceId, right.sourceLock.sourceId)
        )
    }
}

export const buildReleaseBundle = async (
    executor: DbExecutor,
    application: SyncableApplicationRecord,
    graph: LoadedPublicationGraph
): Promise<ApplicationReleaseBundle> => {
    try {
        let bundle: ApplicationReleaseBundle
        if (graph.composition && graph.lock) {
            bundle = createPublicationApplicationReleaseBundle({
                application,
                syncContext: {
                    publicationId: graph.lock.sources[0]!.publicationId,
                    publicationVersionId: graph.lock.sources[0]!.publicationVersionId,
                    snapshotHash: resolveApplicationReleaseSnapshotHash(graph.composition.snapshot, null, 'publication'),
                    snapshot: graph.composition.snapshot,
                    sourceCompositionLock: graph.lock
                }
            })
        } else {
            if (!application.schemaName) return failSourceGraph()
            const entities = await loadApplicationRuntimeEntities(executor, application.schemaName)
            if (entities.length === 0) return failSourceGraph()
            const snapshot: PublishedApplicationSnapshot = {
                versionEnvelope: {
                    structureVersion: CURRENT_METAHUB_STRUCTURE_VERSION_SEMVER,
                    templateVersion: extractInstalledReleaseVersion(application.installedReleaseMetadata),
                    snapshotFormatVersion: CURRENT_METAHUB_SNAPSHOT_FORMAT_VERSION
                },
                entities: Object.fromEntries(entities.map((entity) => [entity.id, entity]))
            }
            validateMarketingSnapshotTransportLayouts(snapshot)
            validateSnapshotLayoutIdentities(snapshot)
            const snapshotHash = resolveApplicationReleaseSnapshotHash(snapshot)
            const releaseLineage = resolveRuntimeApplicationReleaseLineage(application, snapshotHash)
            const previousSchemaSelection = resolveRuntimeApplicationReleaseBaseSnapshot({
                application,
                releaseLineage,
                snapshotHash
            })
            if (releaseLineage.previousReleaseVersion && !previousSchemaSelection.snapshot) return failSourceGraph()
            bundle = createApplicationReleaseBundle({
                applicationId: application.id,
                applicationKey: application.id,
                releaseVersion: releaseLineage.releaseVersion,
                sourceKind: 'application',
                snapshot,
                snapshotHash,
                previousReleaseVersion: releaseLineage.previousReleaseVersion,
                previousSchemaSnapshot: previousSchemaSelection.snapshot
            })
        }

        if (application.schemaName) {
            const applicationLayoutState = await buildApplicationLayoutArchiveState(executor, application.schemaName)
            bundle = {
                ...bundle,
                applicationSurface: resolveApplicationReleaseSurface(applicationLayoutState),
                ...(applicationLayoutState ? { applicationLayoutState } : {})
            }
        } else {
            bundle = { ...bundle, applicationSurface: 'configuration' }
        }

        bundle = { ...bundle, applicationDisplayName: application.name }
        const parsedBundle = applicationReleaseBundleSchema.safeParse(bundle)
        if (!parsedBundle.success) return failSourceGraph()
        const validatedBundle = bundle
        validateApplicationReleaseBundleArtifacts(validatedBundle)
        if (!isSafeIdentifier(validatedBundle.applicationKey) || !isSafeIdentifier(validatedBundle.releaseVersion)) return failSourceGraph()
        const expectedCompositionHash = graph.composition
            ? resolveApplicationReleaseSnapshotHash(graph.composition.snapshot, null, 'publication')
            : null
        if (
            validatedBundle.manifest.applicationId !== application.id ||
            (graph.lock
                ? validatedBundle.manifest.sourceKind !== 'publication' ||
                  stringifyJson(validatedBundle.manifest.sourceCompositionLock) !== stringifyJson(graph.lock) ||
                  validatedBundle.manifest.snapshotHash !== expectedCompositionHash ||
                  validatedBundle.manifest.publicationId !== graph.lock.sources[0]?.publicationId ||
                  validatedBundle.manifest.publicationVersionId !== graph.lock.sources[0]?.publicationVersionId
                : validatedBundle.manifest.sourceKind !== 'application' || validatedBundle.manifest.sourceCompositionLock !== null)
        ) {
            return failSourceGraph()
        }
        return validatedBundle
    } catch (error) {
        if (error instanceof SuiteArchiveExportError) throw error
        return failSourceGraph()
    }
}

export const buildArchiveSourceCompositionLock = (
    graph: LoadedPublicationGraph
): SuiteArchiveManifestDraftInput['applications'][number]['sourceCompositionLock'] => {
    if (!graph.lock || graph.publications.length === 0 || graph.sourceNodes.length === 0) return failSourceGraph()

    const sourceNodeById = new Map(graph.sourceNodes.map((node) => [node.sourceLock.sourceId, node]))
    const directSourceById = new Map<string, LoadedPublication>()
    for (const publication of graph.publications) {
        const sourceNode = sourceNodeById.get(publication.sourceMetahubId)
        const simpleSource = graph.lock.sources.find((source) => source.linkId === publication.link.id)
        if (
            !sourceNode ||
            !simpleSource ||
            sourceNode.sourceLock.publicationId !== publication.link.publicationId ||
            sourceNode.sourceLock.publicationVersionId !== publication.syncContext.publicationVersionId ||
            simpleSource.publicationId !== publication.link.publicationId ||
            simpleSource.publicationVersionId !== publication.syncContext.publicationVersionId ||
            simpleSource.snapshotHash !== publication.snapshotHash ||
            directSourceById.has(publication.sourceMetahubId)
        ) {
            return failSourceGraph()
        }
        directSourceById.set(publication.sourceMetahubId, publication)
    }

    const sources: SuiteArchiveManifestDraftInput['applications'][number]['sourceCompositionLock']['sources'][number][] =
        graph.sourceNodes.map(({ sourceLock }) => {
            const direct = directSourceById.get(sourceLock.sourceId)
            return {
                ...sourceLock,
                origin: direct
                    ? {
                          kind: 'connector' as const,
                          connectorId: direct.link.connectorId,
                          linkId: direct.link.id,
                          connectorSortOrder: direct.link.connectorSortOrder,
                          publicationSortOrder: direct.link.sortOrder
                      }
                    : { kind: 'dependency' as const },
                accessState: 'available' as const,
                updatePolicy: 'pinned' as const
            }
        })
    const sourceById = new Map(sources.map((source) => [source.sourceId, source]))
    const pendingDependencyCount = new Map(sources.map((source) => [source.sourceId, source.dependencies.length]))
    const dependentsBySourceId = new Map<string, string[]>()
    for (const source of sources) {
        for (const dependency of source.dependencies) {
            if (!sourceById.has(dependency.sourceId)) return failSourceGraph()
            const dependents = dependentsBySourceId.get(dependency.sourceId) ?? []
            dependents.push(source.sourceId)
            dependentsBySourceId.set(dependency.sourceId, dependents)
        }
    }
    const compareSources = (left: (typeof sources)[number], right: (typeof sources)[number]): number => {
        if (left.origin.kind === 'connector' && right.origin.kind !== 'connector') return -1
        if (left.origin.kind !== 'connector' && right.origin.kind === 'connector') return 1
        if (left.origin.kind === 'connector' && right.origin.kind === 'connector') {
            return (
                left.origin.connectorSortOrder - right.origin.connectorSortOrder ||
                compareIdentifiers(left.origin.connectorId, right.origin.connectorId) ||
                left.origin.publicationSortOrder - right.origin.publicationSortOrder ||
                compareIdentifiers(left.origin.linkId, right.origin.linkId)
            )
        }
        return compareIdentifiers(left.namespace, right.namespace) || compareIdentifiers(left.sourceId, right.sourceId)
    }
    const ready = sources.filter((source) => pendingDependencyCount.get(source.sourceId) === 0).sort(compareSources)
    const orderedSources: typeof sources = []
    while (ready.length > 0) {
        const source = ready.shift()
        if (!source) continue
        orderedSources.push(source)
        for (const dependentId of dependentsBySourceId.get(source.sourceId) ?? []) {
            const remaining = (pendingDependencyCount.get(dependentId) ?? 0) - 1
            pendingDependencyCount.set(dependentId, remaining)
            if (remaining === 0) {
                const dependent = sourceById.get(dependentId)
                if (dependent) {
                    ready.push(dependent)
                    ready.sort(compareSources)
                }
            }
        }
    }
    if (orderedSources.length !== sources.length) return failSourceGraph()

    return {
        schemaVersion: 1,
        orderPolicy: 'connector-publication-topological-order-v1',
        sources: orderedSources,
        defaultLayoutSourceLinkId: graph.lock.defaultLayoutSourceLinkId
    }
}

export const createDataCategoryStates = (
    applicationCount: number,
    metahubCount: number
): SuiteArchiveManifestDraftInput['dataCategories'] => [
    { category: 'metahub-publications', state: metahubCount === 0 ? 'present-empty' : 'present', itemCount: metahubCount },
    { category: 'applications', state: 'present', itemCount: applicationCount },
    { category: 'application-records', state: 'not-selected', itemCount: 0 },
    { category: 'workspace-records', state: 'not-selected', itemCount: 0 },
    { category: 'assets', state: 'not-selected', itemCount: 0 },
    { category: 'authored-content', state: 'not-selected', itemCount: 0 },
    { category: 'identity-and-permissions', state: 'not-selected', itemCount: 0 },
    { category: 'credentials-and-secrets', state: 'not-exported', itemCount: 0 }
]

export const ensureCurrentGraph = async (
    executor: DbExecutor,
    userId: string,
    loadPublishedApplicationSyncContext: LoadPublishedApplicationSyncContext,
    prepared: PreparedApplication,
    sourceLinkBudget: SourceLinkBudget,
    loadSuiteArchiveMetahubAuthoringSnapshot?: LoadSuiteArchiveMetahubAuthoringSnapshot,
    productRuntimeAdapterRegistry?: ProductRuntimeAdapterRegistry
): Promise<void> => {
    const failRevalidation = (_stage: string): never => {
        return failSourceGraph()
    }

    const currentApplication = await findApplicationCopySource(executor, prepared.application.id)
    if (!currentApplication || applicationFingerprint(currentApplication) !== applicationFingerprint(prepared.application))
        failRevalidation('application-before-graph')

    const currentGraph = await loadPublicationGraph(
        executor,
        prepared.application.id,
        userId,
        loadPublishedApplicationSyncContext,
        sourceLinkBudget,
        loadSuiteArchiveMetahubAuthoringSnapshot,
        productRuntimeAdapterRegistry
    )
    if (publicationGraphFingerprint(currentGraph) !== prepared.graphFingerprint) failRevalidation('graph-fingerprint')

    const latestApplication = await findApplicationCopySource(executor, prepared.application.id)
    if (!latestApplication) return failRevalidation('application-after-graph-missing')
    if (applicationFingerprint(latestApplication) !== applicationFingerprint(prepared.application))
        return failRevalidation('application-after-graph')

    const currentBundle = await buildReleaseBundle(executor, latestApplication, currentGraph)
    if (releaseFingerprint(currentBundle) !== prepared.releaseFingerprint) failRevalidation('release-fingerprint')
}
