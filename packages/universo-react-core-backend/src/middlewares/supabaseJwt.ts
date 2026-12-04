import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { verifySupabaseJwt, type VerifiedSupabaseJwtClaims } from '@universo-react/auth-backend'
import { isWhitelistedApiPath } from '@universo-react/utils'
import logger from '../utils/logger'
import { isEditorCompatibilityTokenRequest } from './editorCompatibilityAuth'

interface SessionTokens {
    access?: string
}

type SessionWithTokens = Request['session'] & {
    tokens?: SessionTokens
}

type VerifiedJwtClaims = VerifiedSupabaseJwtClaims & {
    user_id?: string
    uid?: string
}

type AuthenticatedRequest = Request & {
    user?: VerifiedJwtClaims & { id?: string }
}

type JwtVerifier = typeof verifySupabaseJwt

export const createSupabaseJwtMiddleware =
    (verifyToken: JwtVerifier = verifySupabaseJwt): RequestHandler =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        // Mounted below `/api/v1`; Express strips the mount prefix from
        // `req.path`. Whitelists and compatibility route patterns are written
        // against the full request target, so use the original URL.
        const requestPath = (req.originalUrl || `${req.baseUrl || ''}${req.path}`).split('?')[0]
        if (!/\/api\/v1\//i.test(requestPath)) {
            next()
            return
        }
        if (isWhitelistedApiPath(requestPath, req.method)) {
            next()
            return
        }
        if (isEditorCompatibilityTokenRequest(req)) {
            next()
            return
        }

        const sessionTokens = (req.session as SessionWithTokens | undefined)?.tokens
        const sessionAccessToken = sessionTokens?.access ?? null
        const hasSession = Boolean(req.isAuthenticated?.() && sessionAccessToken)
        if (hasSession) req.headers.authorization = `Bearer ${sessionAccessToken}`

        const headerValue = req.headers.authorization || req.headers.Authorization
        const hasBearerToken = typeof headerValue === 'string' && headerValue.startsWith('Bearer ')
        const bearerToken = hasBearerToken ? headerValue.substring(7) : null
        const tokenToVerify = bearerToken ?? (hasSession ? sessionAccessToken : null)
        if (!tokenToVerify) {
            res.status(401).json({ error: 'Unauthorized Access: Missing token' })
            return
        }

        try {
            const { payload } = await verifyToken(tokenToVerify)
            const decoded = payload as VerifiedJwtClaims
            const supabaseUserId = decoded.sub || decoded.user_id || decoded.uid || null
            const authenticatedRequest = req as AuthenticatedRequest
            authenticatedRequest.user = supabaseUserId ? { id: supabaseUserId, ...decoded } : decoded
            next()
        } catch (error) {
            logger.warn('[auth] JWT verification error', error as Error)
            if (error instanceof Error && error.message.startsWith('Auth configuration error:')) {
                res.status(500).json({ error: 'Server auth configuration error' })
                return
            }
            res.status(401).json({ error: 'Unauthorized Access: Invalid or expired token' })
        }
    }
