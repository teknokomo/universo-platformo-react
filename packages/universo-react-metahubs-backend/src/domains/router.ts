import { Router, type ErrorRequestHandler, type RequestHandler } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import { createRateLimiters } from '@universo-react/utils/rate-limiting'
import { createLogger } from '../utils/logger'
import { createMetahubsRoutes } from './metahubs/routes/metahubsRoutes'
import { createMetahubPublicationForkRoutes } from './metahubs/routes/metahubPublicationForkRoutes'
import { createBranchesRoutes } from './branches/routes/branchesRoutes'
import { createEntityComponentRoutes } from './entities/metadata/component/routes'
import { createEntityRecordRoutes } from './entities/metadata/record/routes'
import { createEntityFixedValueRoutes } from './entities/metadata/fixedValue/routes'
import { createLayoutsRoutes } from './layouts/routes/layoutsRoutes'
import { createThemePresetsRoutes } from './theme-presets/routes/themePresetsRoutes'
import { isThemePresetsEnabled } from '@universo-react/utils/env'
import { createModulesRoutes } from './modules/routes/modulesRoutes'
import { createPackagesRoutes } from './packages/routes/packagesRoutes'
import { createPackageArtifactRoutes } from './packages/routes/packageArtifactRoutes'
import { createPlayCanvasProjectsRoutes } from './playcanvas-projects/routes/playCanvasProjectsRoutes'
import { createTemplatesRoutes } from './templates/routes/templatesRoutes'
import { createPublicMetahubsRoutes } from './metahubs/routes/publicMetahubsRoutes'
import { createMetahubMigrationsRoutes } from './metahubs/routes/metahubMigrationsRoutes'
import { createPublicationsRoutes } from './publications/routes/publicationsRoutes'
import { createApplicationMigrationsRoutes } from './applications/routes/applicationMigrationsRoutes'
import { createSettingsRoutes } from './settings/routes/settingsRoutes'
import { createSharedEntityOverridesRoutes } from './shared/routes/sharedEntityOverridesRoutes'
import { createEntityTypesRoutes } from './entities/routes/entityTypesRoutes'
import { createActionsRoutes } from './entities/routes/actionsRoutes'
import { createEventBindingsRoutes } from './entities/routes/eventBindingsRoutes'
import { createEntityInstancesRoutes } from './entities/routes/entityInstancesRoutes'
import { isMetahubDomainError } from './shared/domainErrors'
import type {
    PlayCanvasEditorSceneMetadataProjector,
    PlayCanvasRuntimeManifestMetadataNormalizer
} from './playcanvas-projects/services/playCanvasRuntimeManifestMetadata'

const log = createLogger('Metahubs')

let rateLimiters: Awaited<ReturnType<typeof createRateLimiters>> | null = null

/**
 * Initialize rate limiters (call once at startup)
 *
 * Rate limits optimized for normal user workflow:
 * - Read: 600/15min = 40/min (sufficient for page loads with multiple API calls)
 * - Write: 240/15min = 16/min (sufficient for active editing sessions)
 *
 * These limits are per-IP by default. For multi-user scenarios behind NAT,
 * consider using user-based keys via Redis store.
 */
export async function initializeRateLimiters(): Promise<void> {
    rateLimiters = await createRateLimiters({
        keyPrefix: 'metahubs-backend',
        maxRead: 600, // Increased from 100 for normal workflow
        maxWrite: 240 // Increased from 60 for active editing
    })
    log.info('Rate limiters initialized (read: 600/15min, write: 240/15min)')
}

/**
 * Get initialized rate limiters
 * Throws if not initialized
 */
export function getRateLimiters(): { read: RateLimitRequestHandler; write: RateLimitRequestHandler } {
    if (!rateLimiters) {
        throw new Error('Rate limiters not initialized. Call initializeRateLimiters() first.')
    }
    return rateLimiters
}

/**
 * Create all metahubs service routes
 */
export function createMetahubsServiceRoutes(
    ensureAuth: RequestHandler,
    getDbExecutor: () => DbExecutor,
    csrfProtection: RequestHandler,
    ensureAuthWithoutRls: RequestHandler = ensureAuth,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer,
    projectEditorSceneMetadata?: PlayCanvasEditorSceneMetadataProjector
): Router {
    const router = Router()

    const { read, write } = getRateLimiters()

    // Streamed editor artifact responses must not run inside the request-scoped
    // RLS transaction, which commits only after buffered API responses complete.
    router.use('/', createPackageArtifactRoutes(ensureAuthWithoutRls, getDbExecutor, read))

    // PlayCanvas Editor compatibility routes accept short-lived signed headers
    // before the domain routers with catch-all session middleware.
    router.use(
        '/',
        createPlayCanvasProjectsRoutes(
            ensureAuth,
            getDbExecutor,
            read,
            write,
            csrfProtection,
            normalizeRuntimeManifestMetadata,
            projectEditorSceneMetadata
        )
    )

    // Core metahubs CRUD
    router.use('/', createMetahubsRoutes(ensureAuth, getDbExecutor, read, write, csrfProtection, normalizeRuntimeManifestMetadata))

    // Exact publication fork compare/update contract
    router.use('/', createMetahubPublicationForkRoutes(ensureAuth, getDbExecutor, write, csrfProtection, normalizeRuntimeManifestMetadata))

    // Branches (metahub design-time branches)
    router.use('/', createBranchesRoutes(ensureAuth, getDbExecutor, read, write))

    // Publications (Information Bases)
    router.use('/', createPublicationsRoutes(ensureAuth, getDbExecutor, read, write, csrfProtection, normalizeRuntimeManifestMetadata))

    // Metahub migration history and controlled apply/dry-run endpoints
    router.use('/', createMetahubMigrationsRoutes(ensureAuth, getDbExecutor, read, write))

    // Application migrations - runtime schema migration history and rollback
    router.use('/', createApplicationMigrationsRoutes(ensureAuth, getDbExecutor, read, write))

    // Entity-owned metadata routes
    router.use('/', createEntityComponentRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createEntityFixedValueRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createEntityRecordRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createLayoutsRoutes(ensureAuth, getDbExecutor, read, write))
    if (isThemePresetsEnabled()) {
        router.use('/', createThemePresetsRoutes(ensureAuth, getDbExecutor, read, write))
    }
    router.use('/', createPackagesRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createModulesRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createSharedEntityOverridesRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createEntityTypesRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createEntityInstancesRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createActionsRoutes(ensureAuth, getDbExecutor, read, write))
    router.use('/', createEventBindingsRoutes(ensureAuth, getDbExecutor, read, write))

    // Settings (metahub-level configuration)
    router.use('/', createSettingsRoutes(ensureAuth, getDbExecutor, read, write))

    // Templates object (read-only)
    router.use('/', createTemplatesRoutes(ensureAuth, getDbExecutor, read))

    const domainErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
        if (!isMetahubDomainError(err)) {
            next(err)
            return
        }

        if (res.headersSent) {
            next(err)
            return
        }

        res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
            ...(err.details ?? {})
        })
    }
    router.use(domainErrorHandler)

    return router
}

/**
 * Create public API routes for accessing published Metahubs
 * These routes do NOT require authentication
 */
export function createPublicMetahubsServiceRoutes(getDbExecutor: () => DbExecutor): Router {
    const { read } = getRateLimiters()
    const router = Router()
    router.use('/', createPublicMetahubsRoutes(getDbExecutor, read))

    const domainErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
        if (!isMetahubDomainError(err)) {
            next(err)
            return
        }

        if (res.headersSent) {
            next(err)
            return
        }

        res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
            ...(err.details ?? {})
        })
    }
    router.use(domainErrorHandler)

    return router
}

export { createMetahubsRoutes } from './metahubs/routes/metahubsRoutes'
export { createBranchesRoutes } from './branches/routes/branchesRoutes'
export { createEntityComponentRoutes } from './entities/metadata/component/routes'
export { createEntityFixedValueRoutes } from './entities/metadata/fixedValue/routes'
export { createEntityRecordRoutes } from './entities/metadata/record/routes'
export { createLayoutsRoutes } from './layouts/routes/layoutsRoutes'
export { createModulesRoutes } from './modules/routes/modulesRoutes'
export { createPackagesRoutes } from './packages/routes/packagesRoutes'
export { createSharedEntityOverridesRoutes } from './shared/routes/sharedEntityOverridesRoutes'
export { createEntityTypesRoutes } from './entities/routes/entityTypesRoutes'
export { createEntityInstancesRoutes } from './entities/routes/entityInstancesRoutes'
export { createActionsRoutes } from './entities/routes/actionsRoutes'
export { createEventBindingsRoutes } from './entities/routes/eventBindingsRoutes'
export { createTemplatesRoutes } from './templates/routes/templatesRoutes'
export { createPublicMetahubsRoutes } from './metahubs/routes/publicMetahubsRoutes'
export { createMetahubMigrationsRoutes } from './metahubs/routes/metahubMigrationsRoutes'
export { createPublicationsRoutes } from './publications/routes/publicationsRoutes'
export { createApplicationMigrationsRoutes } from './applications/routes/applicationMigrationsRoutes'
export { createSettingsRoutes } from './settings/routes/settingsRoutes'
export * from './shared/guards'
