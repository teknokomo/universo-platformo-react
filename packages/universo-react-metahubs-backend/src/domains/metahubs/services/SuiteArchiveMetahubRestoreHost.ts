import type { Request } from 'express'
import { z } from 'zod'
import stableStringify from 'json-stable-stringify'
import { applyRlsContext } from '@universo-react/auth-backend'
import { buildSnapshotEnvelope, computeSnapshotHash, generateUuidV7, getRequestDbExecutor, isValidUuid } from '@universo-react/utils'
import { buildLocalizedContent } from '@universo-react/utils/vlc'
import { NonBlankLocalizedStringSchema, uuidV7Schema, type VersionedLocalizedContent } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import type { MetahubSnapshotTransportEnvelope } from '@universo-react/types'
import { createMetahubSourceDependency, insertMetahubSourceDependencyAudit, listMetahubSourceDependencies } from '../../../persistence'
import { createMetahubsController } from '../controllers/metahubsController'
import type { PlayCanvasRuntimeManifestMetadataNormalizer } from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import { metahubPublicationSourceSnapshotSchema } from '../../publications/services/metahubPublicationSourceSnapshot'
import type { SnapshotRestoreIdMaps } from './SnapshotRestoreService'

const SOURCE_HASH_SCHEMA = z.string().regex(/^[a-f0-9]{64}$/u)
const uuidIdMapSchema = z.record(uuidV7Schema, uuidV7Schema).superRefine((mapping, context) => {
    if (new Set(Object.values(mapping)).size !== Object.keys(mapping).length) {
        context.addIssue({ code: 'custom', message: 'Restore identifier mapping must be one-to-one' })
    }
})
const checksumMapSchema = z.record(SOURCE_HASH_SCHEMA, SOURCE_HASH_SCHEMA)
const restoreMappingsSchema = z
    .object({
        entityIds: uuidIdMapSchema,
        playCanvasProjectIds: uuidIdMapSchema,
        playCanvasSceneIds: uuidIdMapSchema,
        runtimeManifestChecksums: checksumMapSchema
    })
    .strict()
const SOURCE_NAMESPACE_SCHEMA = z
    .string()
    .min(1)
    .max(96)
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u)
const sourceDependencySchema = z
    .object({
        sourceId: uuidV7Schema,
        namespace: SOURCE_NAMESPACE_SCHEMA,
        sourceMetahubId: uuidV7Schema,
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        snapshotHash: SOURCE_HASH_SCHEMA,
        required: z.boolean()
    })
    .strict()
const sourceOwnerSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user'), id: z.string().uuid() }).strict(),
    z.object({ kind: z.literal('workspace'), id: uuidV7Schema }).strict(),
    z.object({ kind: z.literal('organization'), id: uuidV7Schema }).strict(),
    z.object({ kind: z.literal('platform'), id: uuidV7Schema }).strict()
])
const sourceLockSchema = z
    .object({
        sourceId: uuidV7Schema,
        namespace: SOURCE_NAMESPACE_SCHEMA,
        owner: sourceOwnerSchema,
        sourceMetahubId: uuidV7Schema,
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        snapshotHash: SOURCE_HASH_SCHEMA,
        dependencies: z.array(sourceDependencySchema).max(1_000)
    })
    .passthrough()
const restoreJournalEntrySchema = z.discriminatedUnion('state', [
    z
        .object({
            sourceId: uuidV7Schema,
            sourcePublicationId: uuidV7Schema,
            sourcePublicationVersionId: uuidV7Schema,
            targetMetahubId: uuidV7Schema,
            state: z.literal('started')
        })
        .strict(),
    z
        .object({
            sourceId: uuidV7Schema,
            sourcePublicationId: uuidV7Schema,
            sourcePublicationVersionId: uuidV7Schema,
            targetMetahubId: uuidV7Schema,
            state: z.literal('complete'),
            target: z
                .object({
                    metahubId: uuidV7Schema,
                    publicationId: uuidV7Schema,
                    publicationVersionId: uuidV7Schema,
                    snapshotHash: SOURCE_HASH_SCHEMA,
                    restoreMappings: restoreMappingsSchema
                })
                .strict()
        })
        .strict()
        .refine((entry) => entry.target.metahubId === entry.targetMetahubId)
])

export interface SuiteArchiveMetahubSnapshotInput {
    readonly sourceLock: Readonly<Record<string, unknown>>
    readonly snapshot: Readonly<Record<string, unknown>>
    readonly restoreSnapshot?: Readonly<Record<string, unknown>>
    readonly sourceDisplayName?: VersionedLocalizedContent<string>
}

export interface SuiteArchiveMetahubSourceTarget {
    readonly metahubId: string
    readonly publicationId: string
    readonly publicationVersionId: string
    readonly snapshotHash: string
    readonly restoreMappings: SnapshotRestoreIdMaps
}

export interface SuiteArchiveMetahubRestoreIdMap {
    readonly metahubIds: Readonly<Record<string, string>>
    readonly publicationIds: Readonly<Record<string, string>>
    readonly publicationVersionIds: Readonly<Record<string, string>>
    readonly sources: Readonly<Record<string, SuiteArchiveMetahubSourceTarget>>
}

export type SuiteArchiveMetahubRestoreJournalEntry =
    | {
          readonly sourceId: string
          readonly sourcePublicationId: string
          readonly sourcePublicationVersionId: string
          readonly targetMetahubId: string
          readonly state: 'started'
      }
    | {
          readonly sourceId: string
          readonly sourcePublicationId: string
          readonly sourcePublicationVersionId: string
          readonly targetMetahubId: string
          readonly state: 'complete'
          readonly target: SuiteArchiveMetahubSourceTarget
      }

export interface SuiteArchiveMetahubRestoreResult {
    readonly idMap: SuiteArchiveMetahubRestoreIdMap
    readonly publisherAuthenticity: 'unverified'
    rollback(): Promise<void>
}

interface ValidatedNode extends SuiteArchiveMetahubSnapshotInput {
    readonly sourceLock: z.infer<typeof sourceLockSchema>
    readonly snapshot: Record<string, unknown>
    readonly restoreSnapshot?: Record<string, unknown>
}

interface PersistedPublicationSnapshot {
    readonly metahubId: string
    readonly publicationId: string
    readonly publicationVersionId: string
    readonly snapshotJson: unknown
    readonly snapshotHash: string
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const stableJson = (value: unknown): string => stableStringify(value) ?? ''

const safeDiagnosticCode = (value: unknown): string | null => {
    const record = asRecord(value)
    const candidate = typeof record?.code === 'string' ? record.code : value instanceof Error ? value.message : null
    return candidate && (/^[A-Z][A-Z0-9_.:-]{2,120}$/u.test(candidate) || /^\d{5}$/u.test(candidate)) ? candidate : null
}

const recordKeys = (value: unknown): string[] | null => {
    const record = asRecord(value)
    return record ? Object.keys(record).sort() : null
}

const arrayIds = (value: unknown): string[] | null => {
    if (!Array.isArray(value)) return value === undefined ? [] : null
    const ids: string[] = []
    for (const item of value) {
        const record = asRecord(item)
        if (typeof record?.id !== 'string') return null
        ids.push(record.id)
    }
    return [...new Set(ids)].sort()
}

const assertRestoreMappingsMatchNode = (node: ValidatedNode, rawMappings: unknown): SnapshotRestoreIdMaps => {
    const mappings = restoreMappingsSchema.parse(rawMappings)
    const snapshot = asRecord(node.restoreSnapshot ?? node.snapshot)
    if (!snapshot) throw new Error('METAHUB_ARCHIVE_RESTORE_SNAPSHOT_INVALID')
    const playCanvasProjects = asRecord(snapshot.playcanvasProjects)
    const publicationRuntimeManifests = asRecord(node.snapshot)?.playcanvasRuntimeManifests
    const restoreRuntimeManifests = playCanvasProjects?.runtimeManifests
    if (restoreRuntimeManifests !== undefined && !Array.isArray(restoreRuntimeManifests)) {
        throw new Error('METAHUB_ARCHIVE_RESTORE_SNAPSHOT_INVALID')
    }
    if (publicationRuntimeManifests !== undefined && !Array.isArray(publicationRuntimeManifests)) {
        throw new Error('METAHUB_ARCHIVE_PUBLICATION_SNAPSHOT_INVALID')
    }
    const runtimeManifestChecksums = [
        ...(Array.isArray(restoreRuntimeManifests) ? restoreRuntimeManifests : []),
        ...(Array.isArray(publicationRuntimeManifests) ? publicationRuntimeManifests : [])
    ].map((manifest) => {
        const checksum = asRecord(manifest)?.checksum
        if (typeof checksum !== 'string' || !SOURCE_HASH_SCHEMA.safeParse(checksum).success) {
            throw new Error('METAHUB_ARCHIVE_RUNTIME_MANIFEST_CHECKSUM_INVALID')
        }
        return checksum
    })
    const expected = {
        entityIds: recordKeys(snapshot.entities),
        playCanvasProjectIds: arrayIds(playCanvasProjects?.projects),
        playCanvasSceneIds: arrayIds(playCanvasProjects?.scenes),
        runtimeManifestChecksums: [...new Set(runtimeManifestChecksums)].sort()
    }
    if (
        !expected.entityIds ||
        !expected.playCanvasProjectIds ||
        !expected.playCanvasSceneIds ||
        !expected.runtimeManifestChecksums ||
        Object.keys(mappings.entityIds).sort().join('\u0000') !== expected.entityIds.join('\u0000') ||
        Object.keys(mappings.playCanvasProjectIds).sort().join('\u0000') !== expected.playCanvasProjectIds.join('\u0000') ||
        Object.keys(mappings.playCanvasSceneIds).sort().join('\u0000') !== expected.playCanvasSceneIds.join('\u0000') ||
        Object.keys(mappings.runtimeManifestChecksums).sort().join('\u0000') !== expected.runtimeManifestChecksums.join('\u0000')
    ) {
        throw new Error('METAHUB_ARCHIVE_RESTORE_MAPPING_INCOMPLETE')
    }
    return mappings
}

const sourceRuntimeManifestIdentities = (node: ValidatedNode): Array<{ projectId: string; sceneId: string | null; checksum: string }> => {
    const raw = asRecord(node.snapshot)?.playcanvasRuntimeManifests
    if (raw === undefined) return []
    if (!Array.isArray(raw)) throw new Error('METAHUB_ARCHIVE_PUBLICATION_SNAPSHOT_INVALID')
    return raw.map((value) => {
        const manifest = asRecord(value)
        const projectId = manifest?.projectId
        const sceneId = manifest?.sceneId
        const checksum = manifest?.checksum
        if (
            !manifest ||
            typeof projectId !== 'string' ||
            !uuidV7Schema.safeParse(projectId).success ||
            (sceneId !== null && sceneId !== undefined && (typeof sceneId !== 'string' || !uuidV7Schema.safeParse(sceneId).success)) ||
            typeof checksum !== 'string' ||
            !SOURCE_HASH_SCHEMA.safeParse(checksum).success
        ) {
            throw new Error('METAHUB_ARCHIVE_PUBLICATION_RUNTIME_MANIFEST_INVALID')
        }
        return {
            projectId,
            sceneId: typeof sceneId === 'string' ? sceneId : null,
            checksum
        }
    })
}

const resolveBearerAccessToken = (req: Request): string | null => {
    const headerValue = req.headers.authorization ?? req.headers.Authorization
    if (typeof headerValue !== 'string') return null
    return headerValue.startsWith('Bearer ') ? headerValue.slice(7) : null
}

const runCommittedRlsTransaction = async <T>(executor: DbExecutor, accessToken: string, work: (tx: DbExecutor) => Promise<T>): Promise<T> =>
    executor.transaction(async (tx) => {
        await applyRlsContext(
            {
                query: tx.query,
                isReleased: tx.isReleased
            },
            accessToken
        )
        return work(tx)
    })

const assertSourceGraphMatchesLock = (node: ValidatedNode): void => {
    const graph = metahubPublicationSourceSnapshotSchema.parse(node.snapshot.sourceGraph)
    if (node.snapshot.metahubId !== node.sourceLock.sourceMetahubId || node.sourceLock.sourceId !== node.sourceLock.sourceMetahubId) {
        throw new Error('METAHUB_ARCHIVE_SOURCE_IDENTITY_MISMATCH')
    }

    const expected = {
        schemaVersion: 1,
        sourceId: node.sourceLock.sourceId,
        namespace: node.sourceLock.namespace,
        owner: node.sourceLock.owner,
        dependencies: node.sourceLock.dependencies
    }
    if (stableJson(graph) !== stableJson(expected)) throw new Error('METAHUB_ARCHIVE_SOURCE_GRAPH_MISMATCH')
    if (computeSnapshotHash(node.snapshot) !== node.sourceLock.snapshotHash) throw new Error('METAHUB_ARCHIVE_SNAPSHOT_HASH_MISMATCH')
}

const validateNodes = (nodes: readonly SuiteArchiveMetahubSnapshotInput[]): ValidatedNode[] => {
    if (!Array.isArray(nodes) || nodes.length > 1_000) throw new Error('METAHUB_ARCHIVE_SOURCE_NODE_LIMIT_EXCEEDED')
    const validated = nodes.map((entry) => {
        const sourceLock = sourceLockSchema.parse(entry.sourceLock)
        const snapshot = asRecord(entry.snapshot)
        if (!snapshot) throw new Error('METAHUB_ARCHIVE_SNAPSHOT_INVALID')
        const restoreSnapshot = entry.restoreSnapshot === undefined ? undefined : asRecord(entry.restoreSnapshot)
        if (entry.restoreSnapshot !== undefined && !restoreSnapshot) throw new Error('METAHUB_ARCHIVE_RESTORE_SNAPSHOT_INVALID')
        const sourceDisplayName =
            entry.sourceDisplayName === undefined ? undefined : NonBlankLocalizedStringSchema.parse(entry.sourceDisplayName)
        if (
            restoreSnapshot &&
            (restoreSnapshot.metahubId !== snapshot.metahubId ||
                stableJson(restoreSnapshot.sourceGraph) !== stableJson(snapshot.sourceGraph))
        ) {
            throw new Error('METAHUB_ARCHIVE_RESTORE_SNAPSHOT_IDENTITY_MISMATCH')
        }
        const node: ValidatedNode = {
            sourceLock,
            snapshot,
            ...(restoreSnapshot ? { restoreSnapshot } : {}),
            ...(sourceDisplayName ? { sourceDisplayName } : {})
        }
        assertSourceGraphMatchesLock(node)
        return node
    })
    const sourceIds = new Set<string>()
    const namespaces = new Set<string>()
    for (const node of validated) {
        if (sourceIds.has(node.sourceLock.sourceId)) throw new Error('METAHUB_ARCHIVE_SOURCE_ID_DUPLICATE')
        if (namespaces.has(node.sourceLock.namespace)) throw new Error('METAHUB_ARCHIVE_SOURCE_NAMESPACE_DUPLICATE')
        sourceIds.add(node.sourceLock.sourceId)
        namespaces.add(node.sourceLock.namespace)
    }
    const nodeById = new Map(validated.map((node) => [node.sourceLock.sourceId, node]))
    for (const node of validated) {
        for (const dependency of node.sourceLock.dependencies) {
            const target = nodeById.get(dependency.sourceId)
            if (
                !target ||
                target.sourceLock.sourceMetahubId !== dependency.sourceMetahubId ||
                target.sourceLock.publicationId !== dependency.publicationId ||
                target.sourceLock.publicationVersionId !== dependency.publicationVersionId ||
                target.sourceLock.snapshotHash !== dependency.snapshotHash ||
                target.sourceLock.namespace !== dependency.namespace
            ) {
                throw new Error('METAHUB_ARCHIVE_SOURCE_DEPENDENCY_CLOSURE_INVALID')
            }
        }
    }
    return validated
}

/** Returns the exact graph in dependency-first order and rejects missing nodes or cycles. */
export const orderSuiteArchiveMetahubSources = (nodes: readonly SuiteArchiveMetahubSnapshotInput[]): ValidatedNode[] => {
    const validated = validateNodes(nodes)
    const nodeById = new Map(validated.map((node) => [node.sourceLock.sourceId, node]))
    const state = new Map<string, 'visiting' | 'visited'>()
    const ordered: ValidatedNode[] = []

    const visit = (sourceId: string): void => {
        const currentState = state.get(sourceId)
        if (currentState === 'visited') return
        if (currentState === 'visiting') throw new Error('METAHUB_ARCHIVE_SOURCE_GRAPH_CYCLE')
        const node = nodeById.get(sourceId)
        if (!node) throw new Error('METAHUB_ARCHIVE_SOURCE_DEPENDENCY_CLOSURE_INVALID')
        state.set(sourceId, 'visiting')
        for (const dependency of node.sourceLock.dependencies) visit(dependency.sourceId)
        state.set(sourceId, 'visited')
        ordered.push(node)
    }

    for (const node of validated) visit(node.sourceLock.sourceId)
    return ordered
}

export const remapSuiteArchiveMetahubSourceGraph = (
    node: ValidatedNode,
    userId: string,
    targetMetahubId: string,
    sourceTargets: ReadonlyMap<string, SuiteArchiveMetahubSourceTarget>
) => {
    const dependencies = node.sourceLock.dependencies
        .map((dependency) => {
            const target = sourceTargets.get(dependency.sourceId)
            if (!target) throw new Error('METAHUB_ARCHIVE_SOURCE_DEPENDENCY_NOT_RESTORED')
            return {
                sourceId: target.metahubId,
                namespace: dependency.namespace,
                sourceMetahubId: target.metahubId,
                publicationId: target.publicationId,
                publicationVersionId: target.publicationVersionId,
                snapshotHash: target.snapshotHash,
                required: dependency.required
            }
        })
        .sort((left, right) =>
            left.namespace < right.namespace
                ? -1
                : left.namespace > right.namespace
                ? 1
                : left.sourceId < right.sourceId
                ? -1
                : left.sourceId > right.sourceId
                ? 1
                : 0
        )

    return metahubPublicationSourceSnapshotSchema.parse({
        schemaVersion: 1,
        sourceId: targetMetahubId,
        namespace: node.sourceLock.namespace,
        owner: { kind: 'user', id: userId },
        dependencies
    })
}

const readTargetPublicationSnapshot = async (
    executor: DbExecutor,
    target: { metahubId: string; publicationId: string; publicationVersionId: string }
): Promise<PersistedPublicationSnapshot> => {
    const rows = await executor.query<PersistedPublicationSnapshot>(
        `SELECT publication.metahub_id AS "metahubId",
                publication.id AS "publicationId",
                version.id AS "publicationVersionId",
                version.snapshot_json AS "snapshotJson",
                version.snapshot_hash AS "snapshotHash"
         FROM metahubs.doc_publications AS publication
         INNER JOIN metahubs.doc_publication_versions AS version
           ON version.publication_id = publication.id
          AND version.id = $3
          AND version._upl_deleted = false
          AND version._app_deleted = false
         WHERE publication.id = $2
           AND publication.metahub_id = $1
           AND publication.active_version_id = version.id
           AND publication._upl_deleted = false
           AND publication._app_deleted = false
         LIMIT 1`,
        [target.metahubId, target.publicationId, target.publicationVersionId]
    )
    const row = rows[0]
    if (!row || row.metahubId !== target.metahubId || row.publicationId !== target.publicationId) {
        throw new Error('METAHUB_ARCHIVE_TARGET_PUBLICATION_UNVERIFIED')
    }
    const snapshot = asRecord(row.snapshotJson)
    if (!snapshot || computeSnapshotHash(snapshot) !== row.snapshotHash) {
        throw new Error('METAHUB_ARCHIVE_TARGET_PUBLICATION_HASH_UNVERIFIED')
    }
    return row
}

const updateTargetSourceGraph = async (
    executor: DbExecutor,
    userId: string,
    target: SuiteArchiveMetahubSourceTarget,
    graph: ReturnType<typeof remapSuiteArchiveMetahubSourceGraph>
): Promise<SuiteArchiveMetahubSourceTarget> => {
    const current = await readTargetPublicationSnapshot(executor, target)
    const snapshot = asRecord(current.snapshotJson)
    const currentSourceGraph = metahubPublicationSourceSnapshotSchema.safeParse(snapshot?.sourceGraph)
    const canReplaceCurrentSourceGraph =
        snapshot?.sourceGraph === undefined ||
        (currentSourceGraph.success &&
            currentSourceGraph.data.sourceId === target.metahubId &&
            currentSourceGraph.data.dependencies.length === 0)
    if (!snapshot || snapshot.metahubId !== target.metahubId || !canReplaceCurrentSourceGraph) {
        throw new Error('METAHUB_ARCHIVE_TARGET_SNAPSHOT_UNVERIFIED')
    }
    const updatedSnapshot = { ...snapshot, sourceGraph: graph }
    const snapshotHash = computeSnapshotHash(updatedSnapshot)

    await executor.transaction(async (tx) => {
        const updated = await tx.query<{ snapshotHash: string }>(
            `UPDATE metahubs.doc_publication_versions AS version
             SET snapshot_json = $1::jsonb,
                 snapshot_hash = $2,
                 _upl_updated_by = $3,
                 _upl_updated_at = NOW(),
                 _upl_version = _upl_version + 1
             WHERE version.id = $4
               AND version.publication_id = $5
               AND version.snapshot_hash = $6
               AND version._upl_deleted = false
               AND version._app_deleted = false
             RETURNING version.snapshot_hash AS "snapshotHash"`,
            [JSON.stringify(updatedSnapshot), snapshotHash, userId, target.publicationVersionId, target.publicationId, current.snapshotHash]
        )
        if (updated[0]?.snapshotHash !== snapshotHash) throw new Error('METAHUB_ARCHIVE_TARGET_SNAPSHOT_UPDATE_CONFLICT')

        for (const [sortOrder, dependency] of graph.dependencies.entries()) {
            const sourceLock = {
                parentMetahubId: target.metahubId,
                namespace: dependency.namespace,
                sourceMetahubId: dependency.sourceMetahubId,
                publicationId: dependency.publicationId,
                publicationVersionId: dependency.publicationVersionId,
                snapshotHash: dependency.snapshotHash,
                updatePolicy: 'pinned' as const,
                isRequired: dependency.required,
                sortOrder
            }
            const created = await createMetahubSourceDependency(tx, { ...sourceLock, userId })
            await insertMetahubSourceDependencyAudit(tx, {
                parentMetahubId: target.metahubId,
                dependencyId: created.id,
                eventType: 'linked',
                previousLock: null,
                nextLock: sourceLock,
                actor: userId
            })
        }
    })

    const persisted = await readTargetPublicationSnapshot(executor, target)
    if (persisted.snapshotHash !== snapshotHash) throw new Error('METAHUB_ARCHIVE_TARGET_SNAPSHOT_REVALIDATION_FAILED')
    const persistedDependencies = await listMetahubSourceDependencies(executor, target.metahubId)
    if (persistedDependencies.length !== graph.dependencies.length) throw new Error('METAHUB_ARCHIVE_TARGET_DEPENDENCY_REVALIDATION_FAILED')
    for (const [index, dependency] of graph.dependencies.entries()) {
        const persistedDependency = persistedDependencies[index]
        if (
            !persistedDependency ||
            persistedDependency.namespace !== dependency.namespace ||
            persistedDependency.sourceMetahubId !== dependency.sourceMetahubId ||
            persistedDependency.publicationId !== dependency.publicationId ||
            persistedDependency.publicationVersionId !== dependency.publicationVersionId ||
            persistedDependency.snapshotHash !== dependency.snapshotHash ||
            persistedDependency.isRequired !== dependency.required
        ) {
            throw new Error('METAHUB_ARCHIVE_TARGET_DEPENDENCY_REVALIDATION_FAILED')
        }
    }

    return { ...target, snapshotHash }
}

const verifyTargetSourceGraph = async (
    executor: DbExecutor,
    target: SuiteArchiveMetahubSourceTarget,
    graph: ReturnType<typeof remapSuiteArchiveMetahubSourceGraph>
): Promise<void> => {
    const persisted = await readTargetPublicationSnapshot(executor, target)
    const snapshot = asRecord(persisted.snapshotJson)
    if (
        !snapshot ||
        snapshot.metahubId !== target.metahubId ||
        persisted.snapshotHash !== target.snapshotHash ||
        stableJson(metahubPublicationSourceSnapshotSchema.parse(snapshot.sourceGraph)) !== stableJson(graph)
    ) {
        throw new Error('METAHUB_ARCHIVE_TARGET_SOURCE_GRAPH_REVALIDATION_FAILED')
    }
    const persistedDependencies = await listMetahubSourceDependencies(executor, target.metahubId)
    if (persistedDependencies.length !== graph.dependencies.length) {
        throw new Error('METAHUB_ARCHIVE_TARGET_DEPENDENCY_REVALIDATION_FAILED')
    }
    for (const [index, dependency] of graph.dependencies.entries()) {
        const persistedDependency = persistedDependencies[index]
        if (
            !persistedDependency ||
            persistedDependency.namespace !== dependency.namespace ||
            persistedDependency.sourceMetahubId !== dependency.sourceMetahubId ||
            persistedDependency.publicationId !== dependency.publicationId ||
            persistedDependency.publicationVersionId !== dependency.publicationVersionId ||
            persistedDependency.snapshotHash !== dependency.snapshotHash ||
            persistedDependency.isRequired !== dependency.required
        ) {
            throw new Error('METAHUB_ARCHIVE_TARGET_DEPENDENCY_REVALIDATION_FAILED')
        }
    }
}

export const verifySuiteArchiveMetahubIdMap = async (
    executor: DbExecutor,
    userId: string,
    nodes: readonly SuiteArchiveMetahubSnapshotInput[],
    idMap: SuiteArchiveMetahubRestoreIdMap
): Promise<void> => {
    const ordered = orderSuiteArchiveMetahubSources(nodes)
    const sourceIds = ordered.map(({ sourceLock }) => sourceLock.sourceId).sort()
    const metahubIds = ordered.map(({ sourceLock }) => sourceLock.sourceMetahubId).sort()
    const publicationIds = ordered.map(({ sourceLock }) => sourceLock.publicationId).sort()
    const publicationVersionIds = ordered.map(({ sourceLock }) => sourceLock.publicationVersionId).sort()
    if (
        Object.keys(idMap.sources).sort().join('\u0000') !== sourceIds.join('\u0000') ||
        Object.keys(idMap.metahubIds).sort().join('\u0000') !== metahubIds.join('\u0000') ||
        Object.keys(idMap.publicationIds).sort().join('\u0000') !== publicationIds.join('\u0000') ||
        Object.keys(idMap.publicationVersionIds).sort().join('\u0000') !== publicationVersionIds.join('\u0000')
    ) {
        throw new Error('METAHUB_ARCHIVE_TARGET_MAPPING_INCOMPLETE')
    }

    const sourceTargets = new Map<string, SuiteArchiveMetahubSourceTarget>()
    const targetMetahubIds = new Set<string>()
    const targetPublicationIds = new Set<string>()
    const targetVersionIds = new Set<string>()
    for (const node of ordered) {
        const sourceId = node.sourceLock.sourceId
        const target = idMap.sources[sourceId]
        if (
            !target ||
            !uuidV7Schema.safeParse(target.metahubId).success ||
            !uuidV7Schema.safeParse(target.publicationId).success ||
            !uuidV7Schema.safeParse(target.publicationVersionId).success ||
            !SOURCE_HASH_SCHEMA.safeParse(target.snapshotHash).success ||
            idMap.metahubIds[node.sourceLock.sourceMetahubId] !== target.metahubId ||
            idMap.publicationIds[node.sourceLock.publicationId] !== target.publicationId ||
            idMap.publicationVersionIds[node.sourceLock.publicationVersionId] !== target.publicationVersionId
        ) {
            throw new Error('METAHUB_ARCHIVE_TARGET_MAPPING_INVALID')
        }
        assertRestoreMappingsMatchNode(node, target.restoreMappings)
        if (
            targetMetahubIds.has(target.metahubId) ||
            targetPublicationIds.has(target.publicationId) ||
            targetVersionIds.has(target.publicationVersionId)
        ) {
            throw new Error('METAHUB_ARCHIVE_TARGET_MAPPING_DUPLICATE')
        }
        targetMetahubIds.add(target.metahubId)
        targetPublicationIds.add(target.publicationId)
        targetVersionIds.add(target.publicationVersionId)
        const graph = remapSuiteArchiveMetahubSourceGraph(node, userId, target.metahubId, sourceTargets)
        await verifyTargetSourceGraph(executor, target, graph)
        sourceTargets.set(sourceId, target)
    }
}

/**
 * Restores the archive's metahub source graph using the canonical single-snapshot import handler.
 * New targets are owned by the importing user; hashes establish byte integrity, not publisher identity.
 */
export const createSuiteArchiveMetahubRestoreHost = (
    getDbExecutor: () => DbExecutor,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
) => {
    const controller = createMetahubsController(getDbExecutor, normalizeRuntimeManifestMetadata)

    return async (input: {
        request: unknown
        userId: string
        nodes: readonly SuiteArchiveMetahubSnapshotInput[]
        mode?: 'restore' | 'verify'
        idMap?: SuiteArchiveMetahubRestoreIdMap
        journal?: readonly SuiteArchiveMetahubRestoreJournalEntry[]
        onJournalChange?: (journal: readonly SuiteArchiveMetahubRestoreJournalEntry[]) => Promise<void>
    }): Promise<SuiteArchiveMetahubRestoreResult> => {
        const req = input.request as Request
        if (!req || typeof req !== 'object' || !isValidUuid(input.userId)) {
            throw new Error('METAHUB_ARCHIVE_IMPORT_CONTEXT_INVALID')
        }

        const ordered = orderSuiteArchiveMetahubSources(input.nodes)
        const executor = getRequestDbExecutor(req, getDbExecutor())
        const accessToken = resolveBearerAccessToken(req)
        const runCommittedMutation = <T>(work: (tx: DbExecutor) => Promise<T>): Promise<T> =>
            accessToken ? runCommittedRlsTransaction(getDbExecutor(), accessToken, work) : executor.transaction(work)
        if (input.mode === 'verify') {
            if (!input.idMap) throw new Error('METAHUB_ARCHIVE_TARGET_MAPPING_REQUIRED')
            await verifySuiteArchiveMetahubIdMap(executor, input.userId, input.nodes, input.idMap)
            return {
                idMap: input.idMap,
                publisherAuthenticity: 'unverified',
                rollback: async () => undefined
            }
        }
        if (!input.journal || !input.onJournalChange) throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_REQUIRED')
        const journalBySource = new Map<string, SuiteArchiveMetahubRestoreJournalEntry>()
        const targetMetahubIds = new Set<string>()
        for (const rawEntry of input.journal) {
            const entry = restoreJournalEntrySchema.parse(rawEntry)
            if (journalBySource.has(entry.sourceId) || targetMetahubIds.has(entry.targetMetahubId)) {
                throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_INVALID')
            }
            journalBySource.set(entry.sourceId, entry as SuiteArchiveMetahubRestoreJournalEntry)
            targetMetahubIds.add(entry.targetMetahubId)
        }
        if (journalBySource.size !== ordered.length || ordered.some(({ sourceLock }) => !journalBySource.has(sourceLock.sourceId))) {
            throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_MAPPING_INCOMPLETE')
        }

        const sourceTargets = new Map<string, SuiteArchiveMetahubSourceTarget>()
        const createdMetahubIds = new Set<string>()
        let rolledBack = false
        const persistJournal = async (): Promise<void> => {
            const orderedJournal = ordered.map(({ sourceLock }) => {
                const entry = journalBySource.get(sourceLock.sourceId)
                if (!entry) throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_MAPPING_INCOMPLETE')
                return entry
            })
            await input.onJournalChange!(orderedJournal)
        }
        const resetJournal = async (): Promise<void> => {
            for (const { sourceLock } of ordered) {
                const existing = journalBySource.get(sourceLock.sourceId)
                if (!existing) throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_MAPPING_INCOMPLETE')
                journalBySource.set(sourceLock.sourceId, {
                    sourceId: sourceLock.sourceId,
                    sourcePublicationId: existing.sourcePublicationId,
                    sourcePublicationVersionId: existing.sourcePublicationVersionId,
                    targetMetahubId: existing.targetMetahubId,
                    state: 'started'
                })
            }
            await persistJournal()
        }

        const rollback = async (): Promise<void> => {
            if (rolledBack || createdMetahubIds.size === 0) return
            await resetJournal()
            await controller.cleanupSuiteImportedMetahubs(req, input.userId, [...createdMetahubIds])
            createdMetahubIds.clear()
            rolledBack = true
        }

        try {
            for (const node of ordered) {
                const sourceId = node.sourceLock.sourceId
                const checkpoint = journalBySource.get(sourceId)
                if (!checkpoint) throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_MAPPING_INCOMPLETE')
                if (
                    checkpoint.sourcePublicationId !== node.sourceLock.publicationId ||
                    checkpoint.sourcePublicationVersionId !== node.sourceLock.publicationVersionId
                ) {
                    throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_SOURCE_IDENTITY_MISMATCH')
                }
                if (checkpoint.state === 'complete') {
                    const target = checkpoint.target
                    if (!target || target.metahubId !== checkpoint.targetMetahubId) {
                        throw new Error('METAHUB_ARCHIVE_RESTORE_JOURNAL_CHECKPOINT_INVALID')
                    }
                    const graph = remapSuiteArchiveMetahubSourceGraph(node, input.userId, target.metahubId, sourceTargets)
                    await verifyTargetSourceGraph(executor, target, graph)
                    sourceTargets.set(sourceId, target)
                    createdMetahubIds.add(target.metahubId)
                    continue
                }

                await controller.cleanupSuiteImportedMetahubs(req, input.userId, [checkpoint.targetMetahubId])
                const targetMetahubId = generateUuidV7()
                const startedCheckpoint: SuiteArchiveMetahubRestoreJournalEntry = {
                    sourceId,
                    sourcePublicationId: node.sourceLock.publicationId,
                    sourcePublicationVersionId: node.sourceLock.publicationVersionId,
                    targetMetahubId,
                    state: 'started'
                }
                journalBySource.set(sourceId, startedCheckpoint)
                createdMetahubIds.add(targetMetahubId)
                await persistJournal()

                const localizedName =
                    node.sourceDisplayName ??
                    buildLocalizedContent(
                        {
                            en: `Imported source ${node.sourceLock.namespace}`,
                            ru: `Импортированный источник ${node.sourceLock.namespace}`
                        },
                        'en',
                        'en'
                    )!
                const localizedCodename = buildLocalizedContent({ en: `ImportedSource${sourceId.slice(0, 8)}` }, 'en', 'en')!
                const importSnapshot = { ...(node.restoreSnapshot ?? node.snapshot) }
                delete importSnapshot.sourceGraph
                const envelope = buildSnapshotEnvelope({
                    snapshot: importSnapshot as unknown as MetahubSnapshotTransportEnvelope['snapshot'],
                    metahub: {
                        id: node.sourceLock.sourceMetahubId,
                        name: localizedName as unknown as Record<string, unknown>,
                        codename: localizedCodename as unknown as Record<string, unknown>
                    },
                    publication: {
                        id: node.sourceLock.publicationId,
                        name: localizedName as unknown as Record<string, unknown>,
                        versionId: node.sourceLock.publicationVersionId,
                        versionNumber: 1
                    }
                })

                const imported = await controller.importSnapshotForSuite(
                    req,
                    envelope,
                    targetMetahubId,
                    sourceRuntimeManifestIdentities(node)
                )
                const target: SuiteArchiveMetahubSourceTarget = {
                    metahubId: imported.metahubId,
                    publicationId: imported.publicationId,
                    publicationVersionId: imported.publicationVersionId,
                    snapshotHash: '',
                    restoreMappings: assertRestoreMappingsMatchNode(node, imported.restoreMappings)
                }
                if (
                    !uuidV7Schema.safeParse(target.metahubId).success ||
                    !uuidV7Schema.safeParse(target.publicationId).success ||
                    !uuidV7Schema.safeParse(target.publicationVersionId).success
                ) {
                    throw new Error('METAHUB_ARCHIVE_TARGET_UUID_INVALID')
                }
                const graph = remapSuiteArchiveMetahubSourceGraph(node, input.userId, target.metahubId, sourceTargets)
                const sourceTarget = await runCommittedMutation((tx) => updateTargetSourceGraph(tx, input.userId, target, graph))
                sourceTargets.set(sourceId, sourceTarget)
                journalBySource.set(sourceId, {
                    sourceId,
                    sourcePublicationId: node.sourceLock.publicationId,
                    sourcePublicationVersionId: node.sourceLock.publicationVersionId,
                    targetMetahubId,
                    state: 'complete',
                    target: sourceTarget
                })
                await persistJournal()
            }
        } catch (error) {
            const failedImportMetahubId =
                error && typeof error === 'object' && 'createdMetahubId' in error
                    ? (error as { createdMetahubId?: unknown }).createdMetahubId
                    : undefined
            if (typeof failedImportMetahubId === 'string' && uuidV7Schema.safeParse(failedImportMetahubId).success) {
                createdMetahubIds.add(failedImportMetahubId)
            }
            try {
                await rollback()
            } catch (rollbackError) {
                const recoveryError = new Error('METAHUB_SUITE_IMPORT_RECOVERY_REQUIRED') as Error & {
                    cause?: unknown
                    causeCode?: string | null
                    causeName?: string
                    causeRecoveryState?: string | null
                    rollbackErrorCode?: string | null
                    rollbackErrorName?: string
                }
                const causeRecord = asRecord(error)
                recoveryError.cause = error
                recoveryError.causeCode = safeDiagnosticCode(error)
                recoveryError.causeName = error instanceof Error ? error.name : typeof error
                recoveryError.causeRecoveryState = typeof causeRecord?.recoveryState === 'string' ? causeRecord.recoveryState : null
                recoveryError.rollbackErrorCode = safeDiagnosticCode(rollbackError)
                recoveryError.rollbackErrorName = rollbackError instanceof Error ? rollbackError.name : typeof rollbackError
                throw recoveryError
            }
            throw error
        }

        const metahubIds: Record<string, string> = {}
        const publicationIds: Record<string, string> = {}
        const publicationVersionIds: Record<string, string> = {}
        const sources: Record<string, SuiteArchiveMetahubSourceTarget> = {}
        for (const node of ordered) {
            const sourceId = node.sourceLock.sourceId
            const target = sourceTargets.get(sourceId)
            if (!target) throw new Error('METAHUB_ARCHIVE_TARGET_MAPPING_INCOMPLETE')
            metahubIds[node.sourceLock.sourceMetahubId] = target.metahubId
            publicationIds[node.sourceLock.publicationId] = target.publicationId
            publicationVersionIds[node.sourceLock.publicationVersionId] = target.publicationVersionId
            sources[sourceId] = target
        }

        return {
            idMap: { metahubIds, publicationIds, publicationVersionIds, sources },
            publisherAuthenticity: 'unverified',
            rollback
        }
    }
}
