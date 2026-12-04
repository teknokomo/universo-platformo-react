import type { Request } from 'express'
import { isRouteScopedJsonBodyRequest } from '@universo-react/metahubs-backend/route-scoped-json-body-parsers'

/**
 * Defer only exact, registered API v1 write routes to their bounded route-local
 * parser. Use originalUrl because this policy runs both before and inside the
 * mounted /api/v1 router.
 */
export const shouldDeferApiRouteBodyParsing = (request: Request): boolean =>
    isRouteScopedJsonBodyRequest(request.method, request.originalUrl)
