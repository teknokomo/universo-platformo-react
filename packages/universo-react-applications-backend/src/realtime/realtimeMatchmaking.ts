import type { NextFunction, Request, RequestHandler, Response } from 'express'
import type { IncomingMessage } from 'http'
import { matchMaker } from '@universo-react/colyseus-server'
import type { ProductRuntimeAdapterRegistry } from './productRuntimeAdapterRegistry'
import { isRealtimeMatchmakeMethodAllowed } from './realtimeAccess'
import { authorizeAndBuildRoomOptions } from './realtimeRoomOptions'

export const MAX_MATCHMAKE_BODY_BYTES = 64 * 1024

export const isRealtimeMatchmakingRequestPath = (candidatePath: string): boolean => {
    const pathname = candidatePath.split('?', 1)[0] ?? ''
    return pathname.startsWith(`/${matchMaker.controller.matchmakeRoute}/`)
}

const hasExplicitBearerToken = (authorization: string | undefined): boolean =>
    typeof authorization === 'string' && /^Bearer\s+\S+$/i.test(authorization)

export const isRealtimeMatchmakingBearerRequest = (req: Pick<Request, 'method' | 'path' | 'headers'>): boolean =>
    req.method === 'POST' && isRealtimeMatchmakingRequestPath(req.path) && hasExplicitBearerToken(req.headers.authorization)

const isMatchmakingOriginAllowed = (req: Request, isOriginAllowed: (request: IncomingMessage) => boolean): boolean => {
    if (typeof req.headers.origin === 'string') {
        try {
            return isOriginAllowed(req)
        } catch {
            return false
        }
    }

    // Origin-less member clients may authenticate with an explicit bearer token.
    // Public matchmaking requires an Origin in authorizeAndBuildRoomOptions.
    return req.method === 'POST' && hasExplicitBearerToken(req.headers.authorization)
}

export const createSharedServerMatchmakingOriginMiddleware =
    (isOriginAllowed: (request: IncomingMessage) => boolean = () => false): RequestHandler =>
    (req, res, next) => {
        if (!isRealtimeMatchmakingRequestPath(req.path) || !['OPTIONS', 'POST'].includes(req.method)) {
            next()
            return
        }

        if (!isMatchmakingOriginAllowed(req, isOriginAllowed)) {
            res.status(403).json({ error: 'Forbidden' })
            return
        }

        next()
    }

export const createSharedServerMatchmakingMiddleware =
    (productAdapterRegistry?: ProductRuntimeAdapterRegistry, isOriginAllowed: (request: IncomingMessage) => boolean = () => false) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!isRealtimeMatchmakingRequestPath(req.path)) {
            next()
            return
        }

        if (req.method !== 'OPTIONS' && req.method !== 'POST') {
            next()
            return
        }

        if (!isMatchmakingOriginAllowed(req, isOriginAllowed)) {
            res.status(403).json({ error: 'Forbidden' })
            return
        }

        if (req.method === 'OPTIONS') {
            res.status(204).end()
            return
        }

        const match = req.path.match(/^\/matchmake\/(\w+)\/(.+)/)
        if (!match) {
            next()
            return
        }

        const [, method, roomName] = match
        try {
            if (!isRealtimeMatchmakeMethodAllowed(method)) {
                res.status(403).json({ error: 'Forbidden' })
                return
            }

            const headers = new Headers(req.headers as Record<string, string>)
            const requestBody = req.body
            if (requestBody === undefined) {
                throw Object.assign(new Error('Matchmaking request body is unavailable'), { statusCode: 400 })
            }
            if (Buffer.byteLength(JSON.stringify(requestBody)) > MAX_MATCHMAKE_BODY_BYTES) {
                throw Object.assign(new Error('Request body is too large'), { statusCode: 413 })
            }
            const roomOptions = await authorizeAndBuildRoomOptions(
                headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null,
                requestBody,
                req,
                productAdapterRegistry
            )
            const response = await matchMaker.controller.invokeMethod(method, roomName, roomOptions, {
                token: headers.get('authorization')?.replace(/^Bearer\s+/i, ''),
                headers,
                ip: req.ip ?? req.socket.remoteAddress ?? '',
                req
            })

            res.type('application/json').send(JSON.stringify(response))
        } catch (cause) {
            const error = cause as { code?: number; statusCode?: number; status?: number }
            const status = error.statusCode ?? error.status ?? (error.code && error.code >= 400 ? error.code : 500)
            res.status(status).json({
                error: status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Matchmaking request failed'
            })
        }
    }
