import express from 'express'
import type { Request, Response } from 'express'
import { request as httpRequest } from 'node:http'
import { createSupabaseJwtMiddleware } from '../middlewares/supabaseJwt'

const createRequest = (overrides: Record<string, unknown> = {}): Request =>
    ({
        path: '/metahub/metahub-1/modules',
        originalUrl: '/api/v1/metahub/metahub-1/modules',
        baseUrl: '/api/v1',
        headers: {},
        session: {},
        get(name: string) {
            const value = (this as unknown as Request).headers[name.toLowerCase()]
            return Array.isArray(value) ? value[0] : value
        },
        ...overrides
    } as unknown as Request)

const createResponse = () => {
    const res = {
        statusCode: 200,
        body: undefined as unknown,
        status(code: number) {
            this.statusCode = code
            return this
        },
        json(body: unknown) {
            this.body = body
            return this
        }
    }
    return res as unknown as Response & { statusCode: number; body: unknown }
}

const requestMountedApp = (
    app: ReturnType<typeof express>,
    requestPath: string,
    headers: Record<string, string> = {},
    method = 'GET'
): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
        const server = app.listen(0, '127.0.0.1', () => {
            const address = server.address()
            if (!address || typeof address === 'string') {
                server.close()
                reject(new Error('Test server did not expose a TCP port'))
                return
            }
            const request = httpRequest({ host: '127.0.0.1', port: address.port, path: requestPath, headers, method }, (response) => {
                let body = ''
                response.setEncoding('utf8')
                response.on('data', (chunk: string) => {
                    body += chunk
                })
                response.on('end', () => {
                    server.close()
                    resolve({ status: response.statusCode ?? 0, body })
                })
            })
            request.on('error', (error) => {
                server.close()
                reject(error)
            })
            request.end()
        })
        server.on('error', reject)
    })

describe('createSupabaseJwtMiddleware', () => {
    const compatibilityPath = '/api/v1/metahub/metahub-1/playcanvas/editor-compatible/projects/project-1/assets'

    it('runs on a real Express mount without rejecting non-API routes', async () => {
        const verifyToken = jest.fn(async () => ({ payload: { sub: 'user-1' } }))
        const app = express()
        app.use('/api/v1', createSupabaseJwtMiddleware(verifyToken as never))
        app.get('/api/v1/protected', (req, res) => {
            res.json({ user: (req as Request & { user?: { id?: string } }).user?.id ?? null })
        })
        app.get('/outside', (_req, res) => {
            res.json({ ok: true })
        })

        const unauthorized = await requestMountedApp(app, '/api/v1/protected')
        expect(unauthorized.status).toBe(401)
        expect(verifyToken).not.toHaveBeenCalled()

        const authorized = await requestMountedApp(app, '/api/v1/protected', { authorization: 'Bearer token' })
        expect(authorized.status).toBe(200)
        expect(JSON.parse(authorized.body)).toEqual({ user: 'user-1' })
        expect(verifyToken).toHaveBeenCalledWith('token')

        const outside = await requestMountedApp(app, '/outside')
        expect(outside.status).toBe(200)
        expect(JSON.parse(outside.body)).toEqual({ ok: true })
    })

    it('allows anonymous public GETs while keeping adjacent and private routes behind JWT', async () => {
        const verifyToken = jest.fn(async () => ({ payload: { sub: 'user-1' } }))
        const app = express()
        app.use('/api/v1', createSupabaseJwtMiddleware(verifyToken as never))
        app.get('/api/v1/locales/content', (_req, res) => res.json({ public: 'locales' }))
        app.get('/api/v1/locales/ui', (_req, res) => res.json({ public: 'ui-locales' }))
        app.get('/api/v1/public/metahub/:slug', (req, res) => res.json({ slug: req.params.slug }))
        app.get('/api/v1/admin/locales', (_req, res) => res.json({ private: true }))
        app.get('/api/v1/metahub/metahub-1/modules', (_req, res) => res.json({ private: true }))
        app.get('/api/v1/public/metahub/:slug/packages', (_req, res) => res.json({ private: true }))
        app.post('/api/v1/locales/content', (_req, res) => res.json({ unexpected: true }))

        for (const route of ['/api/v1/locales/content', '/api/v1/locales/ui', '/api/v1/public/metahub/my-project']) {
            const response = await requestMountedApp(app, route)
            expect(response.status).toBe(200)
        }
        expect(verifyToken).not.toHaveBeenCalled()

        for (const route of ['/api/v1/admin/locales', '/api/v1/metahub/metahub-1/modules', '/api/v1/public/metahub/my-project/packages']) {
            const response = await requestMountedApp(app, route)
            expect(response.status).toBe(401)
        }
        expect((await requestMountedApp(app, '/api/v1/locales/content', {}, 'POST')).status).toBe(401)
        expect(verifyToken).not.toHaveBeenCalled()

        const authenticated = await requestMountedApp(app, '/api/v1/admin/locales', { authorization: 'Bearer token' })
        expect(authenticated.status).toBe(200)
        expect(verifyToken).toHaveBeenCalledWith('token')
    })

    it('defers a signed Editor compatibility request without invoking the Supabase verifier', async () => {
        const verifyToken = jest.fn()
        const next = jest.fn()
        await createSupabaseJwtMiddleware(verifyToken)(
            createRequest({
                path: compatibilityPath.slice('/api/v1'.length),
                originalUrl: compatibilityPath,
                headers: { 'x-playcanvas-editor-token': 'signed' }
            }),
            createResponse(),
            next
        )
        expect(verifyToken).not.toHaveBeenCalled()
        expect(next).toHaveBeenCalledWith()
    })

    it('still requires a token for the same compatibility path when the signed header is absent', async () => {
        const verifyToken = jest.fn()
        const next = jest.fn()
        const res = createResponse()
        await createSupabaseJwtMiddleware(verifyToken)(
            createRequest({ path: compatibilityPath.slice('/api/v1'.length), originalUrl: compatibilityPath }),
            res,
            next
        )
        expect(res.statusCode).toBe(401)
        expect(next).not.toHaveBeenCalled()
    })

    it('verifies a normal bearer token and attaches the subject', async () => {
        const verifyToken = jest.fn(async () => ({ payload: { sub: 'user-1' } }))
        const next = jest.fn()
        const req = createRequest({ headers: { authorization: 'Bearer supabase-token' } })
        await createSupabaseJwtMiddleware(verifyToken as never)(req, createResponse(), next)
        expect(verifyToken).toHaveBeenCalledWith('supabase-token')
        expect((req as Request & { user?: { id?: string } }).user?.id).toBe('user-1')
        expect(next).toHaveBeenCalledWith()
    })

    it('rejects invalid normal bearer tokens', async () => {
        const verifyToken = jest.fn(async () => {
            throw new Error('invalid token')
        })
        const next = jest.fn()
        const res = createResponse()
        await createSupabaseJwtMiddleware(verifyToken as never)(createRequest({ headers: { authorization: 'Bearer invalid' } }), res, next)
        expect(res.statusCode).toBe(401)
        expect(next).not.toHaveBeenCalled()
    })
})
