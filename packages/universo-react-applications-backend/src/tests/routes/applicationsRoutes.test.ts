jest.mock('@universo-react/admin-backend', () => ({
    __esModule: true,
    isSuperuser: jest.fn(async () => false),
    getGlobalRoleCodename: jest.fn(async () => null),
    hasSubjectPermission: jest.fn(async () => false)
}))

const mockCloneSchemaWithExecutor: jest.Mock = jest.fn(async (_executor?: unknown) => undefined)
const mockGenerateSchemaName: jest.Mock = jest.fn((id: string) => `app_${id.replace(/-/g, '')}`)
const mockGenerateChildTableName: jest.Mock = jest.fn((attributeId: string) => `tab_${attributeId.replace(/-/g, '')}`)
const mockIsValidSchemaName: jest.Mock = jest.fn(() => true)

const mockFindEffectiveLayoutApplication = jest.fn()
const mockFindEffectiveLayoutBaseWidgets = jest.fn()
const mockFindEffectiveLayoutEntity = jest.fn()
const mockEffectiveLayoutTablesExist = jest.fn()
const mockListEffectiveLayoutCandidates = jest.fn()
const mockListEffectiveLayoutWidgets = jest.fn()

jest.mock('@universo-react/schema-ddl', () => ({
    __esModule: true,
    cloneSchemaWithExecutor: (...args: unknown[]) => mockCloneSchemaWithExecutor(...args),
    generateSchemaName: (...args: unknown[]) => mockGenerateSchemaName(...(args as [string])),
    generateChildTableName: (...args: unknown[]) => mockGenerateChildTableName(...(args as [string])),
    isValidSchemaName: (...args: unknown[]) => mockIsValidSchemaName(...(args as [string]))
}))

jest.mock('../../persistence/effectiveLayoutStore', () => ({
    __esModule: true,
    findEffectiveLayoutApplication: (...args: unknown[]) => mockFindEffectiveLayoutApplication(...args),
    findEffectiveLayoutBaseWidgets: (...args: unknown[]) => mockFindEffectiveLayoutBaseWidgets(...args),
    findEffectiveLayoutEntity: (...args: unknown[]) => mockFindEffectiveLayoutEntity(...args),
    effectiveLayoutTablesExist: (...args: unknown[]) => mockEffectiveLayoutTablesExist(...args),
    listEffectiveLayoutCandidates: (...args: unknown[]) => mockListEffectiveLayoutCandidates(...args),
    listEffectiveLayoutWidgets: (...args: unknown[]) => mockListEffectiveLayoutWidgets(...args)
}))

// The runtime economy routes read the authoritative ship position from the live
// Colyseus flight room; route tests stub the bridge (no matchMaker available).
const mockDescribeFlightContext = jest.fn<Promise<unknown>, [string, string]>()
jest.mock('../../services/runtimeFlightRoomBridge', () => ({
    __esModule: true,
    describeFlightContext: (applicationId: string, userId: string, workspaceId: string | null) =>
        mockDescribeFlightContext(applicationId, userId, workspaceId)
}))

import { createHash } from 'crypto'
import type { Request, Response, NextFunction } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import { getGlobalRoleCodename, hasSubjectPermission, isSuperuser } from '@universo-react/admin-backend'
import { PLAYCANVAS_HOST_CONTRACT_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')
import type { DbExecutor } from '@universo-react/utils'
import { isUuidV7 } from '@universo-react/utils'
import { createMockDbExecutor, createMockDataStore } from '../utils/dbMocks'
import { createApplicationsRoutes } from '../../routes/applicationsRoutes'
import { ProductRuntimeAdapterRegistry, type ProductRuntimeAdapter } from '../../realtime/productRuntimeAdapterRegistry'
import { ROLE_PERMISSIONS } from '../../routes/guards'
import { RuntimeModulesService } from '../../services/runtimeModulesService'
import { RuntimeLedgerService } from '../../services/runtimeLedgersService'
import { UpdateFailure } from '../../shared/runtimeHelpers'
import { issueRuntimeRecordHandle } from '../../services/runtimeRecordHandle'
import { fingerprintEconomyTradeBody } from '../../services/runtimeEconomyService'
import { hashEconomyIdempotencyKey, hashLegacyEconomyIdempotencyKey } from '../../services/runtimeEconomyIdempotency'
import { createRuntimeEconomyPolicyFixture } from '../fixtures/runtimeEconomyPolicy'
import { buildRuntimeRecordAccessClause, type RuntimeObjectCollectionAttr } from '../../controllers/runtimeRowsController'
import { computePlayCanvasRuntimeManifestChecksum } from '../../controllers/runtimePlayCanvasController'
import {
    encodeLayoutWidgetConfigEnvelope,
    getDashboardWidgetDefinition,
    getLayoutWidgetDefinition,
    validateWidgetBindings
} from '@universo-react/types'

describe('Applications Routes', () => {
    const effectiveLayoutId = '0190a9b5-3cde-7abc-8def-0123456789d0'

    const buildEffectiveLayoutCandidate = (overrides: Record<string, unknown> = {}) => ({
        id: effectiveLayoutId,
        scope_entity_id: null,
        template_key: 'dashboard',
        name: { en: 'Dashboard' },
        description: null,
        config: { __layout: { composition: { mode: 'independent', baseLayoutId: null } } },
        is_active: true,
        is_default: true,
        sort_order: 0,
        source_kind: 'application',
        source_layout_id: null,
        source_snapshot_hash: null,
        source_content_hash: null,
        local_content_hash: null,
        sync_state: 'clean',
        is_source_excluded: false,
        source_deleted_at: null,
        source_deleted_by: null,
        version: 1,
        ...overrides
    })

    const buildEffectiveLayoutWidget = (overrides: Record<string, unknown>) => ({
        id: '0190a9b5-3cde-7abc-8def-0123456789d1',
        layout_id: effectiveLayoutId,
        zone: 'center',
        widget_key: 'detailsTable',
        instance_key: typeof overrides.id === 'string' ? overrides.id : 'widget-main',
        parent_widget_id: null,
        slot_key: null,
        sort_order: 0,
        config: {},
        source_config: null,
        source_widget_id: null,
        source_base_widget_id: null,
        is_customized: false,
        is_active: true,
        version: 1,
        ...overrides
    })

    const enableCanonicalRowReorderingLayout = () => {
        const definition = getDashboardWidgetDefinition('detailsTable')
        if (!definition) throw new Error('Expected detailsTable to be registered')
        const rowsSlot = definition.bindingSlots?.find(({ key }) => key === 'rows')
        if (!rowsSlot) throw new Error('Expected detailsTable rows binding slot')
        const rendererConfig = { variant: 'records', enableRowReordering: true }
        const bindings = validateWidgetBindings(definition, {
            version: 1,
            slots: [
                {
                    slot: 'rows',
                    targets: [
                        {
                            entityKind: 'object',
                            entityCodename: 'orders',
                            selector: { kind: 'record-set' },
                            projection: rowsSlot.requirements.components.map(({ field, componentCodename }) => ({
                                field,
                                componentCodename
                            }))
                        }
                    ]
                }
            ]
        })
        mockListEffectiveLayoutCandidates.mockResolvedValue([buildEffectiveLayoutCandidate()])
        mockListEffectiveLayoutWidgets.mockResolvedValue([
            buildEffectiveLayoutWidget({
                config: encodeLayoutWidgetConfigEnvelope(
                    { rendererConfig, neutral: { bindings } },
                    { templateKey: 'dashboard', widgetKey: 'detailsTable', zone: 'center', requireBindings: true }
                )
            })
        ])
    }

    const enableCanonicalRelationReorderingLayout = () => {
        const rendererConfig = {
            panels: [
                {
                    slotKey: 'panel:items',
                    title: { en: 'Course items', ru: 'Элементы курса' },
                    parentFieldCodename: 'CourseId',
                    sortOrderFieldCodename: 'SortOrder',
                    enableRowReordering: true
                }
            ]
        }
        const definition = getLayoutWidgetDefinition('relationBuilder', rendererConfig)
        if (!definition) throw new Error('Expected relationBuilder to be registered')
        const project = (slotKey: string) =>
            definition.bindingSlots
                ?.find(({ key }) => key === slotKey)
                ?.requirements.components.map(({ field, componentCodename }) => ({
                    field,
                    componentCodename
                })) ?? []
        const bindings = validateWidgetBindings(definition, {
            version: 1,
            slots: [
                {
                    slot: 'parent',
                    targets: [
                        {
                            entityKind: 'object',
                            entityCodename: 'Courses',
                            selector: { kind: 'record-set' },
                            projection: project('parent')
                        }
                    ]
                },
                {
                    slot: 'panel:items',
                    targets: [
                        {
                            entityKind: 'object',
                            entityCodename: 'CourseItems',
                            selector: { kind: 'relation-set', parentSlot: 'parent' },
                            projection: project('panel:items')
                        }
                    ]
                }
            ]
        })
        mockListEffectiveLayoutCandidates.mockResolvedValue([buildEffectiveLayoutCandidate()])
        mockListEffectiveLayoutWidgets.mockResolvedValue([
            buildEffectiveLayoutWidget({
                widget_key: 'relationBuilder',
                config: encodeLayoutWidgetConfigEnvelope(
                    { rendererConfig, neutral: { bindings } },
                    { templateKey: 'dashboard', widgetKey: 'relationBuilder', zone: 'center', requireBindings: true }
                )
            })
        ])
    }

    interface TestDataSource {
        query: jest.Mock
        transaction: jest.Mock
        isReleased: () => boolean
        manager: {
            query: jest.Mock
        }
    }

    // DbExecutor-compatible view used whenever the route expects the full
    // three-method contract (query/transaction/isReleased).
    const asDbExecutor = (executor: { query: (sql: string, parameters?: unknown[]) => Promise<unknown[]> }): DbExecutor =>
        ({
            query: (sql: string, parameters?: unknown[]) => executor.query(sql, parameters),
            transaction: (callback: (executor: DbExecutor) => Promise<unknown>) => callback(asDbExecutor(executor)),
            isReleased: () => false
        } as unknown as DbExecutor)

    const normalizeMembershipRow = (membership: Record<string, unknown> | null) =>
        membership
            ? {
                  ...membership,
                  id: membership.id ?? 'membership-id',
                  userId: membership.userId ?? membership.user_id ?? null,
                  applicationId: membership.applicationId ?? membership.application_id ?? null,
                  _uplCreatedAt: membership._uplCreatedAt ?? new Date()
              }
            : null

    const buildRuntimeSchemaName = (applicationId: string) => `app_${applicationId.replace(/-/g, '')}`

    const runtimeModulesTableFragment = (schemaName: string) => `FROM "${schemaName}"."_app_modules"`

    const buildOwnerOrSharedRuntimeConfig = (sharedObjectCodename = 'ContentAccessEntries') => ({
        runtimeLibrary: {
            shared: {
                objectCodename: sharedObjectCodename,
                targetObjectFieldCodename: 'TargetObjectCodename',
                targetRecordFieldCodename: 'TargetRecordId',
                principalTypeFieldCodename: 'PrincipalType',
                principalIdFieldCodename: 'PrincipalId',
                accessLevelFieldCodename: 'AccessLevel',
                allowedPrincipalTypes: ['workspaceMember', 'user']
            }
        },
        runtimeRecordAccess: {
            mode: 'ownerOrShared',
            ownerColumnName: '_upl_created_by',
            sharedRelationKey: 'shared'
        }
    })

    const runtimeAccessEntryComponents = [
        {
            id: 'target-object',
            codename: 'TargetObjectCodename',
            column_name: 'target_object_codename',
            data_type: 'STRING'
        },
        {
            id: 'target-record',
            codename: 'TargetRecordId',
            column_name: 'target_record_id',
            data_type: 'STRING'
        },
        {
            id: 'principal-type',
            codename: 'PrincipalType',
            column_name: 'principal_type',
            data_type: 'STRING'
        },
        {
            id: 'principal-id',
            codename: 'PrincipalId',
            column_name: 'principal_id',
            data_type: 'STRING'
        },
        {
            id: 'access-level',
            codename: 'AccessLevel',
            column_name: 'access_level',
            data_type: 'STRING'
        }
    ]

    const ensureAuth = (req: Request, _res: Response, next: NextFunction) => {
        ;(req as Request & { user?: { id: string } }).user = { id: 'test-user-id' }
        next()
    }

    // Mock rate limiters (no-op middleware for tests)
    const mockRateLimiter: RateLimitRequestHandler = ((_req: Request, _res: Response, next: NextFunction) => {
        next()
    }) as RateLimitRequestHandler

    // Error handler middleware for http-errors compatibility
    const errorHandler = (err: Error & { statusCode?: number; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
        console.error('[applicationsRoutes-test] Unhandled route error:', err)
        if (res.headersSent) {
            return _next(err)
        }
        const statusCode = err.statusCode || err.status || 500
        const message = err.message || 'Internal Server Error'
        res.status(statusCode).json({ error: message })
    }

    // Helper to build Express app with error handler
    const buildApp = (dataSource: TestDataSource) => {
        const app = express()
        app.use(express.json())
        app.use(
            '/applications',
            createApplicationsRoutes(ensureAuth, () => dataSource, mockRateLimiter, mockRateLimiter)
        )
        app.use(errorHandler)
        return app
    }

    const buildDataSource = () => {
        const applicationRepo = createMockDataStore()
        const applicationUserRepo = createMockDataStore()

        const { executor, txExecutor } = createMockDbExecutor()

        // Expose manager-like structure so existing test assertions on
        // dataSource.manager.query keep working with zero body changes.
        const dataSource = Object.assign(executor, {
            manager: { query: txExecutor.query }
        })

        ;(executor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
            if (sql.includes('applications.record_application_catalog_visibility_audit')) {
                return [{ id: 'mock-application-control-audit-id' }]
            }

            if (sql.includes('FROM applications.rel_application_users') || sql.includes('FROM "applications"."rel_application_users"')) {
                const membership = normalizeMembershipRow(
                    await applicationUserRepo.findOne({
                        where: {
                            applicationId: params?.[0],
                            userId: params?.[1]
                        }
                    })
                )
                return membership ? [membership] : []
            }

            if (sql.includes('pg_advisory_xact_lock_shared')) {
                return []
            }

            if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                const application = await applicationRepo.findOne({
                    where: {
                        id: params?.[0]
                    }
                })

                return application
                    ? [
                          {
                              id: application.id,
                              schemaName: (application as Record<string, unknown>).schemaName ?? null,
                              workspacesEnabled: (application as Record<string, unknown>).workspacesEnabled === true,
                              settings: ((application as Record<string, unknown>).settings as Record<string, unknown> | null) ?? null
                          }
                      ]
                    : []
            }

            return txExecutor.query(sql, params)
        })

        return {
            dataSource,
            executor,
            txExecutor,
            applicationRepo,
            applicationUserRepo
        }
    }

    beforeEach(() => {
        jest.restoreAllMocks()
        jest.clearAllMocks()
        mockCloneSchemaWithExecutor.mockClear()
        mockGenerateSchemaName.mockClear()
        mockGenerateChildTableName.mockClear()
        mockIsValidSchemaName.mockClear()
        mockIsValidSchemaName.mockReturnValue(true)
        ;(isSuperuser as jest.Mock).mockResolvedValue(false)
        ;(getGlobalRoleCodename as jest.Mock).mockResolvedValue(null)
        ;(hasSubjectPermission as jest.Mock).mockResolvedValue(false)
        mockFindEffectiveLayoutApplication.mockImplementation(async (_executor: unknown, applicationId: string) => ({
            id: applicationId,
            name: {},
            description: null,
            settings: null,
            isPublic: false,
            workspacesEnabled: false,
            schemaName: 'app_deadbeef',
            schemaStatus: 'ready',
            schemaSyncedAt: null,
            schemaError: null,
            version: 1,
            createdAt: new Date(0),
            updatedAt: new Date(0),
            updatedBy: null,
            schemaSnapshot: null,
            appStructureVersion: null,
            lastSyncedPublicationVersionId: null,
            installedReleaseMetadata: null
        }))
        mockFindEffectiveLayoutEntity.mockImplementation(
            async (_executor: unknown, _schemaName: string, targetKind: 'page' | 'object', selector: { value: string }) => [
                { id: selector.value, kind: targetKind === 'page' ? 'page' : 'object', codename: 'runtime-target' }
            ]
        )
        mockEffectiveLayoutTablesExist.mockResolvedValue(true)
        mockListEffectiveLayoutCandidates.mockResolvedValue([buildEffectiveLayoutCandidate()])
        mockListEffectiveLayoutWidgets.mockResolvedValue([])
        mockFindEffectiveLayoutBaseWidgets.mockResolvedValue([])
    })

    describe('GET /applications', () => {
        it('should return empty array for user with no applications', async () => {
            const { dataSource } = buildDataSource()
            ;(dataSource.query as jest.Mock).mockResolvedValue([])

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications').expect(200)

            expect(response.body).toMatchObject({
                items: [],
                total: 0,
                limit: 100,
                offset: 0
            })
        })

        it('should return applications with counts for authenticated user', async () => {
            const { dataSource } = buildDataSource()
            ;(dataSource.query as jest.Mock).mockResolvedValue([
                {
                    id: 'application-1',
                    name: 'Test Application',
                    description: 'Test Description',
                    isPublic: false,
                    schemaName: 'app_123',
                    schemaStatus: 'draft',
                    schemaSyncedAt: null,
                    schemaError: null,
                    version: 2,
                    createdAt: new Date('2025-01-01'),
                    updatedAt: new Date('2025-01-02'),
                    updatedBy: 'test-user-id',
                    connectorsCount: 2,
                    membersCount: 3,
                    membershipRole: 'owner',
                    windowTotal: '1'
                }
            ])

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications').expect(200)

            expect(response.body.items).toHaveLength(1)
            expect(response.body.items[0]).toMatchObject({
                id: 'application-1',
                name: 'Test Application',
                description: 'Test Description',
                connectorsCount: 2,
                membersCount: 3
            })
        })

        it('should support pagination parameters', async () => {
            const { dataSource } = buildDataSource()
            ;(dataSource.query as jest.Mock).mockResolvedValue([])

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications').query({ limit: 10, offset: 20 }).expect(200)

            expect(response.body).toMatchObject({
                items: [],
                total: 0,
                limit: 10,
                offset: 20
            })
        })

        it('should support search parameter', async () => {
            const { dataSource } = buildDataSource()
            ;(dataSource.query as jest.Mock).mockResolvedValue([])

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications').query({ search: 'test' }).expect(200)

            expect((dataSource.query as jest.Mock).mock.calls[0][0]).toContain('ILIKE')
            expect((dataSource.query as jest.Mock).mock.calls[0][1]).toContain('%test%')
            expect(response.body).toMatchObject({ items: [], total: 0 })
        })

        it('should keep public applications joinable for ordinary read-only users', async () => {
            const { dataSource } = buildDataSource()
            ;(hasSubjectPermission as jest.Mock).mockImplementation(async (_executor, _userId, subject: string, action = 'read') => {
                return subject === 'applications' && action === 'read'
            })
            ;(getGlobalRoleCodename as jest.Mock).mockResolvedValue('User')
            ;(dataSource.query as jest.Mock).mockResolvedValue([
                {
                    id: 'application-public',
                    name: 'Public Application',
                    description: 'Joinable application',
                    isPublic: true,
                    workspacesEnabled: true,
                    schemaName: 'app_public',
                    schemaStatus: 'synced',
                    schemaSyncedAt: null,
                    schemaError: null,
                    version: 1,
                    createdAt: new Date('2025-01-01'),
                    updatedAt: new Date('2025-01-02'),
                    updatedBy: 'owner-id',
                    connectorsCount: 1,
                    membersCount: 1,
                    membershipRole: null,
                    windowTotal: '1'
                }
            ])

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications').expect(200)

            expect(response.body.items[0]).toMatchObject({
                id: 'application-public',
                role: null,
                accessType: 'public',
                canJoin: true,
                canLeave: false,
                permissions: expect.objectContaining({ manageApplication: false })
            })
        })
    })

    describe('GET /applications/:applicationId/runtime', () => {
        it('allows joined members to load runtime data', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334470'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334471'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: {
                                _primary: 'en',
                                locales: {
                                    en: { content: 'orders' },
                                    ru: { content: 'orders_ru' }
                                }
                            },
                            table_name: 'orders',
                            presentation: null,
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }

                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 0 }]
                }

                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return []
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ layoutsExists: false, widgetsExists: false }]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app).get(`/applications/${runtimeApplicationId}/runtime`)
            expect(response.status).toBe(200)

            expect(response.body.section).toMatchObject({
                id: runtimeLinkedCollectionId,
                codename: 'orders'
            })
            expect(response.body.sections).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        id: runtimeLinkedCollectionId,
                        codename: 'orders'
                    })
                ])
            )
            expect(response.body.activeSectionId).toBe(runtimeLinkedCollectionId)
            expect(response.body.permissions).toMatchObject({
                createContent: false,
                editContent: false,
                deleteContent: false
            })
        })

        it('returns 404 when an explicit runtime section id is stale', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344b0'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-2222333344b1'
            const staleSectionId = '018f8a78-7b8f-7c1d-a111-2222333344b2'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'orders',
                            table_name: 'orders',
                            presentation: null,
                            config: null
                        }
                    ]
                }
                throw new Error(`Unexpected SQL after explicit runtime selector miss: ${sql}`)
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime`)
                .query({ sectionId: staleSectionId })
                .expect(404)

            expect(response.body).toEqual({
                error: 'Requested object not found in runtime schema',
                details: {
                    sectionId: staleSectionId,
                    objectCollectionId: staleSectionId,
                    objectCollectionCodename: null
                }
            })
        })

        it('keeps persisted layout and menu configuration out of the generic runtime row response', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344a0'
            const runtimePageId = '018f8a78-7b8f-7c1d-a111-2222333344a1'
            const runtimeObjectId = '018f8a78-7b8f-7c1d-a111-2222333344a2'
            const runtimeLayoutId = '018f8a78-7b8f-7c1d-a111-2222333344a3'
            const runtimeMenuWidgetId = '018f8a78-7b8f-7c1d-a111-2222333344a4'
            const runtimeTopWidgetId = '018f8a78-7b8f-7c1d-a111-2222333344a5'
            const runtimeRightWidgetId = '018f8a78-7b8f-7c1d-a111-2222333344a6'
            const runtimeBottomWidgetId = '018f8a78-7b8f-7c1d-a111-2222333344a7'
            const runtimeCenterWidgetId = '018f8a78-7b8f-7c1d-a111-2222333344a8'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            const sideMenuConfig = {
                availableModes: ['compact', 'overlay'],
                primaryMode: 'compact',
                rememberUserChoice: false
            }
            const menuWidgetConfig = { variant: 'generated' as const }
            mockListEffectiveLayoutCandidates.mockResolvedValue([
                buildEffectiveLayoutCandidate({
                    id: runtimeLayoutId,
                    config: { sideMenu: sideMenuConfig, __layout: { composition: { mode: 'independent', baseLayoutId: null } } }
                })
            ])
            mockListEffectiveLayoutWidgets.mockResolvedValue([
                buildEffectiveLayoutWidget({
                    id: runtimeMenuWidgetId,
                    layout_id: runtimeLayoutId,
                    widget_key: 'menuWidget',
                    sort_order: 0,
                    zone: 'left',
                    config: menuWidgetConfig
                }),
                buildEffectiveLayoutWidget({
                    id: runtimeTopWidgetId,
                    layout_id: runtimeLayoutId,
                    widget_key: 'header',
                    sort_order: 1,
                    zone: 'top',
                    config: {}
                }),
                buildEffectiveLayoutWidget({
                    id: runtimeRightWidgetId,
                    layout_id: runtimeLayoutId,
                    widget_key: 'divider',
                    sort_order: 2,
                    zone: 'right',
                    config: {}
                }),
                buildEffectiveLayoutWidget({
                    id: runtimeBottomWidgetId,
                    layout_id: runtimeLayoutId,
                    widget_key: 'footer',
                    sort_order: 3,
                    zone: 'bottom',
                    config: {}
                }),
                buildEffectiveLayoutWidget({
                    id: runtimeCenterWidgetId,
                    layout_id: runtimeLayoutId,
                    widget_key: 'columnsContainer',
                    sort_order: 4,
                    zone: 'center',
                    config: { columns: [{ slotKey: 'column:main', width: 12 }] }
                })
            ])
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimePageId,
                            kind: 'page',
                            codename: 'InterpretationNetworkIntro',
                            table_name: null,
                            presentation: { name: { en: 'Start' } },
                            config: { blockContent: { blocks: [] } }
                        },
                        {
                            id: runtimeObjectId,
                            kind: 'object',
                            codename: 'Structures',
                            table_name: 'structures',
                            presentation: { name: { en: 'Structures' } },
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }

                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 0 }]
                }

                if (sql.includes('information_schema.tables') && sql.includes('"layoutsExists"')) {
                    return [{ layoutsExists: true, widgetsExists: true }]
                }

                if (sql.includes('information_schema.tables') && sql.includes('"zoneWidgetsExists"')) {
                    return [{ zoneWidgetsExists: true }]
                }

                if (sql.includes('FROM information_schema.tables') && params?.[1] === '_app_layouts') {
                    return [{ exists: true }]
                }

                if (sql.includes('FROM information_schema.tables') && params?.[1] === '_app_widgets') {
                    return [{ exists: true }]
                }

                if (sql.includes('FROM "app_deadbeef"._app_layouts')) {
                    return [{ id: runtimeLayoutId, config: {} }]
                }

                if (sql.includes('FROM "app_deadbeef"._app_widgets')) {
                    return [
                        {
                            id: runtimeMenuWidgetId,
                            layout_id: runtimeLayoutId,
                            instance_key: runtimeMenuWidgetId,
                            parent_widget_id: null,
                            slot_key: null,
                            widget_key: 'menuWidget',
                            sort_order: 0,
                            zone: 'left',
                            config: menuWidgetConfig
                        },
                        {
                            id: runtimeTopWidgetId,
                            layout_id: runtimeLayoutId,
                            instance_key: runtimeTopWidgetId,
                            parent_widget_id: null,
                            slot_key: null,
                            widget_key: 'header',
                            sort_order: 1,
                            zone: 'top',
                            config: {}
                        },
                        {
                            id: runtimeRightWidgetId,
                            layout_id: runtimeLayoutId,
                            instance_key: runtimeRightWidgetId,
                            parent_widget_id: null,
                            slot_key: null,
                            widget_key: 'divider',
                            sort_order: 2,
                            zone: 'right',
                            config: {}
                        },
                        {
                            id: runtimeBottomWidgetId,
                            layout_id: runtimeLayoutId,
                            instance_key: runtimeBottomWidgetId,
                            parent_widget_id: null,
                            slot_key: null,
                            widget_key: 'footer',
                            sort_order: 3,
                            zone: 'bottom',
                            config: {}
                        },
                        {
                            id: runtimeCenterWidgetId,
                            layout_id: runtimeLayoutId,
                            instance_key: runtimeCenterWidgetId,
                            parent_widget_id: null,
                            slot_key: null,
                            widget_key: 'columnsContainer',
                            sort_order: 4,
                            zone: 'center',
                            config: { columns: [{ slotKey: 'column:main', width: 12 }] }
                        }
                    ]
                }

                if (sql.includes('SELECT *') && sql.includes('"app_deadbeef"."structures"')) {
                    return []
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app).get(`/applications/${runtimeApplicationId}/runtime`).expect(200)

            expect(response.body.activeSectionId).toBe(runtimePageId)
            expect(response.body.activeObjectCollectionId).toBeNull()
            expect(response.body).not.toHaveProperty('menus')
            expect(response.body).not.toHaveProperty('activeMenuId')
            expect(response.body).not.toHaveProperty('layoutConfig')
            expect(response.body).not.toHaveProperty('zoneWidgets')
        })

        it('applies runtime search, sort, and filters only through declared components', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334472'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334473'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const listQueries: Array<{ sql: string; params?: unknown[] }> = []

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'orders',
                            table_name: 'orders',
                            presentation: null,
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334474',
                            codename: 'Name',
                            column_name: 'name',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: { localized: true },
                            sort_order: 1,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334475',
                            codename: 'Score',
                            column_name: 'score',
                            data_type: 'NUMBER',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 2,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-22223333447f',
                            codename: 'AssignedUserId',
                            column_name: 'assigned_user_id',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 4,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-22223333448c',
                            codename: {
                                _primary: 'en',
                                locales: {
                                    en: { content: 'CompletedAt' },
                                    ru: { content: 'Завершено' }
                                }
                            },
                            column_name: 'completed_at',
                            data_type: 'DATETIME',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 5,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        }
                    ]
                }

                if (sql.includes('COUNT(*)::int AS total')) {
                    listQueries.push({ sql, params })
                    return [{ total: 1 }]
                }

                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    listQueries.push({ sql, params })
                    return [{ id: 'row-1', name: 'Alice Example', score: '95', assigned_user_id: 'test-user-id' }]
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false, settingsExists: false, zoneWidgetsExists: false }]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime`)
                .query({
                    objectCollectionId: runtimeLinkedCollectionId,
                    search: 'Alice%',
                    sort: JSON.stringify([
                        { field: 'Name', direction: 'asc' },
                        { field: 'CompletedAt', direction: 'asc' },
                        { field: 'score', direction: 'desc' }
                    ]),
                    filters: JSON.stringify([
                        { field: 'name', operator: 'contains', value: 'Alice%' },
                        { field: 'score', operator: 'greaterThanOrEqual', value: '80' },
                        { field: 'AssignedUserId', operator: 'equals', value: { runtime: 'currentUserId' } }
                    ])
                })
                .expect(200)

            expect(response.body.rows).toEqual([
                expect.objectContaining({ id: 'row-1', name: 'Alice Example', score: 95, assigned_user_id: 'test-user-id' })
            ])
            expect(response.body.columns).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        codename: 'CompletedAt',
                        field: 'completed_at'
                    })
                ])
            )
            const dataQuery = listQueries.find((entry) => entry.sql.includes('ORDER BY'))
            expect(dataQuery?.sql).toContain(
                `COALESCE("name"->'locales'->("name"->>'_primary')->>'content', "name"->'locales'->'en'->>'content', "name" #>> '{}', '') ASC NULLS LAST`
            )
            expect(dataQuery?.sql).toContain('"completed_at" ASC NULLS LAST')
            expect(dataQuery?.sql).toContain('"score" DESC NULLS LAST')
            expect(dataQuery?.sql).toContain(
                `COALESCE("name"->'locales'->("name"->>'_primary')->>'content', "name"->'locales'->'en'->>'content', "name" #>> '{}', '')::text ILIKE`
            )
            expect(dataQuery?.params).toEqual(expect.arrayContaining(['%Alice\\%%', 80, 'test-user-id', 100, 0]))
        })

        it('rejects runtime list sort and filter fields that are not declared components', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334476'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334477'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'orders',
                            table_name: 'orders',
                            presentation: null,
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334478',
                            codename: 'Name',
                            column_name: 'name',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 1,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        }
                    ]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime`)
                .query({
                    objectCollectionId: runtimeLinkedCollectionId,
                    sort: JSON.stringify([{ field: 'bad;drop', direction: 'asc' }]),
                    filters: JSON.stringify([{ field: 'payload', operator: 'contains', value: 'ignored' }])
                })
                .expect(400)

            expect(response.body).toMatchObject({
                error: 'Runtime list query references unknown or unsupported fields',
                fields: ['bad;drop', 'payload']
            })
        })

        it('applies metadata-driven shared library and owner-or-shared record access clauses for read-only members', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334476'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334477'
            const sharedEntriesObjectId = '018f8a78-7b8f-7c1d-a111-222233334478'
            const listQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: sharedEntriesObjectId,
                                kind: 'object',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            presentation: null,
                            config: {
                                runtimeLibrary: {
                                    shared: {
                                        objectCodename: 'ContentAccessEntries',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        principalTypeFieldCodename: 'PrincipalType',
                                        principalIdFieldCodename: 'PrincipalId',
                                        allowedPrincipalTypes: ['workspaceMember', 'user']
                                    }
                                },
                                runtimeRecordAccess: {
                                    mode: 'ownerOrShared',
                                    ownerColumnName: '_upl_created_by',
                                    sharedRelationKey: 'shared'
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === sharedEntriesObjectId) {
                        return [
                            {
                                id: 'target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            {
                                id: 'target-record',
                                codename: 'TargetRecordId',
                                column_name: 'target_record_id',
                                data_type: 'STRING'
                            },
                            {
                                id: 'principal-type',
                                codename: 'PrincipalType',
                                column_name: 'principal_type',
                                data_type: 'STRING'
                            },
                            {
                                id: 'principal-id',
                                codename: 'PrincipalId',
                                column_name: 'principal_id',
                                data_type: 'STRING'
                            }
                        ]
                    }
                    return [
                        {
                            id: 'title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 1,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    listQueries.push({ sql, params })
                    return [{ total: 1 }]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    listQueries.push({ sql, params })
                    return [{ id: 'row-1', title: 'Visible shared resource' }]
                }
                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false, settingsExists: false, zoneWidgetsExists: false }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime`)
                .query({ objectCollectionId: runtimeLinkedCollectionId, libraryView: 'shared' })
                .expect(200)

            const dataQuery = listQueries.find((entry) => entry.sql.includes('ORDER BY'))
            expect(dataQuery?.sql).toContain('"_upl_created_by" = $1')
            expect(dataQuery?.sql).toContain('FROM "app_deadbeef"."content_access_entries" rel')
            expect(dataQuery?.sql).toContain('rel."principal_type" = ANY(')
            expect(dataQuery?.params).toEqual(
                expect.arrayContaining(['test-user-id', 'LearningResources', ['workspaceMember', 'user'], 100, 0])
            )
        })

        it.each([
            {
                label: 'create',
                run: (app: ReturnType<typeof buildApp>, applicationId: string, objectCollectionId: string) =>
                    request(app)
                        .post(`/applications/${applicationId}/runtime/rows`)
                        .send({ objectCollectionId, data: { Title: 'Forbidden write' } })
            },
            {
                label: 'edit',
                run: (app: ReturnType<typeof buildApp>, applicationId: string, objectCollectionId: string, rowId: string) =>
                    request(app)
                        .patch(`/applications/${applicationId}/runtime/${rowId}`)
                        .send({ objectCollectionId, field: 'Title', value: 'Forbidden edit' })
            },
            {
                label: 'copy',
                run: (app: ReturnType<typeof buildApp>, applicationId: string, objectCollectionId: string, rowId: string) =>
                    request(app).post(`/applications/${applicationId}/runtime/rows/${rowId}/copy`).send({ objectCollectionId })
            },
            {
                label: 'delete',
                run: (app: ReturnType<typeof buildApp>, applicationId: string, objectCollectionId: string, rowId: string) =>
                    request(app).delete(`/applications/${applicationId}/runtime/rows/${rowId}`).query({ objectCollectionId })
            },
            {
                label: 'restore',
                run: (app: ReturnType<typeof buildApp>, applicationId: string, objectCollectionId: string, rowId: string) =>
                    request(app).post(`/applications/${applicationId}/runtime/rows/${rowId}/restore`).send({ objectCollectionId })
            }
        ])('rejects direct $label attempts for shared-viewer members before runtime metadata reads', async ({ run }) => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344c0'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-2222333344c1'
            const runtimeRowId = '018f8a78-7b8f-7c1d-a111-2222333344c2'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            const app = buildApp(dataSource)
            const response = await run(app, runtimeApplicationId, runtimeLinkedCollectionId, runtimeRowId).expect(403)

            expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })
    })

    describe('POST /applications/:applicationId/runtime/datasources/records/union', () => {
        it('runs records.union through the generic runtime list contract', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344a0'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333344a1'
            const courseObjectId = '018f8a78-7b8f-7c1d-a111-2222333344a2'
            const projectObjectId = '018f8a78-7b8f-7c1d-a111-2222333344a6'
            const projectRowId = '018f8a78-7b8f-7c1d-a111-2222333344a7'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const listQueries: Array<{ sql: string; params?: unknown[] }> = []
            let includeTimeOnlyComponent = false

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === projectObjectId) {
                        return [
                            {
                                id: projectObjectId,
                                kind: 'object',
                                codename: 'ContentProjects',
                                table_name: 'content_projects',
                                presentation: { locales: { en: { content: 'Content Projects' } }, _primary: 'en' },
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            presentation: { locales: { en: { content: 'Learning Resources' } }, _primary: 'en' },
                            config: null
                        },
                        {
                            id: courseObjectId,
                            kind: 'object',
                            codename: 'Courses',
                            table_name: 'courses',
                            presentation: { locales: { en: { content: 'Courses' } }, _primary: 'en' },
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === projectObjectId) {
                        return [
                            {
                                id: '018f8a78-7b8f-7c1d-a111-2222333344a8',
                                codename: 'Title',
                                column_name: 'title',
                                data_type: 'STRING',
                                is_required: false,
                                is_display_component: true,
                                presentation: null,
                                validation_rules: { localized: true, versioned: true },
                                sort_order: 1,
                                ui_config: null,
                                target_object_id: null,
                                target_object_kind: null
                            }
                        ]
                    }

                    const sourceComponents = [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a3',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 1,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a9',
                            codename: 'ProjectId',
                            column_name: 'project_id',
                            data_type: 'REF',
                            is_required: false,
                            is_display_component: false,
                            presentation: { locales: { en: { content: 'Project' } }, _primary: 'en' },
                            validation_rules: null,
                            sort_order: 2,
                            ui_config: null,
                            target_object_id: projectObjectId,
                            target_object_kind: 'object'
                        }
                    ]
                    return includeTimeOnlyComponent
                        ? [
                              ...sourceComponents,
                              {
                                  id: '018f8a78-7b8f-7c1d-a111-2222333344aa',
                                  codename: 'StartedAt',
                                  column_name: 'started_at',
                                  data_type: 'DATE',
                                  is_required: false,
                                  is_display_component: false,
                                  presentation: null,
                                  validation_rules: { dateComposition: 'time' },
                                  sort_order: 3,
                                  ui_config: null,
                                  target_object_id: null,
                                  target_object_kind: null
                              }
                          ]
                        : sourceComponents
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false }]
                }

                if (sql.includes('COUNT(*)::int AS total')) {
                    listQueries.push({ sql, params })
                    return [{ total: 2 }]
                }

                if (sql.includes('SELECT row_data AS row')) {
                    listQueries.push({ sql, params })
                    return [
                        {
                            row: {
                                id: `${courseObjectId}:018f8a78-7b8f-7c1d-a111-2222333344a5`,
                                __runtimeObjectCollectionId: courseObjectId,
                                __runtimeObjectCollectionCodename: 'Courses',
                                __runtimeSourceRowId: '018f8a78-7b8f-7c1d-a111-2222333344a5',
                                __runtimeDisplayType: 'Courses',
                                _upl_version: 7,
                                title: 'Safety',
                                project: { id: projectRowId, label: 'Onboarding' }
                            }
                        },
                        {
                            row: {
                                id: `${resourceObjectId}:018f8a78-7b8f-7c1d-a111-2222333344a4`,
                                __runtimeObjectCollectionId: resourceObjectId,
                                __runtimeObjectCollectionCodename: 'LearningResources',
                                __runtimeSourceRowId: '018f8a78-7b8f-7c1d-a111-2222333344a4',
                                __runtimeDisplayType: 'Learning Resources',
                                _upl_version: 3,
                                title: 'Welcome',
                                project: { id: projectRowId, label: 'Onboarding' }
                            }
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    listQueries.push({ sql, params })
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344a4', title: { locales: { en: { content: 'Welcome' } } } }]
                }

                if (sql.includes('FROM "app_deadbeef"."courses"')) {
                    listQueries.push({ sql, params })
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344a5', title: { locales: { en: { content: 'Safety' } } } }]
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [
                            { sectionId: resourceObjectId, titleField: 'Title', projectField: 'ProjectId' },
                            { sectionCodename: 'Courses', titleField: 'Title', projectField: 'ProjectId' }
                        ],
                        query: {
                            search: 'Safe',
                            sort: [{ field: 'title', direction: 'asc' }]
                        }
                    },
                    limit: 20,
                    offset: 0,
                    locale: 'ru'
                })
                .expect(200)

            expect(response.body.pagination).toMatchObject({ total: 2, limit: 20, offset: 0 })
            expect(response.body.rows).toEqual([
                expect.objectContaining({
                    id: `${courseObjectId}:018f8a78-7b8f-7c1d-a111-2222333344a5`,
                    __runtimeObjectCollectionId: courseObjectId,
                    __runtimeSourceRowId: '018f8a78-7b8f-7c1d-a111-2222333344a5',
                    _upl_version: 7,
                    title: 'Safety',
                    project: { id: projectRowId, label: 'Onboarding' }
                }),
                expect.objectContaining({
                    id: `${resourceObjectId}:018f8a78-7b8f-7c1d-a111-2222333344a4`,
                    __runtimeObjectCollectionId: resourceObjectId,
                    __runtimeSourceRowId: '018f8a78-7b8f-7c1d-a111-2222333344a4',
                    _upl_version: 3,
                    title: 'Welcome',
                    project: { id: projectRowId, label: 'Onboarding' }
                })
            ])
            expect(response.body.columns.map((column: { field: string }) => column.field)).toEqual(['type', 'title', 'project'])
            expect(listQueries.some((entry) => entry.sql.includes('ILIKE'))).toBe(true)
            expect(listQueries.some((entry) => entry.sql.includes('"content_projects"'))).toBe(true)
            expect(listQueries.some((entry) => entry.sql.includes("->'locales'->'ru'->>'content'"))).toBe(true)

            includeTimeOnlyComponent = true
            listQueries.length = 0
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [{ sectionId: resourceObjectId }],
                        query: { filters: [{ field: 'StartedAt', operator: 'equals', value: '08:30' }] }
                    },
                    limit: 20,
                    offset: 0
                })
                .expect(200)

            const timeFilterQuery = listQueries.find((entry) => entry.sql.includes('COUNT(*)::int AS total'))
            expect(timeFilterQuery?.sql).toContain('"started_at" =')
            expect(timeFilterQuery?.params).toContain('08:30:00')

            listQueries.length = 0
            const invalidTimeFilterResponse = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [{ sectionId: resourceObjectId }],
                        query: { filters: [{ field: 'StartedAt', operator: 'equals', value: 'abc' }] }
                    },
                    limit: 20,
                    offset: 0
                })
                .expect(400)

            expect(invalidTimeFilterResponse.body).toMatchObject({ code: 'RUNTIME_FILTER_VALUE_INVALID', field: 'StartedAt' })
            expect(listQueries.some((entry) => entry.sql.includes('COUNT(*)::int AS total'))).toBe(false)
            includeTimeOnlyComponent = false

            listQueries.length = 0
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [{ sectionId: resourceObjectId, titleField: 'Title', projectField: 'ProjectId' }]
                    },
                    limit: 20,
                    offset: 0,
                    locale: "ru' || pg_sleep(1) --"
                })
                .expect(200)
            const hostileLocaleSql = listQueries.map((entry) => entry.sql).join('\n')
            if (hostileLocaleSql.includes('pg_sleep(1)')) {
                expect(hostileLocaleSql).toContain("ru'' || pg_sleep(1)")
            }
            expect(hostileLocaleSql).not.toContain("->'locales'->'ru' || pg_sleep(1)")
        })

        it('rejects runtime access-entry helper objects as records.union targets', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344d1'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d2'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: accessObjectId,
                            kind: 'object',
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            presentation: { locales: { en: { content: 'Content Access Entries' } }, _primary: 'en' },
                            config: {
                                runtimeAccessEntry: {
                                    principalTypeFieldCodename: 'PrincipalType',
                                    principalIdFieldCodename: 'PrincipalId',
                                    supportedPrincipalTypes: ['workspaceMember', 'user']
                                }
                            }
                        }
                    ]
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [{ sectionCodename: 'ContentAccessEntries', titleField: 'PrincipalId' }]
                    },
                    limit: 20,
                    offset: 0,
                    locale: 'en'
                })
                .expect(403)

            expect(response.body).toEqual({
                error: 'Records union datasource target is restricted',
                target: 'ContentAccessEntries'
            })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('FROM "app_deadbeef"."content_access_entries"'),
                expect.anything()
            )
        })

        it('projects recent timestamps and sorts records.union recent views by recentAt', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344d0'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d1'
            const recentObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d2'
            const sourceRowId = '018f8a78-7b8f-7c1d-a111-2222333344d3'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const listQueries: Array<{ sql: string; params?: unknown[] }> = []

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'RecentContentViews') {
                        return [
                            {
                                id: recentObjectId,
                                kind: 'object',
                                codename: 'RecentContentViews',
                                table_name: 'recent_content_views',
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            presentation: { locales: { en: { content: 'Learning Resources' } }, _primary: 'en' },
                            config: {
                                runtimeLibrary: {
                                    recent: {
                                        objectCodename: 'RecentContentViews',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        actorFieldCodename: 'UserId',
                                        timestampFieldCodename: 'ViewedAt'
                                    }
                                }
                            }
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === recentObjectId) {
                        return [
                            {
                                id: 'recent-target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            {
                                id: 'recent-target-record',
                                codename: 'TargetRecordId',
                                column_name: 'target_record_id',
                                data_type: 'STRING'
                            },
                            { id: 'recent-user', codename: 'UserId', column_name: 'user_id', data_type: 'STRING' },
                            { id: 'recent-viewed-at', codename: 'ViewedAt', column_name: 'viewed_at', data_type: 'DATE' }
                        ]
                    }

                    return [
                        {
                            id: 'title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: null,
                            ui_config: null
                        }
                    ]
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false }]
                }

                if (sql.includes('COUNT(*)::int AS total')) {
                    listQueries.push({ sql, params })
                    return [{ total: 1 }]
                }

                if (sql.includes('SELECT row_data AS row')) {
                    listQueries.push({ sql, params })
                    return [
                        {
                            row: {
                                id: `${resourceObjectId}:${sourceRowId}`,
                                __runtimeObjectCollectionId: resourceObjectId,
                                __runtimeObjectCollectionCodename: 'LearningResources',
                                __runtimeSourceRowId: sourceRowId,
                                __runtimeDisplayType: 'Learning Resources',
                                _upl_version: 3,
                                title: 'Welcome',
                                recentAt: '2026-05-21T08:30:00.000Z'
                            }
                        }
                    ]
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [{ sectionCodename: 'LearningResources', titleField: 'Title' }],
                        query: {
                            lifecycleState: 'active',
                            libraryView: 'recent',
                            sort: [{ field: 'recentAt', direction: 'desc' }]
                        }
                    },
                    limit: 20,
                    offset: 0,
                    locale: 'en'
                })
                .expect(200)

            expect(response.body.columns.map((column: { field: string }) => column.field)).toContain('recentAt')
            expect(response.body.rows[0]).toMatchObject({
                id: `${resourceObjectId}:${sourceRowId}`,
                title: 'Welcome',
                recentAt: '2026-05-21T08:30:00.000Z'
            })
            const selectQuery = listQueries.find((entry) => entry.sql.includes('SELECT row_data AS row'))
            expect(selectQuery?.sql).toContain('FROM "app_deadbeef"."recent_content_views" rel')
            expect(selectQuery?.sql).toContain("row_data ->> 'recentAt' DESC")
        })

        it('projects shared timestamps and sorts records.union shared views by sharedAt', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333345d0'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333345d1'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333345d2'
            const sourceRowId = '018f8a78-7b8f-7c1d-a111-2222333345d3'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const listQueries: Array<{ sql: string; params?: unknown[] }> = []

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                kind: 'object',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            presentation: { locales: { en: { content: 'Learning Resources' } }, _primary: 'en' },
                            config: {
                                runtimeLibrary: {
                                    shared: {
                                        objectCodename: 'ContentAccessEntries',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        principalTypeFieldCodename: 'PrincipalType',
                                        principalIdFieldCodename: 'PrincipalId',
                                        timestampFieldCodename: 'InvitedAt',
                                        allowedPrincipalTypes: ['workspaceMember', 'user']
                                    }
                                }
                            }
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) {
                        return [
                            {
                                id: 'access-target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            {
                                id: 'access-target-record',
                                codename: 'TargetRecordId',
                                column_name: 'target_record_id',
                                data_type: 'STRING'
                            },
                            {
                                id: 'access-principal-type',
                                codename: 'PrincipalType',
                                column_name: 'principal_type',
                                data_type: 'STRING'
                            },
                            {
                                id: 'access-principal-id',
                                codename: 'PrincipalId',
                                column_name: 'principal_id',
                                data_type: 'STRING'
                            },
                            { id: 'access-invited-at', codename: 'InvitedAt', column_name: 'invited_at', data_type: 'DATE' }
                        ]
                    }

                    return [
                        {
                            id: 'title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: null,
                            ui_config: null
                        }
                    ]
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false }]
                }

                if (sql.includes('COUNT(*)::int AS total')) {
                    listQueries.push({ sql, params })
                    return [{ total: 1 }]
                }

                if (sql.includes('SELECT row_data AS row')) {
                    listQueries.push({ sql, params })
                    return [
                        {
                            row: {
                                id: `${resourceObjectId}:${sourceRowId}`,
                                __runtimeObjectCollectionId: resourceObjectId,
                                __runtimeObjectCollectionCodename: 'LearningResources',
                                __runtimeSourceRowId: sourceRowId,
                                __runtimeDisplayType: 'Learning Resources',
                                _upl_version: 3,
                                title: 'Welcome',
                                __runtimeShared: true,
                                sharedAt: '2026-05-21T09:15:00.000Z'
                            }
                        }
                    ]
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/datasources/records/union`)
                .send({
                    datasource: {
                        kind: 'records.union',
                        targets: [{ sectionCodename: 'LearningResources', titleField: 'Title' }],
                        query: {
                            lifecycleState: 'active',
                            libraryView: 'shared',
                            sort: [{ field: 'sharedAt', direction: 'desc' }]
                        }
                    },
                    limit: 20,
                    offset: 0,
                    locale: 'en'
                })
                .expect(200)

            expect(response.body.columns.map((column: { field: string }) => column.field)).toContain('sharedAt')
            expect(response.body.rows[0]).toMatchObject({
                id: `${resourceObjectId}:${sourceRowId}`,
                title: 'Welcome',
                sharedAt: '2026-05-21T09:15:00.000Z'
            })
            expect(JSON.stringify(response.body.rows[0])).not.toContain('access-entry')
            const selectQuery = listQueries.find((entry) => entry.sql.includes('SELECT row_data AS row'))
            expect(selectQuery?.sql).toContain('FROM "app_deadbeef"."content_access_entries" rel')
            expect(selectQuery?.sql).toContain('rel."principal_type" = ANY')
            expect(selectQuery?.sql).toContain('rel."principal_id"::text')
            expect(selectQuery?.sql).toContain("row_data ->> 'sharedAt' DESC")
        })
    })

    describe('POST /applications/:applicationId/runtime/rows/:rowId/library/:relationKey', () => {
        it('requires shared canEdit access for edit-bound row predicates without rejecting legacy access-level casing', async () => {
            const manager = {
                query: jest.fn(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                        return [
                            {
                                id: 'access-object-id',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    if (sql.includes('FROM "app_deadbeef"._app_components')) {
                        expect(params?.[0]).toBe('access-object-id')
                        return runtimeAccessEntryComponents
                    }
                    return []
                })
            }
            const attrs: RuntimeObjectCollectionAttr[] = [
                {
                    id: 'title-attr',
                    codename: 'Title',
                    column_name: 'title',
                    data_type: 'STRING',
                    is_required: false,
                    validation_rules: {}
                }
            ]
            const values: unknown[] = []

            const editClause = await buildRuntimeRecordAccessClause({
                manager: asDbExecutor(manager),
                schemaIdent: '"app_deadbeef"',
                currentWorkspaceId: null,
                currentUserId: 'shared-user-id',
                permissions: ROLE_PERMISSIONS.member,
                objectCodename: 'LearningResources',
                attrs,
                config: buildOwnerOrSharedRuntimeConfig(),
                outerRowIdSql: 'src.id',
                values,
                minimumAccessLevel: 'edit'
            })

            expect(editClause).toContain('"_upl_created_by" = $1')
            expect(editClause).toContain('LOWER(rel."access_level"::text) = \'canedit\'')
            expect(editClause).not.toContain('canView')
            expect(values).toEqual(['shared-user-id', 'LearningResources', 'shared-user-id', ['workspaceMember', 'user']])

            const readValues: unknown[] = []
            const readClause = await buildRuntimeRecordAccessClause({
                manager: asDbExecutor(manager),
                schemaIdent: '"app_deadbeef"',
                currentWorkspaceId: null,
                currentUserId: 'shared-user-id',
                permissions: ROLE_PERMISSIONS.member,
                objectCodename: 'LearningResources',
                attrs,
                config: buildOwnerOrSharedRuntimeConfig(),
                outerRowIdSql: 'src.id',
                values: readValues,
                minimumAccessLevel: 'read'
            })

            expect(readClause).not.toContain('LOWER(rel."access_level"::text)')
        })

        it('inherits edit-bound runtime access from a configured parent record', async () => {
            const manager = {
                query: jest.fn(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                        if (params?.[0] === 'Courses') {
                            return [
                                {
                                    id: 'course-object-id',
                                    codename: 'Courses',
                                    table_name: 'courses',
                                    config: buildOwnerOrSharedRuntimeConfig()
                                }
                            ]
                        }
                        if (params?.[0] === 'ContentAccessEntries') {
                            return [
                                {
                                    id: 'access-object-id',
                                    codename: 'ContentAccessEntries',
                                    table_name: 'content_access_entries',
                                    config: null
                                }
                            ]
                        }
                    }
                    if (sql.includes('FROM "app_deadbeef"._app_components')) {
                        if (params?.[0] === 'course-object-id') {
                            return []
                        }
                        if (params?.[0] === 'access-object-id') {
                            return runtimeAccessEntryComponents
                        }
                    }
                    return []
                })
            }
            const values: unknown[] = []
            const clause = await buildRuntimeRecordAccessClause({
                manager: asDbExecutor(manager),
                schemaIdent: '"app_deadbeef"',
                currentWorkspaceId: null,
                currentUserId: 'shared-user-id',
                permissions: ROLE_PERMISSIONS.member,
                objectCodename: 'CourseItems',
                attrs: [
                    {
                        id: 'course-id-attr',
                        codename: 'CourseId',
                        column_name: 'course_id',
                        data_type: 'REF',
                        target_object_id: 'course-object-id',
                        target_object_kind: 'object',
                        is_required: true,
                        validation_rules: {}
                    }
                ],
                config: {
                    runtimeRecordParentAccess: {
                        mode: 'parentRecord',
                        parentObjectCodename: 'Courses',
                        parentFieldCodename: 'CourseId'
                    }
                },
                outerRowIdSql: 'target.id',
                values,
                minimumAccessLevel: 'edit'
            })

            expect(clause).toContain('EXISTS')
            expect(clause).toContain('FROM "app_deadbeef"."courses" parent_access_0')
            expect(clause).toContain('parent_access_0.id::text = target."course_id"::text')
            expect(clause).toContain('rel."target_record_id"::text = parent_access_0.id::text')
            expect(clause).toContain('LOWER(rel."access_level"::text) = \'canedit\'')
            expect(values).toEqual(['shared-user-id', 'Courses', 'shared-user-id', ['workspaceMember', 'user']])
        })

        it('inserts a configured starred relation without requiring content edit permissions', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344b0'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333344b1'
            const starsObjectId = '018f8a78-7b8f-7c1d-a111-2222333344b2'
            const runtimeRowId = '018f8a78-7b8f-7c1d-a111-2222333344b3'
            const runtimeRowHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'LearningResources',
                recordId: runtimeRowId
            })
            const insertedRelationQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentStars') {
                        return [
                            {
                                id: starsObjectId,
                                kind: 'object',
                                codename: 'ContentStars',
                                table_name: 'content_stars',
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                runtimeLibrary: {
                                    starred: {
                                        objectCodename: 'ContentStars',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        actorFieldCodename: 'UserId',
                                        timestampFieldCodename: 'StarredAt'
                                    }
                                }
                            }
                        },
                        {
                            id: starsObjectId,
                            kind: 'object',
                            codename: 'ContentStars',
                            table_name: 'content_stars',
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === starsObjectId) {
                        return [
                            {
                                id: 'target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            { id: 'target-record', codename: 'TargetRecordId', column_name: 'target_record_id', data_type: 'STRING' },
                            { id: 'actor', codename: 'UserId', column_name: 'user_id', data_type: 'STRING' },
                            { id: 'starred-at', codename: 'StarredAt', column_name: 'starred_at', data_type: 'DATE' }
                        ]
                    }
                    return [{ id: 'title', codename: 'Title', column_name: 'title', data_type: 'STRING' }]
                }

                if (sql.includes('FROM "app_deadbeef"."learning_resources" src')) {
                    return [{ id: runtimeRowId, owner_user_id: 'test-user-id' }]
                }
                if (sql.includes('pg_advisory_xact_lock')) {
                    return []
                }
                if (sql.includes('SELECT rel.id') && sql.includes('FROM "app_deadbeef"."content_stars" rel')) {
                    return []
                }
                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344b4' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_stars"')) {
                    insertedRelationQueries.push({ sql, params })
                    return []
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowHandle}/library/starred`)
                .send({ objectCollectionId: resourceObjectId, active: true })
                .expect(200)

            expect(response.body).toEqual({ relationKey: 'starred', active: true, changed: true })
            expect(insertedRelationQueries).toHaveLength(1)
            expect(insertedRelationQueries[0]?.sql).toContain('"starred_at"')
            expect(insertedRelationQueries[0]?.params).toEqual([
                '018f8a78-7b8f-7c1d-a111-2222333344b4',
                'LearningResources',
                runtimeRowId,
                'test-user-id',
                'test-user-id',
                'test-user-id'
            ])
        })

        it('inserts a configured shared relation for the current user without accepting raw principal IDs', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344b5'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333344b6'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333344b7'
            const runtimeRowId = '018f8a78-7b8f-7c1d-a111-2222333344b8'
            const insertedRelationQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                kind: 'object',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                runtimeLibrary: {
                                    shared: {
                                        objectCodename: 'ContentAccessEntries',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        principalTypeFieldCodename: 'PrincipalType',
                                        principalIdFieldCodename: 'PrincipalId',
                                        accessLevelFieldCodename: 'AccessLevel',
                                        defaultAccessLevel: 'canView',
                                        timestampFieldCodename: 'InvitedAt',
                                        allowedPrincipalTypes: ['workspaceMember', 'user']
                                    }
                                },
                                runtimeRecordAccess: {
                                    mode: 'ownerOrShared',
                                    ownerColumnName: '_upl_created_by',
                                    sharedRelationKey: 'shared'
                                }
                            }
                        },
                        {
                            id: accessObjectId,
                            kind: 'object',
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) {
                        return [
                            {
                                id: 'target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            { id: 'target-record', codename: 'TargetRecordId', column_name: 'target_record_id', data_type: 'STRING' },
                            { id: 'principal-type', codename: 'PrincipalType', column_name: 'principal_type', data_type: 'STRING' },
                            { id: 'principal-id', codename: 'PrincipalId', column_name: 'principal_id', data_type: 'STRING' },
                            { id: 'access-level', codename: 'AccessLevel', column_name: 'access_level', data_type: 'STRING' },
                            { id: 'invited-at', codename: 'InvitedAt', column_name: 'invited_at', data_type: 'DATE' }
                        ]
                    }
                    return [{ id: 'title', codename: 'Title', column_name: 'title', data_type: 'STRING' }]
                }

                if (sql.includes('FROM "app_deadbeef"."learning_resources" src')) {
                    return [{ id: runtimeRowId, owner_user_id: 'test-user-id' }]
                }
                if (sql.includes('pg_advisory_xact_lock')) {
                    return []
                }
                if (sql.includes('SELECT rel.id') && sql.includes('FROM "app_deadbeef"."content_access_entries" rel')) {
                    return []
                }
                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344b9' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_access_entries"')) {
                    insertedRelationQueries.push({ sql, params })
                    return []
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/library/shared`)
                .send({ objectCollectionId: resourceObjectId, active: true })
                .expect(200)

            expect(response.body).toEqual({ relationKey: 'shared', active: true, changed: true })
            expect(insertedRelationQueries).toHaveLength(1)
            expect(insertedRelationQueries[0]?.sql).toContain('"principal_type"')
            expect(insertedRelationQueries[0]?.sql).toContain('"principal_id"')
            expect(insertedRelationQueries[0]?.sql).toContain('"access_level"')
            expect(insertedRelationQueries[0]?.sql).toContain('"invited_at"')
            expect(insertedRelationQueries[0]?.params).toEqual([
                '018f8a78-7b8f-7c1d-a111-2222333344b9',
                'LearningResources',
                runtimeRowId,
                'user',
                'test-user-id',
                'canView',
                'test-user-id',
                'test-user-id'
            ])
        })

        it('rejects shared-viewer attempts to re-share content before principal lookup or relation insert', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344c0'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333344c1'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333344c2'
            const runtimeRowId = '018f8a78-7b8f-7c1d-a111-2222333344c3'
            const principalId = '018f8a78-7b8f-7c1d-a111-2222333344c4'
            const membershipQueries: Array<{ sql: string; params?: unknown[] }> = []
            const insertedRelationQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    membershipQueries.push({ sql, params })
                    return [{ id: 'principal-membership' }]
                }

                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                kind: 'object',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                runtimeLibrary: {
                                    shared: {
                                        objectCodename: 'ContentAccessEntries',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        principalTypeFieldCodename: 'PrincipalType',
                                        principalIdFieldCodename: 'PrincipalId',
                                        accessLevelFieldCodename: 'AccessLevel',
                                        defaultAccessLevel: 'canView',
                                        timestampFieldCodename: 'InvitedAt',
                                        allowedPrincipalTypes: ['workspaceMember', 'user']
                                    }
                                },
                                runtimeRecordAccess: {
                                    mode: 'ownerOrShared',
                                    ownerColumnName: '_upl_created_by',
                                    sharedRelationKey: 'shared'
                                }
                            }
                        },
                        {
                            id: accessObjectId,
                            kind: 'object',
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) {
                        return [
                            {
                                id: 'target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            { id: 'target-record', codename: 'TargetRecordId', column_name: 'target_record_id', data_type: 'STRING' },
                            { id: 'principal-type', codename: 'PrincipalType', column_name: 'principal_type', data_type: 'STRING' },
                            { id: 'principal-id', codename: 'PrincipalId', column_name: 'principal_id', data_type: 'STRING' },
                            { id: 'access-level', codename: 'AccessLevel', column_name: 'access_level', data_type: 'STRING' },
                            { id: 'invited-at', codename: 'InvitedAt', column_name: 'invited_at', data_type: 'DATE' }
                        ]
                    }
                    return [{ id: 'title', codename: 'Title', column_name: 'title', data_type: 'STRING' }]
                }

                if (sql.includes('FROM "app_deadbeef"."learning_resources" src')) {
                    return [{ id: runtimeRowId, owner_user_id: 'owner-user-id' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_access_entries"')) {
                    insertedRelationQueries.push({ sql, params })
                    return []
                }

                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/library/shared`)
                .send({ objectCollectionId: resourceObjectId, active: true, principalType: 'user', principalId })
                .expect(403)

            expect(response.body).toEqual({ error: 'Runtime library shared relation requires content owner or editor access' })
            expect(membershipQueries).toHaveLength(0)
            expect(insertedRelationQueries).toHaveLength(0)
        })

        it('validates configured shared relations for explicit principals', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344ba'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333344bb'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333344bc'
            const runtimeRowId = '018f8a78-7b8f-7c1d-a111-2222333344bd'
            const principalId = '018f8a78-7b8f-7c1d-a111-2222333344be'
            const insertedRelationQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    return params?.[0] === runtimeApplicationId && params?.[1] === principalId ? [{ id: 'principal-membership' }] : []
                }

                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                kind: 'object',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }

                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                runtimeLibrary: {
                                    shared: {
                                        objectCodename: 'ContentAccessEntries',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        principalTypeFieldCodename: 'PrincipalType',
                                        principalIdFieldCodename: 'PrincipalId',
                                        accessLevelFieldCodename: 'AccessLevel',
                                        defaultAccessLevel: 'canView',
                                        timestampFieldCodename: 'InvitedAt',
                                        allowedPrincipalTypes: ['workspaceMember', 'user']
                                    }
                                },
                                runtimeRecordAccess: {
                                    mode: 'ownerOrShared',
                                    ownerColumnName: '_upl_created_by',
                                    sharedRelationKey: 'shared'
                                }
                            }
                        },
                        {
                            id: accessObjectId,
                            kind: 'object',
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }

                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) {
                        return [
                            {
                                id: 'target-object',
                                codename: 'TargetObjectCodename',
                                column_name: 'target_object_codename',
                                data_type: 'STRING'
                            },
                            { id: 'target-record', codename: 'TargetRecordId', column_name: 'target_record_id', data_type: 'STRING' },
                            { id: 'principal-type', codename: 'PrincipalType', column_name: 'principal_type', data_type: 'STRING' },
                            { id: 'principal-id', codename: 'PrincipalId', column_name: 'principal_id', data_type: 'STRING' },
                            { id: 'access-level', codename: 'AccessLevel', column_name: 'access_level', data_type: 'STRING' },
                            { id: 'invited-at', codename: 'InvitedAt', column_name: 'invited_at', data_type: 'DATE' }
                        ]
                    }
                    return [{ id: 'title', codename: 'Title', column_name: 'title', data_type: 'STRING' }]
                }

                if (sql.includes('FROM "app_deadbeef"."learning_resources" src')) {
                    return [{ id: runtimeRowId, owner_user_id: 'test-user-id' }]
                }
                if (sql.includes('pg_advisory_xact_lock')) {
                    return []
                }
                if (sql.includes('SELECT rel.id') && sql.includes('FROM "app_deadbeef"."content_access_entries" rel')) {
                    return []
                }
                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344bf' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_access_entries"')) {
                    insertedRelationQueries.push({ sql, params })
                    return []
                }

                return []
            })

            const app = buildApp(dataSource)

            const rejectedWorkspaceMemberResponse = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/library/shared`)
                .send({ objectCollectionId: resourceObjectId, active: true, principalType: 'workspaceMember', principalId })
                .expect(400)

            expect(rejectedWorkspaceMemberResponse.body).toEqual({
                error: 'Runtime shared workspace member requires an active workspace'
            })

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/library/shared`)
                .send({ objectCollectionId: resourceObjectId, active: true, principalType: 'user', principalId })
                .expect(200)

            expect(response.body).toEqual({ relationKey: 'shared', active: true, changed: true })
            expect(insertedRelationQueries).toHaveLength(1)
            expect(insertedRelationQueries[0]?.params).toEqual([
                '018f8a78-7b8f-7c1d-a111-2222333344bf',
                'LearningResources',
                runtimeRowId,
                'user',
                principalId,
                'canView',
                'test-user-id',
                'test-user-id'
            ])
        })
    })

    describe('GET /applications/:applicationId/runtime/modules', () => {
        it('filters runtime modules by attachment and strips bundle bodies from the list surface', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334479'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-22223333447a'
            const otherLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-22223333447b'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            const originalQueryImpl = (dataSource.query as jest.Mock).getMockImplementation()
            const originalManagerQueryImpl = (dataSource.manager.query as jest.Mock).getMockImplementation()
            const runtimeQueryImpl = async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT to_regclass($1) AS table_name')) {
                    return [{ table_name: `${runtimeSchemaName}._app_modules` }]
                }

                if (sql.includes(runtimeModulesTableFragment(runtimeSchemaName))) {
                    return [
                        {
                            id: 'module-1',
                            codename: 'quiz-widget',
                            presentation: {
                                name: {
                                    _primary: 'en',
                                    locales: { en: { content: 'Quiz widget' } }
                                }
                            },
                            attached_to_kind: 'object',
                            attached_to_id: runtimeLinkedCollectionId,
                            module_role: 'widget',
                            source_kind: 'embedded',
                            sdk_api_version: '0.1.0',
                            manifest: {
                                className: 'QuizWidgetModule',
                                sdkApiVersion: '0.1.0',
                                moduleRole: 'widget',
                                sourceKind: 'embedded',
                                capabilities: ['rpc.client'],
                                methods: [{ name: 'mount', target: 'client' }]
                            },
                            server_bundle: 'module.exports = class ServerWidget {}',
                            client_bundle: 'module.exports = class ClientWidget {}',
                            checksum: 'object-checksum',
                            is_active: true,
                            config: { apiKey: 'secret-api-key', token: 'secret-token' }
                        },
                        {
                            id: 'module-2',
                            codename: 'metahub-widget',
                            presentation: {
                                name: {
                                    _primary: 'en',
                                    locales: { en: { content: 'Metahub widget' } }
                                }
                            },
                            attached_to_kind: 'metahub',
                            attached_to_id: null,
                            module_role: 'widget',
                            source_kind: 'embedded',
                            sdk_api_version: '0.1.0',
                            manifest: {
                                className: 'MetahubWidgetModule',
                                sdkApiVersion: '0.1.0',
                                moduleRole: 'widget',
                                sourceKind: 'embedded',
                                capabilities: ['rpc.client'],
                                methods: [{ name: 'mount', target: 'client' }]
                            },
                            server_bundle: 'module.exports = class ServerWidget {}',
                            client_bundle: 'module.exports = class ClientWidget {}',
                            checksum: 'metahub-checksum',
                            is_active: true,
                            config: {}
                        },
                        {
                            id: 'module-3',
                            codename: 'server-only-widget',
                            presentation: {
                                name: {
                                    _primary: 'en',
                                    locales: { en: { content: 'Server only widget' } }
                                }
                            },
                            attached_to_kind: 'object',
                            attached_to_id: runtimeLinkedCollectionId,
                            module_role: 'widget',
                            source_kind: 'embedded',
                            sdk_api_version: '0.1.0',
                            manifest: {
                                className: 'ServerOnlyWidgetModule',
                                sdkApiVersion: '0.1.0',
                                moduleRole: 'widget',
                                sourceKind: 'embedded',
                                capabilities: ['rpc.client'],
                                methods: [{ name: 'submit', target: 'server' }]
                            },
                            server_bundle: 'module.exports = class ServerWidget {}',
                            client_bundle: null,
                            checksum: 'server-only-checksum',
                            is_active: true,
                            config: {}
                        },
                        {
                            id: 'module-4',
                            codename: 'other-object-widget',
                            presentation: {
                                name: {
                                    _primary: 'en',
                                    locales: { en: { content: 'Other object widget' } }
                                }
                            },
                            attached_to_kind: 'object',
                            attached_to_id: otherLinkedCollectionId,
                            module_role: 'widget',
                            source_kind: 'embedded',
                            sdk_api_version: '0.1.0',
                            manifest: {
                                className: 'OtherObjectWidgetModule',
                                sdkApiVersion: '0.1.0',
                                moduleRole: 'widget',
                                sourceKind: 'embedded',
                                capabilities: ['rpc.client'],
                                methods: [{ name: 'mount', target: 'client' }]
                            },
                            server_bundle: 'module.exports = class ServerWidget {}',
                            client_bundle: 'module.exports = class ClientWidget {}',
                            checksum: 'other-object-checksum',
                            is_active: true,
                            config: {}
                        }
                    ]
                }

                return originalQueryImpl ? originalQueryImpl(sql, params) : []
            }

            const runtimeManagerQueryImpl = async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT to_regclass($1) AS table_name')) {
                    return [{ table_name: `${runtimeSchemaName}._app_modules` }]
                }

                if (sql.includes(runtimeModulesTableFragment(runtimeSchemaName))) {
                    return [
                        {
                            id: 'module-server-only',
                            codename: 'server-only-widget',
                            presentation: {
                                name: {
                                    _primary: 'en',
                                    locales: { en: { content: 'Server only widget' } }
                                }
                            },
                            attached_to_kind: 'object',
                            attached_to_id: runtimeLinkedCollectionId,
                            module_role: 'module',
                            source_kind: 'embedded',
                            sdk_api_version: '0.1.0',
                            manifest: {
                                className: 'ServerOnlyWidgetModule',
                                sdkApiVersion: '0.1.0',
                                moduleRole: 'module',
                                sourceKind: 'embedded',
                                capabilities: [],
                                methods: [{ name: 'submit', target: 'server' }]
                            },
                            server_bundle: 'module.exports = class ServerWidget {}',
                            client_bundle: null,
                            checksum: 'server-only-checksum',
                            is_active: true,
                            config: {}
                        }
                    ]
                }

                return originalManagerQueryImpl ? originalManagerQueryImpl(sql, params) : []
            }

            ;(dataSource.query as jest.Mock).mockImplementation(runtimeQueryImpl)
            ;(dataSource.manager.query as jest.Mock).mockImplementation(runtimeManagerQueryImpl)

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/modules`)
                .query({ attachedToKind: 'object', attachedToId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body.items).toEqual([
                expect.objectContaining({
                    id: 'module-1',
                    codename: 'quiz-widget',
                    attachedToKind: 'object',
                    attachedToId: runtimeLinkedCollectionId,
                    config: {}
                })
            ])
            expect(response.body.items[0]).not.toHaveProperty('clientBundle')
            expect(response.body.items[0]).not.toHaveProperty('serverBundle')
            expect(JSON.stringify(response.body)).not.toContain('module.exports')
            expect(JSON.stringify(response.body)).not.toContain('secret-api-key')
        })
    })

    describe('GET /applications/:applicationId/runtime/playcanvas-manifests', () => {
        it('returns active published PlayCanvas runtime manifests from the runtime schema', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344e8'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const projectId = '018f8a78-7b8f-7c1d-a111-2222333344e9'
            const sceneId = '018f8a78-7b8f-7c1d-a111-2222333344ea'
            const sourceWidgetId = '018f8a78-7b8f-7c1d-a111-2222333344eb'
            const runtimeManifest = {
                schemaVersion: '1',
                projectId,
                sceneId,
                checksum: '',
                assets: [],
                scripts: [],
                metadata: {
                    generatedFrom: 'playcanvasProjectStorageModel',
                    sourceProjectChecksum: 'b'.repeat(64),
                    accessToken: 'AUTH_ACCESS_TOKEN_SENTINEL',
                    privateKey: 'AUTH_PRIVATE_KEY_SENTINEL',
                    mmoomm: {
                        scene: {
                            accessToken: 'AUTH_SCENE_ACCESS_TOKEN_SENTINEL',
                            privateKey: 'AUTH_SCENE_PRIVATE_KEY_SENTINEL',
                            objects: [
                                {
                                    id: 'ship',
                                    position: { x: 0, y: 0, z: 0 },
                                    scale: { x: 12, y: 4, z: 4 },
                                    selectable: true
                                }
                            ]
                        }
                    }
                }
            }
            const checksum = computePlayCanvasRuntimeManifestChecksum(runtimeManifest)
            runtimeManifest.checksum = checksum
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            const originalQueryImpl = (dataSource.query as jest.Mock).getMockImplementation()
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM information_schema.tables') && sql.includes("_app_playcanvas_manifests'")) {
                    expect(params).toEqual([runtimeSchemaName])
                    return [{ exists: true }]
                }
                if (sql.includes('AS "widgetsExist"') && sql.includes("'_app_widgets'")) {
                    return [{ widgetsExist: true, layoutsExist: true }]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."_app_playcanvas_manifests"`)) {
                    return [
                        {
                            source_project_id: projectId,
                            source_scene_id: sceneId,
                            manifest_checksum: checksum,
                            runtime_manifest: runtimeManifest
                        }
                    ]
                }
                if (
                    sql.includes(`FROM "${runtimeSchemaName}"."_app_widgets"`) &&
                    sql.includes(`JOIN "${runtimeSchemaName}"."_app_layouts"`)
                ) {
                    return [
                        {
                            widgetId: sourceWidgetId,
                            scopeEntityId: null,
                            config: {
                                title: { en: 'Main flight', ru: 'Основной полёт' },
                                runtimeManifest: {
                                    source: 'publishedManifest',
                                    projectId,
                                    sceneId,
                                    checksum,
                                    failClosed: true
                                }
                            }
                        }
                    ]
                }
                return originalQueryImpl ? originalQueryImpl(sql, params) : []
            })

            const app = buildApp(dataSource)

            const response = await request(app).get(`/applications/${runtimeApplicationId}/runtime/playcanvas-manifests`).expect(200)

            expect(response.headers['cache-control']).toBe('private, no-store')
            expect(response.body.manifests).toEqual([
                expect.objectContaining({
                    schemaVersion: '1',
                    projectId,
                    sceneId,
                    checksum,
                    sourceWidgets: [
                        {
                            widgetId: sourceWidgetId,
                            scopeEntityId: null,
                            title: { en: 'Main flight', ru: 'Основной полёт' }
                        }
                    ],
                    assets: [],
                    scripts: [],
                    metadata: expect.objectContaining({
                        generatedFrom: 'playcanvasProjectStorageModel',
                        sourceProjectChecksum: 'b'.repeat(64)
                    })
                })
            ])
            expect(JSON.stringify(response.body)).not.toMatch(/AUTH_(?:SCENE_)?(?:ACCESS_TOKEN|PRIVATE_KEY)_SENTINEL/u)
            expect(dataSource.query).toHaveBeenCalledWith(
                expect.stringContaining(`FROM "${runtimeSchemaName}"."_app_playcanvas_manifests"`),
                []
            )
        })

        it('serves the separately hashed browser UI only through the authenticated application route', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344e7'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const projectId = '018f8a78-7b8f-7c1d-a111-2222333344e6'
            const sceneId = '018f8a78-7b8f-7c1d-a111-2222333344e5'
            const bytes = Buffer.from('export const mount = () => undefined')
            const descriptor = {
                artifactType: 'mmoomm-browser-ui' as const,
                browserUiAbiVersion: 1 as const,
                productId: 'universo-mmoomm',
                productVersion: '0.1.0',
                hostContractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
                moduleFormat: 'esm' as const,
                artifactHash: createHash('sha256').update(bytes).digest('hex')
            }
            const runtimeManifest = {
                schemaVersion: '1',
                projectId,
                sceneId,
                checksum: '',
                assets: [],
                scripts: [],
                metadata: { productId: descriptor.productId, mmoomm: {} }
            }
            const checksum = computePlayCanvasRuntimeManifestChecksum(runtimeManifest)
            runtimeManifest.checksum = checksum
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            const originalQueryImpl = (dataSource.query as jest.Mock).getMockImplementation()
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM information_schema.tables') && sql.includes("_app_playcanvas_manifests'")) {
                    expect(params).toEqual([runtimeSchemaName])
                    return [{ exists: true }]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."_app_playcanvas_manifests"`)) {
                    return [
                        {
                            source_project_id: projectId,
                            source_scene_id: sceneId,
                            manifest_checksum: checksum,
                            runtime_manifest: runtimeManifest
                        }
                    ]
                }
                return originalQueryImpl ? originalQueryImpl(sql, params) : []
            })

            const registry = new ProductRuntimeAdapterRegistry()
            const adapter = {
                policyVersion: 1,
                manifest: {
                    productId: descriptor.productId,
                    productVersion: descriptor.productVersion,
                    protocolVersion: 2,
                    schemaFingerprint: 'schema-v1',
                    browserUi: { artifactPath: 'dist/browser-ui.mjs', descriptor }
                },
                createRoomPolicy: () => ({}),
                normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
                    metadata && typeof metadata === 'object' && (metadata as { productId?: unknown }).productId === descriptor.productId
                        ? { productId: descriptor.productId, mmoomm: {} }
                        : undefined
            } as unknown as ProductRuntimeAdapter
            registry.register(adapter, undefined, { descriptor, bytes })

            const app = buildApp(dataSource)
            app.locals.productRuntimeAdapterRegistry = registry
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/playcanvas-browser-ui`)
                .query({
                    artifactType: descriptor.artifactType,
                    browserUiAbiVersion: String(descriptor.browserUiAbiVersion),
                    productId: descriptor.productId,
                    productVersion: descriptor.productVersion,
                    hostContractVersion: String(descriptor.hostContractVersion),
                    moduleFormat: descriptor.moduleFormat,
                    artifactHash: descriptor.artifactHash
                })
                .expect(200)

            expect(response.headers['content-type']).toBe('text/javascript; charset=utf-8')
            expect(response.headers['cache-control']).toBe('private, no-store')
            expect(response.headers['x-content-type-options']).toBe('nosniff')
            expect(response.text).toBe(bytes.toString('utf8'))

            const unauthenticatedData = buildDataSource()
            const unauthenticatedApp = express()
            const denyAuth = (_req: Request, res: Response, _next: NextFunction) => res.status(401).json({ error: 'Unauthorized' })
            unauthenticatedApp.use(
                '/applications',
                createApplicationsRoutes(denyAuth, () => unauthenticatedData.dataSource, mockRateLimiter, mockRateLimiter)
            )
            await request(unauthenticatedApp)
                .get(`/applications/${runtimeApplicationId}/runtime/playcanvas-browser-ui`)
                .query({ artifactHash: descriptor.artifactHash })
                .expect(401)
            expect(unauthenticatedData.dataSource.query).not.toHaveBeenCalled()
        })

        it('returns an empty manifest list when the runtime schema has no PlayCanvas manifest table', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344eb'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            const originalQueryImpl = (dataSource.query as jest.Mock).getMockImplementation()
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM information_schema.tables') && sql.includes("_app_playcanvas_manifests'")) {
                    expect(params).toEqual([runtimeSchemaName])
                    return [{ exists: false }]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."_app_playcanvas_manifests"`)) {
                    throw new Error('PlayCanvas manifests table must not be queried when it is missing')
                }
                return originalQueryImpl ? originalQueryImpl(sql, params) : []
            })

            const app = buildApp(dataSource)

            const response = await request(app).get(`/applications/${runtimeApplicationId}/runtime/playcanvas-manifests`).expect(200)

            expect(response.body).toEqual({ manifests: [] })
        })

        it('fails closed when a published manifest contains an external asset URL', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344ec'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const projectId = '018f8a78-7b8f-7c1d-a111-2222333344ed'
            const sceneId = '018f8a78-7b8f-7c1d-a111-2222333344ee'
            const runtimeManifest = {
                schemaVersion: '1',
                projectId,
                sceneId,
                checksum: '',
                assets: [{ id: 'scene-json', type: 'scene', name: 'Scene', url: 'https://attacker.example/scene.json' }],
                scripts: []
            }
            runtimeManifest.checksum = computePlayCanvasRuntimeManifestChecksum(runtimeManifest)
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({ id: runtimeApplicationId, schemaName: runtimeSchemaName, workspacesEnabled: false })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            const originalQueryImpl = (dataSource.query as jest.Mock).getMockImplementation()
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM information_schema.tables') && sql.includes("_app_playcanvas_manifests'")) {
                    expect(params).toEqual([runtimeSchemaName])
                    return [{ exists: true }]
                }
                if (sql.includes('AS "widgetsExist"')) return [{ widgetsExist: false, layoutsExist: false }]
                if (sql.includes(`FROM "${runtimeSchemaName}"."_app_playcanvas_manifests"`)) {
                    return [
                        {
                            source_project_id: projectId,
                            source_scene_id: sceneId,
                            manifest_checksum: runtimeManifest.checksum,
                            runtime_manifest: runtimeManifest
                        }
                    ]
                }
                return originalQueryImpl ? originalQueryImpl(sql, params) : []
            })

            const response = await request(buildApp(dataSource))
                .get(`/applications/${runtimeApplicationId}/runtime/playcanvas-manifests`)
                .expect(500)

            expect(response.body.error).toContain('unapproved asset URL')
        })

        it('fails closed when the stored manifest row identity does not match its payload', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333344ef'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const projectId = '018f8a78-7b8f-7c1d-a111-2222333344f0'
            const sceneId = '018f8a78-7b8f-7c1d-a111-2222333344f1'
            const runtimeManifest = {
                schemaVersion: '1',
                projectId,
                sceneId,
                checksum: '',
                assets: [],
                scripts: []
            }
            runtimeManifest.checksum = computePlayCanvasRuntimeManifestChecksum(runtimeManifest)
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({ id: runtimeApplicationId, schemaName: runtimeSchemaName, workspacesEnabled: false })
            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })
            const originalQueryImpl = (dataSource.query as jest.Mock).getMockImplementation()
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM information_schema.tables') && sql.includes("_app_playcanvas_manifests'")) {
                    return [{ exists: true }]
                }
                if (sql.includes('AS "widgetsExist"')) return [{ widgetsExist: false, layoutsExist: false }]
                if (sql.includes(`FROM "${runtimeSchemaName}"."_app_playcanvas_manifests"`)) {
                    return [
                        {
                            source_project_id: '018f8a78-7b8f-7c1d-a111-2222333344f2',
                            source_scene_id: sceneId,
                            manifest_checksum: runtimeManifest.checksum,
                            runtime_manifest: runtimeManifest
                        }
                    ]
                }
                return originalQueryImpl ? originalQueryImpl(sql, params) : []
            })

            const response = await request(buildApp(dataSource))
                .get(`/applications/${runtimeApplicationId}/runtime/playcanvas-manifests`)
                .expect(500)

            expect(response.body.error).toContain('row identity is invalid')
        })
    })

    describe('GET /applications/:applicationId/runtime/modules/:moduleId/client', () => {
        it('returns the client bundle body with cache validators', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334480'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            jest.spyOn(RuntimeModulesService.prototype, 'getClientModuleBundle').mockResolvedValue({
                bundle: 'export default class RuntimeQuizWidget {}',
                checksum: 'bundle-checksum'
            })

            const app = buildApp(dataSource)
            const response = await request(app).get(`/applications/${runtimeApplicationId}/runtime/modules/module-1/client`).expect(200)

            expect(response.text).toBe('export default class RuntimeQuizWidget {}')
            expect(response.headers['content-type']).toContain('application/javascript')
            expect(response.headers['etag']).toBe('"bundle-checksum"')
            expect(response.headers['cache-control']).toBe('private, max-age=0, must-revalidate')
            expect(response.headers['content-security-policy']).toBe("default-src 'none'; script-src 'self'")
            expect(response.headers['x-content-type-options']).toBe('nosniff')
            expect(response.headers['vary']).toBe('Cookie')
        })

        it('returns 304 when the client bundle checksum matches if-none-match', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334481'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            jest.spyOn(RuntimeModulesService.prototype, 'getClientModuleBundle').mockResolvedValue({
                bundle: 'export default class RuntimeQuizWidget {}',
                checksum: 'bundle-checksum-304'
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/modules/module-2/client`)
                .set('If-None-Match', '"bundle-checksum-304"')
                .expect(304)

            expect(response.text).toBe('')
            expect(response.headers['etag']).toBe('"bundle-checksum-304"')
            expect(response.headers['content-security-policy']).toBe("default-src 'none'; script-src 'self'")
            expect(response.headers['x-content-type-options']).toBe('nosniff')
        })
    })

    describe('POST /applications/:applicationId/runtime/modules/:moduleId/call', () => {
        const buildRuntimeModulesRouteDataSource = (applicationId: string, moduleRow: Record<string, unknown>) => {
            const runtimeSchemaName = buildRuntimeSchemaName(applicationId)
            const managerQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
                if (sql.includes('SELECT to_regclass($1) AS table_name')) {
                    return [{ table_name: `${runtimeSchemaName}._app_modules` }]
                }

                if (sql.includes(runtimeModulesTableFragment(runtimeSchemaName))) {
                    return [moduleRow]
                }

                return []
            })

            const txExecutor: { query: typeof managerQuery; transaction: jest.Mock; isReleased: jest.Mock } = {
                query: managerQuery,
                transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(txExecutor)),
                isReleased: jest.fn(() => false)
            }

            const dataSource = {
                query: jest.fn(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('FROM applications.rel_application_users')) {
                        return [
                            {
                                id: 'membership-id',
                                applicationId,
                                userId: 'test-user-id',
                                role: 'member',
                                _uplCreatedAt: new Date()
                            }
                        ]
                    }

                    if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                        return [{ id: applicationId, schemaName: runtimeSchemaName }]
                    }

                    return managerQuery(sql, params)
                }),
                transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(txExecutor)),
                isReleased: jest.fn(() => false),
                manager: {
                    query: managerQuery
                }
            }

            return dataSource as TestDataSource
        }

        it('maps capability failures to HTTP 403', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334482'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })

            applicationUserRepo.findOne.mockResolvedValue({
                applicationId: runtimeApplicationId,
                userId: 'test-user-id',
                role: 'member'
            })

            jest.spyOn(RuntimeModulesService.prototype, 'callServerMethod').mockRejectedValue(
                new Error('Module capability "rpc.client" is not enabled for this module')
            )

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/modules/module-3/call`)
                .send({ methodName: 'submit', args: [] })
                .expect(403)

            expect(response.body).toEqual({ error: 'Runtime module call failed' })
        })

        it('rejects real runtime RPC calls when the module does not declare rpc.client', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334483'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334483'
            const dataSource = buildRuntimeModulesRouteDataSource(runtimeApplicationId, {
                id: 'module-server-only',
                codename: 'server-only-widget',
                presentation: {
                    name: {
                        _primary: 'en',
                        locales: { en: { content: 'Server only widget' } }
                    }
                },
                attached_to_kind: 'object',
                attached_to_id: runtimeLinkedCollectionId,
                module_role: 'module',
                source_kind: 'embedded',
                sdk_api_version: '0.1.0',
                manifest: {
                    className: 'ServerOnlyWidgetModule',
                    sdkApiVersion: '0.1.0',
                    moduleRole: 'module',
                    sourceKind: 'embedded',
                    capabilities: [],
                    methods: [{ name: 'submit', target: 'server' }]
                },
                server_bundle: 'module.exports = class ServerWidget {}',
                client_bundle: null,
                checksum: 'server-only-checksum',
                is_active: true,
                config: {}
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/modules/module-server-only/call`)
                .send({ methodName: 'submit', args: [] })
                .expect(403)

            expect(response.body).toEqual({ error: 'Runtime module call failed' })
        })

        it('rejects lifecycle handlers on the public runtime RPC route', async () => {
            const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334484'
            const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334484'
            const dataSource = buildRuntimeModulesRouteDataSource(runtimeApplicationId, {
                id: 'module-lifecycle',
                codename: 'object-lifecycle',
                presentation: {
                    name: {
                        _primary: 'en',
                        locales: { en: { content: 'Object lifecycle' } }
                    }
                },
                attached_to_kind: 'object',
                attached_to_id: runtimeLinkedCollectionId,
                module_role: 'lifecycle',
                source_kind: 'embedded',
                sdk_api_version: '0.1.0',
                manifest: {
                    className: 'CatalogLifecycleModule',
                    sdkApiVersion: '0.1.0',
                    moduleRole: 'lifecycle',
                    sourceKind: 'embedded',
                    capabilities: ['lifecycle'],
                    methods: [{ name: 'afterCreate', target: 'server', eventName: 'afterCreate' }]
                },
                server_bundle: 'module.exports = class LifecycleModule {}',
                client_bundle: null,
                checksum: 'lifecycle-checksum',
                is_active: true,
                config: {}
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/modules/module-lifecycle/call`)
                .send({ methodName: 'afterCreate', args: [] })
                .expect(403)

            expect(response.body).toEqual({ error: 'Runtime module call failed' })
        })
    })

    describe('POST /applications', () => {
        it('should create a new application', async () => {
            const { dataSource } = buildDataSource()
            ;(dataSource.query as jest.Mock).mockResolvedValueOnce([])
            ;(dataSource.manager.query as jest.Mock)
                .mockResolvedValueOnce([{ id: 'new-application-id' }])
                .mockResolvedValueOnce([
                    {
                        id: 'new-application-id',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'New Application' } }
                        },
                        description: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Description' } }
                        },
                        isPublic: false,
                        schemaName: 'app_newapplicationid',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id'
                    }
                ])
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{ id: 'mock-application-control-audit-id' }])

            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications')
                .send({
                    name: 'New Application',
                    description: 'Description'
                })
                .expect(201)

            expect(response.body).toMatchObject({
                id: 'new-application-id',
                name: {
                    _primary: 'en'
                }
            })
        })

        it('should reject invalid request body', async () => {
            const { dataSource } = buildDataSource()

            const app = buildApp(dataSource)

            const response = await request(app).post('/applications').send({ description: 'Missing name' }).expect(400)

            expect(response.body.error).toBeDefined()
        })

        it('should reject legacy application slug input', async () => {
            const { dataSource } = buildDataSource()
            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications')
                .send({
                    name: 'New Application',
                    slug: 'legacy-slug'
                })
                .expect(400)

            expect(response.body.error).toBe('Invalid input')
        })

        it('should create public application shells without workspaces until connector schema sync enables them', async () => {
            const { dataSource } = buildDataSource()
            ;(dataSource.query as jest.Mock).mockResolvedValueOnce([])
            ;(dataSource.manager.query as jest.Mock)
                .mockResolvedValueOnce([{ id: 'public-application-id' }])
                .mockResolvedValueOnce([
                    {
                        id: 'public-application-id',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Public Application' } }
                        },
                        description: null,
                        isPublic: true,
                        workspacesEnabled: false,
                        schemaName: 'app_publicapplicationid',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id'
                    }
                ])
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{ id: 'mock-application-control-audit-id' }])
            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications')
                .send({
                    name: 'Public Application',
                    isPublic: true
                })
                .expect(201)

            expect(response.body).toMatchObject({
                isPublic: true,
                workspacesEnabled: false
            })
        })

        it('should reject legacy workspace mode input during application creation', async () => {
            const { dataSource } = buildDataSource()
            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications')
                .send({
                    name: 'Public Application',
                    isPublic: true,
                    workspacesEnabled: true
                })
                .expect(400)

            expect(response.body.details).toHaveProperty('formErrors')
        })
    })

    describe('POST /applications/:applicationId/copy', () => {
        const buildCopiedApplicationRow = (id: string, overrides: Record<string, unknown> = {}) => ({
            id,
            name: {
                _schema: '1',
                _primary: 'en',
                locales: { en: { content: 'Source App (copy)' } }
            },
            description: null,
            isPublic: false,
            workspacesEnabled: false,
            schemaName: `app_${id.replace(/-/g, '')}`,
            schemaStatus: 'draft',
            schemaSyncedAt: null,
            schemaError: null,
            version: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
            updatedBy: 'test-user-id',
            ...overrides
        })

        const configureCopyQueries = (
            dataSource: TestDataSource,
            options: {
                sourceApplication: Record<string, unknown>
                generatedId: string
                copiedApplication?: Record<string, unknown>
            }
        ) => {
            const copiedApplication = options.copiedApplication ?? buildCopiedApplicationRow(options.generatedId)

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT *') && sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: params?.[0],
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('SELECT') && sql.includes('FROM applications.obj_applications a') && sql.includes('schema_snapshot')) {
                    return [
                        {
                            workspacesEnabled: false,
                            ...options.sourceApplication,
                            version: Number(options.sourceApplication.version ?? options.sourceApplication._uplVersion ?? 1)
                        }
                    ]
                }

                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: options.generatedId }]
                }

                return []
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('applications.record_application_catalog_visibility_audit')) {
                    return [{ id: 'mock-application-control-audit-id' }]
                }

                if (sql.includes('SELECT COALESCE(_upl_version, 1) AS version') && sql.includes('FROM applications.obj_applications')) {
                    return [{ version: Number(options.sourceApplication._uplVersion ?? options.sourceApplication.version ?? 1) }]
                }

                if (sql.includes('INSERT INTO applications.obj_applications (')) {
                    return [copiedApplication]
                }
                return []
            })
        }

        it('should copy application with connectors and access (excluding requester duplicate role)', async () => {
            const { dataSource } = buildDataSource()

            const sourceApplication = {
                id: 'application-1',
                name: {
                    _schema: '1',
                    _primary: 'en',
                    locales: { en: { content: 'Source App' }, ru: { content: 'Исходное приложение' } }
                },
                description: {
                    _schema: '1',
                    _primary: 'en',
                    locales: { en: { content: 'Source desc' } }
                },
                isPublic: false,
                schemaName: 'app_source001',
                schemaStatus: 'synced',
                schemaSyncedAt: null,
                schemaError: null,
                schemaSnapshot: null,
                _uplVersion: 1,
                _uplCreatedAt: new Date(),
                _uplUpdatedAt: new Date()
            }

            configureCopyQueries(dataSource, {
                sourceApplication,
                generatedId: '018f8a78-7b8f-7c1d-a111-222233334444',
                copiedApplication: buildCopiedApplicationRow('018f8a78-7b8f-7c1d-a111-222233334444', {
                    schemaStatus: 'outdated'
                })
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications/application-1/copy')
                .send({
                    name: { en: 'Source App (copy)' },
                    copyConnector: true,
                    copyAccess: true
                })
                .expect(201)

            expect(response.body.id).toBe('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockGenerateSchemaName).toHaveBeenCalledWith('018f8a78-7b8f-7c1d-a111-222233334444')
            expect(mockCloneSchemaWithExecutor).not.toHaveBeenCalled()
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]: [string]) =>
                    sql.includes('INSERT INTO applications.rel_application_users')
                )
            ).toBe(true)
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]: [string]) =>
                    sql.includes('INSERT INTO applications.obj_connectors (')
                )
            ).toBe(true)
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]: [string]) =>
                    sql.includes('INSERT INTO applications.rel_connector_publications')
                )
            ).toBe(true)
        })

        it('should copy without connectors when copyConnector is false', async () => {
            const { dataSource } = buildDataSource()

            configureCopyQueries(dataSource, {
                sourceApplication: {
                    id: 'application-1',
                    name: {
                        _schema: '1',
                        _primary: 'en',
                        locales: { en: { content: 'Source App' } }
                    },
                    description: null,
                    isPublic: false,
                    schemaName: 'app_source001',
                    schemaStatus: 'synced',
                    schemaSyncedAt: new Date(),
                    schemaError: null,
                    schemaSnapshot: { entities: {} },
                    appStructureVersion: 1,
                    _uplVersion: 1,
                    _uplCreatedAt: new Date(),
                    _uplUpdatedAt: new Date()
                },
                generatedId: '018f8a78-7b8f-7c1d-a111-222233334445',
                copiedApplication: buildCopiedApplicationRow('018f8a78-7b8f-7c1d-a111-222233334445', {
                    schemaStatus: 'draft'
                })
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications/application-1/copy')
                .send({
                    name: { en: 'Source App (copy)' },
                    copyConnector: false,
                    copyAccess: false
                })
                .expect(201)

            expect(response.body.id).toBe('018f8a78-7b8f-7c1d-a111-222233334445')
            const insertApplicationCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]: [string]) =>
                sql.includes('INSERT INTO applications.obj_applications (')
            )
            expect(insertApplicationCall?.[1]).toContain('draft')
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]: [string]) =>
                    sql.includes('INSERT INTO applications.obj_connectors (')
                )
            ).toBe(false)
        })

        it('should reject legacy createSchema input on backend copy route', async () => {
            const { dataSource } = buildDataSource()

            configureCopyQueries(dataSource, {
                sourceApplication: {
                    id: 'application-1',
                    name: {
                        _schema: '1',
                        _primary: 'en',
                        locales: { en: { content: 'Source App' } }
                    },
                    description: null,
                    isPublic: false,
                    schemaName: 'app_source001'
                },
                generatedId: '018f8a78-7b8f-7c1d-a111-222233334449',
                copiedApplication: buildCopiedApplicationRow('018f8a78-7b8f-7c1d-a111-222233334449')
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post('/applications/application-1/copy')
                .send({
                    name: { en: 'Source App (copy)' },
                    copyConnector: false,
                    createSchema: true
                })
                .expect(400)

            expect(response.body.error).toBe('Invalid input')
            expect(mockCloneSchemaWithExecutor).not.toHaveBeenCalled()
        })
    })

    describe('GET /applications/:applicationId', () => {
        it('should return 403 when user has no access', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: 'application-1',
                name: 'Test'
            })
            applicationUserRepo.findOne.mockResolvedValue(null) // no membership

            const app = buildApp(dataSource)

            // API returns 403 when user has no access (checked before 404)
            await request(app).get('/applications/non-existent-id').expect(403)
        })

        it('should deny public non-members with only global read access', async () => {
            const { dataSource } = buildDataSource()
            ;(hasSubjectPermission as jest.Mock).mockImplementation(async (_executor, _userId, subject: string, action = 'read') => {
                return subject === 'applications' && action === 'read'
            })
            ;(getGlobalRoleCodename as jest.Mock).mockResolvedValue('User')

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications/application-public').expect(403)

            expect(response.body).toMatchObject({ error: 'Access denied to this application' })
        })

        it('should return application details for member', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockResolvedValue([
                {
                    id: 'application-1',
                    name: 'Test Application',
                    description: 'Description',
                    settings: {
                        workspaceOverrides: {
                            allowedAddresses: [{ key: 'sectionLinksEnabled', target: { kind: 'global' } }],
                            lockedAddresses: []
                        }
                    },
                    isPublic: false,
                    schemaName: 'app_123',
                    schemaStatus: 'draft',
                    schemaSyncedAt: null,
                    schemaError: null,
                    version: 1,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                    updatedBy: 'test-user-id',
                    connectorsCount: 2,
                    membersCount: 4
                }
            ])

            const app = buildApp(dataSource)

            const response = await request(app).get('/applications/application-1').expect(200)

            expect(response.body).toMatchObject({
                id: 'application-1',
                name: 'Test Application',
                settings: {
                    workspaceOverrides: {
                        allowedAddresses: [{ key: 'sectionLinksEnabled', target: { kind: 'global' } }],
                        lockedAddresses: []
                    }
                }
            })
        })
    })

    describe('PATCH /applications/:applicationId', () => {
        it('should update application for owner', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('SELECT *') && sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('UPDATE applications.obj_applications')) {
                    return [
                        {
                            id: 'application-1',
                            name: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'New Name' } }
                            },
                            description: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'Old Description' } }
                            },
                            isPublic: false,
                            schemaName: 'app_123',
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 2,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'test-user-id'
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Old Name' } }
                        },
                        description: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Old Description' } }
                        },
                        isPublic: false,
                        schemaName: 'app_123',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        connectorsCount: 0,
                        membersCount: 1
                    }
                ]
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .patch('/applications/application-1')
                .send({
                    name: 'New Name',
                    settings: {
                        dashboardDefaultMode: 'first-menu-item',
                        datasourceExecutionPolicy: 'layout-only',
                        workspaceOpenBehavior: 'default-workspace'
                    }
                })
                .expect(200)

            expect(response.body.name).toMatchObject({
                _primary: 'en'
            })
        })

        it('preserves server-managed public runtime settings when generic settings are saved', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })

            const existingPublicRuntime = {
                guest: {
                    objects: { students: 'Students' },
                    fields: { student: { displayName: 'DisplayName' } }
                }
            }
            const settingsCapture: { saved: Record<string, unknown> | null } = { saved: null }

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT *') && sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('UPDATE applications.obj_applications')) {
                    settingsCapture.saved = JSON.parse(String(params?.[0] ?? '{}'))

                    return [
                        {
                            id: 'application-1',
                            name: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'Existing App' } }
                            },
                            description: null,
                            settings: settingsCapture.saved,
                            isPublic: false,
                            workspacesEnabled: false,
                            schemaName: 'app_123',
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 2,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'test-user-id'
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Existing App' } }
                        },
                        description: null,
                        settings: {
                            publicRuntime: existingPublicRuntime
                        },
                        isPublic: false,
                        workspacesEnabled: false,
                        schemaName: 'app_123',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        connectorsCount: 0,
                        membersCount: 1
                    }
                ]
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .patch('/applications/application-1')
                .send({
                    settings: {
                        dashboardDefaultMode: 'first-menu-item',
                        datasourceExecutionPolicy: 'layout-only',
                        workspaceOpenBehavior: 'default-workspace',
                        schemaDiffLocalizedLabels: false,
                        publicRuntime: {
                            guest: {
                                objects: { students: 'TamperedStudents' }
                            }
                        }
                    }
                })
                .expect(200)

            expect(settingsCapture.saved).toEqual({
                dashboardDefaultMode: 'first-menu-item',
                datasourceExecutionPolicy: 'layout-only',
                workspaceOpenBehavior: 'default-workspace',
                schemaDiffLocalizedLabels: false,
                publicRuntime: existingPublicRuntime
            })
            expect(response.body.settings).not.toMatchObject({
                publicRuntime: {
                    guest: {
                        objects: { students: 'TamperedStudents' }
                    }
                }
            })
        })

        it('accepts Learning Content application settings when saved through the control panel contract', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })

            const settingsCapture: { saved: Record<string, unknown> | null } = { saved: null }

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT *') && sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('UPDATE applications.obj_applications')) {
                    settingsCapture.saved = JSON.parse(String(params?.[0] ?? '{}'))

                    return [
                        {
                            id: 'application-1',
                            name: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'Learning App' } }
                            },
                            description: null,
                            settings: settingsCapture.saved,
                            isPublic: false,
                            workspacesEnabled: false,
                            schemaName: 'app_learning',
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 2,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'test-user-id'
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Learning App' } }
                        },
                        description: null,
                        settings: {},
                        isPublic: false,
                        workspacesEnabled: false,
                        schemaName: 'app_learning',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        connectorsCount: 0,
                        membersCount: 1
                    }
                ]
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .patch('/applications/application-1')
                .send({
                    settings: {
                        dashboardDefaultMode: 'first-menu-item',
                        learningContent: {
                            defaultView: 'cards'
                        }
                    }
                })
                .expect(200)

            expect(settingsCapture.saved).toMatchObject({
                dashboardDefaultMode: 'first-menu-item',
                learningContent: {
                    defaultView: 'cards'
                }
            })
            expect(response.body.settings.learningContent.defaultView).toBe('cards')
        })

        it('downgrades unsupported scoped active role policy grants when settings are saved', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })

            const settingsCapture: { saved: Record<string, unknown> | null } = { saved: null }

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT *') && sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('UPDATE applications.obj_applications')) {
                    settingsCapture.saved = JSON.parse(String(params?.[0] ?? '{}'))

                    return [
                        {
                            id: 'application-1',
                            name: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'Existing App' } }
                            },
                            description: null,
                            settings: settingsCapture.saved,
                            isPublic: false,
                            workspacesEnabled: false,
                            schemaName: 'app_123',
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 2,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'test-user-id'
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Existing App' } }
                        },
                        description: null,
                        settings: settingsCapture.saved ?? {},
                        isPublic: false,
                        workspacesEnabled: false,
                        schemaName: 'app_123',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        connectorsCount: 0,
                        membersCount: 1
                    }
                ]
            })

            const app = buildApp(dataSource)

            await request(app)
                .patch('/applications/application-1')
                .send({
                    settings: {
                        rolePolicies: {
                            templates: [
                                {
                                    codename: 'reviewerPolicy',
                                    title: 'Reviewer permissions',
                                    baseRole: 'editor',
                                    rules: [
                                        {
                                            capability: 'assignment.review',
                                            effect: 'allow',
                                            scope: 'recordOwner'
                                        },
                                        {
                                            capability: 'reports.read',
                                            effect: 'allow',
                                            scope: 'workspace'
                                        }
                                    ]
                                }
                            ]
                        }
                    }
                })
                .expect(200)

            expect(settingsCapture.saved?.rolePolicies).toMatchObject({
                templates: [
                    {
                        rules: [
                            {
                                capability: 'assignment.review',
                                effect: 'deny',
                                scope: 'recordOwner'
                            },
                            {
                                capability: 'reports.read',
                                effect: 'allow',
                                scope: 'workspace'
                            }
                        ]
                    }
                ]
            })
        })

        it('normalizes workspace override policy when application settings are saved', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })

            const settingsCapture: { saved: Record<string, unknown> | null } = { saved: null }

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT *') && sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('UPDATE applications.obj_applications')) {
                    settingsCapture.saved = JSON.parse(String(params?.[0] ?? '{}'))

                    return [
                        {
                            id: 'application-1',
                            name: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'Existing App' } }
                            },
                            description: null,
                            settings: settingsCapture.saved,
                            isPublic: false,
                            workspacesEnabled: true,
                            schemaName: 'app_123',
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 2,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'test-user-id'
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Existing App' } }
                        },
                        description: null,
                        settings: settingsCapture.saved ?? {},
                        isPublic: false,
                        workspacesEnabled: true,
                        schemaName: 'app_123',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        connectorsCount: 0,
                        membersCount: 1
                    }
                ]
            })

            const app = buildApp(dataSource)

            await request(app)
                .patch('/applications/application-1')
                .send({
                    settings: {
                        workspaceOverrides: {
                            allowedAddresses: [
                                { key: 'sectionLinksEnabled', target: { kind: 'global' } },
                                { key: 'sectionLinksEnabled', target: { kind: 'global' } },
                                { key: 'unknownSetting', target: { kind: 'global' } },
                                { key: 'dashboardDefaultMode', target: { kind: 'global' } }
                            ],
                            lockedAddresses: [
                                { key: 'dashboardDefaultMode', target: { kind: 'global' } },
                                { key: 'unknownLocked', target: { kind: 'global' } }
                            ]
                        }
                    }
                })
                .expect(200)

            expect(settingsCapture.saved?.workspaceOverrides).toEqual({
                allowedAddresses: [{ key: 'sectionLinksEnabled', target: { kind: 'global' } }],
                lockedAddresses: [{ key: 'dashboardDefaultMode', target: { kind: 'global' } }]
            })

            const readResponse = await request(app).get('/applications/application-1').expect(200)
            expect(readResponse.body.settings.workspaceOverrides).toEqual({
                allowedAddresses: [{ key: 'sectionLinksEnabled', target: { kind: 'global' } }],
                lockedAddresses: [{ key: 'dashboardDefaultMode', target: { kind: 'global' } }]
            })

            await request(app)
                .patch('/applications/application-1')
                .send({ settings: { workspaceOverrides: readResponse.body.settings.workspaceOverrides } })
                .expect(200)
            expect(settingsCapture.saved?.workspaceOverrides).toEqual({
                allowedAddresses: [{ key: 'sectionLinksEnabled', target: { kind: 'global' } }],
                lockedAddresses: [{ key: 'dashboardDefaultMode', target: { kind: 'global' } }]
            })

            await request(app)
                .patch('/applications/application-1')
                .send({
                    settings: {
                        workspaceOverrides: {
                            ...readResponse.body.settings.workspaceOverrides,
                            allowedKeys: ['dashboardDefaultMode']
                        }
                    }
                })
                .expect(400)

            await request(app)
                .patch('/applications/application-1')
                .send({
                    settings: {
                        workspaceOverrides: {
                            allowedKeys: ['sectionLinksEnabled'],
                            lockedKeys: ['dashboardDefaultMode']
                        }
                    }
                })
                .expect(400)
            expect(settingsCapture.saved?.workspaceOverrides).toEqual({
                allowedAddresses: [{ key: 'sectionLinksEnabled', target: { kind: 'global' } }],
                lockedAddresses: [{ key: 'dashboardDefaultMode', target: { kind: 'global' } }]
            })
        })

        it('should update visibility for owner', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                if (sql.includes('UPDATE applications.obj_applications')) {
                    expect(sql).toContain('is_public')
                    return [
                        {
                            id: 'application-1',
                            name: {
                                _schema: '1',
                                _primary: 'en',
                                locales: { en: { content: 'Existing App' } }
                            },
                            description: null,
                            isPublic: true,
                            workspacesEnabled: false,
                            schemaName: 'app_123',
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 2,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'test-user-id'
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Existing App' } }
                        },
                        isPublic: false,
                        description: null,
                        version: 1,
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        workspacesEnabled: false
                    }
                ]
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .patch('/applications/application-1')
                .send({ isPublic: true, expectedVersion: 1 })
                .expect(200)

            expect(response.body).toMatchObject({
                id: 'application-1',
                isPublic: true,
                workspacesEnabled: false,
                version: 2
            })
        })

        it('should reject workspace mode updates after creation', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: 'application-1',
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                return [
                    {
                        id: 'application-1',
                        name: {
                            _schema: '1',
                            _primary: 'en',
                            locales: { en: { content: 'Existing App' } }
                        },
                        isPublic: false,
                        workspacesEnabled: false
                    }
                ]
            })

            const app = buildApp(dataSource)

            const response = await request(app).patch('/applications/application-1').send({ workspacesEnabled: true }).expect(400)

            expect(response.body.error).toContain('Immutable application parameters')
            expect(response.body.details).toHaveProperty('workspacesEnabled')
        })
    })

    describe('DELETE /applications/:applicationId', () => {
        it('should delete application for owner', async () => {
            const deletionApplicationId = '018f8a78-7b8f-7c1d-a111-222233334564'
            const { dataSource, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: deletionApplicationId,
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }

                return [
                    {
                        id: deletionApplicationId,
                        name: 'Test Application',
                        description: null,
                        isPublic: false,
                        schemaName: 'app_1234567890abcdef1234567890abcdef',
                        schemaStatus: 'draft',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                        updatedBy: 'test-user-id',
                        connectorsCount: 0,
                        membersCount: 1
                    }
                ]
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('SELECT id') && sql.includes('FROM applications.obj_applications')) {
                    return [{ id: deletionApplicationId }]
                }
                if (sql.includes('UPDATE applications.obj_applications')) return [{ id: deletionApplicationId }]
                return []
            })

            const app = buildApp(dataSource)

            await request(app).delete(`/applications/${deletionApplicationId}`).expect(204)

            expect(dataSource.transaction).toHaveBeenCalled()
            expect(dataSource.manager.query).toHaveBeenCalled()
        })

        it('should return 403 for non-owner', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationRepo.findOne.mockResolvedValue({
                id: 'application-1',
                name: 'Test Application'
            })
            applicationUserRepo.findOne.mockResolvedValue({
                user_id: 'test-user-id',
                role: 'editor' // not owner
            })

            const app = buildApp(dataSource)

            await request(app).delete('/applications/application-1').expect(403)
        })
    })

    describe('Members endpoints', () => {
        describe('GET /applications/:applicationId/members', () => {
            it('should return members list for admin', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockResolvedValue({
                    userId: 'test-user-id',
                    role: 'admin'
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('COUNT(*) OVER()') && sql.includes('FROM applications.rel_application_users au')) {
                        return [
                            {
                                id: 'member-1',
                                applicationId: 'application-1',
                                userId: 'user-1',
                                role: 'member',
                                comment: null,
                                createdAt: new Date(),
                                email: 'member@example.com',
                                nickname: 'Member',
                                windowTotal: '1'
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                const response = await request(app).get('/applications/application-1/members').expect(200)

                expect(response.body.items).toHaveLength(1)
                expect(response.body.items[0]).toMatchObject({
                    userId: 'user-1',
                    role: 'member'
                })
            })
        })

        describe('POST /applications/:applicationId/members', () => {
            it('should invite new member', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockImplementation(async ({ where }: { where: { userId: string } }) => {
                    if (where.userId === 'test-user-id') {
                        return { user_id: 'test-user-id', role: 'admin' }
                    }
                    return null
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('FROM auth.users')) {
                        return [{ id: 'new-user-id', email: 'newuser@example.com' }]
                    }

                    if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                        return [{ id: 'application-1', schemaName: null, workspacesEnabled: false }]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })
                ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                    if (sql.includes('WITH inserted AS')) {
                        return [
                            {
                                id: 'new-member-id',
                                applicationId: 'application-1',
                                userId: 'new-user-id',
                                role: 'member',
                                comment: null,
                                createdAt: new Date(),
                                email: 'newuser@example.com',
                                nickname: null
                            }
                        ]
                    }

                    return []
                })

                const app = buildApp(dataSource)

                const response = await request(app)
                    .post('/applications/application-1/members')
                    .send({ email: 'newuser@example.com', role: 'member' })
                    .expect(201)

                expect(response.body).toMatchObject({
                    userId: 'new-user-id',
                    role: 'member'
                })
            })

            it('should invite a workspace-enabled app member and enroll them in existing shared workspaces', async () => {
                const { dataSource, txExecutor, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockImplementation(async ({ where }: { where: { userId: string } }) => {
                    if (where.userId === 'test-user-id') {
                        return { user_id: 'test-user-id', role: 'admin' }
                    }
                    return null
                })
                // Workspace provisioning paths (ensurePersonalWorkspaceForUser
                // → ensureSharedWorkspaceBaselineMembership) run ON the
                // transaction executor, which mocks also flow through the
                // parent executor (`dataSource.manager.query` ===
                // `txExecutor.query`). One branch table serves both executors
                // so no route SQL can fall through to an empty result.
                let generatedWorkspaceIds = 0
                const memberRouteSql = async (sql: string, params?: unknown[]): Promise<unknown[]> => {
                    // Membership INSERT CTE also references `FROM auth.users`,
                    // so it must be matched before the generic auth branch.
                    if (sql.includes('WITH inserted AS')) {
                        return [
                            {
                                id: 'new-member-id',
                                applicationId: 'application-1',
                                userId: 'workspace-member-id',
                                role: 'member',
                                comment: null,
                                createdAt: new Date(),
                                email: 'wsnewuser@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM auth.users')) {
                        return [{ id: 'workspace-member-id', email: 'wsnewuser@example.com' }]
                    }

                    if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                        return [{ id: 'application-1', schemaName: 'app_018f8a787b8f7c1da11122223333448a', workspacesEnabled: true }]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    if (sql.includes('FROM information_schema.tables') || sql.includes('FROM information_schema.columns')) {
                        return [{ exists: true }]
                    }

                    if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                        generatedWorkspaceIds += 1
                        return [{ id: `00000000-0000-7000-8000-00000000000${generatedWorkspaceIds}` }]
                    }

                    if (sql.includes(`FROM "app_018f8a787b8f7c1da11122223333448a"."_app_workspaces"`)) {
                        return []
                    }

                    if (sql.includes(`INSERT INTO "app_018f8a787b8f7c1da11122223333448a"."_app_workspaces"`)) {
                        return [{ id: 'ws-new-personal' }]
                    }

                    if (sql.includes(`"_app_workspace_roles"`)) {
                        return [{ id: 'role-owner' }]
                    }

                    if (sql.includes(`"_app_workspace_user_roles"`)) {
                        return sql.includes('INSERT INTO') ? [{ id: 'new-baseline-row' }] : []
                    }

                    return []
                }
                ;(dataSource.query as jest.Mock).mockImplementation(memberRouteSql)
                ;(dataSource.manager.query as jest.Mock).mockImplementation(memberRouteSql)

                const app = buildApp(dataSource)

                const response = await request(app)
                    .post('/applications/application-1/members')
                    .send({ email: 'wsnewuser@example.com', role: 'member' })
                    .expect(201)
                void response

                expect(response.body).toMatchObject({
                    userId: 'workspace-member-id',
                    role: 'member'
                })

                // The same transaction must enroll the new member in every
                // active shared workspace (baseline `member` rows) — the
                // set-based CTE INSERT gates this behavior.
                const txSql = txExecutor.query.mock.calls.map(([sql]) => String(sql)).join('\n')
                expect(txSql).toContain('FROM applications.rel_application_users au')
                expect(txSql).toContain('au.application_id = $1')
                expect(txSql).toContain(`w.workspace_type <> 'personal'`)
                expect(txSql).toContain('w.personal_user_id IS NULL')
                expect(txSql).toContain('ON CONFLICT (workspace_id, user_id)')
                expect(txSql).toContain('DO NOTHING')
                expect(txSql).toContain(`r.codename = 'member'`)
            })

            it('should reject inviting already existing member', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockImplementation(async ({ where }: { where: { userId: string } }) => {
                    if (where.userId === 'test-user-id') {
                        return { user_id: 'test-user-id', role: 'admin' }
                    }

                    if (where.userId === 'existing-id') {
                        return { user_id: 'existing-id', role: 'member' }
                    }

                    return null
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('FROM auth.users')) {
                        return [{ id: 'existing-id', email: 'existing@example.com' }]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                await request(app)
                    .post('/applications/application-1/members')
                    .send({ email: 'existing@example.com', role: 'member' })
                    .expect(409)
            })
        })

        describe('PATCH /applications/:applicationId/members/:userId', () => {
            it('should update member role', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockResolvedValue({
                    user_id: 'test-user-id',
                    role: 'admin'
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('WITH updated AS')) {
                        return [
                            {
                                id: 'member-id',
                                applicationId: 'application-1',
                                userId: 'target-user',
                                role: 'editor',
                                comment: null,
                                createdAt: new Date(),
                                email: 'target@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users au') && sql.includes('au.id = $2')) {
                        return [
                            {
                                id: 'member-id',
                                applicationId: 'application-1',
                                userId: 'target-user',
                                role: 'member',
                                comment: null,
                                createdAt: new Date(),
                                email: 'target@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                const response = await request(app)
                    .patch('/applications/application-1/members/target-user')
                    .send({ role: 'editor' })
                    .expect(200)

                expect(response.body.role).toBe('editor')
            })

            it('should reject admin updates to another admin role', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockResolvedValue({
                    user_id: 'test-user-id',
                    role: 'admin'
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('WITH updated AS')) {
                        throw new Error('update should not run')
                    }

                    if (sql.includes('FROM applications.rel_application_users au') && sql.includes('au.id = $2')) {
                        return [
                            {
                                id: 'member-id',
                                applicationId: 'application-1',
                                userId: 'target-admin',
                                role: 'admin',
                                comment: null,
                                createdAt: new Date(),
                                email: 'target-admin@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                await request(app).patch('/applications/application-1/members/member-id').send({ role: 'editor' }).expect(403)
            })

            it('should reject admin promotion of a member to admin', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockResolvedValue({
                    user_id: 'test-user-id',
                    role: 'admin'
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('WITH updated AS')) {
                        throw new Error('update should not run')
                    }

                    if (sql.includes('FROM applications.rel_application_users au') && sql.includes('au.id = $2')) {
                        return [
                            {
                                id: 'member-id',
                                applicationId: 'application-1',
                                userId: 'target-user',
                                role: 'member',
                                comment: null,
                                createdAt: new Date(),
                                email: 'target@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                await request(app).patch('/applications/application-1/members/member-id').send({ role: 'admin' }).expect(403)
            })
        })

        describe('DELETE /applications/:applicationId/members/:userId', () => {
            it('should remove member', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockResolvedValue({
                    user_id: 'test-user-id',
                    role: 'admin'
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('DELETE FROM applications.rel_application_users')) {
                        return [{ id: 'member-id' }]
                    }

                    if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                        return [{ id: 'application-1', schemaName: null, workspacesEnabled: false }]
                    }

                    if (sql.includes('FROM applications.rel_application_users au') && sql.includes('au.id = $2')) {
                        return [
                            {
                                id: 'member-id',
                                applicationId: 'application-1',
                                userId: 'target-user',
                                role: 'member',
                                comment: null,
                                createdAt: new Date(),
                                email: 'target@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                await request(app).delete('/applications/application-1/members/member-id').expect(204)

                expect(dataSource.query).toHaveBeenCalled()
            })

            it('should prevent removing owner', async () => {
                const { dataSource, applicationUserRepo } = buildDataSource()

                applicationUserRepo.findOne.mockResolvedValue({
                    user_id: 'test-user-id',
                    role: 'admin'
                })
                ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('FROM applications.rel_application_users au') && sql.includes('au.id = $2')) {
                        return [
                            {
                                id: 'owner-id',
                                applicationId: 'application-1',
                                userId: 'owner-user',
                                role: 'owner',
                                comment: null,
                                createdAt: new Date(),
                                email: 'owner@example.com',
                                nickname: null
                            }
                        ]
                    }

                    if (sql.includes('FROM applications.rel_application_users')) {
                        const membership = normalizeMembershipRow(
                            await applicationUserRepo.findOne({
                                where: {
                                    applicationId: params?.[0],
                                    userId: params?.[1]
                                }
                            })
                        )
                        return membership ? [membership] : []
                    }

                    return []
                })

                const app = buildApp(dataSource)

                await request(app).delete('/applications/application-1/members/owner-user').expect(403)
            })
        })
    })

    describe('Public membership and settings endpoints', () => {
        const limitsLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334499'

        it('joins a public application inside one transaction', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            const publicApplicationId = '018f8a78-7b8f-7c1d-a111-222233334498'

            applicationUserRepo.findOne.mockResolvedValue(null)
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM applications.obj_applications a')) {
                    return [
                        {
                            id: publicApplicationId,
                            name: 'Public App',
                            description: null,
                            isPublic: true,
                            workspacesEnabled: false,
                            schemaName: null,
                            schemaStatus: 'draft',
                            schemaSyncedAt: null,
                            schemaError: null,
                            version: 1,
                            createdAt: new Date(),
                            updatedAt: new Date(),
                            updatedBy: 'owner-id',
                            connectorsCount: 0,
                            membersCount: 1
                        }
                    ]
                }

                if (sql.includes('FROM applications.rel_application_users')) {
                    const membership = normalizeMembershipRow(
                        await applicationUserRepo.findOne({
                            where: {
                                applicationId: params?.[0],
                                userId: params?.[1]
                            }
                        })
                    )
                    return membership ? [membership] : []
                }

                return []
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('WITH inserted AS')) {
                    return [
                        {
                            id: 'joined-member-id',
                            applicationId: publicApplicationId,
                            userId: 'test-user-id',
                            role: 'member',
                            comment: null,
                            createdAt: new Date(),
                            email: 'test@example.com',
                            nickname: null
                        }
                    ]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app).post(`/applications/${publicApplicationId}/join`).expect(201)

            expect(response.body).toMatchObject({
                status: 'joined',
                member: {
                    id: 'joined-member-id',
                    role: 'member'
                }
            })
            expect(dataSource.transaction).toHaveBeenCalledTimes(1)
        })

        it('leaves an application inside one transaction', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                id: 'member-id',
                applicationId: 'application-1',
                userId: 'test-user-id',
                role: 'member'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, _params?: unknown[]) => {
                if (sql.includes('FROM applications.rel_application_users au')) {
                    return [
                        {
                            id: 'member-id',
                            applicationId: 'application-1',
                            userId: 'test-user-id',
                            role: 'member',
                            comment: null,
                            createdAt: new Date(),
                            email: 'test@example.com',
                            nickname: null
                        }
                    ]
                }

                if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                    return [{ id: 'application-1', schemaName: null, workspacesEnabled: false }]
                }

                return []
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('UPDATE applications.rel_application_users')) {
                    return [{ id: 'member-id' }]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app).post('/applications/application-1/leave').expect(200)

            expect(response.body).toEqual({ status: 'left' })
            expect(dataSource.transaction).toHaveBeenCalledTimes(1)
        })

        it('updates workspace limits atomically inside one transaction', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            const limitsSchemaName = 'app_018f8a787b8f7c1da111222233334497'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    const membership = normalizeMembershipRow(
                        await applicationUserRepo.findOne({
                            where: {
                                applicationId: params?.[0],
                                userId: params?.[1]
                            }
                        })
                    )
                    return membership ? [membership] : []
                }

                if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                    return [{ id: 'application-1', schemaName: limitsSchemaName, workspacesEnabled: true }]
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: true }]
                }

                return []
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes(`FROM "${limitsSchemaName}"._app_objects`)) {
                    return [{ id: limitsLinkedCollectionId }]
                }

                if (sql.includes(`UPDATE "${limitsSchemaName}"."_app_limits"`)) {
                    return []
                }

                if (sql.includes(`LEFT JOIN "${limitsSchemaName}"."_app_limits"`)) {
                    return [{ objectId: limitsLinkedCollectionId, maxRows: null }]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .put('/applications/application-1/settings/limits')
                .send({
                    limits: [{ objectId: limitsLinkedCollectionId, maxRows: null }]
                })
                .expect(200)

            expect(response.body).toEqual({
                items: [{ objectId: limitsLinkedCollectionId, maxRows: null }]
            })
            expect(dataSource.transaction).toHaveBeenCalledTimes(1)
        })

        it('rejects duplicate workspace limit rows before starting a transaction', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()
            const limitsSchemaName = 'app_018f8a787b8f7c1da111222233334497'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                role: 'owner'
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    const membership = normalizeMembershipRow(
                        await applicationUserRepo.findOne({
                            where: {
                                applicationId: params?.[0],
                                userId: params?.[1]
                            }
                        })
                    )
                    return membership ? [membership] : []
                }

                if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                    return [{ id: 'application-1', schemaName: limitsSchemaName, workspacesEnabled: true }]
                }

                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: true }]
                }

                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .put('/applications/application-1/settings/limits')
                .send({
                    limits: [
                        { objectId: limitsLinkedCollectionId, maxRows: 5 },
                        { objectId: limitsLinkedCollectionId, maxRows: 10 }
                    ]
                })
                .expect(400)

            expect(response.body.error).toContain('Duplicate object limit rows')
            expect(dataSource.transaction).not.toHaveBeenCalled()
        })

        it('rejects member access to the application members list', async () => {
            const { dataSource, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: 'application-1',
                role: 'member'
            })

            const app = buildApp(dataSource)
            await request(app).get('/applications/application-1/members').expect(403)
        })
    })

    describe('Runtime enumeration validation', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334444'
        const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334445'

        it('rejects create when enum REF field in label mode is explicitly provided by user', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-1',
                            codename: 'status',
                            column_name: 'status_ref',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: 'enum-obj-1',
                            target_object_kind: 'enumeration',
                            ui_config: { enumPresentationMode: 'label' }
                        }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        status_ref: '018f8a78-7b8f-7c1d-a111-222233334444'
                    }
                })
                .expect(400)

            expect(response.body.error).toBe('Field is read-only: status')
        })

        it('persists Learning Content page progress through the metadata-defined progress object', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'LearnerHome') {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334498',
                            codename: 'LearnerHome',
                            kind: 'page',
                            table_name: null,
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."content_progress"')) {
                    return []
                }
                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-222233334499' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_progress"')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-222233334499' }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-222233334498'

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'LearnerHome',
                    targetRecordId,
                    action: 'complete'
                })
                .expect(200)

            expect(response.body).toEqual({
                persisted: true,
                targetObjectCodename: 'LearnerHome',
                targetRecordId,
                progressPercent: 100,
                status: 'completed'
            })
            const insertCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('INSERT INTO "app_deadbeef"."content_progress"')
            )
            expect(insertCall?.[1]).toEqual([
                '018f8a78-7b8f-7c1d-a111-222233334499',
                'LearnerHome',
                targetRecordId,
                'test-user-id',
                'completed',
                100,
                'test-user-id',
                'test-user-id'
            ])
        })

        it('denies progress persistence before DML when the configured progress Entity is protected', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: { enabled: true, objectCodename: 'ContentProgress' }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'LearnerHome') {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334498',
                            codename: 'LearnerHome',
                            kind: 'page',
                            table_name: null,
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [
                        {
                            id: 'progress-object-id',
                            codename: 'ContentProgress',
                            kind: 'object',
                            table_name: 'content_progress',
                            config: {
                                recordPolicy: {
                                    version: 1,
                                    denyDeleteWhenBound: false,
                                    immutableSemanticKeyWhenBound: false,
                                    runtimeMutation: 'deny'
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'LearnerHome',
                    targetRecordId: '018f8a78-7b8f-7c1d-a111-222233334498',
                    action: 'complete'
                })
                .expect(403)

            expect(response.body.code).toBe('RUNTIME_ENTITY_MUTATION_DENIED')
            const executedSql = (dataSource.manager.query as jest.Mock).mock.calls.map(([sql]) => String(sql)).join('\n')
            expect(executedSql).not.toMatch(/\bINSERT\b/i)
            expect(executedSql).not.toMatch(/\bUPDATE\b/i)
            expect(executedSql).not.toMatch(/\bDELETE\b/i)
        })

        it('returns persisted completion status when a viewed Learning Content target already has progress', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'LearnerHome') {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334498',
                            codename: 'LearnerHome',
                            kind: 'page',
                            table_name: null,
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."content_progress"')) {
                    return [{ id: 'progress-row-id', status: 'completed', progress_percent: 100 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."content_progress"')) {
                    return [{ id: 'progress-row-id' }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-222233334498'

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'LearnerHome',
                    targetRecordId,
                    action: 'view'
                })
                .expect(200)

            expect(response.body).toEqual({
                persisted: true,
                targetObjectCodename: 'LearnerHome',
                targetRecordId,
                progressPercent: 100,
                status: 'completed'
            })
            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('UPDATE "app_deadbeef"."content_progress"')
            )
            expect(updateCall?.[1]).toEqual(['progress-row-id', 'test-user-id'])
        })

        it('checks owner-or-shared access before persisting non-page Learning Content progress', async () => {
            const targetObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d0'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d1'
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-2222333344d2'
            const targetQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'LearningResources') {
                    return [
                        {
                            id: targetObjectId,
                            codename: 'LearningResources',
                            kind: 'object',
                            table_name: 'learning_resources',
                            config: buildOwnerOrSharedRuntimeConfig()
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentAccessEntries') {
                    return [
                        {
                            id: accessObjectId,
                            codename: 'ContentAccessEntries',
                            kind: 'object',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return [{ codename: 'Title', column_name: 'title', data_type: 'STRING' }]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    targetQueries.push({ sql, params })
                    return []
                }
                if (sql.includes('content_progress')) {
                    throw new Error('Progress store must not be touched before target access is proven')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'LearningResources',
                    targetRecordId,
                    action: 'complete'
                })
                .expect(404)

            expect(response.body).toEqual({ error: 'Progress target row not found' })
            expect(targetQueries).toHaveLength(1)
            expect(targetQueries[0]?.sql).toContain('"_upl_created_by" = $2')
            expect(targetQueries[0]?.sql).toContain('FROM "app_deadbeef"."content_access_entries" rel')
            expect(targetQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(targetQueries[0]?.params).toEqual([
                targetRecordId,
                'test-user-id',
                'LearningResources',
                'test-user-id',
                ['workspaceMember', 'user']
            ])
        })

        it('captures recent content views through generic runtime library metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const insertedRecentQueries: Array<{ sql: string; params?: unknown[] }> = []
            const updatedRecentQueries: Array<{ sql: string; params?: unknown[] }> = []
            const generatedIds = ['018f8a78-7b8f-7c1d-a111-2222333344c9', '018f8a78-7b8f-7c1d-a111-2222333344ca']

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'LearningResources') {
                    return [
                        {
                            id: 'learning-resources-object-id',
                            codename: 'LearningResources',
                            kind: 'object',
                            table_name: 'learning_resources',
                            config: {
                                runtimeLibrary: {
                                    recent: {
                                        objectCodename: 'RecentContentViews',
                                        targetObjectFieldCodename: 'TargetObjectCodename',
                                        targetRecordFieldCodename: 'TargetRecordId',
                                        actorFieldCodename: 'UserId',
                                        timestampFieldCodename: 'ViewedAt'
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'RecentContentViews') {
                    return [
                        {
                            id: 'recent-object-id',
                            codename: 'RecentContentViews',
                            kind: 'object',
                            table_name: 'recent_content_views',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'progress-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'recent-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ViewedAt', column_name: 'viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344c8' }]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."content_progress"')) {
                    return []
                }
                if (sql.includes('SELECT rel.id') && sql.includes('FROM "app_deadbeef"."recent_content_views" rel')) {
                    return []
                }
                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: generatedIds.shift() }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."recent_content_views"')) {
                    insertedRecentQueries.push({ sql, params })
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_progress"')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-2222333344ca' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."recent_content_views"')) {
                    updatedRecentQueries.push({ sql, params })
                    return [{ id: 'recent-row-id' }]
                }
                if (sql.includes('pg_advisory_xact_lock')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-2222333344c8'

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'LearningResources',
                    targetRecordId,
                    action: 'view'
                })
                .expect(200)

            expect(response.body).toMatchObject({
                persisted: true,
                targetObjectCodename: 'LearningResources',
                targetRecordId,
                progressPercent: 0,
                status: 'inProgress'
            })
            expect(insertedRecentQueries).toHaveLength(1)
            expect(insertedRecentQueries[0]?.sql).toContain('"viewed_at"')
            expect(insertedRecentQueries[0]?.params).toEqual([
                '018f8a78-7b8f-7c1d-a111-2222333344ca',
                'LearningResources',
                targetRecordId,
                'test-user-id',
                'test-user-id',
                'test-user-id'
            ])
            expect(updatedRecentQueries).toHaveLength(0)
        })

        it('rejects browser-supplied progress values for Learning Content progress', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'viewer'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'LearnerHome',
                    targetRecordId: '018f8a78-7b8f-7c1d-a111-222233334498',
                    action: 'complete',
                    progressPercent: 15,
                    status: 'completed'
                })
                .expect(400)

            expect(response.body).toMatchObject({ error: 'Invalid body' })
            expect((dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('content_progress'))).toBe(false)
        })

        it('rejects direct progress completion for a sequence-locked CourseItem target', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const firstItemId = '018f8a78-7b8f-7c1d-a111-222233334501'
            const lockedItemId = '018f8a78-7b8f-7c1d-a111-222233334502'
            const courseId = '018f8a78-7b8f-7c1d-a111-222233334503'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'CourseItems') {
                    return [
                        {
                            id: 'course-items-object-id',
                            codename: 'CourseItems',
                            kind: 'object',
                            table_name: 'course_items',
                            config: {
                                runtimeProgress: {
                                    sequencePolicy: {
                                        mode: 'sequential',
                                        scopeFieldCodename: 'CourseId',
                                        orderFieldCodename: 'SortOrder'
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'progress-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'course-items-object-id') {
                    return [
                        { codename: 'CourseId', column_name: 'course_id' },
                        { codename: 'SortOrder', column_name: 'sort_order' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('WHERE id = $1') && !sql.includes('AS "field_0"')) {
                    return [{ id: lockedItemId }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('WHERE id = $1') && sql.includes('AS "field_0"')) {
                    return [{ id: lockedItemId, field_0: courseId, field_1: 2 }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('"course_id" IS NOT DISTINCT FROM $1')) {
                    return [
                        { id: firstItemId, field_0: courseId, field_1: 1 },
                        { id: lockedItemId, field_0: courseId, field_1: 2 }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."content_progress"') && sql.includes('ANY($3::text[])')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'CourseItems',
                    targetRecordId: lockedItemId,
                    action: 'complete'
                })
                .expect(423)

            expect(response.body).toMatchObject({
                error: 'Progress target is locked by sequence policy',
                code: 'SEQUENCE_ITEM_LOCKED',
                reason: 'sequentialLocked',
                lockedByStepIds: [firstItemId]
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) =>
                    String(sql).includes('INSERT INTO "app_deadbeef"."content_progress"')
                )
            ).toBe(false)
        })

        it('aggregates CourseItem progress into parent Course progress through metadata', async () => {
            const { dataSource, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const firstItemId = '018f8a78-7b8f-7c1d-a111-222233334511'
            const secondItemId = '018f8a78-7b8f-7c1d-a111-222233334512'
            const optionalItemId = '018f8a78-7b8f-7c1d-a111-222233334513'
            const courseId = '018f8a78-7b8f-7c1d-a111-222233334514'
            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'CourseItems') {
                    return [
                        {
                            id: 'course-items-object-id',
                            codename: 'CourseItems',
                            kind: 'object',
                            table_name: 'course_items',
                            config: {
                                runtimeProgress: {
                                    aggregateParents: [
                                        {
                                            parentObjectCodename: 'Courses',
                                            parentIdFieldCodename: 'CourseId',
                                            itemWeightFieldCodename: 'CompletionWeight',
                                            itemRequiredFieldCodename: 'IsRequired',
                                            requiredOnly: true
                                        }
                                    ]
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'Courses') {
                    return [{ id: 'courses-object-id', codename: 'Courses', kind: 'object', table_name: 'courses' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'progress-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'course-items-object-id') {
                    return [
                        { codename: 'CourseId', column_name: 'course_id' },
                        { codename: 'CompletionWeight', column_name: 'completion_weight' },
                        { codename: 'IsRequired', column_name: 'is_required' }
                    ]
                }
                if (
                    sql.includes('FROM "app_deadbeef"."course_items"') &&
                    sql.includes('WHERE id = $1') &&
                    !sql.includes('AS "parent_id"')
                ) {
                    return [{ id: secondItemId }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('"course_id" IS NOT DISTINCT FROM $1')) {
                    return [
                        { id: firstItemId, parent_id: courseId, item_weight: '1', item_required: true },
                        { id: secondItemId, parent_id: courseId, item_weight: '3', item_required: true },
                        { id: optionalItemId, parent_id: courseId, item_weight: '100', item_required: false }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('AS "parent_id"')) {
                    return [{ id: secondItemId, parent_id: courseId, item_weight: '3', item_required: true }]
                }
                if (sql.includes('FROM "app_deadbeef"."content_progress"') && sql.includes('ANY($3::text[])')) {
                    return [
                        { target_record_id: firstItemId, status: 'completed', progress_percent: 100 },
                        { target_record_id: secondItemId, status: 'completed', progress_percent: 100 }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."courses"') && sql.includes('WHERE id = $1')) {
                    return [{ id: courseId }]
                }
                if (sql.includes('FROM "app_deadbeef"."content_progress"') && sql.includes('LIMIT 1') && params?.[0] === 'CourseItems') {
                    return []
                }
                if (sql.includes('FROM "app_deadbeef"."content_progress"') && sql.includes('LIMIT 1') && params?.[0] === 'Courses') {
                    return [{ id: 'course-progress-id' }]
                }
                if (sql.includes('SELECT public.uuid_generate_v7() AS id')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-222233334515' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_progress"')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-222233334515' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."content_progress"')) {
                    return [{ id: 'course-progress-id' }]
                }
                return []
            })

            const app = buildApp(dataSource)

            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'CourseItems',
                    targetRecordId: secondItemId,
                    action: 'complete'
                })
                .expect(200)

            const parentProgressUpdate = (txExecutor.query as jest.Mock).mock.calls.find(
                ([sql, params]) =>
                    String(sql).includes('UPDATE "app_deadbeef"."content_progress"') &&
                    Array.isArray(params) &&
                    params[0] === 'course-progress-id'
            )
            expect(parentProgressUpdate?.[1]).toEqual(['course-progress-id', 'completed', 100, 'test-user-id'])
        })

        it('recalculates parent Course progress through metadata without accepting client progress values', async () => {
            const { dataSource, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const firstItemId = '018f8a78-7b8f-7c1d-a111-222233334521'
            const secondItemId = '018f8a78-7b8f-7c1d-a111-222233334522'
            const courseId = '018f8a78-7b8f-7c1d-a111-222233334523'
            const secondItemHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'CourseItems',
                recordId: secondItemId
            })

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'CourseItems') {
                    return [
                        {
                            id: 'course-items-object-id',
                            codename: 'CourseItems',
                            kind: 'object',
                            table_name: 'course_items',
                            config: {
                                runtimeProgress: {
                                    aggregateParents: [
                                        {
                                            parentObjectCodename: 'Courses',
                                            parentIdFieldCodename: 'CourseId',
                                            itemWeightFieldCodename: 'CompletionWeight'
                                        }
                                    ]
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'Courses') {
                    return [{ id: 'courses-object-id', codename: 'Courses', kind: 'object', table_name: 'courses' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'progress-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'course-items-object-id') {
                    return [
                        { codename: 'CourseId', column_name: 'course_id' },
                        { codename: 'CompletionWeight', column_name: 'completion_weight' }
                    ]
                }
                if (
                    sql.includes('FROM "app_deadbeef"."course_items"') &&
                    sql.includes('WHERE id = $1') &&
                    !sql.includes('AS "parent_id"')
                ) {
                    return [{ id: secondItemId }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('AS "parent_id"')) {
                    return [{ id: secondItemId, parent_id: courseId, item_weight: '2' }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('"course_id" IS NOT DISTINCT FROM $1')) {
                    return [
                        { id: firstItemId, parent_id: courseId, item_weight: '1' },
                        { id: secondItemId, parent_id: courseId, item_weight: '2' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."content_progress"') && sql.includes('ANY($3::text[])')) {
                    return [
                        { target_record_id: firstItemId, status: 'completed', progress_percent: 100 },
                        { target_record_id: secondItemId, status: 'completed', progress_percent: 100 }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."courses"') && sql.includes('WHERE id = $1')) {
                    return [{ id: courseId }]
                }
                if (sql.includes('FROM "app_deadbeef"."content_progress"') && sql.includes('LIMIT 1') && params?.[0] === 'Courses') {
                    return [{ id: 'course-progress-id' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."content_progress"')) {
                    return [{ id: 'course-progress-id' }]
                }
                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'CourseItems',
                    targetRecordId: secondItemHandle,
                    action: 'recalculate'
                })
                .expect(200)

            expect(response.body).toEqual({
                persisted: true,
                action: 'recalculate',
                targetObjectCodename: 'CourseItems',
                targetRecordId: secondItemHandle
            })
            expect(JSON.stringify(response.body)).not.toContain(secondItemId)
            expect(
                txExecutor.query.mock.calls.some(
                    ([sql, params]) =>
                        String(sql).includes('INSERT INTO "app_deadbeef"."content_progress"') &&
                        Array.isArray(params) &&
                        params[1] === 'CourseItems'
                )
            ).toBe(false)
            const parentProgressUpdate = txExecutor.query.mock.calls.find(
                ([sql, params]) =>
                    String(sql).includes('UPDATE "app_deadbeef"."content_progress"') &&
                    Array.isArray(params) &&
                    params[0] === 'course-progress-id'
            )
            expect(parentProgressUpdate?.[1]).toEqual(['course-progress-id', 'completed', 100, 'test-user-id'])
        })

        it('fails closed when progress recalculation metadata is missing', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const courseItemId = '018f8a78-7b8f-7c1d-a111-222233334524'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'CourseItems') {
                    return [
                        {
                            id: 'course-items-object-id',
                            codename: 'CourseItems',
                            kind: 'object',
                            table_name: 'course_items',
                            config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'progress-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('WHERE id = $1')) {
                    return [{ id: courseItemId }]
                }
                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'CourseItems',
                    targetRecordId: courseItemId,
                    action: 'recalculate'
                })
                .expect(409)

            expect(response.body).toEqual({
                error: 'Progress recalculation is not configured for this target',
                code: 'PROGRESS_RECALCULATION_UNAVAILABLE'
            })
            expect(dataSource.transaction).not.toHaveBeenCalled()
        })

        it('fails closed when runtime progress sequence policy metadata is invalid', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-222233334504'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    learningContent: {
                        progressStore: {
                            enabled: true,
                            objectCodename: 'ContentProgress'
                        }
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'CourseItems') {
                    return [
                        {
                            id: 'course-items-object-id',
                            codename: 'CourseItems',
                            kind: 'object',
                            table_name: 'course_items',
                            config: {
                                runtimeProgress: {
                                    sequencePolicy: {
                                        mode: 'sequential',
                                        scopeFieldCodename: ''
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects') && params?.[0] === 'ContentProgress') {
                    return [{ id: 'progress-object-id', codename: 'ContentProgress', kind: 'object', table_name: 'content_progress' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'progress-object-id') {
                    return [
                        { codename: 'TargetObjectCodename', column_name: 'target_object_codename' },
                        { codename: 'TargetRecordId', column_name: 'target_record_id' },
                        { codename: 'UserId', column_name: 'user_id' },
                        { codename: 'ProgressStatus', column_name: 'progress_status' },
                        { codename: 'ProgressPercent', column_name: 'progress_percent' },
                        { codename: 'StartedAt', column_name: 'started_at' },
                        { codename: 'CompletedAt', column_name: 'completed_at' },
                        { codename: 'LastViewedAt', column_name: 'last_viewed_at' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"') && sql.includes('WHERE id = $1')) {
                    return [{ id: targetRecordId }]
                }
                return []
            })

            const app = buildApp(dataSource)

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/progress/content`)
                .send({
                    targetObjectCodename: 'CourseItems',
                    targetRecordId,
                    action: 'complete'
                })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Progress sequence policy is not configured for this target',
                code: 'SEQUENCE_POLICY_INVALID'
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) =>
                    String(sql).includes('INSERT INTO "app_deadbeef"."content_progress"')
                )
            ).toBe(false)
        })

        it('rejects PATCH when enum value does not belong to selected target enumeration', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-1',
                            codename: 'status',
                            column_name: 'status_ref',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: 'enum-obj-1',
                            target_object_kind: 'enumeration',
                            ui_config: { enumPresentationMode: 'select' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_values')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .patch(`/applications/${runtimeApplicationId}/runtime/018f8a78-7b8f-7c1d-a111-222233334444`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    field: 'status_ref',
                    value: '018f8a78-7b8f-7c1d-a111-222233334444'
                })
                .expect(400)

            expect(response.body.error).toBe('Enumeration value does not belong to target enumeration')
        })

        it('applies default enum value for label-mode REF when user value is omitted', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const defaultEnumValueId = '018f8a78-7b8f-7c1d-a111-222233334446'
            const insertedRowId = '018f8a78-7b8f-7c1d-a111-222233334447'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-1',
                            codename: 'status',
                            column_name: 'status_ref',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: 'enum-obj-1',
                            target_object_kind: 'enumeration',
                            ui_config: { enumPresentationMode: 'label', defaultEnumValueId }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_values')) {
                    return [{ id: defaultEnumValueId }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: insertedRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {}
                })
                .expect(201)

            expect(response.body).toEqual({ id: insertedRowId, status: 'created' })

            const insertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."orders"')
            )
            expect(insertCall).toBeDefined()
            expect(insertCall?.[1]).toContain(defaultEnumValueId)
        })
    })

    describe('Runtime single-row read contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334440'
        const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334441'
        const runtimeRowId = '018f8a78-7b8f-7c1d-a111-222233334442'

        it('exposes the runtime row version and record state for optimistic follow-up actions', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: { recordBehavior: { mode: 'transactional' } },
                            presentation: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334443',
                            codename: 'Name',
                            column_name: 'name',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            validation_rules: null,
                            presentation: null,
                            sort_order: 1,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, name: 'Runtime row', _upl_version: 7, _app_record_state: 'posted' }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body).toMatchObject({
                id: runtimeRowId,
                version: 7,
                data: {
                    name: 'Runtime row',
                    _app_record_state: 'posted'
                }
            })
            const selectCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('FROM "app_deadbeef"."orders"')
            )
            expect(selectCall).toBeDefined()
            expect(String(selectCall?.[0])).toContain('"_upl_version"')
            expect(String(selectCall?.[0])).toContain('"_app_record_state"')
        })

        it('applies owner-or-shared runtime access to direct single-row reads', async () => {
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-222233334444'
            const readQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: buildOwnerOrSharedRuntimeConfig()
                        },
                        {
                            id: accessObjectId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return [
                        {
                            id: 'title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_display_component: true
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    readQueries.push({ sql, params })
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(404)

            expect(response.body).toEqual({ error: 'Row not found' })
            expect(readQueries).toHaveLength(1)
            expect(readQueries[0]?.sql).toContain('"_upl_created_by" = $2')
            expect(readQueries[0]?.sql).toContain('FROM "app_deadbeef"."content_access_entries" rel')
            expect(readQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(readQueries[0]?.params).toEqual([
                runtimeRowId,
                'test-user-id',
                'LearningResources',
                'test-user-id',
                ['workspaceMember', 'user']
            ])
        })
    })

    describe('Runtime lifecycle delete contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334450'
        const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334451'
        const runtimeRowId = '018f8a78-7b8f-7c1d-a111-222233334452'

        it('rejects runtime delete when role permissions do not allow deleting content', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(403)

            expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
        })

        it('allows an editor to compensate only its own fresh version-one create', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'hard' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    expect(sql).toContain('_upl_created_by = $2')
                    expect(sql).toContain("NOW() - INTERVAL '10 minutes'")
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 1, _upl_created_by: 'test-user-id' }]
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."orders"')) {
                    expect(sql).toContain('_upl_created_by = $2')
                    expect(sql).toContain('COALESCE(_upl_version, 1) = 1')
                    expect(sql).toContain('COALESCE(_upl_version, 1) = $3')
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/compensate-create`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 1
                })
                .expect(200)

            expect(response.body).toEqual({ status: 'deleted' })
            const deleteCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('DELETE FROM "app_deadbeef"."orders"')
            )
            expect(deleteCall?.[1]).toEqual([runtimeRowId, 'test-user-id', 1])
        })

        it('rejects create compensation without expected version one', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/compensate-create`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 2
                })
                .expect(400)

            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('uses physical DELETE when lifecycle contract is hard delete', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'hard' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false }]
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body).toEqual({ status: 'deleted' })
            const deleteCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('DELETE FROM "app_deadbeef"."orders"')
            )
            expect(deleteCall).toBeDefined()
            expect(String(deleteCall?.[0])).not.toContain('_app_deleted = false')
            expect(String(deleteCall?.[0])).not.toContain('SET _upl_deleted = true')
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'beforeDelete' })
                })
            )
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'afterDelete' })
                })
            )
        })

        it('applies expected-version predicate to hard-delete runtime mutations', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'hard' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4 }]
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 4 })
                .expect(200)

            const deleteCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('DELETE FROM "app_deadbeef"."orders"')
            )
            expect(deleteCall).toBeDefined()
            expect(String(deleteCall?.[0])).toContain('COALESCE(_upl_version, 1) = $2')
            expect(deleteCall?.[1]).toEqual([runtimeRowId, 4])
        })

        it('applies owner-or-shared access at runtime delete read and mutation boundaries', async () => {
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-222233334453'
            const sourceQueries: Array<{ sql: string; params?: unknown[] }> = []
            const mutationQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'memberPolicy',
                                title: { en: 'Member permissions' },
                                rules: [{ capability: 'content.delete', effect: 'allow', scope: 'workspace' }]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                ...buildOwnerOrSharedRuntimeConfig(),
                                systemFields: { lifecycleContract: { delete: { mode: 'soft' } } }
                            }
                        },
                        {
                            id: accessObjectId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    sourceQueries.push({ sql, params })
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4, _upl_created_by: 'owner-user-id' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."learning_resources"')) {
                    mutationQueries.push({ sql, params })
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(sourceQueries[0]?.sql).toContain('"_upl_created_by" = $2')
            expect(sourceQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(mutationQueries[0]?.sql).toContain('"_upl_created_by" = $3')
            expect(mutationQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(mutationQueries[0]?.params).toEqual([
                'test-user-id',
                runtimeRowId,
                'test-user-id',
                'LearningResources',
                'test-user-id',
                ['workspaceMember', 'user']
            ])
        })

        it('omits optional app delete audit columns when lifecycle contract disables them', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft', trackAt: false, trackBy: false }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."orders"')
            )
            expect(updateCall).toBeDefined()
            expect(String(updateCall?.[0])).toContain('_app_deleted = true')
            expect(String(updateCall?.[0])).not.toContain('_app_deleted_at = now()')
            expect(String(updateCall?.[0])).not.toContain('_app_deleted_by = $1')
        })

        it('persists one UUID v7 cascade marker on a soft-deleted parent and its TABLE children', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: { systemFields: { lifecycleContract: { delete: { mode: 'soft' } } } }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'blocks-component-id',
                            codename: 'Blocks',
                            column_name: 'blocks',
                            data_type: 'TABLE'
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 1 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"') || sql.includes('UPDATE "app_deadbeef"."blocks"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            const updateCalls = (dataSource.manager.query as jest.Mock).mock.calls.filter((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef".')
            )
            const parentDeleteCall = updateCalls.find((call) => String(call[0]).includes('"orders"'))
            const childCascadeCall = updateCalls.find((call) => String(call[0]).includes('"blocks"'))
            const cascadeId = parentDeleteCall?.[1]?.[2]

            expect(typeof cascadeId).toBe('string')
            expect(isUuidV7(cascadeId)).toBe(true)
            expect(String(parentDeleteCall?.[0])).toContain('_upl_delete_cascade_id = $3')
            expect(parentDeleteCall?.[1]).toEqual(['test-user-id', runtimeRowId, cascadeId])
            expect(String(childCascadeCall?.[0])).toContain('_upl_delete_cascade_id = $3')
            expect(childCascadeCall?.[1]).toEqual(['test-user-id', runtimeRowId, cascadeId])
        })

        it('rejects stale-version runtime delete before mutating the runtime table', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"') || sql.includes('DELETE FROM "app_deadbeef"."orders"')) {
                    throw new Error('Mutation should not run when expectedVersion is stale')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 3 })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Record version conflict',
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                expectedVersion: 3,
                actualVersion: 4
            })
            expect(dispatchLifecycleEventSpy).not.toHaveBeenCalled()
        })

        it('applies expected-version predicate to runtime delete mutations', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 4 })
                .expect(200)

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."orders"')
            )
            expect(updateCall).toBeDefined()
            expect(String(updateCall?.[0])).toContain('COALESCE(_upl_version, 1) = $3')
            expect(updateCall?.[1]).toEqual(['test-user-id', runtimeRowId, 4])
        })

        it('rejects runtime delete when version changes between read and mutation', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 4 })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Record version conflict',
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                expectedVersion: 4
            })
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'beforeDelete' })
                })
            )
            expect(dispatchLifecycleEventSpy).not.toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'afterDelete' })
                })
            )
        })

        it('restores a soft-deleted runtime row with optimistic concurrency', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])
            const parentCascadeId = '019f2000-0000-7000-8000-000000000009'
            const previousCascadeId = '019f2000-0000-7000-8000-000000000008'
            const sameDeleteTimestamp = new Date('2026-10-17T10:00:00.123Z')
            const childRows = [
                {
                    id: 'removed-block-row-id',
                    block_key: '019f2000-0000-7000-8000-000000000006',
                    _app_deleted: true,
                    _upl_delete_cascade_id: previousCascadeId,
                    _upl_updated_at: sameDeleteTimestamp,
                    _upl_updated_by: 'test-user-id'
                },
                {
                    id: 'current-block-row-id',
                    block_key: '019f2000-0000-7000-8000-000000000007',
                    _app_deleted: true,
                    _upl_delete_cascade_id: parentCascadeId,
                    _upl_updated_at: sameDeleteTimestamp,
                    _upl_updated_by: 'test-user-id'
                }
            ]
            const runtimeRowHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRowId
            })

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'blocks-component-id',
                            codename: 'Blocks',
                            column_name: 'blocks',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [
                        {
                            id: runtimeRowId,
                            _upl_locked: false,
                            _upl_version: 4,
                            _app_deleted: true,
                            _upl_updated_at: sameDeleteTimestamp,
                            _upl_delete_cascade_id: parentCascadeId,
                            _upl_updated_by: 'test-user-id'
                        }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."blocks"')) {
                    const markerId = params?.[2]
                    const markerActor = params?.[3]
                    for (const childRow of childRows) {
                        if (markerId === childRow._upl_delete_cascade_id && markerActor === childRow._upl_updated_by) {
                            childRow._app_deleted = false
                        }
                    }
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowHandle}/restore`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 4 })
                .expect(200)

            expect(response.body).toEqual({ status: 'restored' })
            const sourceReadCall = (dataSource.manager.query as jest.Mock).mock.calls.find(
                (call) => String(call[0]).includes('SELECT *') && String(call[0]).includes('FROM "app_deadbeef"."orders"')
            )
            expect(String(sourceReadCall?.[0])).toContain('FOR UPDATE')
            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."orders"')
            )
            expect(updateCall).toBeDefined()
            expect(String(updateCall?.[0])).toContain('_app_deleted = false')
            expect(String(updateCall?.[0])).toContain('_app_deleted_at = NULL')
            expect(String(updateCall?.[0])).toContain('_upl_version = COALESCE(_upl_version, 1) + 1')
            expect(String(updateCall?.[0])).toContain('COALESCE(_upl_version, 1) = $3')
            expect(String(updateCall?.[0])).toContain('_upl_delete_cascade_id = $4')
            expect(updateCall?.[1]).toEqual(['test-user-id', runtimeRowId, 4, parentCascadeId])
            const childRestoreCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."blocks"')
            )
            expect(String(childRestoreCall?.[0])).toContain('_upl_updated_at = now()')
            expect(String(childRestoreCall?.[0])).toContain('_upl_updated_by = $4')
            expect(String(childRestoreCall?.[0])).toContain('_upl_delete_cascade_id = $3')
            expect(childRestoreCall?.[1]).toEqual(['test-user-id', runtimeRowId, parentCascadeId, 'test-user-id'])
            expect(childRows.filter((row) => !row._app_deleted).map((row) => row.id)).toEqual(['current-block-row-id'])
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'beforeUpdate', metadata: { action: 'restore' } })
                })
            )
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'afterUpdate', metadata: { action: 'restore' } })
                })
            )
        })

        it('rejects restoring a soft-deleted runtime row when the workspace row limit is already reached', async () => {
            const workspaceId = '018f8a78-7b8f-7c1d-a111-2222333344d0'
            const runtimeSchemaName = buildRuntimeSchemaName(runtimeApplicationId)
            const runtimeSchemaIdent = `"${runtimeSchemaName}"`
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])
            let updateAttempted = false
            let limitLockAttempted = false

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: true
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('information_schema.tables')) {
                    return [{ exists: true }]
                }
                if (sql.includes('set_config(')) {
                    return []
                }
                if (
                    sql.includes(`FROM ${runtimeSchemaIdent}."_app_workspaces"`) &&
                    sql.includes('COALESCE(status,') &&
                    sql.includes('FOR SHARE')
                ) {
                    return [{ id: workspaceId }]
                }
                if (sql.includes(`FROM ${runtimeSchemaIdent}."_app_workspaces"`) && sql.includes("workspace_type = 'personal'")) {
                    return [{ id: workspaceId }]
                }
                if (sql.includes(`FROM ${runtimeSchemaIdent}."_app_workspace_roles"`)) {
                    return [{ id: params?.[0] === 'member' ? 'workspace-role-member' : 'workspace-role-owner', codename: params?.[0] }]
                }
                if (sql.includes(`LEFT JOIN ${runtimeSchemaIdent}."_app_workspace_user_roles"`) && sql.includes('wur.user_id = $1')) {
                    return [{ workspaceId, userId: 'test-user-id', isDefaultWorkspace: true }]
                }
                if (
                    sql.includes(`FROM ${runtimeSchemaIdent}."_app_workspace_user_roles"`) &&
                    sql.includes('WHERE workspace_id = $1') &&
                    sql.includes('user_id = $2')
                ) {
                    return [{ workspaceId, userId: 'test-user-id', isDefaultWorkspace: true }]
                }
                if (sql.includes(`FROM ${runtimeSchemaIdent}."_app_workspace_user_roles"`) && sql.includes('INNER JOIN')) {
                    return [{ workspaceId, isDefaultWorkspace: true }]
                }
                if (sql.includes(`FROM ${runtimeSchemaIdent}._app_objects`)) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes(`FROM ${runtimeSchemaIdent}._app_components`)) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes(`FROM ${runtimeSchemaIdent}."orders"`)) {
                    return [{ id: runtimeRowId, workspace_id: workspaceId, _upl_locked: false, _upl_version: 4, _app_deleted: true }]
                }
                if (sql.includes(`FROM ${runtimeSchemaIdent}."_app_limits"`)) {
                    return [{ maxRows: 1 }]
                }
                if (sql.includes('pg_advisory_xact_lock') && String(params?.[0]).startsWith('workspace-limit:')) {
                    limitLockAttempted = true
                    return []
                }
                if (sql.includes('COUNT(*)::int AS total') && sql.includes(`FROM ${runtimeSchemaIdent}."orders"`)) {
                    return [{ total: 1 }]
                }
                if (sql.includes(`UPDATE ${runtimeSchemaIdent}."orders"`)) {
                    updateAttempted = true
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .query({ workspaceId })
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 4 })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Workspace object row limit reached',
                code: 'WORKSPACE_LIMIT_REACHED',
                details: { maxRows: 1, currentRows: 1, canCreate: false }
            })
            expect(limitLockAttempted).toBe(true)
            expect(updateAttempted).toBe(false)
            expect(dispatchLifecycleEventSpy).not.toHaveBeenCalled()
        })

        it('applies owner-or-shared access at runtime restore read and mutation boundaries', async () => {
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-222233334454'
            const sourceQueries: Array<{ sql: string; params?: unknown[] }> = []
            const mutationQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'memberPolicy',
                                title: { en: 'Member permissions' },
                                rules: [{ capability: 'records.edit', effect: 'allow', scope: 'workspace' }]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                ...buildOwnerOrSharedRuntimeConfig(),
                                systemFields: { lifecycleContract: { delete: { mode: 'soft' } } }
                            }
                        },
                        {
                            id: accessObjectId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    sourceQueries.push({ sql, params })
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4, _upl_created_by: 'owner-user-id' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."learning_resources"')) {
                    mutationQueries.push({ sql, params })
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(sourceQueries[0]?.sql).toContain('"_upl_created_by" = $2')
            expect(sourceQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(mutationQueries[0]?.sql).toContain('"_upl_created_by" = $3')
            expect(mutationQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(mutationQueries[0]?.params).toEqual([
                'test-user-id',
                runtimeRowId,
                'test-user-id',
                'LearningResources',
                'test-user-id',
                ['workspaceMember', 'user']
            ])
        })

        it('restores a soft-deleted runtime row into a validated target parent', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const targetProjectObjectId = '018f8a78-7b8f-7c1d-a111-222233334590'
            const targetProjectRowId = '018f8a78-7b8f-7c1d-a111-222233334591'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        },
                        {
                            id: targetProjectObjectId,
                            codename: 'projects',
                            table_name: 'projects',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === runtimeLinkedCollectionId) {
                    return [
                        {
                            id: 'project-id-component',
                            codename: {
                                _primary: 'en',
                                locales: { en: { content: 'ProjectId' } }
                            },
                            column_name: 'project_id',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: targetProjectObjectId,
                            target_object_kind: 'object',
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4, _app_deleted: true }]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."projects"')) {
                    return [{ id: targetProjectRowId }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 4,
                    restoreTarget: {
                        mode: 'target',
                        targetObjectCollectionId: targetProjectObjectId,
                        targetRecordId: targetProjectRowId,
                        parentFieldCodename: 'ProjectId'
                    }
                })
                .expect(200)

            expect(response.body).toEqual({ status: 'restored' })
            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."orders"')
            )
            expect(String(updateCall?.[0])).toContain('"project_id" = $4')
            expect(updateCall?.[1]).toEqual(['test-user-id', runtimeRowId, 4, targetProjectRowId])
        })

        it('does not allow restore to reassign a server-owned relationship', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const targetProjectObjectId = '018f8a78-7b8f-7c1d-a111-222233334590'
            const targetProjectRowId = '018f8a78-7b8f-7c1d-a111-222233334591'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        },
                        {
                            id: targetProjectObjectId,
                            codename: 'projects',
                            table_name: 'projects',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === runtimeLinkedCollectionId) {
                    return [
                        {
                            id: 'project-id-component',
                            codename: 'ProjectId',
                            column_name: 'project_id',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: targetProjectObjectId,
                            target_object_kind: 'object',
                            ui_config: { serverOwned: true }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) return []
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4, _app_deleted: true }]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."projects"')) {
                    return [{ id: targetProjectRowId }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    throw new Error('Restore must not reassign a server-owned relationship')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 4,
                    restoreTarget: {
                        mode: 'target',
                        targetObjectCollectionId: targetProjectObjectId,
                        targetRecordId: targetProjectRowId,
                        parentFieldCodename: 'ProjectId'
                    }
                })
                .expect(400)

            expect(response.body).toMatchObject({ code: 'RUNTIME_RESTORE_TARGET_FIELD_INVALID' })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some((call) =>
                    String(call[0]).includes('UPDATE "app_deadbeef"."orders"')
                )
            ).toBe(false)
        })

        it('fails closed when restoring to the original parent that is no longer editable', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const targetProjectObjectId = '018f8a78-7b8f-7c1d-a111-222233334590'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-222233334593'
            const targetProjectRowId = '018f8a78-7b8f-7c1d-a111-222233334591'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'memberPolicy',
                                title: { en: 'Member permissions' },
                                rules: [{ capability: 'records.edit', effect: 'allow', scope: 'workspace' }]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'Projects' || params?.[0] === targetProjectObjectId) {
                        return [
                            {
                                id: targetProjectObjectId,
                                codename: 'Projects',
                                table_name: 'projects',
                                config: buildOwnerOrSharedRuntimeConfig()
                            }
                        ]
                    }
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'Orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                },
                                runtimeRecordParentAccess: {
                                    mode: 'parentRecord',
                                    parentObjectCodename: 'Projects',
                                    parentFieldCodename: 'ProjectId'
                                }
                            }
                        },
                        {
                            id: targetProjectObjectId,
                            codename: 'Projects',
                            table_name: 'projects',
                            config: buildOwnerOrSharedRuntimeConfig()
                        },
                        {
                            id: accessObjectId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === runtimeLinkedCollectionId) {
                    return [
                        {
                            id: 'project-id-component',
                            codename: 'ProjectId',
                            column_name: 'project_id',
                            data_type: 'REF',
                            is_required: true,
                            validation_rules: {},
                            target_object_id: targetProjectObjectId,
                            target_object_kind: 'object',
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === accessObjectId) {
                    return runtimeAccessEntryComponents
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [
                        {
                            id: runtimeRowId,
                            project_id: targetProjectRowId,
                            _upl_locked: false,
                            _upl_version: 4,
                            _app_deleted: true
                        }
                    ]
                }
                if (sql.includes('SELECT id') && sql.includes('FROM "app_deadbeef"."projects"')) {
                    return []
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    throw new Error('Restore mutation should not run without an editable original parent')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 4,
                    restoreTarget: { mode: 'original' }
                })
                .expect(404)

            expect(response.body).toMatchObject({
                code: 'RUNTIME_RESTORE_ORIGINAL_PARENT_NOT_FOUND'
            })
        })

        it('rejects stale-version runtime restore before mutating the runtime table', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4, _app_deleted: true }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    throw new Error('Mutation should not run when expectedVersion is stale')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 3 })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Record version conflict',
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                expectedVersion: 3,
                actualVersion: 4
            })
            expect(dispatchLifecycleEventSpy).not.toHaveBeenCalled()
        })

        it('rejects runtime restore when version changes between read and mutation', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    lifecycleContract: {
                                        delete: { mode: 'soft' }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 4, _app_deleted: true }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/restore`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 4 })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Record version conflict',
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                expectedVersion: 4
            })
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'beforeUpdate', metadata: { action: 'restore' } })
                })
            )
            expect(dispatchLifecycleEventSpy).not.toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'afterUpdate', metadata: { action: 'restore' } })
                })
            )
        })

        it('omits platform delete predicates and updates when upl delete fields are disabled in object config', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'owner'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef'
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: {
                                systemFields: {
                                    fields: [
                                        { key: 'upl.archived', enabled: false },
                                        { key: 'upl.archived_at', enabled: false },
                                        { key: 'upl.archived_by', enabled: false },
                                        { key: 'upl.deleted', enabled: false },
                                        { key: 'upl.deleted_at', enabled: false },
                                        { key: 'upl.deleted_by', enabled: false }
                                    ],
                                    lifecycleContract: {
                                        delete: { mode: 'soft', trackAt: false, trackBy: false }
                                    }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."orders"')
            )

            expect(updateCall).toBeDefined()
            expect(String(updateCall?.[0])).toContain('_app_deleted = true')
            expect(String(updateCall?.[0])).not.toContain('_upl_deleted = true')
            expect(String(updateCall?.[0])).not.toContain('_upl_deleted = false')
        })
    })

    describe('Runtime parent-row permission contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334470'
        const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334471'
        const runtimeRowId = '018f8a78-7b8f-7c1d-a111-222233334472'
        const copiedRowId = '018f8a78-7b8f-7c1d-a111-222233334473'
        const reorderedRowIdA = '018f8a78-7b8f-7c1d-a111-222233334474'
        const reorderedRowIdB = '018f8a78-7b8f-7c1d-a111-222233334475'

        it('rejects duplicate runtime row reorder ids before resolving the target object', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/reorder`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    orderedRowIds: [reorderedRowIdA, reorderedRowIdA],
                    expectedVersionsByRowId: {
                        [reorderedRowIdA]: 2
                    }
                })
                .expect(400)

            expect(response.body).toMatchObject({
                error: 'Runtime row reorder received duplicate row IDs',
                code: 'RUNTIME_REORDER_DUPLICATE_ROWS'
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some((call) =>
                    String(call[0]).includes('FROM "app_deadbeef"._app_objects')
                )
            ).toBe(false)
        })

        it('rejects runtime row reorder version maps that do not match the ordered ids', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/reorder`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    orderedRowIds: [reorderedRowIdA, reorderedRowIdB],
                    expectedVersionsByRowId: {
                        [reorderedRowIdA]: 2,
                        [runtimeRowId]: 9
                    }
                })
                .expect(409)

            expect(response.body).toMatchObject({
                error: 'Runtime row reorder expected-version map must match ordered rows',
                code: 'RUNTIME_REORDER_VERSION_MAP_MISMATCH',
                details: {
                    missingVersionRows: [reorderedRowIdB],
                    extraVersionRows: [runtimeRowId]
                }
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some((call) =>
                    String(call[0]).includes('FROM "app_deadbeef"._app_objects')
                )
            ).toBe(false)
        })

        it('keeps application member role read-only for runtime content mutations', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            const app = buildApp(dataSource)

            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: { title: 'Member-created row' }
                })
                .expect(403)

            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(403)

            await request(app)
                .patch(`/applications/${runtimeApplicationId}/runtime/${runtimeRowId}`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    field: 'title',
                    value: 'Member edit'
                })
                .expect(403)

            await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(403)

            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('rejects inline PATCH before touching runtime tables when edit permissions are unavailable', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const originalEditPermission = ROLE_PERMISSIONS.editor.editContent

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            ROLE_PERMISSIONS.editor.editContent = false

            try {
                const app = buildApp(dataSource)
                const response = await request(app)
                    .patch(`/applications/${runtimeApplicationId}/runtime/${runtimeRowId}`)
                    .send({
                        objectCollectionId: runtimeLinkedCollectionId,
                        field: 'title',
                        value: 'Updated title'
                    })
                    .expect(403)

                expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
                expect(dataSource.manager.query).not.toHaveBeenCalled()
            } finally {
                ROLE_PERMISSIONS.editor.editContent = originalEditPermission
            }
        })

        it('allows editor role to create a parent runtime row because create is governed by create permissions', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {}
                })
                .expect(201)

            expect(response.body).toEqual({ id: runtimeRowId, status: 'created' })
        })

        it('generates UUID v7 sibling keys for generic TABLE creates and rejects client-authored keys', async () => {
            const blocksTableId = '018f8a78-7b8f-7c1d-a111-2222333344e1'
            const blockKeyId = '018f8a78-7b8f-7c1d-a111-2222333344e2'
            const blockTitleId = '018f8a78-7b8f-7c1d-a111-2222333344e3'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes("child.ui_config->'siblingRowSelect'->>'tableCodename'")) return []
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && sql.includes('parent_component_id = $1')) {
                    expect(params?.[0]).toBe(blocksTableId)
                    return [
                        {
                            id: blockKeyId,
                            codename: 'BlockKey',
                            column_name: 'block_key',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {},
                            ui_config: { generateUuidV7: true, siblingRowSelectKey: true }
                        },
                        {
                            id: blockTitleId,
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: blocksTableId,
                            codename: 'Blocks',
                            column_name: 'blocks',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) return [{ id: runtimeRowId }]
                if (sql.includes('INSERT INTO "app_deadbeef"."blocks"')) return []
                if (sql.includes('FROM "app_deadbeef"."orders"')) return [{ id: runtimeRowId }]
                return []
            })

            const app = buildApp(dataSource)
            const invalidResponse = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: { Blocks: [{ BlockKey: 'client-authored', Title: 'First block' }] }
                })
                .expect(400)
            expect(invalidResponse.body.error).toContain('Invalid generated sibling row key: Blocks.BlockKey')
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO "app_deadbeef"."orders"'),
                expect.any(Array)
            )

            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, data: { Blocks: [{ Title: 'First block' }] } })
                .expect(201)
            expect(response.body).toEqual({ id: runtimeRowId, status: 'created' })

            const childInsert = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('INSERT INTO "app_deadbeef"."blocks"')
            )
            expect(childInsert).toBeDefined()
            expect((childInsert?.[1] as unknown[]).some((value) => isUuidV7(value))).toBe(true)
        })

        it('requires a sibling block reference on generic TABLE bulk updates when blocks exist', async () => {
            const blocksTableId = '018f8a78-7b8f-7c1d-a111-2222333344e4'
            const questionsTableId = '018f8a78-7b8f-7c1d-a111-2222333344e5'
            const blockKeyId = '018f8a78-7b8f-7c1d-a111-2222333344e6'
            const questionBlockKeyId = '018f8a78-7b8f-7c1d-a111-2222333344e7'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && sql.includes('parent_component_id = $1')) {
                    if (params?.[0] === questionsTableId) {
                        return [
                            {
                                id: questionBlockKeyId,
                                codename: 'BlockKey',
                                column_name: 'block_key',
                                data_type: 'STRING',
                                is_required: false,
                                validation_rules: {},
                                ui_config: {
                                    siblingRowSelect: {
                                        tableCodename: 'Blocks',
                                        valueFieldCodename: 'BlockKey',
                                        labelFieldCodename: 'Title',
                                        requiredWithRows: true
                                    }
                                }
                            }
                        ]
                    }
                    if (params?.[0] === blocksTableId) {
                        return [
                            {
                                id: blockKeyId,
                                codename: 'BlockKey',
                                column_name: 'block_key',
                                data_type: 'STRING',
                                is_required: true,
                                validation_rules: {},
                                ui_config: { generateUuidV7: true, siblingRowSelectKey: true }
                            }
                        ]
                    }
                }
                if (
                    sql.includes('FROM "app_deadbeef"._app_components') &&
                    sql.includes('WHERE object_id = $1') &&
                    sql.includes("data_type = 'TABLE'")
                ) {
                    return [{ id: blocksTableId, column_name: 'blocks' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: blocksTableId,
                            codename: 'Blocks',
                            column_name: 'blocks',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: questionsTableId,
                            codename: 'Questions',
                            column_name: 'questions',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 1 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) return [{ id: runtimeRowId }]
                if (sql.includes('INSERT INTO "app_deadbeef"."questions"')) return []
                if (sql.includes('SELECT 1') && sql.includes('FROM "app_deadbeef"."blocks"')) return [{ '?column?': 1 }]
                return []
            })

            const response = await request(buildApp(dataSource))
                .patch(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, data: { Questions: [{ Question: 'Unassigned' }] } })
                .expect(400)

            expect(response.body).toEqual({ error: 'A sibling row selection is required while target rows exist' })
        })

        it('blocks generic TABLE bulk replacement of a sibling key referenced by active rows', async () => {
            const blocksTableId = '018f8a78-7b8f-7c1d-a111-2222333344e8'
            const blockKeyId = '018f8a78-7b8f-7c1d-a111-2222333344e9'
            const oldBlockKey = '019f2000-0000-7000-8000-000000000010'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && sql.includes('parent_component_id = $1')) {
                    expect(params?.[0]).toBe(blocksTableId)
                    return [
                        {
                            id: blockKeyId,
                            codename: 'BlockKey',
                            column_name: 'block_key',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {},
                            ui_config: { generateUuidV7: true, siblingRowSelectKey: true }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && sql.includes('JOIN "app_deadbeef"._app_components AS child')) {
                    return [{ table_name: 'questions', value_column: 'block_key' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: blocksTableId,
                            codename: 'Blocks',
                            column_name: 'blocks',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 1 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders"')) return [{ id: runtimeRowId }]
                if (sql.includes('FROM "app_deadbeef"."blocks"') && sql.includes('FOR UPDATE')) {
                    if (sql.includes('_app_deleted = true')) return []
                    return [{ id: 'active-block-row-id', block_key: oldBlockKey }]
                }
                if (sql.includes('FROM "app_deadbeef"."questions"')) return [{ id: 'active-question-row' }]
                return []
            })

            const response = await request(buildApp(dataSource))
                .patch(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, data: { Blocks: [{ Title: 'Replacement' }] } })
                .expect(409)

            expect(response.body).toEqual({
                code: 'RUNTIME_SIBLING_TARGET_IN_USE',
                error: 'Reassign or remove related rows before deleting this group'
            })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('DELETE FROM "app_deadbeef"."blocks"'),
                expect.any(Array)
            )
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO "app_deadbeef"."blocks"'),
                expect.any(Array)
            )
        })

        it('revalidates parent-derived edit access inside the create transaction', async () => {
            const courseObjectId = '018f8a78-7b8f-7c1d-a111-2222333345d1'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333345d2'
            const targetCourseId = '018f8a78-7b8f-7c1d-a111-2222333345d3'
            const { dataSource, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            let inTransaction = false

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.transaction as jest.Mock).mockImplementation(async (callback: (tx: typeof txExecutor) => Promise<unknown>) => {
                inTransaction = true
                try {
                    return await callback(txExecutor)
                } finally {
                    inTransaction = false
                }
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'Courses') {
                        return [
                            {
                                id: courseObjectId,
                                codename: 'Courses',
                                table_name: 'courses',
                                config: buildOwnerOrSharedRuntimeConfig()
                            }
                        ]
                    }
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'CourseItems',
                            table_name: 'course_items',
                            config: {
                                runtimeRecordParentAccess: {
                                    mode: 'parentRecord',
                                    parentObjectCodename: 'Courses',
                                    parentFieldCodename: 'CourseId'
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === runtimeLinkedCollectionId) {
                        return [
                            {
                                id: 'course-ref',
                                codename: 'CourseId',
                                column_name: 'course_id',
                                data_type: 'REF',
                                target_object_id: courseObjectId,
                                target_object_kind: 'object',
                                is_required: true,
                                validation_rules: {}
                            },
                            {
                                id: 'title',
                                codename: 'Title',
                                column_name: 'title',
                                data_type: 'STRING',
                                is_required: false,
                                validation_rules: {}
                            }
                        ]
                    }
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return []
                }
                if (sql.includes('FROM "app_deadbeef"."courses"')) {
                    return params?.[0] === targetCourseId && !inTransaction ? [{ id: targetCourseId }] : []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."course_items"')) {
                    throw new Error('Create must not insert when parent edit access disappears inside the transaction')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        CourseId: targetCourseId,
                        Title: 'Transactional access proof'
                    }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Parent record is not editable for CourseId' })
            // The parent record is unavailable in every transaction-scoped
            // revalidation. Transaction count is an implementation detail;
            // the response and absence of the insert prove the write failed closed.
            expect(dataSource.transaction).toHaveBeenCalled()
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some((call) =>
                    String(call[0]).includes('INSERT INTO "app_deadbeef"."course_items"')
                )
            ).toBe(false)
        })

        it('rejects metadata-configured access entry creation outside an active workspace', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: {
                                runtimeAccessEntry: {
                                    principalTypeFieldCodename: 'PrincipalType',
                                    principalIdFieldCodename: 'PrincipalId',
                                    supportedPrincipalTypes: ['workspaceMember', 'user']
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'principal-type',
                            codename: 'PrincipalType',
                            column_name: 'principal_type',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: null
                        },
                        {
                            id: 'principal-id',
                            codename: 'PrincipalId',
                            column_name: 'principal_id',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: null
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_access_entries"')) {
                    throw new Error('Access entry insert should not run without an active workspace')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        PrincipalType: 'workspaceMember',
                        PrincipalId: '018f8a78-7b8f-7c1d-a111-222233334499'
                    }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Access entries require an active workspace' })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO "app_deadbeef"."content_access_entries"'),
                expect.any(Array)
            )
        })

        it('rejects metadata-configured access entry copy outside an active workspace', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: {
                                runtimeAccessEntry: {
                                    principalTypeFieldCodename: 'PrincipalType',
                                    principalIdFieldCodename: 'PrincipalId',
                                    supportedPrincipalTypes: ['workspaceMember', 'user']
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'principal-type',
                            codename: 'PrincipalType',
                            column_name: 'principal_type',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: null
                        },
                        {
                            id: 'principal-id',
                            codename: 'PrincipalId',
                            column_name: 'principal_id',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: null
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."content_access_entries"')) {
                    return [
                        {
                            id: runtimeRowId,
                            principal_type: 'workspaceMember',
                            principal_id: '018f8a78-7b8f-7c1d-a111-222233334499',
                            _upl_locked: false,
                            _upl_version: 1
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_access_entries"')) {
                    throw new Error('Access entry copy insert should not run without an active workspace')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(400)

            expect(response.body).toEqual({ error: 'Access entries require an active workspace' })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO "app_deadbeef"."content_access_entries"'),
                expect.any(Array)
            )
        })

        it('rejects direct enrollment creation without create permissions before touching runtime metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        EnrolledAt: '2026-05-20T00:00:00.000Z',
                        DueDate: '2026-05-30T00:00:00.000Z',
                        TargetType: 'course',
                        TargetId: runtimeRowId
                    }
                })
                .expect(403)

            expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('rejects enrollment creation when DueDate is before EnrolledAt', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const enrollmentConfig = {
                runtimeValidations: {
                    dateOrder: [
                        {
                            startField: 'EnrolledAt',
                            endField: 'DueDate',
                            allowEqual: true
                        }
                    ]
                }
            }

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'Enrollments',
                            table_name: 'enrollments',
                            config: enrollmentConfig
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a1',
                            codename: 'EnrolledAt',
                            column_name: 'enrolled_at',
                            data_type: 'DATE',
                            is_required: true,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a2',
                            codename: 'DueDate',
                            column_name: 'due_date',
                            data_type: 'DATE',
                            is_required: false,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."enrollments"')) {
                    throw new Error('Enrollment insert should not run after date validation failure')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        EnrolledAt: '2026-05-20T00:00:00.000Z',
                        DueDate: '2026-05-19T23:59:59.000Z'
                    }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid date order: DueDate must be on or after EnrolledAt' })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO "app_deadbeef"."enrollments"'),
                expect.any(Array)
            )
        })

        it('rejects enrollment creation when a conditional due-date field is missing', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const enrollmentConfig = {
                runtimeValidations: {
                    requiredWhen: [
                        {
                            field: 'DueDate',
                            when: { field: 'DueDateMode', equals: 'ByDate' }
                        }
                    ]
                }
            }

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'Enrollments',
                            table_name: 'enrollments',
                            config: enrollmentConfig
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a3',
                            codename: 'DueDateMode',
                            column_name: 'due_date_mode',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a4',
                            codename: 'DueDate',
                            column_name: 'due_date',
                            data_type: 'DATE',
                            is_required: false,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."enrollments"')) {
                    throw new Error('Enrollment insert should not run after requiredWhen validation failure')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        DueDateMode: 'ByDate'
                    }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Required field missing: DueDate is required when DueDateMode matches' })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO "app_deadbeef"."enrollments"'),
                expect.any(Array)
            )
        })

        it('derives enrollment due dates from metadata-defined period rules before insert', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const enrollmentConfig = {
                runtimeValidations: {
                    requiredWhen: [
                        {
                            field: 'DuePeriodDays',
                            when: { field: 'DueDateMode', equals: 'ForPeriod' }
                        }
                    ],
                    dateOrder: [
                        {
                            startField: 'EnrolledAt',
                            endField: 'DueDate',
                            allowEqual: true
                        }
                    ]
                },
                runtimeDerivations: {
                    dateOffset: [
                        {
                            targetField: 'DueDate',
                            startField: 'EnrolledAt',
                            offsetDaysField: 'DuePeriodDays',
                            when: { field: 'DueDateMode', equals: 'ForPeriod' },
                            clearWhen: { field: 'DueDateMode', equals: 'NoDueDate' }
                        }
                    ]
                }
            }

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'Enrollments',
                            table_name: 'enrollments',
                            config: enrollmentConfig
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344b1',
                            codename: 'EnrolledAt',
                            column_name: 'enrolled_at',
                            data_type: 'DATE',
                            is_required: true,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344b2',
                            codename: 'DueDateMode',
                            column_name: 'due_date_mode',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344b3',
                            codename: 'DuePeriodDays',
                            column_name: 'due_period_days',
                            data_type: 'NUMBER',
                            is_required: false,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344b4',
                            codename: 'DueDate',
                            column_name: 'due_date',
                            data_type: 'DATE',
                            is_required: false,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."enrollments"')) {
                    return [{ id: runtimeRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        EnrolledAt: '2026-03-28',
                        DueDateMode: 'ForPeriod',
                        DuePeriodDays: 2
                    }
                })
                .expect(201)

            const insertCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('INSERT INTO "app_deadbeef"."enrollments"')
            )
            expect(insertCall?.[1]).toEqual(expect.arrayContaining(['2026-03-30']))
        })

        it('rejects enrollment due-date updates that would move DueDate before EnrolledAt', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const enrollmentConfig = {
                runtimeValidations: {
                    dateOrder: [
                        {
                            startField: 'EnrolledAt',
                            endField: 'DueDate',
                            allowEqual: true
                        }
                    ]
                }
            }

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'Enrollments',
                            table_name: 'enrollments',
                            config: enrollmentConfig
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a1',
                            codename: 'EnrolledAt',
                            column_name: 'enrolled_at',
                            data_type: 'DATE',
                            is_required: true,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333344a2',
                            codename: 'DueDate',
                            column_name: 'due_date',
                            data_type: 'DATE',
                            is_required: false,
                            validation_rules: null,
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: null
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."enrollments"')) {
                    return [
                        {
                            id: runtimeRowId,
                            enrolled_at: '2026-05-20T00:00:00.000Z',
                            due_date: '2026-05-30T00:00:00.000Z'
                        }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."enrollments"')) {
                    throw new Error('Enrollment update should not run after date validation failure')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .patch(`/applications/${runtimeApplicationId}/runtime/${runtimeRowId}`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    field: 'due_date',
                    value: '2026-05-19T23:59:59.000Z'
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid date order: DueDate must be on or after EnrolledAt' })
            expect(dataSource.manager.query).not.toHaveBeenCalledWith(
                expect.stringContaining('UPDATE "app_deadbeef"."enrollments"'),
                expect.any(Array)
            )
        })

        it('rejects metadata runtime record picker references to unsupported target objects', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-222233334476'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'CourseItems',
                            table_name: 'course_items',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334477',
                            codename: 'TargetObjectCodename',
                            column_name: 'target_object_codename',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: { maxLength: 128 },
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334478',
                            codename: 'TargetRecordId',
                            column_name: 'target_record_id',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: { maxLength: 128 },
                            ui_config: {
                                widget: 'runtimeRecordPicker',
                                runtimeRecordPicker: {
                                    targetObjectCodenameField: 'TargetObjectCodename',
                                    allowedObjectCodenames: ['LearningResources']
                                }
                            }
                        }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        TargetObjectCodename: 'ContentProjects',
                        TargetRecordId: targetRecordId
                    }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Unsupported target object for TargetRecordId' })
            expect((dataSource.manager.query as jest.Mock).mock.calls.some((call) => String(call[0]).includes('INSERT INTO'))).toBe(false)
        })

        it('rejects metadata runtime record picker references to missing target rows', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const targetRecordId = '018f8a78-7b8f-7c1d-a111-222233334479'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'LearningResources') {
                        return [
                            {
                                id: '018f8a78-7b8f-7c1d-a111-22223333447a',
                                kind: 'object',
                                codename: 'LearningResources',
                                table_name: 'learning_resources',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'CourseItems',
                            table_name: 'course_items',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-22223333447b',
                            codename: 'TargetObjectCodename',
                            column_name: 'target_object_codename',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: { maxLength: 128 },
                            ui_config: null
                        },
                        {
                            id: '018f8a78-7b8f-7c1d-a111-22223333447c',
                            codename: 'TargetRecordId',
                            column_name: 'target_record_id',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: { maxLength: 128 },
                            ui_config: {
                                widget: 'runtimeRecordPicker',
                                runtimeRecordPicker: {
                                    targetObjectCodenameField: 'TargetObjectCodename',
                                    allowedObjectCodenames: ['LearningResources']
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: {
                        TargetObjectCodename: 'LearningResources',
                        TargetRecordId: targetRecordId
                    }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Target record not found for TargetRecordId' })
            expect((dataSource.manager.query as jest.Mock).mock.calls.some((call) => String(call[0]).includes('INSERT INTO'))).toBe(false)
        })

        it('applies owner-or-shared access before copying a runtime row by id', async () => {
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-22223333447b'
            const sourceQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false,
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'memberPolicy',
                                title: { en: 'Member permissions' },
                                rules: [{ capability: 'records.create', effect: 'allow', scope: 'workspace' }]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: buildOwnerOrSharedRuntimeConfig()
                        },
                        {
                            id: accessObjectId,
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return [{ id: 'title', codename: 'Title', column_name: 'title', data_type: 'STRING' }]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."learning_resources"')) {
                    sourceQueries.push({ sql, params })
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(404)

            expect(response.body).toEqual({ error: 'Row not found' })
            expect(sourceQueries).toHaveLength(1)
            expect(sourceQueries[0]?.sql).toContain('"_upl_created_by" = $2')
            expect(sourceQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."learning_resources".id::text')
            expect(sourceQueries[0]?.params).toEqual([
                runtimeRowId,
                'test-user-id',
                'LearningResources',
                'test-user-id',
                ['workspaceMember', 'user']
            ])
        })

        it('rejects copy overrides that move child rows under a parent without edit access', async () => {
            const courseObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d1'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333344d2'
            const sourceCourseId = '018f8a78-7b8f-7c1d-a111-2222333344d3'
            const targetCourseId = '018f8a78-7b8f-7c1d-a111-2222333344d4'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'Courses') {
                        return [
                            {
                                id: courseObjectId,
                                codename: 'Courses',
                                table_name: 'courses',
                                config: buildOwnerOrSharedRuntimeConfig()
                            }
                        ]
                    }
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'CourseItems',
                            table_name: 'course_items',
                            config: {
                                runtimeRecordParentAccess: {
                                    mode: 'parentRecord',
                                    parentObjectCodename: 'Courses',
                                    parentFieldCodename: 'CourseId'
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === runtimeLinkedCollectionId) {
                        return [
                            {
                                id: 'course-ref',
                                codename: 'CourseId',
                                column_name: 'course_id',
                                data_type: 'REF',
                                target_object_id: courseObjectId,
                                target_object_kind: 'object',
                                is_required: true,
                                validation_rules: {}
                            },
                            {
                                id: 'title',
                                codename: 'Title',
                                column_name: 'title',
                                data_type: 'STRING',
                                is_required: false,
                                validation_rules: {}
                            }
                        ]
                    }
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."course_items"')) {
                    return [{ id: runtimeRowId, course_id: sourceCourseId, title: 'Original item', _upl_locked: false, _upl_version: 1 }]
                }
                if (sql.includes('FROM "app_deadbeef"."courses"')) {
                    return params?.[0] === sourceCourseId ? [{ id: sourceCourseId }] : []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."course_items"')) {
                    throw new Error('Copy must not insert a child row under an unauthorized parent')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: { CourseId: targetCourseId }
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Parent record is not editable for CourseId' })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some((call) =>
                    String(call[0]).includes('INSERT INTO "app_deadbeef"."course_items"')
                )
            ).toBe(false)
        })

        it('allows editor role to copy a parent runtime row because copy is governed by create permissions', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (Array.isArray(params) && params[0] === runtimeRowId) {
                        return [{ id: runtimeRowId, title: 'Source row', _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: copiedRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(201)

            expect(response.body).toEqual({
                id: copiedRowId,
                status: 'created',
                copyOptions: { copyChildTables: true },
                hasRequiredChildTables: false
            })
        })

        it('copies TABLE child rows with declared child data type and validation metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const tableComponentId = '018f8a78-7b8f-7c1d-a111-222233334476'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('SELECT ui_config FROM "app_deadbeef"._app_components') && params?.[0] === tableComponentId) {
                    return [{ ui_config: {} }, { ui_config: {} }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === tableComponentId) {
                    expect(sql).toContain('data_type')
                    expect(sql).toContain('validation_rules')
                    return [
                        {
                            codename: 'Body',
                            column_name: 'body',
                            data_type: 'STRING',
                            validation_rules: { localized: true, versioned: true }
                        },
                        {
                            codename: 'Payload',
                            column_name: 'payload',
                            data_type: 'JSON',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: tableComponentId,
                            codename: 'ContentItems',
                            column_name: 'content_items',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (Array.isArray(params) && params[0] === runtimeRowId) {
                        return [{ id: runtimeRowId, title: 'Source row', _upl_locked: false }]
                    }
                    if (Array.isArray(params) && params[0] === copiedRowId) {
                        return [{ id: copiedRowId, title: 'Source row', _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: copiedRowId }]
                }
                if (sql.includes('FROM "app_deadbeef"."content_items"')) {
                    return [
                        {
                            body: { _primary: 'en', locales: { en: { content: 'Intro', version: 1, isActive: true } } },
                            payload: { duration: 5 },
                            _tp_sort_order: 0
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."content_items"')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(201)

            const childInsertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."content_items"')
            )

            expect(childInsertCall).toBeDefined()
            expect(childInsertCall?.[1]).toEqual([
                copiedRowId,
                0,
                'test-user-id',
                JSON.stringify({ _primary: 'en', locales: { en: { content: 'Intro', version: 1, isActive: true } } }),
                JSON.stringify({ duration: 5 })
            ])
        })

        it('returns a stable format error when copying a parent row with a malformed persisted child colour', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const tableComponentId = '018f8a78-7b8f-7c1d-a111-222233334476'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === tableComponentId) {
                    return [
                        {
                            codename: 'CellFillColor',
                            column_name: 'cell_fill_color',
                            data_type: 'STRING',
                            validation_rules: { format: 'hexColor' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: tableComponentId,
                            codename: 'InterpretationMatrix',
                            column_name: 'interpretation_matrix',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (params?.[0] === runtimeRowId) return [{ id: runtimeRowId, _upl_locked: false }]
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) return [{ id: copiedRowId }]
                if (sql.includes('FROM "app_deadbeef"."interpretation_matrix"')) {
                    return [{ cell_fill_color: 'rgb(1,2,3)', _tp_sort_order: 0 }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."interpretation_matrix"')) {
                    throw new Error('Malformed persisted colours must not be inserted')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid field format', code: 'INVALID_FIELD_FORMAT' })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) =>
                    String(sql).includes('INSERT INTO "app_deadbeef"."interpretation_matrix"')
                )
            ).toBe(false)
        })

        it('dispatches beforeCopy in the copy savepoint and afterCopy in the request-scoped transaction', async () => {
            const { dataSource, applicationRepo, applicationUserRepo, txExecutor } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (Array.isArray(params) && params[0] === runtimeRowId) {
                        return [{ id: runtimeRowId, title: 'Source row', _upl_locked: false }]
                    }
                    if (Array.isArray(params) && params[0] === copiedRowId) {
                        return [{ id: copiedRowId, title: 'Source row (copy)', _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: copiedRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(201)

            expect(response.body).toEqual({
                id: copiedRowId,
                status: 'created',
                copyOptions: { copyChildTables: true },
                hasRequiredChildTables: false
            })
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledTimes(2)
            expect(dispatchLifecycleEventSpy).toHaveBeenNthCalledWith(
                1,
                expect.objectContaining({
                    executor: txExecutor,
                    payload: expect.objectContaining({
                        eventName: 'beforeCopy',
                        previousRow: expect.objectContaining({ id: runtimeRowId }),
                        metadata: { copyChildTables: true }
                    })
                })
            )
            expect(dispatchLifecycleEventSpy).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({
                    executor: txExecutor,
                    payload: expect.objectContaining({
                        eventName: 'afterCopy',
                        previousRow: expect.objectContaining({ id: runtimeRowId }),
                        row: expect.objectContaining({ id: copiedRowId }),
                        metadata: { copyChildTables: true }
                    })
                })
            )
            // The route transaction is request-scoped; the copy savepoint is
            // nested inside it so graph checks and writes share the same RLS context.
            expect(dataSource.transaction).toHaveBeenCalled()
            expect(txExecutor.transaction).toHaveBeenCalledTimes(2)
        })

        it('copies through the runtime copy endpoint with optimistic version and data overrides', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, _params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (Array.isArray(_params) && _params[0] === runtimeRowId) {
                        return [{ id: runtimeRowId, title: 'Source row', _upl_version: 5, _upl_locked: false }]
                    }
                    if (Array.isArray(_params) && _params[0] === copiedRowId) {
                        return [{ id: copiedRowId, title: 'Copied row', _upl_version: 1, _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: copiedRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 5,
                    data: { Title: 'Copied row' }
                })
                .expect(201)

            expect(response.body).toMatchObject({
                id: copiedRowId,
                status: 'created'
            })
            const insertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."orders"')
            )
            expect(insertCall?.[1]).toEqual(['Copied row', 'test-user-id'])
        })

        it('takes the record-rule advisory lock before locking the copy source row', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: { unique: true }
                        }
                    ]
                }
                if (sql.includes('SELECT COUNT(*)::text AS count') && sql.includes('"app_deadbeef"."orders"')) {
                    return [{ count: '1' }]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (Array.isArray(params) && params[0] === runtimeRowId) {
                        return [{ id: runtimeRowId, title: 'Source row', _upl_version: 1, _upl_locked: false }]
                    }
                    if (Array.isArray(params) && params[0] === copiedRowId) {
                        return [{ id: copiedRowId, title: 'Copied row', _upl_version: 1, _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: copiedRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(201)

            const statements = (dataSource.manager.query as jest.Mock).mock.calls.map(([sql]) => String(sql))
            const lockIndex = statements.findIndex((sql) => sql.includes('pg_advisory_xact_lock'))
            const forUpdateIndex = statements.findIndex((sql) => sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE'))
            expect(lockIndex).toBeGreaterThanOrEqual(0)
            expect(forUpdateIndex).toBeGreaterThanOrEqual(0)
            expect(lockIndex).toBeLessThan(forUpdateIndex)
        })

        it('rejects stale-version runtime copy before mutating the runtime table', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, _params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, title: 'Source row', _upl_version: 5, _upl_locked: false }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    throw new Error('Copy insert should not run when expectedVersion is stale')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    expectedVersion: 4,
                    data: { Title: 'Copied row' }
                })
                .expect(409)

            expect(response.body).toEqual({
                error: 'Record version conflict',
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                expectedVersion: 4,
                actualVersion: 5
            })
        })

        it.each(['changed', 'unavailable'] as const)(
            'resolves the copy template under the graph lock and fails closed when it is %s',
            async (layoutState) => {
                const { dataSource, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
                const transactionOrder: string[] = []
                const layoutReadExecutors: unknown[] = []
                let graphLockKey: unknown

                applicationUserRepo.findOne.mockResolvedValue({
                    userId: 'test-user-id',
                    applicationId: runtimeApplicationId,
                    role: 'editor'
                })
                applicationRepo.findOne.mockResolvedValue({
                    id: runtimeApplicationId,
                    schemaName: 'app_deadbeef',
                    workspacesEnabled: false
                })
                mockFindEffectiveLayoutApplication.mockImplementation(async (_executor: unknown, requestedApplicationId: string) => {
                    transactionOrder.push('layout-read')
                    return {
                        id: requestedApplicationId,
                        name: {},
                        description: null,
                        settings: null,
                        isPublic: false,
                        workspacesEnabled: false,
                        schemaName: 'app_deadbeef',
                        schemaStatus: 'ready',
                        schemaSyncedAt: null,
                        schemaError: null,
                        version: 1,
                        createdAt: new Date(0),
                        updatedAt: new Date(0),
                        updatedBy: null,
                        schemaSnapshot: null,
                        appStructureVersion: null,
                        lastSyncedPublicationVersionId: null,
                        installedReleaseMetadata: null
                    }
                })
                let candidateReadCount = 0
                mockListEffectiveLayoutCandidates.mockImplementation(async (executor: unknown) => {
                    layoutReadExecutors.push(executor)
                    candidateReadCount += 1
                    if (layoutState === 'unavailable') return []
                    return [buildEffectiveLayoutCandidate(candidateReadCount === 1 ? {} : { template_key: 'marketing-page', version: 2 })]
                })
                ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                    if (sql.includes('pg_advisory_xact_lock')) {
                        transactionOrder.push('graph-lock')
                        graphLockKey = params?.[0]
                        return []
                    }
                    if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                        return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                    }
                    if (sql.includes('FROM "app_deadbeef"._app_components')) {
                        return [
                            {
                                id: 'attr-title',
                                codename: 'Title',
                                column_name: 'title',
                                data_type: 'STRING',
                                is_required: true,
                                validation_rules: {}
                            }
                        ]
                    }
                    if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                        throw new Error('Copy insert must not run when the source layout is unavailable or changes')
                    }
                    return []
                })

                const response = await request(buildApp(dataSource))
                    .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                    .send({
                        objectCollectionId: runtimeLinkedCollectionId,
                        expectedVersion: 5,
                        data: { Title: 'Copied row' }
                    })
                    .expect(409)

                expect(response.body).toEqual({
                    error: 'Runtime layout could not be resolved',
                    code: layoutState === 'changed' ? 'LAYOUT_CONFLICT' : 'LAYOUT_DEFAULT_INVALID'
                })
                expect(transactionOrder.indexOf('graph-lock')).toBeGreaterThanOrEqual(0)
                expect(transactionOrder.indexOf('graph-lock')).toBeLessThan(transactionOrder.indexOf('layout-read'))
                expect(graphLockKey).toBe('app_deadbeef:application-layout-mutations')
                expect(layoutReadExecutors.length).toBeGreaterThan(0)
                expect(layoutReadExecutors.every((executor) => executor === txExecutor)).toBe(true)
                expect(
                    (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) =>
                        String(sql).includes('INSERT INTO "app_deadbeef"."orders"')
                    )
                ).toBe(false)
            }
        )

        it('rejects TABLE overrides during runtime copy instead of silently discarding user input', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'attr-lines',
                            codename: 'Lines',
                            column_name: 'lines',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRowId, title: 'Source row', _upl_locked: false }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    throw new Error('Copy insert should not run when TABLE override is provided')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: { Lines: [{ Title: 'Mutated line' }] }
                })
                .expect(400)

            expect(response.body).toEqual({
                error: 'TABLE overrides are not supported during copy: Lines'
            })
        })

        it('ignores empty TABLE form echoes during runtime copy while preserving copyChildTables semantics', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, _params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'attr-lines',
                            codename: 'Lines',
                            column_name: 'lines',
                            data_type: 'TABLE',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    if (Array.isArray(_params) && _params[0] === runtimeRowId) {
                        return [{ id: runtimeRowId, title: 'Source row', _upl_version: 3, _upl_locked: false }]
                    }
                    if (Array.isArray(_params) && _params[0] === copiedRowId) {
                        return [{ id: copiedRowId, title: 'Copied row', _upl_version: 1, _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."orders"')) {
                    return [{ id: copiedRowId }]
                }
                if (sql.includes('"app_deadbeef"."lines"')) {
                    throw new Error('Child table copy should follow copyChildTables=false')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/copy`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    copyChildTables: false,
                    data: { Title: 'Copied row', Lines: [] }
                })
                .expect(201)

            expect(response.body).toMatchObject({
                id: copiedRowId,
                status: 'created',
                copyOptions: { copyChildTables: false },
                hasRequiredChildTables: false
            })
            const insertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."orders"')
            )
            expect(insertCall?.[1]).toEqual(['Copied row', 'test-user-id'])
        })

        it('copies metadata-configured course outline relations without copying enrollments or progress rows', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const sourceCourseId = runtimeRowId
            const copiedCourseId = copiedRowId
            const sourceSectionId = '018f8a78-7b8f-7c1d-a111-222233334481'
            const copiedSectionId = '018f8a78-7b8f-7c1d-a111-222233334482'
            const sourceItemId = '018f8a78-7b8f-7c1d-a111-222233334483'
            const copiedItemId = '018f8a78-7b8f-7c1d-a111-222233334484'
            const targetResourceId = '018f8a78-7b8f-7c1d-a111-222233334485'

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'CourseSections') {
                        return [
                            {
                                id: 'course-sections-object-id',
                                codename: 'CourseSections',
                                kind: 'object',
                                table_name: 'course_sections',
                                config: null
                            }
                        ]
                    }
                    if (params?.[0] === 'CourseItems') {
                        return [
                            {
                                id: 'course-items-object-id',
                                codename: 'CourseItems',
                                kind: 'object',
                                table_name: 'course_items',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'Courses',
                            kind: 'object',
                            table_name: 'courses',
                            config: {
                                runtimeCopy: {
                                    relations: [
                                        {
                                            objectCodename: 'CourseSections',
                                            parentFieldCodename: 'CourseId',
                                            orderFieldCodename: 'SortOrder'
                                        },
                                        {
                                            objectCodename: 'CourseItems',
                                            parentFieldCodename: 'CourseId',
                                            orderFieldCodename: 'SortOrder',
                                            refRemaps: [
                                                {
                                                    fieldCodename: 'SectionId',
                                                    sourceObjectCodename: 'CourseSections'
                                                }
                                            ]
                                        }
                                    ]
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === runtimeLinkedCollectionId) {
                    return [
                        {
                            id: 'course-title-attr',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'course-sections-object-id') {
                    return [
                        {
                            id: 'section-course-attr',
                            codename: 'CourseId',
                            column_name: 'course_id',
                            data_type: 'REF',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'section-title-attr',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'section-order-attr',
                            codename: 'SortOrder',
                            column_name: 'sort_order',
                            data_type: 'NUMBER',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components') && params?.[0] === 'course-items-object-id') {
                    return [
                        {
                            id: 'item-course-attr',
                            codename: 'CourseId',
                            column_name: 'course_id',
                            data_type: 'REF',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'item-section-attr',
                            codename: 'SectionId',
                            column_name: 'section_id',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'item-title-attr',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'item-target-object-attr',
                            codename: 'TargetObjectCodename',
                            column_name: 'target_object_codename',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'item-target-record-attr',
                            codename: 'TargetRecordId',
                            column_name: 'target_record_id',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'item-order-attr',
                            codename: 'SortOrder',
                            column_name: 'sort_order',
                            data_type: 'NUMBER',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."courses"')) {
                    if (params?.[0] === sourceCourseId) {
                        return [{ id: sourceCourseId, title: 'Safety course', _upl_locked: false }]
                    }
                    if (params?.[0] === copiedCourseId) {
                        return [{ id: copiedCourseId, title: 'Safety course', _upl_locked: false }]
                    }
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."courses"')) {
                    return [{ id: copiedCourseId }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_sections"')) {
                    return [{ id: sourceSectionId, course_id: sourceCourseId, title: 'Introduction', sort_order: 1 }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."course_sections"')) {
                    return [{ id: copiedSectionId }]
                }
                if (sql.includes('FROM "app_deadbeef"."course_items"')) {
                    return [
                        {
                            id: sourceItemId,
                            course_id: sourceCourseId,
                            section_id: sourceSectionId,
                            title: 'Start here',
                            target_object_codename: 'LearningResources',
                            target_record_id: targetResourceId,
                            sort_order: 1
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."course_items"')) {
                    return [{ id: copiedItemId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${sourceCourseId}/copy`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, copyChildTables: false })
                .expect(201)

            expect(response.body).toEqual({
                id: copiedCourseId,
                status: 'created',
                copyOptions: { copyChildTables: false },
                hasRequiredChildTables: false
            })
            const sectionInsertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."course_sections"')
            )
            expect(sectionInsertCall?.[1]).toEqual([copiedCourseId, 'Introduction', 1, 'test-user-id'])

            const itemInsertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."course_items"')
            )
            expect(itemInsertCall?.[1]).toEqual([
                copiedCourseId,
                copiedSectionId,
                'Start here',
                'LearningResources',
                targetResourceId,
                1,
                'test-user-id'
            ])
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some((call) =>
                    /"app_deadbeef"\."(enrollments|content_progress|progress_ledger)"/.test(String(call[0]))
                )
            ).toBe(false)
        })

        it('allows editor role to persist runtime row reorder when the object enables it', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            enableCanonicalRowReorderingLayout()
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('information_schema.tables')) {
                    return [{ exists: true }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders'
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_layouts')) {
                    return [
                        {
                            id: 'layout-orders',
                            config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-sort-order',
                            codename: {
                                _primary: 'en',
                                locales: {
                                    en: { content: 'SortOrder' }
                                }
                            },
                            column_name: 'cmp_sort_order',
                            data_type: 'NUMBER',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 2 }]
                }
                if (sql.includes('target.id = ANY($1::uuid[])')) {
                    return [
                        { id: reorderedRowIdA, _upl_version: 2, _upl_locked: false },
                        { id: reorderedRowIdB, _upl_version: 3, _upl_locked: false }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders" AS target')) {
                    return [{ id: reorderedRowIdA }, { id: reorderedRowIdB }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/reorder`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    orderedRowIds: [reorderedRowIdA, reorderedRowIdB],
                    expectedVersionsByRowId: {
                        [reorderedRowIdA]: 2,
                        [reorderedRowIdB]: 3
                    }
                })
                .expect(200)

            expect(response.body).toEqual({ status: 'reordered' })
            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('UPDATE "app_deadbeef"."orders" AS target')
            )
            expect(String(updateCall?.[0])).toContain('COALESCE(target._upl_locked, false) = false')
        })

        it('reorders only rows linked to an authorized parent record in an enabled relation panel', async () => {
            const parentObjectId = '018f8a78-7b8f-7c1d-a111-222233334476'
            const parentRecordId = '018f8a78-7b8f-7c1d-a111-222233334477'
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            enableCanonicalRelationReorderingLayout()
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('information_schema.tables')) return [{ exists: true }]
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'CourseItems',
                            kind: 'object',
                            table_name: 'course_items',
                            config: null
                        },
                        {
                            id: parentObjectId,
                            codename: 'Courses',
                            kind: 'object',
                            table_name: 'courses',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === runtimeLinkedCollectionId) {
                        return [
                            {
                                id: 'course-items-parent-field',
                                codename: 'CourseId',
                                column_name: 'course_id',
                                data_type: 'REF',
                                ui_config: { serverOwned: true },
                                is_required: true,
                                target_object_id: parentObjectId,
                                target_object_kind: 'object'
                            },
                            {
                                id: 'course-items-sort-field',
                                codename: 'SortOrder',
                                column_name: 'sort_order',
                                data_type: 'NUMBER',
                                ui_config: { serverOwned: true },
                                is_required: true
                            }
                        ]
                    }
                    return [
                        {
                            id: 'courses-title-field',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: true
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."courses" AS record')) {
                    return [{ record_id: parentRecordId, field_0: 'Course', field_1: 0 }]
                }
                if (sql.includes('FROM "app_deadbeef"."courses" AS parentRecord')) {
                    return [{ id: parentRecordId, _upl_locked: false }]
                }
                if (sql.includes('COUNT(*)::int AS total')) return [{ total: 2 }]
                if (sql.includes('FROM "app_deadbeef"."course_items" AS target') && sql.includes('FOR UPDATE')) {
                    return [
                        { id: reorderedRowIdA, _upl_version: 2, _upl_locked: false },
                        { id: reorderedRowIdB, _upl_version: 3, _upl_locked: false }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."course_items" AS target')) {
                    return [{ id: reorderedRowIdA }, { id: reorderedRowIdB }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/reorder`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    orderedRowIds: [reorderedRowIdA, reorderedRowIdB],
                    expectedVersionsByRowId: {
                        [reorderedRowIdA]: 2,
                        [reorderedRowIdB]: 3
                    },
                    parentScope: {
                        fieldCodename: 'CourseId',
                        parentRecordId,
                        layoutTarget: { targetKind: 'object', entityTypeId: runtimeLinkedCollectionId }
                    }
                })

            if (response.status !== 200) throw new Error(`Scoped reorder failed: ${JSON.stringify(response.body)}`)

            expect(response.body).toEqual({ status: 'reordered' })
            const parentLockQuery = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('FROM "app_deadbeef"."courses" AS parentRecord')
            )
            expect(String(parentLockQuery?.[0])).toContain('AND TRUE')
            expect(String(parentLockQuery?.[0])).toContain('FOR UPDATE OF parentRecord')
            expect(parentLockQuery?.[1]).toEqual([parentRecordId])

            const scopedCountQueries = (dataSource.manager.query as jest.Mock).mock.calls.filter(
                ([sql]) => String(sql).includes('COUNT(*)::int AS total') && String(sql).includes('target."course_id"')
            )
            expect(scopedCountQueries.length).toBeGreaterThanOrEqual(2)
            expect(scopedCountQueries.every(([, params]) => (params as unknown[]).includes(parentRecordId))).toBe(true)
            expect(scopedCountQueries.every(([sql]) => !String(sql).includes('AND null'))).toBe(true)

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes('UPDATE "app_deadbeef"."course_items" AS target')
            )
            expect(String(updateCall?.[0])).toContain('target."course_id"')
            expect(updateCall?.[1]).toContain(parentRecordId)
        })

        it('rejects persisted runtime row reorder when any selected row is locked', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            let matchedRowsQuery = ''
            let updateAttempted = false

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            enableCanonicalRowReorderingLayout()
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('information_schema.tables')) {
                    return [{ exists: true }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders'
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_layouts')) {
                    return [
                        {
                            id: 'layout-orders',
                            config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-sort-order',
                            codename: {
                                _primary: 'en',
                                locales: {
                                    en: { content: 'SortOrder' }
                                }
                            },
                            column_name: 'cmp_sort_order',
                            data_type: 'NUMBER',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 2 }]
                }
                if (sql.includes('target.id = ANY($1::uuid[])')) {
                    matchedRowsQuery = sql
                    return [
                        { id: reorderedRowIdA, _upl_version: 2, _upl_locked: true },
                        { id: reorderedRowIdB, _upl_version: 3, _upl_locked: false }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders" AS target')) {
                    updateAttempted = true
                    return [{ id: reorderedRowIdA }, { id: reorderedRowIdB }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/reorder`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    orderedRowIds: [reorderedRowIdA, reorderedRowIdB],
                    expectedVersionsByRowId: {
                        [reorderedRowIdA]: 2,
                        [reorderedRowIdB]: 3
                    }
                })
                .expect(423)

            expect(response.body).toMatchObject({ error: 'Record is locked' })
            expect(matchedRowsQuery).toContain('_upl_locked')
            expect(updateAttempted).toBe(false)
        })

        it('rejects stale runtime row reorder before persisting sort order', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'editor'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
            enableCanonicalRowReorderingLayout()
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('information_schema.tables')) {
                    return [{ exists: true }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders'
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_layouts')) {
                    return [
                        {
                            id: 'layout-orders',
                            config: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'attr-sort-order',
                            codename: {
                                _primary: 'en',
                                locales: {
                                    en: { content: 'SortOrder' }
                                }
                            },
                            column_name: 'cmp_sort_order',
                            data_type: 'NUMBER',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 2 }]
                }
                if (sql.includes('target.id = ANY($1::uuid[])')) {
                    return [
                        { id: reorderedRowIdA, _upl_version: 9 },
                        { id: reorderedRowIdB, _upl_version: 3 }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."orders" AS target')) {
                    throw new Error('Reorder update should not run when expectedVersion is stale')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/reorder`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    orderedRowIds: [reorderedRowIdA, reorderedRowIdB],
                    expectedVersionsByRowId: {
                        [reorderedRowIdA]: 2,
                        [reorderedRowIdB]: 3
                    }
                })
                .expect(409)

            expect(response.body).toMatchObject({
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                expectedVersion: 2,
                actualVersion: 9
            })
        })
    })

    describe('Runtime record command contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334570'
        const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334571'
        const runtimeRowId = '018f8a78-7b8f-7c1d-a111-222233334572'
        const runtimeComponentId = '018f8a78-7b8f-7c1d-a111-222233334573'
        const runtimeChildRowId = '018f8a78-7b8f-7c1d-a111-222233334574'

        const recordBehaviorConfig = {
            recordBehavior: {
                mode: 'transactional',
                numbering: {
                    enabled: true,
                    scope: 'workspace',
                    periodicity: 'none',
                    prefix: 'DOC-',
                    minLength: 4
                },
                effectiveDate: {
                    enabled: true,
                    defaultToNow: true
                },
                lifecycle: {
                    enabled: true,
                    states: []
                },
                posting: {
                    mode: 'manual',
                    targetLedgers: []
                },
                immutability: 'posted'
            }
        }
        const recordBehaviorWithLedgerConfig = {
            recordBehavior: {
                ...recordBehaviorConfig.recordBehavior,
                posting: {
                    mode: 'manual',
                    targetLedgers: ['ProgressLedger']
                }
            }
        }

        const mockRuntimeApplication = (
            applicationRepo: ReturnType<typeof buildDataSource>['applicationRepo'],
            applicationUserRepo: ReturnType<typeof buildDataSource>['applicationUserRepo'],
            role: 'owner' | 'admin' | 'editor' | 'member',
            workspacesEnabled = false,
            settings: Record<string, unknown> = {}
        ) => {
            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled,
                settings
            })
        }

        const mockRecordCatalogQueries = (
            dataSource: ReturnType<typeof buildDataSource>['dataSource'],
            previousRow: Record<string, unknown>,
            nextRow?: Record<string, unknown>
        ) => {
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'documents',
                            table_name: 'documents',
                            config: recordBehaviorConfig
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    return [previousRow]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"._app_record_counters')) {
                    return [{ last_number: '7' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."documents"')) {
                    return [
                        nextRow ?? {
                            ...previousRow,
                            _app_record_state: 'posted',
                            _app_record_number: previousRow._app_record_number ?? 'DOC-0007',
                            _app_posted_at: new Date('2026-05-08T00:00:00.000Z'),
                            _app_posting_batch_id: '018f8a78-7b8f-7c1d-a111-222233334575'
                        }
                    ]
                }
                return []
            })
        }

        it('runs configured workflow actions from trusted object metadata with optimistic locking', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeSchemaName = 'app_018f8a787b8f7c1da111222233334570'

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member', false, {
                rolePolicies: {
                    templates: [
                        {
                            codename: 'memberPolicy',
                            title: { en: 'Member permissions' },
                            rules: [
                                { capability: 'records.edit', effect: 'allow', scope: 'workspace' },
                                { capability: 'assignment.review', effect: 'allow', scope: 'workspace' }
                            ]
                        }
                    ]
                }
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false,
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'memberPolicy',
                                title: { en: 'Member permissions' },
                                rules: [
                                    { capability: 'records.edit', effect: 'allow', scope: 'workspace' },
                                    { capability: 'assignment.review', effect: 'allow', scope: 'workspace' }
                                ]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_objects`)) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'documents',
                            table_name: 'documents',
                            config: {
                                workflowActions: [
                                    {
                                        codename: 'AcceptSubmission',
                                        title: 'Accept submission',
                                        from: ['Submitted'],
                                        to: 'Accepted',
                                        statusFieldCodename: 'SubmissionStatus',
                                        requiredCapabilities: ['assignment.review']
                                    }
                                ]
                            }
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_components`)) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334579',
                            codename: 'SubmissionStatus',
                            column_name: 'status',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: null,
                            target_object_kind: null,
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes('SELECT "id", "status", "_upl_version", "_upl_locked"')) {
                    return [
                        {
                            id: runtimeRowId,
                            status: 'Submitted',
                            _upl_version: 2,
                            _upl_locked: false
                        }
                    ]
                }
                if (sql.includes(`SELECT *`) && sql.includes(`FROM "${runtimeSchemaName}"."documents"`)) {
                    return [
                        {
                            id: runtimeRowId,
                            status: 'Submitted',
                            _upl_version: 2,
                            _upl_locked: false
                        }
                    ]
                }
                if (sql.includes(`UPDATE "${runtimeSchemaName}"."documents"`)) {
                    return [
                        {
                            id: runtimeRowId,
                            status: 'Accepted',
                            _upl_version: 3
                        }
                    ]
                }
                if (sql.includes(`INSERT INTO "${runtimeSchemaName}"."_app_workflow_action_audit"`)) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/workflow/AcceptSubmission`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 2 })
                .expect(200)

            expect(response.body).toMatchObject({
                id: runtimeRowId,
                actionCodename: 'AcceptSubmission',
                fromStatus: 'Submitted',
                toStatus: 'Accepted',
                version: 3
            })

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes(`UPDATE "${runtimeSchemaName}"."documents"`)
            )
            expect(updateCall?.[1]).toEqual([runtimeRowId, 'Accepted', 'test-user-id', 2, ['Submitted']])
            const auditCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes(`INSERT INTO "${runtimeSchemaName}"."_app_workflow_action_audit"`)
            )
            expect(auditCall?.[1]).toEqual([
                runtimeLinkedCollectionId,
                'documents',
                runtimeRowId,
                null,
                'AcceptSubmission',
                'Submitted',
                'Accepted',
                null,
                JSON.stringify({ source: 'runtime.rows.workflowAction', applicationId: runtimeApplicationId }),
                'test-user-id'
            ])
        })

        it('runs configured workflow actions against REF enumeration status fields by status codename', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeSchemaName = 'app_018f8a787b8f7c1da111222233334570'
            const draftStatusId = '018f8a78-7b8f-7c1d-a111-222233334581'
            const publishedStatusId = '018f8a78-7b8f-7c1d-a111-222233334582'
            const publicationStatusEnumId = '018f8a78-7b8f-7c1d-a111-222233334583'

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'editor', false, {
                rolePolicies: {
                    templates: [
                        {
                            codename: 'editorPolicy',
                            title: { en: 'Editor permissions' },
                            rules: [{ capability: 'workflow.execute', effect: 'allow', scope: 'workspace' }]
                        }
                    ]
                }
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false,
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'editorPolicy',
                                title: { en: 'Editor permissions' },
                                rules: [{ capability: 'workflow.execute', effect: 'allow', scope: 'workspace' }]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_objects`)) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            config: {
                                workflowActions: [
                                    {
                                        codename: 'PublishLearningResource',
                                        title: 'Publish',
                                        from: ['Draft'],
                                        to: 'Published',
                                        statusFieldCodename: 'PublicationStatus',
                                        requiredCapabilities: ['workflow.execute']
                                    }
                                ]
                            }
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_components`)) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334584',
                            codename: 'PublicationStatus',
                            column_name: 'publication_status_id',
                            data_type: 'REF',
                            is_required: false,
                            validation_rules: {},
                            target_object_id: publicationStatusEnumId,
                            target_object_kind: 'enumeration',
                            ui_config: {}
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_values`)) {
                    return [
                        { id: draftStatusId, codename: 'Draft' },
                        { id: publishedStatusId, codename: 'Published' }
                    ]
                }
                if (sql.includes('SELECT "id", "publication_status_id", "_upl_version", "_upl_locked"')) {
                    return [
                        {
                            id: runtimeRowId,
                            publication_status_id: draftStatusId,
                            _upl_version: 2,
                            _upl_locked: false
                        }
                    ]
                }
                if (sql.includes(`SELECT *`) && sql.includes(`FROM "${runtimeSchemaName}"."learning_resources"`)) {
                    return [
                        {
                            id: runtimeRowId,
                            publication_status_id: draftStatusId,
                            _upl_version: 2,
                            _upl_locked: false
                        }
                    ]
                }
                if (sql.includes(`UPDATE "${runtimeSchemaName}"."learning_resources"`)) {
                    return [
                        {
                            id: runtimeRowId,
                            publication_status_id: publishedStatusId,
                            _upl_version: 3
                        }
                    ]
                }
                if (sql.includes(`INSERT INTO "${runtimeSchemaName}"."_app_workflow_action_audit"`)) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/workflow/PublishLearningResource`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 2 })
                .expect(200)

            expect(response.body).toMatchObject({
                id: runtimeRowId,
                actionCodename: 'PublishLearningResource',
                fromStatus: 'Draft',
                toStatus: 'Published',
                version: 3
            })

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes(`UPDATE "${runtimeSchemaName}"."learning_resources"`)
            )
            expect(updateCall?.[1]).toEqual([runtimeRowId, publishedStatusId, 'test-user-id', 2, [draftStatusId]])
        })

        it('rejects workflow actions that are not configured in server-side object metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeSchemaName = 'app_018f8a787b8f7c1da111222233334570'

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_objects`)) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'documents',
                            table_name: 'documents',
                            config: { workflowActions: [] }
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_components`)) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/workflow/AcceptSubmission`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 2 })
                .expect(404)

            expect(response.body.code).toBe('WORKFLOW_ACTION_NOT_CONFIGURED')
            const rowSelectCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes(`FROM "${runtimeSchemaName}"."documents"`)
            )
            expect(rowSelectCall).toBeUndefined()
        })

        it('posts draft records with atomic numbering and posting metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            mockRecordCatalogQueries(dataSource, {
                id: runtimeRowId,
                _upl_locked: false,
                _upl_version: 1,
                _app_record_state: 'draft',
                _app_record_number: null
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/post`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 1 })
                .expect(200)

            expect(response.body).toMatchObject({
                id: runtimeRowId,
                status: 'posted',
                recordState: 'posted',
                recordNumber: 'DOC-0007'
            })

            const counterCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"._app_record_counters')
            )
            expect(counterCall?.[1]).toEqual([
                runtimeLinkedCollectionId,
                'workspace:00000000-0000-0000-0000-000000000000',
                'all',
                'DOC-',
                'test-user-id'
            ])

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."documents"')
            )
            expect(String(updateCall?.[0])).toContain('_app_record_state = $3')
            expect(String(updateCall?.[0])).toContain('_app_posting_batch_id = public.uuid_generate_v7()')
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'beforePost' })
                })
            )
            expect(dispatchLifecycleEventSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: expect.objectContaining({ eventName: 'afterPost' })
                })
            )
        })

        it('applies owner-or-shared edit access before posting a runtime record', async () => {
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-222233334594'
            const sourceQueries: Array<{ sql: string; params?: unknown[] }> = []
            const updateQueries: Array<{ sql: string; params?: unknown[] }> = []
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member', false, {
                rolePolicies: {
                    templates: [
                        {
                            codename: 'memberPolicy',
                            title: { en: 'Member permissions' },
                            rules: [{ capability: 'records.edit', effect: 'allow', scope: 'workspace' }]
                        }
                    ]
                }
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    if (params?.[0] === 'ContentAccessEntries') {
                        return [
                            {
                                id: accessObjectId,
                                kind: 'object',
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'Documents',
                            table_name: 'documents',
                            config: {
                                ...recordBehaviorConfig,
                                ...buildOwnerOrSharedRuntimeConfig()
                            }
                        },
                        {
                            id: accessObjectId,
                            kind: 'object',
                            codename: 'ContentAccessEntries',
                            table_name: 'content_access_entries',
                            config: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    if (params?.[0] === accessObjectId) return runtimeAccessEntryComponents
                    return []
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    sourceQueries.push({ sql, params })
                    return [
                        {
                            id: runtimeRowId,
                            _upl_locked: false,
                            _upl_version: 1,
                            _app_record_state: 'draft',
                            _app_record_number: null,
                            _upl_created_by: 'owner-user-id'
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"._app_record_counters')) {
                    return [{ last_number: '7' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."documents"')) {
                    updateQueries.push({ sql, params })
                    return [
                        {
                            id: runtimeRowId,
                            _app_record_state: 'posted',
                            _app_record_number: 'DOC-0007',
                            _app_posted_at: new Date('2026-05-08T00:00:00.000Z'),
                            _app_posting_batch_id: '018f8a78-7b8f-7c1d-a111-222233334575'
                        }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/post`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 1 })
                .expect(200)

            expect(sourceQueries[0]?.sql).toContain('"_upl_created_by" = $2')
            expect(sourceQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."documents".id::text')
            expect(sourceQueries[0]?.sql).toContain('LOWER(rel."access_level"::text) = \'canedit\'')
            expect(updateQueries[0]?.sql).toContain('"_upl_created_by" = $')
            expect(updateQueries[0]?.sql).toContain('rel."target_record_id"::text = "app_deadbeef"."documents".id::text')
            expect(updateQueries[0]?.sql).toContain('LOWER(rel."access_level"::text) = \'canedit\'')
        })

        it('appends declarative posting movements before afterPost runs', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest
                .spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent')
                .mockImplementation(async (params) =>
                    params.payload.eventName === 'beforePost'
                        ? [
                              {
                                  movements: [
                                      {
                                          ledgerCodename: 'ProgressLedger',
                                          facts: [{ data: { Learner: 'student-1', ProgressDelta: 10 } }]
                                      }
                                  ]
                              }
                          ]
                        : []
                )

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (
                    sql.includes('FROM "app_deadbeef"._app_objects') &&
                    sql.includes("config->'capabilities'->'ledgerSchema'") &&
                    !sql.includes('AND NOT')
                ) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334576',
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'ProgressLedger' } } },
                            table_name: 'led_progress',
                            config: {
                                capabilities: {
                                    dataSchema: { enabled: true },
                                    physicalTable: { enabled: true },
                                    ledgerSchema: { enabled: true }
                                },
                                ledger: { fieldRoles: [], projections: [], idempotency: { keyFields: [] } }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'documents',
                            table_name: 'documents',
                            config: recordBehaviorWithLedgerConfig
                        }
                    ]
                }
                if (sql.includes('information_schema.columns')) {
                    return [{ column_name: '_app_reversal_of_fact_id' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'ledger-learner',
                            codename: 'Learner',
                            column_name: 'learner',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'ledger-progress',
                            codename: 'ProgressDelta',
                            column_name: 'progress_delta',
                            data_type: 'NUMBER',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 1, _app_record_state: 'draft' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"._app_record_counters')) {
                    return [{ last_number: '8' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."documents"')) {
                    return [
                        {
                            id: runtimeRowId,
                            _app_record_state: 'posted',
                            _app_record_number: 'DOC-0008',
                            _app_posted_at: new Date('2026-05-08T00:00:00.000Z'),
                            _app_posting_batch_id: '018f8a78-7b8f-7c1d-a111-222233334577'
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."led_progress"')) {
                    return [{ id: '018f8a78-7b8f-7c1d-a111-222233334578' }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/post`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body.postingMovements).toEqual([
                {
                    ledgerCodename: 'ProgressLedger',
                    facts: [{ id: '018f8a78-7b8f-7c1d-a111-222233334578' }]
                }
            ])
            const ledgerInsertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."led_progress"')
            )
            expect(ledgerInsertCall?.[1]).toEqual(['student-1', 10, 'test-user-id', 'test-user-id'])

            const afterPostCallIndex = dispatchLifecycleEventSpy.mock.calls.findIndex((call) => call[0].payload.eventName === 'afterPost')
            expect(afterPostCallIndex).toBeGreaterThan(-1)
            expect(dispatchLifecycleEventSpy.mock.invocationCallOrder[afterPostCallIndex]).toBeGreaterThan(
                (dataSource.manager.query as jest.Mock).mock.invocationCallOrder[
                    (dataSource.manager.query as jest.Mock).mock.calls.indexOf(ledgerInsertCall)
                ]
            )
        })

        it('reverses persisted posting movements before unposting a posted record', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])
            const sourceFactId = '018f8a78-7b8f-7c1d-a111-222233334579'
            const reversedFactId = '018f8a78-7b8f-7c1d-a111-222233334580'

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (
                    sql.includes('FROM "app_deadbeef"._app_objects') &&
                    sql.includes("config->'capabilities'->'ledgerSchema'") &&
                    !sql.includes('AND NOT')
                ) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334576',
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'ProgressLedger' } } },
                            table_name: 'led_progress',
                            config: {
                                capabilities: {
                                    dataSchema: { enabled: true },
                                    physicalTable: { enabled: true },
                                    ledgerSchema: { enabled: true }
                                },
                                ledger: {
                                    sourcePolicy: 'registrar',
                                    registrarKinds: ['object'],
                                    fieldRoles: [
                                        { fieldCodename: 'Learner', role: 'dimension' },
                                        { fieldCodename: 'ProgressDelta', role: 'resource', aggregate: 'sum' }
                                    ],
                                    projections: [],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'documents',
                            table_name: 'documents',
                            config: recordBehaviorWithLedgerConfig
                        }
                    ]
                }
                if (sql.includes('information_schema.columns')) {
                    return [{ column_name: '_app_reversal_of_fact_id' }]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'ledger-learner',
                            codename: 'Learner',
                            column_name: 'learner',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'ledger-progress',
                            codename: 'ProgressDelta',
                            column_name: 'progress_delta',
                            data_type: 'NUMBER',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    return [
                        {
                            id: runtimeRowId,
                            _upl_locked: false,
                            _upl_version: 3,
                            _app_record_state: 'posted',
                            _app_posting_movements: [
                                {
                                    ledgerCodename: 'ProgressLedger',
                                    facts: [{ id: sourceFactId }]
                                }
                            ]
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."led_progress"')) {
                    return [{ id: sourceFactId, learner: 'student-1', progress_delta: '10' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."led_progress"')) {
                    return [{ id: reversedFactId }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."documents"')) {
                    return [
                        {
                            id: runtimeRowId,
                            _app_record_state: 'draft',
                            _app_record_number: 'DOC-0008',
                            _app_posted_at: null,
                            _app_posting_batch_id: null,
                            _app_posting_movements: null
                        }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/unpost`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 3 })
                .expect(200)

            expect(response.body).toMatchObject({
                id: runtimeRowId,
                status: 'unposted',
                recordState: 'draft',
                postingMovements: [],
                postingReversals: [
                    {
                        ledgerCodename: 'ProgressLedger',
                        facts: [{ id: reversedFactId }]
                    }
                ]
            })

            const ledgerInsertCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('INSERT INTO "app_deadbeef"."led_progress"')
            )
            expect(ledgerInsertCall?.[1]).toEqual(['student-1', -10, 'test-user-id', 'test-user-id', sourceFactId])

            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."documents"')
            )
            expect(String(updateCall?.[0])).toContain('_app_posting_movements = NULL')

            const afterUnpostCallIndex = dispatchLifecycleEventSpy.mock.calls.findIndex(
                (call) => call[0].payload.eventName === 'afterUnpost'
            )
            expect(afterUnpostCallIndex).toBeGreaterThan(-1)
            expect(dispatchLifecycleEventSpy.mock.invocationCallOrder[afterUnpostCallIndex]).toBeGreaterThan(
                (dataSource.manager.query as jest.Mock).mock.invocationCallOrder[
                    (dataSource.manager.query as jest.Mock).mock.calls.indexOf(ledgerInsertCall)
                ]
            )
        })

        it('fails closed when declarative posting movements contain invalid ledger fields', async () => {
            const { dataSource, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const dispatchLifecycleEventSpy = jest
                .spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent')
                .mockImplementation(async (params) =>
                    params.payload.eventName === 'beforePost'
                        ? [
                              {
                                  movements: [
                                      {
                                          ledgerCodename: 'ProgressLedger',
                                          facts: [{ data: { Unexpected: true } }]
                                      }
                                  ]
                              }
                          ]
                        : []
                )

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (
                    sql.includes('FROM "app_deadbeef"._app_objects') &&
                    sql.includes("config->'capabilities'->'ledgerSchema'") &&
                    !sql.includes('AND NOT')
                ) {
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-222233334576',
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'ProgressLedger' } } },
                            table_name: 'led_progress',
                            config: {
                                capabilities: {
                                    dataSchema: { enabled: true },
                                    physicalTable: { enabled: true },
                                    ledgerSchema: { enabled: true }
                                },
                                ledger: { fieldRoles: [], projections: [], idempotency: { keyFields: [] } }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            kind: 'object',
                            codename: 'documents',
                            table_name: 'documents',
                            config: recordBehaviorWithLedgerConfig
                        }
                    ]
                }
                if (sql.includes('information_schema.columns')) {
                    return []
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'ledger-learner',
                            codename: 'Learner',
                            column_name: 'learner',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _upl_version: 1, _app_record_state: 'draft' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"._app_record_counters')) {
                    return [{ last_number: '9' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."documents"')) {
                    return [
                        {
                            id: runtimeRowId,
                            _app_record_state: 'posted',
                            _app_record_number: 'DOC-0009'
                        }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/post`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(409)

            expect(response.body).toMatchObject({
                code: 'POSTING_MOVEMENT_INVALID',
                ledgerCodename: 'ProgressLedger'
            })
            expect(response.body.error).toContain('Ledger fact contains an unknown field: Unexpected')
            expect(dispatchLifecycleEventSpy.mock.calls.some((call) => call[0].payload.eventName === 'afterPost')).toBe(false)
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                    String(call[0]).includes('INSERT INTO "app_deadbeef"."led_progress"')
                )
            ).toBeUndefined()
            // The failing command ran through the command savepoint, so the
            // counter/state writes that preceded the validation error are inside
            // the savepoint scope that rolls back on the failure.
            expect(dataSource.transaction).toHaveBeenCalled()
            expect(txExecutor.transaction).toHaveBeenCalled()
        })

        it.each([
            ['post', 'posted', 'RECORD_ALREADY_POSTED'],
            ['post', 'voided', 'RECORD_VOIDED'],
            ['unpost', 'draft', 'RECORD_NOT_POSTED'],
            ['void', 'voided', 'RECORD_ALREADY_VOIDED']
        ] as const)('rejects invalid %s transition from %s state', async (command, state, code) => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            mockRecordCatalogQueries(dataSource, {
                id: runtimeRowId,
                _upl_locked: false,
                _upl_version: 1,
                _app_record_state: state
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/${command}`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(409)

            expect(response.body.code).toBe(code)
            const updateCall = (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                String(call[0]).includes('UPDATE "app_deadbeef"."documents"')
            )
            expect(updateCall).toBeUndefined()
        })

        it('rejects record commands before touching runtime tables when edit permissions are unavailable', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/post`)
                .send({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(403)

            expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('blocks parent row updates and deletes when posted rows are immutable', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'documents',
                            table_name: 'documents',
                            config: recordBehaviorConfig
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'title-attr',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _app_record_state: 'posted' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."documents"')) {
                    throw new Error('posted rows must not be updated')
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."documents"')) {
                    throw new Error('posted rows must not be deleted')
                }
                return []
            })

            const app = buildApp(dataSource)
            const updateResponse = await request(app)
                .patch(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .send({
                    objectCollectionId: runtimeLinkedCollectionId,
                    data: { title: 'Blocked update' }
                })
                .expect(409)
            expect(updateResponse.body).toMatchObject({ code: 'RECORD_IMMUTABLE', state: 'posted' })

            const deleteResponse = await request(app)
                .delete(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(409)
            expect(deleteResponse.body).toMatchObject({ code: 'RECORD_IMMUTABLE', state: 'posted' })
        })

        it('blocks tabular edits when the parent record is posted and immutable', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'documents',
                            table_name: 'documents',
                            config: recordBehaviorConfig
                        }
                    ]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-row-label',
                            codename: 'RowLabel',
                            column_name: 'RowLabel',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-col-label',
                            codename: 'ColLabel',
                            column_name: 'ColLabel',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parentRecord.*') && sql.includes('FROM "app_deadbeef"."documents"')) {
                    return [{ id: runtimeRowId, _upl_locked: false, _app_record_state: 'posted' }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    throw new Error('posted parent child rows must not be updated')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .patch(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRowId}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Blocked child edit' } })
                .expect(409)

            expect(response.body).toMatchObject({ code: 'RECORD_IMMUTABLE', state: 'posted' })
        })
    })

    describe('Runtime ledger permission contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334590'
        const runtimeLedgerId = '018f8a78-7b8f-7c1d-a111-222233334591'
        const runtimeFactId = '018f8a78-7b8f-7c1d-a111-222233334592'

        const mockRuntimeApplication = (
            applicationRepo: ReturnType<typeof buildDataSource>['applicationRepo'],
            applicationUserRepo: ReturnType<typeof buildDataSource>['applicationUserRepo'],
            role: 'owner' | 'admin' | 'editor' | 'member'
        ) => {
            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
        }

        it.each([
            ['append', 'facts', { facts: [{ data: { Learner: 'student-1', ProgressDelta: 10 } }] }],
            ['reverse', 'facts/reverse', { factIds: [runtimeFactId] }]
        ] as const)(
            'rejects ledger %s before touching runtime tables when create permissions are unavailable',
            async (_label, path, body) => {
                const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

                mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

                const app = buildApp(dataSource)
                const response = await request(app)
                    .post(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/${path}`)
                    .send(body)
                    .expect(403)

                expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
                expect(dataSource.manager.query).not.toHaveBeenCalled()
            }
        )

        it.each(['patch', 'delete'] as const)(
            'rejects ledger fact %s before touching runtime tables when mutation permissions are unavailable',
            async (method) => {
                const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

                mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

                const app = buildApp(dataSource)
                const requestBuilder =
                    method === 'patch'
                        ? request(app)
                              .patch(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts/${runtimeFactId}`)
                              .send({ data: { ProgressDelta: 15 } })
                        : request(app).delete(
                              `/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts/${runtimeFactId}`
                          )
                const response = await requestBuilder.expect(403)

                expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
                expect(dataSource.manager.query).not.toHaveBeenCalled()
            }
        )

        it('rejects direct manual writes to registrar-only ledgers for privileged users', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLedgerId,
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'ProgressLedger' } } },
                            table_name: 'led_progress',
                            config: {
                                ledger: {
                                    sourcePolicy: 'registrar',
                                    registrarKinds: ['object'],
                                    fieldRoles: [],
                                    projections: [],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('information_schema.columns') || sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."led_progress"')) {
                    throw new Error('registrar-only ledger must not accept manual inserts')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts`)
                .send({ facts: [{ data: { Learner: 'student-1', ProgressDelta: 10 } }] })
                .expect(403)

            expect(response.body).toMatchObject({
                code: 'LEDGER_REGISTRAR_ONLY'
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                    String(call[0]).includes('INSERT INTO "app_deadbeef"."led_progress"')
                )
            ).toBeUndefined()
        })

        it('returns controlled validation errors for direct ledger append payloads with invalid field values', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLedgerId,
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'ProgressLedger' } } },
                            table_name: 'led_progress',
                            config: {
                                ledger: {
                                    sourcePolicy: 'manual',
                                    mutationPolicy: 'appendOnly',
                                    fieldRoles: [{ fieldCodename: 'ProgressDelta', role: 'resource', aggregate: 'sum', required: true }],
                                    projections: [],
                                    registrarKinds: [],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('information_schema.columns')) {
                    return []
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return [
                        {
                            id: 'ledger-learner',
                            codename: 'Learner',
                            column_name: 'learner',
                            data_type: 'STRING',
                            is_required: true,
                            validation_rules: {}
                        },
                        {
                            id: 'ledger-progress',
                            codename: 'ProgressDelta',
                            column_name: 'progress_delta',
                            data_type: 'NUMBER',
                            is_required: true,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."led_progress"')) {
                    throw new Error('invalid ledger append payload must not be inserted')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts`)
                .send({ facts: [{ data: { Learner: 'student-1', ProgressDelta: 'not-a-number' } }] })
                .expect(400)

            expect(response.body).toMatchObject({
                code: 'LEDGER_FACT_FIELD_VALUE_INVALID',
                field: 'ProgressDelta'
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                    String(call[0]).includes('INSERT INTO "app_deadbeef"."led_progress"')
                )
            ).toBeUndefined()
        })

        it('rejects direct fact updates for append-only manual ledgers without scanning writable columns', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLedgerId,
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'ProgressLedger' } } },
                            table_name: 'led_progress',
                            config: {
                                ledger: {
                                    sourcePolicy: 'manual',
                                    mutationPolicy: 'appendOnly',
                                    registrarKinds: [],
                                    fieldRoles: [],
                                    projections: [],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    throw new Error('append-only ledger updates must not inspect writable columns')
                }
                if (sql.includes('UPDATE "app_deadbeef"."led_progress"')) {
                    throw new Error('append-only ledger must not accept direct updates')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .patch(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts/${runtimeFactId}`)
                .send({ data: { ProgressDelta: 15 } })
                .expect(409)

            expect(response.body).toMatchObject({
                code: 'LEDGER_APPEND_ONLY'
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.find((call) =>
                    String(call[0]).includes('UPDATE "app_deadbeef"."led_progress"')
                )
            ).toBeUndefined()
        })

        it('blocks generic rows reads of ledger registers for members without readReports', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLedgerId,
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'WalletLedger' } } },
                            table_name: 'led_wallet',
                            config: {
                                capabilities: {
                                    ledgerSchema: { enabled: true },
                                    dataSchema: { enabled: true },
                                    physicalTable: { enabled: true }
                                },
                                ledger: {
                                    sourcePolicy: 'registrar',
                                    mutationPolicy: 'appendOnly',
                                    fieldRoles: [],
                                    projections: [],
                                    registrarKinds: ['object'],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeFactId}`)
                .query({ objectCollectionId: runtimeLedgerId })
                .expect(403)

            expect(response.body).toMatchObject({ code: 'LEDGER_ROWS_API_FORBIDDEN' })
        })

        it('blocks generic rows reads of ledger registers for report-privileged members only via the ledger API scope rules', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'admin')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLedgerId,
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'WalletLedger' } } },
                            table_name: 'led_wallet',
                            config: {
                                capabilities: {
                                    ledgerSchema: { enabled: true },
                                    dataSchema: { enabled: true },
                                    physicalTable: { enabled: true }
                                },
                                ledger: {
                                    sourcePolicy: 'registrar',
                                    mutationPolicy: 'appendOnly',
                                    fieldRoles: [],
                                    projections: [],
                                    registrarKinds: ['object'],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_components')) {
                    return []
                }
                // The read proceeds past the guard (report-privileged) and the row
                // lookup finds nothing — the guard must NOT have fired.
                if (sql.includes('FROM "app_deadbeef"."led_wallet"')) {
                    return []
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeFactId}`)
                .query({ objectCollectionId: runtimeLedgerId })

            // readReports holders pass the guard; the row itself is absent.
            expect([404, 200]).toContain(response.status)
            expect(response.body.code).not.toBe('LEDGER_ROWS_API_FORBIDDEN')
        })

        it('blocks generic row mutations of ledger registers even for owners', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLedgerId,
                            kind: 'ledger',
                            codename: { _primary: 'en', locales: { en: { content: 'WalletLedger' } } },
                            table_name: 'led_wallet',
                            config: {
                                capabilities: {
                                    ledgerSchema: { enabled: true },
                                    dataSchema: { enabled: true },
                                    physicalTable: { enabled: true }
                                },
                                ledger: {
                                    sourcePolicy: 'registrar',
                                    mutationPolicy: 'appendOnly',
                                    fieldRoles: [],
                                    projections: [],
                                    registrarKinds: ['object'],
                                    idempotency: { keyFields: [] }
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."led_wallet"') || sql.includes('DELETE FROM "app_deadbeef"."led_wallet"')) {
                    throw new Error('ledger register rows must never be mutated through the generic rows API')
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeFactId}/compensate-create`)
                .query({ objectCollectionId: runtimeLedgerId })
                .send({ expectedVersion: 1 })
                .expect(403)

            expect(response.body).toMatchObject({ code: 'LEDGER_ROWS_API_FORBIDDEN' })
        })

        it('injects the requesting-user read scope into ledger fact reads for regular members', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

            const listFactsSpy = jest
                .spyOn(RuntimeLedgerService.prototype, 'listFacts')
                .mockResolvedValue({ rows: [], limit: 10, offset: 0 })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts`)
                .expect(200)

            expect(listFactsSpy).toHaveBeenCalledTimes(1)
            expect(listFactsSpy.mock.calls[0][0]).toMatchObject({
                ledgerId: runtimeLedgerId,
                readScope: { userId: 'test-user-id', allowCrossUserRead: false }
            })
            expect(response.body).toEqual({ rows: [], limit: 10, offset: 0 })
        })

        it('lifts the ledger read scope for readReports holders (admins/owners)', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'admin')

            const listFactsSpy = jest
                .spyOn(RuntimeLedgerService.prototype, 'listFacts')
                .mockResolvedValue({ rows: [], limit: 10, offset: 0 })

            const app = buildApp(dataSource)
            await request(app).get(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/facts`).expect(200)

            expect(listFactsSpy.mock.calls[0][0]).toMatchObject({
                readScope: { userId: 'test-user-id', allowCrossUserRead: true }
            })
        })

        it('surfaces the server-scoped owner field rejection through the projection query route', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

            const queryProjectionSpy = jest.spyOn(RuntimeLedgerService.prototype, 'queryProjection').mockRejectedValue(
                new UpdateFailure(400, {
                    error: 'Ledger filters cannot override the server-scoped owner field',
                    code: 'LEDGER_FILTER_OWNER_FIELD',
                    field: 'WalletKey'
                })
            )

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/ledgers/${runtimeLedgerId}/query`)
                .send({ projectionCodename: 'walletBalance', filters: { WalletKey: '018f8a78-7b8f-7c1d-a111-222233334599' } })
                .expect(400)

            expect(queryProjectionSpy).toHaveBeenCalledTimes(1)
            expect(queryProjectionSpy.mock.calls[0][0]).toMatchObject({
                ledgerId: runtimeLedgerId,
                projectionCodename: 'walletBalance',
                readScope: { userId: 'test-user-id', allowCrossUserRead: false }
            })
            expect(response.body).toMatchObject({ code: 'LEDGER_FILTER_OWNER_FIELD', field: 'WalletKey' })
        })
    })

    describe('Runtime reports route contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-2222333346a0'
        const runtimeSchemaName = 'app_018f8a787b8f7c1da1112222333346a0'
        const reportRecordId = '018f8a78-7b8f-7c1d-a111-2222333346e1'
        const firstValueMatches = (params: unknown[] | undefined, expected: unknown): boolean => {
            const first = params?.[0]
            return first === expected || (Array.isArray(first) && first.includes(expected))
        }
        const runtimeMetadataTable = (sql: string, table: '_app_objects' | '_app_components'): boolean =>
            sql.includes(`FROM "${runtimeSchemaName}".${table}`) || sql.includes(`FROM "${runtimeSchemaName}"."${table}"`)
        const reportsObjectRow = (id: string) => ({ id, codename: 'Reports', kind: 'object', table_name: 'reports', config: {} })
        const reportDefinitionComponentRow = (objectId: string) => ({
            id: '018f8a78-7b8f-7c1d-a111-2222333346b2',
            object_id: objectId,
            codename: 'Definition',
            column_name: 'definition',
            data_type: 'JSON',
            is_required: true,
            presentation: null,
            validation_rules: null,
            target_object_id: null,
            target_object_kind: null,
            ui_config: null
        })

        const reportDefinition = {
            codename: 'LearnerProgress',
            title: 'Learner progress',
            datasource: {
                kind: 'records.list',
                sectionCodename: 'ContentProgress',
                query: { sort: [{ field: 'ProgressPercent', direction: 'desc' }] }
            },
            columns: [{ field: 'ProgressPercent', label: 'Progress', type: 'number' }],
            filters: [],
            aggregations: [{ field: 'ProgressPercent', function: 'avg', alias: 'AverageProgress' }]
        }

        const learningContentSummaryDefinition = {
            codename: 'LearningContentSummary',
            title: 'Learning Content summary',
            datasource: {
                kind: 'records.union',
                projectedFields: ['Instructor'],
                targets: [
                    {
                        sectionCodename: 'LearningResources',
                        displayType: 'resource',
                        titleField: 'Title',
                        statusField: 'PublicationStatus',
                        projectField: 'ProjectId'
                    },
                    {
                        sectionCodename: 'Courses',
                        displayType: 'course',
                        titleField: 'Title',
                        statusField: 'Status',
                        projectField: 'ProjectId'
                    },
                    {
                        sectionCodename: 'LearningTracks',
                        displayType: 'track',
                        titleField: 'Title',
                        statusField: 'Status',
                        projectField: 'ProjectId'
                    }
                ],
                query: {
                    lifecycleState: 'active',
                    libraryView: 'all',
                    sort: [{ field: 'title', direction: 'asc' }]
                }
            },
            columns: [
                { field: 'type', label: 'Type', type: 'text' },
                { field: 'title', label: 'Title', type: 'text' },
                { field: 'status', label: 'Status', type: 'status' },
                { field: 'Instructor', label: 'Instructor', type: 'text' },
                { field: 'project', label: 'Project', type: 'text' }
            ],
            filters: [],
            aggregations: []
        }

        const mockRuntimeApplication = (
            applicationRepo: ReturnType<typeof buildDataSource>['applicationRepo'],
            applicationUserRepo: ReturnType<typeof buildDataSource>['applicationUserRepo'],
            role: 'owner' | 'admin' | 'editor' | 'member'
        ) => {
            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false,
                settings: {}
            })
        }

        it('rejects report execution before touching runtime metadata when report permissions are unavailable', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({ reportCodename: 'LearnerProgress' })
                .expect(403)

            expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
            expect((dataSource.query as jest.Mock).mock.calls.some((call) => String(call[0]).includes('._app_objects'))).toBe(false)
        })

        it('rejects arbitrary inline report definitions before runtime metadata lookup', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({ definition: reportDefinition })
                .expect(400)

            expect(response.body).toMatchObject({ error: 'Invalid report payload' })
            expect((dataSource.query as jest.Mock).mock.calls.some((call) => String(call[0]).includes('._app_objects'))).toBe(false)
        })

        it('rejects malformed report codenames before runtime metadata lookup', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({ reportCodename: 'invalid report/name' })
                .expect(400)

            expect(response.body).toMatchObject({ error: 'Invalid report payload' })
            expect((dataSource.query as jest.Mock).mock.calls.some((call) => String(call[0]).includes('._app_objects'))).toBe(false)
        })

        it('runs a records.list report through published runtime metadata for report-capable roles', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const reportQueryCalls: Array<{ sql: string; params?: unknown[] }> = []

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    if (firstValueMatches(params, 'Reports')) {
                        return [reportsObjectRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    expect(firstValueMatches(params, 'ContentProgress')).toBe(true)
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333346a1',
                            codename: 'ContentProgress',
                            table_name: 'content_progress',
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    if (firstValueMatches(params, '018f8a78-7b8f-7c1d-a111-2222333346b1')) {
                        return [reportDefinitionComponentRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    return [
                        {
                            codename: 'ProgressPercent',
                            column_name: 'progress_percent',
                            data_type: 'NUMBER'
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toHaveLength(1)
                    expect([reportRecordId, 'LearnerProgress']).toContain(params?.[0])
                    return [{ definition: reportDefinition }]
                }
                if (
                    sql.includes('SELECT "progress_percent" AS "report_field_1"') &&
                    sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)
                ) {
                    reportQueryCalls.push({ sql, params })
                    return [{ report_field_1: 75 }]
                }
                if (sql.includes('SELECT count(*) AS total') && sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)) {
                    reportQueryCalls.push({ sql, params })
                    return [{ total: '1' }]
                }
                if (sql.includes('SELECT AVG("progress_percent") AS "average_progress"')) {
                    reportQueryCalls.push({ sql, params })
                    return [{ average_progress: '75' }]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({
                    reportId: reportRecordId,
                    filters: [{ field: 'ProgressPercent', operator: 'lessThanOrEqual', value: 90 }],
                    limit: 25,
                    offset: 0
                })
                .expect(200)

            expect(response.body).toMatchObject({
                rows: [{ ProgressPercent: 75 }],
                total: 1,
                aggregations: { AverageProgress: 75 },
                definition: { codename: 'LearnerProgress' }
            })

            expect(reportQueryCalls).toHaveLength(3)
            expect(reportQueryCalls[0]?.sql).toContain('"progress_percent" <= $1')
            expect(reportQueryCalls[0]?.params).toEqual([90, 25, 0])
            expect(reportQueryCalls[1]?.sql).toContain('"progress_percent" <= $1')
            expect(reportQueryCalls[1]?.params).toEqual([90])
            expect(reportQueryCalls[2]?.sql).toContain('"progress_percent" <= $1')
            expect(reportQueryCalls[2]?.params).toEqual([90])
        })

        it('applies owner-or-shared runtime access to records.list reports for report-only members', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const contentProgressObjectId = '018f8a78-7b8f-7c1d-a111-2222333346d1'
            const accessObjectId = '018f8a78-7b8f-7c1d-a111-2222333346d2'
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const reportQueryCalls: Array<{ sql: string; params?: unknown[] }> = []

            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role: 'member'
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: runtimeSchemaName,
                workspacesEnabled: false,
                settings: {
                    rolePolicies: {
                        templates: [
                            {
                                codename: 'memberPolicy',
                                title: { en: 'Member permissions' },
                                rules: [{ capability: 'reports.read', effect: 'allow', scope: 'workspace' }]
                            }
                        ]
                    }
                }
            })
            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    if (firstValueMatches(params, 'Reports')) {
                        return [reportsObjectRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    if (firstValueMatches(params, 'ContentAccessEntries')) {
                        return [
                            {
                                id: accessObjectId,
                                codename: 'ContentAccessEntries',
                                table_name: 'content_access_entries',
                                config: null
                            }
                        ]
                    }
                    expect(firstValueMatches(params, 'ContentProgress')).toBe(true)
                    return [
                        {
                            id: contentProgressObjectId,
                            codename: 'ContentProgress',
                            table_name: 'content_progress',
                            config: buildOwnerOrSharedRuntimeConfig()
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    if (firstValueMatches(params, '018f8a78-7b8f-7c1d-a111-2222333346b1')) {
                        return [reportDefinitionComponentRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    if (firstValueMatches(params, accessObjectId)) return runtimeAccessEntryComponents
                    return [
                        {
                            codename: 'ProgressPercent',
                            column_name: 'progress_percent',
                            data_type: 'NUMBER'
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toEqual(['LearnerProgress'])
                    return [{ definition: reportDefinition }]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)) {
                    reportQueryCalls.push({ sql, params })
                    if (sql.includes('SELECT count(*) AS total')) return [{ total: '1' }]
                    if (sql.includes('SELECT AVG("progress_percent") AS "average_progress"')) return [{ average_progress: '75' }]
                    return [{ report_field_1: 75 }]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({ reportCodename: 'LearnerProgress' })
                .expect(200)

            expect(reportQueryCalls).toHaveLength(3)
            for (const queryCall of reportQueryCalls) {
                expect(queryCall.sql).toContain('"_upl_created_by" = $1')
                expect(queryCall.sql).toContain(`FROM "${runtimeSchemaName}"."content_access_entries" rel`)
                expect(queryCall.sql).toContain(`rel."target_record_id"::text = "${runtimeSchemaName}"."content_progress".id::text`)
                expect(queryCall.params).toEqual(expect.arrayContaining(['test-user-id', 'ContentProgress', ['workspaceMember', 'user']]))
            }
        })

        it('resolves REF report columns through target display metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const studentObjectId = '018f8a78-7b8f-7c1d-a111-2222333346c1'
            const refReportDefinition = {
                ...reportDefinition,
                columns: [
                    { field: 'ProgressStudentId', label: 'Learner', type: 'text' },
                    { field: 'ProgressPercent', label: 'Progress', type: 'number' }
                ],
                aggregations: []
            }

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects') && sql.includes('id = ANY($1::uuid[])')) {
                    expect(params).toEqual([[studentObjectId]])
                    return [
                        {
                            id: studentObjectId,
                            table_name: 'students',
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    if (firstValueMatches(params, 'Reports')) {
                        return [reportsObjectRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    expect(firstValueMatches(params, 'ContentProgress')).toBe(true)
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333346a1',
                            codename: 'ContentProgress',
                            table_name: 'content_progress',
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    if (firstValueMatches(params, '018f8a78-7b8f-7c1d-a111-2222333346b1')) {
                        return [reportDefinitionComponentRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    if (Array.isArray(params?.[0]) && params[0][0] === studentObjectId) {
                        return [
                            {
                                object_id: studentObjectId,
                                column_name: 'display_name',
                                data_type: 'STRING',
                                is_display_component: true,
                                sort_order: 1
                            }
                        ]
                    }
                    return [
                        {
                            codename: 'ProgressStudentId',
                            column_name: 'progress_student_id',
                            data_type: 'REF',
                            target_object_id: studentObjectId,
                            target_object_kind: 'object'
                        },
                        {
                            codename: 'ProgressPercent',
                            column_name: 'progress_percent',
                            data_type: 'NUMBER'
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toEqual(['LearnerProgress'])
                    return [{ definition: refReportDefinition }]
                }
                if (
                    sql.includes('LEFT JOIN') &&
                    sql.includes(`FROM "${runtimeSchemaName}"."students"`) &&
                    sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)
                ) {
                    expect(params).toEqual([100, 0])
                    return [
                        {
                            report_field_1: {
                                id: '018f8a78-7b8f-7c1d-a111-2222333346ff',
                                label: { en: 'Ava Learner', ru: 'Ава Учащаяся' }
                            },
                            report_field_2: 75
                        }
                    ]
                }
                if (sql.includes('SELECT count(*) AS total') && sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)) {
                    return [{ total: '1' }]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({ reportCodename: 'LearnerProgress' })
                .expect(200)

            expect(response.body.rows).toEqual([
                {
                    ProgressStudentId: {
                        id: '018f8a78-7b8f-7c1d-a111-2222333346ff',
                        label: { en: 'Ava Learner', ru: 'Ава Учащаяся' }
                    },
                    ProgressPercent: 75
                }
            ])
        })

        it('exports a saved records.list report as CSV for report-capable roles', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const exportReportDefinition = {
                ...reportDefinition,
                columns: [
                    { field: 'Learner', label: 'Learner', type: 'text' },
                    { field: 'ProgressPercent', label: 'Progress', type: 'number' }
                ]
            }

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    if (firstValueMatches(params, 'Reports')) {
                        return [reportsObjectRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    expect(firstValueMatches(params, 'ContentProgress')).toBe(true)
                    return [
                        {
                            id: '018f8a78-7b8f-7c1d-a111-2222333346a1',
                            codename: 'ContentProgress',
                            table_name: 'content_progress',
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    if (firstValueMatches(params, '018f8a78-7b8f-7c1d-a111-2222333346b1')) {
                        return [reportDefinitionComponentRow('018f8a78-7b8f-7c1d-a111-2222333346b1')]
                    }
                    return [
                        {
                            codename: 'ProgressPercent',
                            column_name: 'progress_percent',
                            data_type: 'NUMBER'
                        },
                        {
                            codename: 'Learner',
                            column_name: 'learner',
                            data_type: 'STRING'
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toHaveLength(1)
                    expect([reportRecordId, 'LearnerProgress']).toContain(params?.[0])
                    return [{ definition: exportReportDefinition }]
                }
                if (
                    sql.includes('SELECT "learner" AS "report_field_1", "progress_percent" AS "report_field_2"') &&
                    sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)
                ) {
                    expect(params).toEqual([5000, 0])
                    return [
                        {
                            report_field_1: { id: '018f8a78-7b8f-7c1d-a111-2222333346ff', name: 'Ava Learner' },
                            report_field_2: 75
                        }
                    ]
                }
                if (sql.includes('SELECT count(*) AS total') && sql.includes(`FROM "${runtimeSchemaName}"."content_progress"`)) {
                    return [{ total: '1' }]
                }
                if (sql.includes('SELECT AVG("progress_percent") AS "average_progress"')) {
                    return [{ average_progress: '75' }]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/export`)
                .send({ reportId: reportRecordId, locale: 'en' })
                .expect(200)

            expect(response.headers['content-type']).toContain('text/csv')
            expect(response.headers['content-disposition']).toContain('Learner-Progress.csv')
            expect(response.text).toBe('Learner,Progress\r\nAva Learner,75\r\n')
            expect(response.text).not.toContain('{')
            expect(response.text).not.toContain('}')
            expect(response.text).not.toContain('018f8a78-7b8f-7c1d-a111-2222333346')
        })

        it('runs a records.union report through the generic runtime datasource executor', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const reportObjectId = '018f8a78-7b8f-7c1d-a111-2222333346b1'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333346d1'
            const courseObjectId = '018f8a78-7b8f-7c1d-a111-2222333346d2'
            const trackObjectId = '018f8a78-7b8f-7c1d-a111-2222333346d3'
            const projectObjectId = '018f8a78-7b8f-7c1d-a111-2222333346d4'
            const projectRowId = '018f8a78-7b8f-7c1d-a111-2222333346d5'
            const sourceRowId = '018f8a78-7b8f-7c1d-a111-2222333346d6'
            const statusEnumerationId = '018f8a78-7b8f-7c1d-a111-2222333346d7'
            const publishedStatusValueId = '018f8a78-7b8f-7c1d-a111-2222333346d8'
            const unionQueries: Array<{ sql: string; params?: unknown[] }> = []

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects') && sql.includes('id = $1')) {
                    expect(params).toEqual([projectObjectId])
                    return [
                        {
                            id: projectObjectId,
                            table_name: 'content_projects',
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    if (firstValueMatches(params, 'Reports')) {
                        return [reportsObjectRow(reportObjectId)]
                    }
                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            presentation: { locales: { en: { content: 'Learning Resources' } }, _primary: 'en' },
                            config: {}
                        },
                        {
                            id: courseObjectId,
                            kind: 'object',
                            codename: 'Courses',
                            table_name: 'courses',
                            presentation: { locales: { en: { content: 'Courses' } }, _primary: 'en' },
                            config: {}
                        },
                        {
                            id: trackObjectId,
                            kind: 'object',
                            codename: 'LearningTracks',
                            table_name: 'learning_tracks',
                            presentation: { locales: { en: { content: 'Learning Tracks' } }, _primary: 'en' },
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    if (firstValueMatches(params, reportObjectId)) {
                        return [reportDefinitionComponentRow(reportObjectId)]
                    }
                    if (firstValueMatches(params, projectObjectId)) {
                        return [
                            {
                                id: 'project-title',
                                codename: 'Title',
                                column_name: 'title',
                                data_type: 'STRING',
                                is_required: false,
                                is_display_component: true,
                                presentation: null,
                                validation_rules: { localized: true, versioned: true },
                                sort_order: 1,
                                ui_config: null,
                                target_object_id: null,
                                target_object_kind: null
                            }
                        ]
                    }
                    return [
                        {
                            id: 'title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: true,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 1,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        },
                        {
                            id: 'status',
                            codename: 'Status',
                            column_name: 'status',
                            data_type: 'REF',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 2,
                            ui_config: null,
                            target_object_id: statusEnumerationId,
                            target_object_kind: 'enumeration'
                        },
                        {
                            id: 'publication-status',
                            codename: 'PublicationStatus',
                            column_name: 'publication_status',
                            data_type: 'REF',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 3,
                            ui_config: null,
                            target_object_id: statusEnumerationId,
                            target_object_kind: 'enumeration'
                        },
                        {
                            id: 'project',
                            codename: 'ProjectId',
                            column_name: 'project_id',
                            data_type: 'REF',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 4,
                            ui_config: null,
                            target_object_id: projectObjectId,
                            target_object_kind: 'object'
                        },
                        {
                            id: 'instructor',
                            codename: 'Instructor',
                            column_name: 'instructor',
                            data_type: 'STRING',
                            is_required: false,
                            is_display_component: false,
                            presentation: null,
                            validation_rules: null,
                            sort_order: 5,
                            ui_config: null,
                            target_object_id: null,
                            target_object_kind: null
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"._app_values`)) {
                    expect(params).toEqual([[statusEnumerationId]])
                    return [
                        {
                            id: publishedStatusValueId,
                            object_id: statusEnumerationId,
                            codename: 'Published',
                            presentation: { locales: { en: { content: 'Published' } }, _primary: 'en' },
                            sort_order: 1,
                            is_default: true
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toEqual(['LearningContentSummary'])
                    return [{ definition: learningContentSummaryDefinition }]
                }
                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false }]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    unionQueries.push({ sql, params })
                    return [{ total: 1 }]
                }
                if (sql.includes('SELECT row_data AS row')) {
                    unionQueries.push({ sql, params })
                    return [
                        {
                            row: {
                                id: `${resourceObjectId}:${sourceRowId}`,
                                __runtimeObjectCollectionId: resourceObjectId,
                                __runtimeObjectCollectionCodename: 'LearningResources',
                                __runtimeSourceRowId: sourceRowId,
                                __runtimeDisplayType: 'resource',
                                _upl_version: 9,
                                type: 'Learning Resources',
                                title: 'Workplace Safety',
                                status: 'Published',
                                Instructor: 'Training Team',
                                project: { id: projectRowId, label: 'Compliance' }
                            }
                        }
                    ]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({
                    reportCodename: 'LearningContentSummary',
                    limit: 25,
                    offset: 0,
                    filters: [{ field: 'Instructor', operator: 'contains', value: 'Training' }]
                })
                .expect(200)

            expect(response.body).toMatchObject({
                total: 1,
                aggregations: {},
                definition: { codename: 'LearningContentSummary' }
            })
            expect(response.body.rows).toEqual([
                {
                    type: 'Learning Resources',
                    title: 'Workplace Safety',
                    status: 'Published',
                    Instructor: 'Training Team',
                    project: 'Compliance'
                }
            ])
            expect(JSON.stringify(response.body.rows)).not.toContain('__runtime')
            expect(JSON.stringify(response.body.rows)).not.toContain(projectRowId)
            expect(JSON.stringify(response.body.rows)).not.toContain(sourceRowId)
            const selectQuery = unionQueries.find((entry) => entry.sql.includes('SELECT row_data AS row'))
            expect(selectQuery?.sql).toContain('runtime_enum_option')
            expect(selectQuery?.sql).toContain('Published')
            expect(selectQuery?.sql).toContain('"instructor"::text ILIKE')
            expect(selectQuery?.params).toContain('%Training%')
            const countQuery = unionQueries.find((entry) => entry.sql.includes('COUNT(*)::int AS total'))
            expect(countQuery?.sql).toContain('"instructor"::text ILIKE')
            expect(countQuery?.params).toContain('%Training%')
        })

        it('exports a records.union report without leaking runtime identifiers into CSV', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const reportObjectId = '018f8a78-7b8f-7c1d-a111-2222333346b1'
            const resourceObjectId = '018f8a78-7b8f-7c1d-a111-2222333346e1'
            const projectObjectId = '018f8a78-7b8f-7c1d-a111-2222333346e2'
            const projectRowId = '018f8a78-7b8f-7c1d-a111-2222333346e3'
            const sourceRowId = '018f8a78-7b8f-7c1d-a111-2222333346e4'

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects') && sql.includes('id = $1')) {
                    return [{ id: projectObjectId, table_name: 'content_projects', config: {} }]
                }
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    if (firstValueMatches(params, 'Reports')) {
                        return [reportsObjectRow(reportObjectId)]
                    }
                    return [
                        {
                            id: resourceObjectId,
                            kind: 'object',
                            codename: 'LearningResources',
                            table_name: 'learning_resources',
                            presentation: { locales: { en: { content: 'Learning Resources' } }, _primary: 'en' },
                            config: {}
                        }
                    ]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    if (firstValueMatches(params, reportObjectId)) {
                        return [reportDefinitionComponentRow(reportObjectId)]
                    }
                    if (firstValueMatches(params, projectObjectId)) {
                        return [
                            {
                                id: 'project-title',
                                codename: 'Title',
                                column_name: 'title',
                                data_type: 'STRING',
                                is_display_component: true,
                                sort_order: 1
                            }
                        ]
                    }
                    return [
                        {
                            id: 'title',
                            codename: 'Title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_display_component: true,
                            sort_order: 1
                        },
                        {
                            id: 'publication-status',
                            codename: 'PublicationStatus',
                            column_name: 'publication_status',
                            data_type: 'STRING',
                            is_display_component: false,
                            sort_order: 2
                        },
                        {
                            id: 'project',
                            codename: 'ProjectId',
                            column_name: 'project_id',
                            data_type: 'REF',
                            is_display_component: false,
                            sort_order: 3,
                            target_object_id: projectObjectId,
                            target_object_kind: 'object'
                        },
                        {
                            id: 'instructor',
                            codename: 'Instructor',
                            column_name: 'instructor',
                            data_type: 'STRING',
                            is_display_component: false,
                            sort_order: 4
                        }
                    ]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toEqual(['LearningContentSummary'])
                    return [
                        {
                            definition: {
                                ...learningContentSummaryDefinition,
                                datasource: {
                                    ...learningContentSummaryDefinition.datasource,
                                    targets: [learningContentSummaryDefinition.datasource.targets[0]]
                                }
                            }
                        }
                    ]
                }
                if (sql.includes('FROM information_schema.tables')) {
                    return [{ exists: false }]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 1 }]
                }
                if (sql.includes('SELECT row_data AS row')) {
                    return [
                        {
                            row: {
                                id: `${resourceObjectId}:${sourceRowId}`,
                                __runtimeObjectCollectionId: resourceObjectId,
                                __runtimeSourceRowId: sourceRowId,
                                _upl_version: 2,
                                type: 'Learning Resources',
                                title: 'Workplace Safety',
                                status: 'Published',
                                Instructor: 'Training Team',
                                project: { id: projectRowId, label: 'Compliance' }
                            }
                        }
                    ]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/export`)
                .send({ reportCodename: 'LearningContentSummary', locale: 'en' })
                .expect(200)

            expect(response.headers['content-type']).toContain('text/csv')
            expect(response.headers['content-disposition']).toContain('Learning-Content-Summary.csv')
            expect(response.text).toBe(
                'Type,Title,Status,Instructor,Project\r\nLearning Resources,Workplace Safety,Published,Training Team,Compliance\r\n'
            )
            expect(response.text).not.toContain('{')
            expect(response.text).not.toContain('}')
            expect(response.text).not.toContain('__runtime')
            expect(response.text).not.toContain(projectRowId)
            expect(response.text).not.toContain(sourceRowId)
        })

        it('rejects records.union report aggregations before executing the datasource', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            const baseQuery = (dataSource.query as jest.Mock).getMockImplementation()
            const reportObjectId = '018f8a78-7b8f-7c1d-a111-2222333346b1'

            ;(dataSource.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (runtimeMetadataTable(sql, '_app_objects')) {
                    expect(firstValueMatches(params, 'Reports')).toBe(true)
                    return [reportsObjectRow(reportObjectId)]
                }
                if (runtimeMetadataTable(sql, '_app_components')) {
                    expect(firstValueMatches(params, reportObjectId)).toBe(true)
                    return [reportDefinitionComponentRow(reportObjectId)]
                }
                if (sql.includes(`FROM "${runtimeSchemaName}"."reports"`)) {
                    expect(params).toEqual(['LearningContentSummary'])
                    return [
                        {
                            definition: {
                                ...learningContentSummaryDefinition,
                                aggregations: [{ field: 'title', function: 'count', alias: 'TotalContent' }]
                            }
                        }
                    ]
                }

                return baseQuery?.(sql, params) ?? []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/reports/run`)
                .send({ reportCodename: 'LearningContentSummary' })
                .expect(400)

            expect(response.body).toMatchObject({
                code: 'REPORT_UNION_AGGREGATIONS_UNSUPPORTED'
            })
            expect((dataSource.query as jest.Mock).mock.calls.some((call) => String(call[0]).includes('SELECT row_data AS row'))).toBe(
                false
            )
        })
    })

    describe('Runtime tabular copy permission contract', () => {
        const runtimeApplicationId = '018f8a78-7b8f-7c1d-a111-222233334560'
        const runtimeLinkedCollectionId = '018f8a78-7b8f-7c1d-a111-222233334561'
        const runtimeRecordId = '018f8a78-7b8f-7c1d-a111-222233334562'
        const runtimeComponentId = '018f8a78-7b8f-7c1d-a111-222233334563'
        const runtimeChildRowId = '018f8a78-7b8f-7c1d-a111-222233334564'
        const copiedChildRowId = '018f8a78-7b8f-7c1d-a111-222233334565'

        const mockRuntimeApplication = (
            applicationRepo: ReturnType<typeof buildDataSource>['applicationRepo'],
            applicationUserRepo: ReturnType<typeof buildDataSource>['applicationUserRepo'],
            role: 'owner' | 'admin' | 'editor' | 'member'
        ) => {
            applicationUserRepo.findOne.mockResolvedValue({
                userId: 'test-user-id',
                applicationId: runtimeApplicationId,
                role
            })
            applicationRepo.findOne.mockResolvedValue({
                id: runtimeApplicationId,
                schemaName: 'app_deadbeef',
                workspacesEnabled: false
            })
        }

        it('allows editor role to enter child-row copy because copy is governed by create permissions', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'editor')

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/not-a-uuid/${runtimeChildRowId}/copy`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid object or component ID format' })
        })

        it('allows member role to read child rows without granting mutation permissions', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('parentRecord.*') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS total')) {
                    return [{ total: 1 }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"')) {
                    return [{ id: runtimeChildRowId, _tp_sort_order: 0, _upl_version: 7, title: 'Visible child row' }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .get(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body).toEqual({
                items: [{ id: runtimeChildRowId, _tp_sort_order: 0, _upl_version: 7, title: 'Visible child row' }],
                total: 1
            })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(
                    ([sql]) =>
                        String(sql).includes("COALESCE(codename->'locales'") && String(sql).includes('FROM "app_deadbeef"._app_objects')
                )
            ).toBe(true)
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.filter(
                    ([sql]) =>
                        String(sql).includes("COALESCE(codename->'locales'") && String(sql).includes('FROM "app_deadbeef"._app_components')
                )
            ).toHaveLength(2)
        })

        it('resolves an opaque parent record handle before reading tabular rows', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeRecordHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRecordId
            })

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes('parentRecord.*') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS total')) return [{ total: 1 }]
                if (sql.includes('FROM "app_deadbeef"."items"')) {
                    return [{ id: runtimeChildRowId, _tp_sort_order: 0, _upl_version: 7, title: 'Visible child row' }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .get(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordHandle}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body).toEqual({
                items: [{ id: runtimeChildRowId, _tp_sort_order: 0, _upl_version: 7, title: 'Visible child row' }],
                total: 1
            })
            const tabularQueries = (dataSource.manager.query as jest.Mock).mock.calls.filter(([sql]) =>
                String(sql).includes('FROM "app_deadbeef"."items"')
            )
            expect(tabularQueries).toHaveLength(2)
            expect(tabularQueries.every(([, params]) => Array.isArray(params) && params[0] === runtimeRecordId)).toBe(true)
            expect(tabularQueries.every(([, params]) => !params?.includes(runtimeRecordHandle))).toBe(true)
        })

        it('resolves an opaque parent record handle before creating a child row', async () => {
            const createdChildRowId = '018f8a78-7b8f-7c1d-a111-222233334566'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeRecordHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRecordId
            })

            expect(runtimeRecordHandle).toMatch(/^rh1\./)
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([runtimeRecordId])
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('COUNT(*)::int AS cnt')) {
                    expect(params).toEqual([runtimeRecordId])
                    return [{ cnt: 0 }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    expect(params).toEqual([runtimeRecordId, 0, 'test-user-id', 'Created through handle'])
                    return [{ id: createdChildRowId, _tp_sort_order: 0, _upl_version: 1, title: 'Created through handle' }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordHandle}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Created through handle' } })
                .expect(201)

            expect(response.body).toMatchObject({ id: createdChildRowId, status: 'created' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            const transactionParams = (txExecutor.query as jest.Mock).mock.calls.flatMap(([, params]) =>
                Array.isArray(params) ? params : []
            )
            expect(transactionParams).toContain(runtimeRecordId)
            expect(transactionParams).not.toContain(runtimeRecordHandle)
        })

        it('resolves an opaque parent record handle before updating a child row', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeRecordHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRecordId
            })

            expect(runtimeRecordHandle).toMatch(/^rh1\./)
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([runtimeRecordId])
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('SELECT COALESCE(_upl_version, 1)::int AS version')) {
                    expect(params).toEqual([runtimeChildRowId, runtimeRecordId])
                    return [{ version: 3 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    expect(params).toEqual(['Updated through handle', 'test-user-id', runtimeChildRowId, runtimeRecordId, 3])
                    return [{ id: runtimeChildRowId }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .patch(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordHandle}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Updated through handle' } })
                .expect(200)

            expect(response.body).toEqual({ status: 'ok' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            const transactionParams = (txExecutor.query as jest.Mock).mock.calls.flatMap(([, params]) =>
                Array.isArray(params) ? params : []
            )
            expect(transactionParams).toContain(runtimeRecordId)
            expect(transactionParams).not.toContain(runtimeRecordHandle)
        })

        it('resolves an opaque parent record handle before batch updating child rows', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeRecordHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRecordId
            })

            expect(runtimeRecordHandle).toMatch(/^rh1\./)
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([runtimeRecordId])
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('id = ANY($1)')) {
                    expect(params).toEqual([[runtimeChildRowId], runtimeRecordId])
                    return [{ id: runtimeChildRowId, _upl_version: 1 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    expect(params).toEqual(['Batch updated through handle', 'test-user-id', runtimeChildRowId, runtimeRecordId])
                    return [{ id: runtimeChildRowId }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordHandle}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ updates: [{ childRowId: runtimeChildRowId, data: { title: 'Batch updated through handle' } }] })
                .expect(200)

            expect(response.body).toEqual({ status: 'ok', updated: [runtimeChildRowId] })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            const transactionParams = (txExecutor.query as jest.Mock).mock.calls.flatMap(([, params]) =>
                Array.isArray(params) ? params : []
            )
            expect(transactionParams).toContain(runtimeRecordId)
            expect(transactionParams).not.toContain(runtimeRecordHandle)
        })

        it('resolves an opaque parent record handle before deleting a child row', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeRecordHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRecordId
            })

            expect(runtimeRecordHandle).toMatch(/^rh1\./)
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [
                        {
                            id: runtimeLinkedCollectionId,
                            codename: 'orders',
                            table_name: 'orders',
                            config: { systemFields: { lifecycleContract: { delete: { mode: 'hard' } } } }
                        }
                    ]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([runtimeRecordId])
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('SELECT id, COALESCE(_upl_version, 1)::int AS version')) {
                    expect(params).toEqual([runtimeChildRowId, runtimeRecordId])
                    return [{ id: runtimeChildRowId, version: 1 }]
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."items"')) {
                    expect(params).toEqual([runtimeChildRowId, runtimeRecordId])
                    return [{ id: runtimeChildRowId }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .delete(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordHandle}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(200)

            expect(response.body).toEqual({ status: 'deleted' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            const transactionParams = (txExecutor.query as jest.Mock).mock.calls.flatMap(([, params]) =>
                Array.isArray(params) ? params : []
            )
            expect(transactionParams).toContain(runtimeRecordId)
            expect(transactionParams).not.toContain(runtimeRecordHandle)
        })

        it('returns a stable format error when copying a child row with a malformed persisted colour', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            const runtimeRecordHandle = issueRuntimeRecordHandle({
                applicationId: runtimeApplicationId,
                workspaceId: null,
                entityCodename: 'orders',
                recordId: runtimeRecordId
            })

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(executor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM applications.rel_application_users')) {
                    return [
                        {
                            id: 'membership-id',
                            userId: 'test-user-id',
                            applicationId: runtimeApplicationId,
                            role: 'owner',
                            _uplCreatedAt: new Date()
                        }
                    ]
                }
                if (sql.includes('schema_name AS "schemaName"') && sql.includes('FROM applications.obj_applications')) {
                    return [
                        {
                            id: runtimeApplicationId,
                            schemaName: 'app_deadbeef',
                            workspacesEnabled: false,
                            settings: null
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = ')) {
                    return [
                        {
                            id: 'child-fill-colour',
                            codename: 'CellFillColor',
                            column_name: 'cell_fill_color',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: { format: 'hexColor' }
                        }
                    ]
                }
                return txExecutor.query(sql, params)
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('LIMIT 1')) {
                    return [{ id: runtimeChildRowId, _tp_sort_order: 0, cell_fill_color: 'rgb(1,2,3)' }]
                }
                if (sql.includes('COUNT(*)::int AS cnt')) return [{ cnt: 1 }]
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    throw new Error('Malformed persisted colours must not be inserted')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordHandle}/tabular/${runtimeComponentId}/${runtimeChildRowId}/copy`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(400)

            expect(response.body).toEqual({ error: 'Invalid field format', code: 'INVALID_FIELD_FORMAT' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO "app_deadbeef"."items"'))
            ).toBe(false)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(
                    ([sql, params]) =>
                        String(sql).includes('FROM "app_deadbeef"."orders"') &&
                        String(sql).includes('FOR UPDATE') &&
                        Array.isArray(params) &&
                        params[0] === runtimeRecordId
                )
            ).toBe(true)
        })

        it('keeps member role read-only for child-row mutations before touching runtime tables', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'member')

            const app = buildApp(dataSource)

            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Blocked' } })
                .expect(403)
            await request(app)
                .patch(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Blocked' } })
                .expect(403)
            await request(app)
                .post(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}/copy`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(403)
            await request(app)
                .delete(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(403)
            await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ updates: [{ childRowId: runtimeChildRowId, data: { title: 'Blocked' } }] })
                .expect(403)

            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('rejects malformed batch child row ids before opening a runtime transaction', async () => {
            const { dataSource, executor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ updates: [{ childRowId: 'not-a-uuid', data: { title: 'Blocked' } }] })
                .expect(400)

            expect(response.body).toMatchObject({ error: 'Invalid body' })
            expect(executor.transaction).not.toHaveBeenCalled()
            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('rejects duplicate batch child row ids before opening a runtime transaction', async () => {
            const { dataSource, executor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [
                        { childRowId: runtimeChildRowId, data: { title: 'Updated' } },
                        { childRowId: runtimeChildRowId, data: { _tp_sort_order: 1 } }
                    ]
                })
                .expect(400)

            expect(response.body).toEqual({ error: 'Duplicate childRowId in batch update' })
            expect(executor.transaction).not.toHaveBeenCalled()
            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('rejects generic Matrix creation before coordinate validation', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('"row_key" AS row_key') && sql.includes('"col_key" AS col_key')) {
                    return [{ id: runtimeChildRowId, row_key: 'definition', col_key: 'meaning' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    throw new Error('duplicate coordinate create must not insert a child row')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { RowKey: 'definition', ColKey: 'meaning', title: 'Duplicate' } })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Matrix cells must be created through the server-owned Matrix cell command' })
            expect(executor.transaction).not.toHaveBeenCalled()
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO "app_deadbeef"."items"'))
            ).toBe(false)
        })

        it('rejects generic Matrix creation before applying coordinate defaults', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: true },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: true },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: true },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: true },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('"row_key" AS row_key') && sql.includes('"col_key" AS col_key')) {
                    return [{ id: runtimeChildRowId, row_key: '', col_key: '' }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    throw new Error('default duplicate coordinate create must not insert a child row')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Duplicate defaults' } })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Matrix cells must be created through the server-owned Matrix cell command' })
            expect(executor.transaction).not.toHaveBeenCalled()
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO "app_deadbeef"."items"'))
            ).toBe(false)
        })

        it('does not enforce matrix coordinates for ordinary tabular parts without the opt-in contract', async () => {
            const createdChildRowId = '018f8a78-7b8f-7c1d-a111-222233334565'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('"row_key" AS row_key') && sql.includes('"col_key" AS col_key')) {
                    throw new Error('ordinary tabular parts must not run matrix coordinate validation')
                }
                if (sql.includes('COUNT(*)::int AS cnt')) return [{ cnt: 1 }]
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) return [{ id: createdChildRowId }]
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { RowKey: 'definition', ColKey: 'meaning', title: 'Allowed duplicate' } })

            expect(response.status).toBe(201)
            expect(response.body).toEqual(
                expect.objectContaining({
                    id: createdChildRowId,
                    status: 'created'
                })
            )
            expect(executor.transaction).toHaveBeenCalledTimes(1)
        })

        it('rejects generic root TABLE replacement of Matrix cells for an editor before any row replacement', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'editor')

            const objectRow = { id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }
            const matrixAttr = {
                id: runtimeComponentId,
                codename: 'InterpretationMatrix',
                column_name: 'interpretation_matrix',
                data_type: 'TABLE',
                validation_rules: { matrixUniqueCoordinates: true },
                ui_config: {}
            }
            const respondToRuntimeQuery = async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) return [objectRow]
                if (sql.includes('FROM "app_deadbeef"._app_components') && sql.includes('parent_component_id = $1')) return []
                if (sql.includes('FROM "app_deadbeef"._app_components')) return [matrixAttr]
                if (sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRecordId, _upl_locked: false, _upl_version: 1, title: 'Matrix owner row' }]
                }
                return []
            }
            ;(dataSource.manager.query as jest.Mock).mockImplementation(respondToRuntimeQuery)
            ;(txExecutor.query as jest.Mock).mockImplementation(respondToRuntimeQuery)

            const response = await request(buildApp(dataSource))
                .patch(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}`)
                .send({ objectCollectionId: runtimeLinkedCollectionId, data: { InterpretationMatrix: [] } })

            expect(response.status).toBe(409)
            expect(response.body).toEqual({
                error: 'Matrix cells must be changed through aggregate Matrix commands so associated Materials remain consistent',
                code: 'INTERPRETATION_NETWORK_MATRIX_AGGREGATE_COMMAND_REQUIRED'
            })
            expect(executor.transaction).toHaveBeenCalled()
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(
                    ([sql]) => /\b(?:DELETE|UPDATE|INSERT)\b/iu.test(String(sql)) && /interpretation_matrix|material/iu.test(String(sql))
                )
            ).toBe(false)
        })

        it('rejects batch updates that would move a tabular row into an occupied coordinate', async () => {
            const movingChildRowId = '018f8a78-7b8f-7c1d-a111-222233334568'
            const occupiedChildRowId = '018f8a78-7b8f-7c1d-a111-222233334569'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('"row_key" AS row_key') && sql.includes('"col_key" AS col_key')) {
                    return [
                        { id: movingChildRowId, row_key: 'source', col_key: 'source' },
                        { id: occupiedChildRowId, row_key: 'definition', col_key: 'meaning' }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([[movingChildRowId], runtimeRecordId])
                    return [{ id: movingChildRowId, _upl_version: 1 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    throw new Error('duplicate coordinate batch must not update child rows')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [{ childRowId: movingChildRowId, data: { RowKey: 'definition', ColKey: 'meaning' }, expectedVersion: 1 }]
                })

            expect(response.status).toBe(409)
            expect(response.body).toEqual({ error: 'Duplicate tabular coordinates' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect((txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('UPDATE "app_deadbeef"."items"'))).toBe(
                false
            )
        })

        it('updates multiple child rows inside one transaction for atomic matrix swaps', async () => {
            const sourceChildRowId = '018f8a78-7b8f-7c1d-a111-222233334566'
            const secondChildRowId = '018f8a78-7b8f-7c1d-a111-222233334567'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-material',
                            codename: 'materialRef',
                            column_name: 'material_ref',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-material',
                            codename: 'materialRef',
                            column_name: 'material_ref',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([[sourceChildRowId, secondChildRowId], runtimeRecordId])
                    return [
                        { id: sourceChildRowId, _upl_version: 1 },
                        { id: secondChildRowId, _upl_version: 1 }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    return [{ id: params?.[3] as string }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [
                        { childRowId: sourceChildRowId, data: { title: 'Second title', materialRef: 'material-2' } },
                        { childRowId: secondChildRowId, data: { title: 'First title', materialRef: 'material-1' } }
                    ]
                })

            expect(response.status).toBe(200)
            expect(response.body).toEqual({ status: 'ok', updated: [sourceChildRowId, secondChildRowId] })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            const updateCalls = (txExecutor.query as jest.Mock).mock.calls.filter(([sql]) =>
                String(sql).includes('UPDATE "app_deadbeef"."items"')
            )
            expect(updateCalls).toHaveLength(2)
            expect(updateCalls[0][1]).toEqual(['Second title', 'material-2', 'test-user-id', sourceChildRowId, runtimeRecordId])
            expect(updateCalls[1][1]).toEqual(['First title', 'material-1', 'test-user-id', secondChildRowId, runtimeRecordId])
        })

        it('reorders more than 25 child rows with one atomic bulk update', async () => {
            const childRowIds = Array.from(
                { length: 26 },
                (_, index) => `018f8a78-7b8f-7c1d-a111-${String(222233334600 + index).padStart(12, '0')}`
            )
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([childRowIds, runtimeRecordId])
                    return childRowIds.map((id) => ({ id, _upl_version: 1 }))
                }
                if (sql.includes('FROM UNNEST($1::uuid[], $2::integer[], $3::integer[])')) {
                    expect(params).toEqual([
                        childRowIds,
                        childRowIds.map((_, index) => index),
                        childRowIds.map(() => 1),
                        'test-user-id',
                        runtimeRecordId
                    ])
                    return childRowIds.map((id) => ({ id }))
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: childRowIds.map((childRowId, index) => ({
                        childRowId,
                        data: { _tp_sort_order: index },
                        expectedVersion: 1
                    }))
                })

            expect(response.status).toBe(200)
            expect(response.body).toEqual({ status: 'ok', updated: childRowIds })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.filter(([sql]) =>
                    String(sql).includes('FROM UNNEST($1::uuid[], $2::integer[], $3::integer[])')
                )
            ).toHaveLength(1)
        })

        it('reorders more than 25 child rows without optional expected versions', async () => {
            const childRowIds = Array.from(
                { length: 26 },
                (_, index) => `018f8a78-7b8f-7c1d-a111-${String(222233334650 + index).padStart(12, '0')}`
            )
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([childRowIds, runtimeRecordId])
                    return childRowIds.map((id) => ({ id, _upl_version: 1 }))
                }
                if (sql.includes('FROM UNNEST($1::uuid[], $2::integer[])')) {
                    expect(params).toEqual([childRowIds, childRowIds.map((_, index) => index), 'test-user-id', runtimeRecordId])
                    return childRowIds.map((id) => ({ id }))
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: childRowIds.map((childRowId, index) => ({
                        childRowId,
                        data: { _tp_sort_order: index }
                    }))
                })

            expect(response.status).toBe(200)
            expect(response.body).toEqual({ status: 'ok', updated: childRowIds })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('FROM UNNEST($1::uuid[], $2::integer[])'))
            ).toHaveLength(1)
        })

        it('rejects generic Matrix axis-label updates and requires the aggregate cell command', async () => {
            const sourceChildRowId = '018f8a78-7b8f-7c1d-a111-222233334699'
            const axisChildRowIds = Array.from(
                { length: 26 },
                (_, index) => `018f8a78-7b8f-7c1d-a111-${String(222233334700 + index).padStart(12, '0')}`
            )
            const requestedChildRowIds = [sourceChildRowId, ...axisChildRowIds]
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'editor')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-row-key',
                            codename: 'RowKey',
                            column_name: 'row_key',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-col-key',
                            codename: 'ColKey',
                            column_name: 'col_key',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-row-label',
                            codename: 'RowLabel',
                            column_name: 'row_label',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-col-label',
                            codename: 'ColLabel',
                            column_name: 'col_label',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-row-key',
                            codename: 'RowKey',
                            column_name: 'row_key',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-col-key',
                            codename: 'ColKey',
                            column_name: 'col_key',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-row-label',
                            codename: 'RowLabel',
                            column_name: 'row_label',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        },
                        {
                            id: 'child-col-label',
                            codename: 'ColLabel',
                            column_name: 'col_label',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('"row_key" AS row_key') && sql.includes('"col_key" AS col_key')) {
                    return requestedChildRowIds.map((id, index) => ({ id, row_key: `row-${index}`, col_key: `col-${index}` }))
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('FOR UPDATE')) {
                    expect(params).toEqual([requestedChildRowIds, runtimeRecordId])
                    return requestedChildRowIds.map((id) => ({ id, _upl_version: 1 }))
                }
                if (sql.includes('FROM UNNEST($3::uuid[], $4::integer[])')) {
                    expect(params).toEqual(['Renamed axis', 'test-user-id', axisChildRowIds, axisChildRowIds.map(() => 1), runtimeRecordId])
                    expect(sql).toContain('_upl_updated_at = NOW()')
                    expect(sql).toContain('_upl_updated_by = $2')
                    return axisChildRowIds.map((id) => ({ id }))
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    return [{ id: sourceChildRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const individualUpdate = await request(app)
                .patch(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${sourceChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { RowLabel: 'Edited source' } })

            const batchUpdate = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [{ childRowId: sourceChildRowId, data: { ColLabel: 'Edited source' }, expectedVersion: 1 }]
                })

            const uniformUpdate = await request(app)
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [{ childRowId: sourceChildRowId, data: { RowKey: 'updated-row' }, expectedVersion: 1 }],
                    uniformUpdates: [
                        {
                            rows: axisChildRowIds.map((childRowId) => ({ childRowId, expectedVersion: 1 })),
                            data: { RowLabel: 'Renamed axis' }
                        }
                    ]
                })

            for (const response of [individualUpdate, batchUpdate, uniformUpdate]) {
                expect(response.status).toBe(409)
                expect(response.body).toEqual({
                    error: 'Matrix axis labels must be changed through the aggregate Matrix cell command',
                    code: 'INTERPRETATION_NETWORK_MATRIX_AGGREGATE_COMMAND_REQUIRED'
                })
            }
            expect(executor.transaction).not.toHaveBeenCalled()
            expect((txExecutor.query as jest.Mock).mock.calls.some(([sql]) => /\b(?:DELETE|UPDATE|INSERT)\b/iu.test(String(sql)))).toBe(
                false
            )
        })

        it('rejects uniform batch updates for arbitrary tabular fields before opening a transaction', async () => {
            const sourceChildRowId = '018f8a78-7b8f-7c1d-a111-222233334699'
            const axisChildRowId = '018f8a78-7b8f-7c1d-a111-222233334700'
            const { dataSource, executor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [{ childRowId: sourceChildRowId, data: { title: 'Edited source' }, expectedVersion: 1 }],
                    uniformUpdates: [
                        {
                            rows: [{ childRowId: axisChildRowId, expectedVersion: 1 }],
                            data: { title: 'Rejected bulk title' }
                        }
                    ]
                })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Uniform tabular updates are available only for Matrix axis labels' })
            expect(executor.transaction).not.toHaveBeenCalled()
        })

        it('rejects creating a hierarchical child row for a missing parent cell identity', async () => {
            const rootCellId = '018f8a78-7b8f-7c1d-a111-222233334570'
            const childCellId = '018f8a78-7b8f-7c1d-a111-222233334571'
            const missingParentCellId = '018f8a78-7b8f-7c1d-a111-222233334572'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [{ id: runtimeChildRowId, identity: rootCellId, parent_identity: null }]
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    throw new Error('invalid hierarchy create must not insert a child row')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { CellId: childCellId, ParentCellId: missingParentCellId } })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Hierarchy parent does not exist' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO "app_deadbeef"."items"'))
            ).toBe(false)
        })

        it('overwrites user-provided hierarchy identity when creating a root child row', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            let generatedCellId: unknown
            const forgedCellId = '018f8a78-7b8f-7c1d-a111-222233334590'

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        },
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        },
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return []
                }
                if (sql.includes('COUNT(*)::int AS cnt')) return [{ cnt: 0 }]
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    generatedCellId = params?.[3]
                    expect(params).toEqual([runtimeRecordId, 0, 'test-user-id', generatedCellId, 'Root'])
                    return [
                        {
                            id: runtimeChildRowId,
                            _tp_sort_order: 0,
                            _upl_version: 1,
                            cell_id: generatedCellId,
                            parent_cell_id: null,
                            title: 'Root'
                        }
                    ]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { CellId: forgedCellId, ParentCellId: null, title: 'Root' } })

            expect(response.status).toBe(201)
            expect(response.body).toEqual({
                id: runtimeChildRowId,
                status: 'created',
                item: {
                    id: runtimeChildRowId,
                    _tp_sort_order: 0,
                    _upl_version: 1,
                    title: 'Root'
                }
            })
            expect(response.body.item).not.toHaveProperty('cell_id')
            expect(response.body.item).not.toHaveProperty('CellId')
            expect(response.body.item).not.toHaveProperty('parent_cell_id')
            expect(response.body.item).not.toHaveProperty('ParentCellId')
            expect(generatedCellId).toEqual(expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/))
            expect(generatedCellId).not.toBe(forgedCellId)
            expect(executor.transaction).toHaveBeenCalledTimes(1)
        })

        it('rejects non-string hierarchy identity inputs without reporting a false identity change', async () => {
            const existingCellId = '018f8a78-7b8f-7c1d-a111-222233334575'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [{ id: runtimeChildRowId, identity: existingCellId, parent_identity: null }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    throw new Error('invalid hierarchy batch must not update child rows')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [
                        {
                            childRowId: runtimeChildRowId,
                            data: { CellId: { locales: { en: { content: existingCellId } } }, _tp_sort_order: 0 },
                            expectedVersion: 1
                        }
                    ]
                })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Invalid hierarchy identity' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect((txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('UPDATE "app_deadbeef"."items"'))).toBe(
                false
            )
        })

        it('rejects batch hierarchy updates that create a cycle', async () => {
            const firstChildRowId = '018f8a78-7b8f-7c1d-a111-222233334573'
            const secondChildRowId = '018f8a78-7b8f-7c1d-a111-222233334574'
            const firstCellId = '018f8a78-7b8f-7c1d-a111-222233334575'
            const secondCellId = '018f8a78-7b8f-7c1d-a111-222233334576'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [
                        { id: firstChildRowId, identity: firstCellId, parent_identity: null },
                        { id: secondChildRowId, identity: secondCellId, parent_identity: firstCellId }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('id = ANY($1)')) {
                    expect(params).toEqual([[firstChildRowId, secondChildRowId], runtimeRecordId])
                    return [
                        { id: firstChildRowId, _upl_version: 1 },
                        { id: secondChildRowId, _upl_version: 1 }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    throw new Error('invalid hierarchy batch must not update child rows')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [
                        { childRowId: firstChildRowId, data: { CellId: firstCellId, ParentCellId: secondCellId }, expectedVersion: 1 },
                        { childRowId: secondChildRowId, data: { CellId: secondCellId, ParentCellId: firstCellId }, expectedVersion: 1 }
                    ]
                })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Hierarchy cycle is not allowed' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect((txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('UPDATE "app_deadbeef"."items"'))).toBe(
                false
            )
        })

        it('returns not found when a hierarchical child row update targets a missing row', async () => {
            const existingChildRowId = '018f8a78-7b8f-7c1d-a111-222233334584'
            const existingCellId = '018f8a78-7b8f-7c1d-a111-222233334585'
            const missingChildRowId = '018f8a78-7b8f-7c1d-a111-222233334586'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        },
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [{ id: existingChildRowId, identity: existingCellId, parent_identity: null }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) return []
                if (sql.includes('SELECT id, _upl_version') && sql.includes('FROM "app_deadbeef"."items"')) return []
                return []
            })

            const response = await request(buildApp(dataSource))
                .patch(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${missingChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({ data: { title: 'Missing' }, expectedVersion: 1 })

            expect(response.status).toBe(404)
            expect(response.body).toEqual({ error: 'Child row not found' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
        })

        it('returns not found when a hierarchical batch targets a missing child row', async () => {
            const existingChildRowId = '018f8a78-7b8f-7c1d-a111-222233334587'
            const existingCellId = '018f8a78-7b8f-7c1d-a111-222233334588'
            const missingChildRowId = '018f8a78-7b8f-7c1d-a111-222233334589'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [{ id: existingChildRowId, identity: existingCellId, parent_identity: null }]
                }
                if (sql.includes('SELECT id, _upl_version') && sql.includes('id = ANY($1)')) return []
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [{ childRowId: missingChildRowId, data: { _tp_sort_order: 1 }, expectedVersion: 1 }]
                })

            expect(response.status).toBe(404)
            expect(response.body).toEqual({ error: 'Child row not found', childRowId: missingChildRowId })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
        })

        it('applies hierarchical parent moves before sibling sort-only updates in a mixed batch', async () => {
            const movedChildRowId = '018f8a78-7b8f-7c1d-a111-222233334577'
            const siblingChildRowId = '018f8a78-7b8f-7c1d-a111-222233334578'
            const movedCellId = '018f8a78-7b8f-7c1d-a111-222233334579'
            const parentCellId = '018f8a78-7b8f-7c1d-a111-222233334580'
            const siblingCellId = '018f8a78-7b8f-7c1d-a111-222233334581'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [
                        { id: '018f8a78-7b8f-7c1d-a111-222233334582', identity: parentCellId, parent_identity: null },
                        { id: movedChildRowId, identity: movedCellId, parent_identity: null },
                        { id: siblingChildRowId, identity: siblingCellId, parent_identity: parentCellId }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('id = ANY($1)')) {
                    expect(params).toEqual([[movedChildRowId, siblingChildRowId], runtimeRecordId])
                    return [
                        { id: movedChildRowId, _upl_version: 1 },
                        { id: siblingChildRowId, _upl_version: 2 }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"') && !sql.includes('FROM UNNEST')) {
                    expect(params).toEqual([parentCellId, 0, 'test-user-id', movedChildRowId, runtimeRecordId, 1])
                    return [{ id: movedChildRowId }]
                }
                if (sql.includes('FROM UNNEST($1::uuid[], $2::integer[], $3::integer[])')) {
                    expect(params).toEqual([[siblingChildRowId], [1], [2], 'test-user-id', runtimeRecordId])
                    return [{ id: siblingChildRowId }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [
                        {
                            childRowId: movedChildRowId,
                            data: { ParentCellId: parentCellId, _tp_sort_order: 0 },
                            expectedVersion: 1
                        },
                        { childRowId: siblingChildRowId, data: { _tp_sort_order: 1 }, expectedVersion: 2 }
                    ]
                })

            expect(response.status).toBe(200)
            expect(response.body).toEqual({ status: 'ok', updated: [movedChildRowId, siblingChildRowId] })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            const mutationCalls = (txExecutor.query as jest.Mock).mock.calls
                .map(([sql]) => String(sql))
                .filter((sql) => sql.includes('UPDATE "app_deadbeef"."items"'))
            expect(mutationCalls[0]).not.toContain('FROM UNNEST')
            expect(mutationCalls[1]).toContain('FROM UNNEST($1::uuid[], $2::integer[], $3::integer[])')
        })

        it('reports stale bulk sort-only updates as version conflicts', async () => {
            const staleChildRowId = '018f8a78-7b8f-7c1d-a111-222233334583'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            let childRowsReadCount = 0

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                return []
            })
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('FROM "app_deadbeef"."items"') && sql.includes('id = ANY($1)')) {
                    expect(params).toEqual([[staleChildRowId], runtimeRecordId])
                    childRowsReadCount += 1
                    return [{ id: staleChildRowId, _upl_version: childRowsReadCount === 1 ? 1 : 2 }]
                }
                if (sql.includes('FROM UNNEST($1::uuid[], $2::integer[], $3::integer[])')) {
                    expect(params).toEqual([[staleChildRowId], [3], [1], 'test-user-id', runtimeRecordId])
                    return []
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(`/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/batch`)
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .send({
                    updates: [{ childRowId: staleChildRowId, data: { _tp_sort_order: 3 }, expectedVersion: 1 }]
                })

            expect(response.status).toBe(409)
            expect(response.body).toEqual({
                error: 'Record version conflict',
                code: 'RUNTIME_RECORD_VERSION_CONFLICT',
                childRowId: staleChildRowId,
                expectedVersion: 1,
                actualVersion: 2
            })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
        })

        it('copies a hierarchical child row with a fresh UUID v7 identity and the same parent', async () => {
            const rootChildRowId = '018f8a78-7b8f-7c1d-a111-222233334590'
            const rootCellId = '018f8a78-7b8f-7c1d-a111-222233334591'
            const sourceCellId = '018f8a78-7b8f-7c1d-a111-222233334592'
            const { dataSource, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()
            let copiedCellId: unknown

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        },
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."items"')) {
                    return [
                        {
                            id: runtimeChildRowId,
                            _tp_sort_order: 2,
                            cell_id: sourceCellId,
                            parent_cell_id: rootCellId,
                            title: 'Child'
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS cnt')) return [{ cnt: 2 }]
                if (
                    sql.includes('SELECT id,') &&
                    sql.includes('"cell_id" AS identity') &&
                    sql.includes('FROM "app_deadbeef"."items"') &&
                    sql.includes('FOR UPDATE')
                ) {
                    return [
                        { id: rootChildRowId, identity: rootCellId, parent_identity: null },
                        { id: runtimeChildRowId, identity: sourceCellId, parent_identity: rootCellId }
                    ]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    expect(sql).toContain('"parent_cell_id" IS NOT DISTINCT FROM $3')
                    expect(params).toEqual([runtimeRecordId, 2, rootCellId])
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    copiedCellId = params?.[3]
                    expect(params).toEqual([runtimeRecordId, 3, 'test-user-id', copiedCellId, rootCellId, 'Child'])
                    return [{ id: copiedChildRowId }]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}/copy`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })

            expect(response.status).toBe(201)
            expect(response.body).toEqual({ id: copiedChildRowId, status: 'created' })
            expect(copiedCellId).not.toBe(sourceCellId)
            expect(copiedCellId).toEqual(expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/))
        })

        it('rejects generic copy for tabular matrix rows that require explicit coordinates', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: { matrixUniqueCoordinates: true }
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        { id: 'child-row-key', codename: 'RowKey', column_name: 'row_key', data_type: 'STRING', is_required: false },
                        { id: 'child-col-key', codename: 'ColKey', column_name: 'col_key', data_type: 'STRING', is_required: false },
                        { id: 'child-title', codename: 'title', column_name: 'title', data_type: 'STRING', is_required: false }
                    ]
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .post(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}/copy`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })

            expect(response.status).toBe(400)
            expect(response.body).toEqual({ error: 'Matrix coordinate rows cannot be copied without selecting new coordinates' })
            expect(executor.transaction).not.toHaveBeenCalled()
            expect((txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('FROM "app_deadbeef"."items"'))).toBe(
                false
            )
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO "app_deadbeef"."items"'))
            ).toBe(false)
        })

        it('rejects deleting a hierarchical cell while active child cells reference it', async () => {
            const parentCellId = '018f8a78-7b8f-7c1d-a111-222233334593'
            const childRowId = '018f8a78-7b8f-7c1d-a111-222233334594'
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-cell-id',
                            codename: 'CellId',
                            column_name: 'cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: {}
                        },
                        {
                            id: 'child-parent-cell-id',
                            codename: 'ParentCellId',
                            column_name: 'parent_cell_id',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: {},
                            ui_config: { hierarchyIdentityField: 'CellId' }
                        }
                    ]
                }
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('"cell_id" AS hierarchy_identity')) {
                    expect(params).toEqual([runtimeChildRowId, runtimeRecordId])
                    return [{ id: runtimeChildRowId, hierarchy_identity: parentCellId }]
                }
                if (sql.includes('"parent_cell_id" = $2')) {
                    expect(params).toEqual([runtimeRecordId, parentCellId])
                    return [{ id: childRowId }]
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."items"')) {
                    throw new Error('referenced hierarchy parent must not be deleted')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .delete(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })

            expect(response.status).toBe(409)
            expect(response.body).toEqual({ error: 'Hierarchy child rows must be moved or deleted first' })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('DELETE FROM "app_deadbeef"."items"'))
            ).toBe(false)
        })

        it('rejects stale child row delete requests before deleting the row', async () => {
            const { dataSource, executor, txExecutor, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(txExecutor.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) return []
                if (sql.includes('FROM "app_deadbeef"."orders"') && sql.includes('FOR UPDATE')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('SELECT id, COALESCE(_upl_version, 1)::int AS version') && sql.includes('FROM "app_deadbeef"."items"')) {
                    expect(params).toEqual([runtimeChildRowId, runtimeRecordId])
                    return [{ id: runtimeChildRowId, version: 8 }]
                }
                if (sql.includes('DELETE FROM "app_deadbeef"."items"') || sql.includes('UPDATE "app_deadbeef"."items"')) {
                    throw new Error('stale delete must not mutate child rows')
                }
                return []
            })

            const response = await request(buildApp(dataSource))
                .delete(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId, expectedVersion: 7 })

            expect(response.status).toBe(409)
            expect(response.body).toEqual({ error: 'Version conflict', expectedVersion: 7, actualVersion: 8 })
            expect(executor.transaction).toHaveBeenCalledTimes(1)
            expect(
                (txExecutor.query as jest.Mock).mock.calls.some(
                    ([sql]) =>
                        String(sql).includes('DELETE FROM "app_deadbeef"."items"') || String(sql).includes('UPDATE "app_deadbeef"."items"')
                )
            ).toBe(false)
        })

        it('checks edit permission, not create permission, before updating child rows', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            const originalEditPermission = ROLE_PERMISSIONS.editor.editContent

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'editor')
            ROLE_PERMISSIONS.editor.editContent = false

            try {
                const app = buildApp(dataSource)
                const response = await request(app)
                    .patch(
                        `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}`
                    )
                    .query({ objectCollectionId: runtimeLinkedCollectionId })
                    .send({ data: { title: 'Blocked' } })
                    .expect(403)

                expect(response.body).toEqual({ error: 'Insufficient permissions for this action' })
                expect(dataSource.manager.query).not.toHaveBeenCalled()
            } finally {
                ROLE_PERMISSIONS.editor.editContent = originalEditPermission
            }
        })

        it('copies child rows with declared child data type and validation metadata', async () => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()

            mockRuntimeApplication(applicationRepo, applicationUserRepo, 'owner')
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
                if (sql.includes('FROM "app_deadbeef"._app_objects')) {
                    return [{ id: runtimeLinkedCollectionId, codename: 'orders', table_name: 'orders', config: null }]
                }
                if (sql.includes("data_type = 'TABLE'")) {
                    return [
                        {
                            id: runtimeComponentId,
                            codename: 'items',
                            column_name: 'items',
                            data_type: 'TABLE',
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parent_component_id = $1')) {
                    return [
                        {
                            id: 'child-title',
                            codename: 'title',
                            column_name: 'title',
                            data_type: 'STRING',
                            is_required: false,
                            validation_rules: { localized: true, versioned: true }
                        },
                        {
                            id: 'child-payload',
                            codename: 'payload',
                            column_name: 'payload',
                            data_type: 'JSON',
                            is_required: false,
                            validation_rules: {}
                        }
                    ]
                }
                if (sql.includes('parentRecord.*') && sql.includes('FROM "app_deadbeef"."orders"')) {
                    return [{ id: runtimeRecordId, _upl_locked: false }]
                }
                if (sql.includes('SELECT *') && sql.includes('FROM "app_deadbeef"."items"')) {
                    return [
                        {
                            id: runtimeChildRowId,
                            _tp_sort_order: 0,
                            title: { _primary: 'en', locales: { en: { content: 'Copied title' } } },
                            payload: { ok: true }
                        }
                    ]
                }
                if (sql.includes('COUNT(*)::int AS cnt')) {
                    return [{ cnt: 1 }]
                }
                if (sql.includes('UPDATE "app_deadbeef"."items"')) {
                    return []
                }
                if (sql.includes('INSERT INTO "app_deadbeef"."items"')) {
                    expect(params).toEqual([
                        runtimeRecordId,
                        1,
                        'test-user-id',
                        '{"_primary":"en","locales":{"en":{"content":"Copied title"}}}',
                        '{"ok":true}'
                    ])
                    return [{ id: copiedChildRowId }]
                }
                return []
            })

            const app = buildApp(dataSource)
            const response = await request(app)
                .post(
                    `/applications/${runtimeApplicationId}/runtime/rows/${runtimeRecordId}/tabular/${runtimeComponentId}/${runtimeChildRowId}/copy`
                )
                .query({ objectCollectionId: runtimeLinkedCollectionId })
                .expect(201)

            expect(response.body).toEqual({ id: copiedChildRowId, status: 'created' })
        })
    })

    it('registers workspace copy, conversion, and seeded-content reset as authenticated write routes', () => {
        const { dataSource } = buildDataSource()
        const router = createApplicationsRoutes(ensureAuth, () => dataSource, mockRateLimiter, mockRateLimiter)
        const stack = (
            router as unknown as {
                stack: Array<{
                    route?: {
                        path: string
                        methods: Record<string, boolean>
                        stack: Array<{ handle: unknown }>
                    }
                }>
            }
        ).stack

        for (const path of [
            '/:applicationId/runtime/workspaces/:workspaceId/copy',
            '/:applicationId/runtime/workspaces/:workspaceId/convert',
            '/:applicationId/runtime/workspaces/:workspaceId/seed/reset'
        ]) {
            const routeLayer = stack.find((layer) => layer.route?.path === path)
            expect(routeLayer?.route?.methods.post).toBe(true)
            expect(routeLayer?.route?.stack[0]?.handle).toBe(mockRateLimiter)
        }
    })

    it('preserves the authenticated application runtime-reference route', () => {
        const { dataSource } = buildDataSource()
        const router = createApplicationsRoutes(ensureAuth, () => dataSource, mockRateLimiter, mockRateLimiter)
        const stack = (
            router as unknown as {
                stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>
            }
        ).stack

        const runtimeReferenceRoutes = stack
            .filter((layer) => layer.route?.path.startsWith('/runtime-reference'))
            .map((layer) => ({ path: layer.route?.path, get: layer.route?.methods.get }))

        expect(runtimeReferenceRoutes).toEqual([{ path: '/runtime-reference/:applicationRef', get: true }])
    })

    it('runs authentication before the target-aware effective-layout route can reach a data store', async () => {
        const { dataSource } = buildDataSource()
        const app = express()
        app.use(
            '/applications',
            createApplicationsRoutes(
                (_req, res) => res.status(401).json({ error: 'Unauthorized' }),
                () => dataSource,
                mockRateLimiter,
                mockRateLimiter
            )
        )

        await request(app)
            .get(`/applications/${effectiveLayoutId}/runtime/effective-layout`)
            .query({ targetKind: 'object', entityTypeId: '0190a9b5-3cde-7abc-8def-0123456789ad' })
            .expect(401, { error: 'Unauthorized' })

        expect(dataSource.query).not.toHaveBeenCalled()
        expect(dataSource.manager.query).not.toHaveBeenCalled()
    })

    it('keeps the collection-level widget reset route ahead of the dynamic layout reset route', () => {
        const { dataSource } = buildDataSource()
        const router = createApplicationsRoutes(ensureAuth, () => dataSource, mockRateLimiter, mockRateLimiter)
        const stack = (
            router as unknown as {
                stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>
            }
        ).stack
        const collectionResetIndex = stack.findIndex(
            (layer) => layer.route?.path === '/:applicationId/layouts/zone-widgets/config/reset' && layer.route.methods.post
        )
        const dynamicResetIndex = stack.findIndex(
            (layer) => layer.route?.path === '/:applicationId/layouts/:layoutId/config/reset' && layer.route.methods.post
        )

        expect(collectionResetIndex).toBeGreaterThanOrEqual(0)
        expect(dynamicResetIndex).toBeGreaterThanOrEqual(0)
        expect(collectionResetIndex).toBeLessThan(dynamicResetIndex)
    })

    describe('Runtime economy contract', () => {
        const economyApplicationId = '018f8a78-7b8f-7c1d-a111-2222333346c0'
        // Trade requests run the idempotency store, which requires UUID v7 user ids.
        const economyUserId = '018f8a78-7b8f-7c1d-a111-2222333346c1'
        const economySchemaName = 'app_ec0ffee'
        const economySetId = '018f8a78-7b8f-7c1d-a111-2222333346c2'
        const economyNomenclatureObjectId = '018f8a78-7b8f-7c1d-a111-2222333346c3'
        const economyWalletObjectId = '018f8a78-7b8f-7c1d-a111-2222333346c4'
        const economyOperationObjectId = '018f8a78-7b8f-7c1d-a111-2222333346c5'
        const economyStationObjectId = '018f8a78-7b8f-7c1d-a111-2222333346c6'
        const economyPlayerProfileObjectId = '018f8a78-7b8f-7c1d-a111-222233334720'
        const economyOperationTypeEnumId = '018f8a78-7b8f-7c1d-a111-2222333346c7'
        const economyStatusEnumId = '018f8a78-7b8f-7c1d-a111-2222333346c8'
        const economyStarterTypeId = '018f8a78-7b8f-7c1d-a111-2222333346c9'
        const economySellTypeId = '018f8a78-7b8f-7c1d-a111-2222333346ca'
        const economyBuyTypeId = '018f8a78-7b8f-7c1d-a111-2222333346cb'
        const economyActiveStatusId = '018f8a78-7b8f-7c1d-a111-2222333346cc'
        const economyOreRowId = '018f8a78-7b8f-7c1d-a111-2222333346cd'
        const economyFuelRowId = '018f8a78-7b8f-7c1d-a111-2222333346ce'
        const economyStationRowId = '018f8a78-7b8f-7c1d-a111-2222333346cf'
        const economyWalletRowId = '018f8a78-7b8f-7c1d-a111-2222333346d0'
        const economyGrantRowId = '018f8a78-7b8f-7c1d-a111-2222333346d1'
        const economyPlayerProfileRowId = '018f8a78-7b8f-7c1d-a111-222233334724'
        const economyOperationRowId = '018f8a78-7b8f-7c1d-a111-2222333346d2'
        const economyWalletLedgerId = '018f8a78-7b8f-7c1d-a111-2222333346d3'
        const economyInventoryLedgerId = '018f8a78-7b8f-7c1d-a111-2222333346d4'
        const economyProductId = 'universo-mmoomm'
        const economyProductProjectId = '018f8a78-7b8f-7c1d-a111-2222333346f0'
        const economyProductSceneId = '018f8a78-7b8f-7c1d-a111-2222333346f1'
        const economyRuntimeManifest = {
            schemaVersion: '1',
            projectId: economyProductProjectId,
            sceneId: economyProductSceneId,
            checksum: '',
            assets: [],
            scripts: [],
            metadata: { productId: economyProductId }
        }
        economyRuntimeManifest.checksum = computePlayCanvasRuntimeManifestChecksum(economyRuntimeManifest)
        const economyRuntimeManifestRow = {
            source_project_id: economyProductProjectId,
            source_scene_id: economyProductSceneId,
            manifest_checksum: economyRuntimeManifest.checksum,
            runtime_manifest: economyRuntimeManifest
        }

        const createEconomyProductRuntimeAdapterRegistry = () => {
            const registry = new ProductRuntimeAdapterRegistry()
            const policy = createRuntimeEconomyPolicyFixture({
                evaluateTrade: (input) => {
                    if (!input.atStation) return { ok: false, code: 'ECONOMY_NOT_AT_STATION' }
                    if (input.marketEnabled !== true || !input.marketEntry) {
                        return { ok: false, code: 'ECONOMY_MARKET_DISABLED' }
                    }
                    const operationTypeCode = input.kind === 'sell' ? 'Sell' : 'Buy'
                    return {
                        ok: true,
                        value: {
                            operationTypeCode,
                            operationKind: operationTypeCode,
                            quantity: input.request.quantity,
                            unitPrice: input.marketEntry.price,
                            totalPrice: input.request.quantity * input.marketEntry.price
                        }
                    }
                }
            })
            const adapter = {
                policyVersion: 1,
                manifest: {
                    productId: economyProductId,
                    productVersion: '0.1.0',
                    protocolVersion: 2,
                    schemaFingerprint: 'mmoomm:test-economy-policy-v1'
                },
                createRoomPolicy: () => ({}),
                normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
                    metadata &&
                    typeof metadata === 'object' &&
                    !Array.isArray(metadata) &&
                    (metadata as { productId?: unknown }).productId === economyProductId
                        ? { productId: economyProductId }
                        : undefined,
                createEconomyPolicy: () => policy
            } as ProductRuntimeAdapter
            registry.register(adapter)
            return registry
        }

        const economyBehaviorConfig = {
            recordBehavior: {
                mode: 'transactional',
                numbering: { enabled: false, scope: 'workspace', periodicity: 'none' },
                effectiveDate: { enabled: true, defaultToNow: true },
                lifecycle: { enabled: true, states: [] },
                posting: { mode: 'manual', targetLedgers: ['WalletLedger', 'InventoryLedger'] },
                immutability: 'posted'
            }
        }

        const economyAttr = (overrides: Record<string, unknown>) => ({
            id: '018f8a78-7b8f-7c1d-a111-2222333346e0',
            codename: 'Field',
            column_name: 'field',
            data_type: 'STRING',
            is_required: false,
            validation_rules: {},
            target_object_id: null,
            target_object_kind: null,
            ui_config: {},
            ...overrides
        })

        const economyAttrsByObjectId: Record<string, Array<Record<string, unknown>>> = {
            [economyNomenclatureObjectId]: [
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e1',
                    codename: 'Code',
                    column_name: 'code',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({ id: '018f8a78-7b8f-7c1d-a111-2222333346e2', codename: 'Name', column_name: 'name', data_type: 'STRING' }),
                economyAttr({ id: '018f8a78-7b8f-7c1d-a111-2222333346e3', codename: 'Unit', column_name: 'unit', data_type: 'STRING' }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e4',
                    codename: 'MassPerUnit',
                    column_name: 'mass_per_unit',
                    data_type: 'NUMBER'
                })
            ],
            [economyWalletObjectId]: [
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e5',
                    codename: 'OwnerKey',
                    column_name: 'owner_key',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e6',
                    codename: 'Currency',
                    column_name: 'currency',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e7',
                    codename: 'Status',
                    column_name: 'status_id',
                    data_type: 'REF',
                    target_object_id: economyStatusEnumId,
                    target_object_kind: 'enumeration'
                })
            ],
            [economyOperationObjectId]: [
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e8',
                    codename: 'OperationType',
                    column_name: 'operation_type_id',
                    data_type: 'REF',
                    is_required: true,
                    target_object_id: economyOperationTypeEnumId,
                    target_object_kind: 'enumeration'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346e9',
                    codename: 'Wallet',
                    column_name: 'wallet_id',
                    data_type: 'REF',
                    is_required: true,
                    target_object_id: economyWalletObjectId,
                    target_object_kind: 'object'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346ea',
                    codename: 'Station',
                    column_name: 'station_id',
                    data_type: 'REF',
                    is_required: true,
                    target_object_id: economyStationObjectId,
                    target_object_kind: 'object'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346eb',
                    codename: 'Nomenclature',
                    column_name: 'nomenclature_id',
                    data_type: 'REF',
                    is_required: true,
                    target_object_id: economyNomenclatureObjectId,
                    target_object_kind: 'object'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346ec',
                    codename: 'Quantity',
                    column_name: 'quantity',
                    data_type: 'NUMBER',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346ed',
                    codename: 'UnitPrice',
                    column_name: 'unit_price',
                    data_type: 'NUMBER'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346ee',
                    codename: 'OccurredAt',
                    column_name: 'occurred_at',
                    data_type: 'DATE'
                })
            ],
            [economyStationObjectId]: [
                economyAttr({ id: '018f8a78-7b8f-7c1d-a111-2222333346ef', codename: 'Name', column_name: 'name', data_type: 'STRING' }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f0',
                    codename: 'MarketEnabled',
                    column_name: 'market_enabled',
                    data_type: 'BOOLEAN'
                })
            ],
            [economyPlayerProfileObjectId]: [
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-222233334721',
                    codename: 'OwnerUserId',
                    column_name: 'owner_user_id',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-222233334722',
                    codename: 'Revision',
                    column_name: 'revision',
                    data_type: 'NUMBER',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-222233334723',
                    codename: 'StateJson',
                    column_name: 'state_json',
                    data_type: 'STRING',
                    is_required: true
                })
            ]
        }

        const economyLedgerAttrs: Record<string, Array<Record<string, unknown>>> = {
            [economyWalletLedgerId]: [
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f1',
                    codename: 'WalletKey',
                    column_name: 'wallet_key',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f2',
                    codename: 'Currency',
                    column_name: 'currency',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f3',
                    codename: 'OperationType',
                    column_name: 'operation_type',
                    data_type: 'STRING'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f4',
                    codename: 'Amount',
                    column_name: 'amount',
                    data_type: 'NUMBER',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f5',
                    codename: 'OccurredAt',
                    column_name: 'occurred_at',
                    data_type: 'DATE'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f6',
                    codename: 'SourceObjectId',
                    column_name: 'source_object_id',
                    data_type: 'STRING'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f7',
                    codename: 'SourceRowId',
                    column_name: 'source_row_id',
                    data_type: 'STRING'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f8',
                    codename: 'SourceLineId',
                    column_name: 'source_line_id',
                    data_type: 'STRING'
                })
            ],
            [economyInventoryLedgerId]: [
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346f9',
                    codename: 'OwnerKey',
                    column_name: 'owner_key',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346fa',
                    codename: 'StationCode',
                    column_name: 'station_code',
                    data_type: 'STRING'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346fb',
                    codename: 'NomenclatureCode',
                    column_name: 'nomenclature_code',
                    data_type: 'STRING',
                    is_required: true
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346fc',
                    codename: 'Quantity',
                    column_name: 'quantity',
                    data_type: 'NUMBER',
                    is_required: true
                }),
                economyAttr({ id: '018f8a78-7b8f-7c1d-a111-2222333346fd', codename: 'Cost', column_name: 'cost', data_type: 'NUMBER' }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346fe',
                    codename: 'OccurredAt',
                    column_name: 'occurred_at',
                    data_type: 'DATE'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-2222333346ff',
                    codename: 'SourceObjectId',
                    column_name: 'source_object_id',
                    data_type: 'STRING'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-22223333470a',
                    codename: 'SourceRowId',
                    column_name: 'source_row_id',
                    data_type: 'STRING'
                }),
                economyAttr({
                    id: '018f8a78-7b8f-7c1d-a111-22223333470b',
                    codename: 'SourceLineId',
                    column_name: 'source_line_id',
                    data_type: 'STRING'
                })
            ]
        }

        const economyObjectRows: Record<string, Record<string, unknown>> = {
            Nomenclature: {
                id: economyNomenclatureObjectId,
                kind: 'object',
                codename: 'Nomenclature',
                table_name: 'nomenclature',
                config: null
            },
            Wallet: { id: economyWalletObjectId, kind: 'object', codename: 'Wallet', table_name: 'wallet', config: null },
            Operation: {
                id: economyOperationObjectId,
                kind: 'object',
                codename: 'Operation',
                table_name: 'operation',
                config: economyBehaviorConfig
            },
            FlightStation: { id: economyStationObjectId, kind: 'object', codename: 'FlightStation', table_name: 'station', config: null },
            MmoommPlayerProfile: {
                id: economyPlayerProfileObjectId,
                kind: 'object',
                codename: 'MmoommPlayerProfile',
                table_name: 'mmoomm_player_profile',
                config: null
            }
        }

        const economyEnumValues: Record<string, Array<Record<string, unknown>>> = {
            [economyOperationTypeEnumId]: [
                { id: economyStarterTypeId, codename: 'StarterGrant' },
                { id: economySellTypeId, codename: 'Sell' },
                { id: economyBuyTypeId, codename: 'Buy' }
            ],
            [economyStatusEnumId]: [{ id: economyActiveStatusId, codename: 'Active' }]
        }

        const economyConstants = [
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333470c',
                group_id: economySetId,
                codename: 'CurrencyCode',
                data_type: 'string',
                value_json: 'CR',
                sort_order: 1
            },
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333470d',
                group_id: economySetId,
                codename: 'StartingBalance',
                data_type: 'number',
                value_json: 1000,
                sort_order: 2
            },
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333470e',
                group_id: economySetId,
                codename: 'StartingOreKg',
                data_type: 'number',
                value_json: 10,
                sort_order: 3
            },
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333470f',
                group_id: economySetId,
                codename: 'OrePricePerKg',
                data_type: 'number',
                value_json: 10,
                sort_order: 4
            },
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333471a',
                group_id: economySetId,
                codename: 'FuelPricePerLiter',
                data_type: 'number',
                value_json: 5,
                sort_order: 5
            },
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333471b',
                group_id: economySetId,
                codename: 'MaxCargoMassKg',
                // Aligned with the canonical product-owned shadow plan fixture.
                data_type: 'number',
                value_json: 100,
                sort_order: 6
            },
            {
                id: '018f8a78-7b8f-7c1d-a111-22223333471c',
                group_id: economySetId,
                codename: 'MarketRadiusMeters',
                data_type: 'number',
                value_json: 80,
                sort_order: 7
            }
        ]

        const economyWalletLedgerRow = {
            id: economyWalletLedgerId,
            kind: 'ledger',
            codename: 'WalletLedger',
            table_name: 'led_wallet',
            config: {
                capabilities: { dataSchema: { enabled: true }, physicalTable: { enabled: true }, ledgerSchema: { enabled: true } },
                ledger: {
                    sourcePolicy: 'registrar',
                    registrarKinds: ['object'],
                    mutationPolicy: 'appendOnly',
                    fieldRoles: [
                        { fieldCodename: 'WalletKey', role: 'dimension' },
                        { fieldCodename: 'Currency', role: 'dimension' },
                        { fieldCodename: 'OperationType', role: 'dimension' },
                        { fieldCodename: 'Amount', role: 'resource', aggregate: 'sum', required: true },
                        { fieldCodename: 'OccurredAt', role: 'dimension' },
                        { fieldCodename: 'SourceObjectId', role: 'dimension' },
                        { fieldCodename: 'SourceRowId', role: 'dimension' },
                        { fieldCodename: 'SourceLineId', role: 'dimension' }
                    ],
                    projections: [
                        { codename: 'walletBalance', kind: 'balance', dimensions: ['WalletKey', 'Currency'], resources: ['Amount'] }
                    ],
                    idempotency: { keyFields: ['SourceObjectId', 'SourceRowId', 'SourceLineId'] }
                }
            }
        }
        const economyInventoryLedgerRow = {
            id: economyInventoryLedgerId,
            kind: 'ledger',
            codename: 'InventoryLedger',
            table_name: 'led_inventory',
            config: {
                capabilities: { dataSchema: { enabled: true }, physicalTable: { enabled: true }, ledgerSchema: { enabled: true } },
                ledger: {
                    sourcePolicy: 'registrar',
                    registrarKinds: ['object'],
                    mutationPolicy: 'appendOnly',
                    fieldRoles: [
                        { fieldCodename: 'OwnerKey', role: 'dimension' },
                        { fieldCodename: 'StationCode', role: 'dimension' },
                        { fieldCodename: 'NomenclatureCode', role: 'dimension' },
                        { fieldCodename: 'Quantity', role: 'resource', aggregate: 'sum', required: true },
                        { fieldCodename: 'Cost', role: 'resource', aggregate: 'sum' },
                        { fieldCodename: 'OccurredAt', role: 'dimension' },
                        { fieldCodename: 'SourceObjectId', role: 'dimension' },
                        { fieldCodename: 'SourceRowId', role: 'dimension' },
                        { fieldCodename: 'SourceLineId', role: 'dimension' }
                    ],
                    projections: [
                        {
                            codename: 'stockBalance',
                            kind: 'balance',
                            dimensions: ['OwnerKey', 'NomenclatureCode'],
                            resources: ['Quantity', 'Cost']
                        }
                    ],
                    idempotency: { keyFields: ['SourceObjectId', 'SourceRowId', 'SourceLineId'] }
                }
            }
        }

        interface EconomyRouteState {
            playerProfileRows: Array<Record<string, unknown>>
            walletRows: Array<Record<string, unknown>>
            grantRows: Array<Record<string, unknown>>
            nomenclatureRows: Array<Record<string, unknown>>
            stationRows: Array<Record<string, unknown>>
            recentOperationRows: Array<Record<string, unknown>>
            postSourceRow: Record<string, unknown> | null
            postUpdatedRow: Record<string, unknown> | null
            walletProjectionRows: Array<Record<string, unknown>>
            inventoryProjectionRows: Array<Record<string, unknown>>
            idempotencyStored: Array<Record<string, unknown>> | null
        }

        const buildEconomyRouteState = (overrides: Partial<EconomyRouteState> = {}): EconomyRouteState => ({
            playerProfileRows: [
                {
                    id: economyPlayerProfileRowId,
                    _upl_version: 1,
                    owner_user_id: economyUserId,
                    revision: 1,
                    state_json: JSON.stringify({
                        ownerUserId: economyUserId,
                        revision: 1,
                        selection: { avatarCode: 'robot-amber', shipModelCode: 'cargo-skiff', worldCode: 'SOL' },
                        training: { status: 'completed', currentStepId: null, completedStepIds: [] },
                        settingsConfigured: true,
                        settings: { locale: 'en', theme: 'system', cameraSensitivity: 100 },
                        operations: []
                    })
                }
            ],
            walletRows: [{ id: economyWalletRowId }],
            grantRows: [{ id: economyGrantRowId }],
            nomenclatureRows: [
                { id: economyOreRowId, code: 'ORE', name_value: 'Ore', unit_value: 'Kg', mass_per_unit: 1 },
                { id: economyFuelRowId, code: 'FUEL', name_value: 'Fuel', unit_value: 'Liter', mass_per_unit: 0.8 }
            ],
            stationRows: [{ id: economyStationRowId, name_value: 'Hub station', market_enabled: true }],
            recentOperationRows: [],
            postSourceRow: null,
            postUpdatedRow: null,
            walletProjectionRows: [{ d0: economyUserId, d1: 'CR', r0: '1000' }],
            inventoryProjectionRows: [{ d0: economyUserId, d1: 'ORE', r0: '10', r1: '0' }],
            idempotencyStored: null,
            ...overrides
        })

        const routeEconomyQueries =
            (state: EconomyRouteState) =>
            async (sql: string, params?: unknown[]): Promise<unknown[]> => {
                const statement = String(sql)

                if (statement.includes('pg_advisory_xact_lock')) return []
                if (statement.includes('information_schema.tables') && params?.[1] === '_app_playcanvas_manifests') {
                    return [{ exists: true }]
                }
                if (statement.includes(`FROM "${economySchemaName}"."_app_playcanvas_manifests"`)) {
                    return [economyRuntimeManifestRow]
                }

                if (statement.includes('INSERT INTO')) {
                    if (statement.includes('obj_economy_idempotency')) return [{ id: '018f8a78-7b8f-7c1d-a111-22223333471d' }]
                    if (statement.includes(`."wallet"`)) return [{ id: economyWalletRowId }]
                    if (statement.includes(`."operation"`)) return [{ id: economyOperationRowId }]
                    if (statement.includes('."led_')) return [{ id: '018f8a78-7b8f-7c1d-a111-22223333471e' }]
                    return []
                }

                if (statement.includes('._app_constants')) return economyConstants

                if (statement.includes('_app_objects')) {
                    if (statement.includes("kind = 'set'")) return [{ id: economySetId }]
                    if (statement.includes("NOT IN ('hub', 'set'")) {
                        const row = economyObjectRows[String(params?.[0])]
                        return row ? [row] : []
                    }
                    if (statement.includes('ledgerSchema')) {
                        if (statement.includes('id = $1')) {
                            if (params?.[0] === economyWalletLedgerId) return [economyWalletLedgerRow]
                            if (params?.[0] === economyInventoryLedgerId) return [economyInventoryLedgerRow]
                            return []
                        }
                        return [economyWalletLedgerRow, economyInventoryLedgerRow]
                    }
                    if (statement.includes('LOWER(') && statement.includes("kind = 'object'")) {
                        const row = economyObjectRows[String(params?.[0])]
                        return row ? [row] : []
                    }
                    return []
                }

                if (statement.includes('_app_components')) {
                    const componentObjectId = String(params?.[0] ?? '')
                    if (economyLedgerAttrs[componentObjectId]) return economyLedgerAttrs[componentObjectId]
                    if (statement.includes('object_id = ANY')) {
                        const requested = (params?.[0] as string[]) ?? []
                        return [
                            ...(economyLedgerAttrs[economyWalletLedgerId] ?? []).map((cmp) => ({
                                ...cmp,
                                object_id: economyWalletLedgerId
                            })),
                            ...(economyLedgerAttrs[economyInventoryLedgerId] ?? []).map((cmp) => ({
                                ...cmp,
                                object_id: economyInventoryLedgerId
                            }))
                        ].filter((cmp) => requested.includes(String(cmp.object_id)))
                    }
                    return economyAttrsByObjectId[componentObjectId] ?? []
                }

                if (statement.includes('._app_values')) {
                    if (statement.includes('id = $1') && statement.includes('object_id = $2')) return [{ id: String(params?.[0]) }]
                    if (statement.includes('object_id = $1')) {
                        const requestedCodename = String(params?.[1] ?? '').toLowerCase()
                        return (economyEnumValues[String(params?.[0])] ?? []).filter(
                            (value) => String(value.codename).toLowerCase() === requestedCodename
                        )
                    }
                    if (statement.includes('id = ANY')) {
                        const requested = (params?.[0] as string[]) ?? []
                        return Object.values(economyEnumValues)
                            .flat()
                            .filter((value) => requested.includes(String(value.id)))
                    }
                    return []
                }

                if (statement.includes('information_schema.columns')) return []

                if (statement.includes(`FROM "${economySchemaName}"."led_wallet"`)) return state.walletProjectionRows
                if (statement.includes(`FROM "${economySchemaName}"."led_inventory"`)) return state.inventoryProjectionRows

                if (statement.includes(`UPDATE "${economySchemaName}"."operation"`))
                    return state.postUpdatedRow ? [state.postUpdatedRow] : []

                if (statement.includes(`FROM "${economySchemaName}"."wallet"`)) return state.walletRows

                if (statement.includes(`FROM "${economySchemaName}"."nomenclature"`)) {
                    const requestedCodes = (params?.[0] as string[]) ?? []
                    return state.nomenclatureRows.filter((row) => requestedCodes.includes(String(row.code)))
                }

                if (statement.includes(`FROM "${economySchemaName}"."station"`)) return state.stationRows

                if (statement.includes(`FROM "${economySchemaName}"."mmoomm_player_profile"`)) return state.playerProfileRows

                if (statement.includes(`FROM "${economySchemaName}"."operation"`)) {
                    if (statement.includes('FOR UPDATE')) return state.postSourceRow ? [state.postSourceRow] : []
                    if (statement.includes('SELECT *')) return state.postSourceRow ? [state.postSourceRow] : []
                    if (statement.includes('AS operation_type')) return state.recentOperationRows
                    return state.grantRows
                }

                if (statement.includes('obj_economy_idempotency')) {
                    if (statement.includes('DELETE FROM')) return []
                    return state.idempotencyStored ?? []
                }

                return []
            }

        const buildEconomyApp = (dataSource: ReturnType<typeof buildDataSource>['dataSource'], userId = economyUserId) => {
            const app = express()
            app.use(express.json())
            app.locals.productRuntimeAdapterRegistry = createEconomyProductRuntimeAdapterRegistry()
            const economyAuth: RequestHandler = (req, _res, next) => {
                if (userId) {
                    ;(req as Request & { user?: { id: string } }).user = { id: userId }
                }
                next()
            }
            app.use(
                '/applications',
                createApplicationsRoutes(economyAuth, () => dataSource, mockRateLimiter, mockRateLimiter)
            )
            app.use(errorHandler)
            return app
        }

        const buildEconomyHarness = (
            state: EconomyRouteState,
            role: 'owner' | 'member' = 'owner',
            settings: Record<string, unknown> = {}
        ) => {
            const { dataSource, applicationRepo, applicationUserRepo } = buildDataSource()
            applicationUserRepo.findOne.mockResolvedValue({
                userId: economyUserId,
                applicationId: economyApplicationId,
                role
            })
            applicationRepo.findOne.mockResolvedValue({
                id: economyApplicationId,
                schemaName: economySchemaName,
                workspacesEnabled: false,
                settings
            })
            ;(dataSource.manager.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) =>
                routeEconomyQueries(state)(sql, params)
            )
            const dispatchSpy = jest.spyOn(RuntimeModulesService.prototype, 'dispatchLifecycleEvent').mockResolvedValue([])
            return { dataSource, applicationRepo, applicationUserRepo, dispatchSpy }
        }

        afterEach(() => {
            mockDescribeFlightContext.mockReset()
        })

        it('returns the server-scoped economy summary with wallet, cargo, market, operations and station', async () => {
            mockDescribeFlightContext.mockResolvedValue({
                position: { x: 0, y: 0, z: 0 },
                stations: [{ id: economyStationRowId, position: { x: 5, y: 0, z: 0 } }]
            })
            const state = buildEconomyRouteState({
                recentOperationRows: [
                    {
                        id: economyOperationRowId,
                        operation_type: economySellTypeId,
                        quantity: 5,
                        unit_price: 10,
                        occurred_at: new Date('2026-05-08T00:00:00.000Z'),
                        _upl_created_at: new Date('2026-05-08T00:00:00.000Z')
                    }
                ]
            })
            const { dataSource, dispatchSpy } = buildEconomyHarness(state)
            const app = buildEconomyApp(dataSource)

            const response = await request(app).get(`/applications/${economyApplicationId}/runtime/economy/summary`).expect(200)

            expect(response.body).toMatchObject({
                wallet: { currency: 'CR', balance: 1000 },
                cargo: [{ nomenclatureCode: 'ORE', nomenclatureName: 'Ore', quantity: 10, unit: 'Kg', massKg: 10 }],
                capacity: { usedKg: 10, maxKg: 100 },
                market: [
                    { nomenclatureCode: 'ORE', nomenclatureName: 'Ore', side: 'sell', price: 10, unit: 'Kg' },
                    { nomenclatureCode: 'FUEL', nomenclatureName: 'Fuel', side: 'buy', price: 5, unit: 'Liter' }
                ],
                operations: [{ id: economyOperationRowId, type: 'Sell', quantity: 5, total: 50 }],
                atStation: true,
                stationName: 'Hub station'
            })
            // The D11 bootstrap probed for the existing grant instead of creating one.
            expect(dispatchSpy).not.toHaveBeenCalled()
        })

        it('executes a sell through the shared posting core and returns the TZ §8.2 trade response', async () => {
            mockDescribeFlightContext.mockResolvedValue({
                position: { x: 0, y: 0, z: 0 },
                stations: [{ id: economyStationRowId, position: { x: 5, y: 0, z: 0 } }]
            })
            const state = buildEconomyRouteState({
                postSourceRow: { id: economyOperationRowId, _app_record_state: 'draft', _upl_locked: false, _upl_version: 1 },
                postUpdatedRow: { id: economyOperationRowId, _app_record_state: 'posted', _upl_version: 1 }
            })
            const { dataSource, dispatchSpy } = buildEconomyHarness(state)
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE', quantity: 5 })
                .expect(200)

            expect(response.body).toMatchObject({
                operationId: economyOperationRowId,
                walletBalance: 1000,
                cargo: [{ nomenclatureCode: 'ORE', quantity: 10, unit: 'Kg', massKg: 10, nomenclatureName: 'Ore' }]
            })
            const insertCall = (dataSource.manager.query as jest.Mock).mock.calls.find(([sql]) =>
                String(sql).includes(`INSERT INTO "${economySchemaName}"."operation"`)
            )
            expect(insertCall).toBeDefined()
            expect(insertCall?.[1]).toContain(economySellTypeId)
            expect(insertCall?.[1]).toContain(10) // server-side OrePricePerKg
            expect(dispatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    attachmentId: economyOperationObjectId,
                    payload: expect.objectContaining({ eventName: 'beforePost' })
                })
            )
        })

        it('rejects trade bodies that fail the strict schema with 400', async () => {
            const { dataSource } = buildEconomyHarness(buildEconomyRouteState())
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE' })
                .expect(400)

            expect(response.body.error).toBe('Invalid trade payload')
            expect(response.body.details).toBeDefined()
        })

        it('rejects client-supplied server-owned economic fields with 422 before any DB work', async () => {
            const { dataSource } = buildEconomyHarness(buildEconomyRouteState())
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE', quantity: 5, ownerKey: economyUserId, price: 1 })
                .expect(422)

            expect(response.body).toMatchObject({
                error: 'Trade payload contains server-owned fields',
                code: 'ECONOMY_INVALID_QUANTITY'
            })
            expect(dataSource.manager.query).not.toHaveBeenCalled()
        })

        it('requires an authenticated user for economy trades', async () => {
            const { dataSource } = buildEconomyHarness(buildEconomyRouteState())
            const app = buildEconomyApp(dataSource, '')
            await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE', quantity: 5 })
                .expect(401, { error: 'Unauthorized' })
        })

        it('rejects economy trades without the editContent permission', async () => {
            mockDescribeFlightContext.mockResolvedValue({
                position: { x: 0, y: 0, z: 0 },
                stations: [{ id: economyStationRowId, position: { x: 5, y: 0, z: 0 } }]
            })
            const { dataSource } = buildEconomyHarness(buildEconomyRouteState(), 'member')
            const app = buildEconomyApp(dataSource)

            await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE', quantity: 5 })
                .expect(403, { error: 'Insufficient permissions for this action' })
        })

        it('rejects trades away from any station with 409 ECONOMY_NOT_AT_STATION', async () => {
            mockDescribeFlightContext.mockResolvedValue(null)
            const { dataSource } = buildEconomyHarness(buildEconomyRouteState())
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE', quantity: 5 })
                .expect(409)

            expect(response.body).toMatchObject({ code: 'ECONOMY_NOT_AT_STATION' })
            expect((dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO'))).toBe(false)
        })

        it('rejects trades at a station whose market is disabled with 409 ECONOMY_MARKET_DISABLED', async () => {
            mockDescribeFlightContext.mockResolvedValue({
                position: { x: 0, y: 0, z: 0 },
                stations: [{ id: economyStationRowId, position: { x: 5, y: 0, z: 0 } }]
            })
            const state = buildEconomyRouteState({
                stationRows: [{ id: economyStationRowId, name_value: 'Closed hub', market_enabled: false }]
            })
            const { dataSource } = buildEconomyHarness(state)
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .send({ nomenclatureCode: 'ORE', quantity: 5 })
                .expect(409)

            expect(response.body).toMatchObject({ code: 'ECONOMY_MARKET_DISABLED' })
            expect((dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO'))).toBe(false)
        })

        it('rejects a reused Idempotency-Key with a different payload as 409 ECONOMY_IDEMPOTENCY_CONFLICT', async () => {
            mockDescribeFlightContext.mockResolvedValue({
                position: { x: 0, y: 0, z: 0 },
                stations: [{ id: economyStationRowId, position: { x: 5, y: 0, z: 0 } }]
            })
            const replayState = buildEconomyRouteState({
                idempotencyStored: [
                    {
                        bodyFingerprint: fingerprintEconomyTradeBody('sell', { nomenclatureCode: 'ORE', quantity: 5 }, null),
                        response: { operationId: economyOperationRowId, walletBalance: 1000, cargo: [] },
                        statusCode: 200,
                        expiresAt: new Date(Date.now() + 60_000).toISOString()
                    }
                ]
            })
            const { dataSource } = buildEconomyHarness(replayState)
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .set('Idempotency-Key', '018f8a78-7b8f-7c1d-a111-2222333346d5')
                .send({ nomenclatureCode: 'ORE', quantity: 6 })
                .expect(409)

            expect(response.body).toMatchObject({ code: 'ECONOMY_IDEMPOTENCY_CONFLICT' })
            expect(
                (dataSource.manager.query as jest.Mock).mock.calls.some(([sql]) =>
                    String(sql).includes(`INSERT INTO "${economySchemaName}"."operation"`)
                )
            ).toBe(false)
        })

        it('replays a stored response for the same Idempotency-Key without re-executing the trade', async () => {
            mockDescribeFlightContext.mockResolvedValue({
                position: { x: 0, y: 0, z: 0 },
                stations: [{ id: economyStationRowId, position: { x: 5, y: 0, z: 0 } }]
            })
            const tradeBody = { nomenclatureCode: 'ORE', quantity: 5 }
            const storedResponse = { operationId: economyOperationRowId, walletBalance: 1000, cargo: [] }
            const idempotencyKey = '018f8a78-7b8f-7c1d-a111-2222333346d5'

            const firstState = buildEconomyRouteState({
                postSourceRow: { id: economyOperationRowId, _app_record_state: 'draft', _upl_locked: false, _upl_version: 1 },
                postUpdatedRow: { id: economyOperationRowId, _app_record_state: 'posted', _upl_version: 1 }
            })
            const first = buildEconomyHarness(firstState)
            const firstApp = buildEconomyApp(first.dataSource)

            const firstResponse = await request(firstApp)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .set('Idempotency-Key', idempotencyKey)
                .send(tradeBody)
                .expect(200)
            expect(firstResponse.body).toMatchObject({ operationId: economyOperationRowId })
            const storedResponses = (first.dataSource.manager.query as jest.Mock).mock.calls.filter(
                ([sql]) => String(sql).includes('INSERT INTO') && String(sql).includes('obj_economy_idempotency')
            )
            expect(storedResponses).toHaveLength(2)
            expect(storedResponses.map(([, parameters]) => parameters[3])).toEqual(
                expect.arrayContaining([hashEconomyIdempotencyKey(idempotencyKey, null), hashLegacyEconomyIdempotencyKey(idempotencyKey)])
            )

            const replayState = buildEconomyRouteState({
                idempotencyStored: [
                    {
                        bodyFingerprint: fingerprintEconomyTradeBody('sell', tradeBody, null),
                        response: storedResponse,
                        statusCode: 200,
                        expiresAt: new Date(Date.now() + 60_000).toISOString()
                    }
                ]
            })
            const replay = buildEconomyHarness(replayState)
            const replayApp = buildEconomyApp(replay.dataSource)

            const replayResponse = await request(replayApp)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .set('Idempotency-Key', idempotencyKey)
                .send(tradeBody)
                .expect(200)

            expect(replayResponse.body).toEqual(storedResponse)
            expect(
                (replay.dataSource.manager.query as jest.Mock).mock.calls.filter(([sql]) =>
                    String(sql).includes(`INSERT INTO "${economySchemaName}"."operation"`)
                )
            ).toHaveLength(0)
        })

        it('rejects a malformed Idempotency-Key header with 400', async () => {
            const { dataSource } = buildEconomyHarness(buildEconomyRouteState())
            const app = buildEconomyApp(dataSource)

            const response = await request(app)
                .post(`/applications/${economyApplicationId}/runtime/economy/sell`)
                .set('Idempotency-Key', 'not-a-uuid')
                .send({ nomenclatureCode: 'ORE', quantity: 5 })
                .expect(400)

            expect(response.body).toMatchObject({ error: 'Invalid Idempotency-Key header format', code: 'ECONOMY_IDEMPOTENCY_KEY_INVALID' })
        })
    })
})
