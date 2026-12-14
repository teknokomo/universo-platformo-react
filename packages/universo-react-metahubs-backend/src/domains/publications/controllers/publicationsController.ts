import type { Request, Response } from 'express'
import { z } from 'zod'
import {
    localizedContent,
    OptimisticLockError,
    WorkspacePolicyError,
    assertPublicationWorkspacePolicyTransition,
    buildSnapshotEnvelope,
    computeSnapshotHash,
    getCodenamePrimary,
    validateSnapshotLayoutIdentities,
    validateSnapshotEnvelope
} from '@universo-react/utils'
import { applyRlsContext } from '@universo-react/auth-backend'
const { sanitizeLocalizedInput, buildLocalizedContent } = localizedContent
import { getRequestDbExecutor, type DbExecutor } from '../../../utils'
import { createEnsureMetahubRouteAccess } from '../../shared/guards'
import { resolveUserId } from '../../shared/routeAuth'
import {
    findMetahubById,
    findBranchByIdAndMetahub,
    findPublicationById,
    findPublicationVersionById,
    findTemplateVersionById,
    listPublicationsByMetahub,
    listPublicationVersions,
    getMaxPublicationVersionNumber,
    createPublication,
    updatePublication,
    createPublicationVersion,
    deactivatePublicationVersions,
    activatePublicationVersion,
    notifyLinkedAppsUpdateAvailable,
    resetLinkedAppsToSynced,
    softDelete,
    type SqlQueryable,
    type AppRow
} from '../../../persistence'
import { SnapshotSerializer, MetahubSnapshot } from '../services/SnapshotSerializer'
import { captureMetahubPublicationSourceSnapshot } from '../services/metahubPublicationSourceSnapshot'
import { validateInterpretationNetworkSnapshotMetadata } from '../services/interpretationNetworkSnapshotValidation'
import {
    validateMarketingSnapshotLayouts,
    validateSnapshotLayoutIdentities as validatePublicationSnapshotLayoutIdentities
} from '../services/marketingSnapshotValidation'
import { getDDLServices, generateSchemaName, uuidToLockKey, acquirePoolAdvisoryLock, releasePoolAdvisoryLock } from '../../ddl'
import type { SchemaSnapshot, SchemaDiff } from '../../ddl'
import type { MetahubSnapshotTransportEnvelope } from '@universo-react/types'
import { createLinkedApplication } from '../helpers/createLinkedApplication'
import { MetahubNotFoundError, MetahubValidationError } from '../../shared/domainErrors'
import { MetahubSchemaService } from '../../metahubs/services/MetahubSchemaService'
import { MetahubObjectsService } from '../../metahubs/services/MetahubObjectsService'
import { MetahubComponentsService } from '../../metahubs/services/MetahubComponentsService'
import { MetahubRecordsService } from '../../metahubs/services/MetahubRecordsService'
import { MetahubTreeEntitiesService } from '../../metahubs/services/MetahubTreeEntitiesService'
import { MetahubOptionValuesService } from '../../metahubs/services/MetahubOptionValuesService'
import { MetahubFixedValuesService } from '../../metahubs/services/MetahubFixedValuesService'
import { MetahubModulesService } from '../../modules/services/MetahubModulesService'
import { MetahubPackagesService } from '../../packages/services/MetahubPackagesService'
import { PlayCanvasProjectSnapshotService } from '../../playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import {
    projectPlayCanvasRuntimeManifestsInSnapshot,
    type PlayCanvasRuntimeManifestMetadataNormalizer
} from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import { replacePlayCanvasPublicationManifests } from '../../playcanvas-projects/services/playCanvasProjectsStore'
import { MetahubSettingsService } from '../../settings/services/MetahubSettingsService'
import { EntityTypeService } from '../../entities/services/EntityTypeService'
import { ActionService } from '../../entities/services/ActionService'
import { EventBindingService } from '../../entities/services/EventBindingService'
import { SharedContainerService } from '../../shared/services/SharedContainerService'
import { SharedEntityOverridesService } from '../../shared/services/SharedEntityOverridesService'
import { enrichDefinitionsWithValueGroupFixedValues } from '../../shared/valueGroupFixedValueRefs'
import {
    alignPlayCanvasRuntimeManifestBindings,
    attachLayoutsToSnapshot,
    collectPlayCanvasRuntimeManifestProjectIds,
    validateSnapshotWidgetPlacements
} from '../../shared/snapshotLayouts'
import { createLogger } from '../../../utils/logger'

const log = createLogger('Publications')
const PUBLIC_GUEST_RUNTIME_SETTING_KEY = 'application.publicRuntime.guest'
const PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE = 'Schema sync failed'
const getPublicationSchemaSyncLockKey = (publicationId: string): string => uuidToLockKey(`publication-schema-sync:${publicationId}`)

const safelyReleasePublicationLock = async (
    lockKey: number | string,
    context: { metahubId?: string; publicationId?: string }
): Promise<void> => {
    try {
        await releasePoolAdvisoryLock(lockKey)
    } catch (error) {
        log.error('Failed to release publication operation lock', {
            ...context,
            errorType: error instanceof Error ? error.name : typeof error
        })
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const resolveTemplateVersionLabel = async (exec: SqlQueryable, templateVersionId?: string | null): Promise<string | null> => {
    if (!templateVersionId) return null
    const templateVersion = await findTemplateVersionById(exec, templateVersionId)
    return templateVersion?.versionLabel ?? null
}

const toPublicationVersionResponse = (version: {
    id: string
    publicationId: string
    versionNumber: number
    name: unknown
    description: unknown
    isActive: boolean
    branchId: string | null
    _uplCreatedAt: Date
    _uplCreatedBy: string | null
}) => ({
    id: version.id,
    publicationId: version.publicationId,
    versionNumber: version.versionNumber,
    name: version.name,
    description: version.description,
    isActive: version.isActive,
    createdAt: version._uplCreatedAt,
    createdBy: version._uplCreatedBy,
    branchId: version.branchId
})

const persistPlayCanvasPublicationManifestsInTransaction = async (
    tx: DbExecutor,
    branchSchemaName: string,
    snapshot: MetahubSnapshot,
    userId: string
): Promise<void> => {
    const manifests = snapshot.playcanvasRuntimeManifests ?? []
    const projectIds = manifests.map((manifest) => manifest.projectId)
    await replacePlayCanvasPublicationManifests(tx, branchSchemaName, {
        projectIds,
        manifests,
        userId,
        replaceScope: 'branch'
    })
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

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const unwrapSettingValue = (value: unknown): unknown => {
    if (isPlainRecord(value) && Object.prototype.hasOwnProperty.call(value, '_value')) {
        return value._value
    }
    return value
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

async function notifyLinkedApplicationsUpdateAvailable(
    exec: SqlQueryable,
    publicationId: string,
    newActiveVersionId: string
): Promise<void> {
    try {
        await notifyLinkedAppsUpdateAvailable(exec, publicationId, newActiveVersionId)
    } catch (err) {
        log.warn('Failed to notify linked applications of update:', err)
    }
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const localizedInputSchema = z
    .union([z.string(), z.record(z.string(), z.string())])
    .transform((val) => (typeof val === 'string' ? { en: val } : val))

const createPublicationSchema = z
    .object({
        name: localizedInputSchema.optional(),
        description: localizedInputSchema.optional(),
        namePrimaryLocale: z.string().optional(),
        descriptionPrimaryLocale: z.string().optional(),
        autoCreateApplication: z.boolean().optional().default(false),
        createApplicationSchema: z.literal(false).optional().default(false),
        versionName: localizedInputSchema.optional(),
        versionDescription: localizedInputSchema.optional(),
        versionNamePrimaryLocale: z.string().optional(),
        versionDescriptionPrimaryLocale: z.string().optional(),
        versionBranchId: z.string().uuid().optional(),
        applicationName: localizedInputSchema.optional(),
        applicationDescription: localizedInputSchema.optional(),
        applicationNamePrimaryLocale: z.string().optional(),
        applicationDescriptionPrimaryLocale: z.string().optional(),
        applicationIsPublic: z.boolean().optional(),
        runtimePolicy: z
            .object({
                workspaceMode: z.enum(['optional', 'required']).optional().default('optional'),
                requiredWorkspaceModeAcknowledged: z.boolean().optional()
            })
            .optional()
    })
    .strict()

const updatePublicationSchema = z
    .object({
        name: localizedInputSchema.optional(),
        description: localizedInputSchema.optional(),
        namePrimaryLocale: z.string().optional(),
        descriptionPrimaryLocale: z.string().optional(),
        expectedVersion: z.number().int().positive().optional()
    })
    .strict()

const createVersionSchema = z
    .object({
        name: localizedInputSchema,
        description: localizedInputSchema.optional(),
        namePrimaryLocale: z.string().optional(),
        descriptionPrimaryLocale: z.string().optional(),
        branchId: z.string().uuid().optional(),
        runtimePolicy: z
            .object({
                workspaceMode: z.enum(['optional', 'required']).optional().default('optional'),
                requiredWorkspaceModeAcknowledged: z.boolean().optional()
            })
            .optional()
    })
    .strict()

const updateVersionSchema = z
    .object({
        name: localizedInputSchema.optional(),
        description: localizedInputSchema.optional().nullable(),
        namePrimaryLocale: z.string().optional(),
        descriptionPrimaryLocale: z.string().optional()
    })
    .strict()

const syncSchema = z
    .object({
        confirmDestructive: z.boolean().optional().default(false)
    })
    .strict()

const createApplicationForPublicationSchema = z
    .object({
        name: localizedInputSchema.optional(),
        description: localizedInputSchema.optional(),
        namePrimaryLocale: z.string().optional(),
        descriptionPrimaryLocale: z.string().optional(),
        createApplicationSchema: z.literal(false).optional().default(false),
        isPublic: z.boolean().optional()
    })
    .strict()

// ---------------------------------------------------------------------------
// Controller factory
// ---------------------------------------------------------------------------

export function createPublicationsController(
    getDbExecutor: () => DbExecutor,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
) {
    const ensureMetahubRouteAccess = createEnsureMetahubRouteAccess(getDbExecutor)

    const services = (req: Request) => {
        const exec = getRequestDbExecutor(req, getDbExecutor())
        const schemaService = new MetahubSchemaService(exec)
        const objectsService = new MetahubObjectsService(exec, schemaService)
        const componentsService = new MetahubComponentsService(exec, schemaService)
        const recordsService = new MetahubRecordsService(exec, schemaService, objectsService, componentsService)

        return { exec, schemaService, objectsService, componentsService, recordsService }
    }

    const createSnapshotSerializer = (params: {
        exec: DbExecutor
        schemaService: MetahubSchemaService
        objectsService: MetahubObjectsService
        componentsService: MetahubComponentsService
        recordsService?: MetahubRecordsService
        treeEntitiesService?: MetahubTreeEntitiesService
        optionValuesService?: MetahubOptionValuesService
        fixedValuesService?: MetahubFixedValuesService
        modulesService?: MetahubModulesService
    }) => {
        const sharedContainerService = new SharedContainerService(params.exec, params.schemaService)
        const sharedEntityOverridesService = new SharedEntityOverridesService(params.exec, params.schemaService)
        const entityTypeService = new EntityTypeService(params.exec, params.schemaService)
        const actionService = new ActionService(params.exec, params.schemaService, entityTypeService)
        const eventBindingService = new EventBindingService(params.exec, params.schemaService, entityTypeService)

        return new SnapshotSerializer(
            params.objectsService,
            params.componentsService,
            params.recordsService,
            params.treeEntitiesService,
            params.optionValuesService,
            params.fixedValuesService,
            params.modulesService,
            sharedContainerService,
            sharedEntityOverridesService,
            entityTypeService,
            actionService,
            eventBindingService,
            new MetahubSettingsService(params.exec, params.schemaService),
            new MetahubPackagesService(params.exec),
            new PlayCanvasProjectSnapshotService(params.exec, params.schemaService, undefined, normalizeRuntimeManifestMetadata)
        )
    }

    const getLinkedApplicationSettings = (snapshot: unknown): Record<string, unknown> => {
        if (!isPlainRecord(snapshot) || !Array.isArray(snapshot.settings)) {
            return {}
        }

        const guestRuntimeSetting = snapshot.settings.find(
            (setting): setting is Record<string, unknown> => isPlainRecord(setting) && setting.key === PUBLIC_GUEST_RUNTIME_SETTING_KEY
        )
        const guestRuntimeConfig = unwrapSettingValue(guestRuntimeSetting?.value)
        if (!isPlainRecord(guestRuntimeConfig)) {
            return {}
        }

        return {
            publicRuntime: {
                guest: guestRuntimeConfig
            }
        }
    }

    const buildRuntimeObjectDefs = (serializer: SnapshotSerializer, snapshot: MetahubSnapshot) => {
        const runtimeSnapshot = SnapshotSerializer.materializeSharedEntitiesForRuntime(snapshot)
        const rawObjectDefs = serializer.deserializeSnapshot(runtimeSnapshot)
        const objectDefs = enrichDefinitionsWithValueGroupFixedValues(rawObjectDefs, runtimeSnapshot)

        return { runtimeSnapshot, objectDefs }
    }

    // ─── LIST AVAILABLE ─────────────────────────────────────────────────────────

    const listAvailable = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) {
            return res.status(401).json({ error: 'Unauthorized' })
        }

        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 100, 1), 100)
        const offset = Math.max(parseInt(req.query.offset as string) || 0, 0)

        const exec = getRequestDbExecutor(req, getDbExecutor())
        const publications = await exec.query<{
            id: string
            codename: string
            schemaName: string
            name: unknown
            description: unknown
            version: number
            createdAt: Date
            metahubId: string
            metahubCodename: string
            metahubName: unknown
        }>(
            `
      SELECT
          p.id,
          p.schema_name as "codename",
          p.schema_name as "schemaName",
          p.name,
          p.description,
          p._upl_version as "version",
          p._upl_created_at as "createdAt",
          m.id as "metahubId",
          COALESCE(m.codename->'locales'->(m.codename->>'_primary')->>'content', m.codename->'locales'->'en'->>'content', m.slug, m.id::text) as "metahubCodename",
          m.name as "metahubName"
      FROM metahubs.doc_publications p
      JOIN metahubs.obj_metahubs m ON m.id = p.metahub_id
      JOIN metahubs.rel_metahub_users mu ON mu.metahub_id = m.id
      WHERE mu.user_id = $1
        AND COALESCE(p._upl_deleted, false) = false
        AND COALESCE(m._upl_deleted, false) = false
      ORDER BY p._upl_created_at DESC
      LIMIT $2 OFFSET $3
      `,
            [userId, limit, offset]
        )

        const items = publications.map((pub) => ({
            id: pub.id,
            codename: pub.codename,
            schemaName: pub.schemaName,
            name: pub.name,
            description: pub.description,
            version: pub.version || 1,
            createdAt: pub.createdAt,
            metahub: {
                id: pub.metahubId,
                codename: pub.metahubCodename,
                name: pub.metahubName
            }
        }))

        const countResult = await exec.query<{ total: string }>(
            `
      SELECT COUNT(*) as total
      FROM metahubs.doc_publications p
      JOIN metahubs.obj_metahubs m ON m.id = p.metahub_id
      JOIN metahubs.rel_metahub_users mu ON mu.metahub_id = m.id
      WHERE mu.user_id = $1
        AND COALESCE(p._upl_deleted, false) = false
        AND COALESCE(m._upl_deleted, false) = false
      `,
            [userId]
        )

        return res.json({
            items,
            total: parseInt(countResult[0]?.total || '0', 10)
        })
    }

    // ─── LIST BY METAHUB ───────────────────────────────────────────────────────

    const list = async (req: Request, res: Response) => {
        const { metahubId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId)
        if (!userId) return
        const { exec } = services(req)

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publications = await listPublicationsByMetahub(exec, metahubId)

        const enrichedPublications = publications.map((publication) => ({
            id: publication.id,
            metahubId,
            name: publication.name,
            description: publication.description,
            schemaName: publication.schemaName,
            schemaStatus: publication.schemaStatus,
            schemaError: publication.schemaError,
            schemaSyncedAt: publication.schemaSyncedAt,
            accessMode: publication.accessMode,
            autoCreateApplication: publication.autoCreateApplication,
            activeVersionId: publication.activeVersionId,
            version: publication._uplVersion || 1,
            createdAt: publication._uplCreatedAt,
            updatedAt: publication._uplUpdatedAt
        }))

        return res.json({
            items: enrichedPublications,
            total: enrichedPublications.length
        })
    }

    // ─── CREATE ─────────────────────────────────────────────────────────────────

    const create = async (req: Request, res: Response) => {
        const { metahubId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const accessToken = resolveBearerAccessToken(req)
        if (!accessToken) return res.status(401).json({ error: 'Unauthorized' })
        const rootExec = getDbExecutor()
        const exec = getRequestDbExecutor(req, rootExec)

        const parsed = createPublicationSchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({
                error: 'Validation failed',
                details: parsed.error.flatten()
            })
        }

        const {
            name,
            description,
            namePrimaryLocale,
            descriptionPrimaryLocale,
            autoCreateApplication,
            versionName,
            versionDescription,
            versionNamePrimaryLocale,
            versionDescriptionPrimaryLocale,
            versionBranchId,
            applicationName,
            applicationDescription,
            applicationNamePrimaryLocale,
            applicationDescriptionPrimaryLocale,
            applicationIsPublic,
            runtimePolicy
        } = parsed.data
        const firstVersionWorkspaceMode = runtimePolicy?.workspaceMode ?? 'optional'
        try {
            assertPublicationWorkspacePolicyTransition({
                previousRequired: false,
                requested: firstVersionWorkspaceMode,
                acknowledgementReceived: runtimePolicy?.requiredWorkspaceModeAcknowledged === true
            })
        } catch (error) {
            if (error instanceof WorkspacePolicyError) {
                return res.status(409).json({ error: error.code, message: error.message })
            }
            throw error
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const existingCountRows = await exec.query<{ count: number }>(
            `
      SELECT COUNT(*)::int AS count
      FROM metahubs.doc_publications
      WHERE metahub_id = $1
        AND COALESCE(_upl_deleted, false) = false
        AND COALESCE(_app_deleted, false) = false
      `,
            [metahubId]
        )
        if ((existingCountRows[0]?.count ?? 0) > 0) {
            return res.status(400).json({
                error: 'Single publication limit reached',
                message: 'Currently, only one Publication per Metahub is supported. This restriction will be removed in future versions.'
            })
        }

        const effectiveBranchId = versionBranchId ?? metahub.defaultBranchId ?? null
        if (!effectiveBranchId) {
            return res.status(400).json({ error: 'Default branch is not configured' })
        }
        const branch = await findBranchByIdAndMetahub(exec, effectiveBranchId, metahubId)
        if (!branch) {
            return res.status(400).json({ error: 'Branch not found' })
        }

        const schemaService = new MetahubSchemaService(exec, effectiveBranchId)
        const objectsService = new MetahubObjectsService(exec, schemaService)
        const componentsService = new MetahubComponentsService(exec, schemaService)
        const recordsService = new MetahubRecordsService(exec, schemaService, objectsService, componentsService)
        const treeEntitiesService = new MetahubTreeEntitiesService(exec, schemaService)
        const optionValuesService = new MetahubOptionValuesService(exec, schemaService)
        const fixedValuesService = new MetahubFixedValuesService(exec, schemaService)
        const modulesService = new MetahubModulesService(exec, schemaService)
        const serializer = createSnapshotSerializer({
            exec,
            schemaService,
            objectsService,
            componentsService,
            recordsService,
            treeEntitiesService,
            optionValuesService,
            fixedValuesService,
            modulesService
        })
        const templateVersionLabel = await resolveTemplateVersionLabel(exec, metahub.templateVersionId)
        const publicStructureVersion = await schemaService.resolvePublicStructureVersion(branch.schemaName, branch.structureVersion)
        const snapshot = await serializer.serializeMetahub(metahubId, {
            structureVersion: publicStructureVersion,
            templateVersion: templateVersionLabel,
            runtimePolicy: {
                workspaceMode: firstVersionWorkspaceMode
            },
            playCanvasMode: 'snapshot'
        })

        await attachLayoutsToSnapshot({ schemaService, snapshot, metahubId, userId })
        validatePublicationSnapshotLayoutIdentities(snapshot)
        validateMarketingSnapshotLayouts(snapshot)
        await serializer.refreshPlayCanvasRuntimeManifests(
            metahubId,
            snapshot,
            collectPlayCanvasRuntimeManifestProjectIds(snapshot),
            'runtime'
        )
        alignPlayCanvasRuntimeManifestBindings(snapshot)
        const linkedApplicationSettings = getLinkedApplicationSettings(snapshot)

        const result = await runCommittedRlsTransaction(rootExec, accessToken, async (tx) => {
            const lockedMetahubRows = await tx.query<{ id: string }>(
                `SELECT id
                 FROM metahubs.obj_metahubs
                 WHERE id = $1
                   AND COALESCE(_upl_deleted, false) = false
                   AND COALESCE(_app_deleted, false) = false
                 FOR UPDATE`,
                [metahubId]
            )
            if (lockedMetahubRows.length === 0) {
                throw new MetahubNotFoundError('Metahub', metahubId)
            }

            const publicationSnapshot = await captureMetahubPublicationSourceSnapshot(tx, metahubId, userId, snapshot)
            const snapshotHash = serializer.calculateHash(publicationSnapshot)

            const existingPublicationRows = await tx.query<{ id: string }>(
                `SELECT id
                 FROM metahubs.doc_publications
                 WHERE metahub_id = $1
                   AND COALESCE(_upl_deleted, false) = false
                   AND COALESCE(_app_deleted, false) = false
                 LIMIT 1`,
                [metahubId]
            )
            if (existingPublicationRows.length > 0) {
                throw new MetahubValidationError('Single publication limit reached', { metahubId, limit: 1 })
            }

            const publication = await createPublication(tx, {
                metahubId,
                name: buildLocalizedContent(sanitizeLocalizedInput(name || {}), namePrimaryLocale || 'en')!,
                description: description
                    ? buildLocalizedContent(sanitizeLocalizedInput(description), descriptionPrimaryLocale || 'en')
                    : undefined,
                autoCreateApplication: autoCreateApplication ?? false,
                userId
            })

            const schemaName = generateSchemaName(publication.id)
            await tx.query('UPDATE metahubs.doc_publications SET schema_name = $1 WHERE id = $2', [schemaName, publication.id])

            let applicationData: { application: AppRow; appSchemaName: string } | null = null
            if (autoCreateApplication && metahub) {
                const appName =
                    applicationName && Object.keys(applicationName).length > 0
                        ? buildLocalizedContent(sanitizeLocalizedInput(applicationName), applicationNamePrimaryLocale || 'en') ?? null
                        : publication.name
                const appDescription =
                    applicationDescription && Object.keys(applicationDescription).length > 0
                        ? buildLocalizedContent(
                              sanitizeLocalizedInput(applicationDescription),
                              applicationDescriptionPrimaryLocale || 'en'
                          ) ?? null
                        : publication.description
                const linked = await createLinkedApplication({
                    exec: tx,
                    publicationId: publication.id,
                    publicationName: appName,
                    publicationDescription: appDescription,
                    metahubName: metahub.name,
                    metahubDescription: metahub.description,
                    isPublic: applicationIsPublic === true,
                    workspacesEnabled: firstVersionWorkspaceMode === 'required',
                    settings: linkedApplicationSettings,
                    userId
                })
                applicationData = { application: linked.application, appSchemaName: linked.appSchemaName }
            }

            const defaultVersionName = { en: 'Initial Version', ru: 'Начальная версия' }

            const firstVersion = await createPublicationVersion(tx, {
                publicationId: publication.id,
                versionNumber: 1,
                name:
                    versionName && Object.keys(versionName).length > 0
                        ? buildLocalizedContent(sanitizeLocalizedInput(versionName), versionNamePrimaryLocale || 'en')!
                        : buildLocalizedContent(defaultVersionName, 'en')!,
                description:
                    versionDescription && Object.keys(versionDescription).length > 0
                        ? buildLocalizedContent(sanitizeLocalizedInput(versionDescription), versionDescriptionPrimaryLocale || 'en')
                        : null,
                isActive: true,
                snapshotJson: publicationSnapshot as unknown as Record<string, unknown>,
                snapshotHash,
                branchId: effectiveBranchId,
                userId
            })
            await persistPlayCanvasPublicationManifestsInTransaction(tx, branch.schemaName, publicationSnapshot, userId)

            await tx.query('UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2', [firstVersion.id, publication.id])

            return {
                publication: { ...publication, schemaName, activeVersionId: firstVersion.id },
                firstVersion,
                applicationData
            }
        })

        return res.status(201).json({
            id: result.publication.id,
            metahubId,
            name: result.publication.name,
            description: result.publication.description,
            schemaName: result.publication.schemaName,
            schemaStatus: result.publication.schemaStatus,
            schemaError: result.publication.schemaError,
            schemaSyncedAt: result.publication.schemaSyncedAt,
            accessMode: result.publication.accessMode,
            autoCreateApplication: result.publication.autoCreateApplication,
            activeVersionId: result.publication.activeVersionId,
            version: result.publication._uplVersion || 1,
            createdAt: result.publication._uplCreatedAt,
            updatedAt: result.publication._uplUpdatedAt
        })
    }

    // ─── GET SINGLE ─────────────────────────────────────────────────────────────

    const getById = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId)
        if (!userId) return
        const { exec } = services(req)

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        return res.json({
            id: publication.id,
            metahubId,
            name: publication.name,
            description: publication.description,
            schemaName: publication.schemaName,
            schemaStatus: publication.schemaStatus,
            schemaError: publication.schemaError,
            schemaSyncedAt: publication.schemaSyncedAt,
            accessMode: publication.accessMode,
            accessConfig: publication.accessConfig,
            autoCreateApplication: publication.autoCreateApplication,
            activeVersionId: publication.activeVersionId,
            schemaSnapshot: publication.schemaSnapshot,
            version: publication._uplVersion || 1,
            createdAt: publication._uplCreatedAt,
            updatedAt: publication._uplUpdatedAt
        })
    }

    // ─── UPDATE ─────────────────────────────────────────────────────────────────

    const update = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const { exec } = services(req)

        const parsed = updatePublicationSchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const { name, description, namePrimaryLocale, descriptionPrimaryLocale, expectedVersion } = parsed.data

        if (expectedVersion !== undefined) {
            const currentVersion = publication._uplVersion || 1
            if (currentVersion !== expectedVersion) {
                throw new OptimisticLockError({
                    entityId: publicationId,
                    entityType: 'publication',
                    expectedVersion,
                    actualVersion: currentVersion,
                    updatedAt: publication._uplUpdatedAt,
                    updatedBy: publication._uplUpdatedBy ?? null
                })
            }
        }

        const updateInput: Parameters<typeof updatePublication>[2] = { userId, expectedVersion }

        if (name) {
            const nameVlc = buildLocalizedContent(sanitizeLocalizedInput(name), namePrimaryLocale || 'en')
            if (nameVlc) updateInput.name = nameVlc
        }
        if (description) {
            const descVlc = buildLocalizedContent(sanitizeLocalizedInput(description), descriptionPrimaryLocale || 'en')
            updateInput.description = descVlc ?? null
        }

        const updated = await updatePublication(exec, publicationId, updateInput)
        if (!updated) {
            throw new OptimisticLockError({
                entityId: publicationId,
                entityType: 'publication',
                expectedVersion: expectedVersion ?? (publication._uplVersion || 1),
                actualVersion: null as unknown as number,
                updatedAt: publication._uplUpdatedAt,
                updatedBy: publication._uplUpdatedBy ?? null
            })
        }

        return res.json({
            id: updated.id,
            metahubId,
            name: updated.name,
            description: updated.description,
            schemaName: updated.schemaName,
            schemaStatus: updated.schemaStatus,
            schemaError: updated.schemaError,
            schemaSyncedAt: updated.schemaSyncedAt,
            accessMode: updated.accessMode,
            accessConfig: updated.accessConfig,
            autoCreateApplication: updated.autoCreateApplication,
            activeVersionId: updated.activeVersionId,
            schemaSnapshot: updated.schemaSnapshot,
            version: updated._uplVersion || 1,
            createdAt: updated._uplCreatedAt,
            updatedAt: updated._uplUpdatedAt
        })
    }

    // ─── DELETE ─────────────────────────────────────────────────────────────────

    const remove = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const confirm = req.query.confirm === 'true'
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const exec = getRequestDbExecutor(req, getDbExecutor())

        if (!confirm) {
            return res.status(400).json({ error: 'Deletion requires confirmation' })
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const lockKey = uuidToLockKey(`publication-delete:${publicationId}`)
        const lockAcquired = await acquirePoolAdvisoryLock(lockKey)
        if (!lockAcquired) {
            return res.status(409).json({
                error: 'Could not acquire publication delete lock. Please retry.'
            })
        }

        let deletedSchemaName: string | null = publication.schemaName
        try {
            await exec.transaction(async (tx) => {
                const metahubLocked = await tx.query<{ id: string }>('SELECT id FROM metahubs.obj_metahubs WHERE id = $1 FOR UPDATE', [
                    metahubId
                ])
                if (metahubLocked.length === 0) {
                    throw new MetahubNotFoundError('metahub', metahubId)
                }

                const publicationLocked = await tx.query<{ id: string; schemaName: string | null }>(
                    'SELECT id, schema_name AS "schemaName" FROM metahubs.doc_publications WHERE id = $1 AND metahub_id = $2 FOR UPDATE',
                    [publicationId, metahubId]
                )
                if (publicationLocked.length === 0) {
                    throw new MetahubNotFoundError('publication', publicationId)
                }

                deletedSchemaName = publicationLocked[0].schemaName
                if (deletedSchemaName) {
                    const { generator } = getDDLServices()
                    await generator.dropSchema(deletedSchemaName)
                }

                await resetLinkedAppsToSynced(tx, publicationId)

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
           WHERE publication_id = $1 AND _upl_deleted = false AND _app_deleted = false`,
                    [publicationId, userId]
                )

                await softDelete(tx, 'metahubs', 'doc_publications', publicationId, userId)
            })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to delete publication'
            const statusCode = message === 'Metahub not found' || message === 'Publication not found' ? 404 : 500
            return res.status(statusCode).json({ error: message })
        } finally {
            await safelyReleasePublicationLock(lockKey, { metahubId, publicationId })
        }

        return res.json({
            success: true,
            message: `Publication and schema "${deletedSchemaName}" deleted`
        })
    }

    // ─── LIST LINKED APPS ──────────────────────────────────────────────────────

    const listLinkedApps = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId)
        if (!userId) return
        const exec = getRequestDbExecutor(req, getDbExecutor())

        if (!(await findMetahubById(exec, metahubId))) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const linkedApps = await exec.query<{
            id: string
            name: unknown
            description: unknown
            createdAt: Date
        }>(
            `
      SELECT DISTINCT a.id, a.name, a.description, a._upl_created_at as "createdAt"
      FROM applications.obj_applications a
      JOIN applications.obj_connectors c ON c.application_id = a.id
      JOIN applications.rel_connector_publications cp ON cp.connector_id = c.id
      WHERE cp.publication_id = $1
      ORDER BY a._upl_created_at DESC
      `,
            [publicationId]
        )

        return res.json({ items: linkedApps, total: linkedApps.length })
    }

    // ─── CREATE LINKED APP ─────────────────────────────────────────────────────

    const createLinkedApp = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const accessToken = resolveBearerAccessToken(req)
        if (!accessToken) return res.status(401).json({ error: 'Unauthorized' })
        const rootExec = getDbExecutor()
        const exec = getRequestDbExecutor(req, rootExec)

        const parsed = createApplicationForPublicationSchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }
        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        if (!publication.activeVersionId) {
            return res.status(409).json({ error: 'Publication does not have an active version' })
        }

        const activeVersion = await findPublicationVersionById(exec, publication.activeVersionId)
        if (!activeVersion || activeVersion.publicationId !== publication.id || !activeVersion.isActive) {
            return res.status(409).json({ error: 'Publication active version is unavailable' })
        }

        const { name, description, namePrimaryLocale, descriptionPrimaryLocale, isPublic } = parsed.data
        const linkedApplicationSettings = getLinkedApplicationSettings(activeVersion.snapshotJson)

        const appName =
            name && Object.keys(name).length > 0
                ? buildLocalizedContent(sanitizeLocalizedInput(name), namePrimaryLocale || 'en')
                : publication.name
        const appDescription =
            description && Object.keys(description).length > 0
                ? buildLocalizedContent(sanitizeLocalizedInput(description), descriptionPrimaryLocale || 'en')
                : publication.description

        const result = await runCommittedRlsTransaction(rootExec, accessToken, async (tx) => {
            const linked = await createLinkedApplication({
                exec: tx,
                publicationId: publication.id,
                publicationName: appName ?? null,
                publicationDescription: appDescription ?? null,
                metahubName: metahub.name,
                metahubDescription: metahub.description ?? null,
                isPublic: isPublic === true,
                workspacesEnabled: false,
                settings: linkedApplicationSettings,
                userId
            })
            return linked
        })

        return res.status(201).json({
            application: {
                id: result.application.id,
                name: result.application.name,
                description: result.application.description,
                schemaName: result.appSchemaName
            },
            connector: {
                id: result.connector.id
            }
        })
    }

    // ─── DIFF ───────────────────────────────────────────────────────────────────

    const diff = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId)
        if (!userId) return
        const { exec, schemaService, objectsService, componentsService } = services(req)

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        if (!publication.activeVersionId) {
            return res.status(400).json({
                error: 'No active version found',
                message: 'Publication must have an active version to sync.'
            })
        }

        const activeVersion = await findPublicationVersionById(exec, publication.activeVersionId)
        if (!activeVersion) {
            return res.status(404).json({ error: 'Active version data not found' })
        }

        const snapshot = activeVersion.snapshotJson as unknown as MetahubSnapshot
        if (!snapshot || typeof snapshot !== 'object' || !snapshot.entities || typeof snapshot.entities !== 'object') {
            return res.status(400).json({ error: 'Invalid publication snapshot' })
        }
        validatePublicationSnapshotLayoutIdentities(snapshot)
        validateMarketingSnapshotLayouts(snapshot)

        const serializer = createSnapshotSerializer({ exec, schemaService, objectsService, componentsService })
        const { objectDefs } = buildRuntimeObjectDefs(serializer, snapshot)

        const oldSnapshot = publication.schemaSnapshot as SchemaSnapshot | null

        const { generator, migrator } = getDDLServices()
        const schemaDiff: SchemaDiff = migrator.calculateDiff(oldSnapshot, objectDefs)

        const schemaExists = await generator.schemaExists(publication.schemaName || '')

        return res.json({
            schemaExists,
            diff: {
                hasChanges: schemaDiff.hasChanges,
                summary: schemaDiff.summary,
                additive: schemaDiff.additive.map((change) => change.description),
                destructive: schemaDiff.destructive.map((change) => change.description)
            }
        })
    }

    // ─── SYNC ───────────────────────────────────────────────────────────────────

    const sync = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const { exec, schemaService, objectsService, componentsService } = services(req)

        const parsed = syncSchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
        }

        const { confirmDestructive } = parsed.data

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const syncLockKey = getPublicationSchemaSyncLockKey(publicationId)
        let syncLockAcquired = false
        try {
            syncLockAcquired = await acquirePoolAdvisoryLock(syncLockKey)
            if (!syncLockAcquired) {
                return res.status(409).json({
                    status: 'busy',
                    code: 'SCHEMA_SYNC_IN_PROGRESS',
                    message: 'Publication schema synchronization is already in progress.'
                })
            }

            // Re-read the publication only after the lock is held. A concurrent
            // version activation must not make this sync operate on a stale
            // active-version pointer.
            const lockedPublication = await findPublicationById(exec, publicationId)
            if (!lockedPublication || lockedPublication.metahubId !== metahubId) {
                return res.status(404).json({ error: 'Publication not found in this Metahub' })
            }
            if (!lockedPublication.activeVersionId) {
                return res.status(400).json({
                    error: 'No active version found',
                    message: 'Publication must have an active version to sync.'
                })
            }
            if (!lockedPublication.schemaName) {
                return res.status(400).json({ error: 'Publication schema is not configured' })
            }

            const activeVersion = await findPublicationVersionById(exec, lockedPublication.activeVersionId)
            if (!activeVersion) {
                return res.status(404).json({ error: 'Active version data not found' })
            }

            const snapshot = activeVersion.snapshotJson as unknown as MetahubSnapshot
            if (!snapshot || typeof snapshot !== 'object' || !snapshot.entities || typeof snapshot.entities !== 'object') {
                return res.status(400).json({ error: 'Invalid publication snapshot' })
            }
            validatePublicationSnapshotLayoutIdentities(snapshot)
            validateMarketingSnapshotLayouts(snapshot)

            const serializer = createSnapshotSerializer({
                exec,
                schemaService,
                objectsService,
                componentsService
            })
            const { objectDefs } = buildRuntimeObjectDefs(serializer, snapshot)

            const { generator, migrator, migrationManager } = getDDLServices()
            const schemaExists = await generator.schemaExists(lockedPublication.schemaName)

            await updatePublication(exec, publicationId, { schemaStatus: 'pending' })

            if (!schemaExists) {
                const result = await generator.generateFullSchema(lockedPublication.schemaName, objectDefs, {
                    recordMigration: true,
                    migrationDescription: 'initial_schema',
                    migrationManager
                })

                if (!result.success) {
                    log.error('Publication schema creation failed', {
                        metahubId,
                        publicationId,
                        errorCount: result.errors.length
                    })
                    await updatePublication(exec, publicationId, {
                        schemaStatus: 'error',
                        schemaError: PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE
                    })

                    return res.status(500).json({
                        status: 'error',
                        code: 'SCHEMA_SYNC_FAILED',
                        message: PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE
                    })
                }

                const newSchemaSnapshot = generator.generateSnapshot(objectDefs)

                await updatePublication(exec, publicationId, {
                    schemaName: result.schemaName,
                    schemaStatus: 'synced',
                    schemaError: null,
                    schemaSyncedAt: new Date(),
                    schemaSnapshot: newSchemaSnapshot as unknown as Record<string, unknown>
                })

                return res.json({
                    status: 'created',
                    schemaName: result.schemaName,
                    tablesCreated: result.tablesCreated
                })
            }

            const oldSnapshot = lockedPublication.schemaSnapshot as SchemaSnapshot | null
            const schemaDiff = migrator.calculateDiff(oldSnapshot, objectDefs)

            if (!schemaDiff.hasChanges) {
                await generator.syncSystemMetadata(lockedPublication.schemaName, objectDefs, {
                    removeMissing: true
                })
                const syncedSnapshot = generator.generateSnapshot(objectDefs)
                await updatePublication(exec, publicationId, {
                    schemaStatus: 'synced',
                    schemaSnapshot: syncedSnapshot as unknown as Record<string, unknown>
                })
                return res.json({ status: 'synced', message: 'Schema up to date' })
            }

            if (schemaDiff.destructive.length > 0 && !confirmDestructive) {
                await updatePublication(exec, publicationId, { schemaStatus: 'outdated' })
                return res.json({
                    status: 'pending_confirmation',
                    diff: {
                        summary: schemaDiff.summary,
                        destructive: schemaDiff.destructive.map((change) => change.description)
                    }
                })
            }

            const migrationResult = await migrator.applyAllChanges(
                lockedPublication.schemaName,
                schemaDiff,
                objectDefs,
                confirmDestructive,
                {
                    recordMigration: true,
                    migrationDescription: 'schema_sync'
                }
            )

            if (!migrationResult.success) {
                log.error('Publication schema migration failed', {
                    metahubId,
                    publicationId,
                    errorCount: migrationResult.errors.length
                })
                await updatePublication(exec, publicationId, {
                    schemaStatus: 'error',
                    schemaError: PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE
                })
                return res.status(500).json({
                    status: 'error',
                    code: 'SCHEMA_SYNC_FAILED',
                    message: PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE
                })
            }

            const migratedSnapshot = generator.generateSnapshot(objectDefs)
            await updatePublication(exec, publicationId, {
                schemaStatus: 'synced',
                schemaError: null,
                schemaSyncedAt: new Date(),
                schemaSnapshot: migratedSnapshot as unknown as Record<string, unknown>
            })

            return res.json({
                status: 'migrated',
                changesApplied: migrationResult.changesApplied
            })
        } catch (error) {
            log.error('Publication schema synchronization failed', {
                metahubId,
                publicationId,
                errorType: error instanceof Error ? error.name : typeof error
            })
            try {
                await updatePublication(exec, publicationId, {
                    schemaStatus: 'error',
                    schemaError: PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE
                })
            } catch (stateError) {
                log.error('Failed to persist publication schema synchronization error state', {
                    metahubId,
                    publicationId,
                    errorType: stateError instanceof Error ? stateError.name : typeof stateError
                })
            }
            return res.status(500).json({
                status: 'error',
                code: 'SCHEMA_SYNC_FAILED',
                message: PUBLICATION_SCHEMA_SYNC_ERROR_MESSAGE
            })
        } finally {
            if (syncLockAcquired) {
                try {
                    await releasePoolAdvisoryLock(syncLockKey)
                } catch (error) {
                    log.error('Failed to release publication schema synchronization lock', {
                        metahubId,
                        publicationId,
                        errorType: error instanceof Error ? error.name : typeof error
                    })
                }
            }
        }
    }

    // ─── LIST VERSIONS ──────────────────────────────────────────────────────────

    const listVersions = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId)
        if (!userId) return
        const { exec } = services(req)

        const publication = await findPublicationById(exec, publicationId)
        if (!publication || publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const versions = await listPublicationVersions(exec, publicationId)

        const mappedVersions = versions.map(toPublicationVersionResponse)

        return res.json({ items: mappedVersions })
    }

    // ─── CREATE VERSION ─────────────────────────────────────────────────────────

    const createVersion = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const { exec } = services(req)
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }
        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const parsed = createVersionSchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
        }
        const { name, description, namePrimaryLocale, descriptionPrimaryLocale, branchId, runtimePolicy } = parsed.data

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const requestedBranchId = typeof branchId === 'string' ? branchId : null
        const effectiveBranchId = requestedBranchId ?? metahub.defaultBranchId ?? null
        if (!effectiveBranchId) {
            return res.status(400).json({ error: 'Default branch is not configured' })
        }
        const branch = await findBranchByIdAndMetahub(exec, effectiveBranchId, metahubId)
        if (!branch) {
            return res.status(400).json({ error: 'Branch not found' })
        }

        const schemaService = new MetahubSchemaService(exec, effectiveBranchId)
        const objectsService = new MetahubObjectsService(exec, schemaService)
        const componentsService = new MetahubComponentsService(exec, schemaService)
        const recordsService = new MetahubRecordsService(exec, schemaService, objectsService, componentsService)
        const treeEntitiesService = new MetahubTreeEntitiesService(exec, schemaService)
        const optionValuesService = new MetahubOptionValuesService(exec, schemaService)
        const fixedValuesService = new MetahubFixedValuesService(exec, schemaService)
        const modulesService = new MetahubModulesService(exec, schemaService)
        const serializer = createSnapshotSerializer({
            exec,
            schemaService,
            objectsService,
            componentsService,
            recordsService,
            treeEntitiesService,
            optionValuesService,
            fixedValuesService,
            modulesService
        })
        const templateVersionLabel = await resolveTemplateVersionLabel(exec, metahub.templateVersionId)
        const publicStructureVersion = await schemaService.resolvePublicStructureVersion(branch.schemaName, branch.structureVersion)
        const existingVersions = await listPublicationVersions(exec, publicationId)
        const hasRequiredWorkspaceVersion = existingVersions.some((version) => {
            const snapshotJson = version.snapshotJson as Record<string, unknown> | null
            const storedPolicy = snapshotJson?.runtimePolicy
            return Boolean(
                storedPolicy && typeof storedPolicy === 'object' && (storedPolicy as Record<string, unknown>).workspaceMode === 'required'
            )
        })
        let requestedWorkspaceMode
        try {
            requestedWorkspaceMode = assertPublicationWorkspacePolicyTransition({
                previousRequired: hasRequiredWorkspaceVersion,
                requested: runtimePolicy?.workspaceMode ?? 'optional',
                acknowledgementReceived: runtimePolicy?.requiredWorkspaceModeAcknowledged === true
            })
        } catch (error) {
            if (error instanceof WorkspacePolicyError) {
                return res.status(409).json({ error: error.code, message: error.message })
            }
            throw error
        }

        const snapshot = await serializer.serializeMetahub(metahubId ?? publication.metahubId, {
            structureVersion: publicStructureVersion,
            templateVersion: templateVersionLabel,
            runtimePolicy: {
                workspaceMode: requestedWorkspaceMode
            },
            playCanvasMode: 'snapshot'
        })

        await attachLayoutsToSnapshot({ schemaService, snapshot, metahubId: metahubId ?? publication.metahubId, userId })
        validatePublicationSnapshotLayoutIdentities(snapshot)
        validateMarketingSnapshotLayouts(snapshot)
        await serializer.refreshPlayCanvasRuntimeManifests(
            metahubId ?? publication.metahubId,
            snapshot,
            collectPlayCanvasRuntimeManifestProjectIds(snapshot),
            'runtime'
        )
        alignPlayCanvasRuntimeManifestBindings(snapshot)
        const runtimeLockKey = getPublicationSchemaSyncLockKey(publicationId)
        const runtimeLockAcquired = await acquirePoolAdvisoryLock(runtimeLockKey)
        if (!runtimeLockAcquired) {
            return res.status(409).json({
                error: 'Publication operation is already in progress',
                code: 'PUBLICATION_OPERATION_IN_PROGRESS'
            })
        }

        try {
            const result = await exec.transaction(async (tx) => {
                const lockedPublicationRows = await tx.query<{ id: string }>(
                    `SELECT id
                 FROM metahubs.doc_publications
                 WHERE id = $1
                   AND metahub_id = $2
                   AND COALESCE(_upl_deleted, false) = false
                   AND COALESCE(_app_deleted, false) = false
                 FOR UPDATE`,
                    [publicationId, metahubId]
                )
                if (lockedPublicationRows.length === 0) {
                    throw new MetahubNotFoundError('Publication', publicationId)
                }

                const snapshotForVersion = await captureMetahubPublicationSourceSnapshot(tx, metahubId, userId, snapshot)
                const snapshotHash = serializer.calculateHash(snapshotForVersion)

                const maxVersionNumber = await getMaxPublicationVersionNumber(tx, publicationId)
                const nextVersionNumber = Math.max(maxVersionNumber, existingVersions[0]?.versionNumber ?? 0) + 1
                const latestVersionRows = await tx.query<{ snapshot_hash: string | null }>(
                    `SELECT snapshot_hash
                 FROM metahubs.doc_publication_versions
                 WHERE publication_id = $1
                   AND COALESCE(_upl_deleted, false) = false
                   AND COALESCE(_app_deleted, false) = false
                 ORDER BY version_number DESC
                 LIMIT 1`,
                    [publicationId]
                )
                const isDuplicate = latestVersionRows[0]?.snapshot_hash === snapshotHash

                await deactivatePublicationVersions(tx, publicationId)

                const version = await createPublicationVersion(tx, {
                    publicationId,
                    versionNumber: nextVersionNumber,
                    name: buildLocalizedContent(sanitizeLocalizedInput(name), namePrimaryLocale || 'en')!,
                    description:
                        description && Object.keys(description).length > 0
                            ? buildLocalizedContent(sanitizeLocalizedInput(description), descriptionPrimaryLocale || 'en')
                            : null,
                    snapshotJson: snapshotForVersion as unknown as Record<string, unknown>,
                    snapshotHash,
                    branchId: effectiveBranchId,
                    isActive: true,
                    userId
                })
                await persistPlayCanvasPublicationManifestsInTransaction(tx, branch.schemaName, snapshotForVersion, userId)

                await tx.query('UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2', [version.id, publicationId])

                return { version, isDuplicate }
            })

            await notifyLinkedApplicationsUpdateAvailable(exec, publicationId, result.version.id)

            return res.status(201).json({
                ...toPublicationVersionResponse(result.version),
                isDuplicate: result.isDuplicate
            })
        } finally {
            await safelyReleasePublicationLock(runtimeLockKey, { metahubId, publicationId })
        }
    }

    // ─── ACTIVATE VERSION ───────────────────────────────────────────────────────

    const activateVersion = async (req: Request, res: Response) => {
        const { metahubId, publicationId, versionId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const { exec } = services(req)

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }
        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const version = await findPublicationVersionById(exec, versionId)
        if (!version || version.publicationId !== publicationId) {
            return res.status(404).json({ error: 'Version not found' })
        }

        const runtimeLockKey = getPublicationSchemaSyncLockKey(publicationId)
        const runtimeLockAcquired = await acquirePoolAdvisoryLock(runtimeLockKey)
        if (!runtimeLockAcquired) {
            return res.status(409).json({
                error: 'Publication operation is already in progress',
                code: 'PUBLICATION_OPERATION_IN_PROGRESS'
            })
        }

        try {
            const activatedVersion = await exec.transaction(async (tx) => {
                const lockedPublicationRows = await tx.query<{ id: string }>(
                    `SELECT id
                 FROM metahubs.doc_publications
                 WHERE id = $1
                   AND metahub_id = $2
                   AND COALESCE(_upl_deleted, false) = false
                   AND COALESCE(_app_deleted, false) = false
                 FOR UPDATE`,
                    [publicationId, metahubId]
                )
                if (lockedPublicationRows.length === 0) {
                    throw new MetahubNotFoundError('Publication', publicationId)
                }

                const versionToActivate = await findPublicationVersionById(tx, versionId)
                if (!versionToActivate || versionToActivate.publicationId !== publicationId) {
                    throw new MetahubNotFoundError('Publication version', versionId)
                }

                // Re-read and validate under the same row lock used for the active
                // pointer. An invalid snapshot must leave the previous active
                // version untouched.
                validateSnapshotLayoutIdentities(versionToActivate.snapshotJson)
                const snapshot = versionToActivate.snapshotJson as unknown as MetahubSnapshot
                validateSnapshotWidgetPlacements(snapshot)
                validateMarketingSnapshotLayouts(snapshot)

                await deactivatePublicationVersions(tx, publicationId)
                await activatePublicationVersion(tx, versionId)
                await tx.query('UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2', [versionId, publicationId])

                return versionToActivate
            })

            await notifyLinkedApplicationsUpdateAvailable(exec, publicationId, versionId)

            return res.json({ success: true, version: toPublicationVersionResponse(activatedVersion) })
        } finally {
            await safelyReleasePublicationLock(runtimeLockKey, { metahubId, publicationId })
        }
    }

    // ─── UPDATE VERSION ─────────────────────────────────────────────────────────

    const updateVersion = async (req: Request, res: Response) => {
        const { metahubId, publicationId, versionId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const { exec } = services(req)

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }
        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const version = await findPublicationVersionById(exec, versionId)
        if (!version || version.publicationId !== publicationId) {
            return res.status(404).json({ error: 'Version not found' })
        }

        const parsed = updateVersionSchema.safeParse(req.body)
        if (!parsed.success) {
            return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
        }
        const { name, description, namePrimaryLocale, descriptionPrimaryLocale } = parsed.data

        const setClauses: string[] = []
        const params: unknown[] = []
        let idx = 1

        if (name) {
            const nameVlc = buildLocalizedContent(sanitizeLocalizedInput(name), namePrimaryLocale || 'en')
            if (nameVlc) {
                setClauses.push(`name = $${idx}`)
                params.push(JSON.stringify(nameVlc))
                idx++
            }
        }

        if (description !== undefined) {
            const descVlc =
                description && typeof description === 'object' && Object.keys(description).length > 0
                    ? buildLocalizedContent(sanitizeLocalizedInput(description), descriptionPrimaryLocale || 'en')
                    : null
            setClauses.push(`description = $${idx}`)
            params.push(descVlc ? JSON.stringify(descVlc) : null)
            idx++
        }

        if (setClauses.length > 0) {
            setClauses.push('_upl_updated_at = NOW()')
            setClauses.push(`_upl_updated_by = $${idx}`)
            params.push(userId)
            idx++
            setClauses.push('_upl_version = COALESCE(_upl_version, 1) + 1')

            params.push(versionId)
            await exec.query(`UPDATE metahubs.doc_publication_versions SET ${setClauses.join(', ')} WHERE id = $${idx}`, params)
        }

        const updatedVersion = await findPublicationVersionById(exec, versionId)
        return res.json(updatedVersion ? toPublicationVersionResponse(updatedVersion) : null)
    }

    // ─── DELETE VERSION ─────────────────────────────────────────────────────────

    const deleteVersion = async (req: Request, res: Response) => {
        const { metahubId, publicationId, versionId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const { exec } = services(req)

        const publication = await findPublicationById(exec, publicationId)
        if (!publication) {
            return res.status(404).json({ error: 'Publication not found' })
        }
        if (publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found in this Metahub' })
        }

        const version = await findPublicationVersionById(exec, versionId)
        if (!version || version.publicationId !== publicationId) {
            return res.status(404).json({ error: 'Version not found' })
        }

        if (version.isActive) {
            return res.status(400).json({ error: 'Cannot delete an active version' })
        }

        await softDelete(exec, 'metahubs', 'doc_publication_versions', versionId, userId)

        return res.json({ success: true })
    }

    // ─── IMPORT VERSION ─────────────────────────────────────────────────────────

    const importVersion = async (req: Request, res: Response) => {
        const { metahubId, publicationId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId, 'manageMetahub')
        if (!userId) return
        const { exec } = services(req)

        // 1. Validate envelope
        let envelope: MetahubSnapshotTransportEnvelope
        try {
            envelope = validateSnapshotEnvelope(req.body)
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Validation failed'
            return res.status(400).json({ error: 'Invalid snapshot envelope', details: message })
        }

        let importedSnapshot = envelope.snapshot
        const sourceSnapshotHash = envelope.snapshotHash
        let storedSnapshotHash = sourceSnapshotHash
        try {
            const validation = validateInterpretationNetworkSnapshotMetadata(envelope.snapshot)
            const projection = projectPlayCanvasRuntimeManifestsInSnapshot(validation.normalizedSnapshot, normalizeRuntimeManifestMetadata)
            importedSnapshot = projection.snapshot
            storedSnapshotHash = computeSnapshotHash(importedSnapshot as Record<string, unknown>)
        } catch (error) {
            if (error instanceof MetahubValidationError) {
                return res.status(400).json({ error: 'Invalid snapshot envelope', code: 'INVALID_SNAPSHOT_METADATA' })
            }
            throw error
        }

        try {
            const snapshot = importedSnapshot as unknown as MetahubSnapshot
            validatePublicationSnapshotLayoutIdentities(snapshot)
            validateSnapshotWidgetPlacements(snapshot)
            validateMarketingSnapshotLayouts(snapshot)
        } catch (error) {
            if (error instanceof MetahubValidationError) {
                return res.status(400).json({ error: 'Invalid marketing layout snapshot', code: 'INVALID_MARKETING_LAYOUT_SNAPSHOT' })
            }
            throw error
        }

        // 2. Verify publication exists and belongs to this metahub
        const publication = await findPublicationById(exec, publicationId)
        if (!publication || publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        // 3. Create version from imported snapshot
        const { buildLocalizedContent: buildLC } = localizedContent
        const existingVersions = await listPublicationVersions(exec, publicationId)

        const runtimeLockKey = getPublicationSchemaSyncLockKey(publicationId)
        const runtimeLockAcquired = await acquirePoolAdvisoryLock(runtimeLockKey)
        if (!runtimeLockAcquired) {
            return res.status(409).json({
                error: 'Publication operation is already in progress',
                code: 'PUBLICATION_OPERATION_IN_PROGRESS'
            })
        }

        try {
            const result = await exec.transaction(async (tx) => {
                const lockedPublicationRows = await tx.query<{ id: string }>(
                    `SELECT id
                 FROM metahubs.doc_publications
                 WHERE id = $1
                   AND metahub_id = $2
                   AND COALESCE(_upl_deleted, false) = false
                   AND COALESCE(_app_deleted, false) = false
                 FOR UPDATE`,
                    [publicationId, metahubId]
                )
                if (lockedPublicationRows.length === 0) {
                    throw new MetahubNotFoundError('Publication', publicationId)
                }

                const maxVersionNumber = await getMaxPublicationVersionNumber(tx, publicationId)
                const nextVersionNumber = Math.max(maxVersionNumber, ...existingVersions.map((version) => version.versionNumber), 0) + 1
                const versionName = buildLC({ en: `Imported v${nextVersionNumber}` }, 'en')

                await deactivatePublicationVersions(tx, publicationId)

                const version = await createPublicationVersion(tx, {
                    publicationId,
                    versionNumber: nextVersionNumber,
                    name: versionName!,
                    description: null,
                    snapshotJson: importedSnapshot as Record<string, unknown>,
                    snapshotHash: storedSnapshotHash,
                    branchId: null,
                    isActive: true,
                    userId
                })

                await tx.query('UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2', [version.id, publicationId])

                return { version }
            })

            await notifyLinkedApplicationsUpdateAvailable(exec, publicationId, result.version.id)

            return res.status(201).json({
                version: toPublicationVersionResponse(result.version),
                importedFrom: {
                    sourceMetahubId: envelope.metahub.id,
                    sourceSnapshotHash,
                    exportedAt: envelope.exportedAt
                }
            })
        } finally {
            await safelyReleasePublicationLock(runtimeLockKey, { metahubId, publicationId })
        }
    }

    // ─── EXPORT VERSION ─────────────────────────────────────────────────────────

    const exportVersion = async (req: Request, res: Response) => {
        const { metahubId, publicationId, versionId } = req.params
        const userId = await ensureMetahubRouteAccess(req, res, metahubId)
        if (!userId) return
        const { exec } = services(req)

        const publication = await findPublicationById(exec, publicationId)
        if (!publication || publication.metahubId !== metahubId) {
            return res.status(404).json({ error: 'Publication not found' })
        }

        const version = await findPublicationVersionById(exec, versionId)
        if (!version || version.publicationId !== publicationId) {
            return res.status(404).json({ error: 'Version not found' })
        }

        const metahub = await findMetahubById(exec, metahubId)
        if (!metahub) {
            return res.status(404).json({ error: 'Metahub not found' })
        }

        const envelope = buildSnapshotEnvelope({
            snapshot: version.snapshotJson as MetahubSnapshotTransportEnvelope['snapshot'],
            metahub: {
                id: metahub.id,
                name: metahub.name as unknown as Record<string, unknown>,
                description: (metahub.description ?? undefined) as unknown as Record<string, unknown> | undefined,
                codename: metahub.codename as unknown as Record<string, unknown>,
                slug: metahub.slug ?? undefined
            },
            publication: {
                id: publication.id,
                name: publication.name as unknown as Record<string, unknown>,
                versionId: version.id,
                versionNumber: version.versionNumber
            }
        })

        const primary = getCodenamePrimary(metahub.codename) ?? metahub.id
        const asciiFilename = `metahub-${primary.replace(/[^a-zA-Z0-9\-_.]/g, '_')}-v${version.versionNumber}.json`
        const utf8Filename = `metahub-${primary}-v${version.versionNumber}.json`

        res.type('application/json')
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(utf8Filename)}`
        )
        return res.send(JSON.stringify(envelope))
    }

    return {
        listAvailable,
        list,
        create,
        getById,
        update,
        remove,
        listLinkedApps,
        createLinkedApp,
        diff,
        sync,
        listVersions,
        createVersion,
        exportVersion,
        importVersion,
        activateVersion,
        updateVersion,
        deleteVersion
    }
}
