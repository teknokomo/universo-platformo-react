import crypto from 'crypto'
import express from 'express'
import { Request, Response, NextFunction, type RequestHandler } from 'express'
import path from 'path'
import cors from 'cors'
import http from 'http'
import session from 'express-session'
import { createCsrfProtection } from './middlewares/csrf'
import rateLimit from 'express-rate-limit'
const cookieParser = require('cookie-parser')
const globalAgent = require('global-agent') as { bootstrap: () => boolean }
import { getNodeModulesPackagePath } from './utils'
import logger, { expressRequestLogger } from './utils/logger'
import { sanitizeMiddleware, getCorsOptions, getAllowedIframeOrigins, allowPrivateNetworkAccess } from './utils/XSS'
import apiV1Router, {
    configureApiRouteCsrfProtection,
    configureApiRouteRuntimeManifestMetadataNormalizer,
    shouldDeferApiRouteBodyParsing
} from './routes'
import { passport, createAuthRouter, assertSupabaseJwtVerificationConfig } from '@universo-react/auth-backend'
import { createGlobalAccessService } from '@universo-react/admin-backend'
import {
    attachMetahubPlayCanvasEditorFullBootRuntime,
    initializeRateLimiters as initializeMetahubsRateLimiters,
    playCanvasEditorCompatibilityTokenService,
    seedTemplates
} from '@universo-react/metahubs-backend'
import { isPlayCanvasEditorFullBootUpgradeRequest } from '@universo-react/playcanvas-editor-backend'
import { getKnex, destroyKnex, checkDatabaseHealth, registerGracefulShutdown, getPoolExecutor } from '@universo-react/database'
import {
    attachApplicationsRealtimeRuntime,
    MAX_MATCHMAKE_BODY_BYTES,
    isRealtimeMatchmakingBearerRequest,
    isRealtimeMatchmakingRequestPath,
    loadProductRuntimeAdapter,
    ProductRuntimeAdapterRegistry,
    readProductRuntimeAdapterEnvironment,
    initializeRateLimiters as initializeApplicationsRateLimiters,
    startEconomyIdempotencyCleanup,
    startGuestSessionIdempotencyCleanup,
    startRingoMessageRetentionCleanup,
    startRuntimeCommandOutboxMaintenance,
    type EconomyIdempotencyCleanupHandle,
    type GuestSessionIdempotencyCleanupHandle,
    type RingoMessageRetentionCleanupHandle,
    type RuntimeCommandOutboxMaintenanceHandle
} from '@universo-react/applications-backend'
import { assertIsolatedVmRuntimeAvailable } from '@universo-react/modules-engine'
import {
    ensureRegisteredSystemAppSchemaGenerationPlans,
    bootstrapRegisteredSystemAppStructureMetadata,
    inspectLegacyFixedSchemaTables,
    inspectRegisteredSystemAppStructureMetadata,
    runRegisteredPlatformPostSchemaMigrations,
    runRegisteredPlatformPreludeMigrations,
    syncRegisteredPlatformDefinitionsToObject,
    validateRegisteredPlatformMigrations,
    validateRegisteredSystemAppDefinitions,
    validateRegisteredSystemAppSchemaGenerationPlans,
    validateRegisteredSystemAppCompiledDefinitions
} from '@universo-react/migrations-platform'
import { initializeRateLimiters as initializeStartRateLimiters } from '@universo-react/start-backend'
import errorHandlerMiddleware from './middlewares/errors'
import { installRequestBodyParsers } from './middlewares/bodyParser'
import { isGlobalMigrationObjectEnabled, parsePositiveInt, resolveRateLimitKey } from '@universo-react/utils'
import { createSupabaseJwtMiddleware } from './middlewares/supabaseJwt'
import { bootstrapStartupSuperuser } from './bootstrap/bootstrapSuperuser'
import { executeStartupFullReset } from './bootstrap/startupReset'
import { createSupabaseAdminClient } from './utils/supabaseAdmin'
import { syncProductRuntimePackageTrust } from './bootstrap/syncProductRuntimePackageTrust'

globalAgent.bootstrap()

const parseSameSite = (value?: string): boolean | 'lax' | 'strict' | 'none' => {
    if (!value) return 'lax'
    const normalized = value.toLowerCase()
    if (['lax', 'strict', 'none'].includes(normalized)) return normalized as 'lax' | 'strict' | 'none'
    if (['true', 'false'].includes(normalized)) return normalized === 'true'
    return 'lax'
}

const PLAYCANVAS_EDITOR_HOST_ROUTE_PATTERN = /^\/metahub\/[^/]+\/resources\/packages\/[^/]+\/editor(?:\/fullscreen)?(?:\/)?$/

const parseCspFrameOrigin = (value: string): string | null => {
    const normalized = value.trim()
    if (!normalized) return null
    if (normalized === "'self'" || normalized === 'self') return "'self'"
    if (normalized === "'none'" || normalized === 'none') return "'none'"

    try {
        const parsed = new URL(normalized)
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
            return null
        }
        return parsed.origin
    } catch {
        return null
    }
}

const parseHttpOrigin = (value: string | undefined): string | null => {
    if (!value) return null
    const parsed = parseCspFrameOrigin(value)
    return parsed && parsed !== "'self'" && parsed !== "'none'" ? parsed : null
}

const splitConfiguredHttpOrigins = (value: string | undefined): string[] =>
    (value ?? '')
        .split(',')
        .map((origin) => parseHttpOrigin(origin.trim()))
        .filter((origin): origin is string => Boolean(origin))

const hasWildcardOrigin = (value: string | undefined): boolean => (value ?? '').split(',').some((origin) => origin.trim() === '*')

export const isApplicationRealtimeUpgradeOriginAllowed = (request: http.IncomingMessage): boolean => {
    const rawRequestOrigin = request.headers.origin
    if (typeof rawRequestOrigin !== 'string') return false
    const requestOrigin = parseHttpOrigin(rawRequestOrigin)
    if (!requestOrigin || requestOrigin !== rawRequestOrigin.trim()) return false

    const explicitRealtimeOrigins = process.env.APPLICATION_REALTIME_WS_ORIGINS
    if (!explicitRealtimeOrigins || hasWildcardOrigin(explicitRealtimeOrigins)) return false
    return new Set(splitConfiguredHttpOrigins(explicitRealtimeOrigins)).has(requestOrigin)
}

const resolvePlayCanvasEditorFrameSources = (): string[] => {
    const sources = new Set<string>(["'self'"])
    for (const rawOrigin of (process.env.PLAYCANVAS_EDITOR_DEVELOPMENT_URLS ?? '').split(',')) {
        const source = parseCspFrameOrigin(rawOrigin)
        if (source && source !== "'none'") {
            sources.add(source)
        }
    }
    return [...sources]
}

const resolvePlayCanvasEditorLoopbackSiblingOrigin = (origin: string): string | null => {
    try {
        const parsed = new URL(origin)
        if (parsed.hostname === '127.0.0.1') {
            parsed.hostname = 'localhost'
            return parsed.origin
        }
        if (parsed.hostname === 'localhost') {
            parsed.hostname = '127.0.0.1'
            return parsed.origin
        }
        return null
    } catch {
        return null
    }
}

export const resolvePlayCanvasEditorRequestOrigin = (req: Request): string | null => {
    const trustProxyHeaders = process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS === 'true'
    const forwardedHost = trustProxyHeaders ? req.get('x-forwarded-host')?.split(',')[0]?.trim() : undefined
    const host = forwardedHost || req.get('host')
    if (!host) return null
    const forwardedProto = trustProxyHeaders ? req.get('x-forwarded-proto')?.split(',')[0]?.trim() : undefined
    const protocol = forwardedProto || req.protocol || 'http'
    return parseCspFrameOrigin(`${protocol}://${host}`)
}

const resolvePlayCanvasEditorArtifactFrameOrigin = (requestOrigin?: string | null): string | null => {
    const configuredOrigin = parseCspFrameOrigin(process.env.PLAYCANVAS_EDITOR_ARTIFACT_PUBLIC_ORIGIN ?? '')
    if (configuredOrigin && configuredOrigin !== "'self'" && configuredOrigin !== "'none'") {
        return configuredOrigin
    }
    if (!requestOrigin || requestOrigin === "'self'" || requestOrigin === "'none'") {
        return null
    }
    return resolvePlayCanvasEditorLoopbackSiblingOrigin(requestOrigin)
}

export const buildPlayCanvasEditorHostCsp = (frameAncestors: string, requestOrigin?: string | null): string => {
    const frameSources = new Set(resolvePlayCanvasEditorFrameSources())
    const artifactOrigin = resolvePlayCanvasEditorArtifactFrameOrigin(requestOrigin)
    if (artifactOrigin) {
        frameSources.add(artifactOrigin)
    }
    const serializedFrameSources = [...frameSources].join(' ')
    const directives = [`frame-src ${serializedFrameSources}`, `child-src ${serializedFrameSources}`]
    if (frameAncestors !== '*') {
        directives.push(`frame-ancestors ${frameAncestors}`)
    }
    return directives.join('; ')
}

export const isPlayCanvasEditorHostRoute = (req: Request): boolean => {
    const routePath = req.path || req.url.split('?')[0] || ''
    return PLAYCANVAS_EDITOR_HOST_ROUTE_PATTERN.test(routePath)
}

/**
 * Return true when an unhandled request is a browser document navigation.
 *
 * Static assets must never be answered with the SPA shell: a stale manifest
 * can otherwise turn a missing JavaScript or CSS file into a successful
 * `text/html` response (or a transient 500 while a build is being replaced),
 * leaving the browser with a blank page and an opaque module error.
 */
export const isUiDocumentRequest = (req: Pick<Request, 'method' | 'path' | 'headers'>): boolean => {
    const method = req.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return false
    if (path.extname(req.path) !== '') return false

    const acceptHeader = req.headers.accept
    if (typeof acceptHeader !== 'string') return acceptHeader === undefined

    return acceptHeader.split(',').some((entry) => {
        const [mediaType, ...parameters] = entry.trim().toLowerCase().split(';')
        if (mediaType !== 'text/html') return false

        const qualityParameter = parameters.find((parameter) => parameter.trim().startsWith('q='))
        if (!qualityParameter) return true

        const quality = Number(qualityParameter.trim().slice(2))
        return Number.isFinite(quality) && quality > 0
    })
}

/** Register the production UI files and a strict SPA document fallback. */
export const configureUiStaticFiles = (app: express.Application, uiBuildPath: string, uiHtmlPath: string): void => {
    app.use(
        '/',
        express.static(uiBuildPath, {
            setHeaders: (res, filePath) => {
                if (path.basename(filePath) === 'index.html') {
                    res.setHeader('Cache-Control', 'no-store')
                }
            }
        })
    )

    app.use((req: Request, res: Response, next: NextFunction) => {
        if (!isUiDocumentRequest(req)) {
            res.status(404).end()
            return
        }

        res.setHeader('Cache-Control', 'no-store')
        res.sendFile(uiHtmlPath, (error) => {
            if (error) next(error)
        })
    })
}

export class App {
    app: express.Application
    realtimeMatchmakeMiddleware?: RequestHandler
    realtimeMatchmakeOriginMiddleware?: RequestHandler
    private guestSessionIdempotencyCleanup?: GuestSessionIdempotencyCleanupHandle
    private economyIdempotencyCleanup?: EconomyIdempotencyCleanupHandle
    private ringoMessageRetentionCleanup?: RingoMessageRetentionCleanupHandle
    private runtimeCommandOutboxMaintenance?: RuntimeCommandOutboxMaintenanceHandle

    constructor() {
        this.app = express()
    }

    async initDatabase() {
        try {
            const forceReset = process.env._FORCE_DATABASE_RESET === 'true'
            await executeStartupFullReset(forceReset ? { force: true } : undefined, async () => {
                logger.info('📦 [server]: Knex is initializing...')
                await assertIsolatedVmRuntimeAvailable()
                logger.info('[server]: Modules runtime compatibility verified')
                const globalMigrationObjectEnabled = isGlobalMigrationObjectEnabled()

                const validation = validateRegisteredPlatformMigrations()
                if (!validation.ok) {
                    throw new Error(validation.issues.map((issue: { message: string }) => issue.message).join('; '))
                }

                const systemAppDefinitionsValidation = validateRegisteredSystemAppDefinitions()
                if (!systemAppDefinitionsValidation.ok) {
                    throw new Error(systemAppDefinitionsValidation.issues.map((issue: { message: string }) => issue.message).join('; '))
                }

                const systemAppSchemaGenerationPlansValidation = validateRegisteredSystemAppSchemaGenerationPlans()
                if (!systemAppSchemaGenerationPlansValidation.ok) {
                    throw new Error(systemAppSchemaGenerationPlansValidation.issues.join('; '))
                }

                const systemAppCompiledDefinitionsValidation = validateRegisteredSystemAppCompiledDefinitions()
                if (!systemAppCompiledDefinitionsValidation.ok) {
                    throw new Error(systemAppCompiledDefinitionsValidation.issues.join('; '))
                }

                const preludeMigrationResult = await runRegisteredPlatformPreludeMigrations(getKnex(), {
                    info(message: string, meta?: Record<string, unknown>) {
                        logger.info(message, meta)
                    },
                    warn(message: string, meta?: Record<string, unknown>) {
                        logger.warn(message, meta)
                    },
                    error(message: string, meta?: Record<string, unknown>) {
                        logger.error(message, meta)
                    }
                })
                logger.info('[server]: Platform prelude migrations completed', preludeMigrationResult)

                const ensuredSystemAppSchemasResult = await ensureRegisteredSystemAppSchemaGenerationPlans(getKnex(), {
                    stage: 'target'
                })
                logger.info('[server]: Fixed system app schema generation ensured', ensuredSystemAppSchemasResult)

                const postSchemaMigrationResult = await runRegisteredPlatformPostSchemaMigrations(getKnex(), {
                    info(message: string, meta?: Record<string, unknown>) {
                        logger.info(message, meta)
                    },
                    warn(message: string, meta?: Record<string, unknown>) {
                        logger.warn(message, meta)
                    },
                    error(message: string, meta?: Record<string, unknown>) {
                        logger.error(message, meta)
                    }
                })
                logger.info('[server]: Platform post-schema migrations completed', postSchemaMigrationResult)

                const systemAppStructureBootstrapResult = await bootstrapRegisteredSystemAppStructureMetadata(getKnex(), {
                    stage: 'target'
                })
                logger.info('[server]: Fixed system app structure metadata synchronized', systemAppStructureBootstrapResult)

                const legacyFixedSchemaTables = await inspectLegacyFixedSchemaTables(getKnex())
                if (!legacyFixedSchemaTables.ok) {
                    throw new Error(`Legacy fixed schema tables remain after bootstrap: ${legacyFixedSchemaTables.issues.join('; ')}`)
                }

                const systemAppStructureMetadataInspection = await inspectRegisteredSystemAppStructureMetadata(getKnex())
                if (!systemAppStructureMetadataInspection.ok) {
                    throw new Error(
                        `Fixed system app structure metadata inspection failed: ${systemAppStructureMetadataInspection.issues.join('; ')}`
                    )
                }

                if (globalMigrationObjectEnabled) {
                    const definitionSyncResult = await syncRegisteredPlatformDefinitionsToObject(getKnex(), {
                        source: 'core-backend-initDatabase'
                    })
                    logger.info('[server]: Registered platform definitions synchronized to object', definitionSyncResult)
                } else {
                    logger.info('[server]: Global migration object is disabled; skipping object definition sync')
                }

                await seedTemplates(getPoolExecutor(), {
                    logger: {
                        info(message: string, ...meta: unknown[]) {
                            logger.info(message, meta.length > 0 ? { meta } : undefined)
                        },
                        error(message: string, ...meta: unknown[]) {
                            logger.error(message, meta.length > 0 ? { meta } : undefined)
                        }
                    }
                })

                await bootstrapStartupSuperuser()

                logger.info('📦 [server]: Database has been initialized!')
            })
        } catch (error) {
            logger.error('❌ [server]: Error during database initialization:', error)
            try {
                await destroyKnex()
            } catch (cleanupError) {
                logger.warn('[server]: Failed to destroy Knex after initialization error', {
                    error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                })
            }
            throw error
        }
    }

    startBackgroundMaintenance(): void {
        this.guestSessionIdempotencyCleanup = startGuestSessionIdempotencyCleanup(getPoolExecutor, {
            onCleanup: (deletedCount) => {
                if (deletedCount > 0) logger.info('[server]: Expired guest-session replay records removed', { deletedCount })
            },
            onError: (error) => {
                logger.warn('[server]: Failed to clean expired guest-session replay records', {
                    errorName: error instanceof Error ? error.name : 'UnknownError'
                })
            }
        })
        this.economyIdempotencyCleanup = startEconomyIdempotencyCleanup(getPoolExecutor, {
            onCleanup: (deletedCount) => {
                if (deletedCount > 0) logger.info('[server]: Expired economy replay records removed', { deletedCount })
            },
            onError: (error) => {
                logger.warn('[server]: Failed to clean expired economy replay records', {
                    errorName: error instanceof Error ? error.name : 'UnknownError'
                })
            }
        })
        this.ringoMessageRetentionCleanup = startRingoMessageRetentionCleanup(getPoolExecutor, {
            onCleanup: (redactedCount) => {
                if (redactedCount > 0) logger.info('[server]: Expired Ringo message content redacted', { redactedCount })
            },
            onError: (error) => {
                logger.warn('[server]: Failed to redact expired Ringo message content', {
                    errorName: error instanceof Error ? error.name : 'UnknownError'
                })
            }
        })
    }

    startRuntimeCommandOutboxMaintenance(): void {
        if (this.runtimeCommandOutboxMaintenance) return
        this.runtimeCommandOutboxMaintenance = startRuntimeCommandOutboxMaintenance(getPoolExecutor, {
            onBatch: (result) => {
                if (result.claimed > 0) {
                    logger.info('[server]: Runtime command outbox batch processed', {
                        claimed: result.claimed,
                        acknowledged: result.acknowledged,
                        retryScheduled: result.retryScheduled,
                        dead: result.dead,
                        stale: result.stale
                    })
                }
            },
            onError: (error) => {
                logger.warn('[server]: Runtime command outbox recovery failed', {
                    errorName: error instanceof Error ? error.name : 'UnknownError'
                })
            }
        })
    }

    async config() {
        try {
            assertSupabaseJwtVerificationConfig()
        } catch (error) {
            logger.error('❌ [auth] Supabase JWT verification is not configured correctly', {
                error: error instanceof Error ? error.message : String(error)
            })
            throw error
        }

        if (this.realtimeMatchmakeOriginMiddleware) this.app.use(this.realtimeMatchmakeOriginMiddleware)
        installRequestBodyParsers(this.app, {
            standardBodySizeLimit: '1mb',
            matchmakingBodySizeLimit: this.realtimeMatchmakeMiddleware ? MAX_MATCHMAKE_BODY_BYTES : undefined,
            isMatchmakingRequest: (request) => isRealtimeMatchmakingRequestPath(request.path),
            shouldDeferStandardBodyParsing: shouldDeferApiRouteBodyParsing
        })
        if (process.env.NUMBER_OF_PROXIES && parseInt(process.env.NUMBER_OF_PROXIES) > 0)
            this.app.set('trust proxy', parseInt(process.env.NUMBER_OF_PROXIES))

        // Cookie-parser middleware (needed for refresh tokens)
        this.app.use(cookieParser() as RequestHandler)

        let resolvedSessionSecret = process.env.SESSION_SECRET

        if (!resolvedSessionSecret) {
            if (process.env.NODE_ENV === 'development') {
                logger.warn('⚠️ [auth] SESSION_SECRET is not set. Using auto-generated ephemeral secret for development.')
                resolvedSessionSecret = crypto.randomBytes(32).toString('hex')
            } else {
                logger.error('❌ [auth] SESSION_SECRET is not configured. It is required for all environments except development.')
                throw new Error('Auth configuration error: SESSION_SECRET is required.')
            }
        }

        const sessionMaxAge = Number(process.env.SESSION_COOKIE_MAXAGE ?? 1000 * 60 * 60 * 24 * 7)
        const cookieConfig: session.CookieOptions = {
            httpOnly: true,
            sameSite: parseSameSite(process.env.SESSION_COOKIE_SAMESITE),
            secure: process.env.SESSION_COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production',
            maxAge: Number.isFinite(sessionMaxAge) ? sessionMaxAge : 1000 * 60 * 60 * 24 * 7
        }

        if (cookieConfig.sameSite === 'none') {
            cookieConfig.secure = true
        }

        if (process.env.SESSION_COOKIE_PARTITIONED === 'true') {
            ;(cookieConfig as session.CookieOptions & { partitioned?: boolean }).partitioned = true
        }

        this.app.use(
            session({
                name: process.env.SESSION_COOKIE_NAME ?? 'up.session',
                secret: resolvedSessionSecret,
                resave: false,
                saveUninitialized: false,
                cookie: cookieConfig
            })
        )

        this.app.use(passport.initialize())
        this.app.use(passport.session())

        const csrfProtection = createCsrfProtection()
        configureApiRouteCsrfProtection(csrfProtection)
        const loginRateLimitWindowMs = parsePositiveInt(process.env.AUTH_LOGIN_RATE_LIMIT_WINDOW_MS, 60_000)
        const loginRateLimitMax = parsePositiveInt(process.env.AUTH_LOGIN_RATE_LIMIT_MAX, 10)

        const loginLimiter = rateLimit({
            windowMs: loginRateLimitWindowMs,
            max: loginRateLimitMax,
            standardHeaders: true,
            legacyHeaders: false,
            keyGenerator: resolveRateLimitKey
        })
        const globalAccessService = createGlobalAccessService({ getDbExecutor: getPoolExecutor })
        const supabaseAdmin =
            process.env.SUPABASE_URL && process.env.SERVICE_ROLE_KEY
                ? createSupabaseAdminClient(process.env.SUPABASE_URL, process.env.SERVICE_ROLE_KEY)
                : undefined

        // Chromium Private Network Access requires an explicit opt-in on the
        // preflight before the regular CORS middleware can reflect an allowed
        // origin. This is needed by the sandboxed PlayCanvas artifact when the
        // development UI uses localhost and the API listens on 127.0.0.1.
        this.app.use(allowPrivateNetworkAccess)

        // Allow access from specified domains
        this.app.use(cors(getCorsOptions()))

        // Allow embedding from specified domains
        this.app.use((req: Request, res: Response, next: NextFunction) => {
            const allowedOrigins = getAllowedIframeOrigins()
            if (allowedOrigins === '*') {
                next()
            } else {
                const csp = `frame-ancestors ${allowedOrigins}`
                res.setHeader('Content-Security-Policy', csp)
                next()
            }
        })

        this.app.use((req: Request, res: Response, next: NextFunction) => {
            if (isPlayCanvasEditorHostRoute(req)) {
                res.setHeader(
                    'Content-Security-Policy',
                    buildPlayCanvasEditorHostCsp(getAllowedIframeOrigins(), resolvePlayCanvasEditorRequestOrigin(req))
                )
            }
            next()
        })

        // Switch off the default 'X-Powered-By: Express' header
        this.app.disable('x-powered-by')

        // Add the expressRequestLogger middleware to log all requests
        this.app.use(expressRequestLogger)

        // Add the sanitizeMiddleware to guard against XSS
        this.app.use(sanitizeMiddleware)

        // Auth routes (login, logout, CSRF, refresh, etc.)
        this.app.use(
            '/api/v1/auth',
            createAuthRouter(csrfProtection, loginLimiter, {
                getDbExecutor: getPoolExecutor,
                assignSystemRole: globalAccessService.assignSystemRole,
                deleteAuthUser: supabaseAdmin
                    ? async (userId: string) => {
                          const { error } = await supabaseAdmin.auth.admin.deleteUser(userId)
                          if (error) {
                              throw error
                          }
                      }
                    : undefined
            })
        )

        // Health check endpoint (no auth required)
        this.app.get('/api/v1/health/db', async (_req: Request, res: Response) => {
            const health = await checkDatabaseHealth()
            res.status(health.connected ? 200 : 503).json(health)
        })

        // Supabase JWT gate with a narrow route-local defer for signed Editor compatibility requests.
        this.app.use('/api/v1', createSupabaseJwtMiddleware())

        // Initialize rate limiters for services
        await initializeMetahubsRateLimiters()
        await initializeApplicationsRateLimiters()
        await initializeStartRateLimiters()

        // Keep CSRF global for ordinary mutations. Exact large write routes defer
        // body parsing and CSRF together, then validate CSRF after their bounded
        // route-local parser (or through the Editor compatibility write guard).
        this.app.use(
            '/api/v1',
            (req: Request, res: Response, next: NextFunction) =>
                shouldDeferApiRouteBodyParsing(req) ? next() : csrfProtection(req, res, next),
            apiV1Router
        )

        if (this.realtimeMatchmakeMiddleware) {
            this.app.use(
                (req: Request, res: Response, next: NextFunction) =>
                    isRealtimeMatchmakingRequestPath(req.path) && !isRealtimeMatchmakingBearerRequest(req)
                        ? csrfProtection(req, res, next)
                        : next(),
                this.realtimeMatchmakeMiddleware
            )
        }

        // ═══════════════════════════════════════════════════════════════
        // Serve UI static files
        // ═══════════════════════════════════════════════════════════════
        const packagePath = getNodeModulesPackagePath('@universo-react/core-frontend')
        const uiBuildPath = path.join(packagePath, 'build')
        const uiHtmlPath = path.join(packagePath, 'build', 'index.html')

        configureUiStaticFiles(this.app, uiBuildPath, uiHtmlPath)

        // Error handling
        this.app.use(errorHandlerMiddleware)
    }

    async stopApp() {
        await this.runtimeCommandOutboxMaintenance?.stop()
        this.runtimeCommandOutboxMaintenance = undefined
        await this.guestSessionIdempotencyCleanup?.stop()
        this.guestSessionIdempotencyCleanup = undefined
        await this.economyIdempotencyCleanup?.stop()
        this.economyIdempotencyCleanup = undefined
        await this.ringoMessageRetentionCleanup?.stop()
        this.ringoMessageRetentionCleanup = undefined
    }
}

let serverApp: App | undefined

export async function start(): Promise<void> {
    serverApp = new App()

    registerGracefulShutdown()

    const host = process.env.HOST
    const port = parseInt(process.env.PORT || '', 10) || 3000
    const server = http.createServer(serverApp.app)

    await serverApp.initDatabase()
    serverApp.startBackgroundMaintenance()
    const productAdapterRegistry = new ProductRuntimeAdapterRegistry()
    const productAdapterEnvironment = readProductRuntimeAdapterEnvironment(process.env)
    let loadedProductRuntimeAdapter: Awaited<ReturnType<typeof loadProductRuntimeAdapter>> | undefined
    if (productAdapterEnvironment) {
        loadedProductRuntimeAdapter = await loadProductRuntimeAdapter(productAdapterRegistry, productAdapterEnvironment)
        await syncProductRuntimePackageTrust(
            getPoolExecutor(),
            productAdapterRegistry,
            loadedProductRuntimeAdapter,
            productAdapterEnvironment
        )
    }
    serverApp.app.locals.productRuntimeAdapterRegistry = productAdapterRegistry
    configureApiRouteRuntimeManifestMetadataNormalizer(
        loadedProductRuntimeAdapter?.normalizePlayCanvasRuntimeManifestMetadata,
        loadedProductRuntimeAdapter?.projectEditorSceneMetadata
    )
    const realtimeRuntime = await attachApplicationsRealtimeRuntime(server, {
        shouldHandleUpgrade: (request) => !isPlayCanvasEditorFullBootUpgradeRequest(request),
        isOriginAllowed: isApplicationRealtimeUpgradeOriginAllowed,
        productAdapterRegistry
    })
    serverApp.startRuntimeCommandOutboxMaintenance()
    attachMetahubPlayCanvasEditorFullBootRuntime({
        server,
        getTrustedDbExecutor: getPoolExecutor,
        tokenService: playCanvasEditorCompatibilityTokenService
    })
    serverApp.realtimeMatchmakeMiddleware = realtimeRuntime.matchmakeMiddleware
    serverApp.realtimeMatchmakeOriginMiddleware = realtimeRuntime.matchmakeOriginMiddleware
    await serverApp.config()

    server.listen(port, host, () => {
        logger.info(`⚡️ [server]: Universo Platformo is listening at ${host ? 'http://' + host : ''}:${port}`)
    })
}

export function getInstance(): App | undefined {
    return serverApp
}
