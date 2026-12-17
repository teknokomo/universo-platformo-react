import type { Request, Response } from 'express'
import { z } from 'zod'
import { isSuperuser, getGlobalRoleCodename } from '@universo-react/admin-backend'
import { applyRlsContext } from '@universo-react/auth-backend'
import { createKnexExecutor, getPoolExecutor } from '@universo-react/database'
import { uuidV7Schema } from '@universo-react/types'
import type { PackageAttachmentConfig, PackageSourceDescriptor, PlayCanvasProjectSnapshotSection } from '@universo-react/types'
import {
    activeAppRowCondition,
    buildSnapshotEnvelope,
    computeSnapshotHash,
    getCodenamePrimary,
    parseWorkspaceModePolicy,
    validateSnapshotEnvelope,
    validateSnapshotLayoutIdentities,
    WorkspacePolicyError
} from '@universo-react/utils'
import {
    findMetahubById,
    findMetahubByCodename,
    findMetahubBySlug,
    findMetahubForUpdate,
    listMetahubs as listMetahubsStore,
    createMetahub as createMetahubStore,
    updateMetahub as updateMetahubStore,
    findMetahubMembership,
    findMetahubMemberById,
    listMetahubMembers,
    addMetahubMember,
    updateMetahubMember as updateMetahubMemberStore,
    removeMetahubMember,
    countMetahubMembers,
    findBranchByIdAndMetahub,
    findBranchesByMetahub,
    createBranch,
    countBranches,
    findTemplateByIdNotDeleted,
    findTemplateByCodename,
    softDelete,
    createPublication,
    createPublicationVersion,
    createMetahubSourceDependency,
    insertMetahubSourceDependencyAudit,
    copyMetahubPackages,
    prepareMetahubPackagesFromSnapshot,
    type SqlQueryable,
    type MetahubRow,
    type MetahubUserRow,
    type MetahubMemberListItem
} from '../../../persistence'
import { activeMetahubRowCondition } from '../../../persistence/metahubsQueryHelpers'
import { ensureMetahubAccess, ROLE_PERMISSIONS, assertNotOwner, MetahubRole } from '../../shared/guards'
import { resolveUserId } from '../../shared/routeAuth'
import { type MetahubRuntimePolicySnapshot, type VersionedLocalizedContent } from '@universo-react/types'
import { validateListQuery } from '../../shared/queryParams'
import { sanitizeLocalizedInput, buildLocalizedContent, ensureVLC } from '@universo-react/utils/vlc'
import { normalizeCodenameForStyle, isValidCodenameForStyle } from '@universo-react/utils/validation/codename'
import { codenameErrorMessage } from '../../shared/codenameStyleHelper'
import {
    requiredCodenamePayloadSchema,
    optionalCodenamePayloadSchema,
    getCodenamePayloadText,
    syncCodenamePayloadText,
    syncOptionalCodenamePayloadText
} from '../../shared/codenamePayload'
import type { CodenameStyle, CodenameAlphabet } from '@universo-react/types'
import { OptimisticLockError } from '@universo-react/utils'
import {
    buildManagedDynamicSchemaName as buildDynamicSchemaName,
    isManagedDynamicSchemaName as isDynamicSchemaName,
    quoteIdentifier
} from '@universo-react/migrations-core'
import { escapeLikeWildcards, getRequestDbExecutor, getRequestDbSession, type DbExecutor } from '../../../utils'
import type { DbTransactionOutcome } from '@universo-react/utils/database'
import { MetahubSchemaService } from '../services/MetahubSchemaService'
import { MetahubObjectsService } from '../services/MetahubObjectsService'
import { MetahubTreeEntitiesService } from '../services/MetahubTreeEntitiesService'
import { MetahubComponentsService } from '../services/MetahubComponentsService'
import { MetahubRecordsService } from '../services/MetahubRecordsService'
import { MetahubOptionValuesService } from '../services/MetahubOptionValuesService'
import { MetahubFixedValuesService } from '../services/MetahubFixedValuesService'
import { MetahubModulesService, toPublicMetahubModuleRecord } from '../../modules/services/MetahubModulesService'
import { ModuleSourceFileService } from '../../modules/services/ModuleSourceFileService'
import { MetahubPackagesService } from '../../packages/services/MetahubPackagesService'
import { PlayCanvasProjectFileService } from '../../playcanvas-projects/services/PlayCanvasProjectFileService'
import { PlayCanvasProjectSnapshotService } from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import { PlayCanvasProjectsService } from '../../playcanvas-projects/services/PlayCanvasProjectsService'
import type { PlayCanvasRuntimeManifestMetadataNormalizer } from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import { replacePlayCanvasPublicationManifests } from '../../playcanvas-projects/services/playCanvasProjectsStore'
import type { RestoredPlayCanvasProjectFileBackup } from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import { MetahubSettingsService } from '../../settings/services/MetahubSettingsService'
import { EntityTypeService } from '../../entities/services/EntityTypeService'
import { ActionService } from '../../entities/services/ActionService'
import { EventBindingService } from '../../entities/services/EventBindingService'
import { SnapshotSerializer, type MetahubSnapshot } from '../../publications/services/SnapshotSerializer'
import type { SnapshotRestoreIdMaps } from '../services/SnapshotRestoreService'

interface SuiteArchiveSourceRuntimeManifestIdentity {
    readonly projectId: string
    readonly sceneId: string | null
    readonly checksum: string
}
import {
    captureMetahubPublicationSourceSnapshot,
    metahubPublicationSourceSnapshotSchema
} from '../../publications/services/metahubPublicationSourceSnapshot'
import { isMetahubPublicationForkError, loadExactMetahubPublicationForkSnapshot } from '../services/MetahubPublicationForkService'
import { persistMetahubPublicationForkOrigin } from '../services/MetahubPublicationForkUpdateService'
import { validateInterpretationNetworkSnapshotMetadata } from '../../publications/services/interpretationNetworkSnapshotValidation'
import { SharedContainerService } from '../../shared/services/SharedContainerService'
import { SharedEntityOverridesService } from '../../shared/services/SharedEntityOverridesService'
import {
    alignPlayCanvasRuntimeManifestBindings,
    attachLayoutsToSnapshot,
    collectPlayCanvasRuntimeManifestProjectIds,
    validateSnapshotWidgetPlacements
} from '../../shared/snapshotLayouts'
import {
    createPoolSnapshotRestoreService,
    poolKnexTransaction,
    getDDLServices,
    uuidToLockKey,
    acquirePoolAdvisoryLock,
    releasePoolAdvisoryLock
} from '../../ddl'
import type { MetahubSnapshotTransportEnvelope } from '@universo-react/types'
import { SNAPSHOT_BUNDLE_CONSTRAINTS } from '@universo-react/types'
import { structureVersionToSemver } from '../services/structureVersions'
import { MetahubBranchesService } from '../../branches/services/MetahubBranchesService'
import { MetahubConflictError, MetahubNotFoundError, MetahubValidationError } from '../../shared/domainErrors'
import { DEFAULT_TEMPLATE_CODENAME } from '../../templates/data'
import { createLogger } from '../../../utils/logger'

const log = createLogger('metahubs')
const METAHUB_FORK_PROVENANCE_SETTING_KEY = '_platformo.forkProvenance'

// ---------------------------------------------------------------------------
// Codename defaults
// ---------------------------------------------------------------------------

const DEFAULT_CODENAME_STYLE: CodenameStyle = 'pascal-case'
const DEFAULT_CODENAME_ALPHABET: CodenameAlphabet = 'en-ru'
const DEFAULT_CODENAME_ALLOW_MIXED = false
const DEFAULT_CODENAME_AUTO_CONVERT_MIXED = true
const metahubExportQuerySchema = z
    .object({
        playCanvasMode: z.enum(['snapshot', 'snapshot-runtime']).optional()
    })
    .strict()

type GlobalMetahubCodenameConfig = {
    style: CodenameStyle
    alphabet: CodenameAlphabet
    allowMixed: boolean
    autoConvertMixedAlphabets: boolean
    localizedEnabled: boolean
}

type AdminSettingsRow = {
    key?: unknown
    value?: {
        _value?: unknown
    }
}

const isCodenameStyle = (value: unknown): value is CodenameStyle => value === 'pascal-case' || value === 'kebab-case'

const isCodenameAlphabet = (value: unknown): value is CodenameAlphabet => value === 'en' || value === 'ru' || value === 'en-ru'

const getGlobalMetahubCodenameConfig = async (exec: SqlQueryable): Promise<GlobalMetahubCodenameConfig> => {
    const fallback: GlobalMetahubCodenameConfig = {
        style: DEFAULT_CODENAME_STYLE,
        alphabet: DEFAULT_CODENAME_ALPHABET,
        allowMixed: DEFAULT_CODENAME_ALLOW_MIXED,
        autoConvertMixedAlphabets: DEFAULT_CODENAME_AUTO_CONVERT_MIXED,
        localizedEnabled: true
    }

    try {
        const rows = (await exec.query(
            `
                SELECT key, value
                FROM admin.cfg_settings
                WHERE category = $1
                                    AND ${activeAppRowCondition()}
                                    AND key IN ('codenameStyle', 'codenameAlphabet', 'codenameAllowMixedAlphabets', 'codenameAutoConvertMixedAlphabets', 'codenameLocalizedEnabled')
            `,
            ['metahubs']
        )) as AdminSettingsRow[]

        if (!Array.isArray(rows) || rows.length === 0) {
            return fallback
        }

        const byKey = new Map<string, unknown>()
        for (const row of rows) {
            if (typeof row.key === 'string') {
                byKey.set(row.key, row.value?._value)
            }
        }

        const rawStyle = byKey.get('codenameStyle')
        const rawAlphabet = byKey.get('codenameAlphabet')
        const rawAllowMixed = byKey.get('codenameAllowMixedAlphabets')
        const rawAutoConvertMixed = byKey.get('codenameAutoConvertMixedAlphabets')
        const rawLocalizedEnabled = byKey.get('codenameLocalizedEnabled')

        return {
            style: isCodenameStyle(rawStyle) ? rawStyle : fallback.style,
            alphabet: isCodenameAlphabet(rawAlphabet) ? rawAlphabet : fallback.alphabet,
            allowMixed: rawAllowMixed === true,
            autoConvertMixedAlphabets: rawAutoConvertMixed !== false,
            localizedEnabled: rawLocalizedEnabled !== false
        }
    } catch {
        return fallback
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isMetahubSchemaName = (schemaName: string): boolean => schemaName.startsWith('mhb_') && isDynamicSchemaName(schemaName)

const assertMetahubSchemaName = (schemaName: string): void => {
    if (!isMetahubSchemaName(schemaName)) {
        throw new Error(`Invalid metahub schema name: ${schemaName}`)
    }
}

const loadMetahubEntityCounts = async (exec: SqlQueryable, schemaName: string): Promise<Record<string, number>> => {
    if (!isMetahubSchemaName(schemaName)) {
        return {}
    }

    const schemaIdent = quoteIdentifier(schemaName)

    try {
        const countsResult = await exec.query<{ kind: string | null; count: number }>(
            `SELECT kind, COUNT(*)::int AS count
             FROM ${schemaIdent}._mhb_objects
             WHERE _upl_deleted = false
               AND _mhb_deleted = false
             GROUP BY kind`
        )

        return countsResult.reduce<Record<string, number>>((acc, row) => {
            if (typeof row.kind === 'string' && row.kind.length > 0) {
                acc[row.kind] = row.count ?? 0
            }
            return acc
        }, {})
    } catch {
        return {}
    }
}

const getEntityCount = (entityCounts: Record<string, number>, kind: string): number => {
    return typeof entityCounts[kind] === 'number' ? entityCounts[kind] : 0
}

const toMetahubCountsSummary = (entityCounts: Record<string, number>): { treeEntitiesCount: number; objectCollectionsCount: number } => ({
    treeEntitiesCount: getEntityCount(entityCounts, 'hub'),
    objectCollectionsCount: getEntityCount(entityCounts, 'object')
})

const safeErrorMessage = (error: unknown): string => {
    if (error instanceof Error) {
        return error.message
    }

    if (typeof error === 'string') {
        return error
    }

    if (error && typeof error === 'object') {
        const record = error as Record<string, unknown>
        for (const key of ['message', 'error', 'detail', 'details']) {
            const value = record[key]
            if (typeof value === 'string' && value.trim().length > 0) {
                return value
            }
        }

        try {
            return JSON.stringify(error)
        } catch {
            return 'Unknown object error'
        }
    }

    return String(error)
}

const resolveBearerAccessToken = (req: Request): string | null => {
    const headerValue = req.headers.authorization ?? req.headers.Authorization
    if (typeof headerValue !== 'string') return null
    return headerValue.startsWith('Bearer ') ? headerValue.slice(7) : null
}

const applyRlsContextToExecutor = async (executor: Pick<DbExecutor, 'query' | 'isReleased'>, accessToken: string): Promise<void> => {
    await applyRlsContext(
        {
            query: executor.query,
            isReleased: executor.isReleased
        },
        accessToken
    )
}

const runCommittedRlsTransaction = async <T>(
    executor: DbExecutor,
    accessToken: string,
    work: (tx: DbExecutor) => Promise<T>
): Promise<T> => {
    return executor.transaction(async (tx) => {
        await applyRlsContextToExecutor(tx, accessToken)
        return work(tx)
    })
}

const cleanupClonedSchemas = async (
    generator: { dropSchema: (schemaName: string) => Promise<void> },
    schemaNames: string[]
): Promise<string[]> => {
    const cleanupFailures: string[] = []
    for (const schemaName of schemaNames.slice().reverse()) {
        try {
            await generator.dropSchema(schemaName)
        } catch {
            cleanupFailures.push(schemaName)
        }
    }
    return cleanupFailures
}

const hasDatabaseErrorCode = (error: unknown, code: string): boolean => {
    if (!error || typeof error !== 'object') return false
    const root = error as { code?: string; driverError?: unknown; cause?: unknown }
    const nestedCause = root.cause && typeof root.cause === 'object' ? (root.cause as { driverError?: unknown }) : null
    return [root, root.driverError, root.cause, nestedCause?.driverError].some(
        (candidate) => candidate !== null && typeof candidate === 'object' && (candidate as { code?: string }).code === code
    )
}

type MetahubRecoveryState = 'active' | 'deleted' | 'missing' | 'unknown'

const assertTransactionOutcomeHooksAvailable = (exec: DbExecutor): void => {
    if (exec.registerTransactionOutcomeHook) return
    const error = new Error('Transaction outcome hooks are required for metahub file and schema consistency') as Error & {
        statusCode?: number
        code?: string
    }
    error.statusCode = 503
    error.code = 'TRANSACTION_OUTCOME_HOOKS_UNAVAILABLE'
    throw error
}

const getMetahubRecoveryState = async (recoveryExecutor: DbExecutor, metahubId: string): Promise<MetahubRecoveryState> => {
    const rows = await recoveryExecutor.query<{ uplDeleted: boolean; appDeleted: boolean }>(
        `SELECT _upl_deleted AS "uplDeleted", _app_deleted AS "appDeleted"
         FROM metahubs.obj_metahubs
         WHERE id = $1
         LIMIT 1`,
        [metahubId]
    )
    const row = rows[0]
    if (!row) return 'missing'
    if (row.uplDeleted === true && row.appDeleted === true) return 'deleted'
    if (row.uplDeleted === false && row.appDeleted === false) return 'active'
    return 'unknown'
}

const hasCopiedSchemaOwnership = async (recoveryExecutor: DbExecutor, metahubId: string, schemaNames: string[]): Promise<boolean> => {
    if (schemaNames.length === 0) return false
    const rows = await recoveryExecutor.query<{ schemaName: string }>(
        `SELECT schema_name AS "schemaName"
         FROM metahubs.obj_metahub_branches
         WHERE metahub_id = $1 AND schema_name = ANY($2::text[])
         LIMIT 1`,
        [metahubId, schemaNames]
    )
    return rows.length > 0
}

const registerTransactionOutcomeHook = (
    exec: DbExecutor,
    hook: (outcome: DbTransactionOutcome) => void | Promise<void>,
    key: string
): void => {
    assertTransactionOutcomeHooksAvailable(exec)
    if (!exec.registerTransactionOutcomeHook) return
    exec.registerTransactionOutcomeHook(hook, key)
}

const cleanupMetahubFileTrees = async (
    metahubId: string,
    sourceFileService: ModuleSourceFileService,
    playCanvasFileService: PlayCanvasProjectFileService
): Promise<void> => {
    const cleanupOperations = [
        { service: 'module-source', run: () => sourceFileService.deleteMetahubTree(metahubId) },
        { service: 'playcanvas-project-files', run: () => playCanvasFileService.deleteMetahubTree(metahubId) }
    ]
    const results = await Promise.allSettled(cleanupOperations.map(({ run }) => run()))
    const failures = results.flatMap((result, index) => {
        if (result.status !== 'rejected') return []
        const reason = result.reason
        const record = reason && typeof reason === 'object' ? (reason as Record<string, unknown>) : null
        const candidate = typeof record?.code === 'string' ? record.code : reason instanceof Error ? reason.message : null
        const errorCode = candidate && (/^[A-Z][A-Z0-9_.:-]{2,120}$/u.test(candidate) || /^\d{5}$/u.test(candidate)) ? candidate : null
        return [
            {
                service: cleanupOperations[index]?.service ?? 'unknown',
                errorName: reason instanceof Error ? reason.name : typeof reason,
                errorCode
            }
        ]
    })
    if (failures.length > 0) {
        log.error('Metahub file tree cleanup did not complete', {
            metahubId,
            failures
        })
        throw new Error('Metahub file tree cleanup did not complete')
    }
}

const inspectUnknownCopyOutcome = async (
    recoveryExecutor: DbExecutor | undefined,
    metahubId: string,
    schemaNames: string[]
): Promise<'owned' | 'unowned' | 'unknown'> => {
    if (!recoveryExecutor) return 'unknown'
    try {
        const state = await getMetahubRecoveryState(recoveryExecutor, metahubId)
        if (state !== 'missing') return 'owned'
        return (await hasCopiedSchemaOwnership(recoveryExecutor, metahubId, schemaNames)) ? 'owned' : 'unowned'
    } catch {
        return 'unknown'
    }
}

const isConfirmedMetahubDeleted = async (recoveryExecutor: DbExecutor | undefined, metahubId: string): Promise<boolean> => {
    if (!recoveryExecutor) return false
    try {
        return (await getMetahubRecoveryState(recoveryExecutor, metahubId)) === 'deleted'
    } catch {
        return false
    }
}

const reconcileSnapshotImportOutcome = async (
    outcome: DbTransactionOutcome,
    importFailed: boolean,
    metahubId: string,
    userId: string,
    schemaName: string,
    generator: { dropSchema: (schemaName: string) => Promise<void> },
    moduleSourceFileService: ModuleSourceFileService,
    playCanvasProjectFileService: PlayCanvasProjectFileService
): Promise<void> => {
    if (!importFailed && outcome.status === 'committed') return

    const recoveryExecutor = outcome.recoveryExecutor
    if (!recoveryExecutor) {
        log.warn('Preserved snapshot import artifacts because recovery access was unavailable', {
            metahubId,
            transactionStatus: outcome.status
        })
        return
    }

    let confirmedUnowned = false
    try {
        const state = await getMetahubRecoveryState(recoveryExecutor, metahubId)
        const reconciledState =
            state === 'active' && importFailed
                ? await recoveryExecutor
                      .transaction((tx) => cleanupImportedMetahubInTx(tx, metahubId, userId))
                      .then(() => getMetahubRecoveryState(recoveryExecutor, metahubId))
                : state
        if (reconciledState === 'deleted') {
            confirmedUnowned = true
        } else if (reconciledState === 'missing') {
            const branches = await recoveryExecutor.query<{ metahubId: string }>(
                `SELECT metahub_id AS "metahubId"
                 FROM metahubs.obj_metahub_branches
                 WHERE metahub_id = $1
                 LIMIT 1`,
                [metahubId]
            )
            confirmedUnowned = branches.length === 0
        }
    } catch {
        log.warn('Preserved snapshot import artifacts because ownership reconciliation failed', {
            metahubId,
            transactionStatus: outcome.status
        })
        return
    }

    if (!confirmedUnowned) {
        log.warn('Preserved snapshot import artifacts because metahub ownership remains unresolved', {
            metahubId,
            transactionStatus: outcome.status
        })
        return
    }

    const cleanupResults = await Promise.allSettled([
        generator.dropSchema(schemaName),
        cleanupMetahubFileTrees(metahubId, moduleSourceFileService, playCanvasProjectFileService)
    ])
    const failedOperationCount = cleanupResults.filter((result) => result.status === 'rejected').length
    if (failedOperationCount > 0) {
        log.error('Failed snapshot import cleanup did not complete', { metahubId, failedOperationCount })
        throw new Error('Failed snapshot import cleanup did not complete')
    }
    MetahubSchemaService.clearCache(metahubId)
}

const collectPlayCanvasSnapshotIdentityMaps = (
    snapshot: PlayCanvasProjectSnapshotSection | undefined
): { moduleIdMap: Map<string, string>; entityIdMap: Map<string, string> } => {
    const moduleIdMap = new Map<string, string>()
    const entityIdMap = new Map<string, string>()
    if (!snapshot) {
        return { moduleIdMap, entityIdMap }
    }

    for (const script of snapshot.scriptAssets) {
        if (script.moduleId) moduleIdMap.set(script.moduleId, script.moduleId)
    }
    for (const artifact of snapshot.generatedArtifacts) {
        if (artifact.sourceModuleId) moduleIdMap.set(artifact.sourceModuleId, artifact.sourceModuleId)
    }
    for (const binding of snapshot.sceneScriptBindings) {
        if (binding.platformoEntityId) entityIdMap.set(binding.platformoEntityId, binding.platformoEntityId)
    }

    return { moduleIdMap, entityIdMap }
}

const remapCopiedPlayCanvasPackagePointers = async (
    tx: DbExecutor,
    targetMetahubId: string,
    projectIdMap: Map<string, string>,
    userId: string
): Promise<void> => {
    for (const [sourceProjectId, targetProjectId] of projectIdMap) {
        await tx.query(
            `UPDATE metahubs.rel_metahub_packages
                SET config = jsonb_set(config, '{playcanvasProject,defaultProjectId}', to_jsonb($2::text), true),
                    _upl_updated_at = NOW(),
                    _upl_updated_by = $3,
                    _upl_version = _upl_version + 1
              WHERE metahub_id = $1
                AND is_active = true
                AND _upl_deleted = false
                AND _app_deleted = false
                AND config #>> '{playcanvasProject,defaultProjectId}' = $4`,
            [targetMetahubId, targetProjectId, userId, sourceProjectId]
        )
    }
}

const cleanupImportedMetahubInTx = async (tx: DbExecutor, metahubId: string, userId: string): Promise<void> => {
    const lockedMetahub = await findMetahubForUpdate(tx, metahubId)
    if (!lockedMetahub) {
        const schemaName = buildDynamicSchemaName({ prefix: 'mhb', ownerId: metahubId, branchNumber: 1 })
        assertMetahubSchemaName(schemaName)
        await tx.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`)
        return
    }

    const lockedBranches = await tx.query<{ schemaName: string | null }>(
        `SELECT schema_name AS "schemaName"
     FROM metahubs.obj_metahub_branches
     WHERE metahub_id = $1
     FOR UPDATE`,
        [metahubId]
    )

    const schemasToDrop = lockedBranches
        .map((branch) => branch.schemaName)
        .filter((schemaName): schemaName is string => Boolean(schemaName))

    for (const schemaName of schemasToDrop) {
        assertMetahubSchemaName(schemaName)
    }

    for (const schemaName of schemasToDrop) {
        const schemaIdent = quoteIdentifier(schemaName)
        await tx.query(`DROP SCHEMA IF EXISTS ${schemaIdent} CASCADE`)
    }

    await tx.query(
        `UPDATE metahubs.rel_metahub_source_dependencies
         SET _upl_deleted = true,
             _upl_deleted_at = NOW(),
             _upl_deleted_by = $2,
             _upl_updated_by = $2,
             _upl_updated_at = NOW(),
             _upl_version = _upl_version + 1
         WHERE parent_metahub_id = $1
           AND _upl_deleted = false
           AND _upl_archived = false`,
        [metahubId, userId]
    )

    await tx.query(
        `UPDATE metahubs.doc_publication_versions
     SET _upl_deleted = true,
         _upl_deleted_at = NOW(),
         _upl_deleted_by = $2,
         _app_deleted = true,
         _app_deleted_at = NOW(),
         _app_deleted_by = $2,
         _upl_updated_at = NOW(),
         _upl_version = _upl_version + 1
     WHERE publication_id IN (
         SELECT id FROM metahubs.doc_publications WHERE metahub_id = $1
     ) AND _upl_deleted = false AND _app_deleted = false`,
        [metahubId, userId]
    )

    await tx.query(
        `UPDATE metahubs.doc_publications
     SET _upl_deleted = true,
         _upl_deleted_at = NOW(),
         _upl_deleted_by = $2,
         _app_deleted = true,
         _app_deleted_at = NOW(),
         _app_deleted_by = $2,
         _upl_updated_at = NOW(),
         _upl_version = _upl_version + 1
     WHERE metahub_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
        [metahubId, userId]
    )

    await tx.query(
        `UPDATE metahubs.rel_metahub_users
     SET _upl_deleted = true,
         _upl_deleted_at = NOW(),
         _upl_deleted_by = $2,
         _app_deleted = true,
         _app_deleted_at = NOW(),
         _app_deleted_by = $2,
         _upl_updated_at = NOW(),
         _upl_version = _upl_version + 1
     WHERE metahub_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
        [metahubId, userId]
    )

    await tx.query(
        `UPDATE metahubs.obj_metahub_branches
     SET _upl_deleted = true,
         _upl_deleted_at = NOW(),
         _upl_deleted_by = $2,
         _app_deleted = true,
         _app_deleted_at = NOW(),
         _app_deleted_by = $2,
         _upl_updated_at = NOW(),
         _upl_version = _upl_version + 1
     WHERE metahub_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
        [metahubId, userId]
    )

    await softDelete(tx, 'metahubs', 'obj_metahubs', metahubId, userId)
}

interface UniqueViolationErrorLike {
    code?: string
    constraint?: string
    message?: string
    driverError?: UniqueViolationErrorLike
    cause?: unknown
}

const extractUniqueViolationError = (error: unknown): UniqueViolationErrorLike | null => {
    if (!error || typeof error !== 'object') return null

    const root = error as UniqueViolationErrorLike
    const nestedDriver = root.driverError
    const nestedCause = root.cause && typeof root.cause === 'object' ? (root.cause as UniqueViolationErrorLike) : null
    const nestedCauseDriver = nestedCause?.driverError

    const candidates: Array<UniqueViolationErrorLike | null | undefined> = [root, nestedDriver, nestedCause, nestedCauseDriver]
    for (const candidate of candidates) {
        if (candidate?.code === '23505') {
            return candidate
        }
    }
    return null
}

const resolveMetahubUniqueConflictError = (error: unknown): string | null => {
    const uniqueViolation = extractUniqueViolationError(error)
    if (!uniqueViolation) return null

    const constraint = uniqueViolation.constraint ?? ''
    if (constraint.includes('idx_metahubs_codename_active')) {
        return 'Codename already in use'
    }
    if (constraint.includes('idx_metahubs_slug_active')) {
        return 'Slug already in use'
    }
    if (constraint.includes('idx_branches_metahub_codename_active')) {
        return 'Branch codename already in use'
    }
    if (constraint.includes('idx_branches_metahub_number_active')) {
        return 'Branch number already in use'
    }
    return 'Unique constraint conflict'
}

const resolveMetahubCopyConflictError = (error: unknown): string | null => {
    const knownConflict = resolveMetahubUniqueConflictError(error)
    if (knownConflict) return knownConflict
    if (extractUniqueViolationError(error)) {
        return 'Unique constraint conflict while copying metahub'
    }
    return null
}

const normalizeLocaleCode = (locale: string): string => locale.split('-')[0].split('_')[0].toLowerCase()

const extractLocalizedInput = (value: VersionedLocalizedContent<string> | null | undefined): Record<string, string> => {
    if (!value?.locales || typeof value.locales !== 'object') {
        return {}
    }

    return Object.fromEntries(
        Object.entries(value.locales)
            .map(
                ([locale, entry]) => [normalizeLocaleCode(locale), typeof entry?.content === 'string' ? entry.content.trim() : ''] as const
            )
            .filter(([, content]) => content.length > 0)
    )
}

const buildImportedMetahubCodenameLocalizedInput = (
    name: VersionedLocalizedContent<string>,
    fallbackPrimaryText: string,
    attempt: number
): { localizedInput: Record<string, string>; primaryLocale: string } => {
    const primaryLocale = typeof name._primary === 'string' ? normalizeLocaleCode(name._primary) : 'en'
    const localizedInput = extractLocalizedInput(name)

    if (Object.keys(localizedInput).length === 0) {
        localizedInput[primaryLocale] = fallbackPrimaryText.trim() || 'Imported'
    }

    if (attempt <= 0) {
        return { localizedInput, primaryLocale }
    }

    const suffixIndex = attempt === 1 ? '' : String(attempt)
    return {
        primaryLocale,
        localizedInput: Object.fromEntries(
            Object.entries(localizedInput).map(([locale, content]) => [
                locale,
                `${content}${locale === 'ru' ? ` Импорт${suffixIndex}` : ` Imported${suffixIndex}`}`
            ])
        )
    }
}

const resolveImportedMetahubCodename = async (
    exec: SqlQueryable,
    name: VersionedLocalizedContent<string>,
    fallbackPrimaryText: string,
    config: GlobalMetahubCodenameConfig
): Promise<VersionedLocalizedContent<string>> => {
    const candidateNames = [name]
    const sourceCodename = fallbackPrimaryText.trim()
    if (sourceCodename.length > 0) {
        const sourceCodenameCandidate = buildLocalizedContent({ en: sourceCodename }, 'en', 'en')
        if (sourceCodenameCandidate) {
            candidateNames.push(sourceCodenameCandidate)
        }
    }

    for (const candidateName of candidateNames) {
        for (let attempt = 0; attempt < 100; attempt += 1) {
            const { localizedInput, primaryLocale } = buildImportedMetahubCodenameLocalizedInput(candidateName, 'Imported', attempt)
            const primarySourceText = localizedInput[primaryLocale] ?? Object.values(localizedInput)[0] ?? sourceCodename
            const normalizedPrimaryText = normalizeCodenameForStyle(primarySourceText, config.style, config.alphabet)

            if (
                !normalizedPrimaryText ||
                !isValidCodenameForStyle(normalizedPrimaryText, config.style, config.alphabet, config.allowMixed)
            ) {
                continue
            }

            const existingCodename = await findMetahubByCodename(exec, normalizedPrimaryText)
            if (existingCodename) {
                continue
            }

            const candidateSource = buildLocalizedContent(localizedInput, primaryLocale, 'en')
            const codename = syncCodenamePayloadText(candidateSource, primaryLocale, normalizedPrimaryText, config.style, config.alphabet)

            if (codename) {
                return codename
            }
        }
    }

    throw new Error('Failed to resolve unique imported metahub codename')
}

const isCommentVlc = (value: unknown): value is VersionedLocalizedContent<string> =>
    Boolean(value && typeof value === 'object' && 'locales' in value && '_primary' in value)

const resolveLocalizedCommentText = (commentValue: unknown): string | undefined => {
    if (typeof commentValue === 'string') {
        const trimmed = commentValue.trim()
        return trimmed.length > 0 ? trimmed : undefined
    }
    if (!isCommentVlc(commentValue)) return undefined

    const primary = commentValue._primary
    const primaryContent = commentValue.locales[primary]?.content
    if (typeof primaryContent === 'string' && primaryContent.trim().length > 0) {
        return primaryContent.trim()
    }

    for (const entry of Object.values(commentValue.locales)) {
        if (typeof entry?.content === 'string' && entry.content.trim().length > 0) {
            return entry.content.trim()
        }
    }

    return undefined
}

const normalizeCommentVlcOutput = (commentValue: unknown): VersionedLocalizedContent<string> | null =>
    isCommentVlc(commentValue) ? commentValue : null

const normalizeMemberCommentInput = (
    comment: Record<string, string | undefined> | null | undefined,
    primaryLocale?: string
): { commentVlc: VersionedLocalizedContent<string> | null; error?: string } => {
    if (comment === null) {
        return { commentVlc: null }
    }

    const sanitized = sanitizeLocalizedInput(comment ?? {})
    for (const value of Object.values(sanitized)) {
        if (value.length > 500) {
            return { commentVlc: null, error: 'Comment must be 500 characters or less' }
        }
    }

    const commentVlc = buildLocalizedContent(sanitized, primaryLocale, 'en')
    return { commentVlc: commentVlc ?? null }
}

const buildDefaultCopyNameInput = (name: unknown): Record<string, string> => {
    const locales = (name as { locales?: Record<string, { content?: string }> } | undefined)?.locales ?? {}
    const entries = Object.entries(locales)
        .map(([locale, value]) => [normalizeLocaleCode(locale), typeof value?.content === 'string' ? value.content.trim() : ''] as const)
        .filter(([, content]) => content.length > 0)

    if (entries.length === 0) {
        return { en: 'Copy (copy)' }
    }

    const result: Record<string, string> = {}
    for (const [locale, content] of entries) {
        const suffix = locale === 'ru' ? ' (копия)' : ' (copy)'
        result[locale] = `${content}${suffix}`
    }
    return result
}

const rollbackCopiedPlayCanvasProjectFiles = async (
    fileService: PlayCanvasProjectFileService,
    scope: { metahubId: string; branchSlug: string },
    backups: RestoredPlayCanvasProjectFileBackup[]
): Promise<void> => {
    for (const backup of backups.reverse()) {
        try {
            const current = await fileService.stat(scope, backup.sourcePath)
            if (!current.exists || current.checksum !== backup.writtenChecksum) {
                continue
            }
            if (backup.previousContent === null) {
                await fileService.delete(scope, backup.sourcePath, {
                    expectedCurrentChecksum: backup.writtenChecksum
                })
            } else {
                await fileService.write(scope, backup.sourcePath, backup.previousContent, {
                    expectedCurrentChecksum: backup.writtenChecksum,
                    mime: backup.mime
                })
            }
        } catch (rollbackError) {
            log.warn('Failed to roll back copied PlayCanvas project file', {
                metahubId: scope.metahubId,
                schemaName: scope.branchSlug,
                errorType: rollbackError instanceof Error ? 'Error' : typeof rollbackError
            })
        }
    }
}

// ---------------------------------------------------------------------------
// Controller factory
// ---------------------------------------------------------------------------

export function createMetahubsController(
    getDbExecutor: () => DbExecutor,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
) {
    const getServices = (req: Request) => {
        const exec = getRequestDbExecutor(req, getDbExecutor())
        const schemaService = new MetahubSchemaService(exec)
        const objectsService = new MetahubObjectsService(exec, schemaService)
        const branchesService = new MetahubBranchesService(exec)
        return { exec, schemaService, objectsService, branchesService }
    }

    const memberCommentInputSchema = z
        .union([z.string(), z.record(z.string(), z.string().optional())])
        .transform((value) => (typeof value === 'string' ? { en: value } : value))

    const mapMember = (member: MetahubUserRow | MetahubMemberListItem, email: string | null, nickname: string | null) => ({
        id: member.id,
        userId: member.userId,
        email,
        nickname,
        role: (member.role || 'member') as MetahubRole,
        comment: resolveLocalizedCommentText(member.comment),
        commentVlc: normalizeCommentVlcOutput(member.comment),
        createdAt: member._uplCreatedAt
    })

    const loadMembers = async (
        req: Request,
        metahubId: string,
        params?: { limit?: number; offset?: number; sortBy?: string; sortOrder?: string; search?: string }
    ): Promise<{ members: ReturnType<typeof mapMember>[]; total: number }> => {
        const exec = getRequestDbExecutor(req, getDbExecutor())

        try {
            const { items, total } = await listMetahubMembers(exec, {
                metahubId,
                limit: params?.limit ?? 100,
                offset: params?.offset ?? 0,
                sortBy: (params?.sortBy === 'email' ? 'email' : params?.sortBy === 'role' ? 'role' : 'created') as
                    | 'email'
                    | 'role'
                    | 'created',
                sortOrder: (params?.sortOrder?.toLowerCase() === 'asc' ? 'asc' : 'desc') as 'asc' | 'desc',
                search: params?.search ? escapeLikeWildcards(params.search.toLowerCase()) : undefined
            })

            const members = items.map((item) => mapMember(item, item.email, item.nickname))
            return { members, total }
        } catch (error) {
            log.error('Error loading metahub members:', error)
            throw error
        }
    }

    // ---- codenameDefaults ----
    const codenameDefaults = async (req: Request, res: Response) => {
        const config = await getGlobalMetahubCodenameConfig(getDbExecutor())
        return res.json({
            success: true,
            data: {
                style: config.style,
                alphabet: config.alphabet,
                allowMixed: config.allowMixed,
                autoConvertMixedAlphabets: config.autoConvertMixedAlphabets,
                localizedEnabled: config.localizedEnabled
            }
        })
    }

    // ---- list ----
    const list = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        let validatedQuery
        try {
            validatedQuery = validateListQuery(req.query)
        } catch (error) {
            if (error instanceof z.ZodError) {
                return res.status(400).json({ error: 'Invalid query', details: error.flatten() })
            }
            throw error
        }
        const { limit, offset, sortBy, sortOrder, search, showAll } = validatedQuery

        const q = dbSession && !dbSession.isReleased() ? dbSession : exec
        const isSu = await isSuperuser(q, userId)
        const canShowAll = showAll && isSu

        const { items: metahubs, total } = await listMetahubsStore(exec, {
            userId,
            showAll: canShowAll,
            limit,
            offset,
            sortBy: (sortBy === 'codename' ? 'codename' : sortBy === 'name' ? 'name' : sortBy === 'created' ? 'created' : 'updated') as
                | 'name'
                | 'codename'
                | 'created'
                | 'updated',
            sortOrder: (sortOrder?.toLowerCase() === 'asc' ? 'asc' : 'desc') as 'asc' | 'desc',
            search: search ?? undefined
        })

        const globalRoleName = isSu ? await getGlobalRoleCodename(q, userId) : null
        const metahubCounts = await Promise.all(
            metahubs.map(async (metahub) => {
                const defaultBranchId = metahub.defaultBranchId ?? null
                if (!defaultBranchId) {
                    return {}
                }

                const branch = await findBranchByIdAndMetahub(exec, defaultBranchId, metahub.id)
                const schemaName = branch?.schemaName ?? null

                if (!schemaName) {
                    return {}
                }

                return loadMetahubEntityCounts(exec, schemaName)
            })
        )

        const result = metahubs.map((m, index) => {
            const role = m.membershipRole ? (m.membershipRole as MetahubRole) : globalRoleName ? 'owner' : 'member'
            const accessType = m.membershipRole ? 'member' : globalRoleName ?? 'member'
            const permissions = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.member
            const counts = toMetahubCountsSummary(metahubCounts[index] ?? {})

            return {
                id: m.id,
                name: m.name,
                description: m.description,
                codename: m.codename,
                slug: m.slug,
                isPublic: m.isPublic,
                templateId: m.templateId ?? null,
                templateVersionId: m.templateVersionId ?? null,
                version: m._uplVersion || 1,
                createdAt: m._uplCreatedAt,
                updatedAt: m._uplUpdatedAt,
                treeEntitiesCount: counts.treeEntitiesCount,
                objectCollectionsCount: counts.objectCollectionsCount,
                membersCount: m.membersCount,
                role,
                accessType,
                permissions
            }
        })

        return res.json({ items: result, total, limit, offset })
    }

    // ---- getById ----
    const getById = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec, objectsService } = getServices(req)
        const dbSession = getRequestDbSession(req)

        const ctx = await ensureMetahubAccess(exec, userId, metahubId, undefined, dbSession)

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) return res.status(404).json({ error: 'Metahub not found' })

        const treeEntitiesService = new MetahubTreeEntitiesService(exec, new MetahubSchemaService(exec))
        let treeEntitiesCount = 0
        try {
            const { total } = await treeEntitiesService.findAll(metahubId, { limit: 1, offset: 0 }, userId)
            treeEntitiesCount = total
        } catch {
            // Ignore errors (e.g. schema not found yet)
        }

        let objectCollectionsCount = 0
        try {
            objectCollectionsCount = await objectsService.countByKind(metahubId, 'object', userId)
        } catch {
            // Ignore error (e.g. schema not found)
        }

        const { total: membersCount } = await loadMembers(req, metahubId, { limit: 1 })

        const role = ctx.membership.role as MetahubRole
        const permissions = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.member

        return res.json({
            id: metahub.id,
            name: metahub.name,
            description: metahub.description,
            codename: metahub.codename,
            slug: metahub.slug,
            isPublic: metahub.isPublic,
            templateId: metahub.templateId ?? null,
            templateVersionId: metahub.templateVersionId ?? null,
            version: metahub._uplVersion || 1,
            createdAt: metahub._uplCreatedAt,
            updatedAt: metahub._uplUpdatedAt,
            treeEntitiesCount,
            objectCollectionsCount,
            membersCount,
            role,
            accessType: ctx.isSynthetic ? ctx.globalRole : 'member',
            permissions
        })
    }

    // ---- boardSummary ----
    const boardSummary = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, undefined, dbSession)

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) return res.status(404).json({ error: 'Metahub not found' })

        const membership = await findMetahubMembership(exec, metahubId, userId)
        const activeBranchId = membership?.activeBranchId ?? metahub.defaultBranchId ?? null

        let entityCounts: Record<string, number> = {}

        if (activeBranchId) {
            const activeBranch = await findBranchByIdAndMetahub(exec, activeBranchId, metahubId)
            const schemaName = activeBranch?.schemaName ?? null

            if (schemaName) {
                entityCounts = await loadMetahubEntityCounts(exec, schemaName)
            }
        }

        const [branchesCount, publicationsCount, membersCount] = await Promise.all([
            countBranches(exec, metahubId),
            exec
                .query<{ count: number }>(
                    `SELECT COUNT(*)::int as count FROM metahubs.doc_publications WHERE metahub_id = $1 AND ${activeMetahubRowCondition()}`,
                    [metahubId]
                )
                .then((r) => r[0]?.count ?? 0),
            countMetahubMembers(exec, metahubId)
        ])

        const versionsResult = await exec.query<{ count: number }>(
            `SELECT COUNT(*)::int as count
       FROM metahubs.doc_publication_versions pv
       JOIN metahubs.doc_publications p ON p.id = pv.publication_id
       WHERE p.metahub_id = $1
         AND ${activeMetahubRowCondition('p')} AND ${activeMetahubRowCondition('pv')}`,
            [metahubId]
        )

        const applicationsResult = await exec.query<{ count: number }>(
            `SELECT COUNT(DISTINCT a.id)::int as count
       FROM applications.obj_applications a
       JOIN applications.obj_connectors c ON c.application_id = a.id
       JOIN applications.rel_connector_publications cp ON cp.connector_id = c.id
       JOIN metahubs.doc_publications p ON p.id = cp.publication_id
       WHERE p.metahub_id = $1
         AND ${activeMetahubRowCondition('p')} AND ${activeAppRowCondition('a')}
         AND ${activeAppRowCondition('c')} AND ${activeAppRowCondition('cp')}`,
            [metahubId]
        )

        return res.json({
            metahubId,
            activeBranchId,
            branchesCount,
            entityCounts,
            membersCount,
            publicationsCount,
            publicationVersionsCount: versionsResult?.[0]?.count ?? 0,
            applicationsCount: applicationsResult?.[0]?.count ?? 0
        })
    }

    // ---- create ----
    const create = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const localizedInputSchema = z
            .union([z.string().min(1).max(255), z.record(z.string(), z.string())])
            .transform((val) => (typeof val === 'string' ? { en: val } : val))

        const optionalLocalizedInputSchema = z
            .union([z.string(), z.record(z.string(), z.string())])
            .transform((val) => (typeof val === 'string' ? { en: val } : val))

        const schema = z.object({
            name: localizedInputSchema,
            description: optionalLocalizedInputSchema.optional(),
            namePrimaryLocale: z.string().optional(),
            descriptionPrimaryLocale: z.string().optional(),
            codename: requiredCodenamePayloadSchema,
            slug: z
                .string()
                .min(1)
                .max(100)
                .regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens')
                .optional(),
            isPublic: z.boolean().optional(),
            templateId: z.string().uuid().optional(),
            templateCodename: z.string().trim().min(1).max(120).optional(),
            createOptions: z
                .object({
                    presetToggles: z.record(z.string(), z.boolean()).optional()
                })
                .optional()
        })

        const result = schema.safeParse(req.body)
        if (!result.success) {
            return res.status(400).json({ error: 'Invalid input', details: result.error.flatten() })
        }

        const { exec } = getServices(req)
        const accessToken = resolveBearerAccessToken(req)
        const codenameConfig = await getGlobalMetahubCodenameConfig(exec)

        const normalizedCodename = normalizeCodenameForStyle(
            getCodenamePayloadText(result.data.codename),
            codenameConfig.style,
            codenameConfig.alphabet
        )
        if (
            !normalizedCodename ||
            !isValidCodenameForStyle(normalizedCodename, codenameConfig.style, codenameConfig.alphabet, codenameConfig.allowMixed)
        ) {
            return res.status(400).json({
                error: 'Invalid input',
                details: {
                    codename: [codenameErrorMessage(codenameConfig.style, codenameConfig.alphabet, codenameConfig.allowMixed)]
                }
            })
        }

        const existingCodename = await findMetahubByCodename(exec, normalizedCodename)
        if (existingCodename) {
            return res.status(409).json({ error: 'Codename already in use' })
        }

        if (result.data.slug) {
            const existing = await findMetahubBySlug(exec, result.data.slug)
            if (existing) {
                return res.status(409).json({ error: 'Slug already in use' })
            }
        }

        const sanitizedName = sanitizeLocalizedInput(result.data.name)
        if (Object.keys(sanitizedName).length === 0) {
            return res.status(400).json({ error: 'Invalid input', details: { name: ['Name is required'] } })
        }

        const nameVlc = buildLocalizedContent(sanitizedName, result.data.namePrimaryLocale, 'en')
        if (!nameVlc) {
            return res.status(400).json({ error: 'Invalid input', details: { name: ['Name is required'] } })
        }

        let descriptionVlc = undefined
        if (result.data.description) {
            const sanitizedDescription = sanitizeLocalizedInput(result.data.description)
            if (Object.keys(sanitizedDescription).length > 0) {
                descriptionVlc = buildLocalizedContent(
                    sanitizedDescription,
                    result.data.descriptionPrimaryLocale,
                    result.data.namePrimaryLocale ?? 'en'
                )
            }
        }

        const codenameVlc = syncCodenamePayloadText(
            result.data.codename,
            result.data.namePrimaryLocale ?? 'en',
            normalizedCodename,
            codenameConfig.style,
            codenameConfig.alphabet
        )
        if (!codenameVlc) {
            return res.status(400).json({ error: 'Invalid input', details: { codename: ['Codename is required'] } })
        }

        if (result.data.templateId && result.data.templateCodename) {
            return res.status(400).json({
                error: 'Invalid input',
                details: {
                    template: ['Provide either templateId or templateCodename, not both']
                }
            })
        }

        let templateId: string | undefined
        let templateVersionId: string | undefined
        if (result.data.templateId) {
            const template = await findTemplateByIdNotDeleted(exec, result.data.templateId)
            if (!template || !template.isActive) {
                return res.status(404).json({ error: 'Template not found or inactive' })
            }
            if (!template.activeVersionId) {
                return res.status(400).json({ error: 'Template has no active version' })
            }
            templateId = template.id
            templateVersionId = template.activeVersionId
        } else if (result.data.templateCodename) {
            const template = await findTemplateByCodename(exec, result.data.templateCodename)
            if (!template || !template.isActive) {
                return res.status(404).json({ error: 'Template not found or inactive' })
            }
            if (!template.activeVersionId) {
                return res.status(400).json({ error: 'Template has no active version' })
            }
            templateId = template.id
            templateVersionId = template.activeVersionId
        } else {
            const defaultTemplate = await findTemplateByCodename(exec, DEFAULT_TEMPLATE_CODENAME)
            if (defaultTemplate?.isActive && defaultTemplate.activeVersionId) {
                templateId = defaultTemplate.id
                templateVersionId = defaultTemplate.activeVersionId
            }
        }

        const branchName = buildLocalizedContent({ en: 'Main', ru: 'Основная' }, 'en', 'en')
        const branchDescription = buildLocalizedContent({ en: 'Your first branch', ru: 'Ваша первая ветка' }, 'en', 'en')
        if (!branchName) {
            return res.status(500).json({ error: 'Failed to build default branch name' })
        }

        let metahub: MetahubRow
        const rootExec = getPoolExecutor()
        try {
            metahub = accessToken
                ? await runCommittedRlsTransaction(rootExec, accessToken, async (tx) => {
                      const saved = await createMetahubStore(tx, {
                          name: nameVlc,
                          description: descriptionVlc,
                          codename: codenameVlc,
                          slug: result.data.slug,
                          isPublic: result.data.isPublic ?? false,
                          templateId: templateId ?? null,
                          templateVersionId: templateVersionId ?? null,
                          userId
                      })

                      await addMetahubMember(tx, {
                          metahubId: saved.id,
                          userId,
                          role: 'owner',
                          createdBy: userId
                      })

                      const txBranchesService = new MetahubBranchesService(tx)
                      await txBranchesService.createInitialBranch({
                          metahubId: saved.id,
                          name: branchName,
                          description: branchDescription ?? null,
                          createdBy: userId,
                          createOptions: result.data.createOptions
                      })

                      return saved
                  })
                : await exec.transaction(async (tx) => {
                      const saved = await createMetahubStore(tx, {
                          name: nameVlc,
                          description: descriptionVlc,
                          codename: codenameVlc,
                          slug: result.data.slug,
                          isPublic: result.data.isPublic ?? false,
                          templateId: templateId ?? null,
                          templateVersionId: templateVersionId ?? null,
                          userId
                      })

                      await addMetahubMember(tx, {
                          metahubId: saved.id,
                          userId,
                          role: 'owner',
                          createdBy: userId
                      })

                      const txBranchesService = new MetahubBranchesService(tx)
                      await txBranchesService.createInitialBranch({
                          metahubId: saved.id,
                          name: branchName,
                          description: branchDescription ?? null,
                          createdBy: userId,
                          createOptions: result.data.createOptions
                      })

                      return saved
                  })
        } catch (error) {
            const conflictMessage = resolveMetahubUniqueConflictError(error)
            if (conflictMessage) {
                return res.status(409).json({ error: conflictMessage })
            }
            throw error
        }

        return res.status(201).json({
            id: metahub.id,
            name: metahub.name,
            description: metahub.description,
            codename: metahub.codename,
            slug: metahub.slug,
            isPublic: metahub.isPublic,
            templateId: metahub.templateId ?? null,
            templateVersionId: metahub.templateVersionId ?? null,
            version: metahub._uplVersion || 1,
            createdAt: metahub._uplCreatedAt,
            updatedAt: metahub._uplUpdatedAt,
            role: 'owner',
            accessType: 'member',
            permissions: ROLE_PERMISSIONS.owner
        })
    }

    // ---- copy ----
    const copy = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, 'manageMetahub', dbSession)

        const localizedInputSchema = z
            .union([z.string().min(1).max(255), z.record(z.string(), z.string())])
            .transform((val) => (typeof val === 'string' ? { en: val } : val))

        const optionalLocalizedInputSchema = z
            .union([z.string(), z.record(z.string(), z.string())])
            .transform((val) => (typeof val === 'string' ? { en: val } : val))

        const schema = z.object({
            name: localizedInputSchema.optional(),
            description: optionalLocalizedInputSchema.optional(),
            namePrimaryLocale: z.string().optional(),
            descriptionPrimaryLocale: z.string().optional(),
            codename: optionalCodenamePayloadSchema,
            slug: z
                .string()
                .min(1)
                .max(100)
                .regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens')
                .optional(),
            isPublic: z.boolean().optional(),
            copyDefaultBranchOnly: z.boolean().optional().default(true),
            copyAccess: z.boolean().optional().default(false),
            forkFromPublication: z
                .object({
                    publicationId: uuidV7Schema,
                    publicationVersionId: uuidV7Schema,
                    snapshotHash: z.string().regex(/^[a-f0-9]{64}$/u)
                })
                .strict()
                .optional()
        })

        const parsed = schema.safeParse(req.body ?? {})
        if (!parsed.success) {
            return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })
        }

        const sourceMetahub = await findMetahubById(exec, metahubId)
        if (!sourceMetahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const allSourceBranches = await findBranchesByMetahub(exec, metahubId)
        const sourceBranches = allSourceBranches.filter((b) => !b._uplDeleted && !b._appDeleted)
        if (sourceBranches.length === 0) {
            return res.status(409).json({ error: 'Metahub has no branches to copy' })
        }

        const defaultSourceBranch = sourceBranches.find((branch) => branch.id === sourceMetahub.defaultBranchId) ?? sourceBranches[0]
        let publicationFork: Awaited<ReturnType<typeof loadExactMetahubPublicationForkSnapshot>> | null = null
        if (parsed.data.forkFromPublication) {
            if (!parsed.data.copyDefaultBranchOnly) {
                return res.status(400).json({ error: 'METAHUB_FORK_REQUIRES_SINGLE_PUBLICATION_BRANCH' })
            }
            try {
                publicationFork = await loadExactMetahubPublicationForkSnapshot(exec, userId, metahubId, parsed.data.forkFromPublication)
            } catch (error) {
                if (isMetahubPublicationForkError(error)) {
                    return res.status(error.statusCode).json({ error: error.code })
                }
                throw error
            }
        }
        const forkSourceBranch = publicationFork?.sourceBranchId
            ? sourceBranches.find((branch) => branch.id === publicationFork?.sourceBranchId) ?? defaultSourceBranch
            : defaultSourceBranch
        const selectedSourceBranches = publicationFork
            ? [forkSourceBranch]
            : parsed.data.copyDefaultBranchOnly
            ? [defaultSourceBranch]
            : sourceBranches

        const requestedName = parsed.data.name ? sanitizeLocalizedInput(parsed.data.name) : buildDefaultCopyNameInput(sourceMetahub.name)
        if (Object.keys(requestedName).length === 0) {
            return res.status(400).json({ error: 'Invalid input', details: { name: ['Name is required'] } })
        }

        const nameVlc = buildLocalizedContent(requestedName, parsed.data.namePrimaryLocale, sourceMetahub.name?._primary ?? 'en')
        if (!nameVlc) {
            return res.status(400).json({ error: 'Invalid input', details: { name: ['Name is required'] } })
        }

        let descriptionVlc = sourceMetahub.description
        if (parsed.data.description !== undefined) {
            const sanitizedDescription = sanitizeLocalizedInput(parsed.data.description)
            if (Object.keys(sanitizedDescription).length > 0) {
                descriptionVlc =
                    buildLocalizedContent(
                        sanitizedDescription,
                        parsed.data.descriptionPrimaryLocale,
                        parsed.data.namePrimaryLocale ?? sourceMetahub.description?._primary ?? sourceMetahub.name?._primary ?? 'en'
                    ) ?? null
            } else {
                descriptionVlc = null
            }
        }

        const codenameFallbackLocale = parsed.data.namePrimaryLocale ?? sourceMetahub.name?._primary ?? 'en'

        const codenameConfig = await getGlobalMetahubCodenameConfig(exec)
        const copySuffix = codenameConfig.style === 'pascal-case' ? 'Copy' : '-copy'
        const normalizedCodename = normalizeCodenameForStyle(
            parsed.data.codename
                ? getCodenamePayloadText(parsed.data.codename)
                : `${getCodenamePayloadText(sourceMetahub.codename)}${copySuffix}`,
            codenameConfig.style,
            codenameConfig.alphabet
        )
        if (
            !normalizedCodename ||
            !isValidCodenameForStyle(normalizedCodename, codenameConfig.style, codenameConfig.alphabet, codenameConfig.allowMixed)
        ) {
            return res.status(400).json({
                error: 'Invalid input',
                details: {
                    codename: [codenameErrorMessage(codenameConfig.style, codenameConfig.alphabet, codenameConfig.allowMixed)]
                }
            })
        }

        const codenameVlc = syncCodenamePayloadText(
            parsed.data.codename ?? sourceMetahub.codename,
            codenameFallbackLocale,
            normalizedCodename,
            codenameConfig.style,
            codenameConfig.alphabet
        )
        if (!codenameVlc) {
            return res.status(400).json({ error: 'Invalid input', details: { codename: ['Codename is required'] } })
        }

        const existingCodename = await findMetahubByCodename(exec, normalizedCodename)
        if (existingCodename) {
            return res.status(409).json({ error: 'Codename already in use' })
        }

        const slugCandidate = parsed.data.slug ?? (sourceMetahub.slug ? `${sourceMetahub.slug}-copy` : undefined)
        if (slugCandidate) {
            const existingSlug = await findMetahubBySlug(exec, slugCandidate)
            if (existingSlug) {
                return res.status(409).json({ error: 'Slug already in use' })
            }
        }

        const [{ id: newMetahubId }] = await exec.query<{ id: string }>(`SELECT public.uuid_generate_v7() AS id`)

        const branchClonePlan = selectedSourceBranches.map((sourceBranch, index) => ({
            sourceBranch,
            branchNumber: index + 1,
            schemaName: buildDynamicSchemaName({ prefix: 'mhb', ownerId: newMetahubId, branchNumber: index + 1 })
        }))

        const { cloner, generator } = getDDLServices()
        const createdSchemas: string[] = []
        const uncertainSchemaReservations: string[] = []
        const sourceFileService = new ModuleSourceFileService()
        const playCanvasProjectFileService = new PlayCanvasProjectFileService()
        const defaultBranchPlayCanvasProjectIdMap = new Map<string, string>()
        const copyLockKey = uuidToLockKey(newMetahubId)
        let copyLockAcquired = false
        let copySideEffectsStarted = false
        let fileCopyStarted = false
        let copyMetadataCreated = false
        let publicationForkRestoreIdMaps: SnapshotRestoreIdMaps | null = null

        registerTransactionOutcomeHook(
            exec,
            async (outcome) => {
                try {
                    if (!copySideEffectsStarted) return
                    if (outcome.status === 'committed' && copyMetadataCreated) return
                    let schemasToClean = createdSchemas
                    if (outcome.status === 'unknown' || outcome.status === 'committed') {
                        const targetState = await inspectUnknownCopyOutcome(
                            outcome.recoveryExecutor,
                            newMetahubId,
                            branchClonePlan.map((item) => item.schemaName)
                        )
                        if (targetState !== 'unowned') {
                            log.warn('Preserved copied metahub files and schemas because transaction ownership could not be disproved', {
                                metahubId: newMetahubId,
                                ownershipState: targetState
                            })
                            return
                        }
                        schemasToClean = [...createdSchemas, ...uncertainSchemaReservations]
                    } else if (uncertainSchemaReservations.length > 0) {
                        log.warn('Preserved schemas after an ambiguous schema reservation failure', {
                            metahubId: newMetahubId,
                            schemaCount: uncertainSchemaReservations.length
                        })
                    }

                    const cleanupResults = await Promise.allSettled([
                        fileCopyStarted
                            ? cleanupMetahubFileTrees(newMetahubId, sourceFileService, playCanvasProjectFileService)
                            : Promise.resolve(),
                        cleanupClonedSchemas(generator, schemasToClean)
                    ])
                    const schemaCleanup = cleanupResults[1]
                    const failedSchemaCount = schemaCleanup.status === 'fulfilled' ? schemaCleanup.value.length : 1
                    const failedOperationCount = cleanupResults.filter((result) => result.status === 'rejected').length
                    if (failedOperationCount > 0 || failedSchemaCount > 0) {
                        log.error('Copied metahub rollback cleanup did not complete', {
                            metahubId: newMetahubId,
                            failedOperationCount,
                            failedSchemaCount
                        })
                        throw new Error('Copied metahub rollback cleanup did not complete')
                    }
                } finally {
                    if (copyLockAcquired) {
                        copyLockAcquired = false
                        await releasePoolAdvisoryLock(copyLockKey)
                    }
                }
            },
            `metahub-copy:${newMetahubId}`
        )

        copyLockAcquired = await acquirePoolAdvisoryLock(copyLockKey)
        if (!copyLockAcquired) {
            return res.status(409).json({ error: 'Could not acquire metahub copy lock. Please retry.' })
        }

        for (const planItem of branchClonePlan) {
            if (await generator.schemaExists(planItem.schemaName)) {
                throw new MetahubConflictError('Metahub copy target schema already exists', {
                    messageCode: 'metahub.copy.targetSchemaConflict'
                })
            }
        }

        copySideEffectsStarted = true

        for (const planItem of branchClonePlan) {
            // Track before cloning so a partially-created schema is cleaned after the
            // enclosing RLS transaction outcome is known. The advisory lock excludes
            // a concurrent copy that received the same generated metahub UUID.
            try {
                await poolKnexTransaction(async (trx) => {
                    await trx.raw(`CREATE SCHEMA ${quoteIdentifier(planItem.schemaName)}`)
                })
                createdSchemas.push(planItem.schemaName)
            } catch (error) {
                // A schema that appeared after preflight belongs to another operation;
                // never add it to this request's rollback cleanup list. Other errors
                // may hide a successful DDL COMMIT, so reconcile them only when the
                // outer outcome is unknown and metadata confirms no owner.
                if (!hasDatabaseErrorCode(error, '42P06')) {
                    uncertainSchemaReservations.push(planItem.schemaName)
                }
                throw error
            }
            if (publicationFork) {
                await new MetahubSchemaService(exec).initializeSchema(planItem.schemaName, undefined, {
                    presetToggles: {
                        hub: false,
                        page: false,
                        object: false,
                        set: false,
                        enumeration: false,
                        ledger: false
                    }
                })
            } else {
                await cloner.clone({
                    sourceSchema: planItem.sourceBranch.schemaName,
                    targetSchema: planItem.schemaName,
                    dropTargetSchemaIfExists: false,
                    createTargetSchema: false,
                    copyData: true
                })
            }
        }

        try {
            if (!publicationFork) {
                for (const planItem of branchClonePlan) {
                    fileCopyStarted = true
                    await sourceFileService.copyTree(
                        { metahubId, branchSlug: planItem.sourceBranch.schemaName },
                        { metahubId: newMetahubId, branchSlug: planItem.schemaName }
                    )
                    const snapshot = await new PlayCanvasProjectSnapshotService(
                        exec,
                        { ensureSchema: async () => planItem.sourceBranch.schemaName } as never,
                        playCanvasProjectFileService,
                        normalizeRuntimeManifestMetadata
                    ).exportSnapshotFromSchema(metahubId, planItem.sourceBranch.schemaName)
                    const { moduleIdMap, entityIdMap } = collectPlayCanvasSnapshotIdentityMaps(snapshot)
                    const restoredPlayCanvasFileBackups: RestoredPlayCanvasProjectFileBackup[] = []
                    const branchPlayCanvasRestoreResult = await poolKnexTransaction(async (trx) =>
                        new PlayCanvasProjectSnapshotService(
                            createKnexExecutor(trx),
                            { ensureSchema: async () => planItem.schemaName } as never,
                            playCanvasProjectFileService,
                            normalizeRuntimeManifestMetadata
                        ).restoreSnapshot({
                            trx,
                            metahubId: newMetahubId,
                            schemaName: planItem.schemaName,
                            snapshot,
                            moduleIdMap,
                            entityIdMap,
                            userId,
                            restoredFileBackups: restoredPlayCanvasFileBackups
                        })
                    ).catch(async (error) => {
                        await rollbackCopiedPlayCanvasProjectFiles(
                            playCanvasProjectFileService,
                            { metahubId: newMetahubId, branchSlug: planItem.schemaName },
                            restoredPlayCanvasFileBackups
                        )
                        throw error
                    })
                    if (planItem.sourceBranch.id === defaultSourceBranch.id) {
                        for (const [sourceProjectId, targetProjectId] of branchPlayCanvasRestoreResult.projectIdMap) {
                            defaultBranchPlayCanvasProjectIdMap.set(sourceProjectId, targetProjectId)
                        }
                    }
                }
            }

            const copied = await exec.transaction(async (tx) => {
                const copiedMetahub = await createMetahubStore(tx, {
                    id: newMetahubId,
                    name: nameVlc,
                    description: descriptionVlc,
                    codename: codenameVlc,
                    slug: slugCandidate,
                    isPublic: parsed.data.isPublic ?? sourceMetahub.isPublic,
                    lastBranchNumber: branchClonePlan.length,
                    templateId: sourceMetahub.templateId ?? null,
                    templateVersionId: sourceMetahub.templateVersionId ?? null,
                    userId
                })
                log.info('saving copied metahub entity', {
                    id: copiedMetahub.id,
                    codename: JSON.stringify(copiedMetahub.codename),
                    sourceCodename: JSON.stringify(sourceMetahub.codename)
                })

                const branchIdMap = new Map<string, string>()
                for (const planItem of branchClonePlan) {
                    const savedBranch = await createBranch(tx, {
                        metahubId: copiedMetahub.id,
                        name: planItem.sourceBranch.name,
                        description: planItem.sourceBranch.description ?? null,
                        codename: planItem.sourceBranch.codename,
                        branchNumber: planItem.branchNumber,
                        schemaName: planItem.schemaName,
                        structureVersion: structureVersionToSemver(planItem.sourceBranch.structureVersion),
                        lastTemplateVersionId: planItem.sourceBranch.lastTemplateVersionId ?? null,
                        lastTemplateVersionLabel: planItem.sourceBranch.lastTemplateVersionLabel ?? null,
                        lastTemplateSyncedAt: planItem.sourceBranch.lastTemplateSyncedAt ?? null,
                        userId
                    })
                    branchIdMap.set(planItem.sourceBranch.id, savedBranch.id)
                }

                for (const planItem of branchClonePlan) {
                    if (!planItem.sourceBranch.sourceBranchId) continue
                    const branchId = branchIdMap.get(planItem.sourceBranch.id)
                    const mappedSourceId = branchIdMap.get(planItem.sourceBranch.sourceBranchId)
                    if (!branchId || !mappedSourceId) continue
                    await tx.query(`UPDATE metahubs.obj_metahub_branches SET source_branch_id = $1, _upl_updated_by = $2 WHERE id = $3`, [
                        mappedSourceId,
                        userId,
                        branchId
                    ])
                }

                const copiedDefaultBranchId = branchIdMap.get((publicationFork ? forkSourceBranch : defaultSourceBranch).id) ?? null
                await updateMetahubStore(tx, copiedMetahub.id, {
                    defaultBranchId: copiedDefaultBranchId,
                    lastBranchNumber: branchClonePlan.length,
                    userId
                })

                await addMetahubMember(tx, {
                    metahubId: copiedMetahub.id,
                    userId,
                    role: 'owner',
                    activeBranchId: copiedDefaultBranchId,
                    createdBy: userId
                })

                if (!publicationFork) {
                    await copyMetahubPackages(tx, {
                        sourceMetahubId: metahubId,
                        targetMetahubId: copiedMetahub.id,
                        userId
                    })
                    await remapCopiedPlayCanvasPackagePointers(tx, copiedMetahub.id, defaultBranchPlayCanvasProjectIdMap, userId)
                }

                if (parsed.data.copyAccess) {
                    const sourceMembers = await tx.query<{
                        userId: string
                        role: string
                        comment: unknown
                        activeBranchId: string | null
                    }>(
                        `SELECT user_id AS "userId", role, comment, active_branch_id AS "activeBranchId"
             FROM metahubs.rel_metahub_users
             WHERE metahub_id = $1 AND _upl_deleted = false`,
                        [metahubId]
                    )
                    for (const sourceMember of sourceMembers) {
                        if (sourceMember.userId === userId) continue
                        // A copied metahub already has a new owner (the copier).
                        // Preserve every other membership role, but demote the
                        // source owner so a copy cannot create multiple owners
                        // with independent manage-membership privileges.
                        const copiedRole = sourceMember.role === 'owner' ? 'admin' : sourceMember.role
                        await addMetahubMember(tx, {
                            metahubId: copiedMetahub.id,
                            userId: sourceMember.userId,
                            role: copiedRole,
                            comment: sourceMember.comment as VersionedLocalizedContent<string> | null,
                            activeBranchId: sourceMember.activeBranchId ? branchIdMap.get(sourceMember.activeBranchId) ?? null : null,
                            createdBy: userId
                        })
                    }
                }

                const finalMetahub = await findMetahubById(tx, copiedMetahub.id)
                if (!finalMetahub) throw new MetahubNotFoundError('metahub', copiedMetahub.id)
                return finalMetahub
            })
            copyMetadataCreated = true

            if (publicationFork) {
                fileCopyStarted = true
                const forkedAt = new Date().toISOString()
                const forkSnapshot: MetahubSnapshot = {
                    ...publicationFork.snapshot,
                    settings: [
                        ...(publicationFork.snapshot.settings ?? []).filter(
                            (setting) => setting.key !== METAHUB_FORK_PROVENANCE_SETTING_KEY
                        ),
                        {
                            key: METAHUB_FORK_PROVENANCE_SETTING_KEY,
                            value: {
                                schemaVersion: 1,
                                sourceMetahubId: publicationFork.sourceMetahubId,
                                publicationId: publicationFork.publicationId,
                                publicationVersionId: publicationFork.publicationVersionId,
                                publicationVersionNumber: publicationFork.publicationVersionNumber,
                                snapshotHash: publicationFork.snapshotHash,
                                forkedAt
                            }
                        }
                    ]
                }

                try {
                    const targetBranch = branchClonePlan[0]
                    if (!targetBranch) throw new Error('Metahub fork target branch is missing')
                    publicationForkRestoreIdMaps = await createPoolSnapshotRestoreService(
                        targetBranch.schemaName,
                        normalizeRuntimeManifestMetadata
                    ).restoreFromSnapshotWithMappings(newMetahubId, forkSnapshot, userId)

                    const dependencies = publicationFork.sourceGraph?.dependencies ?? []
                    if (dependencies.length > 0) {
                        await exec.transaction(async (tx) => {
                            for (const [sortOrder, dependency] of dependencies
                                .slice()
                                .sort((left, right) => left.namespace.localeCompare(right.namespace))
                                .entries()) {
                                const sourceLock = {
                                    parentMetahubId: newMetahubId,
                                    namespace: dependency.namespace,
                                    sourceMetahubId: dependency.sourceMetahubId,
                                    publicationId: dependency.publicationId,
                                    publicationVersionId: dependency.publicationVersionId,
                                    snapshotHash: dependency.snapshotHash,
                                    updatePolicy: 'pinned' as const,
                                    isRequired: dependency.required,
                                    sortOrder
                                }
                                const createdDependency = await createMetahubSourceDependency(tx, { ...sourceLock, userId })
                                await insertMetahubSourceDependencyAudit(tx, {
                                    parentMetahubId: newMetahubId,
                                    dependencyId: createdDependency.id,
                                    eventType: 'linked',
                                    previousLock: null,
                                    nextLock: sourceLock,
                                    actor: userId
                                })
                            }
                        })
                    }

                    if (!publicationForkRestoreIdMaps) throw new Error('METAHUB_FORK_RESTORE_MAPPING_MISSING')
                    if (!copied.defaultBranchId) throw new Error('METAHUB_FORK_TARGET_BRANCH_MISSING')
                    const targetForkBranch = await findBranchByIdAndMetahub(exec, copied.defaultBranchId, copied.id)
                    if (!targetForkBranch) throw new Error('METAHUB_FORK_TARGET_BRANCH_MISSING')
                    await persistMetahubPublicationForkOrigin(
                        exec,
                        {
                            forkMetahubId: copied.id,
                            targetBranch: targetForkBranch,
                            sourceMetahubId: publicationFork.sourceMetahubId,
                            publicationId: publicationFork.publicationId,
                            publicationVersionId: publicationFork.publicationVersionId,
                            publicationVersionNumber: publicationFork.publicationVersionNumber,
                            sourceSnapshotHash: publicationFork.snapshotHash,
                            sourceGraph: publicationFork.sourceGraph,
                            sourceToForkIds: publicationForkRestoreIdMaps,
                            userId
                        },
                        normalizeRuntimeManifestMetadata
                    )
                } catch (error) {
                    try {
                        await exec.transaction((tx) => cleanupImportedMetahubInTx(tx, newMetahubId, userId))
                        await cleanupMetahubFileTrees(newMetahubId, sourceFileService, playCanvasProjectFileService)
                        MetahubSchemaService.clearCache(newMetahubId)
                    } catch (cleanupError) {
                        log.error('Snapshot-based metahub fork cleanup did not complete', {
                            metahubId: newMetahubId,
                            errorCode: cleanupError instanceof Error && cleanupError.name ? cleanupError.name : 'UNKNOWN_ERROR'
                        })
                        const cleanupFailure = new Error('Snapshot-based metahub fork failed and cleanup did not complete') as Error & {
                            statusCode?: number
                            code?: string
                        }
                        cleanupFailure.statusCode = 500
                        cleanupFailure.code = 'METAHUB_FORK_CLEANUP_FAILED'
                        throw cleanupFailure
                    }
                    throw error
                }
            }

            return res.status(201).json({
                id: copied.id,
                name: copied.name,
                description: copied.description,
                codename: copied.codename,
                slug: copied.slug,
                isPublic: copied.isPublic,
                version: copied._uplVersion || 1,
                createdAt: copied._uplCreatedAt,
                updatedAt: copied._uplUpdatedAt,
                role: 'owner',
                accessType: 'member',
                permissions: ROLE_PERMISSIONS.owner,
                ...(publicationFork
                    ? {
                          forkedFrom: {
                              publicationId: publicationFork.publicationId,
                              publicationVersionId: publicationFork.publicationVersionId,
                              snapshotHash: publicationFork.snapshotHash
                          }
                      }
                    : {})
            })
        } catch (error) {
            const conflictMessage = resolveMetahubCopyConflictError(error)
            if (conflictMessage) {
                return res.status(409).json({ error: conflictMessage })
            }
            throw error
        }
    }

    // ---- update ----
    const update = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, 'manageMetahub', dbSession)

        const localizedInputSchema = z
            .union([z.string().min(1).max(255), z.record(z.string(), z.string())])
            .transform((val) => (typeof val === 'string' ? { en: val } : val))

        const optionalLocalizedInputSchema = z
            .union([z.string(), z.record(z.string(), z.string())])
            .transform((val) => (typeof val === 'string' ? { en: val } : val))

        const schema = z.object({
            name: localizedInputSchema.optional(),
            description: optionalLocalizedInputSchema.optional(),
            namePrimaryLocale: z.string().optional(),
            descriptionPrimaryLocale: z.string().optional(),
            codename: optionalCodenamePayloadSchema,
            slug: z
                .string()
                .min(1)
                .max(100)
                .regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens')
                .nullable()
                .optional(),
            isPublic: z.boolean().optional(),
            expectedVersion: z.number().int().positive().optional()
        })

        const result = schema.safeParse(req.body)
        if (!result.success) {
            return res.status(400).json({ error: 'Invalid input', details: result.error.flatten() })
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) return res.status(404).json({ error: 'Metahub not found' })

        const codenameConfig = await getGlobalMetahubCodenameConfig(exec)

        const updateInput: Parameters<typeof updateMetahubStore>[2] = { userId }
        if (result.data.codename !== undefined) {
            const normalizedCodename = normalizeCodenameForStyle(
                getCodenamePayloadText(result.data.codename),
                codenameConfig.style,
                codenameConfig.alphabet
            )
            if (
                !normalizedCodename ||
                !isValidCodenameForStyle(normalizedCodename, codenameConfig.style, codenameConfig.alphabet, codenameConfig.allowMixed)
            ) {
                return res.status(400).json({
                    error: 'Invalid input',
                    details: {
                        codename: [codenameErrorMessage(codenameConfig.style, codenameConfig.alphabet, codenameConfig.allowMixed)]
                    }
                })
            }
            const existingCodename = await findMetahubByCodename(exec, normalizedCodename)
            if (existingCodename && existingCodename.id !== metahubId) {
                return res.status(409).json({ error: 'Codename already in use' })
            }
            const nextCodename = syncOptionalCodenamePayloadText(
                result.data.codename,
                result.data.namePrimaryLocale ?? metahub.name?._primary ?? 'en',
                normalizedCodename
            )
            if (!nextCodename) {
                return res.status(400).json({ error: 'Invalid input', details: { codename: ['Codename is required'] } })
            }
            updateInput.codename = nextCodename
        }

        if (result.data.slug !== undefined && result.data.slug !== metahub.slug) {
            if (result.data.slug !== null) {
                const existing = await findMetahubBySlug(exec, result.data.slug)
                if (existing && existing.id !== metahubId) {
                    return res.status(409).json({ error: 'Slug already in use' })
                }
            }
            updateInput.slug = result.data.slug || null
        }

        if (result.data.name !== undefined) {
            const sanitizedName = sanitizeLocalizedInput(result.data.name)
            if (Object.keys(sanitizedName).length === 0) {
                return res.status(400).json({ error: 'Invalid input', details: { name: ['Name is required'] } })
            }
            const namePrimary = result.data.namePrimaryLocale ?? metahub.name?._primary ?? 'en'
            const nameVlc = buildLocalizedContent(sanitizedName, namePrimary, namePrimary)
            if (nameVlc) {
                updateInput.name = nameVlc
            }
        }
        if (result.data.description !== undefined) {
            const sanitizedDescription = sanitizeLocalizedInput(result.data.description)
            if (Object.keys(sanitizedDescription).length > 0) {
                const descriptionPrimary =
                    result.data.descriptionPrimaryLocale ?? metahub.description?._primary ?? metahub.name?._primary ?? 'en'
                const descriptionVlc = buildLocalizedContent(sanitizedDescription, descriptionPrimary, descriptionPrimary)
                if (descriptionVlc) {
                    updateInput.description = descriptionVlc
                }
            } else {
                updateInput.description = null
            }
        }
        if (result.data.isPublic !== undefined) {
            updateInput.isPublic = result.data.isPublic
        }

        const { expectedVersion } = result.data

        if (expectedVersion !== undefined) {
            const currentVersion = metahub._uplVersion || 1
            if (currentVersion !== expectedVersion) {
                throw new OptimisticLockError({
                    entityId: metahubId,
                    entityType: 'metahub',
                    expectedVersion,
                    actualVersion: currentVersion,
                    updatedAt: metahub._uplUpdatedAt,
                    updatedBy: metahub._uplUpdatedBy ?? null
                })
            }
            updateInput.expectedVersion = expectedVersion
        }

        let updated: MetahubRow | null
        try {
            updated = await updateMetahubStore(exec, metahubId, updateInput)
        } catch (error) {
            const conflictMessage = resolveMetahubUniqueConflictError(error)
            if (conflictMessage) {
                return res.status(409).json({ error: conflictMessage })
            }
            throw error
        }

        if (!updated) {
            throw new OptimisticLockError({
                entityId: metahubId,
                entityType: 'metahub',
                expectedVersion: expectedVersion ?? (metahub._uplVersion || 1),
                actualVersion: 0,
                updatedAt: metahub._uplUpdatedAt ?? new Date(),
                updatedBy: metahub._uplUpdatedBy ?? null
            })
        }

        return res.json({
            id: updated.id,
            name: updated.name,
            description: updated.description,
            codename: updated.codename,
            slug: updated.slug,
            isPublic: updated.isPublic,
            version: updated._uplVersion || 1,
            createdAt: updated._uplCreatedAt,
            updatedAt: updated._uplUpdatedAt
        })
    }

    // ---- remove ----
    const remove = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        const ctx = await ensureMetahubAccess(exec, userId, metahubId, 'deleteContent', dbSession)
        if (ctx.membership.role !== 'owner' && !ctx.isSynthetic) {
            return res.status(403).json({ error: 'Only the owner can delete this metahub' })
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) return res.status(404).json({ error: 'Metahub not found' })

        const lockKey = uuidToLockKey(metahubId)
        let lockAcquired = false
        let deletionStarted = false
        const moduleSourceFileService = new ModuleSourceFileService()
        const playCanvasProjectFileService = new PlayCanvasProjectFileService()
        registerTransactionOutcomeHook(
            exec,
            async (outcome) => {
                try {
                    let shouldDeleteFiles = deletionStarted && outcome.status === 'committed'
                    if (deletionStarted && outcome.status === 'unknown') {
                        shouldDeleteFiles = await isConfirmedMetahubDeleted(outcome.recoveryExecutor, metahubId)
                        if (!shouldDeleteFiles) {
                            log.warn('Preserved metahub files because deletion could not be confirmed', { metahubId })
                        }
                    }
                    if (shouldDeleteFiles) {
                        MetahubSchemaService.clearCache(metahubId)
                        await cleanupMetahubFileTrees(metahubId, moduleSourceFileService, playCanvasProjectFileService)
                    }
                } finally {
                    if (lockAcquired) {
                        lockAcquired = false
                        await releasePoolAdvisoryLock(lockKey)
                    }
                }
            },
            `metahub-delete:${metahubId}`
        )

        const acquired = await acquirePoolAdvisoryLock(lockKey)
        if (!acquired) {
            return res.status(409).json({
                error: 'Could not acquire metahub delete lock. Please retry.'
            })
        }

        lockAcquired = true
        deletionStarted = true
        await exec.transaction(async (tx) => {
            const lockedMetahub = await findMetahubForUpdate(tx, metahubId)
            if (!lockedMetahub) {
                throw new MetahubNotFoundError('metahub', metahubId)
            }

            const lockedBranches = await tx.query<{ schemaName: string | null }>(
                `SELECT schema_name AS "schemaName"
           FROM metahubs.obj_metahub_branches
           WHERE metahub_id = $1
           FOR UPDATE`,
                [metahubId]
            )

            const schemasToDrop = lockedBranches
                .map((branch) => branch.schemaName)
                .filter((schemaName): schemaName is string => Boolean(schemaName))

            for (const schemaName of schemasToDrop) {
                assertMetahubSchemaName(schemaName)
            }

            for (const schemaName of schemasToDrop) {
                const schemaIdent = quoteIdentifier(schemaName)
                await tx.query(`DROP SCHEMA IF EXISTS ${schemaIdent} CASCADE`)
            }

            await tx.query(
                `UPDATE metahubs.obj_metahub_branches
           SET _upl_deleted = true,
               _upl_deleted_at = NOW(),
               _upl_deleted_by = $2,
               _app_deleted = true,
               _app_deleted_at = NOW(),
               _app_deleted_by = $2,
               _upl_updated_at = NOW(),
               _upl_version = _upl_version + 1
           WHERE metahub_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
                [metahubId, userId]
            )

            await tx.query(
                `UPDATE metahubs.rel_metahub_users
           SET _upl_deleted = true,
               _upl_deleted_at = NOW(),
               _upl_deleted_by = $2,
               _app_deleted = true,
               _app_deleted_at = NOW(),
               _app_deleted_by = $2,
               _upl_updated_at = NOW(),
               _upl_version = _upl_version + 1
           WHERE metahub_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
                [metahubId, userId]
            )

            await tx.query(
                `UPDATE metahubs.doc_publication_versions
           SET _upl_deleted = true,
               _upl_deleted_at = NOW(),
               _upl_deleted_by = $2,
               _app_deleted = true,
               _app_deleted_at = NOW(),
               _app_deleted_by = $2,
               _upl_updated_at = NOW(),
               _upl_version = _upl_version + 1
           WHERE publication_id IN (
               SELECT id FROM metahubs.doc_publications WHERE metahub_id = $1
           ) AND _upl_deleted = false AND _app_deleted = false`,
                [metahubId, userId]
            )

            await tx.query(
                `UPDATE metahubs.doc_publications
           SET _upl_deleted = true,
               _upl_deleted_at = NOW(),
               _upl_deleted_by = $2,
               _app_deleted = true,
               _app_deleted_at = NOW(),
               _app_deleted_by = $2,
               _upl_updated_at = NOW(),
               _upl_version = _upl_version + 1
           WHERE metahub_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
                [metahubId, userId]
            )

            await softDelete(tx, 'metahubs', 'obj_metahubs', metahubId, userId)
        })

        return res.status(204).send()
    }

    // ---- listMembers ----
    const listMembers = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        const ctx = await ensureMetahubAccess(exec, userId, metahubId, undefined, dbSession)

        let validatedQuery
        try {
            validatedQuery = validateListQuery(req.query)
        } catch (error) {
            if (error instanceof z.ZodError) {
                return res.status(400).json({ error: 'Invalid query', details: error.flatten() })
            }
            throw error
        }
        const { members, total } = await loadMembers(req, metahubId, validatedQuery)

        const role = ctx.membership.role as MetahubRole
        const permissions = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.member

        return res.json({ members, total, role, permissions })
    }

    // ---- addMember ----
    const addMember = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, 'manageMembers', dbSession)

        const schema = z.object({
            email: z.string().email(),
            role: z.enum(['admin', 'editor', 'member']),
            comment: memberCommentInputSchema.nullable().optional(),
            commentPrimaryLocale: z.string().trim().min(2).max(16).optional()
        })

        const result = schema.safeParse(req.body)
        if (!result.success) {
            return res.status(400).json({ error: 'Invalid payload', details: result.error.flatten() })
        }

        const normalizedComment = normalizeMemberCommentInput(result.data.comment, result.data.commentPrimaryLocale)
        if (normalizedComment.error) {
            return res.status(400).json({
                error: 'Invalid payload',
                details: { formErrors: [normalizedComment.error], fieldErrors: { comment: [normalizedComment.error] } }
            })
        }

        const authUsers = await exec.query<{ id: string; email: string }>(
            `SELECT id, email FROM auth.users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
            [result.data.email]
        )
        const authUser = authUsers[0]

        if (!authUser) {
            return res.status(404).json({ error: 'User not found' })
        }

        const existing = await findMetahubMembership(exec, metahubId, authUser.id)
        if (existing) {
            return res.status(409).json({
                error: 'User already has access',
                code: 'METAHUB_MEMBER_EXISTS'
            })
        }

        const membership = await addMetahubMember(exec, {
            metahubId,
            userId: authUser.id,
            role: result.data.role,
            comment: normalizedComment.commentVlc,
            createdBy: userId
        })

        return res.status(201).json({
            id: membership.id,
            userId: authUser.id,
            email: authUser.email,
            role: membership.role,
            comment: resolveLocalizedCommentText(membership.comment),
            commentVlc: normalizeCommentVlcOutput(membership.comment),
            createdAt: membership._uplCreatedAt
        })
    }

    // ---- updateMember ----
    const updateMember = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId, memberId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, 'manageMembers', dbSession)

        const membership = await findMetahubMemberById(exec, memberId)
        if (!membership || membership.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Member not found' })
        }

        assertNotOwner(membership, 'modify')

        const schema = z.object({
            role: z.enum(['admin', 'editor', 'member']).optional(),
            comment: memberCommentInputSchema.nullable().optional(),
            commentPrimaryLocale: z.string().trim().min(2).max(16).optional()
        })

        const result = schema.safeParse(req.body)
        if (!result.success) {
            return res.status(400).json({ error: 'Invalid payload', details: result.error.flatten() })
        }

        const normalizedComment: { commentVlc: VersionedLocalizedContent<string> | null | undefined; error?: string } =
            result.data.comment !== undefined
                ? normalizeMemberCommentInput(result.data.comment, result.data.commentPrimaryLocale)
                : { commentVlc: undefined }

        if (normalizedComment.error) {
            return res.status(400).json({
                error: 'Invalid payload',
                details: { formErrors: [normalizedComment.error], fieldErrors: { comment: [normalizedComment.error] } }
            })
        }

        const updated = await updateMetahubMemberStore(exec, memberId, {
            role: result.data.role,
            comment: result.data.comment !== undefined ? normalizedComment.commentVlc ?? null : undefined,
            updatedBy: userId
        })

        if (!updated) {
            return res.status(404).json({ error: 'Member not found' })
        }

        return res.json({
            id: updated.id,
            userId: updated.userId,
            role: updated.role,
            comment: resolveLocalizedCommentText(updated.comment),
            commentVlc: normalizeCommentVlcOutput(updated.comment),
            createdAt: updated._uplCreatedAt
        })
    }

    // ---- removeMember ----
    const removeMember = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId, memberId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, 'manageMembers', dbSession)

        const membership = await findMetahubMemberById(exec, memberId)
        if (!membership || membership.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Member not found' })
        }

        assertNotOwner(membership, 'remove')

        await removeMetahubMember(exec, memberId, userId)

        return res.status(204).send()
    }

    // ---- importFromSnapshot ----
    const importFromSnapshotInternal = async (
        req: Request,
        res: Response,
        suiteRestore?: {
            targetMetahubId: string
            includePlayCanvasAuthoringSnapshot: boolean
            sourceRuntimeManifests: readonly SuiteArchiveSourceRuntimeManifestIdentity[]
            executor?: DbExecutor
            onSnapshotRestored: (mappings: SnapshotRestoreIdMaps) => void
        }
    ) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        // 0. Server-side file size check (defense-in-depth; Express body-parser also enforces a global limit)
        const contentLength = parseInt(req.headers['content-length'] || '0', 10)
        if (contentLength > SNAPSHOT_BUNDLE_CONSTRAINTS.MAX_FILE_SIZE_BYTES) {
            return res.status(413).json({ error: 'Request body too large' })
        }

        // 1. Validate envelope (prototype pollution + depth + hash checks)
        let envelope: MetahubSnapshotTransportEnvelope
        try {
            envelope = validateSnapshotEnvelope(req.body)
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Validation failed'
            return res.status(400).json({ error: 'Invalid snapshot envelope', details: message })
        }

        let importedSnapshot = envelope.snapshot
        let suiteRestoreMappings: SnapshotRestoreIdMaps | null = null
        try {
            const validation = validateInterpretationNetworkSnapshotMetadata(envelope.snapshot)
            importedSnapshot = validation.normalizedSnapshot
            if (validation.hasNormalizedChanges) {
                envelope = {
                    ...envelope,
                    snapshot: importedSnapshot,
                    snapshotHash: computeSnapshotHash(importedSnapshot as Record<string, unknown>)
                }
            }
        } catch (error) {
            if (error instanceof MetahubValidationError) {
                return res.status(400).json({ error: 'Invalid snapshot envelope', code: 'INVALID_SNAPSHOT_METADATA' })
            }
            throw error
        }

        try {
            const snapshot = importedSnapshot as unknown as import('../../publications/services/SnapshotSerializer').MetahubSnapshot
            validateSnapshotLayoutIdentities(snapshot)
            validateSnapshotWidgetPlacements(snapshot)
        } catch {
            return res.status(400).json({ error: 'Invalid snapshot layout', code: 'INVALID_LAYOUT_WIDGET_PLACEMENTS' })
        }

        const importedSourceGraph = (importedSnapshot as Record<string, unknown>).sourceGraph
        const parsedSourceGraph =
            importedSourceGraph === undefined ? null : metahubPublicationSourceSnapshotSchema.safeParse(importedSourceGraph)
        if (parsedSourceGraph && !parsedSourceGraph.success) {
            return res.status(400).json({ error: 'Invalid snapshot source graph', code: 'INVALID_METAHUB_SOURCE_GRAPH' })
        }
        if (parsedSourceGraph?.success) {
            if (parsedSourceGraph.data.sourceId !== importedSnapshot.metahubId) {
                return res.status(400).json({ error: 'Invalid snapshot source graph', code: 'INVALID_METAHUB_SOURCE_GRAPH' })
            }
            if (!suiteRestore && parsedSourceGraph.data.dependencies.length > 0) {
                return res.status(400).json({
                    error: 'Snapshot dependencies require importing the complete suite archive',
                    code: 'METAHUB_SNAPSHOT_DEPENDENCIES_REQUIRE_SUITE_ARCHIVE'
                })
            }
        }

        let importedRuntimePolicy: MetahubRuntimePolicySnapshot | undefined
        const rawRuntimePolicy = (importedSnapshot as { runtimePolicy?: unknown }).runtimePolicy
        if (rawRuntimePolicy !== undefined && rawRuntimePolicy !== null) {
            if (typeof rawRuntimePolicy !== 'object' || Array.isArray(rawRuntimePolicy)) {
                return res.status(400).json({
                    error: 'Invalid snapshot envelope',
                    details: 'Invalid runtimePolicy: expected an object'
                })
            }

            try {
                importedRuntimePolicy = {
                    workspaceMode: parseWorkspaceModePolicy((rawRuntimePolicy as { workspaceMode?: unknown }).workspaceMode)
                }
            } catch (error) {
                if (error instanceof WorkspacePolicyError) {
                    return res.status(400).json({
                        error: 'Invalid snapshot envelope',
                        details: error.message
                    })
                }
                throw error
            }
        }

        const requestExec = getServices(req).exec
        const exec = suiteRestore?.executor ?? requestExec
        assertTransactionOutcomeHooksAvailable(exec)
        const accessToken = resolveBearerAccessToken(req)
        const rootExec = getPoolExecutor()

        const snapshotPackages = (
            importedSnapshot as {
                packages?: Array<{ packageName?: unknown; version?: unknown; source?: unknown; config?: unknown }>
            }
        ).packages
        if (Array.isArray(snapshotPackages)) {
            try {
                await prepareMetahubPackagesFromSnapshot(
                    rootExec,
                    snapshotPackages.map((item) => {
                        if (!item || typeof item.packageName !== 'string' || typeof item.version !== 'string') {
                            throw new Error('Metahub snapshot contains an invalid package dependency')
                        }
                        return {
                            packageName: item.packageName,
                            version: item.version,
                            source: item.source as PackageSourceDescriptor | undefined,
                            config: item.config as PackageAttachmentConfig | undefined
                        }
                    })
                )
            } catch (error) {
                return res.status(400).json({
                    error: 'Invalid snapshot envelope',
                    details: safeErrorMessage(error)
                })
            }
        }

        // 2. Build localized name/description from envelope
        const importedName = ensureVLC(envelope.metahub.name, 'en')
        if (!importedName) {
            return res.status(400).json({ error: 'Snapshot envelope has no metahub name' })
        }

        const importedDescription = envelope.metahub.description ? ensureVLC(envelope.metahub.description, 'en') : undefined

        const sourceCodename = getCodenamePrimary(envelope.metahub.codename as unknown as VersionedLocalizedContent<string>) ?? 'Imported'
        const codenameConfig = await getGlobalMetahubCodenameConfig(rootExec)
        let importedCodename: VersionedLocalizedContent<string>

        try {
            importedCodename = await resolveImportedMetahubCodename(exec, importedName, sourceCodename, codenameConfig)
        } catch (error) {
            log.warn('Failed to resolve imported metahub codename', {
                sourceCodename,
                error: error instanceof Error ? error.message : String(error)
            })
            return res.status(409).json({ error: 'Codename already in use' })
        }

        const branchName = buildLocalizedContent({ en: 'Main', ru: 'Основная' }, 'en', 'en')!
        const branchDescription = buildLocalizedContent({ en: 'Imported branch', ru: 'Импортированная ветка' }, 'en', 'en')

        // 4. Create metahub + owner membership + initial branch (empty, no template entities)
        const importTargetMetahubId =
            suiteRestore?.targetMetahubId ?? (await exec.query<{ id: string }>(`SELECT public.uuid_generate_v7() AS id`))[0]?.id
        if (!importTargetMetahubId || !uuidV7Schema.safeParse(importTargetMetahubId).success) {
            throw new Error('METAHUB_SNAPSHOT_IMPORT_TARGET_ID_INVALID')
        }
        const importTargetSchemaName = buildDynamicSchemaName({ prefix: 'mhb', ownerId: importTargetMetahubId, branchNumber: 1 })
        let metahub: MetahubRow
        let importFailed = false
        let importTargetCreated = false
        const importModuleSourceFileService = new ModuleSourceFileService()
        const importPlayCanvasProjectFileService = new PlayCanvasProjectFileService()
        const { generator } = getDDLServices()

        registerTransactionOutcomeHook(
            exec,
            async (outcome) => {
                if (!importTargetCreated) return
                await reconcileSnapshotImportOutcome(
                    outcome,
                    importFailed,
                    importTargetMetahubId,
                    userId,
                    importTargetSchemaName,
                    generator,
                    importModuleSourceFileService,
                    importPlayCanvasProjectFileService
                )
            },
            `metahub-import:${importTargetMetahubId}`
        )

        const createMetahubInTx = async (tx: DbExecutor) => {
            const saved = await createMetahubStore(tx, {
                id: importTargetMetahubId,
                name: importedName,
                description: importedDescription,
                codename: importedCodename,
                slug: undefined,
                isPublic: false,
                templateId: null,
                templateVersionId: null,
                userId
            })
            importTargetCreated = true

            await addMetahubMember(tx, {
                metahubId: saved.id,
                userId,
                role: 'owner',
                createdBy: userId
            })

            const txBranchesService = new MetahubBranchesService(tx)
            await txBranchesService.createInitialBranch({
                metahubId: saved.id,
                name: branchName,
                description: branchDescription ?? null,
                createdBy: userId,
                createOptions: {
                    presetToggles: {
                        hub: false,
                        page: false,
                        object: false,
                        set: false,
                        enumeration: false,
                        ledger: false
                    }
                }
            })

            return saved
        }

        try {
            metahub = accessToken
                ? await runCommittedRlsTransaction(rootExec, accessToken, createMetahubInTx)
                : await exec.transaction(createMetahubInTx)
        } catch (error) {
            importFailed = true
            const conflictMessage = resolveMetahubUniqueConflictError(error)
            if (conflictMessage) {
                return res.status(409).json({ error: conflictMessage })
            }
            throw error
        }

        try {
            // 5. Restore snapshot into the newly created branch schema
            const freshMetahub = await findMetahubById(exec, metahub.id)
            if (!freshMetahub?.defaultBranchId) {
                throw new Error('Failed to create metahub branch')
            }

            const branch = await findBranchByIdAndMetahub(exec, freshMetahub.defaultBranchId, metahub.id)
            if (!branch?.schemaName) {
                throw new Error('Branch schema not found')
            }

            const restoreService = createPoolSnapshotRestoreService(branch.schemaName, normalizeRuntimeManifestMetadata)
            const restoreSnapshot = importedSnapshot as unknown as import('../../publications/services/SnapshotSerializer').MetahubSnapshot
            if (suiteRestore) {
                suiteRestoreMappings = await restoreService.restoreFromSnapshotWithMappings(metahub.id, restoreSnapshot, userId)
            } else {
                await restoreService.restoreFromSnapshot(metahub.id, restoreSnapshot, userId)
            }

            const importedVersionEnvelope = (importedSnapshot as MetahubSnapshotTransportEnvelope['snapshot']).versionEnvelope
            const schemaService = new MetahubSchemaService(exec, freshMetahub.defaultBranchId)
            await schemaService.rewriteBaselineMigrationVersion(branch.schemaName, importedVersionEnvelope.structureVersion)

            const objectsService = new MetahubObjectsService(exec, schemaService)
            const componentsService = new MetahubComponentsService(exec, schemaService)
            const recordsService = new MetahubRecordsService(exec, schemaService, objectsService, componentsService)
            const treeEntitiesService = new MetahubTreeEntitiesService(exec, schemaService)
            const optionValuesService = new MetahubOptionValuesService(exec, schemaService)
            const fixedValuesService = new MetahubFixedValuesService(exec, schemaService)
            const modulesService = new MetahubModulesService(exec, schemaService)
            const entityTypeService = new EntityTypeService(exec, schemaService)
            const actionService = new ActionService(exec, schemaService, entityTypeService)
            const eventBindingService = new EventBindingService(exec, schemaService, entityTypeService)
            if (importedSnapshot.playcanvasProjects) {
                const playCanvasProjectsService = new PlayCanvasProjectsService(
                    exec,
                    schemaService,
                    undefined,
                    normalizeRuntimeManifestMetadata
                )
                for (const project of await playCanvasProjectsService.listProjects(metahub.id, userId)) {
                    await playCanvasProjectsService.ensureGeneratedScriptArtifacts(metahub.id, project.id, userId)
                }
            }
            const serializer = new SnapshotSerializer(
                objectsService,
                componentsService,
                recordsService,
                treeEntitiesService,
                optionValuesService,
                fixedValuesService,
                modulesService,
                new SharedContainerService(exec, schemaService),
                new SharedEntityOverridesService(exec, schemaService),
                entityTypeService,
                actionService,
                eventBindingService,
                new MetahubSettingsService(exec, schemaService),
                new MetahubPackagesService(exec),
                new PlayCanvasProjectSnapshotService(exec, schemaService, undefined, normalizeRuntimeManifestMetadata)
            )
            const canonicalPublicationSnapshot = await serializer.serializeMetahub(metahub.id, {
                structureVersion: importedVersionEnvelope.structureVersion,
                templateVersion: importedVersionEnvelope.templateVersion,
                ...(importedRuntimePolicy ? { runtimePolicy: importedRuntimePolicy } : {}),
                playCanvasMode: suiteRestore?.includePlayCanvasAuthoringSnapshot ? 'snapshot-runtime' : 'runtime'
            })
            if (parsedSourceGraph?.success) {
                canonicalPublicationSnapshot.sourceGraph = metahubPublicationSourceSnapshotSchema.parse({
                    ...parsedSourceGraph.data,
                    sourceId: metahub.id,
                    owner: { kind: 'user', id: userId }
                })
            } else {
                const snapshotWithSourceGraph = await captureMetahubPublicationSourceSnapshot(
                    exec,
                    metahub.id,
                    userId,
                    canonicalPublicationSnapshot
                )
                canonicalPublicationSnapshot.sourceGraph = snapshotWithSourceGraph.sourceGraph
            }
            await attachLayoutsToSnapshot({
                schemaService,
                snapshot: canonicalPublicationSnapshot,
                metahubId: metahub.id,
                userId
            })
            await serializer.refreshPlayCanvasRuntimeManifests(
                metahub.id,
                canonicalPublicationSnapshot,
                collectPlayCanvasRuntimeManifestProjectIds(canonicalPublicationSnapshot),
                'runtime'
            )
            alignPlayCanvasRuntimeManifestBindings(canonicalPublicationSnapshot)
            if (suiteRestore) {
                if (!suiteRestoreMappings) throw new Error('METAHUB_ARCHIVE_RESTORE_MAPPING_MISSING')
                const runtimeManifestChecksums: Record<string, string> = { ...suiteRestoreMappings.runtimeManifestChecksums }
                for (const sourceManifest of suiteRestore.sourceRuntimeManifests) {
                    const targetProjectId = suiteRestoreMappings.playCanvasProjectIds[sourceManifest.projectId]
                    const targetSceneId = sourceManifest.sceneId ? suiteRestoreMappings.playCanvasSceneIds[sourceManifest.sceneId] : null
                    if (!targetProjectId || (sourceManifest.sceneId && !targetSceneId)) {
                        throw new Error('METAHUB_ARCHIVE_RUNTIME_MANIFEST_MAPPING_INCOMPLETE')
                    }
                    const matches = (canonicalPublicationSnapshot.playcanvasRuntimeManifests ?? []).filter(
                        (manifest) => manifest.projectId === targetProjectId && (manifest.sceneId ?? null) === (targetSceneId ?? null)
                    )
                    if (matches.length !== 1 || !matches[0]?.checksum) {
                        throw new Error('METAHUB_ARCHIVE_RUNTIME_MANIFEST_TARGET_AMBIGUOUS')
                    }
                    const mappedChecksum = runtimeManifestChecksums[sourceManifest.checksum]
                    if (mappedChecksum && mappedChecksum !== matches[0].checksum) {
                        throw new Error('METAHUB_ARCHIVE_RUNTIME_MANIFEST_CHECKSUM_MAPPING_CONFLICT')
                    }
                    runtimeManifestChecksums[sourceManifest.checksum] = matches[0].checksum
                }
                suiteRestore.onSnapshotRestored({ ...suiteRestoreMappings, runtimeManifestChecksums })
            }
            const canonicalPublicationSnapshotHash = serializer.calculateHash(canonicalPublicationSnapshot)

            // 6. Create publication + first version from the restored live snapshot
            const publicationName = envelope.publication?.name ? ensureVLC(envelope.publication.name, 'en') : importedName

            const importedPublicationVersionNumber = envelope.publication?.versionNumber
            let importedVersionNumber = 1
            if (
                typeof importedPublicationVersionNumber === 'number' &&
                Number.isInteger(importedPublicationVersionNumber) &&
                importedPublicationVersionNumber > 0
            ) {
                importedVersionNumber = importedPublicationVersionNumber
            }

            const { publication, version } = await exec.transaction(async (tx) => {
                const publication = await createPublication(tx, {
                    metahubId: metahub.id,
                    name: publicationName!,
                    description: undefined,
                    autoCreateApplication: false,
                    userId
                })

                const version = await createPublicationVersion(tx, {
                    publicationId: publication.id,
                    versionNumber: importedVersionNumber,
                    name: publicationName!,
                    description: null,
                    snapshotJson: canonicalPublicationSnapshot as unknown as Record<string, unknown>,
                    snapshotHash: canonicalPublicationSnapshotHash,
                    branchId: freshMetahub.defaultBranchId,
                    isActive: true,
                    userId
                })
                await replacePlayCanvasPublicationManifests(tx, branch.schemaName, {
                    projectIds: (canonicalPublicationSnapshot.playcanvasRuntimeManifests ?? []).map((manifest) => manifest.projectId),
                    manifests: canonicalPublicationSnapshot.playcanvasRuntimeManifests ?? [],
                    userId,
                    replaceScope: 'branch'
                })

                await tx.query('UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2', [version.id, publication.id])

                return { publication, version }
            })

            return res.status(201).json({
                metahub: {
                    id: metahub.id,
                    name: metahub.name,
                    codename: metahub.codename
                },
                publication: { id: publication.id, activeVersionId: version.id },
                version: { id: version.id, versionNumber: version.versionNumber },
                importedFrom: {
                    sourceMetahubId: envelope.metahub.id,
                    exportedAt: envelope.exportedAt
                }
            })
        } catch (error) {
            importFailed = true
            if (suiteRestore?.executor) throw error
            try {
                const cleanup = (tx: DbExecutor) => cleanupImportedMetahubInTx(tx, metahub.id, userId)
                if (accessToken) {
                    await runCommittedRlsTransaction(rootExec, accessToken, cleanup)
                } else {
                    await exec.transaction(cleanup)
                }
            } catch (cleanupError) {
                return res.status(500).json({
                    error: 'Snapshot import failed and cleanup did not complete',
                    code: 'METAHUB_IMPORT_CLEANUP_FAILED',
                    details: {
                        metahubId: metahub.id,
                        importError: safeErrorMessage(error),
                        cleanupError: safeErrorMessage(cleanupError)
                    }
                })
            }

            if (error instanceof MetahubValidationError) {
                return res.status(400).json({
                    error: 'Invalid snapshot data',
                    code: 'INVALID_SNAPSHOT_DATA',
                    details: safeErrorMessage(error)
                })
            }

            return res.status(500).json({
                error: 'Snapshot import failed and created resources were cleaned up',
                code: 'METAHUB_IMPORT_ROLLED_BACK',
                details: {
                    metahubId: metahub.id,
                    importError: safeErrorMessage(error)
                }
            })
        }
    }

    const importFromSnapshot = async (req: Request, res: Response) => importFromSnapshotInternal(req, res)

    const importSnapshotForSuite = async (
        req: Request,
        envelope: MetahubSnapshotTransportEnvelope,
        targetMetahubId: string,
        sourceRuntimeManifests: readonly SuiteArchiveSourceRuntimeManifestIdentity[]
    ): Promise<{ metahubId: string; publicationId: string; publicationVersionId: string; restoreMappings: SnapshotRestoreIdMaps }> => {
        if (!uuidV7Schema.safeParse(targetMetahubId).success) throw new Error('METAHUB_ARCHIVE_TARGET_UUID_INVALID')
        const previousBody = req.body
        const previousContentLength = req.headers['content-length']
        let statusCode = 200
        let responseBody: unknown
        let restoreMappings: SnapshotRestoreIdMaps | null = null
        const captureResponse = {
            status(code: number) {
                statusCode = code
                return this
            },
            json(body: unknown) {
                responseBody = body
                return this
            }
        } as unknown as Response

        const runImport = async (executor?: DbExecutor): Promise<void> => {
            req.body = envelope
            req.headers['content-length'] = '0'
            try {
                await importFromSnapshotInternal(req, captureResponse, {
                    targetMetahubId,
                    includePlayCanvasAuthoringSnapshot: true,
                    sourceRuntimeManifests,
                    onSnapshotRestored: (mappings) => {
                        restoreMappings = mappings
                    },
                    ...(executor ? { executor } : {})
                })
            } finally {
                req.body = previousBody
                if (previousContentLength === undefined) delete req.headers['content-length']
                else req.headers['content-length'] = previousContentLength
            }
        }

        const accessToken = resolveBearerAccessToken(req)
        if (accessToken) {
            await runCommittedRlsTransaction(getPoolExecutor(), accessToken, (tx) => runImport(tx))
        } else {
            await runImport()
        }

        const result = responseBody as
            | {
                  metahub?: { id?: unknown }
                  publication?: { id?: unknown; activeVersionId?: unknown }
                  version?: { id?: unknown }
                  details?: { metahubId?: unknown }
                  error?: unknown
                  code?: unknown
              }
            | undefined
        if (
            statusCode !== 201 ||
            typeof result?.metahub?.id !== 'string' ||
            typeof result.publication?.id !== 'string' ||
            typeof result.version?.id !== 'string'
        ) {
            const error = new Error(typeof result?.code === 'string' ? result.code : 'METAHUB_SNAPSHOT_IMPORT_FAILED') as Error & {
                statusCode?: number
                responseCode?: string
                createdMetahubId?: string
            }
            error.statusCode = statusCode
            error.responseCode = typeof result?.code === 'string' ? result.code : undefined
            if (typeof result?.details?.metahubId === 'string') error.createdMetahubId = result.details.metahubId
            throw error
        }

        return {
            metahubId: result.metahub.id,
            publicationId: result.publication.id,
            publicationVersionId: result.version.id,
            restoreMappings:
                restoreMappings ??
                (() => {
                    throw new Error('METAHUB_ARCHIVE_RESTORE_MAPPING_MISSING')
                })()
        }
    }

    const cleanupSuiteImportedMetahubs = async (req: Request, userId: string, metahubIds: readonly string[]): Promise<void> => {
        const accessToken = resolveBearerAccessToken(req)
        const rootExec = getPoolExecutor()
        const requestExec = getServices(req).exec
        const moduleSourceFileService = new ModuleSourceFileService()
        const playCanvasProjectFileService = new PlayCanvasProjectFileService()

        for (const metahubId of [...metahubIds].reverse()) {
            if (!uuidV7Schema.safeParse(metahubId).success) throw new Error('METAHUB_SUITE_IMPORT_CLEANUP_TARGET_INVALID')
            const cleanup = (tx: DbExecutor) => cleanupImportedMetahubInTx(tx, metahubId, userId)
            if (accessToken) await runCommittedRlsTransaction(rootExec, accessToken, cleanup)
            else await requestExec.transaction(cleanup)

            await cleanupMetahubFileTrees(metahubId, moduleSourceFileService, playCanvasProjectFileService)
            MetahubSchemaService.clearCache(metahubId)

            const state = await getMetahubRecoveryState(rootExec, metahubId)
            if (state !== 'deleted' && state !== 'missing') throw new Error('METAHUB_SUITE_IMPORT_CLEANUP_UNVERIFIED')
            const schemaName = buildDynamicSchemaName({ prefix: 'mhb', ownerId: metahubId, branchNumber: 1 })
            const schemaState = await rootExec.query<{ missing: boolean }>('SELECT to_regnamespace($1) IS NULL AS missing', [schemaName])
            if (schemaState[0]?.missing !== true) throw new Error('METAHUB_SUITE_IMPORT_CLEANUP_UNVERIFIED')
        }
    }

    // ---- exportMetahub ----
    const exportMetahub = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })

        const { metahubId } = req.params
        const { exec } = getServices(req)
        const dbSession = getRequestDbSession(req)

        await ensureMetahubAccess(exec, userId, metahubId, 'manageMetahub', dbSession)

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) return res.status(404).json({ error: 'Metahub not found' })

        const activeBranchId = metahub.defaultBranchId
        if (!activeBranchId) {
            return res.status(400).json({ error: 'Metahub has no default branch' })
        }

        const branch = await findBranchByIdAndMetahub(exec, activeBranchId, metahubId)
        if (!branch) {
            return res.status(400).json({ error: 'Default branch not found' })
        }

        const parsedQuery = metahubExportQuerySchema.safeParse(req.query)
        if (!parsedQuery.success) {
            return res.status(400).json({ error: 'Invalid export query', details: parsedQuery.error.flatten() })
        }
        const playCanvasMode = parsedQuery.data.playCanvasMode ?? 'snapshot'

        const schemaService = new MetahubSchemaService(exec, activeBranchId)
        const objectsService = new MetahubObjectsService(exec, schemaService)
        const componentsService = new MetahubComponentsService(exec, schemaService)
        const recordsService = new MetahubRecordsService(exec, schemaService, objectsService, componentsService)
        const treeEntitiesService = new MetahubTreeEntitiesService(exec, schemaService)
        const optionValuesService = new MetahubOptionValuesService(exec, schemaService)
        const fixedValuesService = new MetahubFixedValuesService(exec, schemaService)
        const modulesService = new MetahubModulesService(exec, schemaService)

        const entityTypeService = new EntityTypeService(exec, schemaService)
        const actionService = new ActionService(exec, schemaService, entityTypeService)
        const eventBindingService = new EventBindingService(exec, schemaService, entityTypeService)
        const serializer = new SnapshotSerializer(
            objectsService,
            componentsService,
            recordsService,
            treeEntitiesService,
            optionValuesService,
            fixedValuesService,
            modulesService,
            new SharedContainerService(exec, schemaService),
            new SharedEntityOverridesService(exec, schemaService),
            entityTypeService,
            actionService,
            eventBindingService,
            new MetahubSettingsService(exec, schemaService),
            new MetahubPackagesService(exec),
            new PlayCanvasProjectSnapshotService(exec, schemaService, undefined, normalizeRuntimeManifestMetadata)
        )

        const publicStructureVersion = await schemaService.resolvePublicStructureVersion(branch.schemaName, branch.structureVersion)

        const snapshot = await serializer.serializeMetahub(metahubId, {
            structureVersion: publicStructureVersion,
            packageMode: 'metahub',
            playCanvasMode
        })

        await attachLayoutsToSnapshot({ schemaService, snapshot, metahubId, userId })
        if (playCanvasMode === 'snapshot-runtime') {
            await serializer.refreshPlayCanvasRuntimeManifests(
                metahubId,
                snapshot,
                collectPlayCanvasRuntimeManifestProjectIds(snapshot),
                'snapshot-runtime'
            )
        }

        const exportedModules = Array.isArray(snapshot.modules) ? snapshot.modules : []
        const liveModules = exportedModules.length > 0 ? await modulesService.listModules(metahubId, { onlyActive: true }, userId) : []
        const liveModuleById = new Map(
            liveModules.filter((module) => module.isActive).map((module) => [module.id, toPublicMetahubModuleRecord(module)])
        )
        const exportSnapshot = {
            ...snapshot,
            modules:
                exportedModules.length > 0
                    ? exportedModules.map((module) => {
                          const liveModule = liveModuleById.get(module.id)
                          if (!liveModule?.sourceCode) {
                              return module
                          }

                          return {
                              ...module,
                              sourceCode: liveModule.sourceCode,
                              sourceStorage:
                                  liveModule.storageMode === 'file'
                                      ? {
                                            ...(module.sourceStorage ?? {}),
                                            ...(liveModule.sourceStorage ?? {}),
                                            mode: 'file',
                                            path: liveModule.sourcePath ?? module.sourceStorage?.path ?? null,
                                            checksum: liveModule.sourceChecksum ?? liveModule.sourceStorage?.checksum ?? null,
                                            content: liveModule.sourceCode
                                        }
                                      : module.sourceStorage
                          }
                      })
                    : snapshot.modules
        }

        const envelope = buildSnapshotEnvelope({
            snapshot: exportSnapshot as unknown as MetahubSnapshotTransportEnvelope['snapshot'],
            metahub: {
                id: metahub.id,
                name: metahub.name as unknown as Record<string, unknown>,
                description: (metahub.description ?? undefined) as unknown as Record<string, unknown> | undefined,
                codename: metahub.codename as unknown as Record<string, unknown>,
                slug: metahub.slug ?? undefined
            }
        })

        const primary = getCodenamePrimary(metahub.codename) ?? metahub.id
        const asciiFilename = `metahub-${primary.replace(/[^a-zA-Z0-9\-_.]/g, '_')}.json`
        const utf8Filename = `metahub-${primary}.json`

        res.type('application/json')
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(utf8Filename)}`
        )
        return res.send(JSON.stringify(envelope))
    }

    return {
        codenameDefaults,
        list,
        getById,
        boardSummary,
        create,
        copy,
        update,
        remove,
        exportMetahub,
        importFromSnapshot,
        importSnapshotForSuite,
        cleanupSuiteImportedMetahubs,
        listMembers,
        addMember,
        updateMember,
        removeMember
    }
}
