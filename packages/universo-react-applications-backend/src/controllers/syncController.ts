import type { Request, Response } from 'express'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { generateSchemaName, uuidToLockKey, type SchemaChange, type SchemaSnapshot } from '@universo-react/schema-ddl'
import type { ApplicationLayoutChange, ApplicationLayoutSyncPolicy, ApplicationLayoutSyncResolution } from '@universo-react/types'
import { parseWorkspaceModePolicy, resolveWorkspaceModeDecision, WorkspacePolicyError, type DbExecutor } from '@universo-react/utils'
import { ensureApplicationAccess, type ApplicationRole } from '../routes/guards'
import { connectorSchemaOptionsSchema } from '../schemas/connectorSchemaOptions'
import { findApplicationCopySource } from '../persistence/applicationsStore'
import { acquireApplicationCopyMutationLock } from '../persistence/applicationCopyLocking'
import { APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT } from '../persistence/applicationLayoutSyncStore'
import { updateConnectorPublicationSchemaOptions } from '../persistence/connectorsStore'
import type { ApplicationConnectorPublicationLink } from '../persistence/connectorsStore'
import type { LoadPublishedApplicationSyncContext } from '../services/applicationSyncContracts'
import {
    extractInstalledReleaseVersion,
    resolveApplicationReleaseSnapshotHash,
    type ApplicationReleaseBundle
} from '../services/applicationReleaseBundle'
import { acquireApplicationSyncAdvisoryLock, getApplicationSyncDdlServices, releaseApplicationSyncAdvisoryLock } from '../ddl'
import { resolveUserId } from '../shared/runtimeHelpers'
import {
    applicationReleaseBundleSchema,
    UI_LAYOUT_DIFF_MARKER,
    UI_LAYOUTS_DIFF_MARKER,
    UI_LAYOUT_ZONES_DIFF_MARKER,
    SYSTEM_METADATA_DIFF_MARKER,
    type DiffStructuredChange
} from '../routes/sync/syncTypes'
import {
    buildApplicationSyncSourceFromBundle,
    buildApplicationSyncSourceFromPublication,
    createExistingApplicationReleaseBundle,
    createPublicationApplicationReleaseBundle
} from '../routes/sync/syncDataLoader'
import {
    buildCreateEntityGroupDetails,
    buildCreateTableDetails,
    buildRuntimeSnapshotForApplicationSync,
    mapStructuredChange,
    syncApplicationSchemaFromSource
} from '../routes/sync/syncEngine'
import {
    buildApplicationLayoutChanges,
    hasDashboardLayoutConfigChanges,
    hasPublishedLayoutsChanges,
    hasPublishedWidgetsChanges
} from '../routes/sync/syncLayoutPersistence'
import { loadApplicationPublicationComposition, PublicationCompositionLoadError } from '../routes/sync/syncPublicationCompositionLoader'
import { publishedApplicationCompositionLockSchema } from '../routes/sync/syncPublicationComposition'

const ADMIN_ROLES: ApplicationRole[] = ['owner', 'admin']
const SAFE_BULK_LAYOUT_RESOLUTIONS = new Set<ApplicationLayoutSyncResolution>(['keep_local', 'copy_source_as_application', 'skip_source'])
const WORKSPACE_INSTALLED_SCHEMA_STATUSES = new Set<string>(['synced', 'outdated', 'update_available', 'maintenance', 'error'])

const requiresExplicitLayoutResolution = (change: ApplicationLayoutChange): boolean =>
    change.type === 'LAYOUT_CONFLICT' || change.type === 'LAYOUT_DEFAULT_COLLISION' || change.type === 'LAYOUT_SOURCE_REMOVED'

export const findBlockedEntityBackedCopyResolution = (
    changes: readonly ApplicationLayoutChange[],
    policy?: ApplicationLayoutSyncPolicy
): ApplicationLayoutChange | undefined => {
    const perLayout = policy?.bySourceLayoutId ?? {}
    return changes.find((change) => {
        if (!requiresExplicitLayoutResolution(change) || change.copyAsApplicationUnavailable !== true) return false
        const selectedResolution = (change.sourceLayoutId ? perLayout[change.sourceLayoutId] : undefined) ?? policy?.default
        return selectedResolution === 'copy_source_as_application'
    })
}

const buildLayoutResolutionResponse = (layoutChanges: ApplicationLayoutChange[]) => ({
    error: 'APPLICATION_LAYOUT_RESOLUTION_REQUIRED',
    message: 'Layout conflicts require explicit resolution before sync can continue.',
    diff: {
        layoutChanges
    }
})

const buildStaleLayoutDiffResponse = (layoutChanges: ApplicationLayoutChange[]) => ({
    error: 'APPLICATION_LAYOUT_STALE_DIFF',
    message: 'The layout diff changed since it was last reviewed. Refresh and confirm the current resolutions before syncing.',
    diff: {
        layoutChanges
    }
})

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const resolveApplicationVersion = (value: unknown): number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 1

const normalizeConnectorSchemaOptions = (
    storedOptions: unknown,
    requestedOptions: unknown
): {
    options: Record<string, unknown>
    workspaceModeRequested: boolean | null
    acknowledgementReceived: boolean
} => {
    const stored = isRecord(storedOptions) ? storedOptions : {}
    const parsedRequest = requestedOptions === undefined ? null : connectorSchemaOptionsSchema.parse(requestedOptions)
    const merged: Record<string, unknown> = {
        ...stored,
        ...(parsedRequest ?? {})
    }

    if (parsedRequest?.acknowledgeIrreversibleWorkspaceEnablement === true && !merged.acknowledgedIrreversibleWorkspaceEnablementAt) {
        merged.acknowledgedIrreversibleWorkspaceEnablementAt = new Date().toISOString()
    }
    delete merged.acknowledgeIrreversibleWorkspaceEnablement

    const rawRequested = merged.workspaceModeRequested
    const workspaceModeRequested = rawRequested === 'enabled' ? true : rawRequested === 'not_requested' ? false : null
    const acknowledgementReceived = typeof merged.acknowledgedIrreversibleWorkspaceEnablementAt === 'string'

    return { options: merged, workspaceModeRequested, acknowledgementReceived }
}

const normalizeApplicationConnectorSchemaOptions = (
    links: ApplicationConnectorPublicationLink[],
    requestedOptions: unknown
): {
    byLink: Array<{ link: ApplicationConnectorPublicationLink; options: ReturnType<typeof normalizeConnectorSchemaOptions> }>
    options: ReturnType<typeof normalizeConnectorSchemaOptions>
} => {
    const byLink = links.map((link) => ({
        link,
        options: normalizeConnectorSchemaOptions(link.schemaOptions, requestedOptions)
    }))
    const requestedModes = new Set(byLink.map(({ options }) => options.workspaceModeRequested))
    if (requestedModes.size > 1) {
        throw new PublicationCompositionLoadError(
            409,
            'APPLICATION_PUBLICATION_SCHEMA_OPTIONS_CONFLICT',
            'All linked publications must use the same workspace-mode setting before this application can be synchronized.'
        )
    }

    const first = byLink[0]?.options ?? normalizeConnectorSchemaOptions(null, requestedOptions)
    return {
        byLink,
        options: {
            ...first,
            acknowledgementReceived: byLink.length > 0 && byLink.every(({ options }) => options.acknowledgementReceived)
        }
    }
}

const resolveWorkspaceRequestedLabel = (requested: boolean | null): 'enabled' | 'not_requested' | null =>
    requested === true ? 'enabled' : requested === false ? 'not_requested' : null

const isAppliedSyncResult = (result: { statusCode: number; body?: unknown }): boolean => {
    if (result.statusCode < 200 || result.statusCode >= 300 || !isRecord(result.body)) {
        return false
    }

    return result.body.status !== 'pending_confirmation' && result.body.status !== 'error'
}

const buildWorkspaceModePreview = ({
    policy,
    requested,
    applicationWorkspacesEnabled,
    schemaAlreadyInstalled,
    acknowledgementReceived
}: {
    policy: ReturnType<typeof parseWorkspaceModePolicy>
    requested: boolean | null
    applicationWorkspacesEnabled: boolean
    schemaAlreadyInstalled: boolean
    acknowledgementReceived: boolean
}) => {
    const enablingWorkspacesByAdminChoice = !applicationWorkspacesEnabled && policy === 'optional' && requested === true
    const effectiveWorkspacesEnabled =
        applicationWorkspacesEnabled || policy === 'required' || (policy === 'optional' && requested === true)

    return {
        policy,
        requested: resolveWorkspaceRequestedLabel(requested),
        applicationWorkspacesEnabled,
        effectiveWorkspacesEnabled,
        schemaAlreadyInstalled,
        requiresAcknowledgement: enablingWorkspacesByAdminChoice && !acknowledgementReceived,
        canChoose: policy === 'optional' && !applicationWorkspacesEnabled
    }
}

export function createSyncController(
    getDbExecutor: () => DbExecutor,
    loadPublishedApplicationSyncContext: LoadPublishedApplicationSyncContext
) {
    return {
        async sync(req: Request, res: Response) {
            const userId = resolveUserId(req)
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const { applicationId } = req.params
            const exec = getDbExecutor()

            try {
                await ensureApplicationAccess(exec, userId, applicationId, ADMIN_ROLES)
            } catch (error) {
                const status = (error as { status?: number; statusCode?: number }).statusCode ?? (error as { status?: number }).status
                if (status === 403) {
                    return res.status(403).json({ error: 'Access denied' })
                }
                throw error
            }

            const syncSchema = z
                .object({
                    confirmDestructive: z.boolean().optional().default(false),
                    expectedSourceCompositionLock: publishedApplicationCompositionLockSchema.optional(),
                    expectedApplicationVersion: z.number().int().safe().nonnegative().optional(),
                    layoutResolutionPolicy: z
                        .object({
                            default: z.enum(['overwrite_local', 'keep_local', 'copy_source_as_application', 'skip_source']).optional(),
                            bySourceLayoutId: z
                                .record(z.string(), z.enum(['overwrite_local', 'keep_local', 'copy_source_as_application', 'skip_source']))
                                .optional()
                        })
                        .strict()
                        .optional(),
                    schemaOptions: connectorSchemaOptionsSchema.optional()
                })
                .strict()
                .refine((body) => (body.expectedApplicationVersion === undefined) === (body.expectedSourceCompositionLock === undefined), {
                    path: ['expectedApplicationVersion'],
                    message: 'Application version and source composition lock must be provided together.'
                })
            const parsed = syncSchema.safeParse(req.body)
            if (!parsed.success) {
                return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
            }
            const { confirmDestructive } = parsed.data

            const lockKey = uuidToLockKey(`app-sync:${applicationId}`)
            const lockAcquired = await acquireApplicationSyncAdvisoryLock(lockKey)
            if (!lockAcquired) {
                return res.status(409).json({
                    error: 'Sync already in progress',
                    message: 'Another sync operation is already running for this application. Please try again later.'
                })
            }

            try {
                const application = await findApplicationCopySource(exec, applicationId)
                if (!application) {
                    return res.status(404).json({ error: 'Application not found' })
                }
                const applicationVersion = resolveApplicationVersion(application.version)
                if (parsed.data.expectedApplicationVersion !== undefined && parsed.data.expectedApplicationVersion !== applicationVersion) {
                    return res.status(409).json({
                        error: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                        code: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                        message:
                            'The application changed after preview. Refresh the diff and review the current application state before syncing.',
                        applicationVersion
                    })
                }

                let publicationComposition: Awaited<ReturnType<typeof loadApplicationPublicationComposition>>
                try {
                    publicationComposition = await loadApplicationPublicationComposition(
                        exec,
                        applicationId,
                        loadPublishedApplicationSyncContext,
                        userId
                    )
                } catch (error) {
                    if (error instanceof PublicationCompositionLoadError) {
                        return res.status(error.statusCode).json({ error: error.code, code: error.code, message: error.message })
                    }
                    throw error
                }

                const { syncContext, links, connectorIds, sourceCompositionLock } = publicationComposition
                if (
                    parsed.data.expectedSourceCompositionLock !== undefined &&
                    !isDeepStrictEqual(parsed.data.expectedSourceCompositionLock, sourceCompositionLock)
                ) {
                    return res.status(409).json({
                        error: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                        code: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                        message:
                            'The linked publication set changed after preview. Refresh the diff and review the current source list before syncing.',
                        sourceCompositionLock,
                        sourcePreview: publicationComposition.sourcePreview,
                        applicationVersion
                    })
                }
                const { publicationId, publicationVersionId, snapshot, entities: catalogDefs, publicationSnapshot } = syncContext
                if (!snapshot || typeof snapshot !== 'object' || !snapshot.entities || typeof snapshot.entities !== 'object') {
                    return res.status(400).json({ error: 'Invalid publication snapshot' })
                }
                const snapshotHash = resolveApplicationReleaseSnapshotHash(snapshot, null, 'publication')

                let applicationSchemaOptions: ReturnType<typeof normalizeApplicationConnectorSchemaOptions>
                try {
                    applicationSchemaOptions = normalizeApplicationConnectorSchemaOptions(links, parsed.data.schemaOptions)
                } catch (error) {
                    if (error instanceof PublicationCompositionLoadError) {
                        return res.status(error.statusCode).json({ error: error.code, code: error.code, message: error.message })
                    }
                    throw error
                }
                const connectorSchemaOptions = applicationSchemaOptions.options
                const schemaAlreadyInstalled =
                    application.schemaSnapshot != null ||
                    (typeof application.schemaStatus === 'string' && WORKSPACE_INSTALLED_SCHEMA_STATUSES.has(application.schemaStatus))

                let policy
                let effectiveWorkspacesEnabled: boolean
                try {
                    policy = parseWorkspaceModePolicy(isRecord(snapshot.runtimePolicy) ? snapshot.runtimePolicy.workspaceMode : undefined)
                    effectiveWorkspacesEnabled = resolveWorkspaceModeDecision({
                        policy,
                        requested: connectorSchemaOptions.workspaceModeRequested,
                        applicationAlreadyEnabled: application.workspacesEnabled === true,
                        schemaAlreadyInstalled,
                        acknowledgementReceived: connectorSchemaOptions.acknowledgementReceived
                    })
                } catch (error) {
                    if (error instanceof WorkspacePolicyError) {
                        return res.status(409).json({
                            error: error.code,
                            message: error.message,
                            runtimePolicy: { workspaceMode: policy }
                        })
                    }
                    throw error
                }

                const applicationForSync = {
                    ...application,
                    workspacesEnabled: effectiveWorkspacesEnabled
                }
                const runtimeSnapshot = buildRuntimeSnapshotForApplicationSync(snapshot, catalogDefs, effectiveWorkspacesEnabled)

                if (application.schemaName) {
                    const layoutChanges = await buildApplicationLayoutChanges({
                        schemaName: application.schemaName,
                        snapshot: runtimeSnapshot,
                        executor: exec
                    })
                    const requiredLayoutChanges = layoutChanges.filter(requiresExplicitLayoutResolution)
                    const defaultResolution = parsed.data.layoutResolutionPolicy?.default
                    const perLayoutResolution = parsed.data.layoutResolutionPolicy?.bySourceLayoutId ?? {}

                    const blockedCopyResolution = findBlockedEntityBackedCopyResolution(layoutChanges, parsed.data.layoutResolutionPolicy)
                    if (blockedCopyResolution) {
                        return res.status(409).json({
                            error: APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT,
                            code: APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT,
                            message: 'This layout contains entity-backed content that cannot be copied into application-owned storage.',
                            diff: {
                                layoutChanges
                            }
                        })
                    }

                    if (requiredLayoutChanges.length > 0) {
                        if (defaultResolution === 'overwrite_local') {
                            return res.status(400).json({
                                error: 'APPLICATION_LAYOUT_INVALID_DEFAULT_RESOLUTION',
                                message: 'overwrite_local is allowed only as an explicit per-layout override.',
                                diff: {
                                    layoutChanges
                                }
                            })
                        }

                        const requiredSourceIds = new Set(
                            requiredLayoutChanges.map((change) => change.sourceLayoutId).filter((value): value is string => Boolean(value))
                        )
                        const staleResolutionIds = Object.keys(perLayoutResolution).filter(
                            (sourceLayoutId) => !requiredSourceIds.has(sourceLayoutId)
                        )
                        if (staleResolutionIds.length > 0) {
                            return res.status(409).json(buildStaleLayoutDiffResponse(layoutChanges))
                        }

                        const missingResolutions = requiredLayoutChanges.filter((change) => {
                            const sourceLayoutId = change.sourceLayoutId ?? ''
                            return !perLayoutResolution[sourceLayoutId] && !defaultResolution
                        })
                        if (missingResolutions.length > 0) {
                            return res.status(409).json(buildLayoutResolutionResponse(layoutChanges))
                        }

                        if (defaultResolution && !SAFE_BULK_LAYOUT_RESOLUTIONS.has(defaultResolution)) {
                            return res.status(400).json({
                                error: 'APPLICATION_LAYOUT_INVALID_DEFAULT_RESOLUTION',
                                message:
                                    'Only keep_local, copy_source_as_application, or skip_source can be used as bulk layout resolutions.',
                                diff: {
                                    layoutChanges
                                }
                            })
                        }
                    }
                }

                let latestApplication: Awaited<ReturnType<typeof findApplicationCopySource>> = null
                try {
                    latestApplication = await findApplicationCopySource(exec, applicationId)
                    if (!latestApplication) {
                        return res.status(404).json({ error: 'Application not found' })
                    }
                    const latestComposition = await loadApplicationPublicationComposition(
                        exec,
                        applicationId,
                        loadPublishedApplicationSyncContext,
                        userId
                    )
                    if (
                        resolveApplicationVersion(latestApplication.version) !== applicationVersion ||
                        !isDeepStrictEqual(sourceCompositionLock, latestComposition.sourceCompositionLock)
                    ) {
                        return res.status(409).json({
                            error: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                            code: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                            message: 'The application or its linked publications changed during preview. Refresh the diff before syncing.',
                            applicationVersion: resolveApplicationVersion(latestApplication.version),
                            sourceCompositionLock: latestComposition.sourceCompositionLock,
                            sourcePreview: latestComposition.sourcePreview
                        })
                    }
                } catch (error) {
                    if (error instanceof PublicationCompositionLoadError) {
                        return res.status(409).json({
                            error: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                            code: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                            message:
                                'A linked publication is no longer available. Refresh the diff and review the source list before syncing.',
                            applicationVersion: resolveApplicationVersion(latestApplication?.version ?? applicationVersion)
                        })
                    }
                    throw error
                }

                const source = buildApplicationSyncSourceFromPublication({
                    application: applicationForSync,
                    syncContext: {
                        publicationId,
                        publicationVersionId,
                        snapshotHash,
                        snapshot,
                        entities: catalogDefs,
                        publicationSnapshot,
                        sourceCompositionLock
                    }
                })
                const result = await syncApplicationSchemaFromSource({
                    application: applicationForSync,
                    exec,
                    userId,
                    confirmDestructive,
                    connectorIds,
                    source,
                    layoutResolutionPolicy: parsed.data.layoutResolutionPolicy
                })

                if (isAppliedSyncResult(result) && parsed.data.schemaOptions !== undefined) {
                    await exec.transaction(async (tx) => {
                        await acquireApplicationCopyMutationLock(tx, applicationId)
                        for (const { link, options } of applicationSchemaOptions.byLink) {
                            await updateConnectorPublicationSchemaOptions(tx, {
                                connectorId: link.connectorId,
                                linkId: link.id,
                                schemaOptions: options.options,
                                userId
                            })
                        }
                    })
                }

                return res.status(result.statusCode).json(result.body)
            } finally {
                await releaseApplicationSyncAdvisoryLock(lockKey)
            }
        },

        async getReleaseBundle(req: Request, res: Response) {
            const userId = resolveUserId(req)
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const { applicationId } = req.params
            const exec = getDbExecutor()

            try {
                await ensureApplicationAccess(exec, userId, applicationId, ADMIN_ROLES)
            } catch (error) {
                const status = (error as { status?: number; statusCode?: number }).statusCode ?? (error as { status?: number }).status
                if (status === 403) {
                    return res.status(403).json({ error: 'Access denied' })
                }
                throw error
            }

            const application = await findApplicationCopySource(exec, applicationId)
            if (!application) {
                return res.status(404).json({ error: 'Application not found' })
            }

            const exportQuery = z.object({
                source: z.enum(['publication', 'application']).optional()
            })
            const parsedQuery = exportQuery.safeParse(req.query)
            if (!parsedQuery.success) {
                return res.status(400).json({ error: 'Validation failed', details: parsedQuery.error.flatten() })
            }

            const requestedSource = parsedQuery.data.source

            if (requestedSource !== 'application') {
                try {
                    const composition = await loadApplicationPublicationComposition(
                        exec,
                        applicationId,
                        loadPublishedApplicationSyncContext,
                        userId
                    )
                    const bundle = createPublicationApplicationReleaseBundle({
                        application,
                        syncContext: composition.syncContext
                    })
                    return res.json({ bundle })
                } catch (error) {
                    if (
                        error instanceof PublicationCompositionLoadError &&
                        requestedSource === undefined &&
                        error.code === 'APPLICATION_PUBLICATION_SOURCE_REQUIRED'
                    ) {
                        // An application with no configured publication source may export its installed runtime.
                    } else if (error instanceof PublicationCompositionLoadError) {
                        return res.status(error.statusCode).json({ error: error.code, code: error.code, message: error.message })
                    } else {
                        throw error
                    }
                }
            }

            try {
                const bundle = await createExistingApplicationReleaseBundle({
                    exec,
                    application
                })

                return res.json({ bundle })
            } catch (error) {
                if (requestedSource === 'application') {
                    const message = error instanceof Error ? error.message : 'Application runtime export is unavailable.'
                    return res.status(400).json({ error: 'Application runtime export unavailable', message })
                }
                const message = error instanceof Error ? error.message : 'Application runtime export is unavailable.'
                return res.status(400).json({ error: 'Application runtime export unavailable', message })
            }
        },

        async applyReleaseBundle(req: Request, res: Response) {
            const userId = resolveUserId(req)
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const { applicationId } = req.params
            const exec = getDbExecutor()

            try {
                await ensureApplicationAccess(exec, userId, applicationId, ADMIN_ROLES)
            } catch (error) {
                const status = (error as { status?: number; statusCode?: number }).statusCode ?? (error as { status?: number }).status
                if (status === 403) {
                    return res.status(403).json({ error: 'Access denied' })
                }
                throw error
            }

            const applySchema = z
                .object({
                    confirmDestructive: z.boolean().optional().default(false),
                    bundle: applicationReleaseBundleSchema
                })
                .strict()
            const parsed = applySchema.safeParse(req.body)
            if (!parsed.success) {
                return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() })
            }

            const lockKey = uuidToLockKey(`app-sync:${applicationId}`)
            const lockAcquired = await acquireApplicationSyncAdvisoryLock(lockKey)
            if (!lockAcquired) {
                return res.status(409).json({
                    error: 'Sync already in progress',
                    message: 'Another sync operation is already running for this application. Please try again later.'
                })
            }

            try {
                const application = await findApplicationCopySource(exec, applicationId)
                if (!application) {
                    return res.status(404).json({ error: 'Application not found' })
                }

                const bundle = parsed.data.bundle as unknown as ApplicationReleaseBundle
                const currentInstalledReleaseVersion = extractInstalledReleaseVersion(application.installedReleaseMetadata)
                const expectedFromVersion = parsed.data.bundle.incrementalMigration.fromVersion ?? null

                if (currentInstalledReleaseVersion && currentInstalledReleaseVersion !== expectedFromVersion) {
                    return res.status(409).json({
                        error: 'Release version mismatch',
                        message: `Bundle expects installed release ${
                            expectedFromVersion ?? 'null'
                        }, but application currently has ${currentInstalledReleaseVersion}.`
                    })
                }

                if (!currentInstalledReleaseVersion && expectedFromVersion && application.schemaName) {
                    return res.status(409).json({
                        error: 'Release version mismatch',
                        message:
                            'Bundle expects an existing installed release, but the target application has no tracked installed_release_metadata.'
                    })
                }

                if (!currentInstalledReleaseVersion && !expectedFromVersion && application.schemaName) {
                    return res.status(409).json({
                        error: 'Release version mismatch',
                        message:
                            'Bundle install is ambiguous for an existing schema without tracked installed_release_metadata. Resync from the publication source or initialize release metadata before applying a baseline bundle.'
                    })
                }

                let source: ReturnType<typeof buildApplicationSyncSourceFromBundle>
                try {
                    source = buildApplicationSyncSourceFromBundle(bundle)
                } catch (error) {
                    const message = error instanceof Error ? error.message : 'Release bundle artifact validation failed'
                    return res.status(400).json({
                        error: 'Invalid release bundle',
                        message
                    })
                }

                let connectorIds: string[] | undefined
                if (bundle.manifest.sourceKind === 'publication') {
                    let currentComposition: Awaited<ReturnType<typeof loadApplicationPublicationComposition>>
                    try {
                        currentComposition = await loadApplicationPublicationComposition(
                            exec,
                            applicationId,
                            loadPublishedApplicationSyncContext,
                            userId
                        )
                    } catch (error) {
                        if (error instanceof PublicationCompositionLoadError) {
                            return res.status(error.statusCode).json({ error: error.code, code: error.code, message: error.message })
                        }
                        throw error
                    }

                    if (!isDeepStrictEqual(bundle.manifest.sourceCompositionLock, currentComposition.sourceCompositionLock)) {
                        return res.status(409).json({
                            error: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                            code: 'APPLICATION_PUBLICATION_PREVIEW_STALE',
                            message:
                                'The linked publications changed after this bundle was created. Refresh the application preview and export a new bundle.'
                        })
                    }
                    connectorIds = currentComposition.connectorIds
                }

                const result = await syncApplicationSchemaFromSource({
                    application,
                    exec,
                    userId,
                    confirmDestructive: parsed.data.confirmDestructive,
                    ...(connectorIds ? { connectorIds } : {}),
                    source
                })

                return res.status(result.statusCode).json(result.body)
            } finally {
                await releaseApplicationSyncAdvisoryLock(lockKey)
            }
        },

        async getDiff(req: Request, res: Response) {
            const userId = resolveUserId(req)
            if (!userId) return res.status(401).json({ error: 'Unauthorized' })

            const { applicationId } = req.params
            const exec = getDbExecutor()

            try {
                await ensureApplicationAccess(exec, userId, applicationId, ADMIN_ROLES)
            } catch (error) {
                const status = (error as { status?: number; statusCode?: number }).statusCode ?? (error as { status?: number }).status
                if (status === 403) {
                    return res.status(403).json({ error: 'Access denied' })
                }
                throw error
            }

            const application = await findApplicationCopySource(exec, applicationId)
            if (!application) {
                return res.status(404).json({ error: 'Application not found' })
            }

            let publicationComposition: Awaited<ReturnType<typeof loadApplicationPublicationComposition>>
            try {
                publicationComposition = await loadApplicationPublicationComposition(
                    exec,
                    applicationId,
                    loadPublishedApplicationSyncContext,
                    userId
                )
            } catch (error) {
                if (error instanceof PublicationCompositionLoadError) {
                    return res.status(error.statusCode).json({ error: error.code, code: error.code, message: error.message })
                }
                throw error
            }

            const { syncContext, links, sourcePreview } = publicationComposition
            const { snapshot, entities: executableCatalogDefs } = syncContext
            const snapshotHash = resolveApplicationReleaseSnapshotHash(snapshot, null, 'publication')
            if (!snapshot || typeof snapshot !== 'object' || !snapshot.entities || typeof snapshot.entities !== 'object') {
                return res.status(400).json({ error: 'Invalid publication snapshot' })
            }

            let applicationSchemaOptions: ReturnType<typeof normalizeApplicationConnectorSchemaOptions>
            try {
                applicationSchemaOptions = normalizeApplicationConnectorSchemaOptions(links, undefined)
            } catch (error) {
                if (error instanceof PublicationCompositionLoadError) {
                    return res.status(error.statusCode).json({ error: error.code, code: error.code, message: error.message })
                }
                throw error
            }
            const connectorSchemaOptions = applicationSchemaOptions.options
            const schemaAlreadyInstalled =
                application.schemaSnapshot != null ||
                (typeof application.schemaStatus === 'string' && WORKSPACE_INSTALLED_SCHEMA_STATUSES.has(application.schemaStatus))
            const workspacePolicy = parseWorkspaceModePolicy(
                isRecord(snapshot.runtimePolicy) ? snapshot.runtimePolicy.workspaceMode : undefined
            )
            const workspaceMode = buildWorkspaceModePreview({
                policy: workspacePolicy,
                requested: connectorSchemaOptions.workspaceModeRequested,
                applicationWorkspacesEnabled: application.workspacesEnabled === true,
                schemaAlreadyInstalled,
                acknowledgementReceived: connectorSchemaOptions.acknowledgementReceived
            })
            const workspaceRuntimePayload = {
                runtimePolicy: { workspaceMode: workspacePolicy },
                schemaOptions: connectorSchemaOptions.options,
                workspaceMode,
                sourceCompositionLock: publicationComposition.sourceCompositionLock,
                sourcePreview,
                applicationVersion: resolveApplicationVersion(application.version)
            }

            const { generator, migrator, migrationManager } = getApplicationSyncDdlServices()

            const schemaName = application.schemaName || generateSchemaName(application.id)
            const schemaExists = await generator.schemaExists(schemaName)

            if (!schemaExists) {
                const createTables = buildCreateTableDetails({ entities: executableCatalogDefs, snapshot })
                const createEntityGroups = buildCreateEntityGroupDetails({ entities: executableCatalogDefs, snapshot })

                const additive = createTables.map((t) => `Create table "${t.codename}" with ${t.fields.length} field(s)`)
                const entitiesCount = createEntityGroups.reduce((total, group) => total + group.entities.length, 0)

                return res.json({
                    ...workspaceRuntimePayload,
                    schemaExists: false,
                    schemaName,
                    diff: {
                        hasChanges: true,
                        hasDestructiveChanges: false,
                        additive,
                        destructive: [],
                        summaryKey: 'schema.create.summary',
                        summaryParams: { tablesCount: createTables.length, entitiesCount },
                        summary: `Create ${entitiesCount} entity/entities and ${createTables.length} table(s) in new schema`,
                        details: {
                            create: {
                                tables: createTables,
                                entityGroups: createEntityGroups
                            },
                            changes: {
                                additive: additive.map((description) => ({
                                    type: 'CREATE_TABLE',
                                    description
                                })),
                                destructive: []
                            }
                        }
                    },
                    messageKey: 'schema.create.message',
                    message: 'Schema does not exist yet. These tables will be created.'
                })
            }

            const latestMigration = await migrationManager.getLatestMigration(schemaName)
            const lastAppliedHash = latestMigration?.meta?.publicationSnapshotHash
            const runtimeSnapshot = buildRuntimeSnapshotForApplicationSync(
                snapshot,
                executableCatalogDefs,
                workspaceMode.effectiveWorkspacesEnabled
            )
            const layoutChanges = await buildApplicationLayoutChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
            if (lastAppliedHash && snapshotHash && lastAppliedHash === snapshotHash) {
                const uiNeedsUpdate = await hasDashboardLayoutConfigChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
                const layoutsNeedUpdate = await hasPublishedLayoutsChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
                const widgetsNeedUpdate = await hasPublishedWidgetsChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
                const hasUiChanges = uiNeedsUpdate || layoutsNeedUpdate || widgetsNeedUpdate || layoutChanges.length > 0
                return res.json({
                    ...workspaceRuntimePayload,
                    schemaExists: true,
                    schemaName,
                    diff: {
                        hasChanges: hasUiChanges,
                        hasDestructiveChanges: false,
                        additive: [
                            ...(uiNeedsUpdate ? [UI_LAYOUT_DIFF_MARKER] : []),
                            ...(layoutsNeedUpdate ? [UI_LAYOUTS_DIFF_MARKER] : []),
                            ...(widgetsNeedUpdate ? [UI_LAYOUT_ZONES_DIFF_MARKER] : [])
                        ],
                        destructive: [],
                        summaryKey: hasUiChanges ? 'ui.layout.changed' : 'schema.upToDate',
                        summary: hasUiChanges ? 'UI layout settings have changed' : 'Schema is already up to date',
                        details: {
                            layoutChanges
                        }
                    }
                })
            }

            const oldSnapshot = application.schemaSnapshot as SchemaSnapshot | null
            const diff = migrator.calculateDiff(oldSnapshot, executableCatalogDefs)
            const hasDestructiveChanges = diff.destructive.length > 0

            const uiNeedsUpdate = await hasDashboardLayoutConfigChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
            const layoutsNeedUpdate = await hasPublishedLayoutsChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
            const widgetsNeedUpdate = await hasPublishedWidgetsChanges({ schemaName, snapshot: runtimeSnapshot, executor: exec })
            const addedTableEntityIds = new Set<string>(
                diff.additive
                    .filter((change: SchemaChange) => change.type === 'ADD_TABLE' && Boolean(change.entityId))
                    .map((change: SchemaChange) => String(change.entityId))
            )
            const createTables = buildCreateTableDetails({
                entities: executableCatalogDefs,
                snapshot,
                includeEntityIds: addedTableEntityIds
            })
            const createEntityGroups = buildCreateEntityGroupDetails({
                entities: executableCatalogDefs,
                snapshot,
                includeEntityIds: addedTableEntityIds
            })
            const additive = diff.additive.map((c: SchemaChange) => c.description)
            if (uiNeedsUpdate) {
                additive.push(UI_LAYOUT_DIFF_MARKER)
            }
            if (layoutsNeedUpdate) {
                additive.push(UI_LAYOUTS_DIFF_MARKER)
            }
            if (widgetsNeedUpdate) {
                additive.push(UI_LAYOUT_ZONES_DIFF_MARKER)
            }
            const systemMetadataNeedsUpdate =
                Boolean(snapshotHash && lastAppliedHash && snapshotHash !== lastAppliedHash) &&
                !diff.hasChanges &&
                !uiNeedsUpdate &&
                !layoutsNeedUpdate &&
                !widgetsNeedUpdate
            if (systemMetadataNeedsUpdate) {
                additive.push(SYSTEM_METADATA_DIFF_MARKER)
            }

            const additiveStructured: DiffStructuredChange[] = diff.additive.map((c: SchemaChange) => mapStructuredChange(c))
            if (uiNeedsUpdate) {
                additiveStructured.push({
                    type: 'UI_LAYOUT_UPDATE',
                    description: UI_LAYOUT_DIFF_MARKER
                })
            }
            if (layoutsNeedUpdate) {
                additiveStructured.push({
                    type: 'UI_LAYOUTS_UPDATE',
                    description: UI_LAYOUTS_DIFF_MARKER
                })
            }
            if (widgetsNeedUpdate) {
                additiveStructured.push({
                    type: 'UI_LAYOUT_ZONES_UPDATE',
                    description: UI_LAYOUT_ZONES_DIFF_MARKER
                })
            }
            if (systemMetadataNeedsUpdate) {
                additiveStructured.push({
                    type: 'SYSTEM_METADATA_UPDATE',
                    description: SYSTEM_METADATA_DIFF_MARKER
                })
            }

            const destructiveStructured: DiffStructuredChange[] = diff.destructive.map((c: SchemaChange) => mapStructuredChange(c))

            return res.json({
                ...workspaceRuntimePayload,
                schemaExists: true,
                schemaName,
                diff: {
                    hasChanges:
                        diff.hasChanges ||
                        uiNeedsUpdate ||
                        layoutsNeedUpdate ||
                        widgetsNeedUpdate ||
                        systemMetadataNeedsUpdate ||
                        layoutChanges.length > 0,
                    hasDestructiveChanges,
                    additive,
                    destructive: diff.destructive.map((c: SchemaChange) => c.description),
                    summaryKey: systemMetadataNeedsUpdate
                        ? 'schema.metadata.changed'
                        : !diff.hasChanges && (uiNeedsUpdate || layoutsNeedUpdate || widgetsNeedUpdate)
                        ? 'ui.layout.changed'
                        : undefined,
                    summary: systemMetadataNeedsUpdate
                        ? 'System metadata will be updated'
                        : !diff.hasChanges && (uiNeedsUpdate || layoutsNeedUpdate || widgetsNeedUpdate)
                        ? 'UI layout settings have changed'
                        : diff.summary,
                    details: {
                        create: {
                            tables: createTables,
                            entityGroups: createEntityGroups
                        },
                        layoutChanges,
                        changes: {
                            additive: additiveStructured,
                            destructive: destructiveStructured
                        }
                    }
                }
            })
        }
    }
}
