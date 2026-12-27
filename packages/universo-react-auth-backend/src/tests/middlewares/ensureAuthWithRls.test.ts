import type { NextFunction, Request, Response } from 'express'

jest.mock('../../middlewares/ensureAuth', () => ({
    ensureAuth: jest.fn((_req: Request, _res: Response, next: NextFunction) => next())
}))

jest.mock('../../utils/rlsContext', () => ({
    applyRlsContext: jest.fn()
}))

jest.mock('@universo-react/utils', () => {
    const manager = jest.requireActual('../../../../universo-react-utils/src/database/manager')
    const errors = jest.requireActual('../../../../universo-react-utils/src/database/errors')
    const publicGetPatterns = [
        /^\/api\/v1\/locales\/(?:content|ui)\/?$/,
        /^\/api\/v1\/public\/metahub\/[a-z0-9-]{1,100}(?:\/tree-entities|\/tree-entity\/[^/]+(?:\/objects|\/object\/[^/]+(?:\/(?:components|records|record\/[^/]+))?)?)?\/?$/
    ]
    const publicPathPatterns = [
        /^\/api\/v1\/ping/,
        /^\/api\/v1\/metahub\/[^/]+\/packages\/[^/]+\/editor-artifact-token\/[^/]+\//,
        /^\/api\/v1\/public\/applications\/[^/]+\/runtime\/widgets\/[^/]+\/interpretation-network$/,
        /^\/api\/v1\/public\/applications\/[^/]+\/attribution\/[A-Za-z0-9_-]{22}$/
    ]

    return {
        ...manager,
        isDatabaseConnectTimeoutError: errors.isDatabaseConnectTimeoutError,
        isWhitelistedApiPath: (path: string, method?: string) => {
            const pathname = path.split('?')[0]
            if (publicGetPatterns.some((pattern) => pattern.test(pathname))) return method?.toUpperCase() === 'GET'
            return publicPathPatterns.some((pattern) => pattern.test(path))
        }
    }
})

jest.mock('@universo-react/utils/database', () => jest.requireActual('../../../../universo-react-utils/src/database/statementTimeout'))

jest.mock('@universo-react/database', () => ({
    convertPgBindings: jest.requireActual('../../../../universo-react-database/src/pgBindings').convertPgBindings,
    createKnexExecutor: jest.requireActual('../../../../universo-react-database/src/knexExecutor').createKnexExecutor,
    releaseKnexConnection: async (
        knex: { client: { releaseConnection: (connection: unknown) => Promise<void> } },
        connection: unknown,
        options?: { discard?: boolean }
    ) => {
        if (options?.discard && connection && typeof connection === 'object') {
            ;(connection as { __knex__disposed?: string }).__knex__disposed = 'Connection transaction state is unknown'
        }
        await knex.client.releaseConnection(connection)
    },
    runInRlsOperationScope: jest.requireActual('../../../../universo-react-database/src/rlsOperationScope').runInRlsOperationScope,
    createRlsExecutor: jest.fn(() => ({
        query: jest.fn(),
        transaction: jest.fn(),
        isReleased: jest.fn(() => false)
    }))
}))

import { ensureAuth } from '../../middlewares/ensureAuth'
import { createRlsExecutor } from '@universo-react/database'
import { applyRlsContext } from '../../utils/rlsContext'
import {
    createEnsureAuthWithRls,
    waitForRlsRequestTransactionCleanup,
    type RequestWithDbContext
} from '../../middlewares/ensureAuthWithRls'

const mockedEnsureAuth = ensureAuth as jest.MockedFunction<typeof ensureAuth>
const mockedCreateRlsExecutor = createRlsExecutor as jest.MockedFunction<typeof createRlsExecutor>
const mockedApplyRlsContext = applyRlsContext as jest.MockedFunction<typeof applyRlsContext>

const createResponse = () => {
    const eventHandlers = new Map<string, Array<() => Promise<void> | void>>()
    const res = {
        once: jest.fn((event: string, handler: () => Promise<void> | void) => {
            const handlers = eventHandlers.get(event) ?? []
            handlers.push(handler)
            eventHandlers.set(event, handlers)
            return res
        }),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        end: jest.fn(),
        headersSent: false,
        writableFinished: false,
        statusCode: 200,
        setHeader: jest.fn(),
        removeHeader: jest.fn(),
        destroy: jest.fn(),
        emit: async (event: string) => {
            if (event === 'finish') res.writableFinished = true
            for (const handler of eventHandlers.get(event) ?? []) await handler()
        }
    }

    return res as unknown as Response & {
        once: jest.Mock
        status: jest.Mock
        json: jest.Mock
        end: jest.Mock
        headersSent: boolean
        writableFinished: boolean
        statusCode: number
        setHeader: jest.Mock
        removeHeader: jest.Mock
        destroy: jest.Mock
        emit: (event: string) => Promise<void>
    }
}

describe('createEnsureAuthWithRls', () => {
    beforeEach(() => {
        mockedEnsureAuth.mockImplementation((_req, _res, next) => next())
    })

    afterEach(() => {
        jest.clearAllMocks()
    })

    it('skips auth and RLS for whitelisted API paths', async () => {
        const next = jest.fn()
        const getKnex = jest.fn()
        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/v1/ping',
            url: '/api/v1/ping',
            path: '/api/v1/ping',
            method: 'GET'
        } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).toHaveBeenCalledTimes(1)
        expect(mockedEnsureAuth).not.toHaveBeenCalled()
        expect(getKnex).not.toHaveBeenCalled()
    })

    it.each(['/api/v1/locales/content', '/api/v1/public/metahub/my-project/tree-entities'])(
        'skips auth and RLS for anonymous GET %s requests across both auth middleware layers',
        async (originalUrl) => {
            const next = jest.fn()
            const getKnex = jest.fn()
            const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
            const req = { originalUrl, url: originalUrl, path: originalUrl, method: 'GET' } as unknown as Request
            const res = createResponse()

            await middleware(req, res, next)

            expect(next).toHaveBeenCalledTimes(1)
            expect(mockedEnsureAuth).not.toHaveBeenCalled()
            expect(getKnex).not.toHaveBeenCalled()
        }
    )

    it('keeps state-changing requests to public content routes behind authentication', async () => {
        const next = jest.fn()
        const getKnex = jest.fn()
        mockedEnsureAuth.mockImplementationOnce(() => undefined)
        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const originalUrl = '/api/v1/public/metahub/my-project/tree-entities'
        const req = { originalUrl, url: originalUrl, path: originalUrl, method: 'POST' } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(mockedEnsureAuth).toHaveBeenCalledTimes(1)
        expect(next).not.toHaveBeenCalled()
        expect(getKnex).not.toHaveBeenCalled()
    })

    it('skips auth and RLS for the exact public Interpretation Network data endpoint', async () => {
        const next = jest.fn()
        const getKnex = jest.fn()
        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const originalUrl =
            '/api/v1/public/applications/suzdal/runtime/widgets/interpretation-workspace/interpretation-network?locale=ru&view=structures'
        const req = { originalUrl, url: originalUrl, path: originalUrl.split('?')[0], method: 'GET' } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).toHaveBeenCalledTimes(1)
        expect(mockedEnsureAuth).not.toHaveBeenCalled()
        expect(getKnex).not.toHaveBeenCalled()
    })

    it('skips auth and RLS for the public Messenger attribution endpoint', async () => {
        const next = jest.fn()
        const getKnex = jest.fn()
        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const originalUrl = `/api/v1/public/applications/meridian-73/attribution/${'A'.repeat(22)}`
        const req = { originalUrl, url: originalUrl, path: originalUrl, method: 'GET' } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).toHaveBeenCalledTimes(1)
        expect(mockedEnsureAuth).not.toHaveBeenCalled()
        expect(getKnex).not.toHaveBeenCalled()
    })

    it('does not include signed public route tokens in RLS debug logs', async () => {
        const previousDebugSetting = process.env.AUTH_RLS_DEBUG
        process.env.AUTH_RLS_DEBUG = 'true'
        const debugLog = jest.spyOn(console, 'log').mockImplementation(() => undefined)

        try {
            let debugMiddleware!: typeof createEnsureAuthWithRls
            jest.isolateModules(() => {
                debugMiddleware = (require('../../middlewares/ensureAuthWithRls') as typeof import('../../middlewares/ensureAuthWithRls'))
                    .createEnsureAuthWithRls
            })

            const next = jest.fn()
            const signedToken = 'signed-artifact-token-must-not-appear-in-logs'
            const originalUrl = `/api/v1/metahub/hub-1/packages/package-1/editor-artifact-token/${signedToken}/artifact?signature=query-secret`
            const req = {
                originalUrl,
                url: originalUrl,
                path: originalUrl,
                method: 'GET'
            } as unknown as Request
            const res = createResponse()

            await debugMiddleware({ getKnex: jest.fn() as never })(req, res, next)

            expect(next).toHaveBeenCalledTimes(1)
            expect(debugLog).toHaveBeenCalledWith('[RLS] Whitelisted request - skipping auth/RLS', { method: 'GET' })
            expect(JSON.stringify(debugLog.mock.calls)).not.toContain(signedToken)
            expect(JSON.stringify(debugLog.mock.calls)).not.toContain('query-secret')
        } finally {
            debugLog.mockRestore()
            if (previousDebugSetting === undefined) delete process.env.AUTH_RLS_DEBUG
            else process.env.AUTH_RLS_DEBUG = previousDebugSetting
        }
    })

    it('reuses an existing active request db context', async () => {
        const next = jest.fn()
        const getKnex = jest.fn()
        const middleware = createEnsureAuthWithRls({
            getKnex: getKnex as never,
            resolveTransactionIsolation: (request) =>
                (request.originalUrl || '').split('?')[0]?.endsWith('/applications/suite-archive/export') ? 'repeatable-read' : undefined
        })
        const req = {
            originalUrl: '/api/v1/applications/suite-archive/export?download=1',
            url: '/api/v1/applications/suite-archive/export?download=1',
            path: '/api/v1/applications/suite-archive/export',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' },
            dbContext: {
                session: { query: jest.fn(), isReleased: jest.fn(() => false) },
                executor: { query: jest.fn(), transaction: jest.fn() },
                isReleased: jest.fn(() => false),
                release: jest.fn()
            }
        } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).toHaveBeenCalledTimes(1)
        expect(getKnex).not.toHaveBeenCalled()
    })

    it('returns 401 when the authenticated request has no access token', async () => {
        const next = jest.fn()
        const getKnex = jest.fn()
        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: {} },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(res.status).toHaveBeenCalledWith(401)
        expect(res.json).toHaveBeenCalledWith({ error: 'Unauthorized: Missing access token' })
        expect(next).not.toHaveBeenCalled()
        expect(getKnex).not.toHaveBeenCalled()
    })

    it('applies RLS context and releases the pinned connection on finish exactly once', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-1' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockImplementation(function () {
            return Promise.resolve({ rows: [] })
        })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn()
        let markConnectionReleased!: () => void
        const connectionReleased = new Promise<void>((resolve) => {
            markConnectionReleased = resolve
        })
        releaseConnection.mockImplementation(async () => markConnectionReleased())
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        const executor = {
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        }
        mockedCreateRlsExecutor.mockReturnValue(executor as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({
            getKnex: getKnex as never,
            resolveTransactionIsolation: (request) =>
                (request.originalUrl || '').split('?')[0]?.endsWith('/applications/suite-archive/export') ? 'repeatable-read' : undefined
        })
        const req = {
            originalUrl: '/api/v1/applications/suite-archive/export?download=1',
            url: '/api/v1/applications/suite-archive/export?download=1',
            path: '/api/v1/applications/suite-archive/export',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: unknown }
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).toHaveBeenCalledTimes(1)
        expect(mockedApplyRlsContext).toHaveBeenCalledWith(expect.objectContaining({ query: expect.any(Function) }), 'token')
        // Should pass { inTransaction: true } since we wrapped in BEGIN
        expect(mockedCreateRlsExecutor).toHaveBeenCalledWith(
            getKnex.mock.results[0].value,
            connection,
            expect.objectContaining({
                inTransaction: true,
                isConnectionUnavailable: expect.any(Function),
                runWithConnectionLease: expect.any(Function)
            })
        )
        expect(req.dbContext).toEqual(expect.objectContaining({ executor }))

        // Verify BEGIN and SET LOCAL were called during setup
        expect(rawCalls).toContain('BEGIN')
        expect(rawCalls).toContain('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        expect(rawCalls.indexOf('BEGIN')).toBeLessThan(rawCalls.indexOf('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'))
        expect(rawCalls.indexOf('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')).toBeLessThan(
            rawCalls.indexOf("SET LOCAL statement_timeout TO '30000ms'")
        )
        expect(rawCalls).toContain("SET LOCAL statement_timeout TO '30000ms'")

        await res.emit('finish')
        await res.emit('close')
        await connectionReleased
        await new Promise<void>((resolve) => setImmediate(resolve))

        // Verify COMMIT is called during cleanup (no more set_config reset needed)
        expect(rawCalls).toContain('COMMIT')
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect(req.dbContext).toBeUndefined()
    })

    it('converts PostgreSQL-style $1 bindings for applyRlsContext queries on the pinned session', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-3' }
        const rawCalls: Array<{ sql: string; bindings?: unknown[] }> = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string, bindings?: unknown[]) => {
            rawCalls.push({ sql, bindings })
            return { connection: connectionRaw }
        })
        const releaseConnection = jest.fn()
        let markConnectionReleased!: () => void
        const connectionReleased = new Promise<void>((resolve) => {
            markConnectionReleased = resolve
        })
        releaseConnection.mockImplementation(async () => markConnectionReleased())
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))

        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockImplementation(async (session) => {
            await session.query("SELECT set_config('request.jwt.claims', $1::text, true)", ['{"sub":"user-1"}'])
        })

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).toHaveBeenCalledTimes(1)
        expect(rawCalls).toContainEqual({
            sql: "SELECT set_config('request.jwt.claims', ?::text, true)",
            bindings: ['{"sub":"user-1"}']
        })

        await res.emit('finish')
        await connectionReleased
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('commits the request transaction before sending the response body', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-response-barrier' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: unknown }
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: () => void
        const responseSent = new Promise<void>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation(() => {
            markResponseSent()
            return res
        })

        await middleware(req, res, next)
        res.end('committed body')

        expect(originalEnd).not.toHaveBeenCalled()
        expect(rawCalls).not.toContain('COMMIT')

        await responseSent
        expect(originalEnd).toHaveBeenCalledWith('committed body')
        expect(rawCalls).toContain('COMMIT')
        await res.emit('finish')
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('preserves the successful response when releasing a confirmed committed connection fails', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-release-after-commit-failure' }
        const rawCalls: string[] = []
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: jest.fn(async () => ({ rows: [] })) }
        })
        const releaseFailure = new Error('pool release failed')
        const releaseConnection = jest.fn(async () => {
            throw releaseFailure
        })
        const knex = {
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: jest.fn(() => knex) as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as RequestWithDbContext
        const res = createResponse()
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        res.end.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })
        const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined)

        try {
            await middleware(req, res, next)
            res.end('committed success body')

            await expect(responseSent).resolves.toBe('committed success body')
            expect(rawCalls).toContain('COMMIT')
            expect(res.statusCode).toBe(200)
            expect(releaseConnection).toHaveBeenCalledTimes(1)
            expect(releaseConnection).toHaveBeenCalledWith(connection)
            expect(errorLog).toHaveBeenCalledWith('[RLS] Error releasing connection after confirmed commit', {
                method: 'POST',
                errorType: 'Error'
            })
        } finally {
            errorLog.mockRestore()
        }
    })

    it('finalizes request hooks after the outer COMMIT and after releasing the pinned connection', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-outcome-hooks' }
        const order: string[] = []
        const rawCalls: string[] = []
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: jest.fn(async () => ({ rows: [] })) }
        })
        const releaseConnection = jest.fn(async () => {
            order.push('release')
        })
        const knex = {
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }
        const { createRlsExecutor: actualCreateRlsExecutor } = jest.requireActual(
            '../../../../universo-react-database/src/knexExecutor'
        ) as typeof import('@universo-react/database')
        mockedCreateRlsExecutor.mockImplementation((_knex, pinnedConnection, executorOptions) =>
            actualCreateRlsExecutor(knex as never, pinnedConnection, executorOptions)
        )
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: jest.fn(() => knex) as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as RequestWithDbContext
        const res = createResponse()
        let markResponseSent!: () => void
        const responseSent = new Promise<void>((resolve) => {
            markResponseSent = resolve
        })
        res.end.mockImplementation(() => {
            markResponseSent()
            return res
        })

        await middleware(req, res, next)
        const hook = jest.fn((outcome) => {
            order.push('hook')
            expect(outcome.recoveryExecutor).toEqual(expect.objectContaining({ query: expect.any(Function) }))
        })
        await req.dbContext!.executor.transaction(async (tx) => {
            tx.registerTransactionOutcomeHook?.(hook, 'request:asset-1')
        })
        expect(hook).not.toHaveBeenCalled()

        res.end('success body')
        await responseSent

        expect(rawCalls).toContain('COMMIT')
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({ status: 'committed' }))
        expect(order).toEqual(['release', 'hook'])
    })

    it('preserves a success response when committed request outcome hooks fail', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-outcome-hook-failure' }
        const raw = jest.fn(() => ({ connection: jest.fn(async () => ({ rows: [] })) }))
        const releaseConnection = jest.fn(async () => undefined)
        const knex = {
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }
        const { createRlsExecutor: actualCreateRlsExecutor } = jest.requireActual(
            '../../../../universo-react-database/src/knexExecutor'
        ) as typeof import('../../../../universo-react-database/src/knexExecutor')
        mockedCreateRlsExecutor.mockImplementation((_knex, pinnedConnection, executorOptions) =>
            actualCreateRlsExecutor(knex as never, pinnedConnection, executorOptions)
        )
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: jest.fn(() => knex) as never })
        const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as RequestWithDbContext
        const res = createResponse()
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        res.end.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        const hookFailure = new Error('file compensation failed')
        const hook = jest.fn(() => {
            throw hookFailure
        })
        req.dbContext!.executor.registerTransactionOutcomeHook?.(hook, 'request:failed-compensation')
        res.end('success body')

        await expect(responseSent).resolves.toBe('success body')
        expect(raw).toHaveBeenCalledWith('COMMIT')
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({ status: 'committed' }))
        expect(res.statusCode).toBe(200)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect(errorLog).toHaveBeenCalledWith('[Database] Transaction outcome hooks failed after confirmed commit', {
            failureCount: 1,
            errorTypes: ['Error']
        })
        errorLog.mockRestore()
    })

    it('finalizes request hooks as rolled back after the outer ROLLBACK', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-request-rollback-hooks' }
        const rawCalls: string[] = []
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: jest.fn(async () => ({ rows: [] })) }
        })
        const releaseConnection = jest.fn(async () => undefined)
        const knex = {
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }
        const { createRlsExecutor: actualCreateRlsExecutor } = jest.requireActual(
            '../../../../universo-react-database/src/knexExecutor'
        ) as typeof import('../../../../universo-react-database/src/knexExecutor')
        mockedCreateRlsExecutor.mockImplementation((_knex, pinnedConnection, executorOptions) =>
            actualCreateRlsExecutor(knex as never, pinnedConnection, executorOptions)
        )
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: jest.fn(() => knex) as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as RequestWithDbContext
        const res = createResponse()
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        res.end.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        const hook = jest.fn()
        req.dbContext!.executor.registerTransactionOutcomeHook?.(hook, 'request:rollback-1')
        res.statusCode = 409
        res.end('{"error":"Conflict"}')
        await expect(responseSent).resolves.toBe('{"error":"Conflict"}')

        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({ status: 'rolled_back' }))
    })

    it('finalizes request hooks as unknown when COMMIT fails even if fallback ROLLBACK succeeds', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-outcome-unknown' }
        const commitFailure = new Error('commit response lost')
        const rawCalls: string[] = []
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return {
                connection: jest.fn(async () => {
                    if (sql === 'COMMIT') throw commitFailure
                    return { rows: [] }
                })
            }
        })
        const releaseConnection = jest.fn()
        const knex = {
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }
        const { createRlsExecutor: actualCreateRlsExecutor } = jest.requireActual(
            '../../../../universo-react-database/src/knexExecutor'
        ) as typeof import('@universo-react/database')
        mockedCreateRlsExecutor.mockImplementation((_knex, pinnedConnection, executorOptions) =>
            actualCreateRlsExecutor(knex as never, pinnedConnection, executorOptions)
        )
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: jest.fn(() => knex) as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as RequestWithDbContext
        const res = createResponse()
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        res.end.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        const hook = jest.fn()
        await req.dbContext!.executor.transaction(async (tx) => {
            tx.registerTransactionOutcomeHook?.(hook)
        })
        res.end('success body')
        await expect(responseSent).resolves.toBe('{"error":"Database transaction failed"}')

        expect(rawCalls).toContain('COMMIT')
        expect(rawCalls).toContain('ROLLBACK')
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({ status: 'unknown', error: commitFailure }))
        expect(res.statusCode).toBe(500)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('rolls back work admitted before a client disconnect and suppresses the buffered success body', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-disconnect-during-drain' }
        const rawCalls: string[] = []
        let markSlowQueryStarted!: () => void
        let resolveSlowQuery!: (result: { rows: unknown[] }) => void
        let markConnectionReleased!: () => void
        const slowQueryStarted = new Promise<void>((resolve) => {
            markSlowQueryStarted = resolve
        })
        const slowQuery = new Promise<{ rows: unknown[] }>((resolve) => {
            resolveSlowQuery = resolve
        })
        const connectionReleased = new Promise<void>((resolve) => {
            markConnectionReleased = resolve
        })
        const connectionRaw = jest.fn((sql: string) => {
            if (sql === 'SELECT delayed') {
                markSlowQueryStarted()
                return slowQuery
            }
            return Promise.resolve({ rows: [] })
        })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn(async () => markConnectionReleased())
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: { session: { query: (sql: string) => Promise<unknown[]> } } }
        const res = createResponse()
        const originalEnd = res.end

        await middleware(req, res, next)
        const inFlightQuery = req.dbContext!.session.query('SELECT delayed')
        await slowQueryStarted
        res.end('success body')
        await res.emit('close')

        expect(rawCalls).not.toContain('COMMIT')
        expect(releaseConnection).not.toHaveBeenCalled()
        resolveSlowQuery({ rows: [] })
        await inFlightQuery
        await connectionReleased
        await new Promise<void>((resolve) => setImmediate(resolve))

        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(originalEnd).not.toHaveBeenCalled()
    })

    it('rolls back and replaces a success response when an RLS query aborted the request transaction', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-aborted-transaction' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: connectionRaw }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        let executorOptions: NonNullable<Parameters<typeof createRlsExecutor>[2]> | undefined
        mockedCreateRlsExecutor.mockImplementation((_knex, _connection, options) => {
            executorOptions = options
            return {
                query: jest.fn(),
                transaction: jest.fn(),
                isReleased: jest.fn(() => false)
            } as never
        })
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        expect(executorOptions?.onOuterTransactionFailure).toEqual(expect.any(Function))
        rawCalls.length = 0
        executorOptions!.onOuterTransactionFailure!(new Error('private database error detail'))
        res.end('success body')

        await expect(responseSent).resolves.toBe('{"error":"Database transaction failed"}')
        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(res.statusCode).toBe(500)
        expect(originalEnd).not.toHaveBeenCalledWith('success body')
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('replaces a success response when a caught session SQL error aborted the request transaction', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-caught-session-query-error' }
        const failure = new Error('private statement detail')
        const rawCalls: string[] = []
        const connectionRaw = jest.fn((sql: string) =>
            sql === 'SELECT session failure' ? Promise.reject(failure) : Promise.resolve({ rows: [] })
        )
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: { session: { query: (sql: string) => Promise<unknown[]> } } }
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        await expect(req.dbContext!.session.query('SELECT session failure')).rejects.toBe(failure)
        res.end('success body')

        await expect(responseSent).resolves.toBe('{"error":"Database transaction failed"}')
        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(res.statusCode).toBe(500)
        expect(originalEnd).not.toHaveBeenCalledWith('success body')
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('preserves an ordinary client-error response while rolling back its request transaction', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-domain-conflict' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        res.statusCode = 409
        res.end('{"error":"Conflict"}')

        await expect(responseSent).resolves.toBe('{"error":"Conflict"}')
        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(res.statusCode).toBe(409)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('preserves a client error after a failed request transaction triggers rollback', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-failed-domain-transaction' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        const { createRlsExecutor: actualCreateRlsExecutor } = jest.requireActual(
            '../../../../universo-react-database/src/knexExecutor'
        ) as typeof import('@universo-react/database')
        mockedCreateRlsExecutor.mockImplementation((knex, pinnedConnection, executorOptions) =>
            actualCreateRlsExecutor(knex, pinnedConnection, executorOptions)
        )
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'POST',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as RequestWithDbContext
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        const domainFailure = new Error('domain conflict')
        await expect(req.dbContext!.executor.transaction(async () => Promise.reject(domainFailure))).rejects.toBe(domainFailure)
        res.statusCode = 409
        res.end('{"error":"Conflict"}')

        await expect(responseSent).resolves.toBe('{"error":"Conflict"}')
        expect(rawCalls.filter((sql) => sql === 'ROLLBACK')).toHaveLength(2)
        expect(rawCalls).not.toContain('COMMIT')
        expect(res.statusCode).toBe(409)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
    })

    it('sends a server error instead of a success body when request COMMIT fails', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-2' }
        const rawCalls: string[] = []
        let callCount = 0
        const connectionRaw = jest.fn().mockImplementation(function () {
            callCount++
            // The connection reset, BEGIN, and SET LOCAL succeed before COMMIT fails.
            if (callCount <= 3) return Promise.resolve({ rows: [] })
            if (callCount === 4) return Promise.reject(new Error('commit failed'))
            return Promise.resolve({ rows: [] })
        })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: connectionRaw }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: () => void
        const responseSent = new Promise<void>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation(() => {
            markResponseSent()
            return res
        })

        await middleware(req, res, next)
        res.end('success body')
        expect(originalEnd).not.toHaveBeenCalled()
        await responseSent

        expect(rawCalls).toContain('COMMIT')
        expect(rawCalls).toContain('ROLLBACK')
        expect(res.statusCode).toBe(500)
        expect(originalEnd).toHaveBeenCalledWith('{"error":"Database transaction failed"}')
        expect(originalEnd).not.toHaveBeenCalledWith('success body')
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        await res.emit('finish')
    })

    it('discards the connection when both request COMMIT and fallback ROLLBACK fail', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-commit-and-rollback-failed' } as { id: string; __knex__disposed?: string }
        const rawCalls: string[] = []
        let callCount = 0
        const connectionRaw = jest.fn().mockImplementation(function () {
            callCount++
            if (callCount <= 3) return Promise.resolve({ rows: [] })
            return Promise.reject(new Error(callCount === 4 ? 'commit failed' : 'rollback failed'))
        })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: connectionRaw }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()
        const originalEnd = res.end
        let markResponseSent!: () => void
        const responseSent = new Promise<void>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation(() => {
            markResponseSent()
            return res
        })

        await middleware(req, res, next)
        res.end('success body')
        expect(originalEnd).not.toHaveBeenCalled()
        await responseSent

        expect(rawCalls.filter((sql) => sql === 'COMMIT')).toHaveLength(1)
        expect(rawCalls.filter((sql) => sql === 'ROLLBACK')).toHaveLength(2)
        expect(res.statusCode).toBe(500)
        expect(originalEnd).toHaveBeenCalledWith('{"error":"Database transaction failed"}')
        expect(connection.__knex__disposed).toBe('Connection transaction state is unknown')
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        await res.emit('finish')
    })

    it('does not send a client response when request ROLLBACK fails', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-rollback-failure' }
        const rawCalls: string[] = []
        const rollbackFailure = new Error('rollback failed')
        let rollbackCount = 0
        const connectionRaw = jest.fn().mockImplementation((sql: string) => {
            if (sql === 'ROLLBACK') {
                rollbackCount += 1
                if (rollbackCount === 2) return Promise.reject(rollbackFailure)
            }
            return Promise.resolve({ rows: [] })
        })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: () => connectionRaw(sql) }
        })
        const releaseConnection = jest.fn()
        const knex = {
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }
        const { createRlsExecutor: actualCreateRlsExecutor } = jest.requireActual(
            '../../../../universo-react-database/src/knexExecutor'
        ) as typeof import('../../../../universo-react-database/src/knexExecutor')
        mockedCreateRlsExecutor.mockImplementation((_knex, pinnedConnection, executorOptions) =>
            actualCreateRlsExecutor(knex as never, pinnedConnection, executorOptions)
        )
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: jest.fn(() => knex) as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()
        res.statusCode = 400
        const originalEnd = res.end
        let markResponseSent!: (body: unknown) => void
        const responseSent = new Promise<unknown>((resolve) => {
            markResponseSent = resolve
        })
        originalEnd.mockImplementation((body) => {
            markResponseSent(body)
            return res
        })

        await middleware(req, res, next)
        const hook = jest.fn()
        ;(req as RequestWithDbContext).dbContext!.executor.registerTransactionOutcomeHook?.(hook)
        res.end('client error body')

        await expect(responseSent).resolves.toBe('{"error":"Database transaction failed"}')
        expect(hook).toHaveBeenCalledWith(expect.objectContaining({ status: 'unknown', error: rollbackFailure }))
        expect(rawCalls.filter((sql) => sql === 'ROLLBACK')).toHaveLength(2)
        expect(res.statusCode).toBe(500)
        expect(originalEnd).not.toHaveBeenCalledWith('client error body')
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect((connection as { __knex__disposed?: string }).__knex__disposed).toBe('Connection transaction state is unknown')
    })

    it('discards a connection when the defensive transaction reset fails', async () => {
        const next = jest.fn()
        const staleConnection = { id: 'conn-stale-reset' }
        const freshConnection = { id: 'conn-fresh-reset' }
        const rawCalls: Array<{ sql: string; connection: unknown }> = []
        const raw = jest.fn((sql: string) => ({
            connection: (connection: unknown) => {
                rawCalls.push({ sql, connection })
                if (sql === 'ROLLBACK' && connection === staleConnection) return Promise.reject(new Error('reset failed'))
                return Promise.resolve({ rows: [] })
            }
        }))
        let acquireCount = 0
        const acquireConnection = jest.fn(async () => (acquireCount++ === 0 ? staleConnection : freshConnection))
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({ raw, client: { acquireConnection, releaseConnection } }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request
        const res = createResponse()

        await middleware(req, res, next)

        expect(acquireConnection).toHaveBeenCalledTimes(2)
        expect((staleConnection as { __knex__disposed?: string }).__knex__disposed).toBe('Connection transaction state is unknown')
        expect(rawCalls).not.toContainEqual({ sql: 'BEGIN', connection: staleConnection })
        expect(rawCalls).toContainEqual({ sql: 'BEGIN', connection: freshConnection })
        expect(releaseConnection).toHaveBeenCalledWith(staleConnection)
        expect(next).toHaveBeenCalledTimes(1)

        await res.emit('finish')
        await new Promise<void>((resolve) => setImmediate(resolve))

        expect(releaseConnection).toHaveBeenCalledWith(freshConnection)
    })

    it('waits for in-flight RLS transactions before rolling back and releasing an aborted request connection', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-aborted-operation' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: connectionRaw }
        })
        let markConnectionReleaseStarted!: () => void
        let completeConnectionRelease!: () => void
        const connectionReleaseStarted = new Promise<void>((resolve) => {
            markConnectionReleaseStarted = resolve
        })
        const connectionRelease = new Promise<void>((resolve) => {
            completeConnectionRelease = resolve
        })
        const releaseConnection = jest.fn(() => {
            markConnectionReleaseStarted()
            return connectionRelease
        })
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        let executorOptions: NonNullable<Parameters<typeof createRlsExecutor>[2]> | undefined
        mockedCreateRlsExecutor.mockImplementation((_knex, _connection, options) => {
            executorOptions = options
            return {
                query: jest.fn(),
                transaction: jest.fn(),
                isReleased: () => executorOptions?.isConnectionUnavailable?.() ?? false
            } as never
        })
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: { isReleased: () => boolean } }
        const res = createResponse()

        await middleware(req, res, next)
        expect(next).toHaveBeenCalledTimes(1)
        expect(executorOptions?.runWithConnectionLease).toEqual(expect.any(Function))
        rawCalls.length = 0

        let cleanupCompleted = false
        const requestCleanup = waitForRlsRequestTransactionCleanup(res).then(() => {
            cleanupCompleted = true
        })

        let resolveTransaction!: () => void
        let markTransactionStarted!: () => void
        const transactionStarted = new Promise<void>((resolve) => {
            markTransactionStarted = resolve
        })
        const transactionBarrier = new Promise<void>((resolve) => {
            resolveTransaction = resolve
        })
        const transaction = executorOptions!.runWithConnectionLease!(async () => {
            await raw('SAVEPOINT rls_sp_2').connection(connection)
            markTransactionStarted()
            await transactionBarrier
            await raw('RELEASE SAVEPOINT rls_sp_2').connection(connection)
        })
        await transactionStarted

        await res.emit('close')
        await Promise.resolve()
        expect(cleanupCompleted).toBe(false)
        expect(rawCalls).toContain('SAVEPOINT rls_sp_2')
        expect(rawCalls).not.toContain('ROLLBACK')
        expect(releaseConnection).not.toHaveBeenCalled()
        expect(req.dbContext?.isReleased()).toBe(true)
        await expect(executorOptions!.runWithConnectionLease!(async () => undefined)).rejects.toThrow('RLS connection lease is closed')

        resolveTransaction()
        await transaction
        await connectionReleaseStarted

        expect(rawCalls.indexOf('RELEASE SAVEPOINT rls_sp_2')).toBeLessThan(rawCalls.indexOf('ROLLBACK'))
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(req.dbContext).toBeDefined()
        completeConnectionRelease()
        await requestCleanup
        expect(req.dbContext).toBeUndefined()
        expect(executorOptions?.isConnectionUnavailable?.()).toBe(true)
    })

    it('rolls back aborted requests without marking the session released during setup', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-4' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: connectionRaw }
        })
        const releaseConnection = jest.fn()
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection: jest.fn(async () => connection),
                releaseConnection
            }
        }))
        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: unknown }
        const res = createResponse()

        mockedApplyRlsContext.mockImplementation(async (session) => {
            await res.emit('close')
            expect(session.isReleased()).toBe(false)
            await session.query('SELECT 1')
        })

        await middleware(req, res, next)

        expect(next).not.toHaveBeenCalled()
        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect(req.dbContext).toBeUndefined()
    })

    it('defers cleanup when the request closes before the pinned connection is acquired', async () => {
        const next = jest.fn()
        const connection = { id: 'conn-early-close' }
        const rawCalls: string[] = []
        const connectionRaw = jest.fn().mockResolvedValue({ rows: [] })
        const raw = jest.fn((sql: string) => {
            rawCalls.push(sql)
            return { connection: connectionRaw }
        })
        const releaseConnection = jest.fn()
        const acquireConnection = jest.fn(async () => {
            await res.emit('close')
            return connection
        })
        const getKnex = jest.fn(() => ({
            raw,
            client: {
                acquireConnection,
                releaseConnection
            }
        }))

        mockedCreateRlsExecutor.mockReturnValue({
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as never)
        mockedApplyRlsContext.mockResolvedValue(undefined)

        const middleware = createEnsureAuthWithRls({ getKnex: getKnex as never })
        const req = {
            originalUrl: '/api/private',
            url: '/api/private',
            path: '/api/private',
            method: 'GET',
            session: { tokens: { access: 'token' } },
            user: { id: 'user-1' }
        } as unknown as Request & { dbContext?: unknown }
        const res = createResponse()

        await middleware(req, res, next)

        expect(next).not.toHaveBeenCalled()
        expect(acquireConnection).toHaveBeenCalledTimes(1)
        expect(rawCalls).toContain('ROLLBACK')
        expect(rawCalls).not.toContain('COMMIT')
        expect(releaseConnection).toHaveBeenCalledTimes(1)
        expect(releaseConnection).toHaveBeenCalledWith(connection)
        expect(req.dbContext).toBeUndefined()
    })
})
