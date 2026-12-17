import { Router, type Request, type RequestHandler } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbExecutor } from '@universo-react/utils'
import { createRingoController } from '../controllers/ringoController'
import { asyncHandler } from '../shared/asyncHandler'

type RequestExecutorFactory = (req: Request) => DbExecutor

export function createRingoRoutes(
    ensureAuth: RequestHandler,
    readLimiter: RateLimitRequestHandler,
    writeLimiter: RateLimitRequestHandler,
    getRequestDbExecutor: RequestExecutorFactory
): Router {
    const router = Router({ mergeParams: true })
    router.use(ensureAuth)

    const ringo = createRingoController(getRequestDbExecutor)

    router.get('/applications/:applicationId/ringo/policy', readLimiter, asyncHandler(ringo.getProviderPolicy))
    router.patch('/applications/:applicationId/ringo/policy', writeLimiter, asyncHandler(ringo.updateProviderPolicy))
    router.get('/applications/:applicationId/ringo/providers', readLimiter, asyncHandler(ringo.listProviders))
    router.get('/applications/:applicationId/ringo/available-providers', readLimiter, asyncHandler(ringo.listAvailableProviders))
    router.post('/applications/:applicationId/ringo/providers', writeLimiter, asyncHandler(ringo.activateProvider))
    router.delete('/applications/:applicationId/ringo/providers/:providerApplicationId', writeLimiter, asyncHandler(ringo.revokeProvider))
    router.get('/applications/:applicationId/ringo/conversations', readLimiter, asyncHandler(ringo.listConversations))
    router.post(
        '/applications/:applicationId/ringo/providers/:providerApplicationId/conversations',
        writeLimiter,
        asyncHandler(ringo.createConversation)
    )
    router.get(
        '/applications/:applicationId/ringo/conversations/:conversationId/participants',
        readLimiter,
        asyncHandler(ringo.listParticipants)
    )
    router.get(
        '/applications/:applicationId/ringo/conversations/:conversationId/eligible-participants',
        readLimiter,
        asyncHandler(ringo.listEligibleParticipants)
    )
    router.put(
        '/applications/:applicationId/ringo/conversations/:conversationId/participants/:participantUserId',
        writeLimiter,
        asyncHandler(ringo.addParticipant)
    )
    router.delete(
        '/applications/:applicationId/ringo/conversations/:conversationId/participants/:participantUserId',
        writeLimiter,
        asyncHandler(ringo.revokeParticipant)
    )
    router.get('/applications/:applicationId/ringo/conversations/:conversationId/messages', readLimiter, asyncHandler(ringo.listMessages))
    router.get(
        '/applications/:applicationId/ringo/conversations/:conversationId/attachments/:attachmentId',
        readLimiter,
        asyncHandler(ringo.downloadAttachment)
    )
    router.post(
        '/applications/:applicationId/ringo/conversations/:conversationId/read',
        writeLimiter,
        asyncHandler(ringo.markConversationRead)
    )
    router.post('/applications/:applicationId/ringo/conversations/:conversationId/messages', writeLimiter, asyncHandler(ringo.sendMessage))

    return router
}
