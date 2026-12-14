import { createHash } from 'crypto'
import {
    applicationTemplateKeySchema,
    applicationLayoutWidgetKeySchema,
    decodeLayoutConfigEnvelope,
    decodeWidgetConfigEnvelope,
    encodeLayoutConfigEnvelope,
    encodeWidgetConfigEnvelope,
    getLayoutZoneSettingDefault,
    parseApplicationLayoutConfig,
    parseApplicationLayoutWidgetConfig
} from '@universo-react/types'
import { createLocalizedContent, getCodenamePrimary, isUuidV7, validateSnapshotLayoutIdentities } from '@universo-react/utils'
import {
    assertSupportedModuleSdkApiVersion,
    findDisallowedModuleCapabilities,
    isKnownModuleAttachmentKind,
    isModuleAttachmentKind,
    MODULE_AUTHORING_SOURCE_KINDS,
    MODULE_ROLES,
    MODULE_SOURCE_KINDS,
    SHARED_ENTITY_KIND_TO_POOL_KIND,
    SHARED_POOL_TO_ENTITY_KIND,
    SHARED_POOL_TO_TARGET_KIND,
    isEnabledCapabilityConfig,
    normalizeLedgerConfigFromConfig,
    normalizeModuleCapabilities,
    normalizeModulePackageImports,
    normalizePageBlockContentForStorage,
    supportsLedgerSchema,
    validateLedgerConfigReferences,
    type BlockContentCapabilityConfig,
    type ModuleManifest,
    type ModuleAttachmentKind,
    type ModuleRole,
    type ModuleSourceKind,
    type PageBlockContentValidationOptions,
    type SharedEntityKind,
    type SharedObjectKind
} from '@universo-react/types'
import type {
    MetahubEntityTypeDefinitionSnapshot,
    MetahubSnapshot,
    MetahubSettingSnapshot,
    MetaEntitySnapshot,
    MetaFieldSnapshot
} from '../../publications/services/SnapshotSerializer'
import { ensureCodenameValue } from '../../shared/codename'
import { MetahubValidationError } from '../../shared/domainErrors'
import { toJsonbValue } from '../../shared/jsonb'
import { SHARED_CONTAINER_DESCRIPTORS } from '../../shared/services/sharedContainerDescriptors'
import { resolveWidgetTableName } from '../../templates/services/widgetTableResolver'
import { qSchemaTable } from '@universo-react/database'
import { createLogger } from '../../../utils/logger'
import { withAdvisoryLock, type DbExecutor } from '@universo-react/utils/database'
import { replaceMetahubPackagesFromSnapshot } from '../../../persistence'
import {
    assertSafeRelativeModulePath,
    computeModuleSourceChecksum,
    ModuleSourceFileService
} from '../../modules/services/ModuleSourceFileService'
import { metahubModulesStorageColumnsAvailable } from '../../modules/services/modulesStore'
import { PlayCanvasProjectFileService } from '../../playcanvas-projects/services/PlayCanvasProjectFileService'
import {
    PlayCanvasProjectSnapshotService,
    type PlayCanvasProjectSnapshotRestoreResult,
    type RestoredPlayCanvasProjectFileBackup,
    type StalePlayCanvasProjectFileCandidate
} from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import {
    projectPlayCanvasRuntimeManifestsInSnapshot,
    type PlayCanvasRuntimeManifestMetadataNormalizer
} from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import {
    createSnapshotRestoreExecutor,
    ensureSnapshotRestoreObjectSystemComponentsSeed,
    normalizeSnapshotRestoreDatabase,
    readSnapshotRestorePlatformSystemComponentsPolicy,
    withSnapshotRestoreAdvisoryLock,
    type SnapshotRestoreDatabase,
    type SnapshotRestoreDatabaseInput,
    type SnapshotRestoreTransaction
} from '../../ddl/snapshotRestoreAdapter'
import { buildPlayCanvasMetahubLifecycleLockKey } from '../../playcanvas-projects/services/playCanvasLifecycleLocks'
import type { MetahubSchemaService } from './MetahubSchemaService'
import { acquireMetahubLayoutGraphLock } from '../../layouts/layoutGraphLocks'
import {
    validateSnapshotLayoutLineage,
    validateSnapshotLayoutNeutralMetadata,
    validateSnapshotWidgetPlacements
} from '../../shared/snapshotLayouts'

const log = createLogger('SnapshotRestoreService')

export interface SnapshotRestoreIdMaps {
    readonly entityIds: Readonly<Record<string, string>>
    readonly playCanvasProjectIds: Readonly<Record<string, string>>
    readonly playCanvasSceneIds: Readonly<Record<string, string>>
    readonly runtimeManifestChecksums: Readonly<Record<string, string>>
}

export interface SnapshotRestoreTransactionHooks {
    isolationLevel?: 'serializable'
    beforeRestore?: (executor: DbExecutor) => Promise<void>
    beforeCommit?: (executor: DbExecutor, restoredIdMaps: SnapshotRestoreIdMaps) => Promise<void>
}

const emptySnapshotRestoreIdMaps = (): SnapshotRestoreIdMaps => ({
    entityIds: {},
    playCanvasProjectIds: {},
    playCanvasSceneIds: {},
    runtimeManifestChecksums: {}
})

type SnapshotModule = NonNullable<MetahubSnapshot['modules']>[number] & {
    sourceCode?: string
    sourceStorage?: {
        mode?: string
        path?: string | null
        checksum?: string | null
        content?: string | null
    }
}

type SharedEntityIdMaps = Record<SharedEntityKind, Map<string, string>>

interface RestoredModuleSourceBackup {
    sourcePath: string
    previousSourceCode: string | null
    writtenChecksum: string | null
}

interface StaleModuleSourceCandidate {
    sourcePath: string
    sourceChecksum: string | null
}

const getModuleCodenameText = (codename: SnapshotModule['codename']): string => getCodenamePrimary(codename) ?? '[unknown]'

const isGeneralModuleScope = (attachedToKind: string, attachedToId: string | null): boolean =>
    attachedToKind === 'general' && attachedToId === null

const isNullableModuleScope = (attachedToKind: string): boolean => attachedToKind === 'metahub' || attachedToKind === 'general'

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const validateSnapshotActionIdentities = (snapshot: MetahubSnapshot): void => {
    if (!isRecord(snapshot) || !isRecord(snapshot.entities)) {
        throw new MetahubValidationError('Metahub snapshot entities must be an object')
    }

    const actionIds = new Set<string>()
    const eventBindingIds = new Set<string>()
    for (const [entityId, rawEntity] of Object.entries(snapshot.entities)) {
        if (!isRecord(rawEntity)) {
            throw new MetahubValidationError('Metahub snapshot entity entry is invalid', { entityId })
        }

        const actions = rawEntity.actions
        if (actions !== undefined && !Array.isArray(actions)) {
            throw new MetahubValidationError('Metahub snapshot entity actions must be an array', { entityId })
        }
        for (const action of actions ?? []) {
            if (!isRecord(action) || typeof action.id !== 'string' || action.id.length === 0) {
                throw new MetahubValidationError('Metahub snapshot action identity is invalid', { entityId })
            }
            if (actionIds.has(action.id)) {
                throw new MetahubValidationError('Metahub snapshot contains duplicate action ids', { actionId: action.id })
            }
            actionIds.add(action.id)
        }

        const eventBindings = rawEntity.eventBindings
        if (eventBindings !== undefined && !Array.isArray(eventBindings)) {
            throw new MetahubValidationError('Metahub snapshot event bindings must be an array', { entityId })
        }
        for (const binding of eventBindings ?? []) {
            if (!isRecord(binding) || typeof binding.id !== 'string' || binding.id.length === 0) {
                throw new MetahubValidationError('Metahub snapshot event binding identity is invalid', { entityId })
            }
            if (eventBindingIds.has(binding.id)) {
                throw new MetahubValidationError('Metahub snapshot contains duplicate event binding ids', { bindingId: binding.id })
            }
            eventBindingIds.add(binding.id)
        }
    }
}

const createRestoredModuleChecksum = (sourceCode: string, manifest: ModuleManifest): string =>
    createHash('sha256').update(sourceCode).update(JSON.stringify(manifest)).digest('hex')

const getEntityCodenameText = (codename: MetaEntitySnapshot['codename']): string => {
    if (typeof codename === 'string') return codename
    return getCodenamePrimary(codename) ?? '[unknown]'
}

const getFieldCodenameText = (codename: MetaFieldSnapshot['codename']): string => {
    if (typeof codename === 'string') return codename
    return getCodenamePrimary(codename) ?? '[unknown]'
}

const getSafeErrorCode = (error: unknown): string => (error instanceof Error && error.name ? error.name : 'UNKNOWN_ERROR')

const buildPageBlockContentValidationOptions = (component: Partial<BlockContentCapabilityConfig>): PageBlockContentValidationOptions => ({
    allowedBlockTypes: component.allowedBlockTypes,
    maxBlocks: component.maxBlocks
})

const resolveSnapshotPersistedId = (value: unknown, kind: 'enumeration value' | 'element', scope: string): string | undefined => {
    if (value === undefined || value === null || value === '') {
        return undefined
    }

    if (!isUuidV7(value)) {
        throw new MetahubValidationError(`Snapshot ${kind} id must be a UUID v7`, {
            kind,
            scope,
            value: typeof value === 'string' ? value : typeof value
        })
    }

    return value
}

/**
 * Restores metahub branch schema entities from a MetahubSnapshot.
 *
 * Follows the TemplateSeedExecutor 3-pass creation order to satisfy FK constraints:
 *   Pass 1 — Entities (hubs, objects, sets, enumerations) + system components
 *   Pass 2 — Constants (for sets)
 *   Pass 3 — Components + children → enum values → elements
 *   Final  — Layouts + zone widgets
 *
 * All operations run within a single DDL-adapter transaction for atomicity.
 */
export class SnapshotRestoreService {
    private readonly database: SnapshotRestoreDatabase
    private readonly schemaName: string
    private readonly moduleSourceFileService: ModuleSourceFileService
    private readonly playCanvasProjectFileService: PlayCanvasProjectFileService
    private readonly playCanvasProjectSnapshotService: PlayCanvasProjectSnapshotService
    private readonly createScopedPlayCanvasProjectSnapshotService: (executor: DbExecutor) => PlayCanvasProjectSnapshotService
    private readonly normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer

    constructor(
        database: SnapshotRestoreDatabaseInput,
        schemaName: string,
        moduleSourceFileService = new ModuleSourceFileService(),
        playCanvasProjectFileService = new PlayCanvasProjectFileService(),
        playCanvasProjectSnapshotService?: PlayCanvasProjectSnapshotService,
        normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
    ) {
        this.database = normalizeSnapshotRestoreDatabase(database)
        this.schemaName = schemaName
        this.moduleSourceFileService = moduleSourceFileService
        this.playCanvasProjectFileService = playCanvasProjectFileService
        this.normalizeRuntimeManifestMetadata = normalizeRuntimeManifestMetadata
        const schemaService = {
            ensureSchema: async () => schemaName
        } as unknown as MetahubSchemaService
        this.playCanvasProjectSnapshotService =
            playCanvasProjectSnapshotService ??
            new PlayCanvasProjectSnapshotService(
                this.database.executor,
                schemaService,
                playCanvasProjectFileService,
                normalizeRuntimeManifestMetadata
            )
        this.createScopedPlayCanvasProjectSnapshotService = playCanvasProjectSnapshotService
            ? () => this.playCanvasProjectSnapshotService
            : (executor) =>
                  new PlayCanvasProjectSnapshotService(
                      executor,
                      schemaService,
                      playCanvasProjectFileService,
                      normalizeRuntimeManifestMetadata
                  )
    }

    async restoreFromSnapshot(metahubId: string, snapshot: MetahubSnapshot, userId: string): Promise<void> {
        await this.restoreFromSnapshotWithMappings(metahubId, snapshot, userId)
    }

    async restoreFromSnapshotWithMappings(
        metahubId: string,
        snapshot: MetahubSnapshot,
        userId: string,
        transactionHooks?: SnapshotRestoreTransactionHooks
    ): Promise<SnapshotRestoreIdMaps> {
        const playCanvasChecksumProjection = snapshot.playcanvasProjects
            ? projectPlayCanvasRuntimeManifestsInSnapshot(snapshot.playcanvasProjects, this.normalizeRuntimeManifestMetadata)
                  .originalToProjectedChecksums
            : new Map<string, string>()
        snapshot = projectPlayCanvasRuntimeManifestsInSnapshot(snapshot, this.normalizeRuntimeManifestMetadata).snapshot

        // Validate template-specific layout data before any destructive table
        // replacement. Dashboard snapshots keep their existing restore rules.
        validateSnapshotLayoutIdentities(snapshot)
        validateSnapshotLayoutLineage(snapshot)
        try {
            validateSnapshotLayoutNeutralMetadata(snapshot)
        } catch (error) {
            if (error instanceof MetahubValidationError) throw error
            throw new MetahubValidationError('Metahub snapshot layout metadata is invalid', {
                operation: 'layout-neutral-metadata-preflight'
            })
        }
        validateSnapshotWidgetPlacements(snapshot)
        validateSnapshotActionIdentities(snapshot)
        const restoredModuleSourceBackups: RestoredModuleSourceBackup[] = []
        const restoredPlayCanvasFileBackups: RestoredPlayCanvasProjectFileBackup[] = []
        const staleModuleSourceCandidates = new Map<string, StaleModuleSourceCandidate>()
        const shouldRestorePlayCanvasProjects = snapshot.playcanvasProjects !== undefined
        let stalePlayCanvasFileCandidates = new Map<string, StalePlayCanvasProjectFileCandidate>()
        let restoredIdMaps = emptySnapshotRestoreIdMaps()
        const lifecycleLockKey = buildPlayCanvasMetahubLifecycleLockKey(metahubId)
        try {
            await this.database.transaction(async (trx) => {
                if (transactionHooks?.isolationLevel === 'serializable') {
                    await trx.raw('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE')
                }
                await withSnapshotRestoreAdvisoryLock(trx, lifecycleLockKey, async (transactionExecutor) => {
                    await transactionHooks?.beforeRestore?.(transactionExecutor)
                    const scopedPlayCanvasProjectSnapshotService = this.createScopedPlayCanvasProjectSnapshotService(transactionExecutor)
                    await this.recoverSnapshotRestorePlayCanvasFiles(metahubId, transactionExecutor, scopedPlayCanvasProjectSnapshotService)
                    stalePlayCanvasFileCandidates = shouldRestorePlayCanvasProjects
                        ? await scopedPlayCanvasProjectSnapshotService.collectStoredLocalFileCandidates(metahubId, this.schemaName)
                        : new Map<string, StalePlayCanvasProjectFileCandidate>()

                    await this.restoreEntityTypeDefinitions(trx, snapshot, userId)

                    // oldEntityId → newEntityId
                    const entityIdMap = await this.restoreEntities(trx, snapshot, userId)

                    // oldConstantId → newConstantId
                    const constantIdMap = await this.restoreConstants(trx, snapshot, entityIdMap, userId)

                    const componentIdMap = await this.restoreComponents(trx, snapshot, entityIdMap, constantIdMap, userId)
                    await this.restoreEnumerationValues(trx, snapshot, entityIdMap, userId)
                    const sharedEntityIdMaps = await this.restoreSharedEntities(trx, snapshot, entityIdMap, constantIdMap, userId)
                    await this.restoreSharedEntityOverrides(trx, snapshot, entityIdMap, sharedEntityIdMaps, userId)
                    await this.restoreElements(trx, snapshot, entityIdMap, userId)
                    const moduleIdMap = await this.restoreModules(
                        trx,
                        metahubId,
                        snapshot,
                        entityIdMap,
                        componentIdMap,
                        userId,
                        restoredModuleSourceBackups,
                        staleModuleSourceCandidates
                    )
                    const playCanvasRestoreResult = shouldRestorePlayCanvasProjects
                        ? await scopedPlayCanvasProjectSnapshotService.restoreSnapshot({
                              trx,
                              metahubId,
                              schemaName: this.schemaName,
                              snapshot: snapshot.playcanvasProjects,
                              moduleIdMap,
                              entityIdMap,
                              userId,
                              restoredFileBackups: restoredPlayCanvasFileBackups
                          })
                        : {
                              projectIdMap: new Map<string, string>(),
                              sceneIdMap: new Map<string, string>(),
                              runtimeManifestChecksumMap: new Map<string, string>()
                          }
                    const playCanvasProjectIdMap = playCanvasRestoreResult.projectIdMap
                    const actionIdMap = await this.restoreActions(trx, snapshot, entityIdMap, moduleIdMap, userId)
                    await this.restoreEventBindings(trx, snapshot, entityIdMap, actionIdMap, userId)
                    // Layout restore replaces the complete graph. Serialize it
                    // with authoring mutations and publication snapshot reads.
                    await acquireMetahubLayoutGraphLock(transactionExecutor, this.schemaName)
                    await this.restoreLayouts(trx, snapshot, entityIdMap, userId, playCanvasRestoreResult)
                    await this.restoreSettings(trx, snapshot, userId)
                    await this.restorePackages(trx, metahubId, snapshot, userId, playCanvasProjectIdMap)
                    // Entities are inserted before PlayCanvas projects are restored, so
                    // their `config.projectBinding.projectId` still points at the source
                    // project id. Remap it now that the new project ids are known.
                    await this.remapEntityProjectBindingReferences(trx, snapshot, entityIdMap, playCanvasProjectIdMap, userId)

                    const projectedIdMaps: SnapshotRestoreIdMaps = {
                        entityIds: Object.fromEntries(entityIdMap),
                        playCanvasProjectIds: Object.fromEntries(playCanvasRestoreResult.projectIdMap),
                        playCanvasSceneIds: Object.fromEntries(playCanvasRestoreResult.sceneIdMap),
                        runtimeManifestChecksums: Object.fromEntries(playCanvasRestoreResult.runtimeManifestChecksumMap)
                    }
                    const runtimeManifestChecksums = Object.fromEntries(
                        [...playCanvasChecksumProjection].map(([sourceChecksum, projectedChecksum]) => {
                            const targetChecksum = projectedIdMaps.runtimeManifestChecksums[projectedChecksum]
                            if (!targetChecksum) throw new Error('SNAPSHOT_RESTORE_RUNTIME_MANIFEST_CHECKSUM_MAPPING_MISSING')
                            return [sourceChecksum, targetChecksum]
                        })
                    )
                    restoredIdMaps = { ...projectedIdMaps, runtimeManifestChecksums }
                    await transactionHooks?.beforeCommit?.(transactionExecutor, restoredIdMaps)
                })
            })
        } catch (error) {
            try {
                await withAdvisoryLock(this.database.executor, lifecycleLockKey, async (cleanupExecutor) => {
                    for (const backup of restoredModuleSourceBackups.reverse()) {
                        try {
                            if (!(await this.isCurrentRestoredModuleSource(metahubId, backup))) {
                                continue
                            }
                            if (backup.previousSourceCode === null) {
                                await this.moduleSourceFileService.delete({ metahubId, branchSlug: this.schemaName }, backup.sourcePath, {
                                    expectedCurrentChecksum: backup.writtenChecksum
                                })
                            } else {
                                const current = await this.moduleSourceFileService.stat(
                                    { metahubId, branchSlug: this.schemaName },
                                    backup.sourcePath
                                )
                                if (!current.exists || current.checksum !== backup.writtenChecksum) continue
                                await this.moduleSourceFileService.write(
                                    { metahubId, branchSlug: this.schemaName },
                                    backup.sourcePath,
                                    backup.previousSourceCode,
                                    { expectedCurrentChecksum: backup.writtenChecksum }
                                )
                            }
                        } catch (rollbackError) {
                            log.warn('Failed to roll back module source file during snapshot restore rollback', {
                                code: 'SNAPSHOT_RESTORE_MODULE_SOURCE_ROLLBACK_FAILED',
                                errorCode: getSafeErrorCode(rollbackError),
                                resource: 'module-source'
                            })
                        }
                    }
                    await this.recoverSnapshotRestorePlayCanvasFiles(
                        metahubId,
                        cleanupExecutor,
                        this.createScopedPlayCanvasProjectSnapshotService(cleanupExecutor),
                        restoredPlayCanvasFileBackups
                    )
                })
            } catch (rollbackLockError) {
                log.warn('Failed to acquire PlayCanvas lifecycle lock for snapshot restore rollback', {
                    code: 'SNAPSHOT_RESTORE_ROLLBACK_LOCK_FAILED',
                    errorCode: getSafeErrorCode(rollbackLockError),
                    resource: 'playcanvas-lifecycle'
                })
            }
            throw error
        }

        if (
            shouldRestorePlayCanvasProjects ||
            staleModuleSourceCandidates.size > 0 ||
            stalePlayCanvasFileCandidates.size > 0 ||
            restoredPlayCanvasFileBackups.length > 0
        ) {
            await withAdvisoryLock(this.database.executor, lifecycleLockKey, async (cleanupExecutor) => {
                await this.recoverSnapshotRestorePlayCanvasFiles(
                    metahubId,
                    cleanupExecutor,
                    this.createScopedPlayCanvasProjectSnapshotService(cleanupExecutor),
                    restoredPlayCanvasFileBackups
                )
                if (staleModuleSourceCandidates.size > 0) {
                    await this.deleteStaleModuleSourceFiles(metahubId, staleModuleSourceCandidates, cleanupExecutor)
                }
                if (stalePlayCanvasFileCandidates.size > 0 || restoredPlayCanvasFileBackups.length > 0) {
                    await this.deleteStalePlayCanvasProjectFiles(
                        metahubId,
                        stalePlayCanvasFileCandidates,
                        restoredPlayCanvasFileBackups,
                        this.createScopedPlayCanvasProjectSnapshotService(cleanupExecutor)
                    )
                }
            })
        }

        return restoredIdMaps
    }

    private async deleteStaleModuleSourceFiles(
        metahubId: string,
        sourceCandidates: Map<string, StaleModuleSourceCandidate>,
        cleanupExecutor: DbExecutor
    ): Promise<void> {
        const currentReferences = await this.listCurrentModuleSourcePaths(cleanupExecutor)
        for (const sourcePath of currentReferences) {
            sourceCandidates.delete(sourcePath)
        }

        for (const candidate of sourceCandidates.values()) {
            try {
                if (!(await this.isCurrentSourceChecksum(metahubId, candidate.sourcePath, candidate.sourceChecksum))) {
                    log.warn('Skipped stale file-backed module source cleanup because the external source changed', {
                        code: 'SNAPSHOT_RESTORE_STALE_MODULE_SOURCE_CHANGED',
                        resource: 'module-source'
                    })
                    continue
                }
                await this.moduleSourceFileService.delete({ metahubId, branchSlug: this.schemaName }, candidate.sourcePath, {
                    expectedCurrentChecksum: candidate.sourceChecksum
                })
            } catch (error) {
                log.warn('Failed to clean up stale file-backed module source after snapshot restore', {
                    code: 'SNAPSHOT_RESTORE_STALE_MODULE_SOURCE_CLEANUP_FAILED',
                    errorCode: getSafeErrorCode(error),
                    resource: 'module-source'
                })
            }
        }
    }

    private async listCurrentModuleSourcePaths(exec: DbExecutor): Promise<Set<string>> {
        const rows = await exec.query<{ source_path?: string | null }>(
            `SELECT source_path
             FROM ${qSchemaTable(this.schemaName, '_mhb_modules')}
             WHERE storage_mode = $1
               AND source_path IS NOT NULL
               AND COALESCE(_upl_deleted, false) = false
               AND COALESCE(_mhb_deleted, false) = false`,
            ['file']
        )
        return new Set(rows.flatMap((row) => (typeof row.source_path === 'string' && row.source_path.length > 0 ? [row.source_path] : [])))
    }

    private async isCurrentRestoredModuleSource(metahubId: string, backup: RestoredModuleSourceBackup): Promise<boolean> {
        return this.isCurrentSourceChecksum(metahubId, backup.sourcePath, backup.writtenChecksum)
    }

    private async recoverSnapshotRestorePlayCanvasFiles(
        metahubId: string,
        executor: DbExecutor,
        snapshotService: PlayCanvasProjectSnapshotService,
        restoredFiles: readonly RestoredPlayCanvasProjectFileBackup[] = []
    ): Promise<void> {
        await this.playCanvasProjectFileService.recoverSnapshotRestoreWrites(
            { metahubId, branchSlug: this.schemaName },
            async (sourcePath) => {
                const references = await snapshotService.collectCurrentLocalFileReferences(this.schemaName, [sourcePath], executor)
                return references.get(sourcePath) ?? []
            },
            restoredFiles.map((file) => file.recoveryOperationId)
        )
    }

    private async deleteStalePlayCanvasProjectFiles(
        metahubId: string,
        sourceCandidates: Map<string, StalePlayCanvasProjectFileCandidate>,
        restoredFiles: RestoredPlayCanvasProjectFileBackup[],
        snapshotService = this.playCanvasProjectSnapshotService
    ): Promise<void> {
        if (sourceCandidates.size === 0 && restoredFiles.length === 0) {
            return
        }
        // Re-read durable references after the restore transaction. A path that
        // was stale at collection time may have become active during restore;
        // never remove a file that is referenced by the committed snapshot.
        const currentReferences = await snapshotService.collectStoredLocalFileCandidates(metahubId, this.schemaName)
        if (currentReferences) {
            for (const sourcePath of currentReferences.keys()) {
                sourceCandidates.delete(sourcePath)
            }
        }
        for (const restored of restoredFiles) {
            sourceCandidates.delete(restored.sourcePath)
        }

        for (const candidate of sourceCandidates.values()) {
            try {
                if (!(await this.isCurrentPlayCanvasFileChecksum(metahubId, candidate.sourcePath, candidate.checksum))) {
                    log.warn('Skipped stale PlayCanvas project file cleanup because the external file changed', {
                        code: 'SNAPSHOT_RESTORE_STALE_PLAYCANVAS_FILE_CHANGED',
                        resource: 'playcanvas-project-file'
                    })
                    continue
                }
                await this.playCanvasProjectFileService.delete({ metahubId, branchSlug: this.schemaName }, candidate.sourcePath, {
                    expectedCurrentChecksum: candidate.checksum
                })
            } catch (error) {
                log.warn('Failed to clean up stale PlayCanvas project file after snapshot restore', {
                    code: 'SNAPSHOT_RESTORE_STALE_PLAYCANVAS_FILE_CLEANUP_FAILED',
                    errorCode: getSafeErrorCode(error),
                    resource: 'playcanvas-project-file'
                })
            }
        }
    }

    private async isCurrentPlayCanvasFileChecksum(
        metahubId: string,
        sourcePath: string,
        expectedChecksum: string | null
    ): Promise<boolean> {
        if (!expectedChecksum) {
            return false
        }
        try {
            const current = await this.playCanvasProjectFileService.read({ metahubId, branchSlug: this.schemaName }, sourcePath)
            return current.checksum === expectedChecksum
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                return false
            }
            throw error
        }
    }

    private async isCurrentSourceChecksum(metahubId: string, sourcePath: string, expectedSourceChecksum: string | null): Promise<boolean> {
        if (!expectedSourceChecksum) {
            return false
        }
        try {
            const current = await this.moduleSourceFileService.read({ metahubId, branchSlug: this.schemaName }, sourcePath)
            return current.checksum === expectedSourceChecksum
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                return false
            }
            throw error
        }
    }

    private async restorePackages(
        qb: SnapshotRestoreTransaction,
        metahubId: string,
        snapshot: MetahubSnapshot,
        userId: string,
        playCanvasProjectIdMap: Map<string, string>
    ): Promise<void> {
        if (!Array.isArray(snapshot.packages)) {
            return
        }

        const packages = snapshot.packages.map((item) => {
            if (!item || typeof item.packageName !== 'string' || typeof item.version !== 'string') {
                throw new Error('Metahub snapshot contains an invalid package dependency')
            }
            const config = item.config
            if (config?.kind !== 'display') {
                return item
            }
            const defaultProjectId = config.playcanvasProject?.defaultProjectId
            if (!defaultProjectId) {
                return item
            }
            const remappedProjectId = playCanvasProjectIdMap.get(defaultProjectId)
            if (!remappedProjectId) {
                throw new MetahubValidationError('Metahub snapshot package config references a missing PlayCanvas project', {
                    messageCode: 'playcanvas.snapshot.missingPackageDefaultProjectReference',
                    packageName: item.packageName,
                    sourceId: defaultProjectId
                })
            }
            return {
                ...item,
                config: {
                    ...config,
                    playcanvasProject: {
                        ...config.playcanvasProject,
                        defaultProjectId: remappedProjectId
                    }
                }
            }
        })

        await replaceMetahubPackagesFromSnapshot(createSnapshotRestoreExecutor(qb), {
            metahubId,
            packages,
            userId
        })
    }

    /**
     * Remaps `config.projectBinding.projectId` on restored "Projects" entity
     * instances from the source project id to the freshly-restored project id.
     * The restore inserts entities before PlayCanvas projects, so this runs as a
     * post-pass once `playCanvasProjectIdMap` is populated. `projectCodename` is
     * stable across restore and left untouched (it is the canonical reference).
     */
    private async remapEntityProjectBindingReferences(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        playCanvasProjectIdMap: Map<string, string>,
        userId: string
    ): Promise<void> {
        if (playCanvasProjectIdMap.size === 0) {
            return
        }
        const now = new Date()
        for (const [oldEntityId, entity] of Object.entries(snapshot.entities ?? {})) {
            const binding = (entity.config as { projectBinding?: { projectId?: unknown } } | undefined)?.projectBinding
            const sourceProjectId = typeof binding?.projectId === 'string' ? binding.projectId : null
            if (!sourceProjectId) {
                continue
            }
            const remappedProjectId = playCanvasProjectIdMap.get(sourceProjectId)
            if (!remappedProjectId || remappedProjectId === sourceProjectId) {
                continue
            }
            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId) {
                continue
            }
            await qb
                .withSchema(this.schemaName)
                .from('_mhb_objects')
                .where({ id: newEntityId })
                .update({
                    config: qb.raw(`jsonb_set(config, '{projectBinding,projectId}', to_jsonb(?::text), false)`, [remappedProjectId]),
                    _upl_updated_at: now,
                    _upl_updated_by: userId
                })
        }
    }

    private async restoreSettings(qb: SnapshotRestoreTransaction, snapshot: MetahubSnapshot, userId: string): Promise<void> {
        const settings = (snapshot.settings ?? []).filter(
            (setting): setting is MetahubSettingSnapshot =>
                typeof setting?.key === 'string' &&
                setting.key.trim().length > 0 &&
                Boolean(setting.value) &&
                typeof setting.value === 'object' &&
                !Array.isArray(setting.value)
        )
        if (settings.length === 0) {
            return
        }

        const now = new Date()
        for (const setting of settings) {
            const row = {
                key: setting.key.trim(),
                value: toJsonbValue(setting.value),
                _upl_updated_at: now,
                _upl_updated_by: userId,
                _mhb_deleted: false,
                _mhb_deleted_at: null,
                _mhb_deleted_by: null,
                _upl_deleted: false,
                _upl_deleted_at: null,
                _upl_deleted_by: null
            }
            const existing = await qb.withSchema(this.schemaName).from('_mhb_settings').where({ key: row.key }).first<{ id: string }>()

            if (existing?.id) {
                await qb
                    .withSchema(this.schemaName)
                    .from('_mhb_settings')
                    .where({ id: existing.id })
                    .update({
                        ...row,
                        _upl_version: qb.raw('COALESCE(_upl_version, 1) + 1')
                    })
                continue
            }

            await qb
                .withSchema(this.schemaName)
                .from('_mhb_settings')
                .insert({
                    ...row,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_locked: false,
                    _mhb_published: true,
                    _mhb_archived: false
                })
        }
    }

    private async restoreEntityTypeDefinitions(qb: SnapshotRestoreTransaction, snapshot: MetahubSnapshot, userId: string): Promise<void> {
        const definitions = Object.values(snapshot.entityTypeDefinitions ?? {})
        if (!definitions.length) {
            return
        }

        const now = new Date()

        for (const definition of definitions) {
            const row = {
                kind_key: definition.kindKey,
                codename: ensureCodenameValue(definition.codename),
                presentation: definition.presentation ?? {},
                capabilities: definition.capabilities ?? {},
                ui_config: definition.ui ?? {},
                config: definition.config ?? {},
                _upl_updated_at: now,
                _upl_updated_by: userId,
                _mhb_published: definition.published === true,
                _mhb_archived: false,
                _mhb_deleted: false
            }
            const existing = await qb
                .withSchema(this.schemaName)
                .from('_mhb_entity_type_definitions')
                .where({ kind_key: definition.kindKey, _upl_deleted: false, _mhb_deleted: false })
                .first<{ id: string }>()

            if (existing?.id) {
                await qb
                    .withSchema(this.schemaName)
                    .from('_mhb_entity_type_definitions')
                    .where({ id: existing.id })
                    .update({
                        ...row,
                        _upl_version: qb.raw('_upl_version + 1')
                    })
                continue
            }

            await qb
                .withSchema(this.schemaName)
                .into('_mhb_entity_type_definitions')
                .insert({
                    ...row,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false
                })
        }
    }

    private createSharedEntityIdMaps(): SharedEntityIdMaps {
        return {
            component: new Map<string, string>(),
            constant: new Map<string, string>(),
            value: new Map<string, string>()
        }
    }

    private async createSharedContainer(
        qb: SnapshotRestoreTransaction,
        sharedKind: SharedObjectKind,
        userId: string,
        now: Date
    ): Promise<string> {
        const descriptor = SHARED_CONTAINER_DESCRIPTORS[sharedKind]

        const [inserted] = await qb
            .withSchema(this.schemaName)
            .into('_mhb_objects')
            .insert({
                kind: sharedKind,
                codename: ensureCodenameValue(descriptor.codename),
                table_name: null,
                presentation: {
                    name: createLocalizedContent('en', descriptor.title),
                    description: createLocalizedContent('en', descriptor.description)
                },
                config: {
                    isVirtualContainer: true,
                    sortOrder: 0,
                    sharedEntityKind: SHARED_POOL_TO_ENTITY_KIND[sharedKind],
                    targetObjectKind: SHARED_POOL_TO_TARGET_KIND[sharedKind]
                },
                _upl_created_at: now,
                _upl_created_by: userId,
                _upl_updated_at: now,
                _upl_updated_by: userId,
                _upl_version: 1,
                _upl_archived: false,
                _upl_deleted: false,
                _upl_locked: false,
                _mhb_published: false,
                _mhb_archived: false,
                _mhb_deleted: false
            })
            .returning('id')

        return inserted.id
    }

    private async restoreSharedEntities(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        constantIdMap: Map<string, string>,
        userId: string
    ): Promise<SharedEntityIdMaps> {
        const sharedEntityIdMaps = this.createSharedEntityIdMaps()
        const now = new Date()

        const sharedComponents = snapshot.sharedComponents ?? []
        const sharedFixedValues = snapshot.sharedFixedValues ?? []
        const sharedOptionValues = snapshot.sharedOptionValues ?? []

        const sharedContainerIds: Partial<Record<SharedEntityKind, string>> = {}

        if (sharedComponents.length > 0) {
            sharedContainerIds.component = await this.createSharedContainer(qb, SHARED_ENTITY_KIND_TO_POOL_KIND.component, userId, now)
        }

        if (sharedFixedValues.length > 0) {
            sharedContainerIds.constant = await this.createSharedContainer(qb, SHARED_ENTITY_KIND_TO_POOL_KIND.constant, userId, now)
        }

        if (sharedOptionValues.length > 0) {
            sharedContainerIds.value = await this.createSharedContainer(qb, SHARED_ENTITY_KIND_TO_POOL_KIND.value, userId, now)
        }

        if (sharedContainerIds.component) {
            for (const field of sharedComponents) {
                const parentId = await this.insertComponent(
                    qb,
                    sharedContainerIds.component,
                    null,
                    field,
                    entityIdMap,
                    constantIdMap,
                    sharedEntityIdMaps.component,
                    userId,
                    now
                )

                if (field.dataType === 'TABLE' && field.childFields?.length && parentId) {
                    for (const child of field.childFields) {
                        await this.insertComponent(
                            qb,
                            sharedContainerIds.component,
                            parentId,
                            child as MetaFieldSnapshot,
                            entityIdMap,
                            constantIdMap,
                            sharedEntityIdMaps.component,
                            userId,
                            now
                        )
                    }
                }
            }
        }

        if (sharedContainerIds.constant) {
            for (const constant of sharedFixedValues) {
                const [inserted] = await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_constants')
                    .insert({
                        object_id: sharedContainerIds.constant,
                        codename: ensureCodenameValue(constant.codename),
                        data_type: constant.dataType,
                        presentation: constant.presentation ?? { name: {} },
                        validation_rules: constant.validationRules ?? {},
                        ui_config: constant.uiConfig ?? {},
                        value_json: toJsonbValue(constant.value),
                        sort_order: constant.sortOrder ?? 0,
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
                    .returning('id')

                sharedEntityIdMaps.constant.set(constant.id, inserted.id)
            }
        }

        if (sharedContainerIds.value) {
            for (const value of sharedOptionValues) {
                const [inserted] = await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_values')
                    .insert({
                        object_id: sharedContainerIds.value,
                        codename: ensureCodenameValue(value.codename),
                        presentation: value.presentation ?? { name: {}, description: {} },
                        sort_order: value.sortOrder ?? 0,
                        is_default: value.isDefault ?? false,
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
                    .returning('id')

                sharedEntityIdMaps.value.set(value.id, inserted.id)
            }
        }

        return sharedEntityIdMaps
    }

    private async restoreSharedEntityOverrides(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        sharedEntityIdMaps: SharedEntityIdMaps,
        userId: string
    ): Promise<void> {
        const overrides = snapshot.sharedEntityOverrides ?? []
        if (!overrides.length) {
            return
        }

        const now = new Date()

        for (const override of overrides) {
            const newTargetObjectId = entityIdMap.get(override.targetObjectId) ?? null
            const newSharedEntityId = sharedEntityIdMaps[override.entityKind].get(override.sharedEntityId) ?? null

            if (!newTargetObjectId || !newSharedEntityId) {
                log.warn('Shared override has unresolved references, skipping restore', {
                    code: 'SNAPSHOT_RESTORE_SHARED_OVERRIDE_UNRESOLVED',
                    resource: 'shared-entity-override'
                })
                continue
            }

            await qb
                .withSchema(this.schemaName)
                .into('_mhb_shared_entity_overrides')
                .insert({
                    entity_kind: override.entityKind,
                    shared_entity_id: newSharedEntityId,
                    target_object_id: newTargetObjectId,
                    is_excluded: override.isExcluded === true,
                    is_active: typeof override.isActive === 'boolean' ? override.isActive : null,
                    sort_order: typeof override.sortOrder === 'number' ? override.sortOrder : null,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false,
                    _mhb_published: false,
                    _mhb_archived: false,
                    _mhb_deleted: false
                })
        }
    }

    // ── Pass 1: Entities + system components ──────────────────────────────

    private async restoreEntities(qb: SnapshotRestoreTransaction, snapshot: MetahubSnapshot, userId: string): Promise<Map<string, string>> {
        const entityIdMap = new Map<string, string>()
        const now = new Date()
        const entities = snapshot.entities ?? {}

        const needsSystemComponentSeed = Object.entries(entities).some(
            ([oldId, entity]) => entity.kind === 'object' || Boolean(snapshot.systemFields?.[oldId])
        )
        const platformPolicy = needsSystemComponentSeed ? await readSnapshotRestorePlatformSystemComponentsPolicy(qb) : undefined

        // Sort: hubs first (they may be referenced by objects/sets/enumerations via config.hubs)
        const sortedEntries = Object.entries(entities).sort(([, a], [, b]) => {
            const kindOrder: Record<string, number> = { hub: 0, object: 1, set: 2, enumeration: 3 }
            return (kindOrder[a.kind] ?? 99) - (kindOrder[b.kind] ?? 99)
        })

        for (const [oldId, entity] of sortedEntries) {
            const config = this.buildEntityConfig(entity, entityIdMap, snapshot.entityTypeDefinitions)

            const [inserted] = await qb
                .withSchema(this.schemaName)
                .into('_mhb_objects')
                .insert({
                    kind: entity.kind,
                    codename: ensureCodenameValue(entity.codename),
                    table_name: entity.tableName ?? entity.physicalTableName ?? null,
                    presentation: entity.presentation ?? { name: {}, description: {} },
                    config,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false,
                    _mhb_published: false,
                    _mhb_archived: false,
                    _mhb_deleted: false
                })
                .returning('id')

            entityIdMap.set(oldId, inserted.id)

            const systemFieldsSnap = snapshot.systemFields?.[oldId]
            const shouldSeedSystemComponents = entity.kind === 'object' || Boolean(systemFieldsSnap)
            if (shouldSeedSystemComponents) {
                await ensureSnapshotRestoreObjectSystemComponentsSeed(qb, this.schemaName, inserted.id, userId, {
                    states: systemFieldsSnap?.fields,
                    policy: platformPolicy
                })
            }
        }

        return entityIdMap
    }

    /**
     * Build entity config JSONB, remapping hub references (old ID → new ID).
     */
    private buildEntityConfig(
        entity: MetaEntitySnapshot,
        entityIdMap: Map<string, string>,
        entityTypeDefinitions?: Record<string, MetahubEntityTypeDefinitionSnapshot>
    ): Record<string, unknown> {
        const config: Record<string, unknown> = { ...(entity.config ?? {}) }
        const entityCodenameText = getEntityCodenameText(entity.codename)

        if (Object.prototype.hasOwnProperty.call(config, 'blockContent')) {
            const definition = entityTypeDefinitions?.[entity.kind]
            const blockContentComponent = definition?.capabilities?.blockContent

            if (!isEnabledCapabilityConfig(blockContentComponent)) {
                throw new MetahubValidationError('Block content is not enabled for imported entity type', {
                    kind: entity.kind,
                    codename: entityCodenameText,
                    field: 'config.blockContent'
                })
            }

            try {
                config.blockContent = normalizePageBlockContentForStorage(
                    config.blockContent,
                    buildPageBlockContentValidationOptions(blockContentComponent)
                )
            } catch (error) {
                throw new MetahubValidationError('Invalid imported page block content', {
                    kind: entity.kind,
                    codename: entityCodenameText,
                    field: 'config.blockContent',
                    issues: error instanceof Error ? error.message : error
                })
            }
        }

        if (Object.prototype.hasOwnProperty.call(config, 'ledger')) {
            const definition = entityTypeDefinitions?.[entity.kind]
            if (!definition || !supportsLedgerSchema(definition.capabilities)) {
                throw new MetahubValidationError('Ledger schema config is not enabled for imported entity type', {
                    kind: entity.kind,
                    codename: entityCodenameText,
                    field: 'config.ledger'
                })
            }

            const referenceErrors = validateLedgerConfigReferences({
                config: normalizeLedgerConfigFromConfig(config),
                fields: (entity.fields ?? []).map((field) => ({
                    codename: getFieldCodenameText(field.codename),
                    dataType: field.dataType
                }))
            })

            if (referenceErrors.length > 0) {
                throw new MetahubValidationError('Ledger schema config contains invalid field references', {
                    kind: entity.kind,
                    codename: entityCodenameText,
                    field: 'config.ledger',
                    errors: referenceErrors
                })
            }
        }

        // Remap hub references
        if (Array.isArray(entity.hubs) && entity.hubs.length > 0) {
            const mappedHubs: string[] = []
            for (const oldTreeEntityId of entity.hubs) {
                const newTreeEntityId = entityIdMap.get(oldTreeEntityId)
                if (newTreeEntityId) {
                    mappedHubs.push(newTreeEntityId)
                } else {
                    log.warn('Hub reference could not be resolved during snapshot restore', {
                        code: 'SNAPSHOT_RESTORE_HUB_REFERENCE_UNRESOLVED',
                        resource: 'entity-reference'
                    })
                }
            }
            config.hubs = mappedHubs
        }

        return config
    }

    // ── Pass 2: Constants ─────────────────────────────────────────────────

    private async restoreConstants(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        userId: string
    ): Promise<Map<string, string>> {
        const constantIdMap = new Map<string, string>()
        const constants = snapshot.fixedValues ?? {}
        const now = new Date()

        for (const [oldEntityId, entityFixedValues] of Object.entries(constants)) {
            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId) {
                log.warn('Entity reference could not be resolved; skipping constants', {
                    code: 'SNAPSHOT_RESTORE_CONSTANT_ENTITY_UNRESOLVED',
                    resource: 'constants'
                })
                continue
            }

            for (const constant of entityFixedValues) {
                const [inserted] = await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_constants')
                    .insert({
                        object_id: newEntityId,
                        codename: ensureCodenameValue(constant.codename),
                        data_type: constant.dataType,
                        presentation: constant.presentation ?? { name: {} },
                        validation_rules: constant.validationRules ?? {},
                        ui_config: constant.uiConfig ?? {},
                        value_json: toJsonbValue(constant.value),
                        sort_order: constant.sortOrder ?? 0,
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
                    .returning('id')

                constantIdMap.set(constant.id, inserted.id)
            }
        }

        return constantIdMap
    }

    // ── Pass 3a: Components + children ────────────────────────────────────

    private async restoreComponents(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        constantIdMap: Map<string, string>,
        userId: string
    ): Promise<Map<string, string>> {
        const entities = snapshot.entities ?? {}
        const now = new Date()
        const componentIdMap = new Map<string, string>()

        for (const [oldEntityId, entity] of Object.entries(entities)) {
            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId || !entity.fields?.length) continue

            for (const field of entity.fields) {
                const parentId = await this.insertComponent(
                    qb,
                    newEntityId,
                    null,
                    field,
                    entityIdMap,
                    constantIdMap,
                    componentIdMap,
                    userId,
                    now
                )

                // Insert child components for TABLE data type
                if (field.dataType === 'TABLE' && field.childFields?.length && parentId) {
                    for (const child of field.childFields) {
                        await this.insertComponent(
                            qb,
                            newEntityId,
                            parentId,
                            child as MetaFieldSnapshot,
                            entityIdMap,
                            constantIdMap,
                            componentIdMap,
                            userId,
                            now
                        )
                    }
                }
            }
        }

        return componentIdMap
    }

    private async insertComponent(
        qb: SnapshotRestoreTransaction,
        objectId: string,
        parentComponentId: string | null,
        field: MetaFieldSnapshot,
        entityIdMap: Map<string, string>,
        constantIdMap: Map<string, string>,
        componentIdMap: Map<string, string>,
        userId: string,
        now: Date
    ): Promise<string | null> {
        const targetObjectId = field.targetEntityId ? entityIdMap.get(field.targetEntityId) ?? null : null

        if (field.targetEntityId && !targetObjectId) {
            log.warn('Cross-reference target entity could not be resolved; nullifying reference', {
                code: 'SNAPSHOT_RESTORE_TARGET_ENTITY_UNRESOLVED',
                resource: 'field-reference'
            })
        }

        const targetConstantId = field.targetConstantId ? constantIdMap.get(field.targetConstantId) ?? null : null

        if (field.targetConstantId && !targetConstantId) {
            log.warn('Cross-reference target constant could not be resolved; nullifying reference', {
                code: 'SNAPSHOT_RESTORE_TARGET_CONSTANT_UNRESOLVED',
                resource: 'field-reference'
            })
        }

        const [inserted] = await qb
            .withSchema(this.schemaName)
            .into('_mhb_components')
            .insert({
                object_id: objectId,
                parent_component_id: parentComponentId,
                codename: ensureCodenameValue(field.codename),
                data_type: field.dataType,
                presentation: field.presentation ?? { name: {}, description: {} },
                validation_rules: field.validationRules ?? {},
                ui_config: field.uiConfig ?? {},
                sort_order: field.sortOrder ?? 0,
                is_required: field.isRequired ?? false,
                is_display_component: field.isDisplayComponent ?? false,
                target_object_id: targetObjectId,
                target_object_kind: field.targetEntityKind ?? null,
                target_constant_id: targetConstantId,
                _upl_created_at: now,
                _upl_created_by: userId,
                _upl_updated_at: now,
                _upl_updated_by: userId,
                _upl_version: 1,
                _upl_archived: false,
                _upl_deleted: false,
                _upl_locked: false,
                _mhb_published: false,
                _mhb_archived: false,
                _mhb_deleted: false
            })
            .returning('id')

        const insertedId = inserted?.id ?? null
        if (insertedId && typeof field.id === 'string' && field.id.length > 0) {
            componentIdMap.set(field.id, insertedId)
        }

        return insertedId
    }

    // ── Pass 3b: Enumeration values ───────────────────────────────────────

    private async restoreEnumerationValues(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        userId: string
    ): Promise<void> {
        const optionValues = snapshot.optionValues ?? {}
        const now = new Date()
        const valueIds = new Set<string>()

        for (const [oldEntityId, values] of Object.entries(optionValues)) {
            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId) {
                log.warn('Entity reference could not be resolved; skipping enumeration values', {
                    code: 'SNAPSHOT_RESTORE_ENUMERATION_ENTITY_UNRESOLVED',
                    resource: 'enumeration-values'
                })
                continue
            }

            for (const value of values) {
                const persistedId = resolveSnapshotPersistedId(value.id, 'enumeration value', oldEntityId)
                if (persistedId) {
                    if (valueIds.has(persistedId)) {
                        throw new Error(`Duplicate enumeration value id in snapshot: ${persistedId}`)
                    }
                    valueIds.add(persistedId)
                }
                await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_values')
                    .insert({
                        id: persistedId,
                        object_id: newEntityId,
                        codename: ensureCodenameValue(value.codename),
                        presentation: value.presentation ?? { name: {}, description: {} },
                        sort_order: value.sortOrder ?? 0,
                        is_default: value.isDefault ?? false,
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
            }
        }
    }

    // ── Pass 3c: Elements ─────────────────────────────────────────────────

    private async restoreElements(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        userId: string
    ): Promise<void> {
        const elements = snapshot.elements ?? {}
        const now = new Date()
        const elementIds = new Set<string>()

        for (const [oldEntityId, entityElements] of Object.entries(elements)) {
            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId) {
                log.warn('Entity reference could not be resolved; skipping elements', {
                    code: 'SNAPSHOT_RESTORE_ELEMENT_ENTITY_UNRESOLVED',
                    resource: 'elements'
                })
                continue
            }

            for (const element of entityElements) {
                const persistedId = resolveSnapshotPersistedId(element.id, 'element', oldEntityId)
                if (persistedId) {
                    if (elementIds.has(persistedId)) {
                        throw new Error(`Duplicate element id in snapshot: ${persistedId}`)
                    }
                    elementIds.add(persistedId)
                }
                await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_elements')
                    .insert({
                        id: persistedId,
                        object_id: newEntityId,
                        data: element.data ?? {},
                        sort_order: element.sortOrder ?? 0,
                        owner_id: null,
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
            }
        }
    }

    // ── Pass 3d: Modules ──────────────────────────────────────────────────

    private async restoreModules(
        qb: SnapshotRestoreTransaction,
        metahubId: string,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        componentIdMap: Map<string, string>,
        userId: string,
        restoredModuleSourceBackups: RestoredModuleSourceBackup[],
        staleModuleSourceCandidates: Map<string, StaleModuleSourceCandidate>
    ): Promise<Map<string, string>> {
        const modules = (snapshot.modules ?? []) as SnapshotModule[]
        const now = new Date()
        const moduleIdMap = new Map<string, string>()
        const moduleIds = new Set<string>()
        const moduleScopes = new Set<string>()
        const storageColumnsAvailable = await metahubModulesStorageColumnsAvailable(createSnapshotRestoreExecutor(qb), this.schemaName)
        const existingModuleSourceCandidates = storageColumnsAvailable ? await this.listExistingModuleSourceCandidates(qb) : []
        const restoredModuleSourcePaths = new Set<string>()

        await qb.withSchema(this.schemaName).from('_mhb_modules').del()

        if (!modules.length) {
            for (const candidate of existingModuleSourceCandidates) {
                staleModuleSourceCandidates.set(candidate.sourcePath, candidate)
            }
            return moduleIdMap
        }

        const entityKindById = new Map(Object.entries(snapshot.entities ?? {}).map(([entityId, entity]) => [entityId, entity.kind]))

        for (const module of modules) {
            if (typeof module.id === 'string' && module.id.length > 0) {
                if (moduleIds.has(module.id)) {
                    throw new Error(`Duplicate module id in snapshot: ${module.id}`)
                }
                moduleIds.add(module.id)
            }
            const attachedToId = this.resolveModuleAttachmentId(module, metahubId, entityIdMap, componentIdMap)
            const moduleCodenameText = getModuleCodenameText(module.codename)
            const attachedToKind = typeof module.attachedToKind === 'string' ? module.attachedToKind.trim() : ''
            const sourceEntityKind =
                typeof module.attachedToId === 'string' && module.attachedToId.length > 0
                    ? entityKindById.get(module.attachedToId)
                    : undefined
            const restoredModule = this.validateSnapshotModule(
                module,
                attachedToId,
                isKnownModuleAttachmentKind(attachedToKind) || sourceEntityKind === attachedToKind
            )
            const scopeKey = [
                restoredModule.attachedToKind,
                attachedToId ?? '00000000-0000-0000-0000-000000000000',
                restoredModule.moduleRole,
                moduleCodenameText
            ].join(':')
            if (moduleScopes.has(scopeKey)) {
                throw new Error(`Duplicate module scope in snapshot: ${moduleCodenameText}`)
            }
            moduleScopes.add(scopeKey)

            if (!isNullableModuleScope(restoredModule.attachedToKind) && !attachedToId) {
                log.warn('Module attachment could not be resolved; skipping module', {
                    code: 'SNAPSHOT_RESTORE_MODULE_ATTACHMENT_UNRESOLVED',
                    resource: 'module'
                })
                continue
            }

            const sourceStorage = await this.restoreModuleSource(module)
            const sourceCode = sourceStorage.sourceCode
            if (sourceStorage.storageMode === 'file' && !storageColumnsAvailable) {
                throw new MetahubValidationError('File-backed module snapshot restore requires the current metahub module schema', {
                    moduleCodename: moduleCodenameText,
                    messageCode: 'modules.sourcePath.schemaUnsupported'
                })
            }

            const insertPayload = {
                codename: ensureCodenameValue(module.codename),
                presentation: module.presentation ?? { name: {} },
                attached_to_kind: restoredModule.attachedToKind,
                attached_to_id: attachedToId,
                module_role: restoredModule.moduleRole,
                source_kind: restoredModule.sourceKind,
                sdk_api_version: restoredModule.sdkApiVersion,
                source_code: sourceStorage.storageMode === 'inline' ? sourceCode : null,
                manifest: restoredModule.manifest,
                server_bundle: null,
                client_bundle: null,
                checksum: createRestoredModuleChecksum(sourceCode, restoredModule.manifest),
                is_active: module.isActive !== false,
                config: module.config ?? {},
                _upl_created_at: now,
                _upl_created_by: userId,
                _upl_updated_at: now,
                _upl_updated_by: userId,
                _upl_version: 1,
                _upl_archived: false,
                _upl_deleted: false,
                _upl_locked: false,
                _mhb_published: true,
                _mhb_archived: false,
                _mhb_deleted: false,
                ...(storageColumnsAvailable
                    ? {
                          storage_mode: sourceStorage.storageMode,
                          source_path: sourceStorage.sourcePath,
                          source_checksum: sourceStorage.sourceChecksum,
                          source_last_read_at: sourceStorage.storageMode === 'file' ? now : null,
                          source_last_compile_at: null,
                          source_last_compile_status: sourceStorage.storageMode === 'file' ? 'never' : null,
                          source_last_compile_message_code: null
                      }
                    : {})
            }

            const [inserted] = await qb.withSchema(this.schemaName).into('_mhb_modules').insert(insertPayload).returning('id')

            if (sourceStorage.storageMode === 'file' && sourceStorage.sourcePath) {
                restoredModuleSourcePaths.add(sourceStorage.sourcePath)
                const previousSourceCode = await this.readExistingModuleSourceForBackup(metahubId, sourceStorage.sourcePath)
                restoredModuleSourceBackups.push({
                    sourcePath: sourceStorage.sourcePath,
                    previousSourceCode,
                    writtenChecksum: sourceStorage.sourceChecksum
                })
                await this.moduleSourceFileService.write({ metahubId, branchSlug: this.schemaName }, sourceStorage.sourcePath, sourceCode)
            }

            if (typeof module.id === 'string' && inserted?.id) {
                moduleIdMap.set(module.id, inserted.id)
            }
        }

        for (const candidate of existingModuleSourceCandidates) {
            if (!restoredModuleSourcePaths.has(candidate.sourcePath)) {
                staleModuleSourceCandidates.set(candidate.sourcePath, candidate)
            }
        }

        return moduleIdMap
    }

    private async listExistingModuleSourceCandidates(qb: SnapshotRestoreTransaction): Promise<StaleModuleSourceCandidate[]> {
        const rows = (await qb
            .withSchema(this.schemaName)
            .from('_mhb_modules')
            .where('storage_mode', 'file')
            .whereNotNull('source_path')
            .where('_upl_deleted', false)
            .where('_mhb_deleted', false)
            .select('source_path', 'source_checksum')) as Array<{ source_path?: string | null; source_checksum?: string | null }>

        return rows.flatMap((row) =>
            typeof row.source_path === 'string' && row.source_path.length > 0
                ? [{ sourcePath: row.source_path, sourceChecksum: row.source_checksum ?? null }]
                : []
        )
    }

    private async readExistingModuleSourceForBackup(metahubId: string, sourcePath: string): Promise<string | null> {
        try {
            const read = await this.moduleSourceFileService.read({ metahubId, branchSlug: this.schemaName }, sourcePath)
            return read.sourceCode
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                return null
            }
            throw error
        }
    }

    private async restoreModuleSource(module: SnapshotModule): Promise<{
        storageMode: 'inline' | 'file'
        sourceCode: string
        sourcePath: string | null
        sourceChecksum: string | null
    }> {
        const sourceStorage = module.sourceStorage
        const storageMode = sourceStorage?.mode === 'file' ? 'file' : 'inline'
        const sourceCode = sourceStorage?.content ?? module.sourceCode

        if (typeof sourceCode !== 'string' || sourceCode.trim().length === 0) {
            throw new MetahubValidationError('Snapshot module source code is required', {
                moduleCodename: getModuleCodenameText(module.codename)
            })
        }

        if (storageMode === 'inline') {
            return {
                storageMode,
                sourceCode,
                sourcePath: null,
                sourceChecksum: computeModuleSourceChecksum(sourceCode)
            }
        }

        if (!sourceStorage?.path) {
            throw new MetahubValidationError('Snapshot file-backed module source path is required', {
                moduleCodename: getModuleCodenameText(module.codename)
            })
        }
        const sourceChecksum = computeModuleSourceChecksum(sourceCode)
        if (sourceStorage.checksum && sourceStorage.checksum !== sourceChecksum) {
            throw new MetahubValidationError('Snapshot file-backed module source checksum does not match its content', {
                moduleCodename: getModuleCodenameText(module.codename),
                sourcePath: sourceStorage.path,
                expectedSourceChecksum: sourceStorage.checksum,
                actualSourceChecksum: sourceChecksum,
                messageCode: 'modules.sourcePath.snapshotChecksumMismatch'
            })
        }

        return {
            storageMode,
            sourceCode,
            sourcePath: assertSafeRelativeModulePath(sourceStorage.path),
            sourceChecksum
        }
    }

    private validateSnapshotModule(
        module: SnapshotModule,
        attachedToId: string | null,
        isSupportedAttachmentKind: boolean
    ): {
        attachedToKind: ModuleAttachmentKind
        moduleRole: ModuleRole
        sourceKind: ModuleSourceKind
        sdkApiVersion: string
        manifest: ModuleManifest
    } {
        const moduleCodename = getModuleCodenameText(module.codename)
        const attachedToKind = typeof module.attachedToKind === 'string' ? module.attachedToKind.trim() : ''

        if (!attachedToKind) {
            throw new MetahubValidationError('Snapshot module attachment kind is required', { moduleCodename })
        }

        if (!isModuleAttachmentKind(attachedToKind) || !isSupportedAttachmentKind) {
            throw new MetahubValidationError('Snapshot module attachment kind is not supported', {
                moduleCodename,
                attachedToKind
            })
        }

        if (!MODULE_ROLES.includes(module.moduleRole as ModuleRole)) {
            throw new MetahubValidationError('Snapshot module role is not supported', {
                moduleCodename,
                moduleRole: module.moduleRole
            })
        }

        if (!MODULE_SOURCE_KINDS.includes(module.sourceKind as ModuleSourceKind)) {
            throw new MetahubValidationError('Snapshot module source kind is not supported', {
                moduleCodename,
                sourceKind: module.sourceKind
            })
        }

        if (!MODULE_AUTHORING_SOURCE_KINDS.includes(module.sourceKind as (typeof MODULE_AUTHORING_SOURCE_KINDS)[number])) {
            throw new MetahubValidationError('Only embedded snapshot module sources are supported', {
                moduleCodename,
                sourceKind: module.sourceKind
            })
        }

        const moduleRole = module.moduleRole as ModuleRole
        const sourceKind = module.sourceKind as ModuleSourceKind
        if (typeof module.sdkApiVersion !== 'string' || module.sdkApiVersion.trim().length === 0) {
            throw new MetahubValidationError('Snapshot module SDK API version is required', { moduleCodename })
        }
        const sdkApiVersion = assertSupportedModuleSdkApiVersion(module.sdkApiVersion)
        const resolvedAttachedToId = isNullableModuleScope(attachedToKind) ? null : attachedToId

        if (isGeneralModuleScope(attachedToKind, resolvedAttachedToId) && moduleRole !== 'library') {
            throw new MetahubValidationError('General snapshot modules must use the library module role', {
                moduleCodename,
                attachedToKind,
                attachedToId: resolvedAttachedToId,
                moduleRole
            })
        }

        if (moduleRole === 'library' && !isGeneralModuleScope(attachedToKind, resolvedAttachedToId)) {
            throw new MetahubValidationError('Library snapshot modules must use the general attachment scope', {
                moduleCodename,
                attachedToKind,
                attachedToId: resolvedAttachedToId,
                moduleRole
            })
        }

        const rawManifest = module.manifest && typeof module.manifest === 'object' ? (module.manifest as Partial<ModuleManifest>) : {}

        if (rawManifest.moduleRole !== undefined && rawManifest.moduleRole !== moduleRole) {
            throw new MetahubValidationError('Snapshot module role does not match its manifest', {
                moduleCodename,
                moduleRole,
                manifestModuleRole: rawManifest.moduleRole
            })
        }

        if (rawManifest.sourceKind !== undefined && rawManifest.sourceKind !== sourceKind) {
            throw new MetahubValidationError('Snapshot module source kind does not match its manifest', {
                moduleCodename,
                sourceKind,
                manifestSourceKind: rawManifest.sourceKind
            })
        }

        if (typeof rawManifest.sdkApiVersion !== 'string' || rawManifest.sdkApiVersion.trim().length === 0) {
            throw new MetahubValidationError('Snapshot module manifest SDK API version is required', { moduleCodename })
        }

        const manifestSdkApiVersion = assertSupportedModuleSdkApiVersion(rawManifest.sdkApiVersion)
        if (manifestSdkApiVersion !== sdkApiVersion) {
            throw new MetahubValidationError('Snapshot module SDK version does not match its manifest', {
                moduleCodename,
                sdkApiVersion,
                manifestSdkApiVersion
            })
        }

        const invalidCapabilities = findDisallowedModuleCapabilities(moduleRole, rawManifest.capabilities)
        if (invalidCapabilities.length > 0) {
            throw new MetahubValidationError('Snapshot module capabilities are not allowed for the selected module role', {
                moduleCodename,
                moduleRole,
                invalidCapabilities
            })
        }

        return {
            attachedToKind,
            moduleRole,
            sourceKind,
            sdkApiVersion,
            manifest: {
                className: typeof rawManifest.className === 'string' ? rawManifest.className : 'ExtensionModuleModule',
                sdkApiVersion,
                moduleRole,
                sourceKind,
                capabilities: normalizeModuleCapabilities(moduleRole, rawManifest.capabilities),
                methods: Array.isArray(rawManifest.methods) ? rawManifest.methods : [],
                packageImports: normalizeModulePackageImports(rawManifest.packageImports),
                checksum: undefined
            }
        }
    }

    private async restoreActions(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        moduleIdMap: Map<string, string>,
        userId: string
    ): Promise<Map<string, string>> {
        const actionIdMap = new Map<string, string>()
        const now = new Date()

        for (const [oldEntityId, entity] of Object.entries(snapshot.entities ?? {})) {
            const actions = entity.actions ?? []
            if (!actions.length) {
                continue
            }

            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId) {
                log.warn('Entity reference could not be resolved; skipping actions', {
                    code: 'SNAPSHOT_RESTORE_ACTION_ENTITY_UNRESOLVED',
                    resource: 'actions'
                })
                continue
            }

            for (const action of actions) {
                const moduleId = action.moduleId ? moduleIdMap.get(action.moduleId) ?? null : null
                if (action.actionType === 'module' && action.moduleId && !moduleId) {
                    log.warn('Action module reference could not be resolved; skipping action', {
                        code: 'SNAPSHOT_RESTORE_ACTION_MODULE_UNRESOLVED',
                        resource: 'action'
                    })
                    continue
                }

                const [inserted] = await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_actions')
                    .insert({
                        object_id: newEntityId,
                        codename: ensureCodenameValue(action.codename),
                        presentation: action.presentation ?? {},
                        action_type: action.actionType,
                        module_id: moduleId,
                        config: action.config ?? {},
                        sort_order: action.sortOrder ?? 0,
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
                    .returning('id')

                if (inserted?.id) {
                    actionIdMap.set(action.id, inserted.id)
                }
            }
        }

        return actionIdMap
    }

    private async restoreEventBindings(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        actionIdMap: Map<string, string>,
        userId: string
    ): Promise<void> {
        const now = new Date()

        for (const [oldEntityId, entity] of Object.entries(snapshot.entities ?? {})) {
            const eventBindings = entity.eventBindings ?? []
            if (!eventBindings.length) {
                continue
            }

            const newEntityId = entityIdMap.get(oldEntityId)
            if (!newEntityId) {
                log.warn('Entity reference could not be resolved; skipping event bindings', {
                    code: 'SNAPSHOT_RESTORE_EVENT_BINDING_ENTITY_UNRESOLVED',
                    resource: 'event-bindings'
                })
                continue
            }

            for (const binding of eventBindings) {
                const newActionId = actionIdMap.get(binding.actionId)
                if (!newActionId) {
                    log.warn('Event binding action reference could not be resolved; skipping event binding', {
                        code: 'SNAPSHOT_RESTORE_EVENT_BINDING_ACTION_UNRESOLVED',
                        resource: 'event-binding'
                    })
                    continue
                }

                await qb
                    .withSchema(this.schemaName)
                    .into('_mhb_event_bindings')
                    .insert({
                        object_id: newEntityId,
                        event_name: binding.eventName,
                        action_id: newActionId,
                        priority: binding.priority ?? 0,
                        is_active: binding.isActive !== false,
                        config: binding.config ?? {},
                        _upl_created_at: now,
                        _upl_created_by: userId,
                        _upl_updated_at: now,
                        _upl_updated_by: userId,
                        _upl_version: 1,
                        _upl_archived: false,
                        _upl_deleted: false,
                        _upl_locked: false,
                        _mhb_published: false,
                        _mhb_archived: false,
                        _mhb_deleted: false
                    })
            }
        }
    }

    private resolveModuleAttachmentId(
        module: SnapshotModule,
        metahubId: string,
        entityIdMap: Map<string, string>,
        componentIdMap: Map<string, string>
    ): string | null {
        if (module.attachedToKind === 'metahub') {
            return null
        }

        if (module.attachedToKind === 'general') {
            return null
        }

        if (typeof module.attachedToId !== 'string' || module.attachedToId.length === 0) {
            return null
        }

        if (module.attachedToKind === 'component') {
            return componentIdMap.get(module.attachedToId) ?? null
        }

        if (module.attachedToId === metahubId) {
            return null
        }

        return entityIdMap.get(module.attachedToId) ?? null
    }

    private resolveModuleSourceCode(module: SnapshotModule): string {
        if (typeof module.sourceCode === 'string' && module.sourceCode.trim().length > 0) {
            return module.sourceCode
        }

        const normalizedCodename = getModuleCodenameText(module.codename).replace(/[^a-zA-Z0-9]/g, '_') || 'ImportedSnapshotModule'

        return [
            '// Imported from metahub snapshot.',
            '// Original authoring source was not embedded in this snapshot export.',
            "import { ExtensionModule } from '@universo-react/extension-sdk'",
            '',
            `export default class ${normalizedCodename}ImportedSnapshot extends ExtensionModule {}`
        ].join('\n')
    }

    // ── Final pass: Layouts + zone widgets ────────────────────────────────

    private normalizeRestoredLayoutConfig(
        templateKey: string,
        rawConfig: unknown,
        compositionMode: 'overlay' | 'independent',
        baseLayoutId: string | null
    ): Record<string, unknown> {
        const decoded = decodeLayoutConfigEnvelope(rawConfig ?? {}, { templateKey, allowSourceZoneSettings: false })
        const rendererConfig = parseApplicationLayoutConfig(templateKey, decoded.rendererConfig)
        const neutral: Record<string, unknown> = { ...decoded.neutral }
        if (compositionMode === 'overlay') {
            if (baseLayoutId === null || !isUuidV7(baseLayoutId)) {
                throw new Error('Snapshot overlay layout has an invalid base layout id')
            }
            neutral.composition = { mode: 'overlay', baseLayoutId }
        } else {
            neutral.composition = { mode: 'independent', baseLayoutId: null }
        }
        if (compositionMode === 'independent' && templateKey === 'marketing-page') {
            const currentZoneSettings = (neutral.zoneSettings as Record<string, Record<string, unknown>> | undefined)?.['marketing-header']
            neutral.zoneSettings = {
                ...((neutral.zoneSettings as Record<string, unknown> | undefined) ?? {}),
                'marketing-header': {
                    ...(currentZoneSettings ?? {}),
                    position:
                        currentZoneSettings?.position ?? getLayoutZoneSettingDefault(templateKey, 'marketing-header', 'position') ?? 'fixed'
                }
            }
        }
        return encodeLayoutConfigEnvelope({ rendererConfig, neutral }, { templateKey })
    }

    private normalizeRestoredWidgetConfig(
        templateKey: string,
        widgetKey: string,
        zone: string,
        rawConfig: unknown,
        requireBindings = true
    ): Record<string, unknown> {
        const parsedTemplateKey = applicationTemplateKeySchema.parse(templateKey)
        const parsedWidgetKey = applicationLayoutWidgetKeySchema.parse(widgetKey)
        const decoded = decodeWidgetConfigEnvelope(rawConfig ?? {}, {
            templateKey: parsedTemplateKey,
            widgetKey: parsedWidgetKey,
            zone,
            requireBindings
        })
        const rendererConfig = parseApplicationLayoutWidgetConfig(parsedWidgetKey, decoded.rendererConfig)
        return encodeWidgetConfigEnvelope(
            { rendererConfig, neutral: decoded.neutral },
            { templateKey: parsedTemplateKey, widgetKey: parsedWidgetKey, zone, requireBindings }
        )
    }

    private async restoreLayouts(
        qb: SnapshotRestoreTransaction,
        snapshot: MetahubSnapshot,
        entityIdMap: Map<string, string>,
        userId: string,
        playCanvasRestoreResult: PlayCanvasProjectSnapshotRestoreResult = {
            projectIdMap: new Map(),
            sceneIdMap: new Map(),
            runtimeManifestChecksumMap: new Map()
        }
    ): Promise<void> {
        validateSnapshotWidgetPlacements(snapshot)
        const layouts = snapshot.layouts ?? []
        const scopedLayouts = snapshot.scopedLayouts ?? []
        const layoutsById = new Map([...layouts, ...scopedLayouts].map((layout) => [layout.id, layout]))
        const overrides = snapshot.layoutWidgetOverrides ?? []
        const widgetTableName = await resolveWidgetTableName(qb, this.schemaName)

        // Fresh branch initialization seeds a default dashboard layout. Snapshot import
        // must replace that template seed with the snapshot's canonical layout set.
        await qb.withSchema(this.schemaName).from(widgetTableName).del()
        await qb.withSchema(this.schemaName).from('_mhb_layout_widget_overrides').del()
        await qb.withSchema(this.schemaName).from('_mhb_layouts').del()

        if (!layouts.length && !scopedLayouts.length) return

        const now = new Date()
        const layoutIdMap = new Map<string, string>() // old layout id → new layout id
        const widgetIdMap = new Map<string, string>() // old widget id → new widget id

        for (const layout of layouts) {
            const [inserted] = await qb
                .withSchema(this.schemaName)
                .into('_mhb_layouts')
                .insert({
                    scope_entity_id: null,
                    base_layout_id: null,
                    template_key: applicationTemplateKeySchema.parse(layout.templateKey),
                    name: layout.name ?? {},
                    description: layout.description ?? null,
                    config: this.normalizeRestoredLayoutConfig(
                        layout.templateKey,
                        this.remapLayoutConfigReferences(layout.config ?? {}, playCanvasRestoreResult),
                        'independent',
                        null
                    ),
                    is_active: layout.isActive !== false,
                    is_default: layout.isDefault ?? false,
                    sort_order: layout.sortOrder ?? 0,
                    owner_id: null,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false,
                    _mhb_published: false,
                    _mhb_archived: false,
                    _mhb_deleted: false
                })
                .returning('id')

            layoutIdMap.set(layout.id, inserted.id)
        }

        for (const layout of scopedLayouts) {
            const newScopeEntityId = entityIdMap.get(layout.scopeEntityId)
            const baseLayout = layout.baseLayoutId ? layouts.find((candidate) => candidate.id === layout.baseLayoutId) : undefined
            const newBaseLayoutId = layout.baseLayoutId ? layoutIdMap.get(layout.baseLayoutId) ?? null : null

            if (
                !newScopeEntityId ||
                (layout.baseLayoutId !== null && (!newBaseLayoutId || !baseLayout || baseLayout.templateKey !== layout.templateKey))
            ) {
                throw new MetahubValidationError('Scoped layout references an unresolved restored entity or base layout', {
                    layoutId: layout.id,
                    baseLayoutId: layout.baseLayoutId
                })
            }

            const [inserted] = await qb
                .withSchema(this.schemaName)
                .into('_mhb_layouts')
                .insert({
                    scope_entity_id: newScopeEntityId,
                    base_layout_id: newBaseLayoutId,
                    template_key: applicationTemplateKeySchema.parse(layout.templateKey),
                    name: layout.name ?? {},
                    description: layout.description ?? null,
                    config: this.normalizeRestoredLayoutConfig(
                        layout.templateKey,
                        this.remapLayoutConfigReferences(layout.config ?? {}, playCanvasRestoreResult),
                        layout.compositionMode,
                        newBaseLayoutId
                    ),
                    is_active: layout.isActive !== false,
                    is_default: layout.isDefault ?? false,
                    sort_order: layout.sortOrder ?? 0,
                    owner_id: null,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false,
                    _mhb_published: false,
                    _mhb_archived: false,
                    _mhb_deleted: false
                })
                .returning('id')

            layoutIdMap.set(layout.id, inserted.id)
        }

        const widgets = snapshot.layoutZoneWidgets
        if (!widgets?.length) return

        const snapshotWidgetsById = new Map(widgets.map((widget) => [widget.id, widget]))

        for (const widget of widgets) {
            const newLayoutId = layoutIdMap.get(widget.layoutId)
            if (!newLayoutId) {
                throw new MetahubValidationError('Widget references an unresolved restored layout', {
                    widgetId: widget.id,
                    layoutId: widget.layoutId
                })
            }

            const [inserted] = await qb
                .withSchema(this.schemaName)
                .into(widgetTableName)
                .insert({
                    layout_id: newLayoutId,
                    instance_key: widget.instanceKey,
                    parent_widget_id: null,
                    slot_key: null,
                    zone: widget.zone,
                    widget_key: widget.widgetKey,
                    sort_order: widget.sortOrder ?? 0,
                    config: this.normalizeRestoredWidgetConfig(
                        layoutsById.get(widget.layoutId)?.templateKey ?? 'dashboard',
                        widget.widgetKey,
                        widget.zone,
                        this.remapLayoutConfigReferences(widget.config ?? {}, playCanvasRestoreResult),
                        widget.isActive !== false
                    ),
                    is_active: widget.isActive !== false,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false,
                    _mhb_published: false,
                    _mhb_archived: false,
                    _mhb_deleted: false
                })
                .returning('id')

            if (!inserted || typeof inserted.id !== 'string' || !isUuidV7(inserted.id)) {
                throw new MetahubValidationError('Restored layout widget insert did not return a UUID v7 id', {
                    widgetId: widget.id,
                    layoutId: widget.layoutId
                })
            }
            widgetIdMap.set(widget.id, inserted.id)
        }

        for (const widget of widgets) {
            if (widget.parentWidgetId === null) continue
            const newWidgetId = widgetIdMap.get(widget.id)
            const newParentWidgetId = widgetIdMap.get(widget.parentWidgetId)
            const newLayoutId = layoutIdMap.get(widget.layoutId)
            if (!newWidgetId || !newParentWidgetId || !newLayoutId || widget.slotKey === null) {
                throw new MetahubValidationError('Snapshot placement parent could not be remapped', {
                    widgetId: widget.id,
                    parentWidgetId: widget.parentWidgetId,
                    layoutId: widget.layoutId
                })
            }

            const updated = await qb
                .withSchema(this.schemaName)
                .from(widgetTableName)
                .where({ id: newWidgetId, layout_id: newLayoutId, _upl_version: 1 })
                .update({
                    parent_widget_id: newParentWidgetId,
                    slot_key: widget.slotKey,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 2
                })
                .returning('id')

            if (!Array.isArray(updated) || updated.length !== 1 || updated[0]?.id !== newWidgetId) {
                throw new MetahubValidationError('Restored layout widget placement update did not affect exactly one row', {
                    widgetId: widget.id,
                    layoutId: widget.layoutId
                })
            }
        }

        if (!overrides.length) return

        for (const override of overrides) {
            const newScopedLayoutId = layoutIdMap.get(override.layoutId)
            const newBaseWidgetId = widgetIdMap.get(override.baseWidgetId)

            if (!newScopedLayoutId || !newBaseWidgetId) {
                throw new MetahubValidationError('Widget override references an unresolved restored layout or widget', {
                    overrideId: override.id,
                    layoutId: override.layoutId,
                    baseWidgetId: override.baseWidgetId
                })
            }

            await qb
                .withSchema(this.schemaName)
                .into('_mhb_layout_widget_overrides')
                .insert({
                    layout_id: newScopedLayoutId,
                    base_widget_id: newBaseWidgetId,
                    zone: override.zone ?? null,
                    sort_order: override.sortOrder ?? null,
                    config:
                        override.config == null
                            ? null
                            : this.normalizeRestoredWidgetConfig(
                                  layoutsById.get(override.layoutId)?.templateKey ?? 'dashboard',
                                  snapshotWidgetsById.get(override.baseWidgetId)?.widgetKey ?? '',
                                  override.zone ?? snapshotWidgetsById.get(override.baseWidgetId)?.zone ?? 'marketing-main',
                                  this.remapLayoutConfigReferences(override.config, playCanvasRestoreResult),
                                  false
                              ),
                    is_active: typeof override.isActive === 'boolean' ? override.isActive : null,
                    is_deleted_override: override.isDeletedOverride === true,
                    _upl_created_at: now,
                    _upl_created_by: userId,
                    _upl_updated_at: now,
                    _upl_updated_by: userId,
                    _upl_version: 1,
                    _upl_archived: false,
                    _upl_deleted: false,
                    _upl_locked: false,
                    _mhb_published: false,
                    _mhb_archived: false,
                    _mhb_deleted: false
                })
        }
    }

    private remapLayoutConfigReferences(value: unknown, playCanvasRestoreResult: PlayCanvasProjectSnapshotRestoreResult): unknown {
        return this.remapPlayCanvasRuntimeManifestReferences(value, playCanvasRestoreResult)
    }

    private remapPlayCanvasRuntimeManifestReferences(
        value: unknown,
        playCanvasRestoreResult: PlayCanvasProjectSnapshotRestoreResult
    ): unknown {
        if (Array.isArray(value)) {
            return value.map((item) => this.remapPlayCanvasRuntimeManifestReferences(item, playCanvasRestoreResult))
        }
        if (!value || typeof value !== 'object') {
            return value
        }
        const record = value as Record<string, unknown>
        const next: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(record)) {
            if (key === 'runtimeManifest' && item && typeof item === 'object' && !Array.isArray(item)) {
                const binding = item as Record<string, unknown>
                const projectId = typeof binding.projectId === 'string' ? binding.projectId : null
                const sceneId = typeof binding.sceneId === 'string' ? binding.sceneId : null
                next[key] = {
                    ...binding,
                    projectId: projectId ? playCanvasRestoreResult.projectIdMap.get(projectId) ?? projectId : binding.projectId,
                    sceneId: sceneId ? playCanvasRestoreResult.sceneIdMap.get(sceneId) ?? sceneId : binding.sceneId,
                    checksum:
                        typeof binding.checksum === 'string'
                            ? playCanvasRestoreResult.runtimeManifestChecksumMap.get(binding.checksum) ?? binding.checksum
                            : binding.checksum
                }
                continue
            }
            next[key] = this.remapPlayCanvasRuntimeManifestReferences(item, playCanvasRestoreResult)
        }
        return next
    }
}
