import type { NextFunction, Request, Response } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import { buildSnapshotEnvelope, computeSnapshotHash } from '@universo-react/utils'

const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')

const mockEnsureMetahubAccess = jest.fn()
const mockFindMetahubById = jest.fn()
const mockFindBranchByIdAndMetahub = jest.fn()
const mockFindPublicationById = jest.fn()
const mockFindPublicationVersionById = jest.fn()
const mockFindTemplateVersionById = jest.fn()
const mockCreatePublication = jest.fn()
const mockCreatePublicationVersion = jest.fn()
const mockListPublicationVersions = jest.fn()
const mockGetMaxPublicationVersionNumber = jest.fn()
const mockDeactivatePublicationVersions = jest.fn()
const mockUpdatePublication = jest.fn()
const mockNotifyLinkedAppsUpdateAvailable = jest.fn()
const mockSoftDelete = jest.fn()
const mockCreateLinkedApplication = jest.fn()
const mockGenerateFullSchema = jest.fn()
const mockSchemaExists = jest.fn()
const mockSyncSystemMetadata = jest.fn()
const mockCalculateSchemaDiff = jest.fn()
const mockApplyAllSchemaChanges = jest.fn()
const mockGenerateSchemaSnapshot = jest.fn()
const mockAcquirePublicationLock = jest.fn()
const mockReleasePublicationLock = jest.fn()
const mockRunPublishedApplicationRuntimeSync = jest.fn()
const mockPersistApplicationSchemaSyncState = jest.fn()
const mockSerializeMetahub = jest.fn()
const mockDeserializeSnapshot = jest.fn()
const mockCalculateHash = jest.fn()
const mockRefreshPlayCanvasRuntimeManifests = jest.fn(async () => undefined)
const mockEnsureSchema = jest.fn()
const mockResolvePublicStructureVersion = jest.fn()
const mockEnrichDefinitionsWithSetConstants = jest.fn()
const mockApplyRlsContext = jest.fn()

jest.mock('../../domains/shared/guards', () => ({
    __esModule: true,
    ensureMetahubAccess: (...args: unknown[]) => mockEnsureMetahubAccess(...args),
    createEnsureMetahubRouteAccess: () => async (req: any, res: any, metahubId: string, permission?: string) => {
        const user = (req as any).user
        const userId = user?.id ?? user?.sub ?? user?.user_id ?? user?.userId
        if (!userId) {
            res.status(401).json({ error: 'Unauthorized' })
            return null
        }
        await mockEnsureMetahubAccess({}, userId, metahubId, permission)
        return userId
    }
}))

jest.mock('../../persistence', () => ({
    __esModule: true,
    findMetahubById: (...args: unknown[]) => mockFindMetahubById(...args),
    findBranchByIdAndMetahub: (...args: unknown[]) => mockFindBranchByIdAndMetahub(...args),
    findPublicationById: (...args: unknown[]) => mockFindPublicationById(...args),
    findPublicationVersionById: (...args: unknown[]) => mockFindPublicationVersionById(...args),
    findTemplateVersionById: (...args: unknown[]) => mockFindTemplateVersionById(...args),
    listPublicationsByMetahub: jest.fn(async () => []),
    listPublicationVersions: (...args: unknown[]) => mockListPublicationVersions(...args),
    getMaxPublicationVersionNumber: (...args: unknown[]) => mockGetMaxPublicationVersionNumber(...args),
    createPublication: (...args: unknown[]) => mockCreatePublication(...args),
    updatePublication: (...args: unknown[]) => mockUpdatePublication(...args),
    createPublicationVersion: (...args: unknown[]) => mockCreatePublicationVersion(...args),
    lockMetahubSourceGraph: jest.fn(async () => undefined),
    listMetahubSourceDependencies: jest.fn(async () => []),
    deactivatePublicationVersions: (...args: unknown[]) => mockDeactivatePublicationVersions(...args),
    activatePublicationVersion: jest.fn(),
    notifyLinkedAppsUpdateAvailable: (...args: unknown[]) => mockNotifyLinkedAppsUpdateAvailable(...args),
    resetLinkedAppsToSynced: jest.fn(),
    softDelete: (...args: unknown[]) => mockSoftDelete(...args)
}))

jest.mock('../../domains/publications/helpers/createLinkedApplication', () => ({
    __esModule: true,
    createLinkedApplication: (...args: unknown[]) => mockCreateLinkedApplication(...args)
}))

jest.mock('@universo-react/database', () => ({
    __esModule: true,
    getKnex: jest.fn(() => ({})),
    getPoolExecutor: jest.fn(() => ({
        query: jest.fn(async () => []),
        transaction: jest.fn(async (callback: (tx: { query: jest.Mock }) => Promise<unknown>) =>
            callback({ query: jest.fn(async () => []) })
        )
    })),
    createKnexExecutor: jest.fn((knex: unknown) => knex),
    qSchema: jest.requireActual('@universo-react/database').qSchema,
    qTable: jest.requireActual('@universo-react/database').qTable,
    qSchemaTable: jest.requireActual('@universo-react/database').qSchemaTable,
    qColumn: jest.requireActual('@universo-react/database').qColumn
}))

jest.mock('../../domains/ddl', () => ({
    __esModule: true,
    getDDLServices: () => ({
        generator: {
            schemaExists: (...args: unknown[]) => mockSchemaExists(...args),
            generateFullSchema: (...args: unknown[]) => mockGenerateFullSchema(...args),
            syncSystemMetadata: (...args: unknown[]) => mockSyncSystemMetadata(...args),
            generateSnapshot: (...args: unknown[]) => mockGenerateSchemaSnapshot(...args)
        },
        migrator: {
            calculateDiff: (...args: unknown[]) => mockCalculateSchemaDiff(...args),
            applyAllChanges: (...args: unknown[]) => mockApplyAllSchemaChanges(...args)
        },
        migrationManager: {}
    }),
    generateSchemaName: jest.fn((id: string) => `mhb_${id}`),
    isValidSchemaName: jest.fn(() => true),
    uuidToLockKey: jest.fn((value: string) => value),
    acquirePoolAdvisoryLock: (...args: unknown[]) => mockAcquirePublicationLock(...args),
    releasePoolAdvisoryLock: (...args: unknown[]) => mockReleasePublicationLock(...args)
}))

jest.mock('@universo-react/applications-backend', () => ({
    __esModule: true,
    runPublishedApplicationRuntimeSync: (...args: unknown[]) => mockRunPublishedApplicationRuntimeSync(...args)
}))

jest.mock('@universo-react/auth-backend', () => ({
    __esModule: true,
    applyRlsContext: (...args: unknown[]) => mockApplyRlsContext(...args)
}))

jest.mock('../../domains/applications/services/ApplicationSchemaStateStore', () => ({
    __esModule: true,
    persistApplicationSchemaSyncState: (...args: unknown[]) => mockPersistApplicationSchemaSyncState(...args)
}))

jest.mock('../../domains/publications/services/SnapshotSerializer', () => {
    const SnapshotSerializer = jest.fn().mockImplementation(() => ({
        serializeMetahub: (...args: unknown[]) => mockSerializeMetahub(...args),
        deserializeSnapshot: (...args: unknown[]) => mockDeserializeSnapshot(...args),
        calculateHash: (...args: unknown[]) => mockCalculateHash(...args),
        refreshPlayCanvasRuntimeManifests: (...args: unknown[]) => mockRefreshPlayCanvasRuntimeManifests(...args)
    }))

    ;(SnapshotSerializer as unknown as { materializeSharedEntitiesForRuntime: jest.Mock }).materializeSharedEntitiesForRuntime = jest.fn(
        () => []
    )

    return {
        __esModule: true,
        SnapshotSerializer
    }
})

jest.mock('../../domains/metahubs/services/MetahubSchemaService', () => ({
    __esModule: true,
    MetahubSchemaService: jest.fn().mockImplementation(() => ({
        ensureSchema: (...args: unknown[]) => mockEnsureSchema(...args),
        resolvePublicStructureVersion: (...args: unknown[]) => mockResolvePublicStructureVersion(...args)
    }))
}))

jest.mock('../../domains/metahubs/services/MetahubObjectsService', () => ({
    __esModule: true,
    MetahubObjectsService: jest.fn().mockImplementation(() => ({}))
}))

jest.mock('../../domains/metahubs/services/MetahubComponentsService', () => ({
    __esModule: true,
    MetahubComponentsService: jest.fn().mockImplementation(() => ({}))
}))

jest.mock('../../domains/metahubs/services/MetahubRecordsService', () => ({
    __esModule: true,
    MetahubRecordsService: jest.fn().mockImplementation(() => ({}))
}))

jest.mock('../../domains/metahubs/services/MetahubTreeEntitiesService', () => ({
    __esModule: true,
    MetahubTreeEntitiesService: jest.fn().mockImplementation(() => ({}))
}))

jest.mock('../../domains/metahubs/services/MetahubOptionValuesService', () => ({
    __esModule: true,
    MetahubOptionValuesService: jest.fn().mockImplementation(() => ({}))
}))

jest.mock('../../domains/metahubs/services/MetahubFixedValuesService', () => ({
    __esModule: true,
    MetahubFixedValuesService: jest.fn().mockImplementation(() => ({}))
}))

jest.mock('../../domains/shared/valueGroupFixedValueRefs', () => ({
    __esModule: true,
    enrichDefinitionsWithValueGroupFixedValues: (...args: unknown[]) => mockEnrichDefinitionsWithSetConstants(...args)
}))

import { createPublicationsRoutes } from '../../domains/publications/routes/publicationsRoutes'

type MockTx = {
    query: jest.Mock
    transaction: jest.Mock
    isReleased: jest.Mock
}

const TEST_BRANCH_SCHEMA_NAME = 'mhb_019ccefc2f7b7b3682f485cdb1312267'
const TEST_APP_SCHEMA_NAME = 'app_019ccefc2f7b7b3682f485cdb1312268'

const createResponseErrorHandler = (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err.message })
}

const createMockTransaction = (): MockTx => {
    const tx: MockTx = {
        query: jest.fn(async (sql: string) => {
            if (sql.includes('FOR UPDATE') && sql.includes('obj_metahubs')) {
                return [{ id: 'metahub-1' }]
            }
            if (sql.includes('FOR UPDATE') && sql.includes('doc_publications')) {
                return [{ id: 'publication-1' }]
            }
            return []
        }),
        transaction: jest.fn(async (callback: (nested: MockTx) => Promise<unknown>) => callback(createMockTransaction())),
        isReleased: jest.fn(() => false)
    }
    return tx
}

const makeSnapshotEnvelope = () =>
    buildSnapshotEnvelope({
        snapshot: {
            version: 1,
            versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
            metahubId: '018f8a78-7b8f-7c1d-a111-222233334441',
            entities: {}
        },
        metahub: {
            id: '018f8a78-7b8f-7c1d-a111-222233334441',
            name: { en: 'Imported metahub' },
            codename: { en: 'imported-metahub' }
        }
    })

describe('Publications Routes', () => {
    const ensureAuth = (req: Request, _res: Response, next: NextFunction) => {
        ;(req as Request & { user?: { id: string } }).user = { id: 'user-1' }
        req.headers.authorization = 'Bearer test-access-token'
        next()
    }

    const mockRateLimiter: RateLimitRequestHandler = ((_req: Request, _res: Response, next: NextFunction) => {
        next()
    }) as RateLimitRequestHandler

    let transactionExecutors: MockTx[]
    let mockExec: {
        query: jest.Mock
        transaction: jest.Mock
        isReleased: jest.Mock
    }

    const buildApp = (normalizeRuntimeManifestMetadata?: (metadata: unknown) => Record<string, unknown> | undefined) => {
        const app = express()
        app.use(express.json())
        app.use(
            '/',
            createPublicationsRoutes(
                ensureAuth,
                () => mockExec as any,
                mockRateLimiter,
                mockRateLimiter,
                mockRateLimiter,
                normalizeRuntimeManifestMetadata
            )
        )
        app.use(createResponseErrorHandler)
        return app
    }

    beforeEach(() => {
        jest.clearAllMocks()
        transactionExecutors = []

        mockExec = {
            query: jest.fn(async (sql: string) => {
                if (sql.includes('COUNT(*)::int AS count FROM metahubs.doc_publications')) {
                    return [{ count: 0 }]
                }
                return []
            }),
            transaction: jest.fn(async (callback: (tx: MockTx) => Promise<unknown>) => {
                const tx = createMockTransaction()
                transactionExecutors.push(tx)
                return callback(tx)
            }),
            isReleased: jest.fn(() => false)
        }

        mockEnsureMetahubAccess.mockResolvedValue(undefined)
        mockFindMetahubById.mockResolvedValue({
            id: 'metahub-1',
            defaultBranchId: 'branch-1',
            name: { en: 'Metahub' },
            description: { en: 'Metahub description' },
            templateVersionId: null
        })
        mockFindBranchByIdAndMetahub.mockResolvedValue({ id: 'branch-1', schemaName: TEST_BRANCH_SCHEMA_NAME, structureVersion: 1 })
        mockFindTemplateVersionById.mockResolvedValue(null)
        mockSerializeMetahub.mockResolvedValue({ entities: {}, layouts: [], layoutZoneWidgets: [] })
        mockCalculateHash.mockReturnValue('snapshot-hash')
        mockDeserializeSnapshot.mockReturnValue([])
        mockRefreshPlayCanvasRuntimeManifests.mockClear()
        mockEnsureSchema.mockResolvedValue(TEST_BRANCH_SCHEMA_NAME)
        mockResolvePublicStructureVersion.mockResolvedValue('0.1.0')
        mockEnrichDefinitionsWithSetConstants.mockImplementation((definitions: unknown) => definitions)
        mockGenerateFullSchema.mockRejectedValue(new Error('ddl exploded'))
        mockSchemaExists.mockResolvedValue(false)
        mockSyncSystemMetadata.mockResolvedValue(undefined)
        mockCalculateSchemaDiff.mockReturnValue({ hasChanges: false, summary: {}, additive: [], destructive: [] })
        mockApplyAllSchemaChanges.mockResolvedValue({ success: true, changesApplied: 0, errors: [] })
        mockGenerateSchemaSnapshot.mockReturnValue({ entities: [] })
        mockAcquirePublicationLock.mockResolvedValue(true)
        mockReleasePublicationLock.mockResolvedValue(undefined)
        mockUpdatePublication.mockResolvedValue(undefined)
        mockRunPublishedApplicationRuntimeSync.mockResolvedValue({ seedWarnings: [] })
        mockPersistApplicationSchemaSyncState.mockResolvedValue(undefined)
        mockApplyRlsContext.mockResolvedValue(undefined)
        mockSoftDelete.mockResolvedValue(true)
        mockListPublicationVersions.mockResolvedValue([])
        mockGetMaxPublicationVersionNumber.mockResolvedValue(0)
        mockDeactivatePublicationVersions.mockResolvedValue(undefined)
        mockNotifyLinkedAppsUpdateAvailable.mockResolvedValue(undefined)
    })

    it('rejects direct schema creation during publication creation', async () => {
        mockExec.transaction.mockImplementation(async (callback: (tx: MockTx) => Promise<unknown>) => {
            const tx = createMockTransaction()
            tx.query.mockImplementation(async (sql: string, params?: unknown[]) => {
                if (typeof sql !== 'string') {
                    return []
                }

                if (sql.includes('UPDATE metahubs.doc_publication_versions')) {
                    return [{ id: params?.[0] as string }]
                }

                if (sql.includes('UPDATE metahubs.doc_publications')) {
                    return [{ id: params?.[0] as string }]
                }

                if (sql.includes('FOR UPDATE') && sql.includes('obj_metahubs')) {
                    return [{ id: 'metahub-1' }]
                }

                return []
            })
            transactionExecutors.push(tx)
            return callback(tx)
        })

        mockCreatePublication.mockResolvedValue({
            id: 'publication-1',
            name: { en: 'Publication' },
            description: null,
            schemaName: 'mhb_publication-1',
            schemaStatus: 'draft',
            schemaError: null,
            schemaSyncedAt: null,
            accessMode: 'private',
            autoCreateApplication: true,
            activeVersionId: null,
            _uplVersion: 1,
            _uplCreatedAt: new Date(),
            _uplUpdatedAt: new Date()
        })
        mockCreatePublicationVersion.mockResolvedValue({ id: 'version-1', snapshotHash: 'snapshot-hash' })
        mockCreateLinkedApplication.mockResolvedValue({
            application: {
                id: 'application-1',
                name: { en: 'Application' },
                description: null,
                schemaStatus: 'draft'
            },
            connector: { id: 'connector-1' },
            appSchemaName: TEST_APP_SCHEMA_NAME
        })

        const app = buildApp()
        const response = await request(app)
            .post('/metahub/metahub-1/publications')
            .send({
                name: { en: 'Publication' },
                autoCreateApplication: true,
                createApplicationSchema: true
            })
            .expect(400)

        expect(response.body.error).toBeDefined()
        expect(mockCreatePublication).not.toHaveBeenCalled()
    })

    it('enforces the single-publication limit using only active publications', async () => {
        mockExec.query.mockImplementation(async (sql: string) => {
            if (sql.includes('COUNT(*)::int AS count') && sql.includes('COALESCE(_upl_deleted, false) = false')) {
                return [{ count: 1 }]
            }
            return []
        })

        const app = buildApp()
        const response = await request(app)
            .post('/metahub/metahub-1/publications')
            .send({
                name: { en: 'Publication' },
                autoCreateApplication: false,
                createApplicationSchema: false
            })
            .expect(400)

        expect(response.body).toMatchObject({
            error: 'Single publication limit reached'
        })
        expect(mockCreatePublication).not.toHaveBeenCalled()
    })

    it('creates a linked application without generating schema directly from publication creation', async () => {
        const metahubId = '018f8a78-7b8f-7c1d-a111-222233334441'
        const guestRuntimeConfig = { objects: { assessments: 'Quizzes' } }
        mockFindMetahubById.mockResolvedValue({
            id: metahubId,
            defaultBranchId: 'branch-1',
            name: { en: 'Metahub' },
            description: { en: 'Metahub description' },
            templateVersionId: null,
            _appOwnerId: '123e4567-e89b-42d3-a456-426614174003'
        })
        mockSerializeMetahub.mockResolvedValue({
            entities: {},
            layouts: [],
            layoutZoneWidgets: [],
            settings: [
                {
                    key: 'application.publicRuntime.guest',
                    value: { _value: guestRuntimeConfig }
                }
            ]
        })
        mockCreatePublication.mockResolvedValue({
            id: 'publication-1',
            name: { en: 'Publication' },
            description: null,
            schemaName: 'mhb_publication-1',
            schemaStatus: 'draft',
            schemaError: null,
            schemaSyncedAt: null,
            accessMode: 'private',
            autoCreateApplication: true,
            activeVersionId: null,
            _uplVersion: 1,
            _uplCreatedAt: new Date(),
            _uplUpdatedAt: new Date()
        })
        mockCreatePublicationVersion.mockResolvedValue({ id: 'version-1', snapshotHash: 'snapshot-hash' })
        mockCreateLinkedApplication.mockResolvedValue({
            application: {
                id: 'application-1',
                name: { en: 'Application' },
                description: null,
                schemaStatus: 'draft'
            },
            connector: { id: 'connector-1' },
            appSchemaName: TEST_APP_SCHEMA_NAME
        })

        const app = buildApp()
        const response = await request(app)
            .post(`/metahub/${metahubId}/publications`)
            .send({
                name: { en: 'Publication' },
                autoCreateApplication: true,
                createApplicationSchema: false,
                applicationIsPublic: true
            })
            .expect(201)

        expect(response.body).toEqual(
            expect.objectContaining({
                id: 'publication-1',
                activeVersionId: 'version-1',
                autoCreateApplication: true
            })
        )
        expect(mockResolvePublicStructureVersion).toHaveBeenCalledWith(TEST_BRANCH_SCHEMA_NAME, 1)
        expect(mockSerializeMetahub).toHaveBeenCalledWith(
            metahubId,
            expect.objectContaining({ structureVersion: '0.1.0', playCanvasMode: 'snapshot' })
        )
        expect(mockGenerateFullSchema).not.toHaveBeenCalled()
        expect(mockCreateLinkedApplication).toHaveBeenCalledWith(
            expect.objectContaining({
                publicationId: 'publication-1',
                isPublic: true,
                workspacesEnabled: false,
                settings: { publicRuntime: { guest: guestRuntimeConfig } },
                userId: 'user-1'
            })
        )
        expect(mockRunPublishedApplicationRuntimeSync).not.toHaveBeenCalled()
        expect(mockApplyRlsContext).toHaveBeenCalledTimes(1)
        expect(mockApplyRlsContext.mock.calls[0]?.[1]).toBe('test-access-token')
        expect(mockApplyRlsContext.mock.invocationCallOrder[0]).toBeLessThan(mockCreatePublication.mock.invocationCallOrder[0])
        expect(mockPersistApplicationSchemaSyncState).not.toHaveBeenCalled()
        expect(mockSoftDelete).not.toHaveBeenCalled()
    })

    it('creates a linked application from the active publication snapshot settings', async () => {
        const guestRuntimeConfig = { objects: { assessments: 'Quizzes' } }
        mockFindPublicationById.mockResolvedValue({
            id: 'publication-1',
            metahubId: 'metahub-1',
            name: { en: 'Publication' },
            description: null,
            activeVersionId: 'version-1'
        })
        mockFindPublicationVersionById.mockResolvedValue({
            id: 'version-1',
            publicationId: 'publication-1',
            branchId: 'branch-1',
            snapshotHash: 'snapshot-hash',
            isActive: true,
            snapshotJson: {
                settings: [
                    {
                        key: 'application.publicRuntime.guest',
                        value: { _value: guestRuntimeConfig }
                    }
                ]
            }
        })
        mockCreateLinkedApplication.mockResolvedValue({
            application: {
                id: 'application-1',
                name: { en: 'Application' },
                description: null
            },
            connector: { id: 'connector-1' },
            appSchemaName: TEST_APP_SCHEMA_NAME
        })

        const app = buildApp()
        await request(app).post('/metahub/metahub-1/publication/publication-1/applications').send({ isPublic: true }).expect(201)

        expect(mockFindPublicationVersionById).toHaveBeenCalledWith(mockExec, 'version-1')
        expect(mockCreateLinkedApplication).toHaveBeenCalledWith(
            expect.objectContaining({
                publicationId: 'publication-1',
                settings: { publicRuntime: { guest: guestRuntimeConfig } },
                userId: 'user-1'
            })
        )
    })

    it('uses empty application settings when the active snapshot has malformed guest settings', async () => {
        mockFindPublicationById.mockResolvedValue({
            id: 'publication-1',
            metahubId: 'metahub-1',
            name: { en: 'Publication' },
            description: null,
            activeVersionId: 'version-1'
        })
        mockFindPublicationVersionById.mockResolvedValue({
            id: 'version-1',
            publicationId: 'publication-1',
            branchId: 'branch-1',
            snapshotHash: 'snapshot-hash',
            isActive: true,
            snapshotJson: {
                settings: [
                    {
                        key: 'application.publicRuntime.guest',
                        value: { _value: 'malformed-guest-config' }
                    }
                ]
            }
        })
        mockCreateLinkedApplication.mockResolvedValue({
            application: {
                id: 'application-1',
                name: { en: 'Application' },
                description: null
            },
            connector: { id: 'connector-1' },
            appSchemaName: TEST_APP_SCHEMA_NAME
        })

        const app = buildApp()
        await request(app).post('/metahub/metahub-1/publication/publication-1/applications').send({ isPublic: true }).expect(201)

        expect(mockCreateLinkedApplication).toHaveBeenCalledWith(
            expect.objectContaining({
                publicationId: 'publication-1',
                settings: {},
                userId: 'user-1'
            })
        )
    })

    it('does not create a linked application without an active publication version', async () => {
        mockFindPublicationById.mockResolvedValue({
            id: 'publication-1',
            metahubId: 'metahub-1',
            name: { en: 'Publication' },
            description: null,
            activeVersionId: null
        })

        const app = buildApp()
        const response = await request(app)
            .post('/metahub/metahub-1/publication/publication-1/applications')
            .send({ isPublic: true })
            .expect(409)

        expect(response.body.error).toBe('Publication does not have an active version')
        expect(mockFindPublicationVersionById).not.toHaveBeenCalled()
        expect(mockCreateLinkedApplication).not.toHaveBeenCalled()
    })

    it.each([
        ['a missing version row', null],
        [
            'an inactive version row',
            {
                id: 'version-1',
                publicationId: 'publication-1',
                branchId: 'branch-1',
                snapshotHash: 'snapshot-hash',
                isActive: false,
                snapshotJson: { settings: [] }
            }
        ],
        [
            'a version row owned by another publication',
            {
                id: 'version-1',
                publicationId: 'other-publication',
                branchId: 'branch-1',
                snapshotHash: 'snapshot-hash',
                isActive: true,
                snapshotJson: { settings: [] }
            }
        ]
    ])('does not create a linked application when the active pointer resolves to %s', async (_scenario, activeVersion) => {
        mockFindPublicationById.mockResolvedValue({
            id: 'publication-1',
            metahubId: 'metahub-1',
            name: { en: 'Publication' },
            description: null,
            activeVersionId: 'version-1'
        })
        mockFindPublicationVersionById.mockResolvedValue(activeVersion)

        const app = buildApp()
        const response = await request(app)
            .post('/metahub/metahub-1/publication/publication-1/applications')
            .send({ isPublic: true })
            .expect(409)

        expect(response.body.error).toBe('Publication active version is unavailable')
        expect(mockFindPublicationVersionById).toHaveBeenCalledWith(mockExec, 'version-1')
        expect(mockCreateLinkedApplication).not.toHaveBeenCalled()
    })

    it('rejects direct schema creation during publication application creation', async () => {
        mockFindPublicationById.mockResolvedValue({
            id: 'publication-1',
            metahubId: 'metahub-1',
            name: { en: 'Publication' },
            description: null,
            activeVersionId: 'version-1'
        })
        mockFindPublicationVersionById.mockResolvedValue({
            id: 'version-1',
            branchId: 'branch-1',
            snapshotHash: 'snapshot-hash',
            snapshotJson: { entities: [] }
        })
        mockCreateLinkedApplication.mockResolvedValue({
            application: {
                id: 'application-1',
                name: { en: 'Application' },
                description: null
            },
            connector: { id: 'connector-1' },
            appSchemaName: TEST_APP_SCHEMA_NAME
        })

        const app = buildApp()
        const response = await request(app)
            .post('/metahub/metahub-1/publication/publication-1/applications')
            .send({
                name: { en: 'Application' },
                createApplicationSchema: true,
                isPublic: true
            })
            .expect(400)

        expect(response.body.error).toBeDefined()
        expect(mockCreateLinkedApplication).not.toHaveBeenCalled()
        expect(mockApplyRlsContext).not.toHaveBeenCalled()
        expect(mockSoftDelete).not.toHaveBeenCalled()
    })

    it('rejects legacy workspace enablement on publication application creation', async () => {
        const app = buildApp()

        const response = await request(app)
            .post('/metahub/metahub-1/publication/publication-1/applications')
            .send({
                name: { en: 'Application' },
                createApplicationSchema: true,
                isPublic: true,
                workspacesEnabled: true
            })
            .expect(400)

        expect(response.body.error).toBeDefined()
        expect(mockCreateLinkedApplication).not.toHaveBeenCalled()
    })

    it('cascades soft-delete to publication versions when deleting a publication', async () => {
        mockFindPublicationById.mockResolvedValue({
            id: 'publication-1',
            metahubId: 'metahub-1',
            schemaName: null,
            name: { en: 'Publication' },
            description: null
        })

        const tx = createMockTransaction()
        tx.query.mockImplementation(async (sql: string) => {
            if (typeof sql === 'string' && sql.includes('FOR UPDATE') && sql.includes('obj_metahubs')) {
                return [{ id: 'metahub-1' }]
            }
            if (typeof sql === 'string' && sql.includes('FOR UPDATE') && sql.includes('doc_publications')) {
                return [{ id: 'publication-1', schemaName: null }]
            }
            return []
        })

        mockExec.transaction.mockImplementation(async (cb: (t: MockTx) => Promise<unknown>) => {
            return cb(tx)
        })

        const app = buildApp()
        await request(app).delete('/metahub/metahub-1/publication/publication-1?confirm=true').expect(200)

        // Verify cascade soft-delete of publication versions
        const versionsCascadeSql = tx.query.mock.calls.find(
            ([sql]: [string]) => typeof sql === 'string' && sql.includes('UPDATE metahubs.doc_publication_versions')
        )
        expect(versionsCascadeSql).toBeDefined()
        const sql = String(versionsCascadeSql![0])
        expect(sql).toContain('_upl_deleted = true')
        expect(sql).toContain('_app_deleted = true')
        expect(sql).toContain('publication_id = $1')
        expect(sql).toContain('_upl_deleted = false AND _app_deleted = false')

        // Verify parent publication soft-delete follows
        expect(mockSoftDelete).toHaveBeenCalledWith(tx, 'metahubs', 'doc_publications', 'publication-1', 'user-1')
    })

    describe('POST /metahub/:metahubId/publication/:publicationId/sync', () => {
        const seedSyncPublication = () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                schemaName: 'mhb_publication-1',
                schemaSnapshot: null,
                activeVersionId: 'version-1'
            })
            mockFindPublicationVersionById.mockResolvedValue({
                id: 'version-1',
                publicationId: 'publication-1',
                branchId: 'branch-1',
                snapshotJson: { entities: {} }
            })
        }

        it('does not start a second schema synchronization while the publication lock is held', async () => {
            seedSyncPublication()
            mockAcquirePublicationLock.mockResolvedValue(false)

            const app = buildApp()
            const response = await request(app).post('/metahub/metahub-1/publication/publication-1/sync').send({}).expect(409)

            expect(response.body).toMatchObject({
                status: 'busy',
                code: 'SCHEMA_SYNC_IN_PROGRESS'
            })
            expect(mockSchemaExists).not.toHaveBeenCalled()
            expect(mockReleasePublicationLock).not.toHaveBeenCalled()
        })

        it('returns a safe error contract and does not persist raw DDL details', async () => {
            seedSyncPublication()
            mockGenerateFullSchema.mockRejectedValue(new Error('password=secret SELECT * FROM private_table'))

            const app = buildApp()
            const response = await request(app).post('/metahub/metahub-1/publication/publication-1/sync').send({}).expect(500)

            expect(response.body).toEqual({
                status: 'error',
                code: 'SCHEMA_SYNC_FAILED',
                message: 'Schema sync failed'
            })
            expect(JSON.stringify(response.body)).not.toContain('secret')
            expect(mockUpdatePublication).toHaveBeenCalledWith(expect.anything(), 'publication-1', expect.anything())
            expect(mockUpdatePublication).toHaveBeenCalledWith(expect.anything(), 'publication-1', {
                schemaStatus: 'error',
                schemaError: 'Schema sync failed'
            })
            expect(mockReleasePublicationLock).toHaveBeenCalledWith('publication-schema-sync:publication-1')
        })
    })

    describe('GET /metahub/:metahubId/publication/:publicationId/versions/:versionId/export', () => {
        it('returns 200 with snapshot envelope for valid version', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null
            })
            mockFindPublicationVersionById.mockResolvedValue({
                id: 'version-1',
                publicationId: 'publication-1',
                snapshotJson: { entities: [], version: 1, metahubId: 'metahub-1' },
                snapshotHash: 'abc123'
            })

            const app = buildApp()
            const res = await request(app).get('/metahub/metahub-1/publication/publication-1/versions/version-1/export').expect(200)

            expect(res.headers['content-type']).toMatch(/json/)
            expect(res.body).toHaveProperty('kind', 'metahub_snapshot_bundle')
            expect(res.body).toHaveProperty('snapshot')
        })

        it('returns 404 when version not found', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null
            })
            mockFindPublicationVersionById.mockResolvedValue(null)

            const app = buildApp()
            await request(app).get('/metahub/metahub-1/publication/publication-1/versions/version-missing/export').expect(404)
        })
    })

    describe('POST /metahub/:metahubId/publication/:publicationId/versions/import', () => {
        it('returns 400 for invalid envelope (missing kind)', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null,
                schemaName: 'mhb_test'
            })

            const app = buildApp()
            await request(app)
                .post('/metahub/metahub-1/publication/publication-1/versions/import')
                .send({ snapshot: {}, snapshotHash: 'abc' })
                .expect(400)
        })

        it('returns 400 for tampered hash', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null,
                schemaName: 'mhb_test'
            })

            const app = buildApp()
            await request(app)
                .post('/metahub/metahub-1/publication/publication-1/versions/import')
                .send({
                    kind: 'metahub_snapshot_bundle',
                    bundleVersion: 1,
                    exportedAt: new Date().toISOString(),
                    snapshot: { version: 1, metahubId: 'metahub-1', entities: [] },
                    snapshotHash: 'tampered-hash'
                })
                .expect(400)
        })

        it('rejects legacy Interpretation Network matrix metadata before creating a publication version', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null,
                schemaName: 'mhb_test'
            })

            const envelope = buildSnapshotEnvelope({
                snapshot: {
                    version: 1,
                    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334441',
                    entities: {
                        interpretation: {
                            codename: 'Interpretation',
                            fields: [{ codename: 'InterpretationMatrix', dataType: 'TABLE', childFields: [] }]
                        },
                        tableTemplate: {
                            codename: 'TableTemplate',
                            fields: [{ codename: 'TemplateMatrix', dataType: 'TABLE', childFields: [] }]
                        }
                    },
                    layoutZoneWidgets: [{ widgetKey: 'interpretationNetworkWorkspace' }]
                },
                metahub: {
                    id: '018f8a78-7b8f-7c1d-a111-222233334441',
                    name: { en: 'Imported metahub' },
                    codename: { en: 'imported-metahub' }
                }
            })

            const app = buildApp()
            const response = await request(app)
                .post('/metahub/metahub-1/publication/publication-1/versions/import')
                .send(envelope)
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid snapshot envelope', code: 'INVALID_SNAPSHOT_METADATA' })
            expect(mockCreatePublicationVersion).not.toHaveBeenCalled()
        })

        it('rejects invalid Dashboard widget placement graphs before creating a publication version', async () => {
            const layoutId = '0190a9b5-3cde-7abc-8def-0123456789b1'
            const envelope = buildSnapshotEnvelope({
                snapshot: {
                    version: 1,
                    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334441',
                    entities: {},
                    layouts: [
                        {
                            id: layoutId,
                            templateKey: 'dashboard',
                            scopeEntityId: null,
                            compositionMode: 'independent',
                            baseLayoutId: null,
                            config: {}
                        }
                    ],
                    layoutZoneWidgets: [
                        {
                            id: '0190a9b5-3cde-7abc-8def-0123456789b2',
                            layoutId,
                            instanceKey: 'orphan-widget',
                            parentWidgetId: '0190a9b5-3cde-7abc-8def-0123456789b3',
                            slotKey: 'column:main',
                            zone: 'center',
                            widgetKey: 'detailsTable',
                            sortOrder: 0,
                            config: {},
                            isActive: true
                        }
                    ]
                },
                metahub: {
                    id: '018f8a78-7b8f-7c1d-a111-222233334441',
                    name: { en: 'Imported metahub' },
                    codename: { en: 'imported-metahub' }
                }
            })

            const app = buildApp()
            const response = await request(app)
                .post('/metahub/metahub-1/publication/publication-1/versions/import')
                .send(envelope)
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid marketing layout snapshot', code: 'INVALID_MARKETING_LAYOUT_SNAPSHOT' })
            expect(mockFindPublicationById).not.toHaveBeenCalled()
            expect(mockCreatePublicationVersion).not.toHaveBeenCalled()
        })

        it('imports a new version, updates publication pointers, and requests manageMetahub permission', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null,
                schemaName: 'mhb_test'
            })
            mockListPublicationVersions.mockResolvedValue([
                { id: 'version-1', versionNumber: 1 },
                { id: 'version-2', versionNumber: 2 }
            ])
            mockCreatePublicationVersion.mockResolvedValue({
                id: 'version-3',
                publicationId: 'publication-1',
                versionNumber: 3,
                isActive: true
            })

            const app = buildApp()
            const response = await request(app)
                .post('/metahub/metahub-1/publication/publication-1/versions/import')
                .send(makeSnapshotEnvelope())
                .expect(201)

            expect(mockEnsureMetahubAccess).toHaveBeenCalledWith({}, 'user-1', 'metahub-1', 'manageMetahub')
            expect(mockDeactivatePublicationVersions).toHaveBeenCalledWith(transactionExecutors[0], 'publication-1')
            expect(mockCreatePublicationVersion).toHaveBeenCalledWith(
                transactionExecutors[0],
                expect.objectContaining({
                    publicationId: 'publication-1',
                    versionNumber: 3,
                    isActive: true
                })
            )
            expect(transactionExecutors[0].query).toHaveBeenCalledWith(
                'UPDATE metahubs.doc_publications SET active_version_id = $1 WHERE id = $2',
                ['version-3', 'publication-1']
            )
            expect(mockNotifyLinkedAppsUpdateAvailable).toHaveBeenCalledWith(mockExec, 'publication-1', 'version-3')
            expect(response.body).toMatchObject({
                version: {
                    id: 'version-3',
                    versionNumber: 3
                },
                importedFrom: {
                    sourceMetahubId: '018f8a78-7b8f-7c1d-a111-222233334441'
                }
            })
        })

        it('projects imported Product metadata before persisting and recomputes the stored snapshot hash', async () => {
            mockFindPublicationById.mockResolvedValue({
                id: 'publication-1',
                metahubId: 'metahub-1',
                name: { en: 'Publication' },
                description: null,
                schemaName: 'mhb_test'
            })
            mockCreatePublicationVersion.mockResolvedValue({
                id: 'version-3',
                publicationId: 'publication-1',
                versionNumber: 3,
                isActive: true
            })
            const secret = 'must-not-be-persisted'
            const normalizeRuntimeManifestMetadata = (metadata: unknown) => {
                if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
                const value = metadata as Record<string, unknown>
                const mmoomm = value.mmoomm as Record<string, unknown> | undefined
                const scene = mmoomm?.scene as Record<string, unknown> | undefined
                return {
                    generatedFrom: value.generatedFrom,
                    sourceProjectChecksum: value.sourceProjectChecksum,
                    ...(scene?.controlledObjectId ? { mmoomm: { scene: { controlledObjectId: scene.controlledObjectId } } } : {})
                }
            }
            const envelope = buildSnapshotEnvelope({
                snapshot: {
                    version: 1,
                    versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
                    metahubId: '018f8a78-7b8f-7c1d-a111-222233334441',
                    entities: {},
                    playcanvasRuntimeManifests: [
                        {
                            schemaVersion: '1',
                            projectId: 'project-1',
                            sceneId: 'scene-1',
                            assets: [],
                            scripts: [],
                            metadata: {
                                generatedFrom: 'playcanvasProjectStorageModel',
                                sourceProjectChecksum: 'a'.repeat(64),
                                mmoomm: { scene: { controlledObjectId: 'ship-1', accessToken: secret } },
                                arbitrary: secret
                            },
                            checksum: 'c'.repeat(64)
                        }
                    ]
                },
                metahub: {
                    id: '018f8a78-7b8f-7c1d-a111-222233334441',
                    name: { en: 'Imported metahub' },
                    codename: { en: 'imported-metahub' }
                }
            })

            const app = buildApp(normalizeRuntimeManifestMetadata)
            await request(app).post('/metahub/metahub-1/publication/publication-1/versions/import').send(envelope).expect(201)

            const stored = mockCreatePublicationVersion.mock.calls[0][1] as {
                snapshotJson: Record<string, any>
                snapshotHash: string
            }
            expect(stored.snapshotJson.playcanvasRuntimeManifests[0].metadata).toEqual({
                generatedFrom: 'playcanvasProjectStorageModel',
                sourceProjectChecksum: 'a'.repeat(64),
                mmoomm: { scene: { controlledObjectId: 'ship-1' } }
            })
            expect(stored.snapshotHash).toBe(computeSnapshotHash(stored.snapshotJson))
            expect(stored.snapshotHash).not.toBe(envelope.snapshotHash)
            expect(JSON.stringify(stored.snapshotJson)).not.toContain(secret)
        })
    })
})
