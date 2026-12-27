import express from 'express'
import type { Request } from 'express'
import fs from 'fs'
import os from 'os'
import path from 'path'

const httpRequest = require('supertest') as typeof import('supertest')

const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
}
const mockValidateRegisteredPlatformMigrations = jest.fn(() => ({
    ok: true,
    issues: []
}))
const mockValidateRegisteredSystemAppDefinitions = jest.fn(() => ({
    ok: true,
    issues: []
}))
const mockValidateRegisteredSystemAppSchemaGenerationPlans = jest.fn(() => ({
    ok: true,
    issues: [],
    plans: []
}))
const mockValidateRegisteredSystemAppCompiledDefinitions = jest.fn(() => ({
    ok: true,
    issues: [],
    artifactSets: []
}))
const mockAssertIsolatedVmRuntimeAvailable = jest.fn().mockResolvedValue(undefined)
const mockInspectLegacyFixedSchemaTables = jest.fn().mockResolvedValue({
    ok: true,
    leftovers: [],
    issues: []
})
const mockInspectRegisteredSystemAppStructureMetadata = jest.fn().mockResolvedValue({
    ok: true,
    issues: [],
    entries: []
})
const mockBootstrapRegisteredSystemAppStructureMetadata = jest.fn().mockResolvedValue({
    bootstrapped: [
        {
            definitionKey: 'profiles',
            schemaName: 'profiles',
            stage: 'target',
            storageModel: 'application_like',
            metadataObjectCount: 1,
            metadataAttributeCount: 12,
            systemTables: ['_app_migrations', '_app_settings', '_app_objects', '_app_components']
        }
    ]
})
const mockRunRegisteredPlatformPreludeMigrations = jest.fn().mockResolvedValue({
    applied: ['PrepareMetahubsSchemaSupport1766351182000'],
    skipped: [],
    drifted: []
})
const mockEnsureRegisteredSystemAppSchemaGenerationPlans = jest.fn().mockResolvedValue({
    applied: ['applications', 'profiles'],
    skipped: ['admin', 'metahubs']
})
const mockRunRegisteredPlatformPostSchemaMigrations = jest.fn().mockResolvedValue({
    applied: ['FinalizeMetahubsSchemaSupport1766351182001'],
    skipped: [],
    drifted: []
})
const mockSyncRegisteredPlatformDefinitionsToObject = jest.fn().mockResolvedValue({
    created: 1,
    updated: 0,
    unchanged: 0,
    lint: {
        ok: true,
        issues: [],
        orderedKeys: ['platform_migration.platform_schema.metahubs.PrepareMetahubsSchemaSupport1766351182000::custom']
    }
})
const mockIsGlobalMigrationObjectEnabled = jest.fn(() => true)
const mockBootstrapStartupSuperuser = jest.fn().mockResolvedValue({
    enabled: false,
    status: 'disabled'
})
const mockExecuteStartupFullReset = jest.fn(async (_options?: unknown, initializeDatabase?: () => Promise<void>) => {
    await initializeDatabase?.()
    return { enabled: false, status: 'disabled' }
})
const mockPoolExecutor = { query: jest.fn().mockResolvedValue([]) }
const mockGetPoolExecutor = jest.fn(() => mockPoolExecutor)
const mockKnex = { tag: 'knex' }
const mockGetKnex = jest.fn(() => mockKnex)
const mockDestroyKnex = jest.fn().mockResolvedValue(undefined)

jest.mock('../utils/logger', () => ({
    __esModule: true,
    default: mockLogger,
    expressRequestLogger: jest.fn((_req, _res, next) => next())
}))

jest.mock('../utils/XSS', () => ({
    sanitizeMiddleware: jest.fn((_req, _res, next) => next()),
    getCorsOptions: jest.fn(() => ({})),
    getAllowedIframeOrigins: jest.fn(() => '*')
}))

jest.mock('../utils', () => ({
    getNodeModulesPackagePath: jest.fn(() => '/tmp/node_modules')
}))

jest.mock('../routes', () => ({
    __esModule: true,
    default: express.Router()
}))

jest.mock('../bootstrap/bootstrapSuperuser', () => ({
    bootstrapStartupSuperuser: (...args: unknown[]) => mockBootstrapStartupSuperuser(...args)
}))

jest.mock('../bootstrap/startupReset', () => ({
    executeStartupFullReset: (...args: unknown[]) => mockExecuteStartupFullReset(...args)
}))

jest.mock('../middlewares/errors', () => ({
    __esModule: true,
    default: jest.fn((error, _req, _res, next) => next(error))
}))

jest.mock('@universo-react/auth-backend', () => ({
    passport: {
        initialize: jest.fn(() => jest.fn((_req, _res, next) => next())),
        session: jest.fn(() => jest.fn((_req, _res, next) => next()))
    },
    createAuthRouter: jest.fn(() => express.Router()),
    createAccessGuards: jest.fn(() => ({
        assertPermission: jest.fn(),
        ensureAccess: jest.fn(),
        getMembershipSafe: jest.fn(),
        hasPermission: jest.fn()
    }))
}))

jest.mock('@universo-react/database', () => ({
    getKnex: mockGetKnex,
    destroyKnex: mockDestroyKnex,
    getPoolExecutor: mockGetPoolExecutor
}))

jest.mock('@universo-react/metahubs-backend', () => ({
    initializeRateLimiters: jest.fn(),
    seedTemplates: jest.fn().mockResolvedValue({ created: 0, updated: 0, skipped: 0, errors: 0 })
}))

jest.mock('@universo-react/applications-backend', () => ({
    initializeRateLimiters: jest.fn()
}))

jest.mock('@universo-react/start-backend', () => ({
    initializeRateLimiters: jest.fn()
}))

jest.mock('@universo-react/modules-engine', () => ({
    assertIsolatedVmRuntimeAvailable: (...args: unknown[]) => mockAssertIsolatedVmRuntimeAvailable(...args)
}))

jest.mock('@universo-react/migrations-platform', () => ({
    validateRegisteredPlatformMigrations: mockValidateRegisteredPlatformMigrations,
    validateRegisteredSystemAppDefinitions: mockValidateRegisteredSystemAppDefinitions,
    validateRegisteredSystemAppSchemaGenerationPlans: mockValidateRegisteredSystemAppSchemaGenerationPlans,
    validateRegisteredSystemAppCompiledDefinitions: mockValidateRegisteredSystemAppCompiledDefinitions,
    inspectLegacyFixedSchemaTables: mockInspectLegacyFixedSchemaTables,
    inspectRegisteredSystemAppStructureMetadata: mockInspectRegisteredSystemAppStructureMetadata,
    ensureRegisteredSystemAppSchemaGenerationPlans: mockEnsureRegisteredSystemAppSchemaGenerationPlans,
    bootstrapRegisteredSystemAppStructureMetadata: mockBootstrapRegisteredSystemAppStructureMetadata,
    runRegisteredPlatformPreludeMigrations: mockRunRegisteredPlatformPreludeMigrations,
    runRegisteredPlatformPostSchemaMigrations: mockRunRegisteredPlatformPostSchemaMigrations,
    syncRegisteredPlatformDefinitionsToObject: mockSyncRegisteredPlatformDefinitionsToObject
}))

jest.mock('@universo-react/utils', () => {
    const actual = jest.requireActual('@universo-react/utils')

    return {
        ...actual,
        API_WHITELIST_URLS: [],
        isGlobalMigrationObjectEnabled: (...args: unknown[]) => mockIsGlobalMigrationObjectEnabled(...args)
    }
})

import {
    App,
    buildPlayCanvasEditorHostCsp,
    configureUiStaticFiles,
    isApplicationRealtimeUpgradeOriginAllowed,
    isPlayCanvasEditorHostRoute,
    isUiDocumentRequest,
    resolvePlayCanvasEditorRequestOrigin
} from '../index'

describe('App.initDatabase', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        delete process.env.PLAYCANVAS_EDITOR_ARTIFACT_PUBLIC_ORIGIN
        delete process.env.PLAYCANVAS_EDITOR_DEVELOPMENT_URLS
        delete process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS
        delete process.env.APPLICATION_REALTIME_WS_ORIGINS
        delete process.env.CORS_ORIGINS
        mockAssertIsolatedVmRuntimeAvailable.mockResolvedValue(undefined)
        mockIsGlobalMigrationObjectEnabled.mockReturnValue(true)
        mockValidateRegisteredPlatformMigrations.mockReturnValue({
            ok: true,
            issues: []
        })
        mockValidateRegisteredSystemAppDefinitions.mockReturnValue({
            ok: true,
            issues: []
        })
        mockValidateRegisteredSystemAppSchemaGenerationPlans.mockReturnValue({
            ok: true,
            issues: [],
            plans: []
        })
        mockValidateRegisteredSystemAppCompiledDefinitions.mockReturnValue({
            ok: true,
            issues: [],
            artifactSets: []
        })
        mockInspectLegacyFixedSchemaTables.mockResolvedValue({
            ok: true,
            leftovers: [],
            issues: []
        })
        mockInspectRegisteredSystemAppStructureMetadata.mockResolvedValue({
            ok: true,
            issues: [],
            entries: []
        })
        mockBootstrapRegisteredSystemAppStructureMetadata.mockResolvedValue({
            bootstrapped: [
                {
                    definitionKey: 'profiles',
                    schemaName: 'profiles',
                    stage: 'target',
                    storageModel: 'application_like',
                    metadataObjectCount: 1,
                    metadataAttributeCount: 12,
                    systemTables: ['_app_migrations', '_app_settings', '_app_objects', '_app_components']
                }
            ]
        })
        mockRunRegisteredPlatformPreludeMigrations.mockResolvedValue({
            applied: ['PrepareMetahubsSchemaSupport1766351182000'],
            skipped: [],
            drifted: []
        })
        mockEnsureRegisteredSystemAppSchemaGenerationPlans.mockResolvedValue({
            applied: ['applications', 'profiles'],
            skipped: ['admin', 'metahubs']
        })
        mockRunRegisteredPlatformPostSchemaMigrations.mockResolvedValue({
            applied: ['FinalizeMetahubsSchemaSupport1766351182001'],
            skipped: [],
            drifted: []
        })
        mockSyncRegisteredPlatformDefinitionsToObject.mockResolvedValue({
            created: 1,
            updated: 0,
            unchanged: 0,
            lint: {
                ok: true,
                issues: [],
                orderedKeys: ['platform_migration.platform_schema.metahubs.PrepareMetahubsSchemaSupport1766351182000::custom']
            }
        })
        mockBootstrapStartupSuperuser.mockResolvedValue({
            enabled: false,
            status: 'disabled'
        })
        mockExecuteStartupFullReset.mockResolvedValue({
            enabled: false,
            status: 'disabled'
        })
        mockExecuteStartupFullReset.mockImplementation(async (_options, initializeDatabase) => {
            await initializeDatabase?.()
            return { enabled: false, status: 'disabled' }
        })
    })

    it('builds a PlayCanvas Editor host CSP with self and allowlisted development frame origins', () => {
        process.env.PLAYCANVAS_EDITOR_DEVELOPMENT_URLS = 'http://localhost:5100, https://editor.example.test/path, ftp://invalid.test'

        expect(buildPlayCanvasEditorHostCsp("'self'")).toBe(
            "frame-src 'self' http://localhost:5100 https://editor.example.test; child-src 'self' http://localhost:5100 https://editor.example.test; frame-ancestors 'self'"
        )
    })

    it('builds a PlayCanvas Editor host CSP with the isolated artifact frame origin', () => {
        expect(buildPlayCanvasEditorHostCsp("'self'", 'http://127.0.0.1:3100')).toBe(
            "frame-src 'self' http://localhost:3100; child-src 'self' http://localhost:3100; frame-ancestors 'self'"
        )

        process.env.PLAYCANVAS_EDITOR_ARTIFACT_PUBLIC_ORIGIN = 'https://playcanvas-editor.example.test/path'
        expect(buildPlayCanvasEditorHostCsp("'self'", 'https://platform.example.test')).toBe(
            "frame-src 'self' https://playcanvas-editor.example.test; child-src 'self' https://playcanvas-editor.example.test; frame-ancestors 'self'"
        )
    })

    it('applies the PlayCanvas Editor host CSP to embedded and fullscreen host routes only', () => {
        const request = (path: string) => ({ path, url: path } as Request)

        expect(isPlayCanvasEditorHostRoute(request('/metahub/metahub-1/resources/packages/playcanvas-editor/editor'))).toBe(true)
        expect(isPlayCanvasEditorHostRoute(request('/metahub/metahub-1/resources/packages/playcanvas-editor/editor/fullscreen'))).toBe(true)
        expect(isPlayCanvasEditorHostRoute(request('/metahub/metahub-1/resources/packages/playcanvas-editor/editor/fullscreen/'))).toBe(
            true
        )
        expect(isPlayCanvasEditorHostRoute(request('/metahub/metahub-1/resources/packages/playcanvas-editor/settings'))).toBe(false)
    })

    it('resolves PlayCanvas Editor request origin from forwarded headers only for trusted proxies', () => {
        const req = {
            protocol: 'http',
            get: jest.fn((header: string) => {
                const values: Record<string, string> = {
                    host: 'internal.example.test',
                    'x-forwarded-host': 'public.example.test',
                    'x-forwarded-proto': 'https'
                }
                return values[header]
            })
        } as unknown as Request

        expect(resolvePlayCanvasEditorRequestOrigin(req)).toBe('http://internal.example.test')

        process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS = 'true'
        expect(resolvePlayCanvasEditorRequestOrigin(req)).toBe('https://public.example.test')
    })

    it('ignores malformed PlayCanvas Editor request origins without throwing', () => {
        const req = {
            protocol: 'http',
            get: jest.fn((header: string) => {
                const values: Record<string, string> = {
                    host: '127.0.0.1:3100',
                    'x-forwarded-host': '%%%not-a-host%%%',
                    'x-forwarded-proto': 'https'
                }
                return values[header]
            })
        } as unknown as Request

        process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS = 'true'
        expect(() => resolvePlayCanvasEditorRequestOrigin(req)).not.toThrow()
        expect(resolvePlayCanvasEditorRequestOrigin(req)).toBeNull()
    })

    it('rejects realtime WebSocket upgrades when only HTTP CORS wildcard fallback is configured', () => {
        process.env.CORS_ORIGINS = '*'

        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: { origin: 'https://runtime.example.test' } } as never)).toBe(false)
        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: {} } as never)).toBe(false)
    })

    it('rejects Host-derived same-origin realtime WebSocket upgrades without an explicit allowlist', () => {
        process.env.CORS_ORIGINS = '*'

        expect(
            isApplicationRealtimeUpgradeOriginAllowed({
                headers: { host: '127.0.0.1:3100', origin: 'http://127.0.0.1:3100' },
                socket: {}
            } as never)
        ).toBe(false)
    })

    it('does not let trusted forwarded-host headers grant realtime WebSocket access', () => {
        process.env.CORS_ORIGINS = '*'
        process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS = 'true'

        expect(
            isApplicationRealtimeUpgradeOriginAllowed({
                headers: {
                    host: 'internal:3100',
                    'x-forwarded-host': 'runtime.example.test',
                    'x-forwarded-proto': 'https',
                    origin: 'https://runtime.example.test'
                },
                socket: {}
            } as never)
        ).toBe(false)
    })

    it('uses strict explicit realtime WebSocket origins instead of a wildcard HTTP CORS fallback when configured', () => {
        process.env.CORS_ORIGINS = '*'
        process.env.APPLICATION_REALTIME_WS_ORIGINS = 'https://runtime.example.test'

        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: { origin: 'https://runtime.example.test' } } as never)).toBe(true)
        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: { origin: 'https://attacker.example.test' } } as never)).toBe(false)
        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: { origin: 'https://runtime.example.test/path' } } as never)).toBe(false)
        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: { origin: 'https://runtime.example.test/' } } as never)).toBe(false)
    })

    it('does not let Host or trusted forwarded-host equality bypass the explicit realtime origin allowlist', () => {
        process.env.PLAYCANVAS_EDITOR_TRUST_PROXY_HEADERS = 'true'
        process.env.APPLICATION_REALTIME_WS_ORIGINS = 'https://runtime.example.test'

        expect(
            isApplicationRealtimeUpgradeOriginAllowed({
                headers: {
                    host: 'internal:3100',
                    'x-forwarded-host': 'attacker.example.test',
                    'x-forwarded-proto': 'https',
                    origin: 'https://attacker.example.test'
                },
                socket: {}
            } as never)
        ).toBe(false)
        expect(
            isApplicationRealtimeUpgradeOriginAllowed({
                headers: { host: 'attacker.example.test', origin: 'https://attacker.example.test' },
                socket: {}
            } as never)
        ).toBe(false)
        expect(
            isApplicationRealtimeUpgradeOriginAllowed({
                headers: {
                    host: 'internal:3100',
                    'x-forwarded-host': 'runtime.example.test',
                    'x-forwarded-proto': 'https',
                    origin: 'https://runtime.example.test'
                },
                socket: {}
            } as never)
        ).toBe(true)
    })

    it('rejects wildcard realtime WebSocket origins because WebSocket upgrades require a strict whitelist', () => {
        process.env.APPLICATION_REALTIME_WS_ORIGINS = '*'

        expect(isApplicationRealtimeUpgradeOriginAllowed({ headers: { origin: 'https://runtime.example.test' } } as never)).toBe(false)
    })

    it('recognizes only HTML navigations as SPA document requests', () => {
        expect(isUiDocumentRequest({ method: 'GET', path: '/metahub/demo', headers: { accept: 'text/html' } })).toBe(true)
        expect(isUiDocumentRequest({ method: 'HEAD', path: '/', headers: { accept: 'text/html' } })).toBe(true)
        expect(isUiDocumentRequest({ method: 'GET', path: '/assets/app.js', headers: { accept: 'text/html' } })).toBe(false)
        expect(isUiDocumentRequest({ method: 'POST', path: '/metahub/demo', headers: { accept: 'text/html' } })).toBe(false)
        expect(isUiDocumentRequest({ method: 'GET', path: '/metahub/demo', headers: { accept: '*/*' } })).toBe(false)
        expect(isUiDocumentRequest({ method: 'GET', path: '/metahub/demo', headers: {} })).toBe(true)
    })

    it('serves the SPA shell for navigations but returns 404 for stale asset URLs', async () => {
        const uiRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'universo-core-ui-'))
        const uiHtmlPath = path.join(uiRoot, 'index.html')
        const assetPath = path.join(uiRoot, 'assets', 'app.js')
        fs.mkdirSync(path.dirname(assetPath), { recursive: true })
        fs.writeFileSync(uiHtmlPath, '<!doctype html><html><body>shell</body></html>')
        fs.writeFileSync(assetPath, 'console.log("asset")')

        try {
            const app = express()
            configureUiStaticFiles(app, uiRoot, uiHtmlPath)

            await httpRequest(app).get('/').set('Accept', 'text/html').expect(200).expect('Cache-Control', 'no-store')
            await httpRequest(app).get('/metahub/demo').set('Accept', 'text/html').expect(200)
            await httpRequest(app).get('/assets/app.js').expect(200, 'console.log("asset")')
            await httpRequest(app).get('/assets/missing.js').expect(404).expect('')
            await httpRequest(app).get('/missing').set('Accept', '*/*').expect(404).expect('')
        } finally {
            fs.rmSync(uiRoot, { recursive: true, force: true })
        }
    })

    it('initializes database and runs unified platform migrations', async () => {
        const app = new App()

        await app.initDatabase()

        expect(mockExecuteStartupFullReset).toHaveBeenCalledTimes(1)
        expect(mockAssertIsolatedVmRuntimeAvailable.mock.invocationCallOrder[0]).toBeGreaterThan(
            mockExecuteStartupFullReset.mock.invocationCallOrder[0]
        )
        expect(mockAssertIsolatedVmRuntimeAvailable).toHaveBeenCalledTimes(1)
        expect(mockValidateRegisteredPlatformMigrations.mock.invocationCallOrder[0]).toBeGreaterThan(
            mockAssertIsolatedVmRuntimeAvailable.mock.invocationCallOrder[0]
        )
        expect(mockValidateRegisteredPlatformMigrations).toHaveBeenCalledTimes(1)
        expect(mockValidateRegisteredSystemAppDefinitions).toHaveBeenCalledTimes(1)
        expect(mockValidateRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledTimes(1)
        expect(mockValidateRegisteredSystemAppCompiledDefinitions).toHaveBeenCalledTimes(1)
        expect(mockGetKnex).toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPreludeMigrations).toHaveBeenCalledWith(
            mockKnex,
            expect.objectContaining({
                info: expect.any(Function),
                warn: expect.any(Function),
                error: expect.any(Function)
            })
        )
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledWith(mockKnex, {
            stage: 'target'
        })
        expect(mockRunRegisteredPlatformPostSchemaMigrations).toHaveBeenCalledWith(
            mockKnex,
            expect.objectContaining({
                info: expect.any(Function),
                warn: expect.any(Function),
                error: expect.any(Function)
            })
        )
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).toHaveBeenCalledWith(mockKnex, {
            stage: 'target'
        })
        expect(mockInspectLegacyFixedSchemaTables).toHaveBeenCalledWith(mockKnex)
        expect(mockInspectRegisteredSystemAppStructureMetadata).toHaveBeenCalledWith(mockKnex)
        expect(mockSyncRegisteredPlatformDefinitionsToObject).toHaveBeenCalledWith(
            mockKnex,
            expect.objectContaining({
                source: 'core-backend-initDatabase'
            })
        )
        expect(mockBootstrapStartupSuperuser).toHaveBeenCalledTimes(1)
        expect(mockBootstrapStartupSuperuser.mock.invocationCallOrder[0]).toBeGreaterThan(
            mockSyncRegisteredPlatformDefinitionsToObject.mock.invocationCallOrder[0]
        )
        expect(mockDestroyKnex).not.toHaveBeenCalled()
    })

    it('fails fast when modules runtime compatibility validation fails', async () => {
        mockAssertIsolatedVmRuntimeAvailable.mockRejectedValueOnce(new Error('isolated-vm bootstrap failed'))
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('isolated-vm bootstrap failed')

        expect(mockValidateRegisteredPlatformMigrations).not.toHaveBeenCalled()
        expect(mockGetKnex).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPreludeMigrations).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when platform migration validation is not ok', async () => {
        mockValidateRegisteredPlatformMigrations.mockReturnValue({
            ok: false,
            issues: [{ message: 'invalid migration registry' }]
        })
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('invalid migration registry')

        expect(mockRunRegisteredPlatformPreludeMigrations).not.toHaveBeenCalled()
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPostSchemaMigrations).not.toHaveBeenCalled()
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockBootstrapStartupSuperuser).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when registered system app definition validation is not ok', async () => {
        mockValidateRegisteredSystemAppDefinitions.mockReturnValue({
            ok: false,
            issues: [{ message: 'invalid system app manifest registry' }]
        })
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('invalid system app manifest registry')

        expect(mockRunRegisteredPlatformPreludeMigrations).not.toHaveBeenCalled()
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPostSchemaMigrations).not.toHaveBeenCalled()
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when registered system app schema generation plans are not ok', async () => {
        mockValidateRegisteredSystemAppSchemaGenerationPlans.mockReturnValue({
            ok: false,
            issues: ['profiles: invalid plan'],
            plans: []
        })
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('profiles: invalid plan')

        expect(mockRunRegisteredPlatformPreludeMigrations).not.toHaveBeenCalled()
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPostSchemaMigrations).not.toHaveBeenCalled()
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when registered system app compiled definitions are not ok', async () => {
        mockValidateRegisteredSystemAppCompiledDefinitions.mockReturnValue({
            ok: false,
            issues: ['profiles compiled artifacts are invalid'],
            artifactSets: []
        })
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('profiles compiled artifacts are invalid')

        expect(mockRunRegisteredPlatformPreludeMigrations).not.toHaveBeenCalled()
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPostSchemaMigrations).not.toHaveBeenCalled()
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when platform prelude migration execution throws', async () => {
        mockRunRegisteredPlatformPreludeMigrations.mockRejectedValue(new Error('platform migration failed'))
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('platform migration failed')

        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPostSchemaMigrations).not.toHaveBeenCalled()
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).not.toHaveBeenCalled()
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when fixed system app structure bootstrap throws after migrations succeed', async () => {
        mockBootstrapRegisteredSystemAppStructureMetadata.mockRejectedValue(new Error('fixed system app bootstrap failed'))
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('fixed system app bootstrap failed')

        expect(mockRunRegisteredPlatformPreludeMigrations).toHaveBeenCalledTimes(1)
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledTimes(1)
        expect(mockRunRegisteredPlatformPostSchemaMigrations).toHaveBeenCalledTimes(1)
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).toHaveBeenCalledTimes(1)
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when legacy fixed schema tables remain after bootstrap', async () => {
        mockInspectLegacyFixedSchemaTables.mockResolvedValue({
            ok: false,
            leftovers: [
                {
                    definitionKey: 'admin',
                    schemaName: 'admin',
                    legacyTableName: 'roles',
                    targetSchemaName: 'admin',
                    targetTableName: 'obj_roles',
                    legacyQualifiedName: 'admin.roles',
                    targetQualifiedName: 'admin.obj_roles'
                }
            ],
            issues: ['admin.roles must be reconciled to admin.obj_roles']
        })
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('Legacy fixed schema tables remain after bootstrap')

        expect(mockRunRegisteredPlatformPreludeMigrations).toHaveBeenCalledTimes(1)
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledTimes(1)
        expect(mockRunRegisteredPlatformPostSchemaMigrations).toHaveBeenCalledTimes(1)
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).toHaveBeenCalledTimes(1)
        expect(mockInspectLegacyFixedSchemaTables).toHaveBeenCalledTimes(1)
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when fixed system app structure metadata inspection is not ok', async () => {
        mockInspectRegisteredSystemAppStructureMetadata.mockResolvedValue({
            ok: false,
            issues: ['profiles: missing _app_components metadata for profiles.nickname'],
            entries: []
        })
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('Fixed system app structure metadata inspection failed')

        expect(mockRunRegisteredPlatformPreludeMigrations).toHaveBeenCalledTimes(1)
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledTimes(1)
        expect(mockRunRegisteredPlatformPostSchemaMigrations).toHaveBeenCalledTimes(1)
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).toHaveBeenCalledTimes(1)
        expect(mockInspectLegacyFixedSchemaTables).toHaveBeenCalledTimes(1)
        expect(mockInspectRegisteredSystemAppStructureMetadata).toHaveBeenCalledTimes(1)
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('fails fast when platform definition synchronization throws after migrations succeed', async () => {
        mockSyncRegisteredPlatformDefinitionsToObject.mockRejectedValue(new Error('definition sync failed'))
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('definition sync failed')

        expect(mockRunRegisteredPlatformPreludeMigrations).toHaveBeenCalledTimes(1)
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledTimes(1)
        expect(mockRunRegisteredPlatformPostSchemaMigrations).toHaveBeenCalledTimes(1)
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).toHaveBeenCalledTimes(1)
        expect(mockSyncRegisteredPlatformDefinitionsToObject).toHaveBeenCalledTimes(1)
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('skips object definition synchronization when the global object is disabled by config', async () => {
        mockIsGlobalMigrationObjectEnabled.mockReturnValue(false)
        const app = new App()

        await app.initDatabase()

        expect(mockRunRegisteredPlatformPreludeMigrations).toHaveBeenCalledTimes(1)
        expect(mockEnsureRegisteredSystemAppSchemaGenerationPlans).toHaveBeenCalledTimes(1)
        expect(mockRunRegisteredPlatformPostSchemaMigrations).toHaveBeenCalledTimes(1)
        expect(mockBootstrapRegisteredSystemAppStructureMetadata).toHaveBeenCalledTimes(1)
        expect(mockSyncRegisteredPlatformDefinitionsToObject).not.toHaveBeenCalled()
        expect(mockLogger.info).toHaveBeenCalledWith('[server]: Global migration object is disabled; skipping object definition sync')
        expect(mockDestroyKnex).not.toHaveBeenCalled()
    })

    it('fails fast when startup full reset throws', async () => {
        mockExecuteStartupFullReset.mockRejectedValueOnce(new Error('reset failed'))
        const app = new App()

        await expect(app.initDatabase()).rejects.toThrow('reset failed')

        expect(mockAssertIsolatedVmRuntimeAvailable).not.toHaveBeenCalled()
        expect(mockRunRegisteredPlatformPreludeMigrations).not.toHaveBeenCalled()
        expect(mockDestroyKnex).toHaveBeenCalledTimes(1)
        expect(mockLogger.error).toHaveBeenCalledWith('❌ [server]: Error during database initialization:', expect.any(Error))
    })

    it('passes force=true when _FORCE_DATABASE_RESET env is set', async () => {
        process.env._FORCE_DATABASE_RESET = 'true'
        process.env.FULL_DATABASE_RESET = 'false'

        const app = new App()
        await app.initDatabase()

        expect(mockExecuteStartupFullReset).toHaveBeenCalledWith({ force: true }, expect.any(Function))
    })

    it('does not pass force when _FORCE_DATABASE_RESET env is not set', async () => {
        delete process.env._FORCE_DATABASE_RESET
        process.env.FULL_DATABASE_RESET = 'false'

        const app = new App()
        await app.initDatabase()

        expect(mockExecuteStartupFullReset).toHaveBeenCalledWith(undefined, expect.any(Function))
    })

    it('does not pass force when _FORCE_DATABASE_RESET env is false', async () => {
        process.env._FORCE_DATABASE_RESET = 'false'
        process.env.FULL_DATABASE_RESET = 'false'

        const app = new App()
        await app.initDatabase()

        expect(mockExecuteStartupFullReset).toHaveBeenCalledWith(undefined, expect.any(Function))
    })
})
