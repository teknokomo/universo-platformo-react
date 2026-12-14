import { Router, type RequestHandler } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbExecutor } from '../../../utils'
import { asyncHandler } from '../../shared'
import type { PlayCanvasRuntimeManifestMetadataNormalizer } from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import { createMetahubPublicationForkController } from '../controllers/metahubPublicationForkController'

export function createMetahubPublicationForkRoutes(
    ensureAuth: RequestHandler,
    getDbExecutor: () => DbExecutor,
    writeLimiter: RateLimitRequestHandler,
    csrfProtection: RequestHandler,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Router {
    const router = Router({ mergeParams: true })
    router.use(ensureAuth)

    const controller = createMetahubPublicationForkController(getDbExecutor, normalizeRuntimeManifestMetadata)
    router.post('/metahub/:metahubId/fork/preview-update', writeLimiter, asyncHandler(controller.previewUpdate))
    router.post('/metahub/:metahubId/fork/apply-update', writeLimiter, csrfProtection, asyncHandler(controller.applyUpdate))

    return router
}
