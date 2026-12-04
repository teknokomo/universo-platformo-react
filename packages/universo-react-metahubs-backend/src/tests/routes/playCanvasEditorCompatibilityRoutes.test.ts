import express from 'express'
import type { ErrorRequestHandler, RequestHandler } from 'express'
import { PLAYCANVAS_EDITOR_PACKAGE_NAME } from '@universo-react/types'
import { synchronizeRealtimeSceneDocument } from '@universo-react/playcanvas-editor-backend'
import { createCodenameVLC, createLocalizedContent, updateLocalizedContentLocale } from '@universo-react/utils'
import { createPlayCanvasProjectsRoutes } from '../../domains/playcanvas-projects/routes/playCanvasProjectsRoutes'
import { PlayCanvasEditorBridgeSessionService } from '../../domains/playcanvas-projects/services/PlayCanvasEditorBridgeSessionService'
import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'
import { registerEditorArtifactIssuance } from '../../domains/packages/services/editorArtifactTokenService'
import { MetahubConflictError } from '../../domains/shared/domainErrors'

jest.mock('@universo-react/playcanvas-editor-backend', () => ({
    ...jest.requireActual('@universo-react/playcanvas-editor-backend'),
    synchronizeRealtimeSceneDocument: jest.fn().mockResolvedValue(undefined)
}))

const request = require('supertest') as typeof import('supertest')

const projectId = '019e9146-fd1b-7d1d-a858-d1e96485d901'
const sceneId = '019e9147-16c4-738c-ab0f-b98c443ee676'
const requestId = '019e9147-27e7-7ad4-b4e4-02174d3bcfad'
const compatibilityOrigin = 'https://editor.test'
const originalPlayCanvasEditorParentPublicOrigin = process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN
const originalPlayCanvasEditorTrustProxyHeaders = process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS
const originalPlayCanvasEditorArtifactAllowedOrigins = process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS

interface RenewalTestClock {
    setNow: (value: number) => void
    restore: () => void
}

const startRenewalClock = (startAt: number): RenewalTestClock => {
    let current = startAt
    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => current)
    return {
        setNow: (value: number) => {
            current = value
        },
        restore: () => {
            dateSpy.mockRestore()
        }
    }
}

const decodeArtifactClaims = (token: string): Record<string, unknown> =>
    JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>

const readCompatibilityToken = async (app: ReturnType<typeof createApp>): Promise<string> => {
    jest.spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol').mockResolvedValue(createProtocol())
    const response = await request(app)
        .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
        .set('origin', compatibilityOrigin)
    const token = response.body?.item?.auth?.accessToken
    if (typeof token !== 'string' || token.length === 0) {
        throw new Error('Compatibility token was not issued by test app')
    }
    return token
}

const createProtocol = () =>
    ({
        schemaVersion: '1',
        mode: 'universo-bridge-minimal',
        upstream: {
            repository: 'https://github.com/playcanvas/editor',
            minimumTag: 'v2.30.4'
        },
        project: null,
        defaultSceneId: sceneId,
        identity: {
            self: { id: 'user-1', role: 'designer' },
            owner: { id: 'metahub-1', type: 'metahub' },
            permissions: { read: true, write: true, admin: false },
            branch: { id: sceneId, name: 'Main', active: true },
            teams: [],
            organizations: []
        },
        endpoints: {
            rest: { status: 'disabled', reason: 'notRequiredForUniversoBridgeMinimal' },
            realtime: { status: 'disabled', reason: 'notRequiredForUniversoBridgeMinimal' },
            messenger: { status: 'disabled', reason: 'notRequiredForUniversoBridgeMinimal' }
        },
        shareDb: {
            requiredCollections: ['scenes', 'assets', 'settings', 'user_data'],
            persisted: false,
            persistence: 'not-implemented',
            sceneStorage: 'metahub-playcanvas-project-storage'
        },
        cloudOnly: {
            store: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' },
            jobs: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' },
            branchesCheckpoints: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' },
            sourcefiles: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' },
            publishing: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' },
            usersCollaboration: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' },
            assetPipeline: { status: 'stubbed', reason: 'cloudOnlySurfaceOutsideFirstSlice' }
        },
        documents: {
            codeEditorSourcefiles: { status: 'unsupported', reason: 'codeEditorSourcefilesOutsideFirstSlice' }
        },
        settingsDocuments: {
            user: 'user_user-1',
            projectUser: `project_${projectId}_user-1`,
            projectPrivate: `project-private_${projectId}`
        }
    } as never)

const createFullBootProtocol = () => {
    const protocol = createProtocol() as {
        mode: string
        numericIds?: Record<string, number>
        endpoints: Record<string, unknown>
        shareDb: Record<string, unknown>
    }
    return {
        ...protocol,
        mode: 'universo-full-upstream-ui',
        numericIds: {
            projectId: 1001,
            sceneId: 1002,
            selfId: 1003,
            ownerId: 1004,
            settingsId: 1005
        },
        endpoints: {
            rest: { status: 'enabled', reason: 'universoFullUpstreamUi' },
            realtime: { status: 'enabled', reason: 'universoFullUpstreamUi' },
            messenger: { status: 'enabled', reason: 'universoFullUpstreamUi' },
            relay: { status: 'enabled', reason: 'universoFullUpstreamUi' }
        },
        shareDb: {
            requiredCollections: ['scenes', 'assets', 'settings', 'user_data'],
            persisted: true,
            persistence: 'snapshot-port',
            sceneStorage: 'metahub-playcanvas-project-storage'
        }
    } as never
}

const createApp = (role: 'admin' | 'member' = 'admin', authOverride?: RequestHandler) => {
    const app = express()
    app.use(express.json())
    // The production app authenticates requests before this router is mounted.
    // Keep that session identity present before the compatibility write guard
    // so its session-CSRF fallback can enforce token/user binding.
    app.use((req, _res, next) => {
        req.user = { id: 'user-1' } as never
        next()
    })

    const ensureAuth: RequestHandler = (req, _res, next) => {
        req.user = { id: 'user-1' } as never
        next()
    }
    const limiter: RequestHandler = (_req, _res, next) => next()
    const csrfProtection: RequestHandler = (req, res, next) => {
        if (req.method === 'GET' || req.get('x-csrf-token') === 'test-csrf') return next()
        return res.status(403).json({ error: 'invalid csrf token' })
    }
    const exec = {
        query: jest.fn(async (sql: string) => {
            if (sql.includes('SELECT admin.is_superuser')) return [{ is_super: false }]
            if (sql.includes('FROM metahubs.rel_metahub_users')) {
                return [
                    {
                        id: '019e9147-ffff-7000-8000-000000000001',
                        metahubId: 'metahub-1',
                        userId: 'user-1',
                        activeBranchId: null,
                        role,
                        comment: null
                    }
                ]
            }
            throw new Error(`Unexpected SQL: ${sql}`)
        })
    }

    app.use(
        createPlayCanvasProjectsRoutes(authOverride ?? ensureAuth, () => exec as never, limiter as never, limiter as never, csrfProtection)
    )
    const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
        res.status(error.statusCode ?? error.status ?? 500).json({ error: error.message })
    }
    app.use(errorHandler)
    return app
}

const mockFullBootProjectService = () => {
    jest.spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol').mockResolvedValue(createFullBootProtocol())
    jest.spyOn(PlayCanvasProjectsService.prototype, 'getProject').mockResolvedValue({
        id: projectId,
        codename: {},
        displayName: { _primary: 'en', locales: { en: { content: 'PlayCanvas Project' } } },
        description: null,
        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
        packageVersion: '0.1.0',
        compatibilityStatus: 'compatible',
        compatibilityNotes: {},
        schemaVersion: '1',
        settings: {},
        defaultSceneId: sceneId,
        publicationConfig: {},
        sceneCount: 1,
        assetCount: 0,
        scriptCount: 0,
        generatedArtifactCount: 0,
        publishable: true,
        status: 'ready',
        version: 1
    } as never)
    jest.spyOn(PlayCanvasProjectsService.prototype, 'listScenes').mockResolvedValue([
        {
            id: sceneId,
            projectId,
            displayName: {},
            codename: {},
            payloadSchemaVersion: '1',
            payloadFile: null,
            checksum: null,
            sortOrder: 0,
            publish: true,
            version: 1
        } as never
    ])
}

afterEach(() => {
    jest.restoreAllMocks()
    if (originalPlayCanvasEditorParentPublicOrigin === undefined) {
        delete process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN
    } else {
        process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = originalPlayCanvasEditorParentPublicOrigin
    }
    if (originalPlayCanvasEditorTrustProxyHeaders === undefined) {
        delete process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS
    } else {
        process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS = originalPlayCanvasEditorTrustProxyHeaders
    }
    if (originalPlayCanvasEditorArtifactAllowedOrigins === undefined) {
        delete process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS
    } else {
        process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = originalPlayCanvasEditorArtifactAllowedOrigins
    }
})

describe('PlayCanvas Editor compatibility routes', () => {
    it.each([
        {
            label: 'project',
            parameter: 'projectId',
            method: 'get' as const,
            path: '/metahub/metahub-1/playcanvas/projects/not-a-uuid'
        },
        {
            label: 'scene',
            parameter: 'sceneId',
            method: 'get' as const,
            path: `/metahub/metahub-1/playcanvas/projects/${projectId}/scenes/not-a-uuid`
        },
        {
            label: 'asset',
            parameter: 'assetId',
            method: 'get' as const,
            path: `/metahub/metahub-1/playcanvas/projects/${projectId}/assets/not-a-uuid`
        },
        {
            label: 'script asset',
            parameter: 'scriptAssetId',
            method: 'put' as const,
            path: `/metahub/metahub-1/playcanvas/projects/${projectId}/script-assets/not-a-uuid`
        },
        {
            label: 'script binding',
            parameter: 'bindingId',
            method: 'put' as const,
            path: `/metahub/metahub-1/playcanvas/projects/${projectId}/script-bindings/not-a-uuid`
        },
        {
            label: 'generated artifact',
            parameter: 'artifactId',
            method: 'put' as const,
            path: `/metahub/metahub-1/playcanvas/projects/${projectId}/generated-artifacts/not-a-uuid`
        }
    ])('rejects invalid $label UUID route parameters before database access', async ({ method, path, parameter }) => {
        const app = createApp()
        const response = method === 'get' ? await request(app).get(path) : await request(app).put(path).send({})

        expect(response.status).toBe(400)
        expect(response.body).toEqual({ error: 'Invalid route parameter', parameter })
    })

    it('allows valid pre-existing UUID v4 project and scene ids through read routes', async () => {
        const legacyProjectId = '550e8400-e29b-41d4-a716-446655440001'
        const legacySceneId = '550e8400-e29b-41d4-a716-446655440000'
        const getScene = jest.spyOn(PlayCanvasProjectsService.prototype, 'getScene').mockResolvedValue({
            id: legacySceneId,
            projectId: legacyProjectId,
            displayName: {},
            codename: {},
            payloadSchemaVersion: '1',
            payloadFile: null,
            checksum: null,
            sortOrder: 0,
            publish: true,
            version: 1
        } as never)

        const response = await request(createApp()).get(`/metahub/metahub-1/playcanvas/projects/${legacyProjectId}/scenes/${legacySceneId}`)

        expect(response.status).toBe(200)
        expect(response.body.item.id).toBe(legacySceneId)
        expect(getScene).toHaveBeenCalledWith('metahub-1', legacyProjectId, legacySceneId, 'user-1')
    })

    it('serves the minimal compatibility config through the metahub access boundary', async () => {
        const describeEditorCompatibilityProtocol = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol')
            .mockResolvedValue(createProtocol())

        const response = await request(createApp()).get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)

        expect(response.status).toBe(200)
        expect(response.headers['cache-control']).toBe('no-store')
        expect(response.body.item).toMatchObject({
            mode: 'universo-compatibility-rest-minimal',
            projectId,
            defaultSceneId: sceneId,
            permissions: { read: true, write: true, admin: false },
            auth: {
                scheme: 'signed-header',
                headerName: 'X-PlayCanvas-Editor-Token',
                accessToken: expect.any(String),
                expiresAt: expect.any(String)
            },
            csrf: { tokenUrl: expect.stringMatching(/\/api\/v1\/auth\/csrf$/), headerName: 'X-CSRF-Token' }
        })
        expect(response.body.item.endpoints.scenes).toContain(`/projects/${projectId}/scenes`)
        expect(describeEditorCompatibilityProtocol).toHaveBeenCalledWith('metahub-1', projectId, 'user-1')
    })

    it('binds compatibility tokens to the artifact origin while keeping platform REST endpoints absolute', async () => {
        process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
        process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = 'https://artifact.example'
        jest.spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol').mockResolvedValue(createProtocol())
        const saveEditorCompatibilityScene = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'saveEditorCompatibilityScene')
            .mockResolvedValue({
                scene: {
                    id: sceneId,
                    projectId,
                    displayName: {},
                    codename: {},
                    payloadSchemaVersion: '1',
                    payloadFile: null,
                    checksum: 'a'.repeat(64),
                    sortOrder: 0,
                    publish: true,
                    version: 2
                },
                payload: { schemaVersion: '1', entities: [] },
                checksum: 'a'.repeat(64)
            })

        const app = createApp()
        const configResponse = await request(app)
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('referer', 'https://frontend.example/metahub/metahub-1/resources/packages/playcanvas-editor/editor')
            .query({ artifactOrigin: 'https://artifact.example' })

        expect(configResponse.status).toBe(200)
        expect(configResponse.body.item.endpoints.scenes).toBe(
            `https://platform.example/api/v1/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes`
        )
        expect(configResponse.body.item.csrf.tokenUrl).toBe('https://platform.example/api/v1/auth/csrf')

        const token = configResponse.body.item.auth.accessToken as string
        const acceptedResponse = await request(app)
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`)
            .set('origin', 'https://artifact.example')
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({
                requestId,
                expectedCurrentChecksum: null,
                payload: {
                    schemaVersion: '1',
                    entities: []
                }
            })
        expect(acceptedResponse.status).toBe(200)

        const rejectedResponse = await request(app)
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`)
            .set('origin', 'https://platform.example')
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({
                requestId: '019e9147-27e7-7ad4-b4e4-02174d3bcfae',
                expectedCurrentChecksum: null,
                payload: {
                    schemaVersion: '1',
                    entities: []
                }
            })
        expect(rejectedResponse.status).toBe(401)

        const missingOriginResponse = await request(app)
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`)
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({
                requestId: '019e9147-27e7-7ad4-b4e4-02174d3bcfaf',
                expectedCurrentChecksum: null,
                payload: {
                    schemaVersion: '1',
                    entities: []
                }
            })
        expect(missingOriginResponse.status).toBe(401)
        expect(saveEditorCompatibilityScene).toHaveBeenCalledTimes(1)
    })

    it('keeps compatibility config endpoints on the platform origin when Referer is absent', async () => {
        process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS = 'true'
        process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = 'https://artifact.example'
        jest.spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol').mockResolvedValue(createProtocol())

        const response = await request(createApp())
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('x-forwarded-proto', 'https')
            .set('x-forwarded-host', 'platform.example')
            .query({ artifactOrigin: 'https://artifact.example' })

        expect(response.status).toBe(200)
        expect(response.body.item.endpoints.scenes).toBe(
            `https://platform.example/api/v1/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes`
        )
        expect(response.body.item.csrf.tokenUrl).toBe('https://platform.example/api/v1/auth/csrf')
    })

    it('rejects full-boot config without an explicit trusted artifact origin', async () => {
        mockFullBootProjectService()

        const response = await request(createApp())
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('origin', 'https://attacker.example')
            .query({ mode: 'universo-full-upstream-ui' })

        expect(response.status).toBe(400)
        expect(response.body).toMatchObject({ code: 'playcanvasEditor.compatibility.invalidRequest' })
    })

    it('rejects full-boot artifact origins that only match the caller origin', async () => {
        mockFullBootProjectService()

        const response = await request(createApp())
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('origin', 'https://attacker.example')
            .query({ mode: 'universo-full-upstream-ui', artifactOrigin: 'https://attacker.example' })

        expect(response.status).toBe(400)
        expect(response.body).toMatchObject({ code: 'playcanvasEditor.compatibility.invalidRequest' })
    })

    it('persists scene payloads through the metahub project service adapter', async () => {
        const saveEditorCompatibilityScene = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'saveEditorCompatibilityScene')
            .mockResolvedValue({
                scene: {
                    id: sceneId,
                    projectId,
                    displayName: {},
                    codename: {},
                    payloadSchemaVersion: '1',
                    payloadFile: null,
                    checksum: 'a'.repeat(64),
                    sortOrder: 0,
                    publish: true,
                    version: 2
                },
                payload: { schemaVersion: '1', entities: [{ id: 'entity-1', name: 'Entity' }] },
                checksum: 'a'.repeat(64)
            })

        const app = createApp()
        const token = await readCompatibilityToken(app)
        const codename = createCodenameVLC('en', 'flight_deck')
        const displayName = updateLocalizedContentLocale(createLocalizedContent('en', 'Flight Deck'), 'ru', 'Полётная палуба')
        const response = await request(app)
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({
                requestId,
                expectedCurrentChecksum: 'b'.repeat(64),
                payload: {
                    schemaVersion: '1',
                    entities: [{ id: 'entity-1', name: 'Entity' }]
                },
                codename,
                displayName
            })

        expect(response.status).toBe(200)
        expect(response.body).toMatchObject({
            ok: true,
            requestId,
            item: {
                checksum: 'a'.repeat(64),
                payload: { entities: [{ id: 'entity-1', name: 'Entity' }] }
            }
        })
        expect(saveEditorCompatibilityScene).toHaveBeenCalledWith(
            'metahub-1',
            projectId,
            sceneId,
            expect.objectContaining({ requestId, expectedCurrentChecksum: 'b'.repeat(64), codename, displayName }),
            'user-1'
        )
    })

    it('passes realtime scene synchronization to the transaction-owning service', async () => {
        jest.spyOn(PlayCanvasProjectsService.prototype, 'saveEditorCompatibilityScene').mockResolvedValue({
            scene: {
                id: sceneId,
                projectId,
                displayName: {},
                codename: {},
                payloadSchemaVersion: '1',
                payloadFile: null,
                checksum: 'a'.repeat(64),
                sortOrder: 0,
                publish: true,
                version: 2
            },
            payload: { schemaVersion: '1', entities: [] },
            checksum: 'a'.repeat(64)
        })
        const synchronizeScene = jest.mocked(synchronizeRealtimeSceneDocument)
        synchronizeScene.mockClear()

        const app = createApp()
        const token = await readCompatibilityToken(app)
        const saveScene = (sceneRequestId: string) =>
            request(app)
                .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`)
                .set('origin', compatibilityOrigin)
                .set('x-playcanvas-editor-token', token)
                .set('x-csrf-token', 'test-csrf')
                .send({
                    requestId: sceneRequestId,
                    expectedCurrentChecksum: null,
                    payload: { schemaVersion: '1', entities: [] }
                })

        const response = await saveScene(requestId)
        expect(response.status).toBe(200)
        expect(PlayCanvasProjectsService.prototype.saveEditorCompatibilityScene).toHaveBeenCalledWith(
            'metahub-1',
            projectId,
            sceneId,
            expect.objectContaining({ synchronizeRealtimeScene: expect.any(Function) }),
            'user-1'
        )
        const synchronize = jest.mocked(PlayCanvasProjectsService.prototype.saveEditorCompatibilityScene).mock.calls[0]?.[3]
            .synchronizeRealtimeScene
        expect(synchronize).toEqual(expect.any(Function))
        await synchronize?.()
        expect(synchronizeScene).toHaveBeenCalledTimes(1)
        expect(synchronizeScene).toHaveBeenCalledWith('metahub-1', projectId, sceneId)
    })

    it('fails closed on invalid compatibility writes before mutating project data', async () => {
        const saveEditorCompatibilityScene = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'saveEditorCompatibilityScene')
            .mockResolvedValue({} as never)

        const app = createApp()
        const token = await readCompatibilityToken(app)
        const response = await request(app)
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({ payload: { schemaVersion: '1', entities: [] } })

        expect(response.status).toBe(400)
        expect(response.body).toMatchObject({
            ok: false,
            code: 'playcanvasEditor.compatibility.invalidRequest'
        })
        expect(saveEditorCompatibilityScene).not.toHaveBeenCalled()
    })

    it('lists root-level assets with an explicit compatibility virtual path', async () => {
        jest.spyOn(PlayCanvasProjectsService.prototype, 'listEditorCompatibilityAssetSummaries').mockResolvedValue([
            {
                id: '019e9147-3333-7000-8000-000000000001',
                stableAssetId: 'asset-root',
                type: 'json',
                name: 'Root Asset',
                virtualPath: '/',
                mime: 'application/json',
                hash: 'a'.repeat(64),
                size: 42,
                metadata: {
                    data: {
                        diffuse: [1, 1, 1],
                        opacity: 0.5,
                        useFog: true
                    }
                },
                editorDocumentId: 123,
                editorParentDocumentId: null,
                editorPathDocumentIds: [],
                createdAt: null
            }
        ])

        const app = createApp()
        const token = await readCompatibilityToken(app)
        const response = await request(app)
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/assets`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)

        expect(response.status).toBe(200)
        expect(response.body.items).toEqual([
            expect.objectContaining({
                id: '019e9147-3333-7000-8000-000000000001',
                stableAssetId: 'asset-root',
                virtualPath: '/',
                metadata: {
                    data: {
                        diffuse: [1, 1, 1],
                        opacity: 0.5,
                        useFog: true
                    }
                },
                editorDocumentId: expect.any(Number)
            })
        ])
    })

    it('serializes a duplicate compatibility asset as a localized 409 conflict', async () => {
        process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
        process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = 'https://artifact.example'
        mockFullBootProjectService()
        jest.spyOn(PlayCanvasProjectsService.prototype, 'listEditorCompatibilityAssetSummaries').mockResolvedValue([])
        jest.spyOn(PlayCanvasProjectsService.prototype, 'ensureOpenedProjectBackup').mockResolvedValue(undefined)
        jest.spyOn(PlayCanvasProjectsService.prototype, 'createEditorCompatibilityAsset').mockRejectedValue(
            new MetahubConflictError('A PlayCanvas Editor asset with this path already exists', {
                messageCode: 'playcanvas.editorCompatibility.assetNameConflict'
            })
        )

        const app = createApp()
        const configResponse = await request(app)
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('origin', 'https://platform.example')
            .query({ mode: 'universo-full-upstream-ui', artifactOrigin: 'https://artifact.example' })
        expect(configResponse.status).toBe(200)
        const token = configResponse.body.artifactToken ?? configResponse.body.item?.accessToken
        expect(typeof token).toBe('string')

        const response = await request(app)
            .post(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/assets`)
            .set('origin', 'https://artifact.example')
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .field('name', 'duplicate')
            .field('type', 'script')
            .attach('file', Buffer.from('export default class Pilot {}'), 'duplicate.mjs')

        expect(response.status).toBe(409)
        expect(response.body).toMatchObject({
            code: 'CONFLICT',
            messageCode: 'playcanvas.editorCompatibility.assetNameConflict'
        })
    })

    it('requires the session CSRF token even when the signed editor token is valid', async () => {
        process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
        process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = 'https://artifact.example'
        mockFullBootProjectService()
        jest.spyOn(PlayCanvasProjectsService.prototype, 'listEditorCompatibilityAssetSummaries').mockResolvedValue([])
        jest.spyOn(PlayCanvasProjectsService.prototype, 'ensureOpenedProjectBackup').mockResolvedValue(undefined)
        const createEditorCompatibilityAsset = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'createEditorCompatibilityAsset')
            .mockResolvedValue({ id: 1001, type: 'script', createdAt: new Date().toISOString() } as never)

        const app = createApp()
        const configResponse = await request(app)
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('origin', 'https://platform.example')
            .query({ mode: 'universo-full-upstream-ui', artifactOrigin: 'https://artifact.example' })
        const token = configResponse.body.artifactToken ?? configResponse.body.item?.accessToken
        expect(typeof token).toBe('string')

        const response = await request(app)
            .post(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/assets`)
            .set('origin', 'https://artifact.example')
            .set('x-playcanvas-editor-token', token)
            .field('name', 'csrf-required')
            .field('type', 'script')
            .attach('file', Buffer.from('export default class Pilot {}'), 'csrf-required.mjs')

        expect(response.status).toBe(403)
        expect(createEditorCompatibilityAsset).not.toHaveBeenCalled()
    })

    it('accepts signed compatibility asset reads when the browser session cookie is unavailable', async () => {
        const listEditorCompatibilityAssetSummaries = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'listEditorCompatibilityAssetSummaries')
            .mockResolvedValue([
                {
                    id: '019e9147-3333-7000-8000-000000000001',
                    stableAssetId: 'asset-root',
                    type: 'json',
                    name: 'Root Asset',
                    virtualPath: '/',
                    mime: 'application/json',
                    hash: 'a'.repeat(64),
                    size: 42,
                    metadata: {},
                    editorDocumentId: 123,
                    editorParentDocumentId: null,
                    editorPathDocumentIds: [],
                    createdAt: null
                }
            ])

        const token = await readCompatibilityToken(createApp())
        const rejectSessionAuth: RequestHandler = (_req, res) => res.status(401).json({ error: 'missing session' })
        const response = await request(createApp('admin', rejectSessionAuth))
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/assets`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)

        expect(response.status).toBe(200)
        expect(response.body.items).toEqual([expect.objectContaining({ id: '019e9147-3333-7000-8000-000000000001' })])
        expect(listEditorCompatibilityAssetSummaries).toHaveBeenCalledWith('metahub-1', projectId, 'user-1', { sceneId: undefined })
    })

    it('requires browser session auth before issuing fresh compatibility config tokens', async () => {
        const token = await readCompatibilityToken(createApp())
        const rejectSessionAuth: RequestHandler = (_req, res) => res.status(401).json({ error: 'missing session' })
        const response = await request(createApp('admin', rejectSessionAuth))
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)

        expect(response.status).toBe(401)
        expect(response.body).toEqual({ error: 'missing session' })
    })

    it('fails closed when browser session auth forwards an error before issuing fresh compatibility config tokens', async () => {
        const describeEditorCompatibilityProtocol = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol')
            .mockResolvedValue(createProtocol())
        const rejectSessionAuth: RequestHandler = (_req, _res, next) => next(new Error('rls context failed'))

        const response = await request(createApp('admin', rejectSessionAuth)).get(
            `/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`
        )

        expect(response.status).toBe(500)
        expect(response.body).toEqual({ error: 'rls context failed' })
        expect(describeEditorCompatibilityProtocol).not.toHaveBeenCalled()
    })

    it('does not apply PlayCanvas session auth middleware to unrelated metahub routes', async () => {
        const app = express()
        const rejectSessionAuth: RequestHandler = (_req, res) => res.status(401).json({ error: 'missing session' })
        const limiter: RequestHandler = (_req, _res, next) => next()
        const csrfProtection: RequestHandler = (_req, _res, next) => next()
        const exec = {
            query: jest.fn()
        }

        app.use(createPlayCanvasProjectsRoutes(rejectSessionAuth, () => exec as never, limiter as never, limiter as never, csrfProtection))
        app.get('/metahub/metahub-1/other-domain', (_req, res) => res.json({ ok: true }))

        const response = await request(app).get('/metahub/metahub-1/other-domain')

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ ok: true })
    })

    it('stores scoped settings documents with optimistic revisions', async () => {
        const readEditorCompatibilitySettings = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'readEditorCompatibilitySettings')
            .mockResolvedValue({ kind: 'projectUser', documentId: `project_${projectId}_user-1`, data: {}, revision: 'project-1' })
        const writeEditorCompatibilitySettings = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'writeEditorCompatibilitySettings')
            .mockResolvedValue({
                kind: 'projectUser',
                documentId: `project_${projectId}_user-1`,
                data: { grid: { snap: true } },
                revision: 'project-2'
            })

        const app = createApp()
        const token = await readCompatibilityToken(app)
        const readResponse = await request(app)
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/settings/projectUser`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
        expect(readResponse.status).toBe(200)
        expect(readResponse.body.item).toMatchObject({ kind: 'projectUser', revision: 'project-1' })

        const writeResponse = await request(app)
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/settings/projectUser`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({ requestId, data: { grid: { snap: true } }, expectedRevision: 'project-1' })

        expect(writeResponse.status).toBe(200)
        expect(writeResponse.body).toMatchObject({ ok: true, item: { revision: 'project-2' } })
        expect(readEditorCompatibilitySettings).toHaveBeenCalledWith('metahub-1', projectId, 'projectUser', 'user-1')
        expect(writeEditorCompatibilitySettings).toHaveBeenCalledWith(
            'metahub-1',
            projectId,
            'projectUser',
            expect.objectContaining({ expectedRevision: 'project-1', requestId }),
            'user-1'
        )
    })

    it('validates project access before returning cloud-only compatibility no-op surfaces', async () => {
        const getProject = jest.spyOn(PlayCanvasProjectsService.prototype, 'getProject').mockResolvedValue({
            id: projectId,
            codename: {},
            displayName: {},
            description: null,
            packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
            packageVersion: '0.1.0',
            compatibilityStatus: 'compatible',
            compatibilityNotes: {},
            schemaVersion: '1',
            settings: {},
            defaultSceneId: sceneId,
            publicationConfig: {},
            sceneCount: 1,
            assetCount: 0,
            scriptCount: 0,
            generatedArtifactCount: 0,
            publishable: true
        } as never)

        const app = createApp()
        const token = await readCompatibilityToken(app)
        const response = await request(app)
            .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/cloud-only/jobs`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)

        expect(response.status).toBe(200)
        expect(response.body).toMatchObject({ ok: true, surface: 'jobs', status: 'stubbed' })
        expect(getProject).toHaveBeenCalledWith('metahub-1', projectId, 'user-1')
    })

    it('rejects compatibility REST access without a matching signed header token', async () => {
        const listScenes = jest.spyOn(PlayCanvasProjectsService.prototype, 'listScenes').mockResolvedValue([])

        const missing = await request(createApp()).get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/scenes`)
        expect(missing.status).toBe(401)
        expect(listScenes).not.toHaveBeenCalled()

        const token = await readCompatibilityToken(createApp())
        const wrongProject = await request(createApp())
            .get('/metahub/metahub-1/playcanvas/editor-compatible/projects/019e9147-9999-7000-8000-000000000999/scenes')
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
        expect(wrongProject.status).toBe(401)
        expect(listScenes).not.toHaveBeenCalled()
    })

    it('rejects member writes and missing CSRF settings writes before service mutation', async () => {
        const writeEditorCompatibilitySettings = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'writeEditorCompatibilitySettings')
            .mockResolvedValue({ kind: 'projectUser', documentId: `project_${projectId}_user-1`, data: {}, revision: 'project-2' })
        const token = await readCompatibilityToken(createApp())

        const memberWrite = await request(createApp('member'))
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/settings/projectUser`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
            .set('x-csrf-token', 'test-csrf')
            .send({ requestId, data: {} })
        expect(memberWrite.status).toBe(403)

        const csrfMissing = await request(createApp())
            .put(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/settings/projectUser`)
            .set('origin', compatibilityOrigin)
            .set('x-playcanvas-editor-token', token)
            .send({ requestId, data: {} })
        expect(csrfMissing.status).toBe(403)
        expect(writeEditorCompatibilitySettings).not.toHaveBeenCalled()
    })

    it('denies compatibility access to metahub members without manageMetahub permission', async () => {
        const describeEditorCompatibilityProtocol = jest
            .spyOn(PlayCanvasProjectsService.prototype, 'describeEditorCompatibilityProtocol')
            .mockResolvedValue(createProtocol())

        const response = await request(createApp('member')).get(
            `/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`
        )

        expect(response.status).toBe(403)
        expect(describeEditorCompatibilityProtocol).not.toHaveBeenCalled()
    })

    describe('full-boot sliding artifact token renewal', () => {
        const T0 = 1_800_000_000_000
        const renewalOrigin = 'https://assets.example'

        const mockFullBootPort = () => {
            mockFullBootProjectService()
            jest.spyOn(PlayCanvasProjectsService.prototype, 'listEditorCompatibilityAssetSummaries').mockResolvedValue([])
            jest.spyOn(PlayCanvasProjectsService.prototype, 'ensureOpenedProjectBackup').mockResolvedValue(undefined)
        }

        const requestFullBootConfig = (app: ReturnType<typeof createApp>, bridgeSessionId?: string) =>
            request(app)
                .get(`/metahub/metahub-1/playcanvas/editor-compatible/projects/${projectId}/config`)
                .query({
                    mode: 'universo-full-upstream-ui',
                    artifactBaseUrl: `${renewalOrigin}/editor/`,
                    ...(bridgeSessionId ? { bridgeSessionId } : {})
                })

        it('mints a fresh artifact token bound to the same session with a later expiresAt and the same issuedAt', async () => {
            process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
            process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = renewalOrigin
            mockFullBootPort()

            const clock = startRenewalClock(T0)
            try {
                const sessions = new PlayCanvasEditorBridgeSessionService()
                const session = sessions.create({
                    metahubId: 'metahub-1',
                    packageSlug: 'playcanvas-editor',
                    projectId,
                    defaultSceneId: sceneId,
                    userId: 'user-1',
                    capabilities: [],
                    origin: renewalOrigin
                })
                registerEditorArtifactIssuance(session.payload.sessionId, {
                    metahubId: 'metahub-1',
                    packageSlug: 'playcanvas-editor',
                    userId: 'user-1',
                    parentOrigin: 'https://platform.example',
                    apiOrigin: 'https://platform.example',
                    issuedAt: T0
                })

                const app = createApp()
                clock.setNow(T0 + 60_000)
                const first = await requestFullBootConfig(app, session.payload.sessionId)
                expect(first.status).toBe(200)
                expect(first.headers['cache-control']).toBe('no-store')
                const firstToken = first.body.artifactToken
                expect(typeof firstToken).toBe('string')
                expect(first.body.item?.mode).toBe('universo-full-upstream-ui')

                clock.setNow(T0 + 120_000)
                const second = await requestFullBootConfig(app, session.payload.sessionId)
                expect(second.status).toBe(200)
                const secondToken = second.body.artifactToken
                expect(typeof secondToken).toBe('string')

                const firstClaims = decodeArtifactClaims(String(firstToken))
                const secondClaims = decodeArtifactClaims(String(secondToken))
                expect(firstClaims).toMatchObject({
                    metahubId: 'metahub-1',
                    packageSlug: 'playcanvas-editor',
                    userId: 'user-1',
                    parentOrigin: 'https://platform.example',
                    apiOrigin: 'https://platform.example',
                    bridgeSessionId: session.payload.sessionId,
                    issuedAt: T0,
                    expiresAt: T0 + 60_000 + 5 * 60 * 1000
                })
                expect(secondClaims.issuedAt).toBe(firstClaims.issuedAt)
                expect(secondClaims.bridgeSessionId).toBe(session.payload.sessionId)
                expect(secondClaims.expiresAt).toBeGreaterThan(firstClaims.expiresAt)
            } finally {
                clock.restore()
            }
        })

        it('refuses renewal beyond the absolute cap and omits artifactToken so clients reload', async () => {
            process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
            process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = renewalOrigin
            mockFullBootPort()

            const clock = startRenewalClock(T0)
            try {
                // The bridge session stays alive past the cap; only the
                // original issuedAt must trigger the refusal.
                clock.setNow(T0 + 12 * 60 * 60 * 1000 - 60_000)
                const sessions = new PlayCanvasEditorBridgeSessionService()
                const session = sessions.create({
                    metahubId: 'metahub-1',
                    packageSlug: 'playcanvas-editor',
                    projectId,
                    defaultSceneId: sceneId,
                    userId: 'user-1',
                    capabilities: [],
                    origin: renewalOrigin
                })
                registerEditorArtifactIssuance(session.payload.sessionId, {
                    metahubId: 'metahub-1',
                    packageSlug: 'playcanvas-editor',
                    userId: 'user-1',
                    parentOrigin: 'https://platform.example',
                    apiOrigin: 'https://platform.example',
                    issuedAt: T0
                })

                clock.setNow(T0 + 12 * 60 * 60 * 1000 + 60_000)
                const response = await requestFullBootConfig(createApp(), session.payload.sessionId)

                expect(response.status).toBe(200)
                expect(response.body.item?.mode).toBe('universo-full-upstream-ui')
                expect(response.body).not.toHaveProperty('artifactToken')
            } finally {
                clock.restore()
            }
        })

        it('omits artifactToken when no bridge session id is supplied (fail closed)', async () => {
            process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
            process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = renewalOrigin
            mockFullBootPort()

            const response = await requestFullBootConfig(createApp())

            expect(response.status).toBe(200)
            expect(response.body.item?.mode).toBe('universo-full-upstream-ui')
            expect(response.body).not.toHaveProperty('artifactToken')
        })

        it('rejects an arbitrary bridgeSessionId before the backup gate can be bypassed', async () => {
            process.env.PLAYCANVAS_EDITOR_PARENT_PUBLIC_ORIGIN = 'https://platform.example'
            process.env.PLAYCANVAS_EDITOR_ARTIFACT_ALLOWED_ORIGINS = renewalOrigin
            mockFullBootPort()

            const backup = jest.spyOn(PlayCanvasProjectsService.prototype, 'ensureOpenedProjectBackup')
            const response = await requestFullBootConfig(createApp(), '019e9147-16c4-738c-ab0f-b98c443ee676')

            expect(response.status).toBe(401)
            expect(response.body).toEqual(expect.objectContaining({ ok: false, code: 'playcanvasEditor.compatibility.invalidToken' }))
            expect(backup).not.toHaveBeenCalled()
        })
    })
})
