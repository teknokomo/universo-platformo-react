import { Router, type RequestHandler } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbExecutor } from '../../../utils'
import { asyncHandler } from '../../shared'
import { createMetahubsController } from '../controllers/metahubsController'
import { createMetahubSourceDependenciesController } from '../controllers/metahubSourceDependenciesController'
import type { PlayCanvasRuntimeManifestMetadataNormalizer } from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import { createSnapshotImportJsonBodyParser } from '../../shared/routeScopedJsonBodyParsers'

export function createMetahubsRoutes(
    ensureAuth: RequestHandler,
    getDbExecutor: () => DbExecutor,
    readLimiter: RateLimitRequestHandler,
    writeLimiter: RateLimitRequestHandler,
    csrfProtection: RequestHandler,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
): Router {
    const router = Router({ mergeParams: true })
    router.use(ensureAuth)

    const ctrl = createMetahubsController(getDbExecutor, normalizeRuntimeManifestMetadata)
    const sourceDependencies = createMetahubSourceDependenciesController(getDbExecutor)
    const snapshotImportBodyParser = createSnapshotImportJsonBodyParser()

    // Codename defaults (no metahub membership needed)
    router.get('/metahubs/codename-defaults', readLimiter, asyncHandler(ctrl.codenameDefaults))

    // List metahubs
    router.get('/metahubs', readLimiter, asyncHandler(ctrl.list))

    // Get metahub by ID
    router.get('/metahub/:metahubId', readLimiter, asyncHandler(ctrl.getById))

    // Board summary
    router.get('/metahub/:metahubId/board/summary', readLimiter, asyncHandler(ctrl.boardSummary))

    // Published metahub composition dependencies
    router.get('/metahub/:metahubId/sources', readLimiter, asyncHandler(sourceDependencies.list))
    router.post('/metahub/:metahubId/sources', writeLimiter, asyncHandler(sourceDependencies.add))
    router.post('/metahub/:metahubId/sources/:dependencyId/preview-update', writeLimiter, asyncHandler(sourceDependencies.previewUpdate))
    router.patch('/metahub/:metahubId/sources/:dependencyId', writeLimiter, asyncHandler(sourceDependencies.update))
    router.delete('/metahub/:metahubId/sources/:dependencyId', writeLimiter, asyncHandler(sourceDependencies.remove))

    // Create metahub
    router.post('/metahubs', writeLimiter, asyncHandler(ctrl.create))

    // Import metahub from snapshot
    router.post('/metahubs/import', writeLimiter, snapshotImportBodyParser, csrfProtection, asyncHandler(ctrl.importFromSnapshot))

    // Copy metahub
    router.post('/metahub/:metahubId/copy', writeLimiter, asyncHandler(ctrl.copy))

    // Update metahub
    router.put('/metahub/:metahubId', writeLimiter, asyncHandler(ctrl.update))

    // Delete metahub
    router.delete('/metahub/:metahubId', writeLimiter, asyncHandler(ctrl.remove))

    // Export metahub snapshot
    router.get('/metahub/:metahubId/export', readLimiter, asyncHandler(ctrl.exportMetahub))

    // List members
    router.get('/metahub/:metahubId/members', readLimiter, asyncHandler(ctrl.listMembers))

    // Add member
    router.post('/metahub/:metahubId/members', writeLimiter, asyncHandler(ctrl.addMember))

    // Update member
    router.patch('/metahub/:metahubId/member/:memberId', writeLimiter, asyncHandler(ctrl.updateMember))

    // Remove member
    router.delete('/metahub/:metahubId/member/:memberId', writeLimiter, asyncHandler(ctrl.removeMember))

    return router
}
