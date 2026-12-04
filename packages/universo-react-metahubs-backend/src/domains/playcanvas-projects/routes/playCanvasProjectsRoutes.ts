import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import { isValidUuid } from '@universo-react/utils'
import {
    createPlayCanvasEditorCompatibilityRoutes,
    resolveCompatibilityToken,
    resolvePlatformApiOrigin,
    resolveRequestOrigin,
    validateCompatibilityToken,
    validateFullBootClaims,
    parseCanonicalPlayCanvasEditorDocumentId,
    synchronizeRealtimeSceneDocument
} from '@universo-react/playcanvas-editor-backend'
import type { PlayCanvasEditorCompatibilityContext } from '@universo-react/playcanvas-editor-backend'
import type { DbExecutor } from '../../../utils'
import { asyncHandler } from '../../shared/asyncHandler'
import { createMetahubHandlerFactory } from '../../shared/createMetahubHandler'
import type { MetahubHandlerContext } from '../../shared/createMetahubHandler'
import type { RequestWithAuthUser } from '../../shared/routeAuth'
import { createPlayCanvasProjectsController } from '../controllers/playCanvasProjectsController'
import type {
    PlayCanvasEditorSceneMetadataProjector,
    PlayCanvasRuntimeManifestMetadataNormalizer
} from '../services/playCanvasRuntimeManifestMetadata'
import { PlayCanvasEditorBridgeSessionService } from '../services/PlayCanvasEditorBridgeSessionService'
import { PlayCanvasProjectsService } from '../services/PlayCanvasProjectsService'
import { playCanvasEditorCompatibilityTokenService } from '../services/playCanvasEditorCompatibilityTokenService'
import { createPlayCanvasProjectJsonBodyParser } from '../../shared/routeScopedJsonBodyParsers'
import {
    renewEditorArtifactToken,
    resolveRequestOrigin as resolveMetahubRequestOrigin
} from '../../packages/services/editorArtifactTokenService'

const validatePlayCanvasUuidParams =
    (parameterNames: readonly string[]): RequestHandler =>
    (req, res, next) => {
        const invalidParameter = parameterNames.find((parameterName) => {
            const value = req.params[parameterName]
            return value !== undefined && !isValidUuid(value)
        })
        if (invalidParameter) {
            return res.status(400).json({ error: 'Invalid route parameter', parameter: invalidParameter })
        }
        return next()
    }

export function createPlayCanvasProjectsRoutes(
    ensureAuth: RequestHandler,
    getDbExecutor: () => DbExecutor,
    readLimiter: RateLimitRequestHandler,
    writeLimiter: RateLimitRequestHandler,
    csrfProtection: RequestHandler,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer,
    projectEditorSceneMetadata?: PlayCanvasEditorSceneMetadataProjector
): Router {
    const router = Router({ mergeParams: true })
    const projectJsonBodyParser = createPlayCanvasProjectJsonBodyParser()
    const projectJsonWrite = (handler: RequestHandler): RequestHandler[] => [writeLimiter, projectJsonBodyParser, csrfProtection, handler]

    const createHandler = createMetahubHandlerFactory(getDbExecutor)
    const ctrl = createPlayCanvasProjectsController(
        createHandler,
        normalizeRuntimeManifestMetadata,
        synchronizeRealtimeSceneDocument,
        projectEditorSceneMetadata
    )
    const bridgeSessionService = new PlayCanvasEditorBridgeSessionService()
    const resolveEditorCompatibilityTokenUserId = (req: Request): string | null => {
        const token = resolveCompatibilityToken(req)
        const claims = token ? playCanvasEditorCompatibilityTokenService.read(token) : null
        const { metahubId, projectId } = req.params
        if (!claims || typeof metahubId !== 'string' || typeof projectId !== 'string') return null

        const compatibilityClaims = validateCompatibilityToken(req, playCanvasEditorCompatibilityTokenService, {
            metahubId,
            projectId,
            userId: claims.userId
        })
        if (compatibilityClaims) return compatibilityClaims.userId

        const fullBootClaims = validateFullBootClaims(playCanvasEditorCompatibilityTokenService, token ?? '', {
            metahubId,
            projectId,
            origin: resolveRequestOrigin(req) ?? resolvePlatformApiOrigin(req) ?? null
        })
        return fullBootClaims?.userId ?? null
    }
    const isEditorCompatibilityConfigRequest = (req: Request): boolean =>
        req.method === 'GET' && /\/playcanvas\/editor-compatible\/projects\/[^/]+\/config\/?$/.test(req.path)
    const createEditorCompatibilityHandler = (
        handler: (ctx: MetahubHandlerContext & PlayCanvasEditorCompatibilityContext) => Promise<Response | void>,
        options?: Parameters<typeof createHandler>[1]
    ): RequestHandler => {
        const metahubHandler = createHandler(
            async (ctx) => handler(ctx as MetahubHandlerContext & PlayCanvasEditorCompatibilityContext),
            options
        )
        return (req: Request, res: Response, next: NextFunction) => {
            const tokenUserId = isEditorCompatibilityConfigRequest(req) ? null : resolveEditorCompatibilityTokenUserId(req)
            if (tokenUserId) {
                ;(req as RequestWithAuthUser).user = { id: tokenUserId }
                void metahubHandler(req, res).catch(next)
                return
            }
            try {
                ensureAuth(req, res, (error?: unknown) => {
                    if (error) {
                        next(error)
                        return
                    }
                    void metahubHandler(req, res).catch(next)
                })
            } catch (error) {
                next(error)
            }
        }
    }
    const compatibilityRoutes = createPlayCanvasEditorCompatibilityRoutes({
        readLimiter,
        writeLimiter,
        csrfProtection,
        tokenService: playCanvasEditorCompatibilityTokenService,
        createHandler: createEditorCompatibilityHandler,
        synchronizeRealtimeSceneDocument,
        // Sliding session-bound editor artifact token renewal for the full-boot
        // config endpoint. The issuer fails closed: it mints a fresh token only
        // when the exact bridge session from the initial authoring-host mint is
        // still alive, the requester/metahub/origin bindings match, and the
        // 12h absolute cap has not been reached; otherwise no artifactToken is
        // returned and the iframe falls back to its reload flow.
        issueRenewalArtifactToken: ({ req, metahubId, userId, tokenOrigin }) => {
            return (
                renewEditorArtifactToken({
                    // The artifact-token binding is verified against the same
                    // parent-origin resolution used by the authoring-host mint,
                    // not the editor-backend middleware variant.
                    requestOrigin: resolveMetahubRequestOrigin(req),
                    artifactOrigin: typeof tokenOrigin === 'string' ? tokenOrigin : null,
                    metahubId,
                    userId,
                    bridgeSessionId: typeof req.query?.bridgeSessionId === 'string' ? req.query.bridgeSessionId.trim() : '',
                    isBridgeSessionAlive: (bridgeSessionId) => bridgeSessionService.touch(bridgeSessionId)
                })?.token ?? null
            )
        },
        validateBridgeSession: ({ metahubId, projectId, sceneId, userId, sessionId, origin }) =>
            bridgeSessionService.validate({ metahubId, projectId, sceneId, userId, sessionId, origin }),
        createProjectPort: (ctx) => {
            const requestContext = ctx as unknown as MetahubHandlerContext
            const service = new PlayCanvasProjectsService(
                requestContext.exec,
                requestContext.schemaService,
                undefined,
                normalizeRuntimeManifestMetadata,
                projectEditorSceneMetadata
            )
            return {
                describeProtocol: ({ metahubId, projectId, userId }) =>
                    service.describeEditorCompatibilityProtocol(metahubId, projectId, userId),
                resolveProject: ({ metahubId, projectId, userId }) => service.getProject(metahubId, projectId, userId),
                listScenes: ({ metahubId, projectId, userId }) => service.listScenes(metahubId, projectId, userId),
                readScene: ({ metahubId, projectId, sceneId, userId }) => service.readEditorScene(metahubId, projectId, sceneId, userId),
                saveScene: async ({
                    metahubId,
                    projectId,
                    sceneId,
                    userId,
                    requestId,
                    payload,
                    codename,
                    displayName,
                    expectedCurrentChecksum,
                    synchronizeRealtimeScene
                }) => {
                    const saved = await service.saveEditorCompatibilityScene(
                        metahubId,
                        projectId,
                        sceneId,
                        { requestId, payload, codename, displayName, expectedCurrentChecksum, synchronizeRealtimeScene },
                        userId
                    )
                    return saved
                },
                listAssets: ({ metahubId, projectId, userId, sceneId }) =>
                    service.listEditorCompatibilityAssetSummaries(metahubId, projectId, userId, { sceneId }),
                readAsset: ({ metahubId, projectId, userId, documentId, sceneId }) =>
                    service.readEditorCompatibilityAsset(metahubId, projectId, documentId, userId, { sceneId }),
                createAsset: ({ metahubId, projectId, userId, fields, file }) =>
                    service.createEditorCompatibilityAsset(metahubId, projectId, fields, file, userId),
                updateAsset: ({ metahubId, projectId, userId, documentId, fields }) =>
                    service.updateEditorCompatibilityAsset(metahubId, projectId, documentId, fields, userId),
                deleteAssets: ({ metahubId, projectId, userId, documentIds }) =>
                    service.deleteEditorCompatibilityAssets(metahubId, projectId, documentIds, userId),
                readAssetFile: ({ metahubId, projectId, userId, assetId }) =>
                    (() => {
                        const documentId = parseCanonicalPlayCanvasEditorDocumentId(assetId)
                        return documentId === null
                            ? Promise.resolve(null)
                            : service.readEditorCompatibilityAssetFile(metahubId, projectId, documentId, userId)
                    })(),
                listSourceFiles: ({ metahubId, projectId, userId }) =>
                    service.listEditorCompatibilitySourceFiles(metahubId, projectId, userId),
                readSourceFile: ({ metahubId, projectId, sourceFileId, userId }) =>
                    service.readEditorCompatibilitySourceFile(metahubId, projectId, sourceFileId, userId),
                writeSourceFile: ({
                    metahubId,
                    projectId,
                    sourceFileId,
                    userId,
                    requestId,
                    path,
                    name,
                    content,
                    expectedCurrentChecksum
                }) =>
                    service.writeEditorCompatibilitySourceFile(
                        metahubId,
                        projectId,
                        sourceFileId,
                        { requestId, path, name, content, expectedCurrentChecksum },
                        userId
                    ),
                deleteSourceFile: ({ metahubId, projectId, sourceFileId, userId, requestId, expectedCurrentChecksum }) =>
                    service.deleteEditorCompatibilitySourceFile(
                        metahubId,
                        projectId,
                        sourceFileId,
                        { requestId, expectedCurrentChecksum },
                        userId
                    ),
                readSettings: ({ metahubId, projectId, userId, kind }) =>
                    service.readEditorCompatibilitySettings(metahubId, projectId, kind, userId),
                writeSettings: ({ metahubId, projectId, userId, kind, requestId, data, expectedRevision }) =>
                    service.writeEditorCompatibilitySettings(metahubId, projectId, kind, { data, expectedRevision, requestId }, userId),
                ensureOpenedProjectBackup: async ({ metahubId, projectId, userId, sceneId, sessionId, assetDocumentIds }) => {
                    // Fail-closed backup gate: every editor open snapshots all derived realtime
                    // documents BEFORE the full-boot token is minted, so the snapshot strictly
                    // precedes the first persistEditorRealtimeDocument of the session. Throwing
                    // here aborts session bootstrap instead of allowing unmigrated writes.
                    await service.ensureOpenedProjectBackup({ metahubId, projectId, userId, sceneId, sessionId, assetDocumentIds })
                }
            }
        }
    })

    // Accept every valid stored UUID for reads and updates. Creation paths
    // enforce UUID v7 in the service after checking whether the record exists.
    const projectsPath = '/metahub/:metahubId/playcanvas/projects'
    router.use(`${projectsPath}/:projectId`, validatePlayCanvasUuidParams(['projectId']))
    router.use(`${projectsPath}/:projectId/scenes/:sceneId`, validatePlayCanvasUuidParams(['projectId', 'sceneId']))
    router.use(`${projectsPath}/:projectId/assets/:assetId`, validatePlayCanvasUuidParams(['projectId', 'assetId']))
    router.use(`${projectsPath}/:projectId/script-assets/:scriptAssetId`, validatePlayCanvasUuidParams(['projectId', 'scriptAssetId']))
    router.use(`${projectsPath}/:projectId/script-bindings/:bindingId`, validatePlayCanvasUuidParams(['projectId', 'bindingId']))
    router.use(`${projectsPath}/:projectId/generated-artifacts/:artifactId`, validatePlayCanvasUuidParams(['projectId', 'artifactId']))

    router.use('/', compatibilityRoutes)
    router.use('/metahub/:metahubId/playcanvas', ensureAuth)
    router.post('/metahub/:metahubId/playcanvas/editor-bridge/commands', writeLimiter, asyncHandler(ctrl.editorBridgeCommand))
    router.get(
        '/metahub/:metahubId/playcanvas/editor-compatible/projects/:projectId/protocol',
        readLimiter,
        asyncHandler(ctrl.editorCompatibleProtocol)
    )
    router.get('/metahub/:metahubId/playcanvas/projects', readLimiter, asyncHandler(ctrl.list))
    router.post('/metahub/:metahubId/playcanvas/projects', writeLimiter, asyncHandler(ctrl.create))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId', readLimiter, asyncHandler(ctrl.getById))
    router.patch('/metahub/:metahubId/playcanvas/projects/:projectId', ...projectJsonWrite(asyncHandler(ctrl.update)))
    router.delete('/metahub/:metahubId/playcanvas/projects/:projectId', writeLimiter, asyncHandler(ctrl.remove))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/scenes', readLimiter, asyncHandler(ctrl.listScenes))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/scenes/:sceneId', readLimiter, asyncHandler(ctrl.getScene))
    router.put('/metahub/:metahubId/playcanvas/projects/:projectId/scenes/:sceneId', ...projectJsonWrite(asyncHandler(ctrl.writeScene)))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/assets', readLimiter, asyncHandler(ctrl.listAssets))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/script-assets', readLimiter, asyncHandler(ctrl.listScriptAssets))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/assets/:assetId', readLimiter, asyncHandler(ctrl.getAsset))
    router.put('/metahub/:metahubId/playcanvas/projects/:projectId/assets/:assetId', ...projectJsonWrite(asyncHandler(ctrl.writeAsset)))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/assets/:assetId/file', readLimiter, asyncHandler(ctrl.readFile))
    router.put('/metahub/:metahubId/playcanvas/projects/:projectId/assets/:assetId/file', ...projectJsonWrite(asyncHandler(ctrl.writeFile)))
    router.delete('/metahub/:metahubId/playcanvas/projects/:projectId/assets/:assetId/file', writeLimiter, asyncHandler(ctrl.deleteFile))
    router.put(
        '/metahub/:metahubId/playcanvas/projects/:projectId/script-assets/:scriptAssetId',
        ...projectJsonWrite(asyncHandler(ctrl.writeScriptAsset))
    )
    router.put(
        '/metahub/:metahubId/playcanvas/projects/:projectId/script-bindings/:bindingId',
        ...projectJsonWrite(asyncHandler(ctrl.writeBinding))
    )
    router.put(
        '/metahub/:metahubId/playcanvas/projects/:projectId/generated-artifacts/:artifactId',
        ...projectJsonWrite(asyncHandler(ctrl.writeGeneratedArtifact))
    )
    router.post('/metahub/:metahubId/playcanvas/projects/:projectId/publish', ...projectJsonWrite(asyncHandler(ctrl.publishProjectState)))
    router.get('/metahub/:metahubId/playcanvas/published-runtime-manifests', readLimiter, asyncHandler(ctrl.listPublishedRuntimeManifests))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/export', readLimiter, asyncHandler(ctrl.exportProjectState))
    router.get('/metahub/:metahubId/playcanvas/projects/:projectId/files', readLimiter, asyncHandler(ctrl.readFile))
    router.put('/metahub/:metahubId/playcanvas/projects/:projectId/files', ...projectJsonWrite(asyncHandler(ctrl.writeFile)))
    router.delete('/metahub/:metahubId/playcanvas/projects/:projectId/files', writeLimiter, asyncHandler(ctrl.deleteFile))

    return router
}
