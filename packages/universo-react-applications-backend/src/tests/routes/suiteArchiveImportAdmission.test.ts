import express, { type Request, type RequestHandler, type Response } from 'express'
import { EventEmitter } from 'node:events'
import request from 'supertest'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbExecutor } from '@universo-react/utils'
import { createApplicationsRoutes } from '../../routes/applicationsRoutes'
import { createSuiteArchiveImportAdmission } from '../../routes/suiteArchiveImportAdmission'

const createMockResponse = (): Response => {
    const response = new EventEmitter() as EventEmitter & {
        status: jest.Mock
        json: jest.Mock
    }
    response.status = jest.fn().mockReturnValue(response)
    response.json = jest.fn().mockReturnValue(response)
    return response as unknown as Response
}

describe('suite archive import admission', () => {
    it('rejects a competing apply before it can acquire an authenticated request connection', async () => {
        const executor = {
            query: jest.fn(),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as unknown as DbExecutor
        const passThrough: RequestHandler = (_req, _res, next) => next()
        let rlsCalls = 0
        let resolveFirstRlsResponse!: (response: Response) => void
        const firstRlsResponse = new Promise<Response>((resolve) => {
            resolveFirstRlsResponse = resolve
        })
        const ensureAuth: RequestHandler = (_req, res) => {
            rlsCalls += 1
            if (rlsCalls === 1) {
                resolveFirstRlsResponse(res)
                return
            }
            res.status(418).end()
        }
        const preAuthenticate: RequestHandler = (req, res, next) => {
            if (req.header('x-suite-import-authenticated') !== 'true') {
                res.status(401).json({ error: 'Unauthorized' })
                return
            }
            next()
        }
        const router = createApplicationsRoutes(
            ensureAuth,
            () => executor,
            passThrough as RateLimitRequestHandler,
            passThrough as RateLimitRequestHandler,
            () => executor,
            undefined,
            undefined,
            undefined,
            preAuthenticate
        )
        const app = express()
        app.use(router)
        const importPath = '/suite-archive/import/019ccefc-2f7b-7b36-82f4-85cdb1312268?mode=apply'

        const firstRequest = request(app)
            .post(importPath)
            .set('x-suite-import-authenticated', 'true')
            .set('Content-Type', 'application/zip')
            .send(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
            .then((response) => response)
        const heldResponse = await firstRlsResponse

        try {
            await request(app).post(importPath).expect(401)
            const competingResponse = await request(app)
                .post(importPath)
                .set('x-suite-import-authenticated', 'true')
                .set('Content-Type', 'application/zip')
                .send(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
                .expect(409)
            expect(competingResponse.body).toEqual({ error: 'SUITE_ARCHIVE_IMPORT_ALREADY_IN_PROGRESS' })
            expect(rlsCalls).toBe(1)
        } finally {
            heldResponse.status(204).end()
            await expect(firstRequest).resolves.toMatchObject({ status: 204 })
        }
    })

    it('keeps admission reserved until the RLS cleanup promise settles after a response close', async () => {
        let finishCleanup!: () => void
        const cleanup = new Promise<void>((resolve) => {
            finishCleanup = resolve
        })
        const admission = createSuiteArchiveImportAdmission(jest.fn(() => cleanup))
        const applyRequest = { query: { mode: 'apply' } } as unknown as Request
        const firstResponse = createMockResponse()
        const firstNext = jest.fn()

        admission(applyRequest, firstResponse, firstNext)
        expect(firstNext).toHaveBeenCalledTimes(1)

        firstResponse.emit('close')
        expect(firstResponse.listenerCount('close')).toBe(0)
        const competingResponse = createMockResponse()
        const competingNext = jest.fn()
        admission(applyRequest, competingResponse, competingNext)

        expect(competingResponse.status).toHaveBeenCalledWith(409)
        expect(competingResponse.json).toHaveBeenCalledWith({ error: 'SUITE_ARCHIVE_IMPORT_ALREADY_IN_PROGRESS' })
        expect(competingNext).not.toHaveBeenCalled()

        finishCleanup()
        await cleanup
        await new Promise<void>((resolve) => setImmediate(resolve))

        const nextImportResponse = createMockResponse()
        const nextImportNext = jest.fn()
        admission(applyRequest, nextImportResponse, nextImportNext)
        expect(nextImportNext).toHaveBeenCalledTimes(1)
    })

    it('does not invoke the same authentication middleware twice when no separate pre-authorization handler is supplied', async () => {
        const executor = {
            query: jest.fn().mockResolvedValue([]),
            transaction: jest.fn(),
            isReleased: jest.fn(() => false)
        } as unknown as DbExecutor
        const passThrough: RequestHandler = (_req, _res, next) => next()
        let authCalls = 0
        const ensureAuth: RequestHandler = (req, _res, next) => {
            authCalls += 1
            Object.assign(req as Request, { user: { id: '019ccefc-2f7b-7b36-82f4-85cdb1312283' } })
            next()
        }
        const router = createApplicationsRoutes(
            ensureAuth,
            () => executor,
            passThrough as RateLimitRequestHandler,
            passThrough as RateLimitRequestHandler,
            () => executor,
            undefined,
            undefined,
            undefined,
            ensureAuth
        )
        const app = express()
        app.use(router)

        await request(app)
            .post('/suite-archive/import/00000000-0000-7000-8000-000000000000?mode=preview')
            .set('Content-Type', 'application/zip')
            .send(Buffer.from([0x50, 0x4b, 0x03, 0x04]))

        expect(authCalls).toBe(1)
    })
})
