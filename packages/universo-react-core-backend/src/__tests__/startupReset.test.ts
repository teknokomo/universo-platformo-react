const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
}

const mockTx = { query: jest.fn() }
const mockTransaction = { commit: jest.fn(), rollback: jest.fn() }

const runInMockTransaction = async (work) => {
    try {
        const result = await work(mockTx)
        mockTransaction.commit()
        return result
    } catch (error) {
        mockTransaction.rollback(error)
        throw error
    }
}

const mockWithAdvisoryLock = jest.fn((_executor, _lockKey, work) => runInMockTransaction(work))
const mockGetPoolExecutor = jest.fn(() => mockPoolExec)

const mockPoolExec = { query: jest.fn() }
const mockResolvePoolMaxFromEnvironment = jest.fn(() => 3)

const ORIGINAL_ENV = process.env

jest.mock('../utils/logger', () => ({
    __esModule: true,
    default: mockLogger
}))

jest.mock(
    '@universo-react/database',
    () => ({
        getPoolExecutor: (...args) => mockGetPoolExecutor(...args),
        resolvePoolMaxFromEnvironment: (...args) => mockResolvePoolMaxFromEnvironment(...args)
    }),
    { virtual: true }
)

jest.mock(
    '@universo-react/utils/database',
    () => ({
        withAdvisoryLock: (...args) => mockWithAdvisoryLock(...args)
    }),
    { virtual: true }
)

jest.mock(
    '@universo-react/migrations-platform',
    () => ({
        registeredSystemAppDefinitions: [
            { schemaTarget: { kind: 'fixed', schemaName: 'metahubs' } },
            { schemaTarget: { kind: 'fixed', schemaName: 'applications' } },
            { schemaTarget: { kind: 'fixed', schemaName: 'admin' } },
            { schemaTarget: { kind: 'fixed', schemaName: 'profiles' } },
            { schemaTarget: { kind: 'fixed', schemaName: 'start' } }
        ]
    }),
    { virtual: true }
)

import { executeStartupFullReset } from '../bootstrap/startupReset'

describe('startupReset', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        process.env = { ...ORIGINAL_ENV }
        delete process.env.FULL_DATABASE_RESET
        delete process.env.NODE_ENV

        mockWithAdvisoryLock.mockImplementation((_executor, _lockKey, work) => runInMockTransaction(work))
        mockResolvePoolMaxFromEnvironment.mockReturnValue(3)

        // Default: all SQL queries return empty arrays (no schemas, no users)
        mockTx.query.mockResolvedValue([])
        mockPoolExec.query = mockTx.query
    })

    afterAll(() => {
        process.env = ORIGINAL_ENV
    })

    describe('config parsing', () => {
        it('returns disabled when FULL_DATABASE_RESET is unset', async () => {
            const result = await executeStartupFullReset()
            expect(result).toEqual({ enabled: false, status: 'disabled' })
        })

        it('returns disabled when FULL_DATABASE_RESET=false', async () => {
            process.env.FULL_DATABASE_RESET = 'false'
            const result = await executeStartupFullReset()
            expect(result).toEqual({ enabled: false, status: 'disabled' })
        })

        it('fails closed when a previous reset left its durable in-progress marker', async () => {
            mockTx.query.mockImplementation((sql) =>
                sql.includes('to_regclass') ? Promise.resolve([{ marker_exists: true }]) : Promise.resolve([])
            )

            await expect(executeStartupFullReset()).rejects.toThrow('A previous full database reset did not complete')
            expect(mockWithAdvisoryLock).toHaveBeenCalledWith(
                expect.anything(),
                'universo:startup:full-database-reset',
                expect.any(Function),
                { timeoutMs: 30_000 }
            )
        })
    })

    describe('production guard', () => {
        it('throws when NODE_ENV=production and reset enabled', async () => {
            process.env.FULL_DATABASE_RESET = 'true'
            process.env.NODE_ENV = 'production'

            await expect(executeStartupFullReset()).rejects.toThrow('not allowed in production')
        })

        it('does not throw in development', async () => {
            process.env.FULL_DATABASE_RESET = 'true'
            process.env.NODE_ENV = 'development'

            await executeStartupFullReset()
            expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('FULL DATABASE RESET IS ENABLED'))
        })
    })

    describe('reset execution', () => {
        beforeEach(() => {
            process.env.FULL_DATABASE_RESET = 'true'
            process.env.NODE_ENV = 'development'
        })

        it('serializes the interrupted-reset check with every full reset', async () => {
            process.env.FULL_DATABASE_RESET = 'false'
            await executeStartupFullReset()
            expect(mockWithAdvisoryLock).toHaveBeenCalledWith(
                expect.anything(),
                'universo:startup:full-database-reset',
                expect.any(Function),
                { timeoutMs: 30_000 }
            )
        })

        it('keeps the shared startup lock until ordinary database initialization finishes', async () => {
            const order: string[] = []
            mockWithAdvisoryLock.mockImplementation(async (_executor, _lockKey, work) =>
                runInMockTransaction(async (tx) => {
                    order.push('lock-acquired')
                    const result = await work(tx)
                    order.push('lock-released')
                    return result
                })
            )

            await executeStartupFullReset(undefined, async () => {
                order.push('database-initialized')
            })

            expect(order).toEqual(['lock-acquired', 'database-initialized', 'lock-released'])
        })

        it('acquires advisory lock with correct key and executor', async () => {
            await executeStartupFullReset()

            expect(mockWithAdvisoryLock).toHaveBeenCalledWith(
                expect.anything(),
                'universo:startup:full-database-reset',
                expect.any(Function),
                { timeoutMs: 30_000 }
            )
        })

        it('rejects startup initialization before acquiring the lock when the configured pool cannot hold the lifecycle lock and bootstrap connections', async () => {
            mockResolvePoolMaxFromEnvironment.mockReturnValue(1)

            await expect(executeStartupFullReset(undefined, async () => undefined)).rejects.toThrow('DATABASE_POOL_MAX must be at least 3')
            expect(mockWithAdvisoryLock).not.toHaveBeenCalled()
        })

        it('ensures public schema exists', async () => {
            await executeStartupFullReset()

            const publicSchemaCalls = mockTx.query.mock.calls.filter((call) => call[0] === 'CREATE SCHEMA IF NOT EXISTS public')
            expect(publicSchemaCalls.length).toBeGreaterThanOrEqual(2)
        })

        it('drops discovered schemas and returns report', async () => {
            let dropStarted = false
            mockTx.query.mockImplementation((sql) => {
                if (sql === 'CREATE SCHEMA IF NOT EXISTS public') return Promise.resolve([])
                if (sql.includes('DROP SCHEMA')) {
                    dropStarted = true
                    return Promise.resolve([])
                }
                if (dropStarted) return Promise.resolve([])
                if (sql.includes('ANY($1'))
                    return Promise.resolve([{ schema_name: 'admin' }, { schema_name: 'metahubs' }, { schema_name: 'upl_migrations' }])
                if (sql.includes("LIKE 'app") && sql.includes("LIKE 'mhb"))
                    return Promise.resolve([{ schema_name: 'app_test123' }, { schema_name: 'mhb_test456' }])
                if (sql.includes('auth.users')) return Promise.resolve([])
                return Promise.resolve([])
            })

            const result = await executeStartupFullReset()

            expect(result).toHaveProperty('enabled', true)
            if ('enabled' in result && result.enabled) {
                const droppedNames = result.droppedSchemas.map((s) => s.schemaName)
                expect(droppedNames).toContain('app_test123')
                expect(droppedNames).toContain('mhb_test456')
                expect(droppedNames).toContain('upl_migrations')
                expect(droppedNames[droppedNames.length - 1]).toBe('upl_migrations')
                expect(result.droppedSchemas.every((s) => s.status === 'dropped')).toBe(true)
            }
        })

        it('keeps DDL outside the transaction that holds the reset advisory lock', async () => {
            const advisoryTransactionQuery = jest.fn()
            const metahubSchemas = Array.from({ length: 24 }, (_, index) => `mhb_suite_${String(index + 1).padStart(2, '0')}`)
            let afterReset = false
            let publicSchemaChecks = 0
            const autocommitQuery = jest.fn((sql) => {
                if (sql === 'CREATE SCHEMA IF NOT EXISTS public') {
                    publicSchemaChecks += 1
                    if (publicSchemaChecks === 2) afterReset = true
                    return Promise.resolve([])
                }
                if (sql.includes('ANY($1')) {
                    return Promise.resolve(afterReset ? [] : [{ schema_name: 'start' }, { schema_name: 'upl_migrations' }])
                }
                if (sql.includes("LIKE 'app") || sql.includes("LIKE 'mhb")) {
                    return Promise.resolve(afterReset ? [] : metahubSchemas.map((schema_name) => ({ schema_name })))
                }
                return Promise.resolve([])
            })
            mockTx.query = advisoryTransactionQuery
            mockPoolExec.query = autocommitQuery

            const result = await executeStartupFullReset()

            expect(result).toHaveProperty('enabled', true)
            expect(advisoryTransactionQuery).not.toHaveBeenCalled()
            const dropCalls = autocommitQuery.mock.calls.filter(([sql]) => sql.includes('DROP SCHEMA'))
            expect(dropCalls).toHaveLength(26)
            expect(dropCalls.map(([sql]) => sql)).toEqual(
                expect.arrayContaining(metahubSchemas.map((name) => expect.stringContaining(name)))
            )
            expect(mockTransaction.commit).toHaveBeenCalledTimes(1)
            expect(mockTransaction.rollback).not.toHaveBeenCalled()
        })

        it('deletes auth users via direct SQL', async () => {
            let authUsersQueryCount = 0

            mockTx.query.mockImplementation((sql) => {
                if (sql.includes('auth.users') && sql.includes('SELECT')) {
                    authUsersQueryCount++
                    if (authUsersQueryCount === 1) {
                        return Promise.resolve([
                            { id: 'user-1', email: 'a@test.com' },
                            { id: 'user-2', email: 'b@test.com' }
                        ])
                    }
                    return Promise.resolve([])
                }
                if (sql.includes('auth.users') && sql.includes('DELETE')) {
                    return Promise.resolve([])
                }
                return Promise.resolve([])
            })

            const result = await executeStartupFullReset()

            // Verify DELETE FROM auth.users was called with user IDs
            const deleteCalls = mockTx.query.mock.calls.filter(
                (call) => typeof call[0] === 'string' && call[0].includes('DELETE FROM auth.users')
            )
            expect(deleteCalls.length).toBe(1)
            expect(deleteCalls[0][1]).toEqual([['user-1', 'user-2']])

            if ('enabled' in result && result.enabled) {
                expect(result.deletedAuthUsers.length).toBe(2)
                expect(result.deletedAuthUsers.every((u) => u.status === 'deleted')).toBe(true)
            }
        })

        it('stops and rejects when a schema drop fails', async () => {
            const dropError = new Error('permission denied while dropping schema')
            let successfulDropCount = 0
            mockTx.query.mockImplementation((sql) => {
                if (sql === 'CREATE SCHEMA IF NOT EXISTS public') return Promise.resolve([])
                if (sql.includes('DROP SCHEMA')) {
                    if (sql.includes('"upl_migrations"')) return Promise.reject(dropError)
                    successfulDropCount += 1
                    return Promise.resolve([])
                }
                if (sql.includes('ANY($1')) return Promise.resolve([{ schema_name: 'start' }, { schema_name: 'upl_migrations' }])
                if (sql.includes("LIKE 'app") || sql.includes("LIKE 'mhb")) return Promise.resolve([])
                if (sql.includes('auth.users')) return Promise.resolve([])
                return Promise.resolve([])
            })

            await expect(executeStartupFullReset()).rejects.toBe(dropError)

            const dropCalls = mockTx.query.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].includes('DROP SCHEMA'))
            expect(dropCalls).toHaveLength(2)
            expect(dropCalls[0][0]).toContain('"start"')
            expect(successfulDropCount).toBe(1)
            expect(mockTransaction.rollback).toHaveBeenCalledWith(dropError)
            expect(mockTransaction.commit).not.toHaveBeenCalled()
            expect(mockLogger.error).toHaveBeenCalledWith('[startup-reset]: Failed to drop schema upl_migrations', {
                error: dropError.message
            })
        })

        it('stops and rejects when auth user deletion fails', async () => {
            const deleteError = new Error('auth deletion failed')
            mockTx.query.mockImplementation((sql) => {
                if (sql === 'CREATE SCHEMA IF NOT EXISTS public') return Promise.resolve([])
                if (sql.includes('DELETE FROM auth.users')) return Promise.reject(deleteError)
                if (sql.includes('ANY($1')) return Promise.resolve([])
                if (sql.includes("LIKE 'app") || sql.includes("LIKE 'mhb")) return Promise.resolve([])
                if (sql.includes('SELECT') && sql.includes('auth.users')) {
                    return Promise.resolve([{ id: 'user-1', email: 'a@test.com' }])
                }
                return Promise.resolve([])
            })

            await expect(executeStartupFullReset()).rejects.toBe(deleteError)

            expect(mockTx.query).toHaveBeenCalledWith('DELETE FROM auth.users WHERE id = ANY($1::uuid[])', [['user-1']])
            expect(mockTransaction.rollback).toHaveBeenCalledWith(deleteError)
            expect(mockTransaction.commit).not.toHaveBeenCalled()
            expect(mockLogger.error).toHaveBeenCalledWith('[startup-reset]: Failed to delete auth users via SQL', {
                error: deleteError.message
            })
        })

        it('throws when residue remains after reset', async () => {
            let afterPhase = false
            mockTx.query.mockImplementation((sql) => {
                if (sql === 'CREATE SCHEMA IF NOT EXISTS public') {
                    afterPhase = true
                    return Promise.resolve([])
                }
                if (sql.includes('auth.users')) return Promise.resolve([])
                if (sql.includes('DROP SCHEMA')) return Promise.resolve([])
                if (afterPhase) {
                    if (sql.includes('ANY($1')) return Promise.resolve([])
                    if (sql.includes("LIKE 'app")) return Promise.resolve([{ schema_name: 'app_residual' }])
                    if (sql.includes("LIKE 'mhb")) return Promise.resolve([])
                } else {
                    if (sql.includes('ANY($1')) return Promise.resolve([])
                    if (sql.includes("LIKE 'app")) return Promise.resolve([{ schema_name: 'app_residual' }])
                    if (sql.includes("LIKE 'mhb")) return Promise.resolve([])
                }
                return Promise.resolve([])
            })

            await expect(executeStartupFullReset()).rejects.toThrow('Startup reset incomplete')
            expect(mockTx.query).toHaveBeenCalledWith(
                'CREATE TABLE IF NOT EXISTS public.universo_startup_reset_in_progress (id SMALLINT PRIMARY KEY CHECK (id = 1))'
            )
            expect(mockTx.query).not.toHaveBeenCalledWith('DROP TABLE IF EXISTS public.universo_startup_reset_in_progress')
        })

        it('clears the in-progress marker only after the residue check succeeds', async () => {
            await executeStartupFullReset()

            const statements = mockTx.query.mock.calls.map(([sql]) => sql)
            const markerCreated = statements.indexOf(
                'CREATE TABLE IF NOT EXISTS public.universo_startup_reset_in_progress (id SMALLINT PRIMARY KEY CHECK (id = 1))'
            )
            const markerCleared = statements.indexOf('DROP TABLE IF EXISTS public.universo_startup_reset_in_progress')
            expect(markerCreated).toBeGreaterThanOrEqual(0)
            expect(markerCleared).toBeGreaterThan(markerCreated)
        })
    })

    describe('force mode', () => {
        beforeEach(() => {
            process.env.FULL_DATABASE_RESET = 'false'
            process.env.NODE_ENV = 'development'

            mockTx.query.mockResolvedValue([])
        })

        it('executes reset when force=true even if env var is false', async () => {
            const result = await executeStartupFullReset({ force: true })

            expect(result).toHaveProperty('enabled', true)
            expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('FULL DATABASE RESET IS ENABLED'))
        })

        it('respects env var when force is undefined', async () => {
            const result = await executeStartupFullReset()

            expect(result).toEqual({ enabled: false, status: 'disabled' })
            expect(mockWithAdvisoryLock).toHaveBeenCalledTimes(1)
        })

        it('respects env var when force is false', async () => {
            const result = await executeStartupFullReset({ force: false })

            expect(result).toEqual({ enabled: false, status: 'disabled' })
        })

        it('still blocks force reset in production', async () => {
            process.env.NODE_ENV = 'production'

            await expect(executeStartupFullReset({ force: true })).rejects.toThrow('not allowed in production')
        })

        it('force=true with env=true still works (idempotent)', async () => {
            process.env.FULL_DATABASE_RESET = 'true'

            const result = await executeStartupFullReset({ force: true })

            expect(result).toHaveProperty('enabled', true)
        })

        it('executes full reset flow with force=true', async () => {
            let dropStarted = false
            mockTx.query.mockImplementation((sql) => {
                if (sql === 'CREATE SCHEMA IF NOT EXISTS public') return Promise.resolve([])
                if (sql.includes('DROP SCHEMA')) {
                    dropStarted = true
                    return Promise.resolve([])
                }
                if (dropStarted) return Promise.resolve([])
                if (sql.includes('ANY($1')) return Promise.resolve([{ schema_name: 'upl_migrations' }])
                if (sql.includes("LIKE 'app")) return Promise.resolve([{ schema_name: 'app_test' }])
                if (sql.includes("LIKE 'mhb")) return Promise.resolve([])
                if (sql.includes('auth.users')) return Promise.resolve([])
                return Promise.resolve([])
            })

            const result = await executeStartupFullReset({ force: true })

            expect(result).toHaveProperty('enabled', true)
            if ('enabled' in result && result.enabled) {
                expect(result.droppedSchemas.length).toBeGreaterThan(0)
            }
        })
    })
})
