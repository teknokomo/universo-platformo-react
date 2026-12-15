import type { Request, RequestHandler, Response } from 'express'
import type { DbExecutor } from '@universo-react/utils'

const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')

const requestScopedExecutor = {} as unknown as DbExecutor
const ringoControllerModule = require('../../controllers/ringoController') as typeof import('../../controllers/ringoController')
const createRingoControllerSpy = jest.spyOn(ringoControllerModule, 'createRingoController').mockImplementation((getRequestDbExecutor) => {
    const respond = async (req: Request, res: Response) => {
        const executor = getRequestDbExecutor(req)
        return res.json({ usesRequestScopedExecutor: executor === requestScopedExecutor })
    }

    return {
        getProviderPolicy: respond,
        updateProviderPolicy: respond,
        listProviders: respond,
        listAvailableProviders: respond,
        activateProvider: respond,
        revokeProvider: respond,
        listConversations: respond,
        createConversation: respond,
        listParticipants: respond,
        listEligibleParticipants: respond,
        addParticipant: respond,
        revokeParticipant: respond,
        listMessages: respond,
        markConversationRead: respond,
        sendMessage: respond
    }
})

const { createApplicationsServiceRoutes, initializeRateLimiters } = require('../../routes') as typeof import('../../routes')

const rejectingEnsureAuth: RequestHandler = (req, res, next) => {
    if (!req.headers.authorization?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Unauthorized' })
        return
    }
    next()
}

describe('Ringo route registration', () => {
    beforeAll(async () => {
        await initializeRateLimiters()
    })

    afterAll(() => {
        createRingoControllerSpy.mockRestore()
    })

    it('mounts Ringo routes with the request-scoped database executor', async () => {
        const getRequestDbExecutor = jest.fn((_req: Request) => requestScopedExecutor)
        const app = express()
        app.use(
            '/',
            createApplicationsServiceRoutes(
                rejectingEnsureAuth,
                () => ({} as unknown as DbExecutor),
                async () => null,
                { getRequestDbExecutor }
            )
        )
        app.use((_req: Request, res: Response) => res.status(404).json({ code: 'NOT_HANDLED' }))

        const applicationId = '0198c0de-0000-7000-8000-000000000001'
        const response = await request(app).get(`/applications/${applicationId}/ringo/providers`).set('Authorization', 'Bearer test-token')

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ usesRequestScopedExecutor: true })
        expect(createRingoControllerSpy).toHaveBeenCalledWith(expect.any(Function))
        expect(getRequestDbExecutor).toHaveBeenCalledTimes(1)
        expect(getRequestDbExecutor.mock.calls[0]?.[0].params.applicationId).toBe(applicationId)
    })

    it('mounts owner policy reads and updates behind authentication and request-scoped execution', async () => {
        const getRequestDbExecutor = jest.fn((_req: Request) => requestScopedExecutor)
        const app = express()
        app.use(
            '/',
            createApplicationsServiceRoutes(
                rejectingEnsureAuth,
                () => ({} as unknown as DbExecutor),
                async () => null,
                { getRequestDbExecutor }
            )
        )

        const applicationId = '0198c0de-0000-7000-8000-000000000001'
        const unauthenticated = await request(app).get(`/applications/${applicationId}/ringo/policy`)
        expect(unauthenticated.status).toBe(401)
        expect(getRequestDbExecutor).not.toHaveBeenCalled()

        const readResponse = await request(app)
            .get(`/applications/${applicationId}/ringo/policy`)
            .query({ workspaceId: '0198c0de-0000-7000-8000-000000000002', locale: 'ru' })
            .set('Authorization', 'Bearer test-token')
        expect(readResponse.status).toBe(200)
        expect(readResponse.body).toEqual({ usesRequestScopedExecutor: true })

        const updateResponse = await request(app)
            .patch(`/applications/${applicationId}/ringo/policy`)
            .query({ workspaceId: '0198c0de-0000-7000-8000-000000000002', locale: 'en' })
            .send({ retentionDays: 30 })
            .set('Authorization', 'Bearer test-token')
        expect(updateResponse.status).toBe(200)
        expect(updateResponse.body).toEqual({ usesRequestScopedExecutor: true })
        expect(getRequestDbExecutor).toHaveBeenCalledTimes(2)
    })

    it('registers available provider discovery behind authentication and the read limiter', async () => {
        const getRequestDbExecutor = jest.fn((_req: Request) => requestScopedExecutor)
        const app = express()
        app.use(
            '/',
            createApplicationsServiceRoutes(
                rejectingEnsureAuth,
                () => ({} as unknown as DbExecutor),
                async () => null,
                { getRequestDbExecutor }
            )
        )

        const applicationId = '0198c0de-0000-7000-8000-000000000001'
        const unauthenticatedResponse = await request(app).get(`/applications/${applicationId}/ringo/available-providers`)
        expect(unauthenticatedResponse.status).toBe(401)
        expect(getRequestDbExecutor).not.toHaveBeenCalled()

        const response = await request(app)
            .get(`/applications/${applicationId}/ringo/available-providers`)
            .query({ search: 'catalog', workspaceId: '0198c0de-0000-7000-8000-000000000002', locale: 'en', limit: 10 })
            .set('Authorization', 'Bearer test-token')

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ usesRequestScopedExecutor: true })
        expect(getRequestDbExecutor).toHaveBeenCalledTimes(1)
    })

    it('registers the explicit participant invite route behind authentication', async () => {
        const getRequestDbExecutor = jest.fn((_req: Request) => requestScopedExecutor)
        const app = express()
        app.use(
            '/',
            createApplicationsServiceRoutes(
                rejectingEnsureAuth,
                () => ({} as unknown as DbExecutor),
                async () => null,
                { getRequestDbExecutor }
            )
        )

        const applicationId = '0198c0de-0000-7000-8000-000000000001'
        const conversationId = '0198c0de-0000-7000-8000-000000000002'
        const participantUserId = '0198c0de-0000-7000-8000-000000000003'
        const response = await request(app)
            .put(`/applications/${applicationId}/ringo/conversations/${conversationId}/participants/${participantUserId}`)
            .set('Authorization', 'Bearer test-token')

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ usesRequestScopedExecutor: true })
        expect(getRequestDbExecutor).toHaveBeenCalledTimes(1)
    })

    it('registers the scoped participant search route behind authentication', async () => {
        const getRequestDbExecutor = jest.fn((_req: Request) => requestScopedExecutor)
        const app = express()
        app.use(
            '/',
            createApplicationsServiceRoutes(
                rejectingEnsureAuth,
                () => ({} as unknown as DbExecutor),
                async () => null,
                { getRequestDbExecutor }
            )
        )

        const applicationId = '0198c0de-0000-7000-8000-000000000001'
        const conversationId = '0198c0de-0000-7000-8000-000000000002'
        const response = await request(app)
            .get(`/applications/${applicationId}/ringo/conversations/${conversationId}/eligible-participants`)
            .query({ search: 'Ada' })
            .set('Authorization', 'Bearer test-token')

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ usesRequestScopedExecutor: true })
        expect(getRequestDbExecutor).toHaveBeenCalledTimes(1)
    })

    it('registers the authenticated read-state route with the request-scoped executor', async () => {
        const getRequestDbExecutor = jest.fn((_req: Request) => requestScopedExecutor)
        const app = express()
        app.use(
            '/',
            createApplicationsServiceRoutes(
                rejectingEnsureAuth,
                () => ({} as unknown as DbExecutor),
                async () => null,
                { getRequestDbExecutor }
            )
        )

        const applicationId = '0198c0de-0000-7000-8000-000000000001'
        const conversationId = '0198c0de-0000-7000-8000-000000000002'
        const unauthenticated = await request(app).post(`/applications/${applicationId}/ringo/conversations/${conversationId}/read`)
        expect(unauthenticated.status).toBe(401)
        expect(getRequestDbExecutor).not.toHaveBeenCalled()

        const response = await request(app)
            .post(`/applications/${applicationId}/ringo/conversations/${conversationId}/read`)
            .set('Authorization', 'Bearer test-token')

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ usesRequestScopedExecutor: true })
        expect(getRequestDbExecutor).toHaveBeenCalledTimes(1)
    })
})
