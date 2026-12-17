const mockIsSuperuser = jest.fn(async () => false)
const mockGetGlobalRoleCodename = jest.fn(async () => null)
const mockHasSubjectPermission = jest.fn(async () => false)

jest.mock('@universo-react/admin-backend', () => ({
    __esModule: true,
    isSuperuser: (...args: unknown[]) => mockIsSuperuser(...args),
    getGlobalRoleCodename: (...args: unknown[]) => mockGetGlobalRoleCodename(...args),
    hasSubjectPermission: (...args: unknown[]) => mockHasSubjectPermission(...args)
}))

const mockClone = jest.fn(async () => undefined)
const mockDropSchema = jest.fn(async () => undefined)
const mockSchemaExists = jest.fn(async () => false)
const mockAcquireAdvisoryLock = jest.fn(async () => true)
const mockReleaseAdvisoryLock = jest.fn(async () => undefined)
const mockUuidToLockKey = jest.fn((value: string) => value)
const mockPoolKnexTransaction = jest.fn(async (cb: (trx: unknown) => Promise<unknown>) =>
    cb({
        raw: jest.fn(async () => undefined),
        withSchema: jest.fn(() => ({
            from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
            into: jest.fn(() => ({ insert: jest.fn(async () => undefined) }))
        }))
    })
)
const mockSoftDelete = jest.fn(async () => true)
const mockRestoreFromSnapshot = jest.fn(async () => undefined)
const mockRestoreFromSnapshotWithMappings = jest.fn(async () => ({
    entityIds: { '018f8a78-7b8f-7c1d-a111-222233334450': '018f8a78-7b8f-7c1d-a111-222233334451' },
    playCanvasProjectIds: { '018f8a78-7b8f-7c1d-a111-222233334452': '018f8a78-7b8f-7c1d-a111-222233334453' },
    playCanvasSceneIds: {},
    runtimeManifestChecksums: {}
}))
const mockLoadExactMetahubPublicationForkSnapshot = jest.fn()
const mockPersistMetahubPublicationForkOrigin = jest.fn(async () => ({ id: 'fork-origin-1' }))
const mockExportPlayCanvasSnapshotFromSchema = jest.fn(async () => ({
    schemaVersion: 1,
    projects: [
        {
            id: 'source-playcanvas-project-id',
            codename: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'pc_project' } } },
            displayName: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'PlayCanvas Project' } } },
            packageRef: {
                packageName: '@universo-react/playcanvas-editor-frontend',
                compatibilityStatus: 'compatible'
            },
            schemaVersion: '1',
            settings: {},
            defaultSceneId: null,
            publicationConfig: {}
        }
    ],
    scenes: [],
    assets: [],
    scriptAssets: [],
    sceneScriptBindings: [],
    generatedArtifacts: [],
    runtimeManifests: []
}))
const makePlayCanvasRestoreResult = (
    entries: Array<[string, string]> = [['source-playcanvas-project-id', 'target-playcanvas-project-id']]
) => ({
    projectIdMap: new Map(entries),
    sceneIdMap: new Map(),
    runtimeManifestChecksumMap: new Map()
})
const mockRestorePlayCanvasSnapshot = jest.fn(async () => makePlayCanvasRestoreResult())
const mockReplacePlayCanvasPublicationManifests = jest.fn(async () => undefined)
const mockSerializeMetahub = jest.fn(async () => ({
    version: 1,
    generatedAt: '2026-04-04T00:00:00.000Z',
    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
    entities: {}
}))
const mockCaptureMetahubPublicationSourceSnapshot = jest.fn(
    async (_executor: unknown, metahubId: string, userId: string, snapshot: Record<string, any>) => ({
        ...snapshot,
        sourceGraph: {
            schemaVersion: 1,
            sourceId: metahubId,
            namespace: 'metahub.imported-root',
            owner: { kind: 'user', id: userId },
            dependencies: []
        }
    })
)
const mockCalculateSnapshotHash = jest.fn(() => 'canonical-snapshot-hash')
const mockRefreshPlayCanvasRuntimeManifests = jest.fn(async () => undefined)
const mockAttachLayoutsToSnapshot = jest.fn(async () => undefined)
const mockAlignPlayCanvasRuntimeManifestBindings = jest.fn(() => undefined)
const mockCollectPlayCanvasRuntimeManifestProjectIds = jest.fn(() => [])
const mockCreateInitialBranch = jest.fn(async () => ({
    id: 'branch-main',
    metahubId: 'metahub-1',
    codename: 'main'
}))
const mockGetPoolExecutor = jest.fn()
const mockApplyRlsContext = jest.fn(async () => undefined)

jest.mock('@universo-react/database', () => ({
    __esModule: true,
    getKnex: jest.fn(() => ({})),
    getPoolExecutor: () => mockGetPoolExecutor(),
    qSchema: jest.requireActual('@universo-react/database').qSchema,
    qTable: jest.requireActual('@universo-react/database').qTable,
    qSchemaTable: jest.requireActual('@universo-react/database').qSchemaTable,
    qColumn: jest.requireActual('@universo-react/database').qColumn,
    createKnexExecutor: jest.requireActual('@universo-react/database').createKnexExecutor
}))

jest.mock('@universo-react/auth-backend', () => ({
    __esModule: true,
    applyRlsContext: (...args: unknown[]) => mockApplyRlsContext(...args)
}))

jest.mock('../../domains/ddl', () => ({
    __esModule: true,
    acquirePoolAdvisoryLock: (...args: unknown[]) => mockAcquireAdvisoryLock(...args),
    releasePoolAdvisoryLock: (...args: unknown[]) => mockReleaseAdvisoryLock(...args),
    uuidToLockKey: (...args: unknown[]) => mockUuidToLockKey(...args),
    getDDLServices: () => ({
        cloner: { clone: (...args: unknown[]) => mockClone(...args) },
        generator: {
            dropSchema: (...args: unknown[]) => mockDropSchema(...args),
            schemaExists: (...args: unknown[]) => mockSchemaExists(...args)
        }
    }),
    poolKnexTransaction: (cb: (trx: unknown) => Promise<unknown>) => mockPoolKnexTransaction(cb),
    createPoolSnapshotRestoreService: () => ({
        restoreFromSnapshot: (...args: unknown[]) => mockRestoreFromSnapshot(...args),
        restoreFromSnapshotWithMappings: (...args: unknown[]) => mockRestoreFromSnapshotWithMappings(...args)
    })
}))

jest.mock('../../domains/metahubs/services/MetahubPublicationForkService', () => ({
    __esModule: true,
    isMetahubPublicationForkError: () => false,
    loadExactMetahubPublicationForkSnapshot: (...args: unknown[]) => mockLoadExactMetahubPublicationForkSnapshot(...args)
}))

jest.mock('../../domains/metahubs/services/MetahubPublicationForkUpdateService', () => ({
    __esModule: true,
    persistMetahubPublicationForkOrigin: (...args: unknown[]) => mockPersistMetahubPublicationForkOrigin(...args)
}))

jest.mock('../../domains/branches/services/MetahubBranchesService', () => ({
    __esModule: true,
    MetahubBranchesService: jest.fn().mockImplementation(() => ({
        createInitialBranch: (...args: unknown[]) => mockCreateInitialBranch(...args)
    }))
}))

jest.mock('../../domains/publications/services/SnapshotSerializer', () => ({
    __esModule: true,
    SnapshotSerializer: jest.fn().mockImplementation(() => ({
        serializeMetahub: (...args: unknown[]) => mockSerializeMetahub(...args),
        calculateHash: (...args: unknown[]) => mockCalculateSnapshotHash(...args),
        refreshPlayCanvasRuntimeManifests: (...args: unknown[]) => mockRefreshPlayCanvasRuntimeManifests(...args)
    }))
}))

jest.mock('../../domains/publications/services/metahubPublicationSourceSnapshot', () => ({
    __esModule: true,
    ...jest.requireActual('../../domains/publications/services/metahubPublicationSourceSnapshot'),
    captureMetahubPublicationSourceSnapshot: (...args: any[]) => mockCaptureMetahubPublicationSourceSnapshot(...args)
}))

jest.mock('../../domains/shared/snapshotLayouts', () => ({
    __esModule: true,
    alignPlayCanvasRuntimeManifestBindings: (...args: unknown[]) => mockAlignPlayCanvasRuntimeManifestBindings(...args),
    attachLayoutsToSnapshot: (...args: unknown[]) => mockAttachLayoutsToSnapshot(...args),
    collectPlayCanvasRuntimeManifestProjectIds: (...args: unknown[]) => mockCollectPlayCanvasRuntimeManifestProjectIds(...args),
    validateSnapshotWidgetPlacements: (...args: unknown[]) =>
        jest.requireActual('../../domains/shared/snapshotLayouts').validateSnapshotWidgetPlacements(...args)
}))

const mockEnsureMetahubAccess = jest.fn(async () => ({
    membership: { id: 'membership-owner', role: 'owner', userId: 'test-user-id', metahubId: 'metahub-1', _uplCreatedAt: new Date() },
    entityId: 'metahub-1',
    metahubId: 'metahub-1',
    isSynthetic: false
}))

jest.mock('../../domains/shared/guards', () => ({
    __esModule: true,
    ensureMetahubAccess: (...args: any[]) => mockEnsureMetahubAccess(...args),
    ROLE_PERMISSIONS: {
        owner: { manageMetahub: true, manageMembers: true, deleteContent: true, editContent: true, viewContent: true },
        admin: { manageMetahub: true, manageMembers: true, deleteContent: true, editContent: true, viewContent: true },
        editor: { manageMetahub: false, manageMembers: false, deleteContent: false, editContent: true, viewContent: true },
        member: { manageMetahub: false, manageMembers: false, deleteContent: false, editContent: false, viewContent: true }
    },
    assertNotOwner: (membership: any, operation = 'modify') => {
        if (membership.role === 'owner') {
            const action = operation === 'modify' ? 'update role of' : 'remove'
            const err = new Error(`Cannot ${action} the owner of this metahub`) as any
            err.statusCode = 403
            throw err
        }
    },
    MetahubRole: {},
    getMetahubMembership: jest.fn(),
    assertPermission: jest.fn(),
    hasPermission: jest.fn()
}))

const mockFindMetahubById = jest.fn(async () => null)
const mockFindMetahubByCodename = jest.fn(async () => null)
const mockFindMetahubBySlug = jest.fn(async () => null)
const mockFindMetahubForUpdate = jest.fn(async () => null)
const mockListMetahubs = jest.fn(async () => ({ items: [], total: 0 }))
const mockCreateMetahub = jest.fn(async () => ({ id: 'mock-id' }))
const mockUpdateMetahub = jest.fn(async () => null)
const mockFindMetahubMembership = jest.fn(async () => null)
const mockFindMetahubMemberById = jest.fn(async () => null)
const mockListMetahubMembers = jest.fn(async () => ({ items: [], total: 0 }))
const mockAddMetahubMember = jest.fn(async () => ({ id: 'membership-new' }))
const mockUpdateMetahubMember = jest.fn(async () => null)
const mockRemoveMetahubMember = jest.fn(async () => undefined)
const mockCountMetahubMembers = jest.fn(async () => 0)
const mockCreatePublication = jest.fn(async () => ({ id: 'pub-1' }))
const mockCreatePublicationVersion = jest.fn(async () => ({ id: 'version-1', versionNumber: 1 }))
const mockFindPublicationById = jest.fn(async () => null)
const mockFindPublicationVersionById = jest.fn(async () => null)
const mockCreateMetahubSourceDependency = jest.fn(async () => ({ id: 'source-dependency-new' }))
const mockInsertMetahubSourceDependencyAudit = jest.fn(async () => undefined)
const mockListMetahubSourceDependencies = jest.fn(async () => [])
const mockLockMetahubSourceGraph = jest.fn(async () => undefined)
const mockCopyMetahubPackages = jest.fn(async () => 0)
const mockFindBranchByIdAndMetahub = jest.fn(async () => null)
const mockFindBranchesByMetahub = jest.fn(async () => [])
const mockCreateBranch = jest.fn(async () => ({ id: 'branch-new' }))
const mockCountBranches = jest.fn(async () => 0)
const mockFindTemplateByIdNotDeleted = jest.fn(async () => null)
const mockFindTemplateByCodename = jest.fn(async () => null)
const mockDeleteMetahubTree = jest.fn(async () => undefined)
const mockDeletePlayCanvasMetahubTree = jest.fn(async () => undefined)
const mockCopyModuleSourceTree = jest.fn(async () => undefined)

const registeredTransactionOutcomeHooks: Array<{ hook: DbTransactionOutcomeHook; key?: string }> = []
const mockRegisterTransactionOutcomeHook = jest.fn((hook: DbTransactionOutcomeHook, key?: string) => {
    if (key && registeredTransactionOutcomeHooks.some((registered) => registered.key === key)) return
    registeredTransactionOutcomeHooks.push({ hook, ...(key ? { key } : {}) })
})

const finalizeRegisteredTransactionOutcomeHooks = async (outcome: DbTransactionOutcome): Promise<void> => {
    const hooks = registeredTransactionOutcomeHooks.splice(0)
    for (const { hook } of hooks) await hook(outcome)
}

jest.mock('../../persistence', () => ({
    __esModule: true,
    findMetahubById: (...args: any[]) => mockFindMetahubById(...args),
    findMetahubByCodename: (...args: any[]) => mockFindMetahubByCodename(...args),
    findMetahubBySlug: (...args: any[]) => mockFindMetahubBySlug(...args),
    findMetahubForUpdate: (...args: any[]) => mockFindMetahubForUpdate(...args),
    listMetahubs: (...args: any[]) => mockListMetahubs(...args),
    createMetahub: (...args: any[]) => mockCreateMetahub(...args),
    updateMetahub: (...args: any[]) => mockUpdateMetahub(...args),
    findMetahubMembership: (...args: any[]) => mockFindMetahubMembership(...args),
    findMetahubMemberById: (...args: any[]) => mockFindMetahubMemberById(...args),
    listMetahubMembers: (...args: any[]) => mockListMetahubMembers(...args),
    addMetahubMember: (...args: any[]) => mockAddMetahubMember(...args),
    updateMetahubMember: (...args: any[]) => mockUpdateMetahubMember(...args),
    removeMetahubMember: (...args: any[]) => mockRemoveMetahubMember(...args),
    countMetahubMembers: (...args: any[]) => mockCountMetahubMembers(...args),
    findBranchByIdAndMetahub: (...args: any[]) => mockFindBranchByIdAndMetahub(...args),
    findBranchesByMetahub: (...args: any[]) => mockFindBranchesByMetahub(...args),
    createBranch: (...args: any[]) => mockCreateBranch(...args),
    countBranches: (...args: any[]) => mockCountBranches(...args),
    findTemplateByIdNotDeleted: (...args: any[]) => mockFindTemplateByIdNotDeleted(...args),
    findTemplateByCodename: (...args: any[]) => mockFindTemplateByCodename(...args),
    softDelete: (...args: any[]) => mockSoftDelete(...args),
    createPublication: (...args: any[]) => mockCreatePublication(...args),
    createPublicationVersion: (...args: any[]) => mockCreatePublicationVersion(...args),
    findPublicationById: (...args: any[]) => mockFindPublicationById(...args),
    findPublicationVersionById: (...args: any[]) => mockFindPublicationVersionById(...args),
    createMetahubSourceDependency: (...args: any[]) => mockCreateMetahubSourceDependency(...args),
    insertMetahubSourceDependencyAudit: (...args: any[]) => mockInsertMetahubSourceDependencyAudit(...args),
    listMetahubSourceDependencies: (...args: any[]) => mockListMetahubSourceDependencies(...args),
    lockMetahubSourceGraph: (...args: any[]) => mockLockMetahubSourceGraph(...args),
    copyMetahubPackages: (...args: any[]) => mockCopyMetahubPackages(...args)
}))

jest.mock('../../domains/modules/services/ModuleSourceFileService', () => ({
    __esModule: true,
    ModuleSourceFileService: jest.fn().mockImplementation(() => ({
        copyTree: (...args: unknown[]) => mockCopyModuleSourceTree(...args),
        deleteMetahubTree: (...args: unknown[]) => mockDeleteMetahubTree(...args)
    }))
}))

jest.mock('../../domains/playcanvas-projects/services/PlayCanvasProjectFileService', () => ({
    __esModule: true,
    PlayCanvasProjectFileService: jest.fn().mockImplementation(() => ({
        deleteMetahubTree: (...args: unknown[]) => mockDeletePlayCanvasMetahubTree(...args)
    }))
}))

jest.mock('../../domains/playcanvas-projects/services/PlayCanvasProjectSnapshotService', () => ({
    __esModule: true,
    PlayCanvasProjectSnapshotService: jest.fn().mockImplementation(() => ({
        exportSnapshotFromSchema: (...args: unknown[]) => mockExportPlayCanvasSnapshotFromSchema(...args),
        restoreSnapshot: (...args: unknown[]) => mockRestorePlayCanvasSnapshot(...args)
    }))
}))

jest.mock('../../domains/playcanvas-projects/services/playCanvasProjectsStore', () => ({
    __esModule: true,
    replacePlayCanvasPublicationManifests: (...args: unknown[]) => mockReplacePlayCanvasPublicationManifests(...args)
}))

import type { Request, Response, NextFunction } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbTransactionOutcome, DbTransactionOutcomeHook } from '@universo-react/utils/database'
const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')

import { createMetahubsRoutes } from '../../domains/metahubs/routes/metahubsRoutes'
import { createMetahubsController } from '../../domains/metahubs/controllers/metahubsController'
import { MetahubSchemaService } from '../../domains/metahubs/services/MetahubSchemaService'
import { testCodenameVlc } from '../utils/codenameTestHelpers'
import { buildSnapshotEnvelope, buildVLC, computeSnapshotHash } from '@universo-react/utils'
import { createLocalizedContent } from '@universo-react/utils/vlc'

describe('Metahubs Routes', () => {
    const ensureAuth = (req: Request, _res: Response, next: NextFunction) => {
        ;(req as any).user = { id: 'test-user-id' }
        next()
    }

    // Mock rate limiters (no-op middleware for tests)
    const mockRateLimiter: RateLimitRequestHandler = ((_req: Request, _res: Response, next: NextFunction) => {
        next()
    }) as RateLimitRequestHandler

    // Error handler middleware for http-errors compatibility
    const errorHandler = (err: any, _req: Request, res: Response, _next: NextFunction) => {
        // Don't send if headers already sent
        if (res.headersSent) {
            return _next(err)
        }
        // Handle http-errors (from createError) - extract statusCode/status
        const statusCode = err.statusCode || err.status || 500
        const message = err.message || 'Internal Server Error'
        res.status(statusCode).json({ error: message })
    }

    let mockExec: any

    // Helper to build Express app with error handler
    const buildApp = () => {
        const app = express()
        app.use(express.json())
        app.use(
            '/',
            createMetahubsRoutes(ensureAuth, () => mockExec as any, mockRateLimiter, mockRateLimiter, mockRateLimiter)
        )
        app.use(errorHandler) // Must be after routes to catch errors from asyncHandler
        return app
    }

    beforeEach(() => {
        jest.clearAllMocks()
        mockFindMetahubById.mockReset().mockResolvedValue(null)
        mockListMetahubSourceDependencies.mockReset().mockResolvedValue([])
        mockLockMetahubSourceGraph.mockReset().mockResolvedValue(undefined)
        mockFindBranchByIdAndMetahub.mockReset().mockResolvedValue(null)
        jest.spyOn(MetahubSchemaService.prototype, 'rewriteBaselineMigrationVersion').mockResolvedValue(undefined)
        jest.spyOn(MetahubSchemaService.prototype, 'resolvePublicStructureVersion').mockImplementation(
            async (_schemaName, fallbackVersion) => {
                if (typeof fallbackVersion === 'string' && fallbackVersion.trim()) {
                    return fallbackVersion
                }

                switch (fallbackVersion) {
                    case 1:
                        return '0.1.0'
                    default:
                        return '0.1.0'
                }
            }
        )
        mockIsSuperuser.mockResolvedValue(false)
        mockGetGlobalRoleCodename.mockResolvedValue(null)
        mockHasSubjectPermission.mockResolvedValue(false)
        mockClone.mockClear()
        mockDropSchema.mockClear()
        mockSchemaExists.mockResolvedValue(false)
        mockAcquireAdvisoryLock.mockResolvedValue(true)
        mockReleaseAdvisoryLock.mockResolvedValue(undefined)
        mockPoolKnexTransaction.mockClear()
        mockUuidToLockKey.mockImplementation((value: string) => value)
        mockSoftDelete.mockResolvedValue(true)
        mockCopyMetahubPackages.mockResolvedValue(0)
        mockDeleteMetahubTree.mockResolvedValue(undefined)
        mockDeletePlayCanvasMetahubTree.mockResolvedValue(undefined)
        mockCopyModuleSourceTree.mockResolvedValue(undefined)
        registeredTransactionOutcomeHooks.length = 0
        mockRegisterTransactionOutcomeHook.mockClear()
        mockReplacePlayCanvasPublicationManifests.mockClear()
        mockReplacePlayCanvasPublicationManifests.mockResolvedValue(undefined)
        mockExportPlayCanvasSnapshotFromSchema.mockClear()
        mockRestorePlayCanvasSnapshot.mockClear()
        mockRestoreFromSnapshotWithMappings.mockClear()
        mockLoadExactMetahubPublicationForkSnapshot.mockReset()
        mockPersistMetahubPublicationForkOrigin.mockReset().mockResolvedValue({ id: 'fork-origin-1' })
        mockRefreshPlayCanvasRuntimeManifests.mockClear()
        mockExportPlayCanvasSnapshotFromSchema.mockResolvedValue({
            schemaVersion: 1,
            projects: [
                {
                    id: 'source-playcanvas-project-id',
                    codename: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'pc_project' } } },
                    displayName: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'PlayCanvas Project' } } },
                    packageRef: {
                        packageName: '@universo-react/playcanvas-editor-frontend',
                        compatibilityStatus: 'compatible'
                    },
                    schemaVersion: '1',
                    settings: {},
                    defaultSceneId: null,
                    publicationConfig: {}
                }
            ],
            scenes: [],
            assets: [],
            scriptAssets: [],
            sceneScriptBindings: [],
            generatedArtifacts: [],
            runtimeManifests: []
        })
        mockRestorePlayCanvasSnapshot.mockResolvedValue(makePlayCanvasRestoreResult())
        mockSerializeMetahub.mockResolvedValue({
            version: 1,
            generatedAt: '2026-04-04T00:00:00.000Z',
            metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
            entities: {}
        })
        mockCalculateSnapshotHash.mockReturnValue('canonical-snapshot-hash')
        mockAttachLayoutsToSnapshot.mockResolvedValue(undefined)
        mockCreateInitialBranch.mockResolvedValue({
            id: 'branch-main',
            metahubId: 'metahub-1',
            codename: 'main'
        })
        mockExec = {
            query: jest.fn(async (sql: string) =>
                sql.includes('uuid_generate_v7') ? [{ id: '018f8a78-7b8f-7c1d-a111-222233334444' }] : []
            ),
            transaction: jest.fn(async (cb: any) =>
                cb({ query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false })
            ),
            registerTransactionOutcomeHook: mockRegisterTransactionOutcomeHook,
            isReleased: () => false
        }
        mockGetPoolExecutor.mockReturnValue(mockExec)
        mockApplyRlsContext.mockResolvedValue(undefined)
        mockEnsureMetahubAccess.mockResolvedValue({
            membership: {
                id: 'membership-owner',
                role: 'owner',
                userId: 'test-user-id',
                metahubId: 'metahub-1',
                _uplCreatedAt: new Date()
            },
            entityId: 'metahub-1',
            metahubId: 'metahub-1',
            isSynthetic: false
        })
    })

    afterEach(() => {
        jest.restoreAllMocks()
    })

    describe('GET /metahubs', () => {
        it('should load codename defaults from the pool executor instead of request-scoped RLS context', async () => {
            const requestScopedQuery = jest.fn(async () => {
                throw new Error('RLS denied')
            })

            mockExec.query.mockImplementation(async (sql: string) => {
                expect(sql).toContain('_upl_deleted = false')
                expect(sql).toContain('_app_deleted = false')

                return [
                    {
                        key: 'codenameLocalizedEnabled',
                        value: { _value: false }
                    }
                ]
            })

            const app = express()
            app.use(express.json())
            app.use((req: Request, _res: Response, next: NextFunction) => {
                ;(req as any).dbContext = {
                    session: {
                        query: requestScopedQuery,
                        isReleased: () => false
                    },
                    executor: {
                        query: requestScopedQuery,
                        transaction: jest.fn(async () => undefined),
                        isReleased: () => false
                    },
                    isReleased: () => false,
                    query: requestScopedQuery
                }
                next()
            })
            app.use(
                '/',
                createMetahubsRoutes(ensureAuth, () => mockExec as any, mockRateLimiter, mockRateLimiter, mockRateLimiter)
            )
            app.use(errorHandler)

            const response = await request(app).get('/metahubs/codename-defaults').expect(200)

            expect(response.body).toMatchObject({
                success: true,
                data: expect.objectContaining({
                    localizedEnabled: false
                })
            })
            expect(requestScopedQuery).not.toHaveBeenCalled()
            expect(mockExec.query).toHaveBeenCalled()
        })

        it('should ignore soft-deleted legacy settings rows when loading codename defaults', async () => {
            mockExec.query.mockImplementation(async (sql: string) => {
                expect(sql).toContain('_upl_deleted = false')
                expect(sql).toContain('_app_deleted = false')

                return [
                    {
                        key: 'codenameLocalizedEnabled',
                        value: { _value: false }
                    }
                ]
            })

            const response = await request(buildApp()).get('/metahubs/codename-defaults').expect(200)

            expect(response.body).toMatchObject({
                success: true,
                data: expect.objectContaining({
                    localizedEnabled: false
                })
            })
        })

        it('should return empty array for user with no metahubs', async () => {
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            const response = await request(app).get('/metahubs').expect(200)

            expect(response.body).toMatchObject({
                items: [],
                total: 0,
                limit: 100,
                offset: 0
            })
        })

        it('should return metahubs with counts for authenticated user', async () => {
            const mockMetahubs = [
                {
                    id: 'metahub-1',
                    name: 'Test Metahub',
                    description: 'Test Description',
                    codename: null,
                    slug: null,
                    isPublic: false,
                    templateId: null,
                    templateVersionId: null,
                    defaultBranchId: 'branch-main',
                    _uplVersion: 1,
                    _uplCreatedAt: new Date('2025-01-01'),
                    _uplUpdatedAt: new Date('2025-01-02'),
                    membershipRole: 'owner',
                    membersCount: 0
                }
            ]

            mockListMetahubs.mockResolvedValue({ items: mockMetahubs, total: 1 })
            mockFindBranchByIdAndMetahub.mockResolvedValue({
                id: 'branch-main',
                metahubId: 'metahub-1',
                schemaName: 'mhb_019c4c15185c78f5a2e4f3c9a6aa3d40_b1'
            })
            mockExec.query.mockImplementation(async (sql: string) => {
                if (sql.includes(`FROM "mhb_019c4c15185c78f5a2e4f3c9a6aa3d40_b1"._mhb_objects`) && sql.includes('GROUP BY kind')) {
                    return [
                        { kind: 'hub', count: 2 },
                        { kind: 'object', count: 5 }
                    ]
                }

                return []
            })

            const app = buildApp()

            const response = await request(app).get('/metahubs').expect(200)

            expect(response.body.items).toHaveLength(1)
            expect(response.body.items[0]).toMatchObject({
                id: 'metahub-1',
                name: 'Test Metahub',
                description: 'Test Description',
                treeEntitiesCount: 2,
                objectCollectionsCount: 5,
                membersCount: 0
            })
            expect(response.body.items[0]).toHaveProperty('createdAt')
            expect(response.body.items[0]).toHaveProperty('updatedAt')
            expect(response.body).toMatchObject({ total: 1, limit: 100, offset: 0 })

            const countsSql = mockExec.query.mock.calls
                .map(([sql]: [string]) => sql)
                .find((sql: string) => sql.includes(`FROM "mhb_019c4c15185c78f5a2e4f3c9a6aa3d40_b1"._mhb_objects`))

            expect(countsSql).toContain(`_upl_deleted = false`)
            expect(countsSql).toContain(`_mhb_deleted = false`)
            expect(countsSql).toContain('GROUP BY kind')
        })

        it('should handle pagination parameters correctly', async () => {
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            await request(app).get('/metahubs?limit=5&offset=10&sortBy=name&sortOrder=asc').expect(200)

            expect(mockListMetahubs).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ limit: 5, offset: 10, sortBy: 'name', sortOrder: 'asc' })
            )
        })

        it('should validate pagination parameters', async () => {
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            // Test 1: Negative offset is rejected by validation
            await request(app).get('/metahubs?offset=-5').expect(400)

            // Test 2: Limit over 1000 is rejected by validation
            await request(app).get('/metahubs?limit=2000').expect(400)

            // Test 3: Valid params pass through
            await request(app).get('/metahubs?limit=50&offset=10').expect(200)
            expect(mockListMetahubs).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ limit: 50, offset: 10 }))
        })

        it('should use default pagination when no parameters provided', async () => {
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            await request(app).get('/metahubs').expect(200)

            // Should use defaults: limit=100, offset=0, orderBy updatedAt DESC
            expect(mockListMetahubs).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ limit: 100, offset: 0, sortBy: 'updated', sortOrder: 'desc' })
            )
        })

        it('should ignore showAll for non-superusers even if a global metahubs permission exists', async () => {
            mockHasSubjectPermission.mockResolvedValueOnce(true)
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            await request(app).get('/metahubs?showAll=true').expect(200)

            expect(mockListMetahubs).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ showAll: false }))
        })

        it('should allow showAll only for superusers', async () => {
            mockIsSuperuser.mockResolvedValueOnce(true)
            mockGetGlobalRoleCodename.mockResolvedValueOnce('Superuser')
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            await request(app).get('/metahubs?showAll=true').expect(200)

            expect(mockListMetahubs).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ showAll: true }))
        })

        it('should correctly parse showAll=false for superusers (not coerce string "false" to true)', async () => {
            mockIsSuperuser.mockResolvedValueOnce(true)
            mockGetGlobalRoleCodename.mockResolvedValueOnce('Superuser')
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            await request(app).get('/metahubs?showAll=false').expect(200)

            expect(mockListMetahubs).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ showAll: false }))
        })

        it('should return 401 when user is not authenticated', async () => {
            const noAuthMiddleware = (_req: Request, _res: Response, next: NextFunction) => {
                // No user set in request
                next()
            }

            // Special case: test with noAuthMiddleware
            const app = express()
            app.use(express.json())
            app.use(
                '/',
                createMetahubsRoutes(noAuthMiddleware, () => mockExec as any, mockRateLimiter, mockRateLimiter, mockRateLimiter)
            )
            app.use(errorHandler)

            await request(app).get('/metahubs').expect(401)
        })

        it('should handle database errors gracefully', async () => {
            mockListMetahubs.mockRejectedValue(new Error('Database connection failed'))

            const app = buildApp()

            const response = await request(app).get('/metahubs').expect(500)

            expect(response.body).toMatchObject({ error: 'Database connection failed' })
        })

        it('should filter by search query (case-insensitive)', async () => {
            const mockMetahubs = [
                {
                    id: 'metahub-1',
                    name: 'Test Metahub',
                    description: 'A test description',
                    codename: null,
                    slug: null,
                    isPublic: false,
                    templateId: null,
                    templateVersionId: null,
                    _uplVersion: 1,
                    _uplCreatedAt: new Date(),
                    _uplUpdatedAt: new Date(),
                    membershipRole: 'owner',
                    membersCount: 0
                }
            ]

            mockListMetahubs.mockResolvedValue({ items: mockMetahubs, total: 1 })

            const app = buildApp()

            await request(app).get('/metahubs?search=test').expect(200)

            expect(mockListMetahubs).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ search: 'test' }))
        })

        it('should set correct pagination headers', async () => {
            const mockMetahubs = [
                {
                    id: 'metahub-1',
                    name: 'Test Metahub',
                    description: 'Test Description',
                    codename: null,
                    slug: null,
                    isPublic: false,
                    templateId: null,
                    templateVersionId: null,
                    _uplVersion: 1,
                    _uplCreatedAt: new Date('2025-01-01'),
                    _uplUpdatedAt: new Date('2025-01-02'),
                    membershipRole: 'owner',
                    membersCount: 0
                }
            ]

            mockListMetahubs.mockResolvedValue({ items: mockMetahubs, total: 1 })

            const app = buildApp()

            await request(app)
                .get('/metahubs?limit=50&offset=25')
                .expect(200)
                .expect((res) => {
                    expect(res.body).toMatchObject({ limit: 50, offset: 25, total: 1 })
                })
        })
    })

    // NOTE: Entity instance CRUD, metadata, and child-resource routes are tested
    // in entityInstancesRoutes.test.ts under the entity-first architecture.

    describe('POST /metahub/:metahubId/copy', () => {
        it('should copy metahub with default branch and access rules', async () => {
            mockFindMetahubById
                .mockResolvedValueOnce({
                    id: 'metahub-1',
                    codename: 'source-hub',
                    slug: 'source-hub',
                    isPublic: false,
                    defaultBranchId: 'branch-1',
                    templateId: null,
                    templateVersionId: null,
                    name: {
                        _schema: 'v1',
                        _primary: 'en',
                        locales: { en: { content: 'Source Metahub' }, ru: { content: 'Исходный метахаб' } }
                    },
                    description: null
                })
                .mockResolvedValueOnce({
                    id: '018f8a78-7b8f-7c1d-a111-222233334444',
                    codename: 'source-hub-copy',
                    slug: 'source-hub-copy',
                    isPublic: false,
                    name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Source Metahub (copy)' } } },
                    description: null,
                    _uplVersion: 1,
                    _uplCreatedAt: new Date(),
                    _uplUpdatedAt: new Date()
                })

            mockFindBranchesByMetahub.mockResolvedValue([
                {
                    id: 'branch-1',
                    metahubId: 'metahub-1',
                    sourceBranchId: null,
                    branchNumber: 1,
                    codename: 'main',
                    schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                    structureVersion: '0.1.0',
                    lastTemplateVersionId: 'tpl-v100',
                    lastTemplateVersionLabel: '0.1.0',
                    lastTemplateSyncedAt: new Date('2026-02-12T11:00:00.000Z'),
                    name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Main' } } },
                    description: null,
                    _uplDeleted: false,
                    _mhbDeleted: false
                },
                {
                    id: 'branch-2',
                    metahubId: 'metahub-1',
                    sourceBranchId: 'branch-1',
                    branchNumber: 2,
                    codename: 'feature',
                    schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b2',
                    structureVersion: '0.1.0',
                    lastTemplateVersionId: 'tpl-v100',
                    lastTemplateVersionLabel: '0.1.0',
                    lastTemplateSyncedAt: new Date('2026-02-12T11:00:00.000Z'),
                    name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Feature' } } },
                    description: null,
                    _uplDeleted: false,
                    _mhbDeleted: false
                }
            ])

            mockFindMetahubByCodename.mockResolvedValue(null)
            mockFindMetahubBySlug.mockResolvedValue(null)

            mockCreateMetahub.mockResolvedValue({
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                codename: 'SourceHubCopy',
                slug: 'source-hub-copy',
                name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Source Metahub (copy)' } } },
                description: null,
                isPublic: false,
                templateId: null,
                templateVersionId: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            })

            mockCreateBranch.mockImplementation(
                async (_tx: unknown, input: { branchNumber: number; codename: unknown; schemaName: string }) => ({
                    id: input.branchNumber === 1 ? 'new-branch-1' : 'new-branch-2',
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    codename: input.codename,
                    schemaName: input.schemaName
                })
            )
            mockRestorePlayCanvasSnapshot
                .mockResolvedValueOnce(makePlayCanvasRestoreResult([['source-playcanvas-project-id', 'target-default-branch-project-id']]))
                .mockResolvedValueOnce(makePlayCanvasRestoreResult([['source-playcanvas-project-id', 'target-feature-branch-project-id']]))

            mockAddMetahubMember.mockResolvedValue({
                id: 'membership-new',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                userId: 'test-user-id',
                role: 'owner'
            })

            mockExec.query.mockImplementation(async (sql: string) => {
                if (sql.includes('uuid_generate_v7')) return [{ id: '018f8a78-7b8f-7c1d-a111-222233334444' }]
                return []
            })

            const txQuery = jest.fn(async (sql: string) => {
                if (sql.includes('FROM metahubs.rel_metahub_users')) {
                    return [
                        {
                            userId: 'source-owner-id',
                            role: 'owner',
                            comment: null,
                            activeBranchId: 'branch-1'
                        }
                    ]
                }
                return []
            })
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: txQuery, transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()

            const response = await request(app)
                .post('/metahub/metahub-1/copy')
                .send({
                    name: { en: 'Source Metahub (copy)' },
                    codename: testCodenameVlc('source-hub-copy'),
                    copyDefaultBranchOnly: false,
                    copyAccess: true
                })
                .expect(201)

            expect(response.body.id).toBe('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockClone).toHaveBeenCalledTimes(2)
            expect(mockClone).toHaveBeenCalledWith(
                expect.objectContaining({
                    sourceSchema: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                    targetSchema: 'mhb_018f8a787b8f7c1da111222233334444_b1',
                    copyData: true
                })
            )
            expect(mockCreateBranch).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    lastTemplateVersionId: 'tpl-v100',
                    lastTemplateVersionLabel: '0.1.0'
                })
            )
            expect(mockAddMetahubMember).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    userId: 'test-user-id',
                    role: 'owner'
                })
            )
            expect(mockAddMetahubMember).toHaveBeenNthCalledWith(
                2,
                expect.anything(),
                expect.objectContaining({
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    userId: 'source-owner-id',
                    role: 'admin',
                    activeBranchId: 'new-branch-1'
                })
            )
            expect(mockCopyMetahubPackages).toHaveBeenCalledWith(expect.anything(), {
                sourceMetahubId: 'metahub-1',
                targetMetahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                userId: 'test-user-id'
            })
            expect(mockExportPlayCanvasSnapshotFromSchema).toHaveBeenCalledWith('metahub-1', 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1')
            expect(mockRestorePlayCanvasSnapshot).toHaveBeenCalledWith(
                expect.objectContaining({
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    schemaName: 'mhb_018f8a787b8f7c1da111222233334444_b1'
                })
            )
            expect(txQuery).toHaveBeenCalledWith(expect.stringContaining('playcanvasProject,defaultProjectId'), [
                '018f8a78-7b8f-7c1d-a111-222233334444',
                'target-default-branch-project-id',
                'test-user-id',
                'source-playcanvas-project-id'
            ])
            expect(mockClone).toHaveBeenCalledWith(
                expect.objectContaining({
                    targetSchema: 'mhb_018f8a787b8f7c1da111222233334444_b1',
                    dropTargetSchemaIfExists: false,
                    createTargetSchema: false
                })
            )
            expect(mockAcquireAdvisoryLock).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockReleaseAdvisoryLock).not.toHaveBeenCalled()
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            await finalizeRegisteredTransactionOutcomeHooks({ status: 'committed' })
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockDropSchema).not.toHaveBeenCalled()
            expect(mockReleaseAdvisoryLock).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
        })

        it('continues copy when a source branch has no PlayCanvas project snapshot', async () => {
            mockFindMetahubById.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub',
                slug: 'source-hub',
                isPublic: false,
                defaultBranchId: 'branch-1',
                templateId: null,
                templateVersionId: null,
                name: {
                    _schema: 'v1',
                    _primary: 'en',
                    locales: { en: { content: 'Source Metahub' } }
                },
                description: null
            })
            mockFindBranchesByMetahub.mockResolvedValue([
                {
                    id: 'branch-1',
                    metahubId: 'metahub-1',
                    sourceBranchId: null,
                    branchNumber: 1,
                    codename: 'main',
                    schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                    structureVersion: '0.1.0',
                    lastTemplateVersionId: 'tpl-v100',
                    lastTemplateVersionLabel: '0.1.0',
                    lastTemplateSyncedAt: new Date('2026-02-12T11:00:00.000Z'),
                    name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Main' } } },
                    description: null,
                    _uplDeleted: false,
                    _mhbDeleted: false
                }
            ])
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockFindMetahubBySlug.mockResolvedValue(null)
            mockCreateMetahub.mockResolvedValue({
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                codename: 'SourceHubCopy',
                slug: 'source-hub-copy',
                name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Source Metahub (copy)' } } },
                description: null,
                isPublic: false,
                templateId: null,
                templateVersionId: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            })
            mockExportPlayCanvasSnapshotFromSchema.mockResolvedValueOnce(undefined)
            mockRestorePlayCanvasSnapshot.mockResolvedValueOnce(makePlayCanvasRestoreResult([]))
            mockExec.query.mockImplementation(async (sql: string) => {
                if (sql.includes('uuid_generate_v7')) return [{ id: '018f8a78-7b8f-7c1d-a111-222233334444' }]
                return []
            })

            const app = buildApp()

            await request(app)
                .post('/metahub/metahub-1/copy')
                .send({
                    name: { en: 'Source Metahub (copy)' },
                    codename: testCodenameVlc('source-hub-copy'),
                    copyDefaultBranchOnly: true
                })
                .expect(201)

            expect(mockRestorePlayCanvasSnapshot).toHaveBeenCalledWith(
                expect.objectContaining({
                    snapshot: undefined
                })
            )
            expect(mockCopyMetahubPackages).toHaveBeenCalledWith(expect.anything(), {
                sourceMetahubId: 'metahub-1',
                targetMetahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                userId: 'test-user-id'
            })
        })

        it('persists the exact publication fork origin with SnapshotRestoreService ID mappings', async () => {
            const targetMetahubId = '018f8a78-7b8f-7c1d-a111-222233334444'
            const targetBranchId = '018f8a78-7b8f-7c1d-a111-222233334455'
            const publicationId = '018f8a78-7b8f-7c1d-a111-222233334456'
            const publicationVersionId = '018f8a78-7b8f-7c1d-a111-222233334457'
            const snapshotHash = 'a'.repeat(64)
            const restoreIdMaps = {
                entityIds: { '018f8a78-7b8f-7c1d-a111-222233334450': '018f8a78-7b8f-7c1d-a111-222233334451' },
                playCanvasProjectIds: { '018f8a78-7b8f-7c1d-a111-222233334452': '018f8a78-7b8f-7c1d-a111-222233334453' },
                playCanvasSceneIds: {},
                runtimeManifestChecksums: {}
            }
            const sourceMetahub = {
                id: 'metahub-1',
                codename: 'source-hub',
                slug: 'source-hub',
                isPublic: false,
                defaultBranchId: 'branch-1',
                templateId: null,
                templateVersionId: null,
                name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Source Metahub' } } },
                description: null
            }
            const copiedMetahub = {
                id: targetMetahubId,
                defaultBranchId: targetBranchId,
                codename: 'source-hub-copy',
                slug: 'source-hub-copy',
                isPublic: false,
                name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Source Metahub (copy)' } } },
                description: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            }
            const sourceBranch = {
                id: 'branch-1',
                metahubId: 'metahub-1',
                sourceBranchId: null,
                branchNumber: 1,
                codename: 'main',
                schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                structureVersion: '0.1.0',
                lastTemplateVersionId: null,
                lastTemplateVersionLabel: null,
                lastTemplateSyncedAt: null,
                name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Main' } } },
                description: null,
                _uplDeleted: false,
                _mhbDeleted: false
            }
            const targetBranch = { ...sourceBranch, id: targetBranchId, metahubId: targetMetahubId, _uplVersion: 1 }

            mockFindMetahubById.mockImplementation(async (_executor: unknown, metahubId: string) =>
                metahubId === 'metahub-1' ? sourceMetahub : copiedMetahub
            )
            mockFindBranchesByMetahub.mockResolvedValue([sourceBranch])
            mockFindBranchByIdAndMetahub.mockResolvedValue(targetBranch)
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockFindMetahubBySlug.mockResolvedValue(null)
            mockCreateMetahub.mockResolvedValue(copiedMetahub)
            mockCreateBranch.mockResolvedValue(targetBranch)
            mockLoadExactMetahubPublicationForkSnapshot.mockResolvedValue({
                sourceMetahubId: 'metahub-1',
                sourceBranchId: 'branch-1',
                publicationId,
                publicationVersionId,
                publicationVersionNumber: 8,
                snapshotHash,
                snapshot: {
                    version: 1,
                    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                    generatedAt: '2026-12-01T00:00:00.000Z',
                    metahubId: 'metahub-1',
                    entities: {}
                },
                sourceGraph: null
            })
            mockRestoreFromSnapshotWithMappings.mockResolvedValue(restoreIdMaps)
            mockExec.query.mockImplementation(async (sql: string) => (sql.includes('uuid_generate_v7') ? [{ id: targetMetahubId }] : []))
            const initializeSchema = jest.spyOn(MetahubSchemaService.prototype, 'initializeSchema').mockResolvedValue(undefined)

            await request(buildApp())
                .post('/metahub/metahub-1/copy')
                .send({
                    name: { en: 'Source Metahub (copy)' },
                    codename: testCodenameVlc('source-hub-copy'),
                    copyDefaultBranchOnly: true,
                    forkFromPublication: { publicationId, publicationVersionId, snapshotHash }
                })
                .expect(201)

            expect(mockRestoreFromSnapshotWithMappings).toHaveBeenCalledWith(targetMetahubId, expect.any(Object), 'test-user-id')
            expect(mockPersistMetahubPublicationForkOrigin).toHaveBeenCalledWith(
                mockExec,
                expect.objectContaining({
                    forkMetahubId: targetMetahubId,
                    targetBranch,
                    sourceMetahubId: 'metahub-1',
                    publicationId,
                    publicationVersionId,
                    publicationVersionNumber: 8,
                    sourceSnapshotHash: snapshotHash,
                    sourceGraph: null,
                    sourceToForkIds: restoreIdMaps,
                    userId: 'test-user-id'
                }),
                undefined
            )
            initializeSchema.mockRestore()
        })

        it('cleans copied schemas and file trees only after the outer metadata transaction rolls back', async () => {
            mockFindMetahubById.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub',
                slug: 'source-hub',
                isPublic: false,
                defaultBranchId: 'branch-1',
                templateId: null,
                templateVersionId: null,
                name: {
                    _schema: 'v1',
                    _primary: 'en',
                    locales: { en: { content: 'Source Metahub' } }
                },
                description: null
            })
            mockFindBranchesByMetahub.mockResolvedValue([
                {
                    id: 'branch-1',
                    metahubId: 'metahub-1',
                    sourceBranchId: null,
                    branchNumber: 1,
                    codename: 'main',
                    schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                    structureVersion: '0.1.0',
                    lastTemplateVersionId: 'tpl-v100',
                    lastTemplateVersionLabel: '0.1.0',
                    lastTemplateSyncedAt: new Date('2026-02-12T11:00:00.000Z'),
                    name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Main' } } },
                    description: null,
                    _uplDeleted: false,
                    _mhbDeleted: false
                }
            ])
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockFindMetahubBySlug.mockResolvedValue(null)
            mockExec.query.mockImplementation(async (sql: string) => {
                if (sql.includes('uuid_generate_v7')) return [{ id: '018f8a78-7b8f-7c1d-a111-222233334444' }]
                return []
            })
            mockExec.transaction.mockRejectedValue(new Error('metadata transaction failed'))

            const app = buildApp()

            await request(app)
                .post('/metahub/metahub-1/copy')
                .send({
                    name: { en: 'Source Metahub (copy)' },
                    codename: testCodenameVlc('source-hub-copy'),
                    copyDefaultBranchOnly: true
                })
                .expect(500)

            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockDropSchema).not.toHaveBeenCalled()

            const hook = registeredTransactionOutcomeHooks[0]?.hook
            expect(hook).toBeDefined()
            await hook?.({
                status: 'unknown',
                recoveryExecutor: {
                    query: jest.fn(async () => [{ uplDeleted: false, appDeleted: false }]),
                    transaction: jest.fn(),
                    isReleased: () => false
                }
            })
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()

            const failedRecoveryQuery = jest.fn().mockRejectedValue(new Error('sensitive database details'))
            await hook?.({
                status: 'unknown',
                recoveryExecutor: {
                    query: failedRecoveryQuery,
                    transaction: jest.fn(),
                    isReleased: () => false
                }
            })
            expect(failedRecoveryQuery).toHaveBeenCalledTimes(1)
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockDropSchema).not.toHaveBeenCalled()

            await finalizeRegisteredTransactionOutcomeHooks({ status: 'rolled_back' })
            expect(mockDeleteMetahubTree).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockDeletePlayCanvasMetahubTree).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockDropSchema).toHaveBeenCalledWith('mhb_018f8a787b8f7c1da111222233334444_b1')

            const absentOwnershipQuery = jest.fn(async () => [])
            await hook?.({
                status: 'unknown',
                recoveryExecutor: {
                    query: absentOwnershipQuery,
                    transaction: jest.fn(),
                    isReleased: () => false
                }
            })
            expect(absentOwnershipQuery).toHaveBeenCalledTimes(2)
            expect(mockDeleteMetahubTree).toHaveBeenCalledTimes(2)
            expect(mockDeletePlayCanvasMetahubTree).toHaveBeenCalledTimes(2)
            expect(mockDropSchema).toHaveBeenCalledTimes(2)
            expect(mockReleaseAdvisoryLock).toHaveBeenCalledTimes(1)

            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
            mockDeleteMetahubTree.mockRejectedValueOnce(new Error('sensitive filesystem path'))
            mockDropSchema.mockRejectedValueOnce(new Error('sensitive schema details'))
            try {
                await expect(
                    hook?.({
                        status: 'unknown',
                        recoveryExecutor: {
                            query: jest.fn(async () => []),
                            transaction: jest.fn(),
                            isReleased: () => false
                        }
                    })
                ).rejects.toThrow('Copied metahub rollback cleanup did not complete')
                expect(mockDeleteMetahubTree).toHaveBeenCalledTimes(3)
                expect(mockDeletePlayCanvasMetahubTree).toHaveBeenCalledTimes(3)
                expect(mockDropSchema).toHaveBeenCalledTimes(3)
                expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('sensitive')
            } finally {
                errorSpy.mockRestore()
            }
        })

        it('preserves a schema created by a concurrent operation after preflight detects no schema', async () => {
            mockFindMetahubById.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub',
                slug: 'source-hub',
                isPublic: false,
                defaultBranchId: 'branch-1',
                templateId: null,
                templateVersionId: null,
                name: {
                    _schema: 'v1',
                    _primary: 'en',
                    locales: { en: { content: 'Source Metahub' } }
                },
                description: null
            })
            mockFindBranchesByMetahub.mockResolvedValue([
                {
                    id: 'branch-1',
                    metahubId: 'metahub-1',
                    sourceBranchId: null,
                    branchNumber: 1,
                    codename: 'main',
                    schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                    structureVersion: '0.1.0',
                    lastTemplateVersionId: null,
                    lastTemplateVersionLabel: null,
                    lastTemplateSyncedAt: null,
                    name: { _schema: 'v1', _primary: 'en', locales: { en: { content: 'Main' } } },
                    description: null,
                    _uplDeleted: false,
                    _mhbDeleted: false
                }
            ])
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockFindMetahubBySlug.mockResolvedValue(null)
            mockExec.query.mockImplementation(async (sql: string) => {
                if (sql.includes('uuid_generate_v7')) return [{ id: '018f8a78-7b8f-7c1d-a111-222233334444' }]
                return []
            })
            mockPoolKnexTransaction.mockImplementationOnce(async () => {
                const error = Object.assign(new Error('schema already exists'), { code: '42P06' })
                throw error
            })

            await request(buildApp())
                .post('/metahub/metahub-1/copy')
                .send({
                    name: { en: 'Source Metahub (copy)' },
                    codename: testCodenameVlc('source-hub-copy'),
                    copyDefaultBranchOnly: true
                })
                .expect(500)

            expect(mockSchemaExists).toHaveBeenCalledWith('mhb_018f8a787b8f7c1da111222233334444_b1')
            expect(mockClone).not.toHaveBeenCalled()
            expect(mockCopyModuleSourceTree).not.toHaveBeenCalled()
            await finalizeRegisteredTransactionOutcomeHooks({ status: 'rolled_back' })
            expect(mockDropSchema).not.toHaveBeenCalled()
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockReleaseAdvisoryLock).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
        })
    })

    describe('DELETE /metahub/:metahubId', () => {
        it('should drop branch schemas before deleting metahub metadata', async () => {
            mockFindMetahubById.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub'
            })

            mockFindMetahubForUpdate.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub'
            })

            const txQuery = jest.fn(async (sql: string) => {
                if (sql.includes('obj_metahub_branches')) {
                    return [
                        { schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1' },
                        { schemaName: 'mhb_a1b2c3d4e5f67890abcdef1234567890_b2' }
                    ]
                }
                return []
            })
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: txQuery, transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()

            await request(app).delete('/metahub/metahub-1').expect(204)

            expect(txQuery).toHaveBeenCalledWith(
                expect.stringContaining('DROP SCHEMA IF EXISTS "mhb_a1b2c3d4e5f67890abcdef1234567890_b1" CASCADE')
            )
            expect(txQuery).toHaveBeenCalledWith(
                expect.stringContaining('DROP SCHEMA IF EXISTS "mhb_a1b2c3d4e5f67890abcdef1234567890_b2" CASCADE')
            )
            // Cascade soft-delete children — must set both _upl_deleted and _app_deleted
            expect(txQuery).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE metahubs.obj_metahub_branches'),
                expect.arrayContaining(['metahub-1'])
            )
            expect(txQuery).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE metahubs.rel_metahub_users'),
                expect.arrayContaining(['metahub-1'])
            )
            expect(txQuery).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE metahubs.doc_publication_versions'),
                expect.arrayContaining(['metahub-1'])
            )
            expect(txQuery).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE metahubs.doc_publications'),
                expect.arrayContaining(['metahub-1'])
            )
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockReleaseAdvisoryLock).not.toHaveBeenCalled()
            await finalizeRegisteredTransactionOutcomeHooks({ status: 'committed' })
            expect(mockDeleteMetahubTree).toHaveBeenCalledWith('metahub-1')
            expect(mockDeletePlayCanvasMetahubTree).toHaveBeenCalledWith('metahub-1')
            expect(mockReleaseAdvisoryLock).toHaveBeenCalledWith('metahub-1')

            // Verify dual-flag contract on cascade children
            const cascadeCalls = txQuery.mock.calls.filter(
                ([sql]: [string]) =>
                    typeof sql === 'string' &&
                    (sql.includes('UPDATE metahubs.obj_metahub_branches') ||
                        sql.includes('UPDATE metahubs.rel_metahub_users') ||
                        sql.includes('UPDATE metahubs.doc_publication_versions') ||
                        sql.includes('UPDATE metahubs.doc_publications')) &&
                    sql.includes('_upl_deleted')
            )
            for (const [sql] of cascadeCalls) {
                expect(sql).toContain('_app_deleted = true')
                expect(sql).toContain('_app_deleted_at')
                expect(sql).toContain('_app_deleted_by')
            }
        })

        it('preserves metahub files after an unknown delete outcome while active ownership remains', async () => {
            mockFindMetahubById.mockResolvedValue({ id: 'metahub-1', codename: 'source-hub' })
            mockFindMetahubForUpdate.mockResolvedValue({ id: 'metahub-1', codename: 'source-hub' })
            mockExec.transaction.mockImplementation(async (cb: any) =>
                cb({ query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false })
            )

            const app = buildApp()
            await request(app).delete('/metahub/metahub-1').expect(204)

            const failedRecoveryQuery = jest.fn().mockRejectedValue(new Error('sensitive database details'))
            const hook = registeredTransactionOutcomeHooks[0]?.hook
            expect(hook).toBeDefined()
            const warningSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
            try {
                await hook?.({
                    status: 'unknown',
                    recoveryExecutor: {
                        query: failedRecoveryQuery,
                        transaction: jest.fn(),
                        isReleased: () => false
                    }
                })
                expect(failedRecoveryQuery).toHaveBeenCalledTimes(1)
                expect(JSON.stringify(warningSpy.mock.calls)).not.toContain('sensitive database details')
            } finally {
                warningSpy.mockRestore()
            }

            const recoveryQuery = jest.fn(async () => [{ uplDeleted: false, appDeleted: false }])
            await finalizeRegisteredTransactionOutcomeHooks({
                status: 'unknown',
                recoveryExecutor: {
                    query: recoveryQuery,
                    transaction: jest.fn(),
                    isReleased: () => false
                }
            })

            expect(recoveryQuery).toHaveBeenCalledWith(expect.stringContaining('FROM metahubs.obj_metahubs'), ['metahub-1'])
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockReleaseAdvisoryLock).toHaveBeenCalledWith('metahub-1')
        })

        it('rejects invalid stored branch schema names before drop', async () => {
            mockFindMetahubById.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub'
            })

            mockFindMetahubForUpdate.mockResolvedValue({
                id: 'metahub-1',
                codename: 'source-hub'
            })

            const txQuery = jest.fn(async (sql: string) => {
                if (sql.includes('obj_metahub_branches')) {
                    return [{ schemaName: 'public' }]
                }
                return []
            })
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: txQuery, transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()
            const response = await request(app).delete('/metahub/metahub-1').expect(500)

            expect(response.body).toMatchObject({ error: 'Invalid metahub schema name: public' })
            await finalizeRegisteredTransactionOutcomeHooks({ status: 'rolled_back' })
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockReleaseAdvisoryLock).toHaveBeenCalledWith('metahub-1')
        })
    })

    describe('Members management endpoints', () => {
        it('should return members when user has manageMembers permission', async () => {
            mockEnsureMetahubAccess.mockResolvedValueOnce({
                membership: {
                    id: 'membership-admin',
                    role: 'admin',
                    userId: 'test-user-id',
                    metahubId: 'metahub-1',
                    _uplCreatedAt: new Date()
                },
                entityId: 'metahub-1',
                metahubId: 'metahub-1',
                isSynthetic: false
            })

            const now = new Date('2024-01-01T00:00:00.000Z')

            mockListMetahubMembers.mockResolvedValue({
                items: [
                    {
                        id: 'membership-owner',
                        metahubId: 'metahub-1',
                        userId: 'owner-id',
                        role: 'owner',
                        email: 'owner@example.com',
                        nickname: null,
                        comment: null,
                        _uplCreatedAt: now
                    },
                    {
                        id: 'membership-editor',
                        metahubId: 'metahub-1',
                        userId: 'editor-id',
                        role: 'editor',
                        email: 'editor@example.com',
                        nickname: null,
                        comment: null,
                        _uplCreatedAt: now
                    }
                ],
                total: 2
            })

            const app = buildApp()

            const response = await request(app).get('/metahub/metahub-1/members').expect(200)

            expect(response.body).toMatchObject({ total: 2, role: 'admin' })
            expect(Array.isArray(response.body.members)).toBe(true)
            expect(response.body.members).toEqual([
                expect.objectContaining({
                    id: 'membership-owner',
                    userId: 'owner-id',
                    email: 'owner@example.com',
                    role: 'owner'
                }),
                expect.objectContaining({
                    id: 'membership-editor',
                    userId: 'editor-id',
                    email: 'editor@example.com',
                    role: 'editor'
                })
            ])
        })

        it('should allow listing members without manageMembers permission', async () => {
            mockEnsureMetahubAccess.mockResolvedValueOnce({
                membership: {
                    id: 'membership-basic',
                    role: 'member',
                    userId: 'test-user-id',
                    metahubId: 'metahub-1',
                    _uplCreatedAt: new Date()
                },
                entityId: 'metahub-1',
                metahubId: 'metahub-1',
                isSynthetic: false
            })

            mockListMetahubMembers.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            const response = await request(app).get('/metahub/metahub-1/members').expect(200)
            expect(response.body).toMatchObject({ role: 'member' })
            expect(response.body.permissions?.manageMembers).toBe(false)
        })

        it('should create member when requester can manage members', async () => {
            mockExec.query.mockImplementation(async (sql: string) => {
                if (sql.includes('auth.users')) return [{ id: 'target-user', email: 'target@example.com' }]
                return []
            })

            mockFindMetahubMembership.mockResolvedValue(null)

            mockAddMetahubMember.mockResolvedValue({
                id: 'new-membership-id',
                metahubId: 'metahub-1',
                userId: 'target-user',
                role: 'editor',
                comment: null,
                _uplCreatedAt: new Date()
            })

            const app = buildApp()

            const response = await request(app)
                .post('/metahub/metahub-1/members')
                .send({ email: 'target@example.com', role: 'editor' })
                .expect(201)

            expect(response.body).toMatchObject({
                userId: 'target-user',
                email: 'target@example.com',
                role: 'editor'
            })
            expect(mockAddMetahubMember).toHaveBeenCalled()
        })

        it('should reject creating member without permission', async () => {
            const createError = (status: number, message: string) => {
                const err = new Error(message) as any
                err.statusCode = status
                return err
            }
            mockEnsureMetahubAccess.mockRejectedValueOnce(createError(403, 'Forbidden'))

            const app = buildApp()

            await request(app).post('/metahub/metahub-1/members').send({ email: 'target@example.com', role: 'member' }).expect(403)

            expect(mockAddMetahubMember).not.toHaveBeenCalled()
        })

        it('should update member role when authorized', async () => {
            mockFindMetahubMemberById.mockResolvedValue({
                id: 'membership-target',
                metahubId: 'metahub-1',
                userId: 'target-user',
                role: 'member',
                _uplCreatedAt: new Date()
            })

            mockUpdateMetahubMember.mockResolvedValue({
                id: 'membership-target',
                metahubId: 'metahub-1',
                userId: 'target-user',
                role: 'editor',
                comment: null,
                _uplCreatedAt: new Date()
            })

            const app = buildApp()

            const response = await request(app).patch('/metahub/metahub-1/member/membership-target').send({ role: 'editor' }).expect(200)

            expect(response.body).toMatchObject({
                id: 'membership-target',
                role: 'editor'
            })
            expect(mockUpdateMetahubMember).toHaveBeenCalledWith(
                expect.anything(),
                'membership-target',
                expect.objectContaining({ role: 'editor' })
            )
        })

        it('should forbid updating member without permission', async () => {
            const createError = (status: number, message: string) => {
                const err = new Error(message) as any
                err.statusCode = status
                return err
            }
            mockEnsureMetahubAccess.mockRejectedValueOnce(createError(403, 'Forbidden'))

            const app = buildApp()

            await request(app).patch('/metahub/metahub-1/member/membership-target').send({ role: 'editor' }).expect(403)
        })

        it('should delete member when authorized', async () => {
            mockFindMetahubMemberById.mockResolvedValue({
                id: 'membership-target',
                metahubId: 'metahub-1',
                userId: 'target-user',
                role: 'member'
            })

            const app = buildApp()

            await request(app).delete('/metahub/metahub-1/member/membership-target').expect(204)
            expect(mockRemoveMetahubMember).toHaveBeenCalledWith(expect.anything(), 'membership-target', 'test-user-id')
        })

        it('should reject deleting member without permission', async () => {
            const createError = (status: number, message: string) => {
                const err = new Error(message) as any
                err.statusCode = status
                return err
            }
            mockEnsureMetahubAccess.mockRejectedValueOnce(createError(403, 'Forbidden'))

            const app = buildApp()

            await request(app).delete('/metahub/metahub-1/member/membership-target').expect(403)
        })

        describe('Members data enrichment', () => {
            it('should fetch nickname from profiles table via batch query', async () => {
                mockEnsureMetahubAccess.mockResolvedValueOnce({
                    membership: {
                        id: 'membership-admin',
                        role: 'admin',
                        userId: 'test-user-id',
                        metahubId: 'metahub-1',
                        _uplCreatedAt: new Date()
                    },
                    entityId: 'metahub-1',
                    metahubId: 'metahub-1',
                    isSynthetic: false
                })

                const now = new Date('2024-01-01T00:00:00.000Z')

                mockListMetahubMembers.mockResolvedValue({
                    items: [
                        {
                            id: 'membership-owner',
                            metahubId: 'metahub-1',
                            userId: 'owner-id',
                            role: 'owner',
                            email: 'owner@example.com',
                            nickname: 'OwnerNick',
                            comment: null,
                            _uplCreatedAt: now
                        },
                        {
                            id: 'membership-editor',
                            metahubId: 'metahub-1',
                            userId: 'editor-id',
                            role: 'editor',
                            email: 'editor@example.com',
                            nickname: 'EditorNick',
                            comment: 'Test comment',
                            _uplCreatedAt: now
                        }
                    ],
                    total: 2
                })

                const app = buildApp()

                const response = await request(app).get('/metahub/metahub-1/members').expect(200)

                // Verify nickname is fetched from profiles table
                expect(response.body.members).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({
                            userId: 'owner-id',
                            email: 'owner@example.com',
                            nickname: 'OwnerNick',
                            role: 'owner'
                        }),
                        expect.objectContaining({
                            userId: 'editor-id',
                            email: 'editor@example.com',
                            nickname: 'EditorNick',
                            role: 'editor',
                            comment: 'Test comment'
                        })
                    ])
                )
            })

            it('should fetch comment from metahubs_users table', async () => {
                mockEnsureMetahubAccess.mockResolvedValueOnce({
                    membership: {
                        id: 'membership-admin',
                        role: 'admin',
                        userId: 'test-user-id',
                        metahubId: 'metahub-1',
                        _uplCreatedAt: new Date()
                    },
                    entityId: 'metahub-1',
                    metahubId: 'metahub-1',
                    isSynthetic: false
                })

                const now = new Date('2024-01-01T00:00:00.000Z')

                mockListMetahubMembers.mockResolvedValue({
                    items: [
                        {
                            id: 'membership-editor',
                            metahubId: 'metahub-1',
                            userId: 'editor-id',
                            role: 'editor',
                            email: 'editor@example.com',
                            nickname: 'EditorNick',
                            comment: 'This is a test comment from metahubs_users table',
                            _uplCreatedAt: now
                        }
                    ],
                    total: 1
                })

                const app = buildApp()

                const response = await request(app).get('/metahub/metahub-1/members').expect(200)

                // Verify comment is returned from MetahubUser entity
                expect(response.body.members).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({
                            userId: 'editor-id',
                            comment: 'This is a test comment from metahubs_users table'
                        })
                    ])
                )
            })

            it('should handle null email and nickname gracefully', async () => {
                mockEnsureMetahubAccess.mockResolvedValueOnce({
                    membership: {
                        id: 'membership-admin',
                        role: 'admin',
                        userId: 'test-user-id',
                        metahubId: 'metahub-1',
                        _uplCreatedAt: new Date()
                    },
                    entityId: 'metahub-1',
                    metahubId: 'metahub-1',
                    isSynthetic: false
                })

                const now = new Date('2024-01-01T00:00:00.000Z')

                mockListMetahubMembers.mockResolvedValue({
                    items: [
                        {
                            id: 'membership-orphan',
                            metahubId: 'metahub-1',
                            userId: 'orphan-user-id',
                            role: 'member',
                            email: null,
                            nickname: null,
                            comment: null,
                            _uplCreatedAt: now
                        }
                    ],
                    total: 1
                })

                const app = buildApp()

                const response = await request(app).get('/metahub/metahub-1/members').expect(200)

                // Should return null for missing email and nickname
                expect(response.body.members).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({
                            userId: 'orphan-user-id',
                            email: null,
                            nickname: null,
                            role: 'member'
                        })
                    ])
                )
            })
        })

        describe('Comment validation with trim', () => {
            it('should trim comment and validate max 500 characters on create', async () => {
                mockExec.query.mockImplementation(async (sql: string) => {
                    if (sql.includes('auth.users')) return [{ id: 'target-user', email: 'target@example.com' }]
                    return []
                })

                mockFindMetahubMembership.mockResolvedValue(null) // No existing membership

                mockAddMetahubMember.mockImplementation(async (_exec: any, data: any) =>
                    Promise.resolve({
                        ...data,
                        id: 'new-membership-id',
                        _uplCreatedAt: new Date()
                    })
                )

                const commentWithWhitespace = '   This comment has leading and trailing spaces   '

                const app = buildApp()

                await request(app)
                    .post('/metahub/metahub-1/members')
                    .send({
                        email: 'target@example.com',
                        role: 'editor',
                        comment: commentWithWhitespace
                    })
                    .expect(201)

                // Verify comment was trimmed before saving
                expect(mockAddMetahubMember).toHaveBeenCalledWith(
                    expect.anything(),
                    expect.objectContaining({
                        comment: expect.objectContaining({
                            _schema: '1',
                            _primary: 'en',
                            locales: expect.objectContaining({
                                en: expect.objectContaining({
                                    content: 'This comment has leading and trailing spaces',
                                    version: 1,
                                    isActive: true
                                })
                            })
                        })
                    })
                )
            })

            it('should reject comment longer than 500 characters after trim', async () => {
                // Create comment with exactly 501 characters (after trim)
                const longComment = 'a'.repeat(501)

                const app = buildApp()

                const response = await request(app)
                    .post('/metahub/metahub-1/members')
                    .send({
                        email: 'target@example.com',
                        role: 'editor',
                        comment: longComment
                    })
                    .expect(400)

                expect(response.body).toMatchObject({
                    error: 'Invalid payload',
                    details: {
                        formErrors: ['Comment must be 500 characters or less'],
                        fieldErrors: { comment: ['Comment must be 500 characters or less'] }
                    }
                })
            })

            it('should return 400 with validation details for invalid role or email', async () => {
                const app = buildApp()

                // Test invalid role
                let response = await request(app)
                    .post('/metahub/metahub-1/members')
                    .send({
                        email: 'target@example.com',
                        role: 'invalid-role'
                    })
                    .expect(400)

                expect(response.body).toMatchObject({
                    error: 'Invalid payload'
                })
                expect(response.body.details).toBeDefined()

                // Test invalid email
                response = await request(app)
                    .post('/metahub/metahub-1/members')
                    .send({
                        email: 'not-an-email',
                        role: 'editor'
                    })
                    .expect(400)

                expect(response.body).toMatchObject({
                    error: 'Invalid payload'
                })
                expect(response.body.details).toBeDefined()

                // Verify no member was created
                expect(mockAddMetahubMember).not.toHaveBeenCalled()
            })
        })
    })

    describe('Unique conflict handling', () => {
        it('threads createOptions into initial branch creation when creating a metahub', async () => {
            mockFindMetahubByCodename.mockResolvedValue(null)

            mockCreateMetahub.mockResolvedValue({
                id: 'mock-id',
                name: 'New Hub',
                description: null,
                codename: 'NewHub',
                slug: null,
                isPublic: false,
                templateId: null,
                templateVersionId: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()

            await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({
                    name: 'New Hub',
                    codename: testCodenameVlc('NewHub'),
                    createOptions: {
                        presetToggles: {
                            'preset-hub': false,
                            'preset-object': true,
                            'preset-set': false,
                            'preset-enumeration': true
                        }
                    },
                    layoutZoneWidgets: [{ widgetKey: 'interpretationNetworkWorkspace' }]
                })
                .expect(201)

            expect(mockCreateInitialBranch).toHaveBeenCalledWith(
                expect.objectContaining({
                    metahubId: 'mock-id',
                    createdBy: 'test-user-id',
                    createOptions: {
                        presetToggles: {
                            'preset-hub': false,
                            'preset-object': true,
                            'preset-set': false,
                            'preset-enumeration': true
                        }
                    }
                })
            )
        })

        it('selects the requested template by templateCodename when creating a metahub', async () => {
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockFindTemplateByCodename.mockImplementation(async (_exec: unknown, codename: string) => {
                if (codename === 'lms') {
                    return {
                        id: 'template-lms',
                        codename: 'lms',
                        isActive: true,
                        activeVersionId: 'template-lms-v1'
                    }
                }

                if (codename === 'basic') {
                    return {
                        id: 'template-basic',
                        codename: 'basic',
                        isActive: true,
                        activeVersionId: 'template-basic-v1'
                    }
                }

                return null
            })

            mockCreateMetahub.mockResolvedValue({
                id: 'mock-id',
                name: 'New Hub',
                description: null,
                codename: 'NewHub',
                slug: null,
                isPublic: false,
                templateId: 'template-lms',
                templateVersionId: 'template-lms-v1',
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()

            await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({
                    name: 'New Hub',
                    codename: testCodenameVlc('NewHub'),
                    templateCodename: 'lms'
                })
                .expect(201)

            expect(mockFindTemplateByCodename).toHaveBeenCalledWith(expect.anything(), 'lms')
            expect(mockCreateMetahub).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    templateId: 'template-lms',
                    templateVersionId: 'template-lms-v1'
                })
            )
        })

        it('rejects metahub creation when templateId and templateCodename are both provided', async () => {
            mockFindMetahubByCodename.mockResolvedValue(null)

            const app = buildApp()
            const response = await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({
                    name: 'New Hub',
                    codename: testCodenameVlc('NewHub'),
                    templateId: '11111111-1111-7111-8111-111111111111',
                    templateCodename: 'lms'
                })
                .expect(400)

            expect(response.body).toMatchObject({
                error: 'Invalid input',
                details: {
                    template: ['Provide either templateId or templateCodename, not both']
                }
            })
            expect(mockCreateMetahub).not.toHaveBeenCalled()
        })

        it('rolls back metahub creation when initial branch bootstrap fails', async () => {
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockCreateMetahub.mockResolvedValue({
                id: 'mock-id',
                name: 'New Hub',
                description: null,
                codename: 'NewHub',
                slug: null,
                isPublic: false,
                templateId: null,
                templateVersionId: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            })
            mockFindMetahubMembership.mockResolvedValue({
                id: 'membership-owner',
                metahubId: 'mock-id',
                userId: 'test-user-id',
                role: 'owner',
                _uplCreatedAt: new Date()
            })
            mockCreateInitialBranch.mockRejectedValueOnce(new Error('branch bootstrap failed'))

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()
            const response = await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({ name: 'New Hub', codename: testCodenameVlc('NewHub') })
                .expect(500)

            expect(response.body).toMatchObject({ error: 'branch bootstrap failed' })
            expect(mockSoftDelete).not.toHaveBeenCalled()
        })

        it('returns 409 on create when database reports codename unique violation', async () => {
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockExec.transaction.mockRejectedValueOnce({
                code: '23505',
                constraint: 'idx_metahubs_codename_active'
            })

            const app = buildApp()
            const response = await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({ name: 'New Hub', codename: testCodenameVlc('new-hub') })
                .expect(409)

            expect(response.body).toMatchObject({ error: 'Codename already in use' })
        })

        it('returns generic 409 on create when unique violation constraint is unknown', async () => {
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockExec.transaction.mockRejectedValueOnce({
                driverError: {
                    code: '23505',
                    constraint: 'metahubs_some_unknown_unique_idx'
                }
            })

            const app = buildApp()
            const response = await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({ name: 'New Hub', codename: testCodenameVlc('new-hub') })
                .expect(409)

            expect(response.body).toMatchObject({ error: 'Unique constraint conflict' })
        })

        it('returns 409 on update when database reports codename unique violation from driverError', async () => {
            mockFindMetahubById.mockResolvedValue({
                id: 'metahub-1',
                codename: 'old-codename',
                slug: null,
                name: { _schema: '1', _primary: 'en', locales: { en: { content: 'Old hub' } } },
                description: null,
                isPublic: false,
                _uplVersion: 1,
                _uplUpdatedAt: new Date('2026-02-11T10:00:00.000Z'),
                _uplUpdatedBy: 'test-user-id'
            })
            mockFindMetahubByCodename.mockResolvedValue(null)
            mockUpdateMetahub.mockRejectedValueOnce({
                driverError: {
                    code: '23505',
                    constraint: 'idx_metahubs_codename_active'
                }
            })

            const app = buildApp()
            const response = await request(app)
                .put('/metahub/metahub-1')
                .send({ codename: testCodenameVlc('new-codename'), expectedVersion: 1 })
                .expect(409)

            expect(response.body).toMatchObject({ error: 'Codename already in use' })
            expect(mockFindMetahubByCodename).toHaveBeenCalledWith(expect.anything(), 'NewCodename')
        })
    })

    describe('Rate Limiting', () => {
        // Note: Rate limiting tests use mock limiters since we test the integration,
        // not the actual rate limiting library functionality.
        // The real rate limiting is tested via integration tests with actual Redis.

        it('should allow requests within read limit (integration test with mock)', async () => {
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })

            const app = buildApp()

            // Make 5 requests (well below 100 limit)
            for (let i = 0; i < 5; i++) {
                await request(app).get('/metahubs').expect(200)
            }

            // All requests should pass with mock limiter
        })

        it.skip('should return 429 after exceeding read limit (requires real Redis)', async () => {
            // This test requires actual Redis connection and real rate limiters
            // Skip in unit tests - covered by integration tests
        })

        it.skip('should return 429 after exceeding write limit (requires real Redis)', async () => {
            // This test requires actual Redis connection and real rate limiters
            // Skip in unit tests - covered by integration tests
        })

        it('should have separate limits for read and write', async () => {
            mockListMetahubs.mockResolvedValue({ items: [], total: 0 })
            mockFindMetahubByCodename.mockResolvedValue(null)

            mockCreateMetahub.mockResolvedValue({
                id: 'new-id',
                name: 'test',
                description: null,
                codename: 'TestMetahub',
                slug: null,
                isPublic: false,
                templateId: null,
                templateVersionId: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()

            // Make 100 GET requests (at read limit)
            for (let i = 0; i < 100; i++) {
                await request(app).get('/metahubs').expect(200)
            }

            // POST should still work (separate write counter)
            await request(app)
                .post('/metahubs')
                .set('Authorization', 'Bearer test-access-token')
                .send({ name: 'test', description: 'test', codename: testCodenameVlc('test-metahub') })
                .expect(201)
        })

        it.skip('should include rate limit headers in response (requires real Redis)', async () => {
            // This test requires actual rate limiter with Redis to inject headers
            // Skip in unit tests - covered by integration tests
        })
    })

    // ── Import / Export ─────────────────────────────────────────────────

    describe('POST /metahubs/import', () => {
        const makeTestEnvelope = (snapshotOverrides?: Record<string, unknown>, metahubOverrides?: Record<string, unknown>) => {
            const metahubId = '018f8a78-7b8f-7c1d-a111-222233334444'
            const snapshot = {
                version: 1,
                metahubId,
                versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                entities: {
                    '018f8a78-7b8f-7c1d-a111-222233334455': {
                        kind: 'object',
                        codename: 'test-object',
                        presentation: { name: {}, description: {} },
                        config: {},
                        fields: []
                    }
                },
                ...(snapshotOverrides ?? {})
            }
            return buildSnapshotEnvelope({
                snapshot: snapshot as Record<string, unknown>,
                metahub: {
                    id: metahubId,
                    name: buildVLC('Test Metahub', 'Тестовый метахаб') as unknown as Record<string, unknown>,
                    description: createLocalizedContent('en', 'Description') as unknown as Record<string, unknown>,
                    codename: testCodenameVlc('test-codename') as unknown as Record<string, unknown>,
                    slug: 'test-slug',
                    ...metahubOverrides
                }
            })
        }

        it('should return 401 if user is not authenticated', async () => {
            const app = express()
            app.use(express.json())
            const noAuthMiddleware = (req: Request, _res: Response, next: NextFunction) => {
                // No user set
                next()
            }
            app.use(
                '/',
                createMetahubsRoutes(noAuthMiddleware, () => mockExec as any, mockRateLimiter, mockRateLimiter, mockRateLimiter)
            )
            app.use(errorHandler)

            await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(401)
        })

        it('should return 400 on invalid envelope (missing required fields)', async () => {
            const app = buildApp()
            await request(app).post('/metahubs/import').send({ kind: 'not_a_snapshot' }).expect(400)
        })

        it('rejects an unsupported structure version before creating an import target', async () => {
            const envelope = makeTestEnvelope()
            const snapshot = {
                ...envelope.snapshot,
                versionEnvelope: { ...envelope.snapshot.versionEnvelope, structureVersion: '0.2.0' }
            }
            const invalidEnvelope = {
                ...envelope,
                snapshot,
                snapshotHash: computeSnapshotHash(snapshot as Record<string, unknown>)
            }

            const app = buildApp()
            const response = await request(app).post('/metahubs/import').send(invalidEnvelope).expect(400)

            expect(response.body.error).toBe('Invalid snapshot envelope')
            expect(mockCreateMetahub).not.toHaveBeenCalled()
        })

        it('should return 400 on hash mismatch', async () => {
            const envelope = makeTestEnvelope()
            envelope.snapshotHash = 'a'.repeat(64)
            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(envelope).expect(400)
            expect(res.body.details).toContain('hash mismatch')
        })

        it('rejects legacy Interpretation Network matrix metadata before creating an import target', async () => {
            const envelope = makeTestEnvelope({
                entities: {
                    interpretation: {
                        kind: 'object',
                        codename: 'Interpretation',
                        presentation: { name: {}, description: {} },
                        config: {},
                        fields: [{ codename: 'InterpretationMatrix', dataType: 'TABLE', childFields: [] }]
                    },
                    tableTemplate: {
                        kind: 'object',
                        codename: 'TableTemplate',
                        presentation: { name: {}, description: {} },
                        config: {},
                        fields: [{ codename: 'TemplateMatrix', dataType: 'TABLE', childFields: [] }]
                    }
                },
                layoutZoneWidgets: [{ widgetKey: 'interpretationNetworkWorkspace' }]
            })

            const app = buildApp()
            const response = await request(app).post('/metahubs/import').send(envelope).expect(400)

            expect(response.body).toEqual({ error: 'Invalid snapshot envelope', code: 'INVALID_SNAPSHOT_METADATA' })
            expect(mockCreateMetahub).not.toHaveBeenCalled()
        })

        it('should return 400 on invalid imported runtime policy', async () => {
            const envelope = makeTestEnvelope({
                runtimePolicy: {
                    workspaceMode: 'disabled'
                }
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(envelope).expect(400)
            expect(res.body).toMatchObject({
                error: 'Invalid snapshot envelope'
            })
            expect(res.body.details).toContain('Unsupported workspace mode policy')
            expect(mockCreateMetahub).not.toHaveBeenCalled()
        })

        it.skip('should return 413 if content-length exceeds max file size (Express body parser waits for declared bytes)', async () => {
            // The defense-in-depth Content-Length check runs after Express body parsing.
            // Setting Content-Length > actual body causes Express to hang waiting for bytes.
            // The global express.json({ limit }) already enforces the real size limit.
        })

        it('should return 201 on valid import', async () => {
            const transactionExecutors: Array<{ query: jest.Mock; transaction: jest.Mock; isReleased: () => boolean }> = []
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-1' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-1', versionNumber: 1 })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                transactionExecutors.push(tx)
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(201)

            expect(res.body).toMatchObject({
                metahub: { id: '018f8a78-7b8f-7c1d-a111-222233334444' },
                publication: { id: 'pub-1', activeVersionId: 'version-1' },
                version: { id: 'version-1', versionNumber: 1 }
            })
            expect(mockRestoreFromSnapshot).toHaveBeenCalled()
            expect(transactionExecutors).toHaveLength(2)
            expect(mockCreatePublication).toHaveBeenLastCalledWith(
                transactionExecutors[1],
                expect.objectContaining({ metahubId: '018f8a78-7b8f-7c1d-a111-222233334444', autoCreateApplication: false })
            )
            expect(mockCreatePublicationVersion).toHaveBeenLastCalledWith(
                transactionExecutors[1],
                expect.objectContaining({
                    publicationId: 'pub-1',
                    isActive: true,
                    versionNumber: 1,
                    branchId: 'branch-main',
                    snapshotHash: 'canonical-snapshot-hash',
                    snapshotJson: expect.objectContaining({
                        metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                        generatedAt: '2026-04-04T00:00:00.000Z',
                        sourceGraph: expect.objectContaining({
                            schemaVersion: 1,
                            sourceId: '018f8a78-7b8f-7c1d-a111-222233334444',
                            owner: { kind: 'user', id: 'test-user-id' },
                            dependencies: []
                        })
                    })
                })
            )
            expect(mockCaptureMetahubPublicationSourceSnapshot).toHaveBeenCalledWith(
                expect.anything(),
                '018f8a78-7b8f-7c1d-a111-222233334444',
                'test-user-id',
                expect.objectContaining({ metahubId: '018f8a78-7b8f-7c1d-a111-222233334444' })
            )
            expect(mockReplacePlayCanvasPublicationManifests).toHaveBeenCalledWith(transactionExecutors[1], 'test_schema', {
                projectIds: [],
                manifests: [],
                userId: 'test-user-id',
                replaceScope: 'branch'
            })
            expect(mockSerializeMetahub).toHaveBeenCalledWith(
                '018f8a78-7b8f-7c1d-a111-222233334444',
                expect.not.objectContaining({ packageMode: 'metahub' })
            )
            expect(mockAttachLayoutsToSnapshot).toHaveBeenCalledWith(
                expect.objectContaining({ metahubId: '018f8a78-7b8f-7c1d-a111-222233334444', userId: 'test-user-id' })
            )
            expect(transactionExecutors[1].query).toHaveBeenCalledWith(
                'UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2',
                ['version-1', 'pub-1']
            )
            expect(mockCreateMetahub).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    codename: expect.objectContaining({
                        _primary: 'en',
                        locales: expect.objectContaining({
                            en: expect.objectContaining({ content: 'TestMetahub' }),
                            ru: expect.objectContaining({ content: 'ТестовыйМетахаб' })
                        })
                    })
                })
            )
            expect(mockCreateInitialBranch).toHaveBeenCalledWith(
                expect.objectContaining({
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    createdBy: 'test-user-id',
                    createOptions: {
                        presetToggles: {
                            hub: false,
                            page: false,
                            object: false,
                            set: false,
                            enumeration: false,
                            ledger: false
                        }
                    }
                })
            )
            await finalizeRegisteredTransactionOutcomeHooks({ status: 'committed' })
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            expect(mockDropSchema).not.toHaveBeenCalled()
        })

        it('compensates target metadata when the initial import commit outcome is unknown', async () => {
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }
            const schemaName = 'mhb_018f8a787b8f7c1da111222233334444_b1'
            const createTransaction = {
                query: jest.fn(async () => []),
                transaction: jest.fn(),
                isReleased: () => false
            }
            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockExec.transaction.mockImplementationOnce(async (callback: any) => {
                await callback(createTransaction)
                throw new Error('initial metahub commit acknowledgement lost')
            })
            mockFindMetahubForUpdate.mockResolvedValueOnce(metahubRow)

            await request(buildApp()).post('/metahubs/import').send(makeTestEnvelope()).expect(500)

            const recoveryQuery = jest
                .fn()
                .mockResolvedValueOnce([{ uplDeleted: false, appDeleted: false }])
                .mockResolvedValueOnce([{ uplDeleted: true, appDeleted: true }])
            const recoveryTransaction = jest.fn(async (callback: any) =>
                callback({
                    query: jest.fn(async (sql: string) => (sql.includes('SELECT schema_name AS "schemaName"') ? [{ schemaName }] : [])),
                    transaction: jest.fn(),
                    isReleased: () => false
                })
            )
            await finalizeRegisteredTransactionOutcomeHooks({
                status: 'unknown',
                recoveryExecutor: {
                    query: recoveryQuery,
                    transaction: recoveryTransaction,
                    isReleased: () => false
                }
            })

            expect(recoveryTransaction).toHaveBeenCalledTimes(1)
            expect(mockSoftDelete).toHaveBeenCalledWith(
                expect.anything(),
                'metahubs',
                'obj_metahubs',
                '018f8a78-7b8f-7c1d-a111-222233334444',
                'test-user-id'
            )
            expect(mockDropSchema).toHaveBeenCalledWith(schemaName)
            expect(mockDeleteMetahubTree).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockDeletePlayCanvasMetahubTree).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
        })

        it('uses the source codename when the imported localized name cannot produce a valid codename', async () => {
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', '73rd Meridian Consortium'),
                codename: testCodenameVlc('Consortium73rdMeridian'),
                defaultBranchId: 'branch-main'
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-1' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-1', versionNumber: 1 })
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const envelope = makeTestEnvelope(
                {},
                {
                    name: buildVLC('73rd Meridian Consortium', 'Консорциум «73-й Меридиан»') as unknown as Record<string, unknown>,
                    codename: testCodenameVlc('consortium-73rd-meridian') as unknown as Record<string, unknown>
                }
            )

            const app = buildApp()
            await request(app).post('/metahubs/import').send(envelope).expect(201)

            expect(mockCreateMetahub).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    codename: expect.objectContaining({
                        locales: expect.objectContaining({
                            en: expect.objectContaining({ content: 'Consortium73rdMeridian' })
                        })
                    })
                })
            )
        })

        it('preserves exported publication version number when the snapshot envelope carries it', async () => {
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            const envelope = makeTestEnvelope()
            envelope.publication = {
                id: '018f8a78-7b8f-7c1d-a111-222233334446',
                name: createLocalizedContent('en', 'Imported publication') as unknown as Record<string, unknown>,
                versionId: '018f8a78-7b8f-7c1d-a111-222233334447',
                versionNumber: 7
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-1' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-1', versionNumber: 7 })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(envelope).expect(201)

            expect(res.body).toMatchObject({
                version: { id: 'version-1', versionNumber: 7 }
            })
            expect(mockCreatePublicationVersion).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ versionNumber: 7 }))
        })

        it('preserves imported snapshot runtime policy in the canonical publication version', async () => {
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            const envelope = makeTestEnvelope({
                runtimePolicy: {
                    workspaceMode: 'required'
                }
            })

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockSerializeMetahub.mockImplementationOnce(async (_metahubId: string, options: Record<string, unknown>) => ({
                version: 1,
                generatedAt: '2026-04-04T00:00:00.000Z',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                entities: {},
                runtimePolicy: options.runtimePolicy
            }))
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-1' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-1', versionNumber: 1 })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const app = buildApp()
            await request(app).post('/metahubs/import').send(envelope).expect(201)

            expect(mockSerializeMetahub).toHaveBeenCalledWith(
                '018f8a78-7b8f-7c1d-a111-222233334444',
                expect.objectContaining({
                    runtimePolicy: {
                        workspaceMode: 'required'
                    },
                    playCanvasMode: 'runtime'
                })
            )
            expect(mockCreatePublicationVersion).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    snapshotJson: expect.objectContaining({
                        runtimePolicy: {
                            workspaceMode: 'required'
                        }
                    })
                })
            )
        })

        it('rebinds a standalone imported source graph to the target metahub and importing owner', async () => {
            const sourceMetahubId = '018f8a78-7b8f-7c1d-a111-222233334444'
            const targetMetahubId = '018f8a78-7b8f-7c1d-a111-222233334455'
            const importingUserId = '018f8a78-7b8f-4c1d-a111-222233334466'
            const sourceGraph = {
                schemaVersion: 1,
                sourceId: sourceMetahubId,
                namespace: 'metahub.imported-root',
                owner: { kind: 'user', id: '018f8a78-7b8f-4c1d-a111-222233334477' },
                dependencies: []
            }
            const metahubRow = {
                id: targetMetahubId,
                name: createLocalizedContent('en', 'Imported Metahub'),
                codename: testCodenameVlc('imported-root'),
                defaultBranchId: 'branch-imported'
            }
            const envelope = makeTestEnvelope({ sourceGraph })

            mockExec.query.mockImplementation(async (sql: string) => (sql.includes('uuid_generate_v7') ? [{ id: targetMetahubId }] : []))
            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-imported',
                schemaName: 'imported_schema',
                metahubId: targetMetahubId
            })
            mockSerializeMetahub.mockImplementationOnce(async () => ({
                version: 1,
                generatedAt: '2026-04-04T00:00:00.000Z',
                metahubId: targetMetahubId,
                entities: {}
            }))
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-imported' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-imported', versionNumber: 1 })
            mockExec.transaction.mockImplementation(async (callback: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return callback(tx)
            })

            const app = express()
            app.use(express.json())
            const authenticateImportUser = (req: Request, _res: Response, next: NextFunction) => {
                ;(req as any).user = { id: importingUserId }
                next()
            }
            app.use(
                '/',
                createMetahubsRoutes(authenticateImportUser, () => mockExec as any, mockRateLimiter, mockRateLimiter, mockRateLimiter)
            )
            app.use(errorHandler)

            await request(app).post('/metahubs/import').send(envelope).expect(201)

            expect(mockCreatePublicationVersion).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    snapshotJson: expect.objectContaining({
                        sourceGraph: {
                            ...sourceGraph,
                            sourceId: targetMetahubId,
                            owner: { kind: 'user', id: importingUserId }
                        }
                    })
                })
            )
        })

        it('requires a suite archive when importing a snapshot with source dependencies', async () => {
            const envelope = makeTestEnvelope({
                sourceGraph: {
                    schemaVersion: 1,
                    sourceId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    namespace: 'metahub.imported-root',
                    owner: { kind: 'user', id: '018f8a78-7b8f-4c1d-a111-222233334477' },
                    dependencies: [
                        {
                            sourceId: '018f8a78-7b8f-7c1d-a111-222233334455',
                            namespace: 'metahub.shared-core',
                            sourceMetahubId: '018f8a78-7b8f-7c1d-a111-222233334455',
                            publicationId: '018f8a78-7b8f-7c1d-a111-222233334466',
                            publicationVersionId: '018f8a78-7b8f-7c1d-a111-222233334477',
                            snapshotHash: 'a'.repeat(64),
                            required: true
                        }
                    ]
                }
            })

            const app = buildApp()
            const response = await request(app).post('/metahubs/import').send(envelope).expect(400)

            expect(response.body.code).toBe('METAHUB_SNAPSHOT_DEPENDENCIES_REQUIRE_SUITE_ARCHIVE')
            expect(mockCreateMetahub).not.toHaveBeenCalled()
        })

        it('preserves PlayCanvas authoring in the canonical publication created by a suite restore', async () => {
            const targetMetahubId = '018f8a78-7b8f-7c1d-a111-222233334444'
            const metahubRow = {
                id: targetMetahubId,
                name: createLocalizedContent('en', 'Suite Metahub'),
                codename: testCodenameVlc('suite-metahub'),
                defaultBranchId: 'branch-main'
            }
            const envelope = makeTestEnvelope()
            const authoringSnapshot = {
                schemaVersion: 1,
                projects: [],
                scenes: [],
                assets: [],
                scriptAssets: [],
                sceneScriptBindings: []
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId: targetMetahubId
            })
            mockSerializeMetahub.mockImplementationOnce(async (_metahubId: string, options: Record<string, unknown>) => ({
                version: 1,
                generatedAt: '2026-04-04T00:00:00.000Z',
                metahubId: targetMetahubId,
                entities: {},
                playcanvasProjects: options.playCanvasMode === 'snapshot-runtime' ? authoringSnapshot : undefined
            }))
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-suite' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-suite', versionNumber: 1 })
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const controller = createMetahubsController(() => mockExec as any)
            const req = {
                body: envelope,
                headers: { 'content-length': '0' },
                user: { id: 'test-user-id' }
            } as any

            await controller.importSnapshotForSuite(req, envelope, targetMetahubId, [])

            expect(mockSerializeMetahub).toHaveBeenCalledWith(
                targetMetahubId,
                expect.objectContaining({ playCanvasMode: 'snapshot-runtime' })
            )
            expect(mockCreatePublicationVersion).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    snapshotJson: expect.objectContaining({ playcanvasProjects: authoringSnapshot })
                })
            )
        })

        it('rewrites the imported baseline migration row to the snapshot structureVersion', async () => {
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            const envelope = makeTestEnvelope({
                versionEnvelope: {
                    structureVersion: '0.1.0',
                    templateVersion: null,
                    snapshotFormatVersion: 1
                }
            })

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                structureVersion: 1
            })
            mockCreatePublication.mockResolvedValueOnce({ id: 'pub-1' })
            mockCreatePublicationVersion.mockResolvedValueOnce({ id: 'version-1', versionNumber: 1 })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = { query: jest.fn(async () => []), transaction: jest.fn(), isReleased: () => false }
                return cb(tx)
            })

            const rewriteBaselineSpy = jest
                .spyOn(MetahubSchemaService.prototype, 'rewriteBaselineMigrationVersion')
                .mockResolvedValue(undefined)

            try {
                const app = buildApp()
                await request(app).post('/metahubs/import').send(envelope).expect(201)

                expect(rewriteBaselineSpy).toHaveBeenCalledWith('test_schema', '0.1.0')
                expect(mockSerializeMetahub).toHaveBeenCalledWith(
                    '018f8a78-7b8f-7c1d-a111-222233334444',
                    expect.objectContaining({ structureVersion: '0.1.0' })
                )
            } finally {
                rewriteBaselineSpy.mockRestore()
            }
        })

        it('rolls back imported metahub artifacts when snapshot restore fails', async () => {
            const transactionExecutors: Array<{ query: jest.Mock; transaction: jest.Mock; isReleased: () => boolean }> = []
            const schemaName = 'mhb_018f8a787b8f7c1da111222233334444_b1'
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName,
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockFindMetahubForUpdate.mockResolvedValueOnce(metahubRow)
            mockRestoreFromSnapshot.mockRejectedValueOnce(new Error('restore exploded'))

            let transactionCallIndex = 0
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const currentCall = transactionCallIndex++
                const tx = {
                    query: jest.fn(async (sql: string) => {
                        if (currentCall === 1 && sql.includes('SELECT schema_name AS "schemaName"')) {
                            return [{ schemaName }]
                        }
                        return []
                    }),
                    transaction: jest.fn(),
                    isReleased: () => false
                }
                transactionExecutors.push(tx)
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(500)

            expect(res.body).toMatchObject({
                error: 'Snapshot import failed and created resources were cleaned up',
                code: 'METAHUB_IMPORT_ROLLED_BACK',
                details: {
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    importError: 'restore exploded'
                }
            })
            expect(mockCreatePublication).not.toHaveBeenCalled()
            expect(mockSoftDelete).toHaveBeenCalledWith(
                transactionExecutors[1],
                'metahubs',
                'obj_metahubs',
                '018f8a78-7b8f-7c1d-a111-222233334444',
                'test-user-id'
            )
            expect(transactionExecutors[1].query).toHaveBeenCalledWith(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
            expect(mockDeleteMetahubTree).not.toHaveBeenCalled()
            expect(mockDeletePlayCanvasMetahubTree).not.toHaveBeenCalled()
            const recoveryQuery = jest.fn(async () => [{ uplDeleted: true, appDeleted: true }])
            await finalizeRegisteredTransactionOutcomeHooks({
                status: 'rolled_back',
                recoveryExecutor: {
                    query: recoveryQuery,
                    transaction: jest.fn(),
                    isReleased: () => false
                }
            })
            expect(mockDeleteMetahubTree).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockDeletePlayCanvasMetahubTree).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockDropSchema).toHaveBeenCalledWith(schemaName)
            expect(recoveryQuery).toHaveBeenCalledWith(expect.stringContaining('FROM metahubs.obj_metahubs'), [
                '018f8a78-7b8f-7c1d-a111-222233334444'
            ])
        })

        it('returns readable details when snapshot restore throws a structured object', async () => {
            const schemaName = 'mhb_018f8a787b8f7c1da111222233334444_b1'
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName,
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockFindMetahubForUpdate.mockResolvedValueOnce(metahubRow)
            mockRestoreFromSnapshot.mockRejectedValueOnce({
                message: 'restore object exploded',
                detail: 'extra restore context'
            })

            mockExec.transaction.mockImplementation(async (cb: any) => {
                const tx = {
                    query: jest.fn(async () => []),
                    transaction: jest.fn(),
                    isReleased: () => false
                }
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(500)

            expect(res.body).toMatchObject({
                error: 'Snapshot import failed and created resources were cleaned up',
                code: 'METAHUB_IMPORT_ROLLED_BACK',
                details: {
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    importError: 'restore object exploded'
                }
            })
        })

        it('rolls back imported metahub artifacts when the initial branch is missing after create', async () => {
            const transactionExecutors: Array<{ query: jest.Mock; transaction: jest.Mock; isReleased: () => boolean }> = []
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: null
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindMetahubForUpdate.mockResolvedValueOnce({
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                codename: 'test-codename-imported'
            })

            let transactionCallIndex = 0
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const currentCall = transactionCallIndex++
                const tx = {
                    query: jest.fn(async (sql: string) => {
                        if (currentCall === 1 && sql.includes('SELECT schema_name AS "schemaName"')) {
                            return []
                        }
                        return []
                    }),
                    transaction: jest.fn(),
                    isReleased: () => false
                }
                transactionExecutors.push(tx)
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(500)

            expect(res.body).toMatchObject({
                error: 'Snapshot import failed and created resources were cleaned up',
                code: 'METAHUB_IMPORT_ROLLED_BACK',
                details: {
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    importError: 'Failed to create metahub branch'
                }
            })
            expect(mockRestoreFromSnapshot).not.toHaveBeenCalled()
            expect(mockCreatePublication).not.toHaveBeenCalled()
            expect(mockSoftDelete).toHaveBeenCalledWith(
                transactionExecutors[1],
                'metahubs',
                'obj_metahubs',
                '018f8a78-7b8f-7c1d-a111-222233334444',
                'test-user-id'
            )
        })

        it('rolls back imported metahub artifacts when the created branch has no schema', async () => {
            const transactionExecutors: Array<{ query: jest.Mock; transaction: jest.Mock; isReleased: () => boolean }> = []
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: null,
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockFindMetahubForUpdate.mockResolvedValueOnce({
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                codename: 'test-codename-imported'
            })

            let transactionCallIndex = 0
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const currentCall = transactionCallIndex++
                const tx = {
                    query: jest.fn(async (sql: string) => {
                        if (currentCall === 1 && sql.includes('SELECT schema_name AS "schemaName"')) {
                            return []
                        }
                        return []
                    }),
                    transaction: jest.fn(),
                    isReleased: () => false
                }
                transactionExecutors.push(tx)
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(500)

            expect(res.body).toMatchObject({
                error: 'Snapshot import failed and created resources were cleaned up',
                code: 'METAHUB_IMPORT_ROLLED_BACK',
                details: {
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    importError: 'Branch schema not found'
                }
            })
            expect(mockRestoreFromSnapshot).not.toHaveBeenCalled()
            expect(mockCreatePublication).not.toHaveBeenCalled()
            expect(mockSoftDelete).toHaveBeenCalledWith(
                transactionExecutors[1],
                'metahubs',
                'obj_metahubs',
                '018f8a78-7b8f-7c1d-a111-222233334444',
                'test-user-id'
            )
        })

        it('returns explicit cleanup failure details when import compensation also fails', async () => {
            const schemaName = 'mhb_018f8a787b8f7c1da111222233334444_b1'
            const metahubRow = {
                id: '018f8a78-7b8f-7c1d-a111-222233334444',
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-codename-imported'),
                defaultBranchId: 'branch-main'
            }

            mockCreateMetahub.mockResolvedValueOnce(metahubRow)
            mockFindMetahubById.mockResolvedValueOnce(metahubRow)
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName,
                metahubId: '018f8a78-7b8f-7c1d-a111-222233334444'
            })
            mockFindMetahubForUpdate.mockResolvedValueOnce(metahubRow)
            mockRestoreFromSnapshot.mockRejectedValueOnce(new Error('restore exploded'))

            let transactionCallIndex = 0
            mockExec.transaction.mockImplementation(async (cb: any) => {
                const currentCall = transactionCallIndex++
                const tx = {
                    query: jest.fn(async (sql: string) => {
                        if (currentCall === 1 && sql.includes('SELECT schema_name AS "schemaName"')) {
                            return [{ schemaName }]
                        }
                        if (currentCall === 1 && sql.includes('DROP SCHEMA IF EXISTS')) {
                            throw new Error('drop failed')
                        }
                        return []
                    }),
                    transaction: jest.fn(),
                    isReleased: () => false
                }
                return cb(tx)
            })

            const app = buildApp()
            const res = await request(app).post('/metahubs/import').send(makeTestEnvelope()).expect(500)

            expect(res.body).toMatchObject({
                error: 'Snapshot import failed and cleanup did not complete',
                code: 'METAHUB_IMPORT_CLEANUP_FAILED',
                details: {
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334444',
                    importError: 'restore exploded',
                    cleanupError: 'drop failed'
                }
            })
            expect(mockSoftDelete).not.toHaveBeenCalled()
        })
    })

    describe('GET /metahub/:metahubId/export', () => {
        it('should return 401 if user is not authenticated', async () => {
            const app = express()
            app.use(express.json())
            const noAuthMiddleware = (req: Request, _res: Response, next: NextFunction) => {
                next()
            }
            app.use(
                '/',
                createMetahubsRoutes(noAuthMiddleware, () => mockExec as any, mockRateLimiter, mockRateLimiter, mockRateLimiter)
            )
            app.use(errorHandler)

            await request(app).get('/metahub/00000000-0000-0000-0000-000000000001/export').expect(401)
        })

        it('should return 404 if metahub not found', async () => {
            mockFindMetahubById.mockResolvedValueOnce(null)
            const app = buildApp()
            await request(app).get('/metahub/00000000-0000-0000-0000-000000000001/export').expect(404)

            expect(mockEnsureMetahubAccess).toHaveBeenCalledWith(
                mockExec,
                'test-user-id',
                '00000000-0000-0000-0000-000000000001',
                'manageMetahub',
                undefined
            )
        })

        it('should return 403 if user cannot manage the metahub export', async () => {
            const forbidden = Object.assign(new Error('Access denied to this metahub'), { status: 403 })
            mockEnsureMetahubAccess.mockRejectedValueOnce(forbidden)

            const app = buildApp()
            const response = await request(app).get('/metahub/00000000-0000-0000-0000-000000000001/export').expect(403)

            expect(response.body.error).toBe('Access denied to this metahub')
            expect(mockFindMetahubById).not.toHaveBeenCalled()
        })

        it('should return 400 if metahub has no default branch', async () => {
            mockFindMetahubById.mockResolvedValueOnce({
                id: '00000000-0000-0000-0000-000000000001',
                name: createLocalizedContent('en', 'Test'),
                codename: testCodenameVlc('test'),
                defaultBranchId: null
            })
            const app = buildApp()
            await request(app).get('/metahub/00000000-0000-0000-0000-000000000001/export').expect(400)

            expect(mockEnsureMetahubAccess).toHaveBeenCalledWith(
                mockExec,
                'test-user-id',
                '00000000-0000-0000-0000-000000000001',
                'manageMetahub',
                undefined
            )
        })

        it('uses the public baseline structure version when exporting a snapshot', async () => {
            const metahubId = '00000000-0000-0000-0000-000000000001'
            const resolvePublicStructureSpy = jest
                .spyOn(MetahubSchemaService.prototype, 'resolvePublicStructureVersion')
                .mockResolvedValue('0.1.0')

            mockFindMetahubById.mockResolvedValueOnce({
                id: metahubId,
                name: createLocalizedContent('en', 'Test Metahub'),
                description: createLocalizedContent('en', 'Export description'),
                codename: testCodenameVlc('test-metahub'),
                slug: 'test-metahub',
                defaultBranchId: 'branch-main'
            })
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId,
                structureVersion: 1
            })
            mockSerializeMetahub.mockImplementationOnce(
                async (_resolvedMetahubId: string, versionEnvelope?: { structureVersion?: string }) => ({
                    version: 1,
                    generatedAt: '2026-04-12T00:00:00.000Z',
                    metahubId,
                    versionEnvelope: {
                        structureVersion: versionEnvelope?.structureVersion ?? '0.1.0',
                        templateVersion: null,
                        snapshotFormatVersion: 1
                    },
                    entities: {}
                })
            )

            try {
                const app = buildApp()
                const response = await request(app).get(`/metahub/${metahubId}/export`).expect(200)
                const envelope = JSON.parse(response.text)

                expect(resolvePublicStructureSpy).toHaveBeenCalledWith('test_schema', 1)
                expect(mockSerializeMetahub).toHaveBeenCalledWith(
                    metahubId,
                    expect.objectContaining({ structureVersion: '0.1.0', playCanvasMode: 'snapshot' })
                )
                expect(envelope.snapshot.versionEnvelope.structureVersion).toBe('0.1.0')
            } finally {
                resolvePublicStructureSpy.mockRestore()
            }
        })

        it('exports a self-contained PlayCanvas snapshot only when the explicit runtime mode is requested', async () => {
            const metahubId = '00000000-0000-0000-0000-000000000001'
            mockFindMetahubById.mockResolvedValueOnce({
                id: metahubId,
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-metahub'),
                defaultBranchId: 'branch-main'
            })
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId,
                structureVersion: 1
            })

            const app = buildApp()
            await request(app).get(`/metahub/${metahubId}/export?playCanvasMode=snapshot-runtime`).expect(200)

            expect(mockSerializeMetahub).toHaveBeenCalledWith(
                metahubId,
                expect.objectContaining({ packageMode: 'metahub', playCanvasMode: 'snapshot-runtime' })
            )
        })

        it('rejects unsupported metahub export query modes', async () => {
            const metahubId = '00000000-0000-0000-0000-000000000001'
            mockFindMetahubById.mockResolvedValueOnce({
                id: metahubId,
                name: createLocalizedContent('en', 'Test Metahub'),
                codename: testCodenameVlc('test-metahub'),
                defaultBranchId: 'branch-main'
            })
            mockFindBranchByIdAndMetahub.mockResolvedValueOnce({
                id: 'branch-main',
                schemaName: 'test_schema',
                metahubId,
                structureVersion: 1
            })

            const app = buildApp()
            const response = await request(app).get(`/metahub/${metahubId}/export?playCanvasMode=runtime`).expect(400)

            expect(response.body.error).toBe('Invalid export query')
            expect(mockSerializeMetahub).not.toHaveBeenCalled()
        })
    })
})
