import type { Server as HttpServer } from 'node:http'
import {
    attachPlayCanvasEditorFullBootRuntime,
    type PlayCanvasEditorRealtimeRuntimeHandle
} from '@universo-react/playcanvas-editor-backend'
import type { DbExecutor } from '../../../utils'
import { ensureMetahubAccess } from '../../shared/guards'
import { MetahubSchemaService } from '../../metahubs/services/MetahubSchemaService'
import { PlayCanvasProjectsService } from '../services/PlayCanvasProjectsService'
import { createInFlightEditorAssetDocumentIndexLoader } from './inFlightEditorAssetDocumentIndex'

export interface PlayCanvasEditorFullBootRuntimeDeps {
    server: HttpServer
    getTrustedDbExecutor: () => DbExecutor
    tokenService: Parameters<typeof attachPlayCanvasEditorFullBootRuntime>[0]['tokenService']
}

const createAuthorizedService = async (
    deps: PlayCanvasEditorFullBootRuntimeDeps,
    input: { userId: string; metahubId: string }
): Promise<PlayCanvasProjectsService> => {
    const exec = deps.getTrustedDbExecutor()
    await ensureMetahubAccess(exec, input.userId, input.metahubId, 'manageMetahub')
    return new PlayCanvasProjectsService(exec, new MetahubSchemaService(exec))
}

export const attachMetahubPlayCanvasEditorFullBootRuntime = (
    deps: PlayCanvasEditorFullBootRuntimeDeps
): PlayCanvasEditorRealtimeRuntimeHandle => {
    const loadInFlightAssetDocumentIndex = createInFlightEditorAssetDocumentIndexLoader()

    return attachPlayCanvasEditorFullBootRuntime({
        server: deps.server,
        tokenService: deps.tokenService,
        authorize: async (claims) => {
            // Authenticate every realtime surface against the current metahub
            // membership. Token issuance is manager-gated, but a role can be
            // revoked while a token is still within its TTL.
            await createAuthorizedService(deps, { userId: claims.userId, metahubId: claims.metahubId })
        },
        documentPort: {
            withSceneDocumentReadLock: async (input, work) => {
                const service = await createAuthorizedService(deps, input)
                return service.withEditorRealtimeSceneReadLock(input.metahubId, input.projectId, work)
            },
            loadDocument: async (input) => {
                const service = await createAuthorizedService(deps, input)
                return service.loadEditorRealtimeDocument(input)
            },
            loadAssetDocuments: async (input) => {
                const service = await createAuthorizedService(deps, input)
                return service.loadEditorRealtimeAssetDocuments(input)
            },
            persistDocument: async (input) => {
                const service = await createAuthorizedService(deps, input)
                return service.persistEditorRealtimeDocument(input)
            },
            deleteAssets: async (input) => {
                const service = await createAuthorizedService(deps, input)
                return service.deleteEditorCompatibilityAssets(input.metahubId, input.projectId, input.documentIds, input.userId)
            },
            listAssetDocuments: async (input) => {
                const service = await createAuthorizedService(deps, input)
                return service.listEditorCompatibilityAssetDocuments(input.metahubId, input.projectId, input.userId, {
                    sceneId: input.sceneId
                })
            },
            listExistingAssetDocumentIds: async (input) => {
                const service = await createAuthorizedService(deps, input)
                return service.listExistingEditorAssetDocumentIds(input.metahubId, input.projectId, input.userId, input.documentIds, {
                    sceneId: input.sceneId,
                    resolveCompatibilityAssetDocumentIds: async () =>
                        loadInFlightAssetDocumentIndex(
                            {
                                metahubId: input.metahubId,
                                projectId: input.projectId,
                                sceneId: input.sceneId ?? null,
                                userId: input.userId
                            },
                            async () => {
                                const assets = await service.listEditorCompatibilityAssetDocuments(
                                    input.metahubId,
                                    input.projectId,
                                    input.userId,
                                    { sceneId: input.sceneId }
                                )
                                return assets.map(({ id }) => id)
                            }
                        )
                })
            }
        }
    })
}
