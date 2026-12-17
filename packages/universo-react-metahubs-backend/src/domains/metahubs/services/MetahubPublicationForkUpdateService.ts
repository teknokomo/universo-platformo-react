import { createHash } from 'node:crypto'
import { computeSnapshotHash } from '@universo-react/utils'
import type { DbExecutor } from '../../../utils'
import {
    createMetahubPublicationForkOriginInTransaction,
    applyMetahubPublicationForkUpdateInTransaction,
    findBranchByIdAndMetahub,
    findMetahubById,
    findMetahubPublicationForkOrigin,
    findMetahubPublicationForkOriginForUpdate,
    findPublicationById,
    findPublicationVersionById,
    lockMetahubPublicationForkUpdateBranch,
    lockMetahubPublicationForkUpdateMetahub,
    lockMetahubSourceGraph,
    listMetahubSourceDependencies,
    type CreateMetahubPublicationForkOriginInput,
    type MetahubPublicationForkOriginRow,
    type MetahubSourceDependencyRow
} from '../../../persistence'
import { MetahubComponentsService } from './MetahubComponentsService'
import { MetahubFixedValuesService } from './MetahubFixedValuesService'
import { MetahubModulesService } from '../../modules/services/MetahubModulesService'
import { MetahubObjectsService } from './MetahubObjectsService'
import { MetahubOptionValuesService } from './MetahubOptionValuesService'
import { MetahubPackagesService } from '../../packages/services/MetahubPackagesService'
import { MetahubRecordsService } from './MetahubRecordsService'
import { MetahubSchemaService } from './MetahubSchemaService'
import { MetahubTreeEntitiesService } from './MetahubTreeEntitiesService'
import { structureVersionToSemver } from './structureVersions'
import type { MetahubBranchRow } from '../../../persistence/types'
import { ActionService } from '../../entities/services/ActionService'
import { EntityTypeService } from '../../entities/services/EntityTypeService'
import { EventBindingService } from '../../entities/services/EventBindingService'
import { PlayCanvasProjectSnapshotService } from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import type { PlayCanvasRuntimeManifestMetadataNormalizer } from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import { MetahubSettingsService } from '../../settings/services/MetahubSettingsService'
import { acquireMetahubLayoutGraphLock } from '../../layouts/layoutGraphLocks'
import { createPoolSnapshotRestoreService } from '../../ddl'
import { attachLayoutsToSnapshot } from '../../shared/snapshotLayouts'
import {
    isMetahubPublicationForkError,
    loadExactMetahubPublicationForkSnapshot,
    type MetahubPublicationForkPin,
    type MetahubPublicationForkSnapshot
} from './MetahubPublicationForkService'
import {
    SnapshotSerializer,
    type MetahubPublicationSourceSnapshot,
    type MetahubSnapshot
} from '../../publications/services/SnapshotSerializer'
import { SharedContainerService } from '../../shared/services/SharedContainerService'
import { SharedEntityOverridesService } from '../../shared/services/SharedEntityOverridesService'
import { buildMetahubSourceUpdateImpact, type MetahubSourceUpdateImpact } from './metahubSourceUpdateImpact'

export interface MetahubPublicationForkOriginCreateInput {
    forkMetahubId: string
    targetBranch: MetahubBranchRow
    sourceMetahubId: string
    publicationId: string
    publicationVersionId: string
    publicationVersionNumber: number
    sourceSnapshotHash: string
    sourceGraph: MetahubPublicationSourceSnapshot | null
    sourceToForkIds: CreateMetahubPublicationForkOriginInput['sourceToForkIds']
    userId: string
}

export interface MetahubPublicationForkUpdatePin extends MetahubPublicationForkPin {}

export interface MetahubPublicationForkUpdateBlocker {
    code: string
}

export interface MetahubPublicationForkUpdatePreview {
    forkMetahubId: string
    sourceMetahubId: string
    publicationId: string
    basePublicationVersionId: string
    incomingPublicationVersionId: string
    baseSnapshotHash: string
    incomingSnapshotHash: string
    targetBranchId: string
    baseBranchVersion: number
    currentBranchVersion: number | null
    baseSnapshotFingerprint: string
    currentSnapshotFingerprint: string
    sourceGraphUnchanged: boolean
    dependencyGraphUnchanged: boolean
    noChanges: boolean
    impact: MetahubSourceUpdateImpact
    blockers: MetahubPublicationForkUpdateBlocker[]
    applySupported: boolean
    previewFingerprint: string
}

export interface MetahubPublicationForkUpdateApplyResult {
    applied: true
    code: 'METAHUB_FORK_UPDATE_APPLIED'
    previewFingerprint: string
    publicationId: string
    publicationVersionId: string
    snapshotHash: string
    targetBranchVersion: number
    blockers: []
}

export class MetahubPublicationForkUpdateError extends Error {
    constructor(public readonly statusCode: 404 | 409, public readonly code: string, public readonly details?: Record<string, unknown>) {
        super(code)
        this.name = 'MetahubPublicationForkUpdateError'
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const stableValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stableValue)
    if (!isRecord(value)) return value
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map((key) => [key, stableValue(value[key])])
    )
}

const stableJson = (value: unknown): string => JSON.stringify(stableValue(value))
const hashJson = (value: unknown): string => createHash('sha256').update(stableJson(value)).digest('hex')

export const fingerprintMetahubPublicationSourceGraph = (sourceGraph: MetahubPublicationSourceSnapshot | null): string | null => {
    if (!sourceGraph) return null
    const normalized = {
        ...sourceGraph,
        dependencies: [...sourceGraph.dependencies].sort((left, right) => left.namespace.localeCompare(right.namespace))
    }
    return hashJson(normalized)
}

const buildTargetSnapshotSerializer = (
    executor: DbExecutor,
    branch: MetahubBranchRow,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): { schemaService: MetahubSchemaService; serializer: SnapshotSerializer } => {
    const schemaService = new MetahubSchemaService(executor, branch.id)
    const objectsService = new MetahubObjectsService(executor, schemaService)
    const componentsService = new MetahubComponentsService(executor, schemaService)
    const recordsService = new MetahubRecordsService(executor, schemaService, objectsService, componentsService)
    const treeEntitiesService = new MetahubTreeEntitiesService(executor, schemaService)
    const optionValuesService = new MetahubOptionValuesService(executor, schemaService)
    const fixedValuesService = new MetahubFixedValuesService(executor, schemaService)
    const modulesService = new MetahubModulesService(executor, schemaService)
    const entityTypeService = new EntityTypeService(executor, schemaService)
    const actionService = new ActionService(executor, schemaService, entityTypeService)
    const eventBindingService = new EventBindingService(executor, schemaService, entityTypeService)
    const serializer = new SnapshotSerializer(
        objectsService,
        componentsService,
        recordsService,
        treeEntitiesService,
        optionValuesService,
        fixedValuesService,
        modulesService,
        new SharedContainerService(executor, schemaService),
        new SharedEntityOverridesService(executor, schemaService),
        entityTypeService,
        actionService,
        eventBindingService,
        new MetahubSettingsService(executor, schemaService),
        new MetahubPackagesService(executor),
        new PlayCanvasProjectSnapshotService(executor, schemaService, undefined, normalizeRuntimeManifestMetadata)
    )
    return { schemaService, serializer }
}

const loadTargetBranchSnapshot = async (
    executor: DbExecutor,
    userId: string,
    metahubId: string,
    branch: MetahubBranchRow,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Promise<MetahubSnapshot> => {
    const { schemaService, serializer } = buildTargetSnapshotSerializer(executor, branch, normalizeRuntimeManifestMetadata)
    const snapshot = await serializer.serializeMetahub(metahubId, {
        structureVersion: structureVersionToSemver(branch.structureVersion),
        templateVersion: branch.lastTemplateVersionLabel,
        packageMode: 'metahub',
        playCanvasMode: 'snapshot-runtime'
    })
    await attachLayoutsToSnapshot({ schemaService, snapshot, metahubId, userId, executor })
    return snapshot
}

const publicationPinFromOrigin = (origin: MetahubPublicationForkOriginRow): MetahubPublicationForkPin => ({
    publicationId: origin.publicationId,
    publicationVersionId: origin.publicationVersionId,
    snapshotHash: origin.sourceSnapshotHash
})

const sourceDependencyGraphForTarget = (
    sourceGraph: MetahubPublicationSourceSnapshot | null,
    parentMetahubId: string
): Array<Record<string, unknown>> =>
    (sourceGraph?.dependencies ?? [])
        .slice()
        .sort((left, right) => left.namespace.localeCompare(right.namespace))
        .map((dependency, sortOrder) => ({
            parentMetahubId,
            namespace: dependency.namespace,
            sourceMetahubId: dependency.sourceMetahubId,
            publicationId: dependency.publicationId,
            publicationVersionId: dependency.publicationVersionId,
            snapshotHash: dependency.snapshotHash,
            updatePolicy: 'pinned',
            isRequired: dependency.required,
            sortOrder
        }))

const persistedSourceDependencyGraph = (rows: readonly MetahubSourceDependencyRow[]): Array<Record<string, unknown>> =>
    rows
        .slice()
        .sort((left, right) => left.sortOrder - right.sortOrder || left.namespace.localeCompare(right.namespace))
        .map((row) => ({
            parentMetahubId: row.parentMetahubId,
            namespace: row.namespace,
            sourceMetahubId: row.sourceMetahubId,
            publicationId: row.publicationId,
            publicationVersionId: row.publicationVersionId,
            snapshotHash: row.snapshotHash,
            updatePolicy: row.updatePolicy,
            isRequired: row.isRequired,
            sortOrder: row.sortOrder
        }))

const categoryHasChanges = (category: { added: number; changed: number; removed: number }): boolean =>
    category.added + category.changed + category.removed > 0

const createBlocker = (blockers: MetahubPublicationForkUpdateBlocker[], code: string): void => {
    if (!blockers.some((blocker) => blocker.code === code)) blockers.push({ code })
}

const loadExactPin = async (
    executor: DbExecutor,
    userId: string,
    sourceMetahubId: string,
    pin: MetahubPublicationForkPin
): Promise<MetahubPublicationForkSnapshot> => {
    try {
        return await loadExactMetahubPublicationForkSnapshot(executor, userId, sourceMetahubId, pin)
    } catch (error) {
        if (isMetahubPublicationForkError(error)) {
            throw new MetahubPublicationForkUpdateError(error.statusCode === 413 ? 409 : error.statusCode, error.code)
        }
        throw error
    }
}

export async function persistMetahubPublicationForkOrigin(
    executor: DbExecutor,
    input: MetahubPublicationForkOriginCreateInput,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Promise<MetahubPublicationForkOriginRow> {
    if (input.targetBranch.metahubId !== input.forkMetahubId || !input.targetBranch._uplVersion || !input.targetBranch.id) {
        throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_TARGET_BRANCH_INVALID')
    }
    const targetSnapshot = await loadTargetBranchSnapshot(
        executor,
        input.userId,
        input.forkMetahubId,
        input.targetBranch,
        normalizeRuntimeManifestMetadata
    )
    const targetSnapshotFingerprint = computeSnapshotHash(targetSnapshot as unknown as Record<string, unknown>)
    const storeInput: CreateMetahubPublicationForkOriginInput = {
        forkMetahubId: input.forkMetahubId,
        targetBranchId: input.targetBranch.id,
        sourceMetahubId: input.sourceMetahubId,
        publicationId: input.publicationId,
        publicationVersionId: input.publicationVersionId,
        publicationVersionNumber: input.publicationVersionNumber,
        sourceSnapshotHash: input.sourceSnapshotHash,
        sourceGraphFingerprint: fingerprintMetahubPublicationSourceGraph(input.sourceGraph),
        sourceToForkIds: input.sourceToForkIds,
        baseBranchVersion: input.targetBranch._uplVersion,
        baseSnapshotFingerprint: targetSnapshotFingerprint,
        userId: input.userId
    }
    return createMetahubPublicationForkOriginInTransaction(executor, storeInput)
}

const buildImpactBlockers = (
    origin: MetahubPublicationForkOriginRow,
    base: MetahubPublicationForkSnapshot,
    incoming: MetahubPublicationForkSnapshot,
    impact: MetahubSourceUpdateImpact,
    currentBranch: MetahubBranchRow,
    currentSnapshotFingerprint: string,
    currentDependencies: readonly MetahubSourceDependencyRow[],
    defaultBranchMatches: boolean
): { blockers: MetahubPublicationForkUpdateBlocker[]; sourceGraphUnchanged: boolean; dependencyGraphUnchanged: boolean } => {
    const blockers: MetahubPublicationForkUpdateBlocker[] = []
    const baseGraphFingerprint = fingerprintMetahubPublicationSourceGraph(base.sourceGraph)
    const incomingGraphFingerprint = fingerprintMetahubPublicationSourceGraph(incoming.sourceGraph)
    const sourceGraphUnchanged =
        baseGraphFingerprint === origin.sourceGraphFingerprint && incomingGraphFingerprint === origin.sourceGraphFingerprint
    const dependencyGraphUnchanged =
        stableJson(persistedSourceDependencyGraph(currentDependencies)) ===
        stableJson(sourceDependencyGraphForTarget(base.sourceGraph, origin.forkMetahubId))

    if (!defaultBranchMatches) createBlocker(blockers, 'METAHUB_FORK_TARGET_DEFAULT_BRANCH_CHANGED')
    if (currentBranch._uplVersion !== origin.baseBranchVersion) createBlocker(blockers, 'METAHUB_FORK_TARGET_BRANCH_VERSION_CHANGED')
    if (currentSnapshotFingerprint !== origin.baseSnapshotFingerprint) createBlocker(blockers, 'METAHUB_FORK_TARGET_SNAPSHOT_CHANGED')
    if (!sourceGraphUnchanged) createBlocker(blockers, 'METAHUB_FORK_SOURCE_GRAPH_CHANGED')
    if (!dependencyGraphUnchanged) createBlocker(blockers, 'METAHUB_FORK_DEPENDENCY_GRAPH_CHANGED')
    if (impact.runtimeData === 'destructive_schema_changes') createBlocker(blockers, 'METAHUB_FORK_DESTRUCTIVE_SCHEMA_CHANGE')
    if (categoryHasChanges(impact.seedRecords)) createBlocker(blockers, 'METAHUB_FORK_SEED_RECORDS_CHANGE_UNSAFE')
    if (categoryHasChanges(impact.modules)) createBlocker(blockers, 'METAHUB_FORK_MODULE_CHANGE_UNSAFE')
    if (
        stableJson(base.snapshot.playcanvasProjects ?? null) !== stableJson(incoming.snapshot.playcanvasProjects ?? null) ||
        stableJson(base.snapshot.playcanvasRuntimeManifests ?? null) !== stableJson(incoming.snapshot.playcanvasRuntimeManifests ?? null)
    ) {
        createBlocker(blockers, 'METAHUB_FORK_PLAYCANVAS_CHANGE_UNSAFE')
    }
    if (base.snapshotHash === incoming.snapshotHash) createBlocker(blockers, 'METAHUB_FORK_NO_UPDATE_AVAILABLE')
    return { blockers, sourceGraphUnchanged, dependencyGraphUnchanged }
}

interface MetahubPublicationForkUpdatePreviewEvaluation {
    preview: MetahubPublicationForkUpdatePreview
    origin: MetahubPublicationForkOriginRow
    branch: MetahubBranchRow
    currentTargetSnapshot: MetahubSnapshot
    incoming: MetahubPublicationForkSnapshot
}

const evaluateMetahubPublicationForkUpdatePreview = async (
    executor: DbExecutor,
    userId: string,
    forkMetahubId: string,
    incomingPin: MetahubPublicationForkUpdatePin,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Promise<MetahubPublicationForkUpdatePreviewEvaluation> => {
    const origin = await findMetahubPublicationForkOrigin(executor, forkMetahubId)
    if (!origin) throw new MetahubPublicationForkUpdateError(409, 'METAHUB_PUBLICATION_FORK_ORIGIN_MISSING')
    if (incomingPin.publicationId !== origin.publicationId) {
        throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_SOURCE_PUBLICATION_MISMATCH')
    }

    const [metahub, branch] = await Promise.all([
        findMetahubById(executor, forkMetahubId),
        findBranchByIdAndMetahub(executor, origin.targetBranchId, forkMetahubId)
    ])
    if (!metahub || !branch) throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_TARGET_UNAVAILABLE')

    const base = await loadExactPin(executor, userId, origin.sourceMetahubId, publicationPinFromOrigin(origin))
    const incoming = await loadExactPin(executor, userId, origin.sourceMetahubId, incomingPin)
    const incomingPublication = await findPublicationById(executor, incomingPin.publicationId)
    const incomingVersion = await findPublicationVersionById(executor, incomingPin.publicationVersionId)
    if (
        !incomingPublication ||
        !incomingVersion ||
        incomingPublication.metahubId !== origin.sourceMetahubId ||
        incomingVersion.publicationId !== incomingPublication.id ||
        incoming.snapshotHash !== incomingPin.snapshotHash
    ) {
        throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_INCOMING_VERSION_STALE')
    }

    const currentTargetSnapshot = await loadTargetBranchSnapshot(executor, userId, forkMetahubId, branch, normalizeRuntimeManifestMetadata)
    const currentSnapshotFingerprint = computeSnapshotHash(currentTargetSnapshot as unknown as Record<string, unknown>)
    const currentDependencies = await listMetahubSourceDependencies(executor, forkMetahubId)
    const impact = buildMetahubSourceUpdateImpact(base.snapshot, incoming.snapshot, origin.sourceMetahubId)
    const { blockers, sourceGraphUnchanged, dependencyGraphUnchanged } = buildImpactBlockers(
        origin,
        base,
        incoming,
        impact,
        branch,
        currentSnapshotFingerprint,
        currentDependencies,
        metahub.defaultBranchId === origin.targetBranchId
    )
    const noChanges = base.snapshotHash === incoming.snapshotHash
    const targetState = {
        forkMetahubId,
        originId: origin.id,
        originVersion: origin.version,
        sourceMetahubId: origin.sourceMetahubId,
        publicationId: origin.publicationId,
        basePublicationVersionId: origin.publicationVersionId,
        incomingPublicationVersionId: incoming.publicationVersionId,
        incomingSnapshotHash: incoming.snapshotHash,
        targetBranchId: origin.targetBranchId,
        baseBranchVersion: origin.baseBranchVersion,
        currentBranchVersion: branch._uplVersion,
        baseSnapshotFingerprint: origin.baseSnapshotFingerprint,
        currentSnapshotFingerprint,
        sourceGraphUnchanged,
        dependencyGraphUnchanged,
        noChanges,
        impact,
        blockers
    }

    const preview: MetahubPublicationForkUpdatePreview = {
        forkMetahubId,
        sourceMetahubId: origin.sourceMetahubId,
        publicationId: origin.publicationId,
        basePublicationVersionId: origin.publicationVersionId,
        incomingPublicationVersionId: incoming.publicationVersionId,
        baseSnapshotHash: origin.sourceSnapshotHash,
        incomingSnapshotHash: incoming.snapshotHash,
        targetBranchId: origin.targetBranchId,
        baseBranchVersion: origin.baseBranchVersion,
        currentBranchVersion: branch._uplVersion ?? null,
        baseSnapshotFingerprint: origin.baseSnapshotFingerprint,
        currentSnapshotFingerprint,
        sourceGraphUnchanged,
        dependencyGraphUnchanged,
        noChanges,
        impact,
        blockers,
        applySupported: blockers.length === 0,
        previewFingerprint: hashJson(targetState)
    }

    return { preview, origin, branch, currentTargetSnapshot, incoming }
}

export async function previewMetahubPublicationForkUpdate(
    executor: DbExecutor,
    userId: string,
    forkMetahubId: string,
    incomingPin: MetahubPublicationForkUpdatePin,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Promise<MetahubPublicationForkUpdatePreview> {
    const { preview } = await evaluateMetahubPublicationForkUpdatePreview(
        executor,
        userId,
        forkMetahubId,
        incomingPin,
        normalizeRuntimeManifestMetadata
    )
    return preview
}

export async function applyMetahubPublicationForkUpdate(
    executor: DbExecutor,
    userId: string,
    forkMetahubId: string,
    incomingPin: MetahubPublicationForkUpdatePin,
    expectedPreviewFingerprint: string,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Promise<MetahubPublicationForkUpdateApplyResult> {
    const initial = await evaluateMetahubPublicationForkUpdatePreview(
        executor,
        userId,
        forkMetahubId,
        incomingPin,
        normalizeRuntimeManifestMetadata
    )
    if (initial.preview.previewFingerprint !== expectedPreviewFingerprint) {
        throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_PREVIEW_STALE', {
            currentPreviewFingerprint: initial.preview.previewFingerprint,
            blockers: initial.preview.blockers
        })
    }
    if (initial.preview.blockers.length > 0) {
        throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_UPDATE_BLOCKED', {
            currentPreviewFingerprint: initial.preview.previewFingerprint,
            blockers: initial.preview.blockers
        })
    }

    const { origin, branch, incoming, currentTargetSnapshot } = initial
    if (typeof branch._uplVersion !== 'number') throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_TARGET_BRANCH_INVALID')
    const restoreSnapshot: MetahubSnapshot = {
        ...incoming.snapshot,
        metahubId: forkMetahubId,
        // Settings belong to the fork and are deliberately retained across a source update.
        settings: currentTargetSnapshot.settings
    }
    const restoreService = createPoolSnapshotRestoreService(branch.schemaName, normalizeRuntimeManifestMetadata)
    let committedBranchVersion = 0
    let mutationOrigin: MetahubPublicationForkOriginRow | null = null
    let mutationBranch: MetahubBranchRow | null = null
    let mutationIncoming: MetahubPublicationForkSnapshot | null = null

    try {
        await restoreService.restoreFromSnapshotWithMappings(forkMetahubId, restoreSnapshot, userId, {
            isolationLevel: 'serializable',
            beforeRestore: async (transactionExecutor) => {
                await lockMetahubSourceGraph(transactionExecutor)
                if (!(await lockMetahubPublicationForkUpdateMetahub(transactionExecutor, forkMetahubId))) {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_TARGET_UNAVAILABLE')
                }
                const lockedOrigin = await findMetahubPublicationForkOriginForUpdate(transactionExecutor, forkMetahubId)
                if (!lockedOrigin) throw new MetahubPublicationForkUpdateError(409, 'METAHUB_PUBLICATION_FORK_ORIGIN_MISSING')
                if (!(await lockMetahubPublicationForkUpdateBranch(transactionExecutor, forkMetahubId, lockedOrigin.targetBranchId))) {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_TARGET_UNAVAILABLE')
                }
                const lockedBranch = await findBranchByIdAndMetahub(transactionExecutor, lockedOrigin.targetBranchId, forkMetahubId)
                if (!lockedBranch) throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_TARGET_UNAVAILABLE')
                await acquireMetahubLayoutGraphLock(transactionExecutor, lockedBranch.schemaName)

                const revalidated = await evaluateMetahubPublicationForkUpdatePreview(
                    transactionExecutor,
                    userId,
                    forkMetahubId,
                    incomingPin,
                    normalizeRuntimeManifestMetadata
                )
                if (revalidated.preview.previewFingerprint !== expectedPreviewFingerprint) {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_PREVIEW_STALE', {
                        currentPreviewFingerprint: revalidated.preview.previewFingerprint,
                        blockers: revalidated.preview.blockers
                    })
                }
                if (revalidated.preview.blockers.length > 0) {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_UPDATE_BLOCKED', {
                        currentPreviewFingerprint: revalidated.preview.previewFingerprint,
                        blockers: revalidated.preview.blockers
                    })
                }
                if (
                    lockedOrigin.id !== origin.id ||
                    lockedOrigin.version !== origin.version ||
                    lockedOrigin.publicationId !== incomingPin.publicationId ||
                    revalidated.incoming.publicationId !== incomingPin.publicationId ||
                    revalidated.incoming.publicationVersionId !== incomingPin.publicationVersionId ||
                    revalidated.incoming.snapshotHash !== incomingPin.snapshotHash
                ) {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_PREVIEW_STALE', {
                        currentPreviewFingerprint: revalidated.preview.previewFingerprint,
                        blockers: revalidated.preview.blockers
                    })
                }

                mutationOrigin = lockedOrigin
                mutationBranch = lockedBranch
                mutationIncoming = revalidated.incoming
            },
            beforeCommit: async (transactionExecutor, restoredIdMaps) => {
                if (!mutationOrigin || !mutationBranch || !mutationIncoming || typeof mutationBranch._uplVersion !== 'number') {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_UPDATE_MUTATION_CONTEXT_MISSING')
                }
                const missingEntityMappings = Object.keys(mutationIncoming.snapshot.entities).some(
                    (sourceEntityId) => !restoredIdMaps.entityIds[sourceEntityId]
                )
                if (missingEntityMappings) {
                    throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_UPDATE_RESTORE_MAPPING_INCOMPLETE')
                }

                const updatedTargetSnapshot = await loadTargetBranchSnapshot(
                    transactionExecutor,
                    userId,
                    forkMetahubId,
                    mutationBranch,
                    normalizeRuntimeManifestMetadata
                )
                const updatedTargetFingerprint = computeSnapshotHash(updatedTargetSnapshot as unknown as Record<string, unknown>)
                const update = await applyMetahubPublicationForkUpdateInTransaction(transactionExecutor, {
                    forkMetahubId,
                    targetBranchId: mutationBranch.id,
                    expectedBranchVersion: mutationBranch._uplVersion,
                    originId: mutationOrigin.id,
                    expectedOriginVersion: mutationOrigin.version,
                    sourceMetahubId: mutationOrigin.sourceMetahubId,
                    publicationId: mutationOrigin.publicationId,
                    expectedBasePublicationVersionId: mutationOrigin.publicationVersionId,
                    expectedBaseSnapshotHash: mutationOrigin.sourceSnapshotHash,
                    expectedSourceGraphFingerprint: mutationOrigin.sourceGraphFingerprint,
                    expectedBaseSnapshotFingerprint: mutationOrigin.baseSnapshotFingerprint,
                    publicationVersionId: mutationIncoming.publicationVersionId,
                    publicationVersionNumber: mutationIncoming.publicationVersionNumber,
                    sourceSnapshotHash: mutationIncoming.snapshotHash,
                    sourceGraphFingerprint: fingerprintMetahubPublicationSourceGraph(mutationIncoming.sourceGraph),
                    sourceToForkIds: {
                        entityIds: restoredIdMaps.entityIds,
                        playCanvasProjectIds: restoredIdMaps.playCanvasProjectIds,
                        playCanvasSceneIds: restoredIdMaps.playCanvasSceneIds,
                        runtimeManifestChecksums: restoredIdMaps.runtimeManifestChecksums
                    },
                    baseSnapshotFingerprint: updatedTargetFingerprint,
                    userId
                })
                committedBranchVersion = update.branchVersion
            }
        })
    } catch (error) {
        if (error instanceof MetahubPublicationForkUpdateError) throw error
        if (error instanceof Error && error.message === 'METAHUB_FORK_TARGET_BRANCH_CHANGED') {
            throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_PREVIEW_STALE')
        }
        if (error instanceof Error && error.message === 'METAHUB_PUBLICATION_FORK_ORIGIN_CHANGED') {
            throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_PREVIEW_STALE')
        }
        throw error
    }

    if (committedBranchVersion <= 0) throw new MetahubPublicationForkUpdateError(409, 'METAHUB_FORK_UPDATE_COMMIT_HOOK_MISSING')
    return {
        applied: true,
        code: 'METAHUB_FORK_UPDATE_APPLIED',
        previewFingerprint: expectedPreviewFingerprint,
        publicationId: incomingPin.publicationId,
        publicationVersionId: incomingPin.publicationVersionId,
        snapshotHash: incomingPin.snapshotHash,
        targetBranchVersion: committedBranchVersion,
        blockers: []
    }
}
