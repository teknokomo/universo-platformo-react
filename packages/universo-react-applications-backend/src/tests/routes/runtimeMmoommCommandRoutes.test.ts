import { NextFunction, Request, Response } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import { createApplicationsRoutes } from '../../routes/applicationsRoutes'
import { createMockDbExecutor } from '../utils/dbMocks'

describe('MMOOMM runtime command route', () => {
    it('is behind authentication and the write limiter', () => {
        const { executor } = createMockDbExecutor()
        const ensureAuth = jest.fn((_req: Request, _res: Response, _next: NextFunction) => undefined)
        const writeLimiter = jest.fn() as unknown as RateLimitRequestHandler
        const readLimiter = jest.fn() as unknown as RateLimitRequestHandler
        const router = createApplicationsRoutes(ensureAuth, () => executor, readLimiter, writeLimiter)
        const stack = (
            router as unknown as {
                stack: Array<{
                    handle: unknown
                    route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> }
                }>
            }
        ).stack
        const route = stack.find((layer) => layer.route?.path === '/:applicationId/runtime/mmoomm/commands')

        expect(stack[0]?.handle).toBe(ensureAuth)
        expect(route?.route?.methods.post).toBe(true)
        expect(route?.route?.stack[0]?.handle).toBe(writeLimiter)
    })
})
