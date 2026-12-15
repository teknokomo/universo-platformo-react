import type { Request } from 'express'
import { randomUUID } from 'crypto'
import { getPoolExecutor, qSchemaTable } from '@universo-react/database'
import { playcanvasCanvasWidgetConfigSchema } from '@universo-react/types'
import { isValidUuid, isUuidV7, type DbExecutor } from '@universo-react/utils'
import { ensureApplicationAccess, resolveEffectiveRolePermissions, type ApplicationRole, type RolePermission } from '../routes/guards'
import { findApplicationSchemaInfo } from '../persistence/applicationsStore'
import { resolveRuntimeWorkspaceAccess } from '../services/applicationWorkspaces'
import { RuntimeModulesService } from '../services/runtimeModulesService'
import { resolveRealtimeClientCanControl } from './realtimeAccess'
import { withPublishedPublicRealtimeApplication } from './realtimePublicRuntimeAccess'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapterRegistry } from './productRuntimeAdapterRegistry'
import { type FixedTickSceneRoomOptions } from './fixedTickSceneRoomTypes'
import { isUuid, toRoomOptionRecord, hashRoomConfig, hashRoomIdentity } from './realtimeRoomConfig'
import { resolveUserIdFromRequest, selectRealtimeDbExecutor } from './realtimeRoomAccess'
import { loadPublishedRuntimeSceneConfig } from './realtimeSceneConfig'
import { parseProductRuntimeSelection, productRoomIdentityKey } from './productRuntimeSelection'
import { signRoomAuthOptions } from './realtimeRoomAuth'
import { createMmoommDomainStore, MmoommDomainStoreError } from '../persistence/runtimeMmoommDomainStore'
import { OBJECTS, readFieldString } from '../services/runtimeMmoommCommandSupport'
import { ensureMmoommStarterShip } from '../services/runtimeMmoommStarterShip'

interface MatchmakeAccessOptions {
    accessMode?: unknown
    applicationId?: unknown
    moduleCodename?: unknown
    objectCollectionId?: unknown
    widgetId?: unknown
    workspaceId?: unknown
}

interface NormalizedMatchmakeAccessOptions {
    accessMode: 'member' | 'public'
    applicationId: string
    moduleCodename?: string
    objectCollectionId?: string
    widgetId?: string
    workspaceId?: string
}

const normalizeAccessOptions = (value: unknown): NormalizedMatchmakeAccessOptions => {
    const candidate = value && typeof value === 'object' ? (value as MatchmakeAccessOptions) : {}
    const applicationId = typeof candidate.applicationId === 'string' ? candidate.applicationId.trim() : ''
    if (!isUuid(applicationId)) {
        throw Object.assign(new Error('Invalid realtime application'), { statusCode: 400 })
    }
    const workspaceId = typeof candidate.workspaceId === 'string' ? candidate.workspaceId.trim() : ''
    if (workspaceId && !isUuid(workspaceId)) {
        throw Object.assign(new Error('Invalid realtime workspace'), { statusCode: 400 })
    }
    const accessMode = candidate.accessMode === 'public' ? 'public' : 'member'
    return {
        accessMode,
        applicationId,
        moduleCodename: typeof candidate.moduleCodename === 'string' ? candidate.moduleCodename.trim().slice(0, 128) : undefined,
        objectCollectionId:
            typeof candidate.objectCollectionId === 'string' && candidate.objectCollectionId.trim().length > 0
                ? candidate.objectCollectionId.trim().slice(0, 128)
                : undefined,
        widgetId:
            typeof candidate.widgetId === 'string' && isUuid(candidate.widgetId.trim())
                ? candidate.widgetId.trim().slice(0, 128)
                : undefined,
        workspaceId: workspaceId || undefined
    }
}

const resolveMmoommRoomPartitionId = async (input: {
    executor: DbExecutor
    applicationId: string
    schemaName: string
    workspaceId: string | null
    workspacesEnabled: boolean
    actorId: string
}): Promise<string> => {
    try {
        return await input.executor.transaction(async (transactionExecutor) => {
            const store = createMmoommDomainStore({
                executor: transactionExecutor,
                schemaName: input.schemaName,
                workspaceId: input.workspaceId,
                workspacesEnabled: input.workspacesEnabled,
                actorId: input.actorId
            })
            const ship = await ensureMmoommStarterShip(store, {
                applicationId: input.applicationId,
                actorId: input.actorId,
                workspaceId: input.workspaceId
            })
            const worldId = readFieldString(ship, 'WorldId').toLowerCase()
            if (!isUuidV7(worldId)) {
                throw Object.assign(new Error('MMOOMM world partition is invalid'), { statusCode: 409 })
            }
            await store.findById(OBJECTS.world, worldId, false)
            return worldId
        })
    } catch (error) {
        if (error instanceof MmoommDomainStoreError) {
            throw Object.assign(new Error('MMOOMM world partition is unavailable'), { statusCode: 409 })
        }
        throw error
    }
}

export const loadRoomOptionsFromApplicationSchema = async (
    executor: DbExecutor,
    params: {
        applicationId: string
        accessMode: 'member' | 'public'
        moduleCodename?: unknown
        objectCollectionId?: unknown
        widgetId?: unknown
        workspaceId?: string | null
        publicationId?: string | null
        currentUserId?: string | null
        permissions?: Record<RolePermission, boolean> | null
        productAdapterRegistry?: ProductRuntimeAdapterRegistry
    }
): Promise<FixedTickSceneRoomOptions> => {
    const application = await findApplicationSchemaInfo(executor, params.applicationId)
    if (!application?.schemaName) {
        throw Object.assign(new Error('Application runtime is not configured'), { statusCode: 404 })
    }

    const layoutsTable = qSchemaTable(application.schemaName, '_app_layouts')
    const widgetsTable = qSchemaTable(application.schemaName, '_app_widgets')
    if (params.accessMode === 'public' && params.publicationId === undefined) {
        throw Object.assign(new Error('Published realtime application is not available'), { statusCode: 404 })
    }
    const publishedLifecycle =
        params.accessMode === 'public'
            ? `AND w._upl_archived = false
          AND w._app_archived = false
          AND w._app_published = true
          AND l._upl_archived = false
          AND l._app_archived = false
          AND l._app_published = true`
            : ''
    const rows = await executor.query<{ widgetId: string; config: unknown }>(
        `
        SELECT w.id::text AS "widgetId", w.config
        FROM ${widgetsTable} w
        INNER JOIN ${layoutsTable} l ON l.id = w.layout_id
        WHERE w.widget_key = $1
          AND w.is_active = true
          AND w._upl_deleted = false
          AND w._app_deleted = false
          AND l.is_active = true
          AND l._upl_deleted = false
          AND l._app_deleted = false
          ${publishedLifecycle}
          AND ($2::text IS NULL OR w.id::text = $2)
          AND ($3::text IS NULL OR w.config->>'moduleCodename' = $3)
        ORDER BY l.is_default DESC, l.sort_order ASC, w.sort_order ASC, w.id ASC
        LIMIT 2
        `,
        [
            'playcanvasCanvas',
            typeof params.widgetId === 'string' && isUuid(params.widgetId.trim()) ? params.widgetId.trim() : null,
            typeof params.moduleCodename === 'string' && params.moduleCodename.trim() ? params.moduleCodename.trim() : null
        ]
    )

    if (!rows[0]) {
        throw Object.assign(new Error('Realtime scene configuration is not available'), { statusCode: 404 })
    }
    if (!params.widgetId && rows.length > 1) {
        throw Object.assign(new Error('Realtime scene widget identity is required'), { statusCode: 409 })
    }

    const parsed = playcanvasCanvasWidgetConfigSchema.safeParse(rows[0].config)
    if (!parsed.success) {
        throw Object.assign(new Error('Realtime scene configuration is invalid'), { statusCode: 400 })
    }
    const modulesService = new RuntimeModulesService()
    const widgetModuleCodename =
        typeof parsed.data.moduleCodename === 'string' && parsed.data.moduleCodename.trim().length > 0
            ? parsed.data.moduleCodename.trim()
            : null
    if (params.moduleCodename && widgetModuleCodename !== params.moduleCodename) {
        throw Object.assign(new Error('Realtime scene module is not available'), { statusCode: 404 })
    }
    if (widgetModuleCodename) {
        const widgetModule = await modulesService.getActiveModuleByCodename({
            executor,
            schemaName: application.schemaName,
            codename: widgetModuleCodename,
            attachedToKind: parsed.data.attachedToKind ?? 'metahub',
            moduleRole: 'widget'
        })
        if (!widgetModule?.clientBundle) {
            throw Object.assign(new Error('Realtime scene module is not available'), { statusCode: 404 })
        }
    }

    const serverModuleCodename =
        typeof parsed.data.serverModuleCodename === 'string' && parsed.data.serverModuleCodename.trim().length > 0
            ? parsed.data.serverModuleCodename.trim()
            : null

    if (params.accessMode === 'public' && !parsed.data.runtimeManifest) {
        throw Object.assign(new Error('Published realtime scene is not available'), { statusCode: 404 })
    }
    const resolvedRuntime = parsed.data.runtimeManifest
        ? await loadPublishedRuntimeSceneConfig(
              executor,
              application.schemaName,
              {
                  ...parsed.data.runtimeManifest,
                  ...(params.accessMode === 'public' ? { publicationId: params.publicationId } : {})
              },
              params.productAdapterRegistry
          )
        : null
    if (!resolvedRuntime) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
    }
    let moduleRoomOptions: Record<string, unknown> = {}
    let runtimeModuleId: string | null = null
    let runtimeModuleChecksum: string | null = null

    // Anonymous callers must never execute metahub-authored server modules.
    // Published product configuration has already been resolved through the
    // integrity-checked product adapter above, so public room policy selection
    // comes from that trusted adapter boundary instead.
    if (params.accessMode !== 'public' && serverModuleCodename) {
        const serverModule = await modulesService.getActiveModuleByCodename({
            executor,
            schemaName: application.schemaName,
            codename: serverModuleCodename,
            attachedToKind: 'metahub',
            moduleRole: 'module'
        })
        if (
            !serverModule?.serverBundle ||
            !serverModule.manifest.methods.some(
                (method) =>
                    method.name === 'createRealtimeRoomOptions' &&
                    (method.target === 'server' || method.target === 'server_and_client') &&
                    !method.eventName
            )
        ) {
            throw Object.assign(new Error('Realtime server module is not available'), { statusCode: 404 })
        }

        moduleRoomOptions = toRoomOptionRecord(
            await modulesService.callInternalServerMethod({
                executor,
                applicationId: params.applicationId,
                schemaName: application.schemaName,
                moduleCodename: serverModuleCodename,
                attachedToKind: 'metahub',
                moduleRole: 'module',
                methodName: 'createRealtimeRoomOptions',
                currentWorkspaceId: params.workspaceId ?? null,
                currentUserId: params.currentUserId ?? null,
                permissions: params.permissions ?? null,
                args: [
                    {
                        accessMode: params.accessMode,
                        widgetId: rows[0].widgetId,
                        workspaceId: params.workspaceId ?? null,
                        scene: resolvedRuntime.scene
                    }
                ]
            })
        )
        runtimeModuleId = serverModule.id
        runtimeModuleChecksum = serverModule.checksum
    } else if (params.accessMode !== 'public' && widgetModuleCodename) {
        throw Object.assign(new Error('Realtime server module is not configured'), { statusCode: 404 })
    }

    const workspaceKey = params.workspaceId && isUuid(params.workspaceId) ? params.workspaceId : 'global'
    // Public clients cannot select room partitions. The collection selector is
    // not needed by the published scene runtime and would let anonymous callers
    // create an unbounded number of otherwise identical rooms.
    const objectCollectionKey =
        params.accessMode === 'public'
            ? 'default'
            : typeof params.objectCollectionId === 'string' && params.objectCollectionId.trim()
            ? params.objectCollectionId.trim()
            : 'default'
    const productSelection =
        params.accessMode === 'public'
            ? {
                  productId: resolvedRuntime.product.productId,
                  productVersion: resolvedRuntime.product.productVersion
              }
            : parseProductRuntimeSelection(moduleRoomOptions.product)
    const productAdapter = productSelection
        ? params.productAdapterRegistry?.resolveVersion(productSelection.productId, productSelection.productVersion)
        : null
    if (!productSelection || !productAdapter) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
    }
    if (
        productSelection.productId !== resolvedRuntime.product.productId ||
        productSelection.productVersion !== resolvedRuntime.product.productVersion ||
        productAdapter.manifest.productId !== resolvedRuntime.product.productId ||
        productAdapter.manifest.productVersion !== resolvedRuntime.product.productVersion ||
        productAdapter.manifest.protocolVersion !== resolvedRuntime.product.protocolVersion ||
        productAdapter.manifest.schemaFingerprint !== resolvedRuntime.product.schemaFingerprint
    ) {
        throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROVENANCE_MISMATCH')
    }
    const productIdentity = {
        productId: productAdapter.manifest.productId,
        productVersion: productAdapter.manifest.productVersion,
        protocolVersion: productAdapter.manifest.protocolVersion,
        schemaFingerprint: productAdapter.manifest.schemaFingerprint,
        artifactHash: productAdapter.manifest.artifactHash ?? null
    }
    const roomIdentityServerOptions = Object.fromEntries(Object.entries(moduleRoomOptions).filter(([key]) => key !== 'occupiedSpheres'))
    const roomConfigHash = hashRoomConfig({
        applicationSettings: application.settings ?? null,
        widgetConfig: parsed.data as Record<string, unknown>,
        publicationId: params.publicationId ?? null,
        serverRoomOptions: roomIdentityServerOptions,
        productIdentity
    })
    const productKey = `product:${productRoomIdentityKey(productAdapter.manifest)}`
    const moduleKey = runtimeModuleId
        ? `${runtimeModuleId}:${runtimeModuleChecksum ?? 'runtime'}:${roomConfigHash}:${productKey}`
        : `${widgetModuleCodename ?? 'playcanvas'}:${roomConfigHash}:${productKey}`

    let roomPartitionId: string | null = null
    if (params.accessMode === 'member' && productAdapter.manifest.productId === 'universo-mmoomm') {
        if (!params.currentUserId || !isValidUuid(params.currentUserId)) {
            throw Object.assign(new Error('MMOOMM runtime authentication is required'), { statusCode: 401 })
        }
        roomPartitionId = await resolveMmoommRoomPartitionId({
            executor,
            applicationId: params.applicationId,
            schemaName: application.schemaName,
            workspaceId: params.workspaceId ?? null,
            workspacesEnabled: Boolean(application.workspacesEnabled),
            actorId: params.currentUserId
        })
    }

    // Keep matchmaking scope bounded and opaque while binding every room selector.
    const scopeHash = hashRoomIdentity({
        objectCollectionKey,
        widgetId: rows[0].widgetId,
        moduleKey,
        ...(roomPartitionId ? { roomPartitionId } : {})
    })
    return {
        scopeId: `${params.applicationId}:${params.accessMode}:${workspaceKey}:${scopeHash}:${productKey}`,
        accessMode: params.accessMode,
        applicationId: params.applicationId,
        roomPartitionId,
        publicationId: params.publicationId ?? null,
        workspaceId: params.workspaceId ?? null,
        objectCollectionId: objectCollectionKey === 'default' ? null : objectCollectionKey,
        clientCanControl: false,
        currentUserId: params.currentUserId ?? null,
        displayName: null,
        scene: resolvedRuntime.scene,
        productConfiguration: {
            manifestMetadata: resolvedRuntime.productConfiguration,
            serverRoomOptions: moduleRoomOptions
        },
        runtimeModuleId,
        runtimeModuleChecksum,
        roomConfigHash,
        productId: productAdapter?.manifest.productId ?? null,
        productVersion: productAdapter?.manifest.productVersion ?? null,
        protocolVersion: productAdapter?.manifest.protocolVersion ?? null,
        schemaFingerprint: productAdapter?.manifest.schemaFingerprint ?? null,
        authIssuedAt: 0,
        authNonce: null,
        serverAuthSignature: null
    }
}

export const authorizeAndBuildRoomOptions = async (
    token: string | null,
    options: unknown,
    req?: Request,
    productAdapterRegistry?: ProductRuntimeAdapterRegistry,
    executorOverride?: DbExecutor
): Promise<FixedTickSceneRoomOptions> => {
    const access = normalizeAccessOptions(options)
    if (access.accessMode === 'public' && !(typeof req?.headers.origin === 'string' && req.headers.origin.length > 0)) {
        throw Object.assign(new Error('Public realtime matchmaking requires an Origin'), { statusCode: 403 })
    }
    const executor = executorOverride ?? selectRealtimeDbExecutor(access.accessMode, req, getPoolExecutor())
    let currentWorkspaceId: string | null = null
    let currentUserId: string | null = null
    let permissions: Record<RolePermission, boolean> | null = null
    let currentRole: ApplicationRole | null = null
    let currentApplicationSettings: Record<string, unknown> | null = null
    let clientCanControl = false
    let roomOptions: FixedTickSceneRoomOptions | null = null

    if (access.accessMode === 'public') {
        roomOptions = await withPublishedPublicRealtimeApplication(
            executor,
            access.applicationId,
            typeof access.workspaceId === 'string' ? access.workspaceId : null,
            async (transaction, publicRuntime) =>
                loadRoomOptionsFromApplicationSchema(transaction, {
                    applicationId: access.applicationId,
                    accessMode: access.accessMode,
                    moduleCodename: access.moduleCodename,
                    objectCollectionId: access.objectCollectionId,
                    widgetId: access.widgetId,
                    workspaceId: publicRuntime.currentWorkspaceId,
                    publicationId: publicRuntime.publicationId,
                    productAdapterRegistry
                })
        )
        currentWorkspaceId = roomOptions.workspaceId
    } else {
        const userId = await resolveUserIdFromRequest(token, req)
        if (!userId) {
            throw Object.assign(new Error('Realtime authentication is required'), { statusCode: 401 })
        }
        currentUserId = userId
        const accessContext = await ensureApplicationAccess(executor, userId, access.applicationId)
        const application = await findApplicationSchemaInfo(executor, access.applicationId)
        if (!application?.schemaName) {
            throw Object.assign(new Error('Application runtime is not configured'), { statusCode: 404 })
        }
        const role = (accessContext.membership.role || 'member') as ApplicationRole
        currentRole = role
        currentApplicationSettings = application.settings ?? {}
        permissions = resolveEffectiveRolePermissions(role, application.settings ?? {})
        if (application.workspacesEnabled) {
            const workspaceAccess = await resolveRuntimeWorkspaceAccess(executor, {
                schemaName: application.schemaName,
                workspacesEnabled: application.workspacesEnabled,
                userId,
                actorUserId: userId,
                ensurePersonalWorkspace: false,
                allowUnassigned: permissions.manageApplication === true
            })
            const requestedWorkspaceId = typeof access.workspaceId === 'string' ? access.workspaceId : null
            currentWorkspaceId = requestedWorkspaceId ?? workspaceAccess.defaultWorkspaceId
            if (!currentWorkspaceId || !workspaceAccess.allowedWorkspaceIds.includes(currentWorkspaceId)) {
                throw Object.assign(new Error('Realtime workspace is not available'), { statusCode: 403 })
            }
        }
    }

    roomOptions ??= await loadRoomOptionsFromApplicationSchema(executor, {
        applicationId: access.applicationId,
        accessMode: access.accessMode,
        moduleCodename: access.moduleCodename,
        objectCollectionId: access.objectCollectionId,
        widgetId: access.widgetId,
        workspaceId: currentWorkspaceId,
        currentUserId,
        permissions,
        productAdapterRegistry
    })
    clientCanControl = currentRole
        ? resolveRealtimeClientCanControl(access.accessMode, currentRole, currentApplicationSettings, roomOptions.productId)
        : false
    const authIssuedAt = Date.now()
    const authNonce = randomUUID()
    const signedRoomOptions = {
        ...roomOptions,
        clientCanControl,
        currentUserId,
        displayName: currentUserId ? 'Pilot' : null,
        authIssuedAt,
        authNonce
    }
    return {
        ...signedRoomOptions,
        serverAuthSignature: signRoomAuthOptions(signedRoomOptions)
    }
}
