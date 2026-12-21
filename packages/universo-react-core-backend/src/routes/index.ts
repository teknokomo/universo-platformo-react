import express from 'express'
import type { Router as ExpressRouter, Request, Response, NextFunction, RequestHandler } from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'
import pingRouter from './ping'
// Universo Platformo | Logger
import logger from '../utils/logger'
// Universo Platformo | Import auth middleware
import { createEnsureAuthWithRls, createPermissionService, ensureAuth as ensurePlainAuth } from '@universo-react/auth-backend'
// Universo Platformo | Metahubs
import {
    createMetahubsServiceRoutes,
    createPublicMetahubsServiceRoutes,
    loadPublishedPublicationRuntimeSource,
    loadSuiteArchiveMetahubAuthoringSnapshot,
    createSuiteArchiveMetahubRestoreHost
} from '@universo-react/metahubs-backend'
import type { PlayCanvasEditorSceneMetadataProjector, PlayCanvasRuntimeManifestMetadataNormalizer } from '@universo-react/metahubs-backend'
// Universo Platformo | Applications
import { createApplicationsServiceRoutes } from '@universo-react/applications-backend'
// Universo Platformo | Start (Onboarding)
import { createStartServiceRoutes } from '@universo-react/start-backend'
// Universo Platformo | Admin
import {
    createAuthUserProvisioningService,
    createDashboardRoutes,
    createGlobalUsersRoutes,
    createGlobalAccessService,
    createInstancesRoutes,
    createRolesRoutes,
    createLocalesRoutes,
    createPublicLocalesRoutes,
    createAdminSettingsRoutes
} from '@universo-react/admin-backend'
// Universo Platformo | Profile
import { createProfileRoutes } from '@universo-react/profile-backend'
import { getKnex, getPoolExecutor } from '@universo-react/database'
import {
    OptimisticLockError,
    lookupUserEmail,
    isDatabaseConnectTimeoutError,
    getRequestDbContext,
    getRequestDbExecutor
} from '@universo-react/utils'
import helmet from 'helmet'
import { createSupabaseAdminClient } from '../utils/supabaseAdmin'
import { isResponseClosedBeforeFinish } from '../middlewares/errors/responseState'

export { shouldDeferApiRouteBodyParsing } from './bodyParsingPolicy'

const router: ExpressRouter = express.Router()
let apiRouteCsrfProtection: RequestHandler | null = null
let apiRouteRuntimeManifestMetadataNormalizer: PlayCanvasRuntimeManifestMetadataNormalizer | undefined
let apiRouteEditorSceneMetadataProjector: PlayCanvasEditorSceneMetadataProjector | undefined

export const configureApiRouteCsrfProtection = (csrfProtection: RequestHandler): void => {
    apiRouteCsrfProtection = csrfProtection
}

/** Injects the metadata projector from the exact verified Product adapter before lazy route creation. */
export const configureApiRouteRuntimeManifestMetadataNormalizer = (
    normalizeRuntimeManifestMetadata: PlayCanvasRuntimeManifestMetadataNormalizer | undefined,
    projectEditorSceneMetadata?: PlayCanvasEditorSceneMetadataProjector
): void => {
    apiRouteRuntimeManifestMetadataNormalizer = normalizeRuntimeManifestMetadata
    apiRouteEditorSceneMetadataProjector = projectEditorSceneMetadata
}

const requireConfiguredCsrfProtection: RequestHandler = (req, res, next) => {
    if (!apiRouteCsrfProtection) {
        return res.status(500).json({ error: 'CSRF protection is not configured' })
    }
    return apiRouteCsrfProtection(req, res, next)
}

// Create RLS-enabled authentication middleware. Suite exports read configuration and selected data
// from one request-scoped PostgreSQL snapshot.
const ensureAuthWithRls = createEnsureAuthWithRls({
    getKnex,
    resolveTransactionIsolation: (req) => {
        const requestPath = (req.originalUrl || req.url || req.path).split('?')[0]?.replace(/\/+$/u, '').toLowerCase()
        return req.method === 'POST' && requestPath?.endsWith('/applications/suite-archive/export') ? 'repeatable-read' : undefined
    }
})

const getRequiredRequestDbExecutor = (req: Request) => {
    const context = getRequestDbContext(req)
    if (!context || context.isReleased()) {
        throw new Error('Request-scoped database executor is unavailable')
    }
    return context.executor
}

// Security headers (safe defaults for APIs; CSP disabled for now)
router.use(helmet({ contentSecurityPolicy: false }))

// ═══════════════════════════════════════════════════════════════════════
// Health check
// ═══════════════════════════════════════════════════════════════════════
router.use('/ping', pingRouter)

// ═══════════════════════════════════════════════════════════════════════
// Public routes (no auth required)
// ═══════════════════════════════════════════════════════════════════════

// Public Metahub routes (read-only access to published metahubs)
let publicMetahubsRouter: ExpressRouter | null = null
router.use('/public/metahub', (req: Request, res: Response, next: NextFunction) => {
    if (!publicMetahubsRouter) {
        publicMetahubsRouter = createPublicMetahubsServiceRoutes(getPoolExecutor)
        logger.info('[Metahubs] Public router created')
    }
    if (publicMetahubsRouter) {
        publicMetahubsRouter(req, res, next)
    } else {
        next()
    }
})

// Public locales (no auth required)
const publicLocalesRouter = createPublicLocalesRoutes({ getDbExecutor: getPoolExecutor })
router.use('/locales', publicLocalesRouter)

// ═══════════════════════════════════════════════════════════════════════
// Authenticated routes — lazy initialization
// ═══════════════════════════════════════════════════════════════════════

// Metahubs, MetaEntities, MetaSections
let metahubsRouter: ExpressRouter | null = null
router.use((req: Request, res: Response, next: NextFunction) => {
    if (!metahubsRouter) {
        metahubsRouter = createMetahubsServiceRoutes(
            ensureAuthWithRls,
            getPoolExecutor,
            requireConfiguredCsrfProtection,
            ensurePlainAuth,
            apiRouteRuntimeManifestMetadataNormalizer,
            apiRouteEditorSceneMetadataProjector
        )
    }
    if (metahubsRouter) {
        metahubsRouter(req, res, next)
    } else {
        next()
    }
})

// Applications, Connectors
let applicationsRouter: ExpressRouter | null = null
router.use((req: Request, res: Response, next: NextFunction) => {
    if (!applicationsRouter) {
        applicationsRouter = createApplicationsServiceRoutes(ensureAuthWithRls, getPoolExecutor, loadPublishedPublicationRuntimeSource, {
            syncEnsureAuth: ensurePlainAuth,
            getRequestDbExecutor: getRequiredRequestDbExecutor,
            suiteArchiveMetahubRestoreHost: createSuiteArchiveMetahubRestoreHost(
                getPoolExecutor,
                apiRouteRuntimeManifestMetadataNormalizer
            ),
            loadSuiteArchiveMetahubAuthoringSnapshot
        })
    }
    if (applicationsRouter) {
        applicationsRouter(req, res, next)
    } else {
        next()
    }
})

// Start (Onboarding wizard)
let startRouter: ExpressRouter | null = null
router.use((req: Request, res: Response, next: NextFunction) => {
    if (!startRouter) {
        startRouter = createStartServiceRoutes(
            ensureAuthWithRls,
            (r) => getRequestDbExecutor(r, getPoolExecutor()),
            globalAccessService.assignSystemRole
        )
    }
    if (startRouter) {
        startRouter(req, res, next)
    } else {
        next()
    }
})

// ═══════════════════════════════════════════════════════════════════════
// Admin routes
// ═══════════════════════════════════════════════════════════════════════
const globalAccessService = createGlobalAccessService({ getDbExecutor: getPoolExecutor })
const permissionService = createPermissionService({ getDbExecutor: getPoolExecutor })

const supabaseAdmin: SupabaseClient | undefined =
    process.env.SUPABASE_URL && process.env.SERVICE_ROLE_KEY
        ? createSupabaseAdminClient(process.env.SUPABASE_URL, process.env.SERVICE_ROLE_KEY)
        : undefined

const provisioningService = supabaseAdmin
    ? createAuthUserProvisioningService({
          getDbExecutor: getPoolExecutor,
          globalAccessService,
          supabaseAdmin
      })
    : undefined

const globalUsersRouter = createGlobalUsersRoutes({
    globalAccessService,
    permissionService,
    provisioningService
})
router.use('/admin/global-users', ensureAuthWithRls, globalUsersRouter)

const dashboardRouter = createDashboardRoutes({ globalAccessService })
router.use('/admin/dashboard', ensureAuthWithRls, dashboardRouter)

const instancesRouter = createInstancesRoutes({
    globalAccessService,
    permissionService,
    getDbExecutor: getPoolExecutor
})
router.use('/admin/instances', ensureAuthWithRls, instancesRouter)

const rolesRouter = createRolesRoutes({
    globalAccessService,
    permissionService,
    getDbExecutor: getPoolExecutor
})
router.use('/admin/roles', ensureAuthWithRls, rolesRouter)

const localesRouter = createLocalesRoutes({
    globalAccessService,
    permissionService,
    getDbExecutor: getPoolExecutor
})
router.use('/admin/locales', ensureAuthWithRls, localesRouter)

const adminSettingsRouter = createAdminSettingsRoutes({
    globalAccessService,
    permissionService,
    getDbExecutor: getPoolExecutor
})
router.use('/admin/settings', ensureAuthWithRls, adminSettingsRouter)

// ═══════════════════════════════════════════════════════════════════════
// Profile routes
// ═══════════════════════════════════════════════════════════════════════
const profileRouter = createProfileRoutes(
    {
        getDbExecutor: getPoolExecutor,
        getRequestDbExecutor: (req) => getRequestDbExecutor(req, getPoolExecutor())
    },
    ensureAuthWithRls
)
router.use('/profile', profileRouter)

// ═══════════════════════════════════════════════════════════════════════
// Global error handler
// ═══════════════════════════════════════════════════════════════════════
function isOptimisticLockError(err: unknown): err is OptimisticLockError {
    if (err instanceof OptimisticLockError && err.conflict && typeof err.conflict === 'object') {
        return true
    }
    if (err && typeof err === 'object') {
        const e = err as { name?: string; code?: string; conflict?: unknown }
        const hasValidConflict = !!e.conflict && typeof e.conflict === 'object'
        return hasValidConflict && (e.name === 'OptimisticLockError' || e.code === 'OPTIMISTIC_LOCK_CONFLICT')
    }
    return false
}

router.use(async (err: Error & { statusCode?: number }, req: Request, res: Response, next: NextFunction) => {
    if (isResponseClosedBeforeFinish(res)) return

    if (isOptimisticLockError(err)) {
        const conflict = err.conflict
        const { updatedByEmail: _existingUpdatedByEmail, ...publicConflict } = conflict ?? {}
        const hasUpdatedBy = typeof conflict?.updatedBy === 'string' && conflict.updatedBy.length > 0
        let updatedByEmail = hasUpdatedBy ? conflict?.updatedByEmail ?? null : undefined

        if (hasUpdatedBy && !updatedByEmail && conflict?.updatedBy) {
            updatedByEmail = await lookupUserEmail(getPoolExecutor(), conflict.updatedBy)
        }

        res.setHeader('Content-Type', 'application/json')
        return res.status(409).json({
            error: 'Conflict: entity was modified by another user',
            code: err.code,
            conflict: { ...publicConflict, ...(hasUpdatedBy ? { updatedByEmail } : {}) }
        })
    }

    // Determine HTTP status code
    const statusCode =
        err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : isDatabaseConnectTimeoutError(err) ? 503 : 500

    if (statusCode !== 404) {
        const routeTemplate = typeof req.route?.path === 'string' ? req.route.path : '<unmatched-route>'
        logger.error(`[API Error Handler] ${req.method} ${routeTemplate} (${statusCode})`, {
            error: err.message,
            stack: err.stack,
            route: routeTemplate,
            method: req.method,
            statusCode,
            timestamp: new Date().toISOString()
        })
    }

    if (res.headersSent) {
        return next(err)
    }

    const isDbTimeout = statusCode === 503 && isDatabaseConnectTimeoutError(err)
    const responseBody: {
        error: string
        message: string
        code?: string
        path?: string
    } = {
        error: statusCode === 404 ? 'Not Found' : statusCode === 503 ? 'Service Unavailable' : 'Internal Server Error',
        message: process.env.NODE_ENV === 'development' ? err.message : statusCode === 404 ? 'Resource not found' : 'An error occurred',
        code: isDbTimeout ? 'DB_CONNECTION_TIMEOUT' : undefined
    }

    // Compatibility URLs contain metahub, project, asset and file identifiers.
    // Echoing req.path from an authorization/domain error would disclose those
    // identifiers to a caller who is not allowed to read the resource. Keep
    // the detailed path in server-side logs above, but never return it on this
    // sensitive protocol boundary.
    const requestPathForExposure = req.originalUrl || req.path
    if (!/\/playcanvas(?:\/|$)/i.test(requestPathForExposure)) {
        responseBody.path = req.path
    }

    return res.status(statusCode).json(responseBody)
})

export default router
