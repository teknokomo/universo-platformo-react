import { APPLICATION_ALIAS_PATTERN, GLOBAL_SHORT_LINK_SLUG_PATTERN } from '@universo-react/types'

/**
 * Universo Platformo | Public Routes Constants
 *
 * Centralized definitions for public routes used across backend and frontend.
 * This module provides the single source of truth for:
 * - Backend API endpoints that don't require JWT authentication
 * - Frontend UI routes where 401 should not trigger redirect to /auth
 */

/**
 * Backend API endpoints that don't require JWT authentication.
 * Used by universo-core-backend authentication middleware.
 *
 * These endpoints are accessible without a valid JWT token.
 * Add new public API endpoints here when needed.
 */
export const API_WHITELIST_URLS = [
    '/api/v1/verify/unik/',
    '/public/canvases',
    '/api/v1/bots/',
    '/api/v1/bots/config/',
    '/api/v1/bots/render/',
    '/api/v1/prediction/',
    '/api/v1/vector/upsert/',
    '/api/v1/node-icon/',
    '/api/v1/components-credentials-icon/',
    '/api/v1/canvas-streaming',
    '/api/v1/openai-assistants-file/download',
    '/api/v1/feedback',
    '/api/v1/leads',
    '/api/v1/get-upload-file',
    '/api/v1/ip',
    '/api/v1/ping',
    '/api/v1/version',
    '/api/v1/attachments',
    '/api/v1/metrics',
    '/api/v1/nvidia-nim',
    // Public publication endpoints (accessible without authentication)
    '/api/v1/publish/arjs/public/',
    '/api/v1/publish/public/',
    '/api/v1/publish/canvas/public/',
    '/api/v1/publish/captcha/config',
    '/api/v1/publish/render/'
] as const

const globalShortLinkSlugRoutePattern = GLOBAL_SHORT_LINK_SLUG_PATTERN.source
    .replace(/^\^/, '')
    .replace(/\$$/, '')
    .replace(/\[a-z/g, '[A-Za-z')
const publicApplicationIdPathSegment = '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const publicApplicationAliasPathSegment = APPLICATION_ALIAS_PATTERN.source.replace(/^\^/, '').replace(/\$$/, '')
const publicApplicationRefPathSegment = `(?:${publicApplicationIdPathSegment}|${publicApplicationAliasPathSegment})`
const publicRuntimeRecordIdPathSegment = publicApplicationIdPathSegment
const publicAccessLinkSlugPathSegment = '[A-Za-z0-9][A-Za-z0-9_-]{0,254}'
const publicApplicationRuntimePaths = [
    `links/${publicAccessLinkSlugPathSegment}`,
    'guest-session',
    'runtime',
    'runtime/attempts/start',
    `runtime/attempts/${publicRuntimeRecordIdPathSegment}`,
    `runtime/attempts/${publicRuntimeRecordIdPathSegment}/continue`,
    `runtime/attempts/${publicRuntimeRecordIdPathSegment}/answers`,
    `runtime/attempts/${publicRuntimeRecordIdPathSegment}/finalize`,
    'runtime/guest-progress',
    'runtime/modules',
    `runtime/modules/${publicRuntimeRecordIdPathSegment}/client`
] as const
const publicApplicationRuntimePathPatterns = publicApplicationRuntimePaths.map(
    (routePath) => new RegExp(`^/api/v1/public/a/${publicApplicationIdPathSegment}/${routePath}$`)
)
const publicMetahubSlugPathSegment = '[a-z0-9-]{1,100}'
const publicMetahubRoutePaths = [
    '',
    '/tree-entities',
    '/tree-entity/[^/]+',
    '/tree-entity/[^/]+/objects',
    '/tree-entity/[^/]+/object/[^/]+',
    '/tree-entity/[^/]+/object/[^/]+/components',
    '/tree-entity/[^/]+/object/[^/]+/records',
    '/tree-entity/[^/]+/object/[^/]+/record/[^/]+'
] as const
const publicGetApiWhitelistPathPatterns = [
    /^\/api\/v1\/locales\/(?:content|ui)\/?$/,
    ...publicMetahubRoutePaths.map((routePath) => new RegExp(`^/api/v1/public/metahub/${publicMetahubSlugPathSegment}${routePath}/?$`))
] as const

/**
 * Backend API path patterns that don't require JWT authentication.
 * Use only for public routes with dynamic path segments and route-local
 * validation, such as short-lived signed asset URLs.
 */
export const API_WHITELIST_PATH_PATTERNS = [
    /^\/api\/v1\/metahub\/[^/]+\/packages\/[^/]+\/editor-artifact-token\/[^/]+\//,
    /^\/api\/v1\/public\/applications\/[^/]+\/runtime$/,
    /^\/api\/v1\/public\/applications\/[^/]+\/runtime\/widgets\/[^/]+\/interpretation-network$/,
    new RegExp(`^/api/v1/public/applications/${publicApplicationRefPathSegment}/attribution/[A-Za-z0-9_-]{22}$`),
    new RegExp(`^/api/v1/public/l/${globalShortLinkSlugRoutePattern}$`),
    ...publicGetApiWhitelistPathPatterns,
    ...publicApplicationRuntimePathPatterns
] as const

/**
 * Frontend UI routes where 401 response should NOT trigger redirect to /auth.
 * These are pages accessible to guests (non-authenticated users).
 *
 * Routes are matched with startsWith, except '/' which requires exact match.
 */
export const PUBLIC_UI_ROUTES = [
    '/', // Landing page - exact match only
    '/auth', // Auth page itself - prevents infinite redirect loop
    '/terms', // Terms of Service (public legal page)
    '/privacy', // Privacy Policy (public legal page)
    '/p/', // Public publish pages
    '/b/', // Public bot pages
    '/chatbot/', // Chatbot embeds
    '/bots/', // Bot public views
    '/execution/', // Execution views
    '/public-executions/' // Public execution results
] as const

/**
 * Check if a pathname matches any public UI route.
 * Used by API clients to determine if 401 should trigger auth redirect.
 *
 * `/a/:applicationRef/*` is intentionally NOT public here. The same URL first
 * runs the anonymous public probe (a credentials-omitting `fetch` that never
 * flows through the axios interceptor) and then falls back to the
 * authenticated guard/runtime path for signed-in members. Suppressing the 401
 * redirect for that prefix would hide an expired session behind broken
 * runtime screens instead of asking the member to sign in again.
 *
 * @param pathname - Current window.location.pathname
 * @returns true if the route is public (no auth redirect needed)
 *
 * @example
 * ```typescript
 * if (isPublicRoute(window.location.pathname)) {
 *   // Don't redirect to /auth on 401
 * }
 * ```
 */
export function isPublicRoute(pathname: string): boolean {
    return PUBLIC_UI_ROUTES.some((route) => {
        // Exact match for root
        if (route === '/') return pathname === '/'
        // Exact match for /auth (not /authentication or other similar paths)
        if (route === '/auth') return pathname === '/auth' || pathname.startsWith('/auth/')
        // Prefix match for other routes
        return pathname.startsWith(route)
    })
}

/**
 * Check if an API request is whitelisted (doesn't require authentication).
 * Public locale and metahub content patterns require an explicit GET method.
 *
 * @param path - Request path (e.g., '/api/v1/ping')
 * @param method - HTTP method for method-restricted public routes
 * @returns true if the path is whitelisted
 */
export function isWhitelistedApiPath(path: string, method?: string): boolean {
    const pathname = path.split('?')[0]
    if (publicGetApiWhitelistPathPatterns.some((pattern) => pattern.test(pathname))) {
        return method?.toUpperCase() === 'GET'
    }
    return API_WHITELIST_URLS.some((url) => path.startsWith(url)) || API_WHITELIST_PATH_PATTERNS.some((pattern) => pattern.test(path))
}

const playCanvasEditorCompatibilityPathPattern =
    /^\/api\/v1\/metahub\/[^/]+\/playcanvas\/editor-compatible\/projects\/[^/]+\/(?:[^/]+)(?:\/[^/]+)*\/?$/

/** Exact route-family match; authentication remains the compatibility route guard's responsibility. */
export function isPlayCanvasEditorCompatibilityApiPath(path: string): boolean {
    const pathname = path.split('?')[0]
    if (!playCanvasEditorCompatibilityPathPattern.test(pathname)) return false
    return !pathname.split('/').some((segment) => segment === '.' || segment === '..' || segment.includes('\\'))
}

// Type exports for consumers
export type ApiWhitelistUrl = (typeof API_WHITELIST_URLS)[number]
export type ApiWhitelistPathPattern = (typeof API_WHITELIST_PATH_PATTERNS)[number]
export type PublicUiRoute = (typeof PUBLIC_UI_ROUTES)[number]
