import type { NextFunction, Request, Response } from 'express'
import express from 'express'
import { createServer } from 'http'
import type { IncomingMessage } from 'http'

const mockInvokeMethod = jest.fn()

jest.mock('@universo-react/colyseus-server', () => ({
    __esModule: true,
    matchMaker: {
        controller: {
            matchmakeRoute: 'matchmake',
            invokeMethod: mockInvokeMethod
        }
    }
}))

jest.mock('../../realtime/realtimeAccess', () => ({
    isRealtimeMatchmakeMethodAllowed: jest.fn()
}))

jest.mock('../../realtime/realtimeRoomOptions', () => ({
    authorizeAndBuildRoomOptions: jest.fn()
}))

import { isRealtimeMatchmakeMethodAllowed } from '../../realtime/realtimeAccess'
import { authorizeAndBuildRoomOptions } from '../../realtime/realtimeRoomOptions'
import {
    createSharedServerMatchmakingMiddleware,
    createSharedServerMatchmakingOriginMiddleware,
    MAX_MATCHMAKE_BODY_BYTES,
    isRealtimeMatchmakingBearerRequest,
    isRealtimeMatchmakingRequestPath
} from '../../realtime/realtimeMatchmaking'

const mockIsMethodAllowed = isRealtimeMatchmakeMethodAllowed as jest.Mock
const mockAuthorizeAndBuildRoomOptions = authorizeAndBuildRoomOptions as jest.Mock

interface RequestOptions {
    origin?: string
    authorization?: string
    body?: () => unknown
    session?: () => unknown
}

const createRequest = ({ origin, authorization, body = () => ({}), session }: RequestOptions = {}): Request => {
    const headers: Record<string, string> = {}
    if (origin !== undefined) headers.origin = origin
    if (authorization !== undefined) headers.authorization = authorization

    const request = {
        path: '/matchmake/joinOrCreate/test-room',
        method: 'POST',
        headers,
        socket: { remoteAddress: '127.0.0.1' },
        setEncoding: jest.fn(),
        on: jest.fn()
    } as unknown as Request

    Object.defineProperty(request, 'body', { configurable: true, get: body })
    if (session) {
        Object.defineProperty(request, 'session', { configurable: true, get: session })
    }
    return request
}

const createResponse = (): Response => {
    const response = {
        status: jest.fn(),
        json: jest.fn(),
        end: jest.fn(),
        type: jest.fn(),
        send: jest.fn()
    }
    response.status.mockReturnValue(response)
    response.type.mockReturnValue(response)
    return response as unknown as Response
}

describe('shared-server Colyseus matchmaking Origin policy', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockIsMethodAllowed.mockReturnValue(true)
        mockAuthorizeAndBuildRoomOptions.mockResolvedValue({ scopeId: 'scope-1' })
        mockInvokeMethod.mockResolvedValue({ roomId: 'room-1' })
    })

    afterEach(() => {
        jest.restoreAllMocks()
    })

    it('rejects disallowed origins before parsing and sends allowed bodies through the bounded route parser', async () => {
        const originPolicy = jest.fn((candidate: IncomingMessage) => candidate.headers.origin === 'https://allowed.example')
        const verifyJson = jest.fn()
        const verifyRouteJson = jest.fn()
        const app = express()

        app.use(createSharedServerMatchmakingOriginMiddleware(originPolicy))
        app.use(
            express.json({
                limit: '50mb',
                type: (request) => !isRealtimeMatchmakingRequestPath(request.url ?? ''),
                verify: verifyJson
            })
        )
        const matchmakingBodyParser = express.json({ limit: MAX_MATCHMAKE_BODY_BYTES, verify: verifyRouteJson })
        app.use((request, response, next) =>
            isRealtimeMatchmakingRequestPath(request.path) && request.method === 'POST'
                ? matchmakingBodyParser(request, response, next)
                : next()
        )
        app.use(createSharedServerMatchmakingMiddleware(undefined, originPolicy))
        app.use((error: { status?: number }, _request: Request, response: Response, _next: NextFunction) =>
            response.status(error.status ?? 500).json({ error: 'Request rejected' })
        )

        const server = createServer(app)
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject)
            server.listen(0, '127.0.0.1', resolve)
        })

        try {
            const address = server.address()
            if (!address || typeof address === 'string') throw new Error('Expected the test server to bind a TCP port')
            const endpoint = `http://127.0.0.1:${address.port}/matchmake/joinOrCreate/test-room`
            const rejected = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    origin: 'https://attacker.example',
                    authorization: 'Bearer rejected-token',
                    'content-type': 'application/json'
                },
                body: '{invalid-json'
            })

            expect(rejected.status).toBe(403)
            expect(verifyJson).not.toHaveBeenCalled()
            expect(verifyRouteJson).not.toHaveBeenCalled()
            expect(mockAuthorizeAndBuildRoomOptions).not.toHaveBeenCalled()

            const applicationId = 'app-1'
            const accepted = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    origin: 'https://allowed.example',
                    authorization: 'Bearer accepted-token',
                    'content-type': 'application/json'
                },
                body: JSON.stringify({ applicationId })
            })

            expect(accepted.status).toBe(200)
            expect(verifyJson).not.toHaveBeenCalled()
            expect(verifyRouteJson).toHaveBeenCalledTimes(1)
            expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenCalledWith(
                'accepted-token',
                { applicationId },
                expect.objectContaining({ path: '/matchmake/joinOrCreate/test-room' }),
                undefined
            )

            const oversized = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    origin: 'https://allowed.example',
                    authorization: 'Bearer accepted-token',
                    'content-type': 'application/json'
                },
                body: JSON.stringify({ payload: 'x'.repeat(MAX_MATCHMAKE_BODY_BYTES) })
            })

            expect(oversized.status).toBe(413)
            expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenCalledTimes(1)
        } finally {
            await new Promise<void>((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()))
            })
        }
    })

    it('recognizes only the configured Colyseus matchmaking path and ignores query strings', () => {
        expect(isRealtimeMatchmakingRequestPath('/matchmake/joinOrCreate/room?applicationId=app-1')).toBe(true)
        expect(isRealtimeMatchmakingRequestPath('/matchmake-extra/joinOrCreate/room')).toBe(false)
        expect(isRealtimeMatchmakingRequestPath('/api/v1/applications')).toBe(false)
    })

    it('identifies only POST matchmaking requests with an explicit bearer token for the CSRF boundary', () => {
        expect(isRealtimeMatchmakingBearerRequest(createRequest({ authorization: 'Bearer user-token' }))).toBe(true)
        expect(isRealtimeMatchmakingBearerRequest(createRequest({ authorization: 'Bearer ' }))).toBe(false)
        expect(isRealtimeMatchmakingBearerRequest(createRequest())).toBe(false)
        expect(
            isRealtimeMatchmakingBearerRequest(Object.assign(createRequest({ authorization: 'Bearer user-token' }), { method: 'GET' }))
        ).toBe(false)
        expect(
            isRealtimeMatchmakingBearerRequest(
                Object.assign(createRequest({ authorization: 'Bearer user-token' }), { path: '/api/v1/applications' })
            )
        ).toBe(false)
    })

    it('allows an allowlisted Origin to reach public matchmaking without a bearer token', async () => {
        const events: string[] = []
        const request = createRequest({
            origin: 'https://allowed.example',
            body: () => {
                events.push('body')
                return { applicationId: 'app-1', accessMode: 'public' }
            }
        })
        const originPolicy = jest.fn((candidate: IncomingMessage) => {
            events.push('origin')
            return candidate.headers.origin === 'https://allowed.example'
        })
        mockAuthorizeAndBuildRoomOptions.mockImplementation(async () => {
            events.push('authorization')
            return { scopeId: 'scope-1' }
        })

        const response = createResponse()
        const middleware = createSharedServerMatchmakingMiddleware(undefined, originPolicy)
        await middleware(request, response, jest.fn())

        expect(originPolicy).toHaveBeenCalledWith(request)
        expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenCalledWith(
            null,
            { applicationId: 'app-1', accessMode: 'public' },
            request,
            undefined
        )
        expect(response.status).not.toHaveBeenCalled()
        expect(mockInvokeMethod).toHaveBeenCalledTimes(1)
        expect(events[0]).toBe('origin')
        expect(events.indexOf('authorization')).toBeGreaterThan(events.lastIndexOf('body'))
        expect(response.send).toHaveBeenCalledWith(JSON.stringify({ roomId: 'room-1' }))
    })

    it('rejects a disallowed Origin before body processing or authorization and does not log request credentials', async () => {
        const body = jest.fn(() => ({ applicationId: 'app-1' }))
        const originPolicy = jest.fn(() => false)
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
        const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
        const request = createRequest({
            origin: 'https://attacker.example',
            authorization: 'Bearer secret-token',
            body
        })
        const response = createResponse()

        await createSharedServerMatchmakingMiddleware(undefined, originPolicy)(request, response, jest.fn())

        expect(originPolicy).toHaveBeenCalledWith(request)
        expect(response.status).toHaveBeenCalledWith(403)
        expect(response.json).toHaveBeenCalledWith({ error: 'Forbidden' })
        expect(body).not.toHaveBeenCalled()
        expect(mockAuthorizeAndBuildRoomOptions).not.toHaveBeenCalled()
        expect(mockInvokeMethod).not.toHaveBeenCalled()
        expect(warn).not.toHaveBeenCalled()
        expect(error).not.toHaveBeenCalled()
        expect(log).not.toHaveBeenCalled()
    })

    it('rejects a missing Origin without a bearer token before body or session fallback access', async () => {
        const body = jest.fn(() => ({ applicationId: 'app-1' }))
        const session = jest.fn(() => ({ tokens: { access: 'ambient-session-token' } }))
        const originPolicy = jest.fn(() => true)
        const request = createRequest({ body, session })
        const response = createResponse()

        await createSharedServerMatchmakingMiddleware(undefined, originPolicy)(request, response, jest.fn())

        expect(response.status).toHaveBeenCalledWith(403)
        expect(body).not.toHaveBeenCalled()
        expect(session).not.toHaveBeenCalled()
        expect(originPolicy).not.toHaveBeenCalled()
        expect(mockAuthorizeAndBuildRoomOptions).not.toHaveBeenCalled()
    })

    it('retains Origin-less authenticated member matchmaking with an explicit bearer token', async () => {
        const request = createRequest({
            authorization: 'Bearer non-browser-token',
            body: () => ({ applicationId: 'app-1', accessMode: 'member' }),
            session: () => ({ tokens: { access: 'ambient-session-token' } })
        })
        const originPolicy = jest.fn(() => false)
        const response = createResponse()

        await createSharedServerMatchmakingMiddleware(undefined, originPolicy)(request, response, jest.fn())

        expect(originPolicy).not.toHaveBeenCalled()
        expect(mockAuthorizeAndBuildRoomOptions).toHaveBeenCalledWith(
            'non-browser-token',
            { applicationId: 'app-1', accessMode: 'member' },
            request,
            undefined
        )
        expect(response.status).not.toHaveBeenCalledWith(403)
        expect(mockInvokeMethod).toHaveBeenCalledTimes(1)
        expect(response.send).toHaveBeenCalledWith(JSON.stringify({ roomId: 'room-1' }))
    })

    it('fails closed when no origin policy is supplied', async () => {
        const body = jest.fn(() => ({}))
        const request = createRequest({ origin: 'https://allowed.example', body })
        const response = createResponse()

        await createSharedServerMatchmakingMiddleware()(request, response, jest.fn())

        expect(response.status).toHaveBeenCalledWith(403)
        expect(body).not.toHaveBeenCalled()
        expect(mockAuthorizeAndBuildRoomOptions).not.toHaveBeenCalled()
    })

    it('fails closed if the supplied origin policy throws', async () => {
        const body = jest.fn(() => ({}))
        const request = createRequest({ origin: 'https://allowed.example', body })
        const response = createResponse()
        const originPolicy = jest.fn(() => {
            throw new Error('Origin policy unavailable')
        })

        await createSharedServerMatchmakingMiddleware(undefined, originPolicy)(request, response, jest.fn())

        expect(response.status).toHaveBeenCalledWith(403)
        expect(body).not.toHaveBeenCalled()
        expect(mockAuthorizeAndBuildRoomOptions).not.toHaveBeenCalled()
    })
})
