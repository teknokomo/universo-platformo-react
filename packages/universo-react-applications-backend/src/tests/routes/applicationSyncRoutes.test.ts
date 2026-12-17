import { createHash } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'
import type { RateLimitRequestHandler } from 'express-rate-limit'

const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')

type LocalizedTextFixture = {
    _schema: '1'
    _primary: string
    locales: Record<string, { version: number; content: string; createdAt: string; updatedAt: string; isActive: boolean }>
}

const vlcText = (content: string, primary = 'en'): LocalizedTextFixture => ({
    _schema: '1' as const,
    _primary: primary,
    locales: {
        [primary]: { content, version: 1, isActive: true, createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z' }
    }
})

const mockEntityPresentationEmpty = { name: vlcText('Unnamed') } as const

const mockSchemaHasTable = jest.fn(async () => false)
type SyncNoopQueryBuilder = {
    withSchema: jest.Mock
    from: jest.Mock
    table: jest.Mock
    into: jest.Mock
    where: jest.Mock
    andWhere: jest.Mock
    orWhere: jest.Mock
    whereIn: jest.Mock
    whereNotIn: jest.Mock
    select: jest.Mock
    orderBy: jest.Mock
    first: jest.Mock
    update: jest.Mock
    insert: jest.Mock
    del: jest.Mock
    onConflict: jest.Mock
    merge: jest.Mock
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise<unknown>
    catch: (reject: (reason: unknown) => unknown) => Promise<unknown>
    finally: (callback: () => void) => Promise<unknown>
}

const createNoopQueryBuilder = () => {
    let result: unknown = []
    const builder: SyncNoopQueryBuilder = {
        withSchema: jest.fn(() => builder),
        from: jest.fn(() => builder),
        table: jest.fn(() => builder),
        into: jest.fn(() => builder),
        where: jest.fn(() => builder),
        andWhere: jest.fn(() => builder),
        orWhere: jest.fn(() => builder),
        whereIn: jest.fn(() => builder),
        whereNotIn: jest.fn(() => builder),
        select: jest.fn(() => {
            result = []
            return builder
        }),
        orderBy: jest.fn(() => builder),
        first: jest.fn(() => {
            result = undefined
            return builder
        }),
        update: jest.fn(() => {
            result = 0
            return builder
        }),
        insert: jest.fn(() => {
            result = []
            return builder
        }),
        del: jest.fn(() => {
            result = 0
            return builder
        }),
        onConflict: jest.fn(() => builder),
        merge: jest.fn(() => {
            result = []
            return builder
        }),
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject),
        catch: (reject: (reason: unknown) => unknown) => Promise.resolve(result).catch(reject),
        finally: (callback: () => void) => Promise.resolve(result).finally(callback)
    }

    return builder
}
const mockTransactionContext = {
    schema: {
        withSchema: jest.fn(() => ({
            hasTable: mockSchemaHasTable
        }))
    },
    withSchema: jest.fn(() => createNoopQueryBuilder()),
    raw: jest.fn((value: unknown) => value)
}

const mockKnex = {
    transaction: jest.fn(async (callback: (trx: Record<string, unknown>) => Promise<unknown>) => callback(mockTransactionContext)),
    schema: {
        withSchema: jest.fn(() => ({
            hasTable: mockSchemaHasTable
        }))
    }
}

const mockEnsureApplicationAccess = jest.fn()
const mockFindApplicationCopySource = jest.fn()
const mockFindFirstConnectorByApplicationId = jest.fn()
const mockFindFirstConnectorPublicationLinkByConnectorId = jest.fn()
const mockListApplicationConnectorPublicationLinks = jest.fn()
const mockUpdateConnectorPublicationSchemaOptions = jest.fn()
const mockUpdateApplicationSyncFields = jest.fn()
const mockAcquireAdvisoryLock = jest.fn()
const mockReleaseAdvisoryLock = jest.fn()
const mockPersistApplicationSchemaSyncState = jest.fn()
const mockPersistConnectorSyncTouch = jest.fn()

jest.mock('@universo-react/database', () => ({
    __esModule: true,
    getKnex: jest.fn(() => mockKnex),
    qSchemaTable: jest.requireActual('@universo-react/database').qSchemaTable
}))

jest.mock('@universo-react/schema-ddl', () => ({
    __esModule: true,
    createDDLServices: jest.fn(),
    buildSchemaSnapshot: jest.fn((entities: unknown[]) => ({
        version: 1,
        generatedAt: '2026-03-13T10:00:00.000Z',
        hasSystemTables: true,
        entities: Object.fromEntries((entities as Array<{ id?: string }>).map((entity, index) => [entity.id ?? String(index), entity]))
    })),
    calculateSchemaDiff: jest.fn((oldSnapshot: { entities?: Record<string, unknown> } | null, entities: unknown[]) => {
        const previousEntities = Object.values(oldSnapshot?.entities ?? {})
        const hasChanges = JSON.stringify(previousEntities) !== JSON.stringify(entities)

        return {
            hasChanges,
            destructive: [],
            additive: hasChanges ? [{ description: 'Apply release bundle diff' }] : [],
            summary: hasChanges ? 'Apply release bundle diff' : 'No schema changes'
        }
    }),
    generateSchemaName: jest.fn((id: string) => `app_${id.replace(/-/g, '')}`),
    resolveEntityTableName: jest.fn(
        (entity: { physicalTableName?: string | null; codename?: string }) => entity.physicalTableName ?? entity.codename ?? null
    ),
    generateTableName: jest.fn(),
    generateColumnName: jest.fn(),
    generateChildTableName: jest.fn(),
    hasPhysicalRuntimeTable: jest.fn(
        (entity: { physicalTableEnabled?: boolean; physicalTableName?: string | null }) =>
            entity.physicalTableEnabled !== false && typeof entity.physicalTableName === 'string' && entity.physicalTableName.length > 0
    ),
    generateMigrationName: jest.fn(),
    uuidToLockKey: jest.fn((value: string) => value),
    acquireAdvisoryLock: (...args: unknown[]) => mockAcquireAdvisoryLock(...args),
    releaseAdvisoryLock: (...args: unknown[]) => mockReleaseAdvisoryLock(...args)
}))

jest.mock('../../routes/guards', () => ({
    __esModule: true,
    ensureApplicationAccess: (...args: unknown[]) => mockEnsureApplicationAccess(...args)
}))

jest.mock('../../persistence/applicationsStore', () => ({
    __esModule: true,
    updateApplicationSyncFields: (...args: unknown[]) => mockUpdateApplicationSyncFields(...args),
    findApplicationCopySource: (...args: unknown[]) => mockFindApplicationCopySource(...args)
}))

jest.mock('../../persistence/connectorsStore', () => ({
    __esModule: true,
    findFirstConnectorByApplicationId: (...args: unknown[]) => mockFindFirstConnectorByApplicationId(...args),
    findFirstConnectorPublicationLinkByConnectorId: (...args: unknown[]) => mockFindFirstConnectorPublicationLinkByConnectorId(...args),
    listApplicationConnectorPublicationLinks: (...args: unknown[]) => mockListApplicationConnectorPublicationLinks(...args),
    updateConnectorPublicationSchemaOptions: (...args: unknown[]) => mockUpdateConnectorPublicationSchemaOptions(...args)
}))

jest.mock('../../services/ApplicationSchemaSyncStateStore', () => ({
    __esModule: true,
    persistApplicationSchemaSyncState: (...args: unknown[]) => mockPersistApplicationSchemaSyncState(...args)
}))

jest.mock('../../services/ConnectorSyncTouchStore', () => ({
    __esModule: true,
    persistConnectorSyncTouch: (...args: unknown[]) => mockPersistConnectorSyncTouch(...args)
}))

import { createApplicationSyncRoutes, toStructuralSchemaSnapshot } from '../../routes/applicationSyncRoutes'
import * as syncLayoutPersistenceModule from '../../routes/sync/syncLayoutPersistence'
import { composePublishedApplicationPublications } from '../../routes/sync/syncPublicationComposition'
import { calculateSchemaDiff, createDDLServices } from '@universo-react/schema-ddl'
import {
    calculateApplicationReleaseChecksum,
    calculateCanonicalApplicationReleaseSnapshotHash,
    createApplicationReleaseBundle as createRawApplicationReleaseBundle,
    resolveApplicationReleaseSnapshotHash
} from '../../services/applicationReleaseBundle'

describe('applicationSyncRoutes', () => {
    const mockedCreateDDLServices = createDDLServices as jest.Mock
    const mockedCalculateSchemaDiff = calculateSchemaDiff as jest.Mock

    const ensureAuth = (req: Request, _res: Response, next: NextFunction) => {
        ;(req as Request & { user?: { id: string } }).user = { id: 'user-1' }
        next()
    }

    const mockRateLimiter: RateLimitRequestHandler = ((_req: Request, _res: Response, next: NextFunction) => {
        next()
    }) as RateLimitRequestHandler

    const errorHandler = (err: Error & { statusCode?: number; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
        if (res.headersSent) {
            return _next(err)
        }

        const statusCode = err.statusCode ?? err.status ?? 500
        res.status(statusCode).json({ error: err.message || 'Internal Server Error' })
    }

    const schemaOptionsTransactionExecutor = {
        query: jest.fn(async (_sql: string, _parameters?: unknown[]): Promise<unknown[]> => [])
    }
    const exec = {
        query: jest.fn(async (_sql: string, _params?: unknown[]): Promise<unknown[]> => []),
        transaction: jest.fn(async (callback: (executor: unknown) => Promise<unknown>) => callback(schemaOptionsTransactionExecutor)),
        isReleased: jest.fn(() => false),
        schema: {
            withSchema: jest.fn(() => ({
                hasTable: mockSchemaHasTable
            }))
        }
    }
    const baseCatalogEntity = {
        id: 'object-products',
        codename: 'products',
        kind: 'object',
        fields: [],
        presentation: mockEntityPresentationEmpty,
        config: {},
        physicalTableName: 'products',
        physicalTableEnabled: true
    }
    const baseConnectorId = '019c4f00-0000-7000-8000-000000000002'
    const baseLinkId = '019c4f00-0000-7000-8000-000000000003'
    const basePublicationId = '019c4f00-0000-7000-8000-000000000004'
    const basePublicationVersionId = '019c4f00-0000-7000-8000-000000000005'
    const uuidV7For = (label: string): string => {
        const bytes = Buffer.alloc(16)
        Buffer.from('019c4f000000', 'hex').copy(bytes, 0)
        createHash('sha256').update(label).digest().subarray(0, 10).copy(bytes, 6)
        bytes[6] = (bytes[6]! & 0x0f) | 0x70
        bytes[8] = (bytes[8]! & 0x3f) | 0x80
        const hex = bytes.toString('hex')
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
    const baseSourceGraph = {
        schemaVersion: 1 as const,
        sourceId: '019c4f00-0000-7000-8000-000000000001',
        namespace: 'main-metahub',
        owner: { kind: 'user' as const, id: '019c4f00-0000-4000-8000-000000000006' },
        dependencies: []
    }
    const baseSnapshot = {
        versionEnvelope: {
            structureVersion: '0.1.0',
            templateVersion: null,
            snapshotFormatVersion: 1 as const
        },
        metahubId: baseSourceGraph.sourceId,
        sourceGraph: baseSourceGraph,
        entities: {
            'object-products': baseCatalogEntity
        },
        elements: {},
        layouts: []
    }
    const baseSyncContext = {
        publicationId: basePublicationId,
        publicationVersionId: basePublicationVersionId,
        publicationVersionNumber: 1,
        snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(baseSnapshot, 'publication'),
        snapshot: baseSnapshot,
        entities: [baseCatalogEntity],
        publicationSnapshot: baseSnapshot
    }
    const syncContextForPublication = (publicationId: string, publicationVersionId: string, namespace: string) => {
        const sourceId = uuidV7For(`source-${publicationId}`)
        const snapshot = {
            ...baseSnapshot,
            metahubId: sourceId,
            sourceGraph: { ...baseSourceGraph, sourceId, namespace }
        }
        return {
            ...baseSyncContext,
            publicationId,
            publicationVersionId,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(snapshot, 'publication'),
            snapshot,
            publicationSnapshot: snapshot
        }
    }
    const buildSyncRequestBody = (
        syncContext: Parameters<typeof composePublishedApplicationPublications>[0][number]['syncContext'] = baseSyncContext,
        overrides: Record<string, unknown> = {}
    ) => ({
        confirmDestructive: false,
        expectedSourceCompositionLock: composePublishedApplicationPublications([
            {
                connectorId: baseConnectorId,
                connectorSortOrder: 0,
                connectorPublicationLinkId: baseLinkId,
                connectorPublicationLinkVersion: 1,
                publicationSortOrder: 0,
                syncContext
            }
        ]).sourceLock,
        expectedApplicationVersion: 1,
        ...overrides
    })
    it('scopes publication entity identity by kind and codename', () => {
        const sourceFor = (id: string, kind: string) => {
            const sourceId = uuidV7For(`source-${id}`)
            const entity = {
                ...baseCatalogEntity,
                id,
                codename: 'Main',
                kind,
                physicalTableEnabled: false
            }
            const snapshot = {
                ...baseSyncContext.snapshot,
                metahubId: sourceId,
                sourceGraph: { ...baseSourceGraph, sourceId, namespace: `main-${id}` },
                entities: { [id]: entity }
            }
            const syncContext = {
                ...baseSyncContext,
                publicationId: uuidV7For(`publication-${id}`),
                publicationVersionId: uuidV7For(`publication-version-${id}`),
                snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(snapshot, 'publication'),
                snapshot,
                entities: [entity],
                publicationSnapshot: snapshot
            }
            return {
                connectorId: uuidV7For(`connector-${id}`),
                connectorSortOrder: 0,
                connectorPublicationLinkId: uuidV7For(`link-${id}`),
                connectorPublicationLinkVersion: 1,
                publicationSortOrder: 0,
                syncContext
            }
        }

        const composed = composePublishedApplicationPublications([sourceFor('hub-main', 'hub'), sourceFor('object-main', 'object')])
        expect(composed.entities.map(({ kind, codename }) => `${kind}:${codename}`).sort()).toEqual(['hub:Main', 'object:Main'])
        expect(() => composePublishedApplicationPublications([sourceFor('hub-main', 'hub'), sourceFor('hub-main-copy', 'hub')])).toThrow(
            'entity identity "hub:Main"'
        )
    })
    const createApplicationReleaseBundle: typeof createRawApplicationReleaseBundle = (input) =>
        createRawApplicationReleaseBundle({
            ...input,
            ...(input.sourceKind === 'publication' && input.sourceCompositionLock === undefined
                ? { sourceCompositionLock: buildSyncRequestBody().expectedSourceCompositionLock }
                : {})
        })
    const previousSchemaSnapshot = createApplicationReleaseBundle({
        applicationId: 'application-1',
        applicationKey: 'application-1',
        releaseVersion: 'publication-version-0',
        sourceKind: 'publication',
        snapshot: {
            entities: {}
        },
        snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash({ entities: {} } as never, 'publication'),
        publicationId: basePublicationId,
        publicationVersionId: 'publication-version-0'
    }).incrementalMigration.payload.schemaSnapshot

    const configureDdlServices = (options?: {
        schemaExists?: boolean
        latestMigrations?: unknown[]
        diff?: {
            hasChanges: boolean
            destructive: Array<{ description: string }>
            additive: Array<{ description: string }>
            summary: string
        }
        generateFullSchemaResult?: {
            success: boolean
            schemaName: string
            tablesCreated: string[]
            errors?: string[]
        }
        applyAllChangesResult?: {
            success: boolean
            changesApplied: string[]
            errors?: string[]
        }
    }) => {
        const generator = {
            schemaExists: jest.fn().mockResolvedValue(options?.schemaExists ?? false),
            generateFullSchema: jest.fn().mockResolvedValue(
                options?.generateFullSchemaResult ?? {
                    success: true,
                    schemaName: 'app_application1',
                    tablesCreated: ['products'],
                    errors: []
                }
            ),
            generateSnapshot: jest.fn(() => ({ entities: [] })),
            syncSystemMetadata: jest.fn(),
            ensureSystemTables: jest.fn().mockResolvedValue(undefined)
        }
        const migrator = {
            calculateDiff: jest.fn().mockReturnValue(
                options?.diff ?? {
                    hasChanges: true,
                    destructive: [],
                    additive: [{ description: 'Add products table' }],
                    summary: 'Add products table'
                }
            ),
            applyAllChanges: jest.fn().mockResolvedValue(
                options?.applyAllChangesResult ?? {
                    success: true,
                    changesApplied: ['Add products table'],
                    errors: []
                }
            )
        }
        const latestMigrations = options?.latestMigrations ?? [{ meta: { seedWarnings: [] } }]
        const migrationManager = {
            getLatestMigration: jest.fn(),
            recordMigration: jest.fn().mockResolvedValue('migration-1')
        }

        for (const latestMigration of latestMigrations) {
            migrationManager.getLatestMigration.mockResolvedValueOnce(latestMigration)
        }

        mockedCreateDDLServices.mockReturnValue({ generator, migrator, migrationManager })
        return { generator, migrator, migrationManager }
    }

    const buildApp = (
        loadPublishedApplicationSyncContext: jest.Mock,
        options: {
            ensureAuth?: (req: Request, res: Response, next: NextFunction) => void
            syncExecutor?: unknown
        } = {}
    ) => {
        const app = express()
        app.use(express.json())
        app.use(
            '/',
            createApplicationSyncRoutes(
                options.ensureAuth ?? ensureAuth,
                () => (options.syncExecutor ?? (exec as unknown as DbExecutor)) as never,
                loadPublishedApplicationSyncContext,
                mockRateLimiter,
                mockRateLimiter
            )
        )
        app.use(errorHandler)
        return app
    }

    beforeEach(() => {
        jest.clearAllMocks()
        mockedCreateDDLServices.mockReset()
        exec.query.mockReset()
        exec.query.mockResolvedValue([])
        schemaOptionsTransactionExecutor.query.mockReset()
        schemaOptionsTransactionExecutor.query.mockResolvedValue([])
        mockSchemaHasTable.mockReset()
        mockSchemaHasTable.mockResolvedValue(false)
        mockedCalculateSchemaDiff.mockClear()
        mockTransactionContext.schema.withSchema.mockClear()
        mockKnex.transaction.mockImplementation(async (callback: (trx: Record<string, unknown>) => Promise<unknown>) =>
            callback(mockTransactionContext)
        )
        mockEnsureApplicationAccess.mockResolvedValue(undefined)
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            version: 1,
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        })
        mockFindFirstConnectorByApplicationId.mockResolvedValue({ id: baseConnectorId })
        mockFindFirstConnectorPublicationLinkByConnectorId.mockResolvedValue({
            id: baseLinkId,
            publicationId: basePublicationId,
            schemaOptions: null
        })
        mockListApplicationConnectorPublicationLinks.mockResolvedValue([
            {
                id: baseLinkId,
                connectorId: baseConnectorId,
                publicationId: basePublicationId,
                connectorName: { en: 'Main connector' },
                publicationName: { en: 'Main publication' },
                metahubName: { en: 'Main metahub' },
                metahubCodename: 'main-metahub',
                activePublicationVersionId: basePublicationVersionId,
                schemaOptions: {},
                sortOrder: 0,
                version: 1,
                createdAt: new Date('2026-01-01T00:00:00.000Z'),
                updatedAt: new Date('2026-01-01T00:00:00.000Z'),
                connectorSortOrder: 0
            }
        ])
        mockUpdateConnectorPublicationSchemaOptions.mockClear()
        mockUpdateConnectorPublicationSchemaOptions.mockResolvedValue(undefined)
        mockAcquireAdvisoryLock.mockResolvedValue(true)
        mockReleaseAdvisoryLock.mockResolvedValue(undefined)
    })

    it('returns 401 before resolving the sync executor when authentication has no user', async () => {
        const syncExecutor = jest.fn(() => exec)
        const unauthenticated = (_req: Request, _res: Response, next: NextFunction) => next()
        const app = express()
        app.use(express.json())
        app.use(
            '/',
            createApplicationSyncRoutes(
                unauthenticated,
                syncExecutor as unknown as () => DbExecutor,
                jest.fn(),
                mockRateLimiter,
                mockRateLimiter
            )
        )
        app.use(errorHandler)

        await request(app).get('/application/application-1/diff').expect(401)

        expect(syncExecutor).not.toHaveBeenCalled()
        expect(mockEnsureApplicationAccess).not.toHaveBeenCalled()
    })

    it('uses the trusted sync executor and passes the user to publication access checks', async () => {
        const syncExecutor = { query: jest.fn() }
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(null)
        const app = buildApp(loadPublishedApplicationSyncContext, { syncExecutor })

        await request(app).get('/application/application-1/diff').expect(409)

        expect(mockEnsureApplicationAccess).toHaveBeenCalledWith(syncExecutor, 'user-1', 'application-1', ['owner', 'admin'])
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(
            syncExecutor,
            basePublicationId,
            basePublicationVersionId,
            'user-1'
        )
    })

    it('denies an unauthorized application before reading its publication source', async () => {
        const syncExecutor = { query: jest.fn() }
        const loadPublishedApplicationSyncContext = jest.fn()
        const accessError = Object.assign(new Error('Access denied'), { statusCode: 403 })
        mockEnsureApplicationAccess.mockRejectedValue(accessError)
        const app = buildApp(loadPublishedApplicationSyncContext, { syncExecutor })

        await request(app).get('/application/application-1/diff').expect(403)

        expect(mockEnsureApplicationAccess).toHaveBeenCalledWith(syncExecutor, 'user-1', 'application-1', ['owner', 'admin'])
        expect(loadPublishedApplicationSyncContext).not.toHaveBeenCalled()
        expect(mockFindApplicationCopySource).not.toHaveBeenCalled()
    })

    it('returns 409 on sync when the publication-owned context seam returns null', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(null)

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody()).expect(409)

        expect(response.body).toEqual({
            error: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE',
            code: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE',
            message: 'A linked publication or one of its exact dependencies is unavailable or not accessible.'
        })
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, basePublicationId, basePublicationVersionId, 'user-1')
        expect(mockReleaseAdvisoryLock).toHaveBeenCalledTimes(1)
    })

    it('returns 409 on diff when the publication-owned context seam returns null', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(null)

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).get('/application/application-1/diff').expect(409)

        expect(response.body).toEqual({
            error: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE',
            code: 'APPLICATION_PUBLICATION_SOURCE_UNAVAILABLE',
            message: 'A linked publication or one of its exact dependencies is unavailable or not accessible.'
        })
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, basePublicationId, basePublicationVersionId, 'user-1')
    })

    it('previews all direct publication sources in deterministic order with pinned versions', async () => {
        const links = ['c', 'a', 'b'].map((key) => ({
            id: uuidV7For(`link-${key}`),
            connectorId: uuidV7For(`connector-${key}`),
            publicationId: uuidV7For(`publication-${key}`),
            connectorName: vlcText(`Connector ${key}`),
            publicationName: vlcText(`Publication ${key}`),
            metahubName: vlcText(`Metahub ${key}`),
            metahubCodename: `metahub-${key}`,
            activePublicationVersionId: uuidV7For(`version-${key}`),
            schemaOptions: {},
            sortOrder: 0,
            version: 1,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            connectorSortOrder: ['a', 'b', 'c'].indexOf(key) + 1
        }))
        mockListApplicationConnectorPublicationLinks.mockResolvedValueOnce(links)
        const versionNumbers: Record<string, number> = {
            [uuidV7For('publication-a')]: 11,
            [uuidV7For('publication-b')]: 22,
            [uuidV7For('publication-c')]: 33
        }
        const loadPublishedApplicationSyncContext = jest.fn(
            async (_executor: unknown, publicationId: string, versionId: string | undefined, _userId: string) => ({
                ...syncContextForPublication(publicationId, versionId ?? '', `metahub.${publicationId.replaceAll('-', '').slice(-12)}`),
                publicationVersionNumber: versionNumbers[publicationId]
            })
        )
        configureDdlServices({ schemaExists: false })
        const app = buildApp(loadPublishedApplicationSyncContext)

        const response = await request(app).get('/application/application-1/diff').expect(200)

        expect(response.body.sourceCompositionLock.sources.map((source: { linkId: string }) => source.linkId)).toEqual([
            uuidV7For('link-a'),
            uuidV7For('link-b'),
            uuidV7For('link-c')
        ])
        expect(response.body.sourcePreview.map((source: { publicationVersionNumber: number }) => source.publicationVersionNumber)).toEqual([
            11, 22, 33
        ])
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledTimes(3)
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, uuidV7For('publication-a'), uuidV7For('version-a'), 'user-1')
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, uuidV7For('publication-b'), uuidV7For('version-b'), 'user-1')
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, uuidV7For('publication-c'), uuidV7For('version-c'), 'user-1')
    })

    it('rejects conflicting workspace options across publication sources before schema preview', async () => {
        const links = ['enabled', 'not_requested'].map((workspaceModeRequested, index) => ({
            id: uuidV7For(`link-${index}`),
            connectorId: uuidV7For(`connector-${index}`),
            publicationId: uuidV7For(`publication-${index}`),
            connectorName: vlcText(`Connector ${index}`),
            publicationName: vlcText(`Publication ${index}`),
            metahubName: vlcText(`Metahub ${index}`),
            metahubCodename: `metahub-${index}`,
            activePublicationVersionId: uuidV7For(`version-${index}`),
            schemaOptions: { workspaceModeRequested },
            sortOrder: 0,
            version: 1,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            connectorSortOrder: index
        }))
        mockListApplicationConnectorPublicationLinks.mockResolvedValueOnce(links)
        const loadPublishedApplicationSyncContext = jest.fn(
            async (_executor: unknown, publicationId: string, versionId: string | undefined) =>
                syncContextForPublication(publicationId, versionId ?? '', `metahub.${publicationId.replaceAll('-', '').slice(-12)}`)
        )
        const app = buildApp(loadPublishedApplicationSyncContext)

        const response = await request(app).get('/application/application-1/diff').expect(409)

        expect(response.body.code).toBe('APPLICATION_PUBLICATION_SCHEMA_OPTIONS_CONFLICT')
        expect(mockedCreateDDLServices).not.toHaveBeenCalled()
    })

    it('rejects a changed application version before loading sources or starting DDL', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            version: 2,
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft'
        })
        const loadPublishedApplicationSyncContext = jest.fn()
        const app = buildApp(loadPublishedApplicationSyncContext)

        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody()).expect(409)

        expect(response.body.code).toBe('APPLICATION_PUBLICATION_PREVIEW_STALE')
        expect(loadPublishedApplicationSyncContext).not.toHaveBeenCalled()
        expect(mockedCreateDDLServices).not.toHaveBeenCalled()
    })

    it('rejects a partial preview token before acquiring the sync lock', async () => {
        const app = buildApp(jest.fn())

        const response = await request(app)
            .post('/application/application-1/sync')
            .send({ confirmDestructive: false, expectedApplicationVersion: 1 })
            .expect(400)

        expect(response.body.error).toBe('Validation failed')
        expect(mockAcquireAdvisoryLock).not.toHaveBeenCalled()
    })

    it('rejects a client-supplied irreversible workspace acknowledgement timestamp', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const app = buildApp(loadPublishedApplicationSyncContext)

        const response = await request(app)
            .post('/application/application-1/sync')
            .send(
                buildSyncRequestBody(baseSyncContext, {
                    schemaOptions: {
                        workspaceModeRequested: 'enabled',
                        acknowledgedIrreversibleWorkspaceEnablementAt: '2026-12-14T00:00:00.000Z'
                    }
                })
            )
            .expect(400)

        expect(response.body.error).toBe('Validation failed')
        expect(mockAcquireAdvisoryLock).not.toHaveBeenCalled()
        expect(loadPublishedApplicationSyncContext).not.toHaveBeenCalled()
        expect(mockedCreateDDLServices).not.toHaveBeenCalled()
    })

    it('rechecks the exact source lock immediately before applying schema changes', async () => {
        const link = {
            id: baseLinkId,
            connectorId: baseConnectorId,
            publicationId: basePublicationId,
            connectorName: { en: 'Main connector' },
            publicationName: { en: 'Main publication' },
            metahubName: { en: 'Main metahub' },
            metahubCodename: 'main-metahub',
            activePublicationVersionId: basePublicationVersionId,
            schemaOptions: {},
            sortOrder: 0,
            version: 1,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            connectorSortOrder: 0
        }
        mockListApplicationConnectorPublicationLinks.mockResolvedValueOnce([link]).mockResolvedValueOnce([{ ...link, version: 2 }])
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { generator } = configureDdlServices({ schemaExists: false })
        const app = buildApp(loadPublishedApplicationSyncContext)

        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody()).expect(409)

        expect(response.body.code).toBe('APPLICATION_PUBLICATION_PREVIEW_STALE')
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledTimes(2)
        expect(generator.generateFullSchema).not.toHaveBeenCalled()
    })

    it('rejects a target application version change during preview before starting DDL', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { generator } = configureDdlServices({ schemaExists: false })
        const application = {
            id: 'application-1',
            version: 1,
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        }
        mockFindApplicationCopySource.mockResolvedValueOnce(application).mockResolvedValueOnce({ ...application, version: 2 })
        const app = buildApp(loadPublishedApplicationSyncContext)

        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody()).expect(409)

        expect(response.body.code).toBe('APPLICATION_PUBLICATION_PREVIEW_STALE')
        expect(generator.generateFullSchema).not.toHaveBeenCalled()
    })

    it('accepts a legacy sync request without preview tokens and provisions a new schema', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft'
        })
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { generator, migrationManager } = configureDdlServices({
            schemaExists: false,
            latestMigrations: [{ meta: { seedWarnings: [] } }],
            generateFullSchemaResult: {
                success: true,
                schemaName: 'app_application1',
                tablesCreated: ['products'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).post('/application/application-1/sync').send({ confirmDestructive: false }).expect(200)

        expect(response.body).toEqual({
            status: 'created',
            schemaName: 'app_application1',
            tablesCreated: ['products'],
            message: 'Schema created with 1 table(s)'
        })
        expect(generator.schemaExists).toHaveBeenCalledWith('app_application1')
        expect(generator.generateFullSchema).toHaveBeenCalledWith(
            'app_application1',
            baseSyncContext.entities,
            expect.objectContaining({
                recordMigration: true,
                migrationDescription: 'initial_schema',
                publicationSnapshot: expect.objectContaining({
                    metahubId: baseSourceGraph.sourceId,
                    entities: baseSyncContext.publicationSnapshot.entities
                }),
                afterMigrationRecorded: expect.any(Function)
            })
        )
        expect(migrationManager.getLatestMigration).toHaveBeenCalledWith('app_application1')
        expect(mockUpdateApplicationSyncFields).toHaveBeenNthCalledWith(
            1,
            exec,
            expect.objectContaining({
                applicationId: 'application-1',
                schemaName: 'app_application1',
                userId: 'user-1'
            })
        )
        expect(mockUpdateApplicationSyncFields).toHaveBeenNthCalledWith(
            2,
            exec,
            expect.objectContaining({
                applicationId: 'application-1',
                schemaStatus: 'maintenance',
                userId: 'user-1'
            })
        )
    })

    it('persists connector schema options only after successful schema sync', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            workspacesEnabled: false
        })
        const syncContextWithWorkspacePolicy = {
            ...baseSyncContext,
            snapshotHash: null,
            snapshot: {
                ...baseSyncContext.snapshot,
                runtimePolicy: { workspaceMode: 'optional' }
            }
        }
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(syncContextWithWorkspacePolicy)
        const { generator } = configureDdlServices({
            schemaExists: false,
            latestMigrations: [{ meta: { seedWarnings: [] } }],
            generateFullSchemaResult: {
                success: true,
                schemaName: 'app_application1',
                tablesCreated: ['products'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        await request(app)
            .post('/application/application-1/sync')
            .send(
                buildSyncRequestBody(syncContextWithWorkspacePolicy, {
                    schemaOptions: {
                        workspaceModeRequested: 'enabled',
                        acknowledgeIrreversibleWorkspaceEnablement: true
                    }
                })
            )
            .expect(200)

        expect(schemaOptionsTransactionExecutor.query).toHaveBeenCalledWith(
            'SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))',
            ['application-copy:application-1']
        )
        expect(mockUpdateConnectorPublicationSchemaOptions).toHaveBeenCalledWith(schemaOptionsTransactionExecutor, {
            connectorId: baseConnectorId,
            linkId: baseLinkId,
            schemaOptions: expect.objectContaining({
                workspaceModeRequested: 'enabled',
                acknowledgedIrreversibleWorkspaceEnablementAt: expect.any(String)
            }),
            userId: 'user-1'
        })
        expect(generator.generateFullSchema.mock.invocationCallOrder[0]).toBeLessThan(
            mockUpdateConnectorPublicationSchemaOptions.mock.invocationCallOrder[0]
        )
    })

    it('does not persist connector schema options when schema sync fails', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            workspacesEnabled: false
        })
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        configureDdlServices({
            schemaExists: false,
            latestMigrations: [{ meta: { seedWarnings: [] } }],
            generateFullSchemaResult: {
                success: false,
                schemaName: 'app_application1',
                tablesCreated: [],
                errors: ['DDL failed']
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        await request(app)
            .post('/application/application-1/sync')
            .send(
                buildSyncRequestBody(baseSyncContext, {
                    schemaOptions: {
                        workspaceModeRequested: 'enabled',
                        acknowledgeIrreversibleWorkspaceEnablement: true
                    }
                })
            )
            .expect(500)

        expect(mockUpdateConnectorPublicationSchemaOptions).not.toHaveBeenCalled()
    })

    it('restores the previous schema health when layout materialization reports a blocked Hero copy', async () => {
        const application = {
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: null,
            schemaStatus: 'outdated',
            schemaError: 'Previously recorded sync issue',
            installedReleaseMetadata: null
        }
        mockFindApplicationCopySource.mockResolvedValue(application)
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        configureDdlServices({
            schemaExists: true,
            latestMigrations: [{ meta: {} }],
            applyAllChangesResult: {
                success: false,
                changesApplied: [],
                errors: ['Layout copy failed: APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT']
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/sync')
            .send(buildSyncRequestBody(baseSyncContext, { layoutResolutionPolicy: { default: 'copy_source_as_application' } }))
            .expect(409)

        expect(response.body).toMatchObject({
            status: 'conflict',
            error: 'APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT',
            code: 'APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT'
        })
        expect(mockUpdateApplicationSyncFields).toHaveBeenNthCalledWith(1, exec, expect.objectContaining({ schemaStatus: 'maintenance' }))
        expect(mockUpdateApplicationSyncFields).toHaveBeenNthCalledWith(
            2,
            exec,
            expect.objectContaining({
                applicationId: 'application-1',
                schemaStatus: 'outdated',
                schemaError: 'Previously recorded sync issue',
                userId: 'user-1'
            })
        )
        expect(mockUpdateConnectorPublicationSchemaOptions).not.toHaveBeenCalled()
    })

    it('rejects a blocked Hero copy before sync changes application schema health', async () => {
        const application = {
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: null,
            schemaStatus: 'outdated',
            schemaError: 'Previously recorded sync issue',
            installedReleaseMetadata: null
        }
        mockFindApplicationCopySource.mockResolvedValue(application)
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const blockedCopy = {
            type: 'LAYOUT_CONFLICT',
            scope: 'global',
            sourceLayoutId: 'layout-hero',
            applicationLayoutId: 'application-layout-hero',
            recommendedResolution: 'keep_local',
            copyAsApplicationUnavailable: true
        } as const
        const buildLayoutChanges = jest.spyOn(syncLayoutPersistenceModule, 'buildApplicationLayoutChanges').mockResolvedValue([blockedCopy])

        try {
            const app = buildApp(loadPublishedApplicationSyncContext)
            const response = await request(app)
                .post('/application/application-1/sync')
                .send(buildSyncRequestBody(baseSyncContext, { layoutResolutionPolicy: { default: 'copy_source_as_application' } }))
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT',
                code: 'APPLICATION_LAYOUT_ENTITY_BACKED_WIDGET_COPY_CONFLICT'
            })
            expect(buildLayoutChanges).toHaveBeenCalledTimes(1)
            expect(mockUpdateApplicationSyncFields).not.toHaveBeenCalled()
            expect(mockPersistApplicationSchemaSyncState).not.toHaveBeenCalled()
            expect(mockedCreateDDLServices).not.toHaveBeenCalled()
            expect(mockUpdateConnectorPublicationSchemaOptions).not.toHaveBeenCalled()
        } finally {
            buildLayoutChanges.mockRestore()
        }
    })

    it('includes TABLE child field metadata in create diff details for preview rendering', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft'
        })

        const tableFieldId = '019d1104-1add-7a40-974a-bd58f6f5e6b2'
        const childFieldId = '019d1105-0d7b-73ea-ab5c-8c513518e0c3'

        const previewSnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            metahubId: baseSourceGraph.sourceId,
            sourceGraph: baseSourceGraph,
            entities: {
                'hub-learning': {
                    id: 'hub-learning',
                    codename: {
                        _schema: '1' as const,
                        _primary: 'en' as const,
                        locales: {
                            en: {
                                content: 'Learning',
                                version: 1,
                                isActive: true,
                                createdAt: '1970-01-01T00:00:00.000Z',
                                updatedAt: '1970-01-01T00:00:00.000Z'
                            },
                            ru: {
                                content: 'Обучение',
                                version: 1,
                                isActive: true,
                                createdAt: '1970-01-01T00:00:00.000Z',
                                updatedAt: '1970-01-01T00:00:00.000Z'
                            }
                        }
                    },
                    kind: 'hub',
                    fields: [],
                    presentation: {
                        name: {
                            _schema: '1' as const,
                            _primary: 'en' as const,
                            locales: {
                                en: {
                                    content: 'Learning',
                                    version: 1,
                                    isActive: true,
                                    createdAt: '1970-01-01T00:00:00.000Z',
                                    updatedAt: '1970-01-01T00:00:00.000Z'
                                },
                                ru: {
                                    content: 'Обучение',
                                    version: 1,
                                    isActive: true,
                                    createdAt: '1970-01-01T00:00:00.000Z',
                                    updatedAt: '1970-01-01T00:00:00.000Z'
                                }
                            }
                        }
                    },
                    config: {}
                },
                'page-welcome': {
                    id: 'page-welcome',
                    codename: {
                        _schema: '1' as const,
                        _primary: 'en' as const,
                        locales: {
                            en: {
                                content: 'LearnerHome',
                                version: 1,
                                isActive: true,
                                createdAt: '1970-01-01T00:00:00.000Z',
                                updatedAt: '1970-01-01T00:00:00.000Z'
                            },
                            ru: {
                                content: 'ДоброПожаловать',
                                version: 1,
                                isActive: true,
                                createdAt: '1970-01-01T00:00:00.000Z',
                                updatedAt: '1970-01-01T00:00:00.000Z'
                            }
                        }
                    },
                    kind: 'page',
                    fields: [],
                    presentation: {
                        name: {
                            _schema: '1' as const,
                            _primary: 'en' as const,
                            locales: {
                                en: {
                                    content: 'Welcome',
                                    version: 1,
                                    isActive: true,
                                    createdAt: '1970-01-01T00:00:00.000Z',
                                    updatedAt: '1970-01-01T00:00:00.000Z'
                                },
                                ru: {
                                    content: 'Добро пожаловать',
                                    version: 1,
                                    isActive: true,
                                    createdAt: '1970-01-01T00:00:00.000Z',
                                    updatedAt: '1970-01-01T00:00:00.000Z'
                                }
                            }
                        }
                    },
                    hubs: ['hub-learning'],
                    config: {
                        blockContent: {
                            blocks: [
                                { id: 'title', type: 'header', data: { text: 'Welcome' } },
                                { id: 'intro', type: 'paragraph', data: { text: 'Intro' } }
                            ]
                        }
                    }
                },
                'set-config': {
                    id: 'set-config',
                    codename: 'LmsConfiguration',
                    kind: 'set',
                    fields: [],
                    presentation: mockEntityPresentationEmpty,
                    config: {}
                },
                'enum-status': {
                    id: 'enum-status',
                    codename: 'LearningResourceStatus',
                    kind: 'enumeration',
                    fields: [],
                    presentation: mockEntityPresentationEmpty,
                    config: {}
                },
                'object-resources': {
                    id: 'object-resources',
                    codename: 'resources',
                    kind: 'object',
                    fields: [
                        {
                            id: tableFieldId,
                            codename: 'NestedResources',
                            dataType: 'TABLE' as const,
                            isRequired: false,
                            isDisplayComponent: false,
                            presentation: mockEntityPresentationEmpty,
                            validationRules: {},
                            uiConfig: {},
                            sortOrder: 1,
                            childFields: [
                                {
                                    id: childFieldId,
                                    codename: 'NestedTitle',
                                    dataType: 'STRING' as const,
                                    isRequired: true,
                                    isDisplayComponent: true,
                                    presentation: mockEntityPresentationEmpty,
                                    validationRules: { localized: true },
                                    uiConfig: {},
                                    sortOrder: 1,
                                    parentComponentId: tableFieldId
                                }
                            ]
                        }
                    ],
                    presentation: mockEntityPresentationEmpty,
                    hubs: ['hub-learning'],
                    config: {},
                    physicalTableName: 'resources'
                }
            },
            entityTypeDefinitions: {
                hub: {
                    kindKey: 'hub',
                    codename: 'Hub',
                    presentation: { name: { en: 'Hubs', ru: 'Хабы' } },
                    ui: { sidebarOrder: 10 }
                },
                page: {
                    kindKey: 'page',
                    codename: 'Page',
                    presentation: { name: { en: 'Pages', ru: 'Страницы' } },
                    ui: { sidebarOrder: 20 }
                },
                set: {
                    kindKey: 'set',
                    codename: 'Set',
                    presentation: { name: { en: 'Sets', ru: 'Наборы' } },
                    ui: { sidebarOrder: 40 }
                },
                enumeration: {
                    kindKey: 'enumeration',
                    codename: 'Enumeration',
                    presentation: { name: { en: 'Enumerations', ru: 'Перечисления' } },
                    ui: { sidebarOrder: 50 }
                },
                object: {
                    kindKey: 'object',
                    codename: 'Object',
                    presentation: { name: { en: 'Objects', ru: 'Каталоги' } },
                    ui: { sidebarOrder: 30 }
                }
            },
            elements: {
                'object-resources': [
                    {
                        id: 'element-1',
                        sortOrder: 0,
                        data: {
                            NestedResources: [
                                {
                                    NestedTitle: {
                                        _schema: '1' as const,
                                        _primary: 'ru' as const,
                                        locales: {
                                            ru: {
                                                content: 'Чистая вода',
                                                version: 1,
                                                isActive: true
                                            }
                                        }
                                    }
                                }
                            ]
                        }
                    }
                ]
            },
            fixedValues: {
                'set-config': [
                    { id: 'constant-score', codename: 'DefaultPassingScore' },
                    { id: 'constant-attempts', codename: 'MaxAttempts' }
                ]
            },
            optionValues: {
                'enum-status': [
                    {
                        id: 'status-draft',
                        codename: 'Draft',
                        objectId: 'enum-status',
                        sortOrder: 0,
                        isDefault: true,
                        presentation: mockEntityPresentationEmpty
                    },
                    {
                        id: 'status-published',
                        codename: 'Published',
                        objectId: 'enum-status',
                        sortOrder: 1,
                        isDefault: false,
                        presentation: mockEntityPresentationEmpty
                    },
                    {
                        id: 'status-archived',
                        codename: 'Archived',
                        objectId: 'enum-status',
                        sortOrder: 2,
                        isDefault: false,
                        presentation: mockEntityPresentationEmpty
                    }
                ]
            },
            layouts: []
        }

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue({
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(previewSnapshot, 'publication'),
            snapshot: previewSnapshot,
            entities: Object.values(previewSnapshot.entities),
            publicationSnapshot: previewSnapshot
        })

        configureDdlServices({
            schemaExists: false
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).get('/application/application-1/diff').expect(200)

        expect(response.body.diff.details.create.tables[0].fields).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    id: childFieldId,
                    parentComponentId: tableFieldId
                })
            ])
        )
        expect(response.body.diff.details.create.tables[0].recordsPreview[0].data.NestedResources).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    NestedTitle: expect.objectContaining({
                        _primary: 'ru'
                    })
                })
            ])
        )
        expect(response.body.diff.details.create.entityGroups).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    kindKey: 'hub',
                    entities: [
                        expect.objectContaining({
                            id: 'hub-learning',
                            metrics: [{ key: 'linkedEntities', count: 2 }]
                        })
                    ]
                }),
                expect.objectContaining({
                    kindKey: 'page',
                    entities: [
                        expect.objectContaining({
                            id: 'page-welcome',
                            codename: expect.objectContaining({
                                locales: expect.objectContaining({
                                    ru: expect.objectContaining({ content: 'ДоброПожаловать' })
                                })
                            }),
                            metrics: [{ key: 'blocks', count: 2 }]
                        })
                    ]
                }),
                expect.objectContaining({
                    kindKey: 'object',
                    entities: [
                        expect.objectContaining({
                            id: 'object-resources',
                            fields: expect.arrayContaining([
                                expect.objectContaining({
                                    id: childFieldId,
                                    parentComponentId: tableFieldId
                                })
                            ]),
                            metrics: [
                                { key: 'fields', count: 2 },
                                { key: 'elements', count: 1 }
                            ]
                        })
                    ]
                }),
                expect.objectContaining({
                    kindKey: 'set',
                    entities: [
                        expect.objectContaining({
                            id: 'set-config',
                            metrics: [{ key: 'constants', count: 2 }]
                        })
                    ]
                }),
                expect.objectContaining({
                    kindKey: 'enumeration',
                    entities: [
                        expect.objectContaining({
                            id: 'enum-status',
                            metrics: [{ key: 'values', count: 3 }]
                        })
                    ]
                })
            ])
        )
    })

    it('hydrates publication lifecycle contract into the generated schema payload', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft'
        })

        const syncContextWithDisabledLifecycleFields = {
            ...baseSyncContext,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(
                {
                    ...baseSyncContext.snapshot,
                    systemFields: {
                        'object-products': {
                            fields: [
                                { key: 'app.published', enabled: false },
                                { key: 'app.published_at', enabled: false },
                                { key: 'app.published_by', enabled: false },
                                { key: 'app.archived', enabled: false },
                                { key: 'app.archived_at', enabled: false },
                                { key: 'app.archived_by', enabled: false },
                                { key: 'app.deleted', enabled: false },
                                { key: 'app.deleted_at', enabled: false },
                                { key: 'app.deleted_by', enabled: false }
                            ],
                            lifecycleContract: {
                                publish: { enabled: false, trackAt: false, trackBy: false },
                                archive: { enabled: false, trackAt: false, trackBy: false },
                                delete: { mode: 'hard', trackAt: false, trackBy: false }
                            }
                        }
                    }
                },
                'publication'
            ),
            snapshot: {
                ...baseSyncContext.snapshot,
                systemFields: {
                    'object-products': {
                        fields: [
                            { key: 'app.published', enabled: false },
                            { key: 'app.published_at', enabled: false },
                            { key: 'app.published_by', enabled: false },
                            { key: 'app.archived', enabled: false },
                            { key: 'app.archived_at', enabled: false },
                            { key: 'app.archived_by', enabled: false },
                            { key: 'app.deleted', enabled: false },
                            { key: 'app.deleted_at', enabled: false },
                            { key: 'app.deleted_by', enabled: false }
                        ],
                        lifecycleContract: {
                            publish: { enabled: false, trackAt: false, trackBy: false },
                            archive: { enabled: false, trackAt: false, trackBy: false },
                            delete: { mode: 'hard', trackAt: false, trackBy: false }
                        }
                    }
                }
            },
            publicationSnapshot: {
                ...baseSyncContext.publicationSnapshot,
                systemFields: {
                    'object-products': {
                        fields: [
                            { key: 'app.published', enabled: false },
                            { key: 'app.published_at', enabled: false },
                            { key: 'app.published_by', enabled: false },
                            { key: 'app.archived', enabled: false },
                            { key: 'app.archived_at', enabled: false },
                            { key: 'app.archived_by', enabled: false },
                            { key: 'app.deleted', enabled: false },
                            { key: 'app.deleted_at', enabled: false },
                            { key: 'app.deleted_by', enabled: false }
                        ],
                        lifecycleContract: {
                            publish: { enabled: false, trackAt: false, trackBy: false },
                            archive: { enabled: false, trackAt: false, trackBy: false },
                            delete: { mode: 'hard', trackAt: false, trackBy: false }
                        }
                    }
                }
            }
        }
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(syncContextWithDisabledLifecycleFields)
        const { generator } = configureDdlServices({
            schemaExists: false,
            latestMigrations: [{ meta: { seedWarnings: [] } }],
            generateFullSchemaResult: {
                success: true,
                schemaName: 'app_application1',
                tablesCreated: ['products'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        await request(app)
            .post('/application/application-1/sync')
            .send(buildSyncRequestBody(syncContextWithDisabledLifecycleFields))
            .expect(200)

        expect(generator.generateFullSchema).toHaveBeenCalledWith(
            'app_application1',
            [
                expect.objectContaining({
                    id: 'object-products',
                    config: expect.objectContaining({
                        systemFields: expect.objectContaining({
                            lifecycleContract: {
                                publish: { enabled: false, trackAt: false, trackBy: false },
                                archive: { enabled: false, trackAt: false, trackBy: false },
                                delete: { mode: 'hard', trackAt: false, trackBy: false }
                            }
                        })
                    })
                })
            ],
            expect.objectContaining({
                recordMigration: true
            })
        )
    })

    it('normalizes publication TABLE child fields and set constants before initial schema generation', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft'
        })

        const tableFieldId = '019d1104-1add-7a40-974a-bd58f6f5e6b2'
        const childFieldId = '019d1105-0d7b-73ea-ab5c-8c513518e0c3'
        const setFieldId = '019d10e2-8c41-7725-813e-598731237ab2'
        const valueGroupId = '019d0d8e-ddb0-7c8f-93f4-11048896d993'
        const constantId = '019d10d1-79ec-78bf-a0d9-1768ee647b33'

        const rawCatalogEntity = {
            id: 'object-resources',
            codename: 'resources',
            kind: 'object',
            fields: [
                {
                    id: tableFieldId,
                    codename: 'NestedResources',
                    dataType: 'TABLE' as const,
                    isRequired: false,
                    isDisplayComponent: false,
                    presentation: mockEntityPresentationEmpty,
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 1,
                    childFields: [
                        {
                            id: childFieldId,
                            codename: 'NestedTitle',
                            dataType: 'STRING' as const,
                            isRequired: true,
                            isDisplayComponent: true,
                            presentation: mockEntityPresentationEmpty,
                            validationRules: { localized: true, versioned: true },
                            uiConfig: {},
                            sortOrder: 1,
                            parentComponentId: tableFieldId
                        }
                    ]
                },
                {
                    id: setFieldId,
                    codename: 'Motto',
                    dataType: 'REF' as const,
                    isRequired: false,
                    isDisplayComponent: false,
                    targetEntityId: valueGroupId,
                    targetEntityKind: 'set',
                    targetConstantId: constantId,
                    presentation: mockEntityPresentationEmpty,
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 2
                }
            ],
            presentation: mockEntityPresentationEmpty,
            config: {},
            physicalTableName: 'resources'
        }

        const complexSyncSnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            metahubId: baseSourceGraph.sourceId,
            sourceGraph: baseSourceGraph,
            entities: {
                'object-resources': rawCatalogEntity
            },
            constants: {
                [valueGroupId]: [
                    {
                        id: constantId,
                        objectId: valueGroupId,
                        codename: 'MottoConstant',
                        dataType: 'STRING' as const,
                        presentation: {
                            name: {
                                _schema: '1' as const,
                                _primary: 'ru' as const,
                                locales: {
                                    ru: {
                                        content: 'Девиз',
                                        version: 1,
                                        isActive: true,
                                        createdAt: '1970-01-01T00:00:00.000Z',
                                        updatedAt: '1970-01-01T00:00:00.000Z'
                                    }
                                }
                            }
                        },
                        validationRules: {},
                        uiConfig: {},
                        value: {
                            _schema: '1' as const,
                            _primary: 'ru' as const,
                            locales: {
                                ru: {
                                    content: 'Все миры будут нашими!',
                                    version: 1,
                                    isActive: true,
                                    createdAt: '1970-01-01T00:00:00.000Z',
                                    updatedAt: '1970-01-01T00:00:00.000Z'
                                }
                            }
                        },
                        sortOrder: 0
                    }
                ]
            },
            elements: {},
            layouts: []
        }

        const syncContextWithNestedPublicationFields = {
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(complexSyncSnapshot, 'publication'),
            snapshot: complexSyncSnapshot,
            entities: [rawCatalogEntity],
            publicationSnapshot: complexSyncSnapshot
        }

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(syncContextWithNestedPublicationFields)
        const { generator } = configureDdlServices({
            schemaExists: false,
            latestMigrations: [{ meta: { seedWarnings: [] } }],
            generateFullSchemaResult: {
                success: true,
                schemaName: 'app_application1',
                tablesCreated: ['resources'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        await request(app)
            .post('/application/application-1/sync')
            .send(buildSyncRequestBody(syncContextWithNestedPublicationFields))
            .expect(200)

        expect(generator.generateFullSchema).toHaveBeenCalledWith(
            'app_application1',
            [
                expect.objectContaining({
                    id: 'object-resources',
                    fields: expect.arrayContaining([
                        expect.objectContaining({
                            id: tableFieldId,
                            dataType: 'TABLE' as const,
                            childFields: [
                                expect.objectContaining({
                                    id: childFieldId,
                                    parentComponentId: tableFieldId
                                })
                            ]
                        }),
                        expect.objectContaining({
                            id: childFieldId,
                            parentComponentId: tableFieldId,
                            dataType: 'STRING'
                        }),
                        expect.objectContaining({
                            id: setFieldId,
                            targetConstantId: constantId,
                            uiConfig: expect.objectContaining({
                                targetConstantId: constantId,
                                setConstantRef: expect.objectContaining({
                                    id: constantId,
                                    codename: 'MottoConstant',
                                    dataType: 'STRING' as const,
                                    value: expect.objectContaining({
                                        _primary: 'ru'
                                    })
                                })
                            })
                        })
                    ])
                })
            ],
            expect.objectContaining({
                recordMigration: true
            })
        )
    })

    it('migrates an existing schema even when publication hash matches but the executable payload changed', async () => {
        const tableFieldId = '019d1104-1add-7a40-974a-bd58f6f5e6b2'
        const childFieldId = '019d1105-0d7b-73ea-ab5c-8c513518e0c3'
        const setFieldId = '019d10e2-8c41-7725-813e-598731237ab2'
        const valueGroupId = '019d0d8e-ddb0-7c8f-93f4-11048896d993'
        const constantId = '019d10d1-79ec-78bf-a0d9-1768ee647b33'

        const rawCatalogEntity = {
            id: 'object-resources',
            codename: 'resources',
            kind: 'object',
            fields: [
                {
                    id: tableFieldId,
                    codename: 'NestedResources',
                    dataType: 'TABLE' as const,
                    isRequired: false,
                    isDisplayComponent: false,
                    presentation: mockEntityPresentationEmpty,
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 1,
                    childFields: [
                        {
                            id: childFieldId,
                            codename: 'NestedTitle',
                            dataType: 'STRING' as const,
                            isRequired: true,
                            isDisplayComponent: true,
                            presentation: mockEntityPresentationEmpty,
                            validationRules: { localized: true, versioned: true },
                            uiConfig: {},
                            sortOrder: 1,
                            parentComponentId: tableFieldId
                        }
                    ]
                },
                {
                    id: setFieldId,
                    codename: 'Motto',
                    dataType: 'REF' as const,
                    isRequired: false,
                    isDisplayComponent: false,
                    targetEntityId: valueGroupId,
                    targetEntityKind: 'set',
                    targetConstantId: constantId,
                    presentation: mockEntityPresentationEmpty,
                    validationRules: {},
                    uiConfig: {},
                    sortOrder: 2
                }
            ],
            presentation: mockEntityPresentationEmpty,
            config: {},
            physicalTableName: 'resources'
        }

        const publicationSnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: null,
                snapshotFormatVersion: 1 as const
            },
            metahubId: baseSourceGraph.sourceId,
            sourceGraph: baseSourceGraph,
            entities: {
                'object-resources': rawCatalogEntity
            },
            constants: {
                [valueGroupId]: [
                    {
                        id: constantId,
                        objectId: valueGroupId,
                        codename: 'MottoConstant',
                        dataType: 'STRING' as const,
                        presentation: {
                            name: {
                                _schema: '1' as const,
                                _primary: 'ru' as const,
                                locales: {
                                    ru: {
                                        content: 'Девиз',
                                        version: 1,
                                        isActive: true,
                                        createdAt: '1970-01-01T00:00:00.000Z',
                                        updatedAt: '1970-01-01T00:00:00.000Z'
                                    }
                                }
                            }
                        },
                        validationRules: {},
                        uiConfig: {},
                        value: {
                            _schema: '1' as const,
                            _primary: 'ru' as const,
                            locales: {
                                ru: {
                                    content: 'Все миры будут нашими!',
                                    version: 1,
                                    isActive: true,
                                    createdAt: '1970-01-01T00:00:00.000Z',
                                    updatedAt: '1970-01-01T00:00:00.000Z'
                                }
                            }
                        },
                        sortOrder: 0
                    }
                ]
            },
            elements: {},
            layouts: []
        }
        const publicationSnapshotHash = calculateCanonicalApplicationReleaseSnapshotHash(publicationSnapshot, 'publication')

        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: {
                version: 1,
                generatedAt: '2026-03-13T09:00:00.000Z',
                hasSystemTables: true,
                entities: {
                    'object-resources': {
                        id: 'object-resources',
                        codename: 'resources',
                        kind: 'object',
                        fields: [
                            {
                                id: tableFieldId,
                                codename: 'NestedResources',
                                dataType: 'TABLE' as const,
                                childFields: [
                                    {
                                        id: childFieldId,
                                        codename: 'NestedTitle',
                                        dataType: 'STRING' as const,
                                        parentComponentId: tableFieldId
                                    }
                                ]
                            },
                            {
                                id: setFieldId,
                                codename: 'Motto',
                                dataType: 'REF' as const,
                                targetEntityId: valueGroupId,
                                targetEntityKind: 'set',
                                targetConstantId: constantId,
                                uiConfig: {
                                    setConstantRef: {
                                        id: constantId
                                    }
                                }
                            }
                        ]
                    }
                }
            },
            schemaStatus: 'ready',
            installedReleaseMetadata: {
                releaseVersion: 'publication-version-1',
                snapshotHash: publicationSnapshotHash
            }
        })

        const syncContext = {
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            snapshotHash: publicationSnapshotHash,
            snapshot: publicationSnapshot,
            entities: [rawCatalogEntity],
            publicationSnapshot
        }
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(syncContext)
        const { migrator } = configureDdlServices({
            schemaExists: true,
            latestMigrations: [{ meta: { publicationSnapshotHash } }, { meta: { seedWarnings: [] } }],
            applyAllChangesResult: {
                success: true,
                changesApplied: ['Repair resources schema'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody(syncContext)).expect(200)

        expect(response.body).toEqual({
            status: 'migrated',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            changesApplied: ['Repair resources schema'],
            message: 'Schema migration applied successfully'
        })
        expect(migrator.applyAllChanges).toHaveBeenCalledWith(
            'app_019ccefc2f7b7b3682f485cdb1312268',
            expect.objectContaining({
                hasChanges: true
            }),
            expect.arrayContaining([
                expect.objectContaining({
                    id: 'object-resources',
                    fields: expect.arrayContaining([
                        expect.objectContaining({
                            id: childFieldId,
                            parentComponentId: tableFieldId
                        }),
                        expect.objectContaining({
                            id: setFieldId,
                            uiConfig: expect.objectContaining({
                                setConstantRef: expect.objectContaining({
                                    id: constantId,
                                    codename: 'MottoConstant'
                                })
                            })
                        })
                    ])
                })
            ]),
            false,
            expect.objectContaining({
                migrationDescription: 'schema_sync',
                publicationSnapshot: expect.objectContaining({
                    metahubId: baseSourceGraph.sourceId,
                    versionEnvelope: expect.any(Object),
                    entities: expect.any(Object),
                    fixedValues: expect.any(Object)
                }),
                afterMigrationRecorded: expect.any(Function)
            })
        )
    })

    it('normalizes schema snapshots to structural data without generatedAt noise', () => {
        const releaseBundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId
        })
        const releaseSchemaSnapshot = releaseBundle.incrementalMigration.payload.schemaSnapshot

        expect(
            toStructuralSchemaSnapshot({
                ...releaseSchemaSnapshot,
                generatedAt: '2026-03-14T09:00:00.000Z'
            })
        ).toEqual(toStructuralSchemaSnapshot(releaseSchemaSnapshot))
    })

    it('returns pending_confirmation when destructive changes are detected without confirmation', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { migrator } = configureDdlServices({
            schemaExists: true,
            latestMigrations: [{ meta: { publicationSnapshotHash: 'old-hash' } }],
            diff: {
                hasChanges: true,
                destructive: [{ description: 'Drop products table' }],
                additive: [{ description: 'Add products table' }],
                summary: 'Needs destructive confirmation'
            }
        })
        const destructiveDiff = {
            hasChanges: true,
            destructive: [{ description: 'Drop products table' }],
            additive: [{ description: 'Add products table' }],
            summary: 'Needs destructive confirmation'
        }
        mockedCalculateSchemaDiff.mockReturnValueOnce(destructiveDiff)
        mockedCalculateSchemaDiff.mockReturnValueOnce(destructiveDiff)

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody()).expect(200)

        expect(response.body).toEqual({
            status: 'pending_confirmation',
            diff: {
                hasChanges: true,
                hasDestructiveChanges: true,
                additive: ['Add products table'],
                destructive: ['Drop products table'],
                summary: 'Needs destructive confirmation'
            },
            message: 'Destructive changes detected. Set confirmDestructive=true to proceed.'
        })
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
        expect(mockUpdateConnectorPublicationSchemaOptions).not.toHaveBeenCalled()
        expect(mockUpdateApplicationSyncFields).toHaveBeenNthCalledWith(
            1,
            exec,
            expect.objectContaining({
                applicationId: 'application-1',
                schemaStatus: 'maintenance',
                userId: 'user-1'
            })
        )
        expect(mockUpdateApplicationSyncFields).toHaveBeenNthCalledWith(
            2,
            exec,
            expect.objectContaining({
                applicationId: 'application-1',
                schemaStatus: 'outdated',
                userId: 'user-1'
            })
        )
    })

    it('returns migrated when schema changes are applied successfully by the application-owned route', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { migrator } = configureDdlServices({
            schemaExists: true,
            latestMigrations: [{ meta: { publicationSnapshotHash: 'old-hash' } }, { meta: { seedWarnings: [] } }],
            diff: {
                hasChanges: true,
                destructive: [],
                additive: [{ description: 'Add products table' }],
                summary: 'Add products table'
            },
            applyAllChangesResult: {
                success: true,
                changesApplied: ['Add products table'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).post('/application/application-1/sync').send(buildSyncRequestBody()).expect(200)

        expect(response.body).toEqual({
            status: 'migrated',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            changesApplied: ['Add products table'],
            message: 'Schema migration applied successfully'
        })
        expect(migrator.applyAllChanges).toHaveBeenCalledWith(
            'app_019ccefc2f7b7b3682f485cdb1312268',
            expect.objectContaining({
                hasChanges: true,
                destructive: []
            }),
            baseSyncContext.entities,
            false,
            expect.objectContaining({
                recordMigration: true,
                migrationDescription: 'schema_sync',
                publicationSnapshot: expect.objectContaining({
                    metahubId: baseSourceGraph.sourceId,
                    versionEnvelope: expect.any(Object),
                    entities: baseSyncContext.publicationSnapshot.entities
                }),
                afterMigrationRecorded: expect.any(Function)
            })
        )
        expect(mockUpdateApplicationSyncFields).toHaveBeenCalledWith(
            exec,
            expect.objectContaining({
                applicationId: 'application-1',
                schemaStatus: 'maintenance',
                userId: 'user-1'
            })
        )
    })

    it('exports the canonical application release bundle from the linked publication', async () => {
        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).get('/application/application-1/release-bundle').expect(200)

        expect(response.body.bundle).toEqual(
            expect.objectContaining({
                kind: 'application_release_bundle',
                bundleVersion: 2,
                applicationKey: 'application-1',
                releaseVersion: basePublicationVersionId,
                manifest: expect.objectContaining({
                    publicationId: basePublicationId,
                    publicationVersionId: basePublicationVersionId,
                    snapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/u)
                })
            })
        )
    })

    it('exports the canonical application release bundle from the existing application runtime', async () => {
        const installedReleaseSchemaSnapshot = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            previousReleaseVersion: 'publication-version-0',
            previousSchemaSnapshot
        }).incrementalMigration.payload.schemaSnapshot

        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: null,
            schemaStatus: 'ready',
            appStructureVersion: 1,
            installedReleaseMetadata: {
                sourceKind: 'publication',
                releaseVersion: 'publication-version-1',
                snapshotHash: 'publication-snapshot-hash',
                baseSchemaSnapshot: previousSchemaSnapshot,
                releaseSchemaSnapshot: installedReleaseSchemaSnapshot
            }
        })
        exec.query.mockImplementation(async (sql: string) => {
            if (sql.includes('._app_objects')) {
                return [
                    {
                        id: 'object-1',
                        kind: 'object',
                        codename: 'products',
                        table_name: 'products',
                        presentation: mockEntityPresentationEmpty,
                        config: {}
                    },
                    {
                        id: 'set-1',
                        kind: 'set',
                        codename: 'statuses',
                        table_name: 'set_statuses',
                        presentation: mockEntityPresentationEmpty,
                        config: {}
                    }
                ]
            }
            if (sql.includes('._app_components')) {
                return [
                    {
                        id: 'field-1',
                        object_id: 'object-1',
                        codename: 'title',
                        sort_order: 0,
                        column_name: 'col_title',
                        data_type: 'STRING',
                        is_required: false,
                        is_display_component: true,
                        target_object_id: null,
                        target_object_kind: null,
                        parent_component_id: null,
                        presentation: mockEntityPresentationEmpty,
                        validation_rules: {},
                        ui_config: {}
                    },
                    {
                        id: 'field-2',
                        object_id: 'object-1',
                        codename: 'status',
                        sort_order: 1,
                        column_name: 'col_status',
                        data_type: 'REF',
                        is_required: false,
                        is_display_component: false,
                        target_object_id: 'set-1',
                        target_object_kind: 'set',
                        parent_component_id: null,
                        presentation: mockEntityPresentationEmpty,
                        validation_rules: {},
                        ui_config: {
                            targetConstantId: 'constant-1',
                            setConstantRef: {
                                id: 'constant-1',
                                codename: 'active',
                                dataType: 'STRING' as const,
                                value: 'active',
                                name: {
                                    _schema: '1' as const,
                                    _primary: 'en' as const,
                                    locales: {
                                        en: {
                                            content: 'Active',
                                            version: 1,
                                            isActive: true,
                                            createdAt: '1970-01-01T00:00:00.000Z',
                                            updatedAt: '1970-01-01T00:00:00.000Z'
                                        }
                                    }
                                }
                            }
                        }
                    }
                ]
            }
            if (sql.includes('FROM "app_019ccefc2f7b7b3682f485cdb1312268"."products"')) {
                return [
                    {
                        id: 'element-1',
                        col_title: 'Hello runtime',
                        col_status: 'constant-1'
                    }
                ]
            }
            return []
        })

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).get('/application/application-1/release-bundle?source=application').expect(200)

        expect(response.body.bundle).toEqual(
            expect.objectContaining({
                kind: 'application_release_bundle',
                bundleVersion: 2,
                applicationKey: 'application-1',
                releaseVersion: expect.stringMatching(/^application-runtime-v1-/),
                incrementalMigration: expect.objectContaining({
                    fromVersion: 'publication-version-1'
                }),
                manifest: expect.objectContaining({
                    sourceKind: 'application',
                    publicationId: null,
                    publicationVersionId: null
                }),
                snapshot: expect.objectContaining({
                    versionEnvelope: expect.objectContaining({
                        structureVersion: '0.1.0',
                        snapshotFormatVersion: 1
                    }),
                    entities: expect.objectContaining({
                        'object-1': expect.objectContaining({
                            codename: 'products'
                        })
                    }),
                    elements: expect.objectContaining({
                        'object-1': [
                            expect.objectContaining({
                                id: 'element-1',
                                data: expect.objectContaining({
                                    title: 'Hello runtime',
                                    status: 'constant-1'
                                })
                            })
                        ]
                    }),
                    fixedValues: expect.objectContaining({
                        'set-1': [
                            expect.objectContaining({
                                id: 'constant-1',
                                codename: 'active',
                                value: 'active'
                            })
                        ]
                    })
                })
            })
        )
        expect(response.body.bundle.incrementalMigration.fromVersion).toBe('publication-version-1')
        expect(response.body.bundle.incrementalMigration.baseSchemaSnapshot).toEqual(installedReleaseSchemaSnapshot)
        expect(mockFindFirstConnectorByApplicationId).not.toHaveBeenCalled()
        expect(loadPublishedApplicationSyncContext).not.toHaveBeenCalled()
    })

    it('reuses stored runtime release lineage when re-exporting an unchanged application-origin bundle', async () => {
        const expectedSnapshot = {
            versionEnvelope: {
                structureVersion: '0.1.0',
                templateVersion: 'application-runtime-v1-snapshot-hash',
                snapshotFormatVersion: 1
            },
            entities: {
                'object-1': {
                    id: 'object-1',
                    kind: 'object',
                    codename: 'products',
                    presentation: mockEntityPresentationEmpty,
                    fields: [
                        {
                            id: 'field-1',
                            codename: 'title',
                            dataType: 'STRING' as const,
                            isRequired: false,
                            isDisplayComponent: true,
                            targetEntityId: null,
                            targetEntityKind: null,
                            targetConstantId: null,
                            parentComponentId: null,
                            presentation: mockEntityPresentationEmpty,
                            validationRules: {},
                            uiConfig: {},
                            physicalColumnName: 'col_title'
                        }
                    ],
                    physicalTableName: 'products',
                    physicalTableEnabled: true,
                    config: {}
                }
            },
            elements: {
                'object-1': [
                    {
                        id: 'element-1',
                        data: {
                            title: 'Hello runtime'
                        },
                        sortOrder: 0
                    }
                ]
            }
        }
        const expectedSnapshotHash = resolveApplicationReleaseSnapshotHash(expectedSnapshot as never)
        const expectedBaseSchemaSnapshot = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: expectedSnapshot as never,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(expectedSnapshot as never, 'publication'),
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId
        }).incrementalMigration.payload.schemaSnapshot

        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: null,
            schemaStatus: 'ready',
            appStructureVersion: 1,
            installedReleaseMetadata: {
                sourceKind: 'release_bundle',
                releaseVersion: 'application-runtime-v1-snapshot-hash',
                previousReleaseVersion: 'publication-version-1',
                snapshotHash: expectedSnapshotHash,
                baseSchemaSnapshot: expectedBaseSchemaSnapshot,
                releaseSchemaSnapshot: expectedBaseSchemaSnapshot
            }
        })
        exec.query.mockImplementation(async (sql: string) => {
            if (sql.includes('._app_objects')) {
                return [
                    {
                        id: 'object-1',
                        kind: 'object',
                        codename: 'products',
                        table_name: 'products',
                        presentation: mockEntityPresentationEmpty,
                        config: {}
                    }
                ]
            }
            if (sql.includes('._app_components')) {
                return [
                    {
                        id: 'field-1',
                        object_id: 'object-1',
                        codename: 'title',
                        sort_order: 0,
                        column_name: 'col_title',
                        data_type: 'STRING',
                        is_required: false,
                        is_display_component: true,
                        target_object_id: null,
                        target_object_kind: null,
                        parent_component_id: null,
                        presentation: mockEntityPresentationEmpty,
                        validation_rules: {},
                        ui_config: {}
                    }
                ]
            }
            if (sql.includes('FROM "app_019ccefc2f7b7b3682f485cdb1312268"."products"')) {
                return [
                    {
                        id: 'element-1',
                        col_title: 'Hello runtime'
                    }
                ]
            }
            return []
        })

        const loadPublishedApplicationSyncContext = jest.fn()
        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app).get('/application/application-1/release-bundle?source=application').expect(200)

        expect(response.body.bundle.releaseVersion).toBe('application-runtime-v1-snapshot-hash')
        expect(response.body.bundle.incrementalMigration.fromVersion).toBe('publication-version-1')
        expect(response.body.bundle.incrementalMigration.baseSchemaSnapshot).toEqual(expectedBaseSchemaSnapshot)
        expect(response.body.bundle.bootstrap.payload.entities).toEqual(expect.any(Array))
        expect(response.body.bundle.incrementalMigration.payload.schemaSnapshot).toEqual(
            expect.objectContaining({ entities: expect.any(Object) })
        )
    })

    it('applies a release bundle through the fresh-install baseline path without entering the legacy diff path', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId
        })

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { generator, migrator } = configureDdlServices({
            schemaExists: false,
            latestMigrations: [{ meta: { seedWarnings: [] } }],
            generateFullSchemaResult: {
                success: true,
                schemaName: 'app_application1',
                tablesCreated: ['products'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(200)

        expect(response.body).toEqual({
            status: 'created',
            schemaName: 'app_application1',
            tablesCreated: ['products'],
            message: 'Schema created with 1 table(s)'
        })
        expect(generator.generateFullSchema).toHaveBeenCalledWith(
            'app_application1',
            bundle.bootstrap.payload.entities,
            expect.objectContaining({
                migrationDescription: 'initial_schema',
                publicationSnapshot: bundle.snapshot,
                afterMigrationRecorded: expect.any(Function)
            })
        )
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, basePublicationId, basePublicationVersionId, 'user-1')
        expect(generator.schemaExists).toHaveBeenCalledWith('app_application1')
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
    })

    it('rejects a publication bundle with a stale source lock before applying DDL', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        })

        const staleLock = composePublishedApplicationPublications([
            {
                connectorId: baseConnectorId,
                connectorSortOrder: 1,
                connectorPublicationLinkId: baseLinkId,
                connectorPublicationLinkVersion: 1,
                publicationSortOrder: 0,
                syncContext: baseSyncContext
            }
        ]).sourceLock
        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-stale',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            sourceCompositionLock: staleLock
        })

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { generator, migrator } = configureDdlServices({ schemaExists: false })
        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(409)

        expect(response.body.code).toBe('APPLICATION_PUBLICATION_PREVIEW_STALE')
        expect(loadPublishedApplicationSyncContext).toHaveBeenCalledWith(exec, basePublicationId, basePublicationVersionId, 'user-1')
        expect(generator.schemaExists).not.toHaveBeenCalled()
        expect(generator.generateFullSchema).not.toHaveBeenCalled()
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
    })

    it('applies a release bundle through the upgrade migration path', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: previousSchemaSnapshot,
            schemaStatus: 'draft',
            installedReleaseMetadata: {
                releaseVersion: 'publication-version-0'
            }
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            previousReleaseVersion: 'publication-version-0',
            previousSchemaSnapshot
        })

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { migrator } = configureDdlServices({
            schemaExists: true,
            latestMigrations: [{ meta: { publicationSnapshotHash: 'old-hash' } }, { meta: { seedWarnings: [] } }],
            diff: {
                hasChanges: true,
                destructive: [],
                additive: [{ description: 'Add products table' }],
                summary: 'Add products table'
            },
            applyAllChangesResult: {
                success: true,
                changesApplied: ['Add products table'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(200)

        expect(response.body).toEqual({
            status: 'migrated',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            changesApplied: ['Add products table'],
            message: 'Schema migration applied successfully'
        })
        expect(migrator.applyAllChanges).toHaveBeenCalledWith(
            'app_019ccefc2f7b7b3682f485cdb1312268',
            bundle.incrementalMigration.diff,
            bundle.incrementalMigration.payload.entities,
            false,
            expect.objectContaining({
                migrationDescription: 'schema_sync',
                publicationSnapshot: bundle.snapshot,
                afterMigrationRecorded: expect.any(Function)
            })
        )
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
    })

    it('applies an application-origin release bundle through the upgrade migration path with preserved lineage', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: previousSchemaSnapshot,
            schemaStatus: 'draft',
            installedReleaseMetadata: {
                releaseVersion: 'publication-version-1'
            }
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'application-runtime-v53-abcdef123456',
            sourceKind: 'application',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: calculateCanonicalApplicationReleaseSnapshotHash(baseSyncContext.snapshot, 'application'),
            previousReleaseVersion: 'publication-version-1',
            previousSchemaSnapshot
        })

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { migrator } = configureDdlServices({
            schemaExists: true,
            latestMigrations: [{ meta: { publicationSnapshotHash: 'old-hash' } }, { meta: { seedWarnings: [] } }],
            diff: {
                hasChanges: true,
                destructive: [],
                additive: [{ description: 'Add products table' }],
                summary: 'Add products table'
            },
            applyAllChangesResult: {
                success: true,
                changesApplied: ['Add products table'],
                errors: []
            }
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(200)

        expect(response.body).toEqual({
            status: 'migrated',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            changesApplied: ['Add products table'],
            message: 'Schema migration applied successfully'
        })
        expect(migrator.applyAllChanges).toHaveBeenCalledTimes(1)
        expect(migrator.applyAllChanges).toHaveBeenCalledWith(
            'app_019ccefc2f7b7b3682f485cdb1312268',
            bundle.incrementalMigration.diff,
            bundle.incrementalMigration.payload.entities,
            false,
            expect.any(Object)
        )
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
    })

    it('rejects a release bundle when an executable artifact checksum is corrupted', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId
        })

        const corruptedBundle = {
            ...bundle,
            incrementalMigration: {
                ...bundle.incrementalMigration,
                checksum: 'corrupted'
            }
        }

        const loadPublishedApplicationSyncContext = jest.fn()
        const { generator, migrator } = configureDdlServices({
            schemaExists: true
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle: corruptedBundle })
            .expect(400)

        expect(response.body).toEqual({
            error: 'Invalid release bundle',
            message: 'Release bundle incremental checksum does not match the embedded executable payload'
        })
        expect(generator.schemaExists).not.toHaveBeenCalled()
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
    })

    it('rejects a release bundle when the manifest snapshot hash is tampered even if artifact checksums are recomputed', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: null,
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId
        })

        const tamperedSnapshotHash = 'f'.repeat(64)
        const tamperedBundle = {
            ...bundle,
            manifest: {
                ...bundle.manifest,
                snapshotHash: tamperedSnapshotHash
            },
            bootstrap: {
                ...bundle.bootstrap,
                checksum: calculateApplicationReleaseChecksum({
                    applicationKey: bundle.applicationKey,
                    releaseVersion: bundle.releaseVersion,
                    snapshotHash: tamperedSnapshotHash,
                    bootstrap: bundle.bootstrap.payload
                })
            },
            incrementalMigration: {
                ...bundle.incrementalMigration,
                checksum: calculateApplicationReleaseChecksum({
                    applicationKey: bundle.applicationKey,
                    fromVersion: bundle.incrementalMigration.fromVersion,
                    toVersion: bundle.releaseVersion,
                    snapshotHash: tamperedSnapshotHash,
                    incrementalMigration: bundle.incrementalMigration.payload
                })
            }
        }

        const loadPublishedApplicationSyncContext = jest.fn()
        const { generator, migrator } = configureDdlServices({
            schemaExists: true
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle: tamperedBundle })
            .expect(400)

        expect(response.body).toEqual({
            error: 'Invalid release bundle',
            message: 'Application release snapshot hash does not match the embedded snapshot state'
        })
        expect(generator.schemaExists).not.toHaveBeenCalled()
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
    })

    it('rejects a release bundle when the expected prior release does not match the installed release metadata', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: previousSchemaSnapshot,
            schemaStatus: 'draft',
            installedReleaseMetadata: {
                releaseVersion: 'publication-version-9'
            }
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            previousReleaseVersion: 'publication-version-0',
            previousSchemaSnapshot
        })

        const loadPublishedApplicationSyncContext = jest.fn()
        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(409)

        expect(response.body).toEqual({
            error: 'Release version mismatch',
            message: 'Bundle expects installed release publication-version-0, but application currently has publication-version-9.'
        })
    })

    it('rejects an incremental bundle when the tracked schema snapshot diverges from the embedded base snapshot', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: {
                ...previousSchemaSnapshot,
                generatedAt: '2026-03-13T11:00:00.000Z',
                entities: {
                    existing_catalog: {
                        id: 'existing-object',
                        codename: 'existing',
                        kind: 'object',
                        fields: []
                    }
                }
            },
            schemaStatus: 'draft',
            installedReleaseMetadata: {
                releaseVersion: 'publication-version-0'
            }
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId,
            previousReleaseVersion: 'publication-version-0',
            previousSchemaSnapshot
        })

        const loadPublishedApplicationSyncContext = jest.fn().mockResolvedValue(baseSyncContext)
        const { migrator } = configureDdlServices({
            schemaExists: true
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(409)

        expect(response.body).toEqual({
            status: 'error',
            error: 'Release schema snapshot mismatch',
            message:
                'Bundle incremental apply expects the tracked application schema snapshot to match the embedded base snapshot of the release.'
        })
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
    })

    it('rejects a baseline bundle for an existing schema when no installed release metadata is tracked yet', async () => {
        mockFindApplicationCopySource.mockResolvedValue({
            id: 'application-1',
            schemaName: 'app_019ccefc2f7b7b3682f485cdb1312268',
            schemaSnapshot: null,
            schemaStatus: 'draft',
            installedReleaseMetadata: null
        })

        const bundle = createApplicationReleaseBundle({
            applicationId: 'application-1',
            applicationKey: 'application-1',
            releaseVersion: 'publication-version-1',
            sourceKind: 'publication',
            snapshot: baseSyncContext.snapshot,
            snapshotHash: baseSyncContext.snapshotHash,
            publicationId: basePublicationId,
            publicationVersionId: basePublicationVersionId
        })

        const loadPublishedApplicationSyncContext = jest.fn()
        const { generator, migrator } = configureDdlServices({
            schemaExists: true
        })

        const app = buildApp(loadPublishedApplicationSyncContext)
        const response = await request(app)
            .post('/application/application-1/release-bundle/apply')
            .send({ confirmDestructive: false, bundle })
            .expect(409)

        expect(response.body).toEqual({
            error: 'Release version mismatch',
            message:
                'Bundle install is ambiguous for an existing schema without tracked installed_release_metadata. Resync from the publication source or initialize release metadata before applying a baseline bundle.'
        })
        expect(generator.schemaExists).not.toHaveBeenCalled()
        expect(migrator.calculateDiff).not.toHaveBeenCalled()
        expect(migrator.applyAllChanges).not.toHaveBeenCalled()
    })
})
