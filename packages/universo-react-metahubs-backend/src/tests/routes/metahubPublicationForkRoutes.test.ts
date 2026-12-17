const mockEnsureMetahubAccess = jest.fn()
const mockPreviewUpdate = jest.fn()
const mockApplyUpdate = jest.fn()
const mockPersistOrigin = jest.fn()
const mockCsrf = jest.fn()

jest.mock('../../domains/shared/guards', () => ({
    __esModule: true,
    ensureMetahubAccess: (...args: unknown[]) => mockEnsureMetahubAccess(...args)
}))

jest.mock('../../domains/metahubs/services/MetahubPublicationForkUpdateService', () => {
    class MockMetahubPublicationForkUpdateError extends Error {
        constructor(
            public readonly statusCode: 404 | 409,
            public readonly code: string,
            public readonly details?: Record<string, unknown>
        ) {
            super(code)
        }
    }
    return {
        __esModule: true,
        persistMetahubPublicationForkOrigin: (...args: unknown[]) => mockPersistOrigin(...args),
        previewMetahubPublicationForkUpdate: (...args: unknown[]) => mockPreviewUpdate(...args),
        applyMetahubPublicationForkUpdate: (...args: unknown[]) => mockApplyUpdate(...args),
        MetahubPublicationForkUpdateError: MockMetahubPublicationForkUpdateError
    }
})

import type { NextFunction, Request, Response } from 'express'
import { createMetahubPublicationForkRoutes } from '../../domains/metahubs/routes/metahubPublicationForkRoutes'

const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')

const userId = '018f8a78-7b8f-7c1d-a111-222233334401'
const forkMetahubId = '018f8a78-7b8f-7c1d-a111-222233334402'
const publicationId = '018f8a78-7b8f-7c1d-a111-222233334403'
const publicationVersionId = '018f8a78-7b8f-7c1d-a111-222233334404'
const snapshotHash = 'a'.repeat(64)
const previewFingerprint = 'b'.repeat(64)

describe('metahub publication fork update routes', () => {
    const executor = {
        query: jest.fn(async () => []),
        transaction: jest.fn(),
        isReleased: () => false
    }

    const ensureAuth = (req: Request, _res: Response, next: NextFunction) => {
        ;(req as Request & { user?: { id: string } }).user = { id: userId }
        next()
    }
    const limiter = (_req: Request, _res: Response, next: NextFunction) => next()
    const csrf = (_req: Request, _res: Response, next: NextFunction) => {
        mockCsrf()
        next()
    }
    const app = () => {
        const server = express()
        server.use(express.json())
        server.use(
            '/',
            createMetahubPublicationForkRoutes(ensureAuth, () => executor as never, limiter as never, csrf as never)
        )
        server.use((error: Error & { statusCode?: number }, _req: Request, res: Response, _next: NextFunction) => {
            res.status(error.statusCode ?? 500).json({ error: error.message })
        })
        return server
    }

    beforeEach(() => {
        jest.clearAllMocks()
        mockEnsureMetahubAccess.mockResolvedValue(undefined)
    })

    it('previews an exact incoming publication version after checking fork manage access', async () => {
        const preview = { previewFingerprint, blockers: [], applySupported: true }
        mockPreviewUpdate.mockResolvedValue(preview)

        await request(app())
            .post(`/metahub/${forkMetahubId}/fork/preview-update`)
            .send({ publicationId, publicationVersionId, snapshotHash })
            .expect(200)
            .expect((response) => expect(response.body).toEqual({ success: true, data: preview }))

        expect(mockEnsureMetahubAccess).toHaveBeenCalledWith(expect.anything(), userId, forkMetahubId, 'manageMetahub', undefined)
        expect(mockPreviewUpdate).toHaveBeenCalledWith(
            expect.anything(),
            userId,
            forkMetahubId,
            {
                publicationId,
                publicationVersionId,
                snapshotHash
            },
            undefined
        )
    })

    it('requires the preview fingerprint and returns the applied update', async () => {
        mockApplyUpdate.mockResolvedValue({
            applied: true,
            code: 'METAHUB_FORK_UPDATE_APPLIED',
            previewFingerprint,
            publicationId,
            publicationVersionId,
            snapshotHash,
            targetBranchVersion: 2,
            blockers: []
        })

        await request(app())
            .post(`/metahub/${forkMetahubId}/fork/apply-update`)
            .send({ publicationId, publicationVersionId, snapshotHash, previewFingerprint })
            .expect(200)
            .expect((response) => expect(response.body.data.applied).toBe(true))

        expect(mockCsrf).toHaveBeenCalledTimes(1)
        expect(mockApplyUpdate).toHaveBeenCalledWith(
            expect.anything(),
            userId,
            forkMetahubId,
            { publicationId, publicationVersionId, snapshotHash },
            previewFingerprint,
            undefined
        )
    })
})
