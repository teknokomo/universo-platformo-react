import express from 'express'
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express'
import session from 'express-session'
import cors from 'cors'

const request = require('supertest') as typeof import('supertest')

jest.mock('sanitize-html', () => ({
    __esModule: true,
    default: (value: string) => value
}))

import { createCsrfProtection } from '../middlewares/csrf'
import { installRequestBodyParsers } from '../middlewares/bodyParser'
import { shouldDeferApiRouteBodyParsing } from '../routes/bodyParsingPolicy'
import { allowPrivateNetworkAccess, getCorsOptions } from '../utils/XSS'
import {
    createPlayCanvasProjectJsonBodyParser,
    createSnapshotImportJsonBodyParser
} from '@universo-react/metahubs-backend/route-scoped-json-body-parsers'

const originalCorsOrigins = process.env.CORS_ORIGINS

afterEach(() => {
    if (originalCorsOrigins === undefined) {
        delete process.env.CORS_ORIGINS
    } else {
        process.env.CORS_ORIGINS = originalCorsOrigins
    }
})

const installTestBodyParsers = (
    app: express.Application,
    shouldDeferStandardBodyParsing: (req: Request) => boolean = () => false
): void => {
    installRequestBodyParsers(app, {
        standardBodySizeLimit: '64kb',
        matchmakingBodySizeLimit: 64 * 1024,
        isMatchmakingRequest: (req) => req.path.startsWith('/matchmake/'),
        shouldDeferStandardBodyParsing
    })
}

const respondWithBody = (_req: Request, res: Response): void => {
    res.json({ body: _req.body ?? null })
}

const consumeMultipartUpload = (req: Request, res: Response): void => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => {
        const body = Buffer.concat(chunks)
        res.json({
            filenamePreserved: body.includes(Buffer.from('filename="flight-control.mjs"')),
            fileContentPreserved: body.includes(Buffer.from('export const flightControl = true'))
        })
    })
}

const respondWithPayloadLength = (req: Request, res: Response): void => {
    const payload = req.body?.payload ?? req.body?.contentBase64
    res.json({ payloadLength: typeof payload === 'string' ? payload.length : null })
}

const bodyParserErrorHandler: ErrorRequestHandler = (error, _req, res, _next) =>
    res.status(typeof error?.status === 'number' ? error.status : 500).end()

describe('request body parsers', () => {
    it('keeps multipart uploads readable and applies the allowlisted CORS headers', async () => {
        const allowedOrigin = 'http://localhost:3100'
        process.env.CORS_ORIGINS = allowedOrigin
        const app = express()
        installTestBodyParsers(app)
        app.use(allowPrivateNetworkAccess)
        app.use(cors(getCorsOptions()))
        app.post('/api/v1/assets', consumeMultipartUpload)

        await request(app)
            .options('/api/v1/assets')
            .set('Origin', allowedOrigin)
            .set('Access-Control-Request-Method', 'POST')
            .set('Access-Control-Request-Headers', 'x-csrf-token,x-playcanvas-editor-token')
            .set('Access-Control-Request-Private-Network', 'true')
            .expect(204)
            .expect('Access-Control-Allow-Origin', allowedOrigin)
            .expect('Access-Control-Allow-Private-Network', 'true')

        await request(app)
            .post('/api/v1/assets')
            .set('Origin', allowedOrigin)
            .set('X-CSRF-Token', 'csrf-proof')
            .set('X-PlayCanvas-Editor-Token', 'editor-token')
            .field('name', 'flight-control')
            .attach('file', Buffer.from('export const flightControl = true'), 'flight-control.mjs')
            .expect(200, { filenamePreserved: true, fileContentPreserved: true })
            .expect('Access-Control-Allow-Origin', allowedOrigin)
    })

    it('continues to parse JSON and URL-encoded API bodies', async () => {
        const app = express()
        installTestBodyParsers(app)
        app.post('/api/v1/json', respondWithBody)
        app.post('/api/v1/form', respondWithBody)

        await request(app)
            .post('/api/v1/json')
            .send({ enabled: true })
            .expect(200, { body: { enabled: true } })
        await request(app)
            .post('/api/v1/form')
            .type('form')
            .send({ name: 'flight-control' })
            .expect(200, {
                body: { name: 'flight-control' }
            })
    })

    it('parses exact large API writes after auth and limiting, then validates header, query, JSON, and form CSRF tokens', async () => {
        const app = express()
        installTestBodyParsers(app, shouldDeferApiRouteBodyParsing)
        app.use(session({ secret: 'body-parser-deferred-test-secret', resave: false, saveUninitialized: false }))
        const csrfProtection = createCsrfProtection()
        app.get('/csrf', csrfProtection, (req, res) => res.json({ token: req.csrfToken() }))
        app.use('/api/v1', (req, res, next) => (shouldDeferApiRouteBodyParsing(req) ? next() : csrfProtection(req, res, next)))

        const auth: RequestHandler = (req, res, next) => (req.get('x-test-authenticated') === 'yes' ? next() : res.sendStatus(401))
        const writeLimiter: RequestHandler = (req, res, next) => (req.get('x-test-rate-limit') === 'blocked' ? res.sendStatus(429) : next())
        const snapshotBodyParser = createSnapshotImportJsonBodyParser('2mb')
        const projectBodyParser = createPlayCanvasProjectJsonBodyParser('7mb')
        let snapshotHandlerCalls = 0
        let projectHandlerCalls = 0
        const snapshotHandler: RequestHandler = (req, res) => {
            snapshotHandlerCalls += 1
            respondWithPayloadLength(req, res)
        }
        const projectHandler: RequestHandler = (req, res) => {
            projectHandlerCalls += 1
            respondWithPayloadLength(req, res)
        }
        app.post('/api/v1/metahubs/import', auth, writeLimiter, snapshotBodyParser, csrfProtection, snapshotHandler)
        app.put(
            '/api/v1/metahub/:metahubId/playcanvas/projects/:projectId/files',
            auth,
            writeLimiter,
            projectBodyParser,
            csrfProtection,
            projectHandler
        )
        app.put(
            '/api/v1/metahub/:metahubId/playcanvas/projects/:projectId/unknown',
            csrfProtection,
            auth,
            writeLimiter,
            respondWithPayloadLength
        )
        app.post('/api/v1/ordinary', csrfProtection, respondWithPayloadLength)
        app.post('/metahubs/import', csrfProtection, respondWithPayloadLength)
        app.use(bodyParserErrorHandler)

        const client = request.agent(app)
        const csrfToken = (await client.get('/csrf').expect(200)).body.token as string
        const importPayload = 's'.repeat(1_100_000)

        await client.post('/api/v1/metahubs/import').set('X-CSRF-Token', csrfToken).send({ payload: importPayload }).expect(401)
        await client
            .post('/api/v1/metahubs/import')
            .set('X-CSRF-Token', csrfToken)
            .set('X-Test-Authenticated', 'yes')
            .set('X-Test-Rate-Limit', 'blocked')
            .send({ payload: importPayload })
            .expect(429)

        await client
            .post('/api/v1/metahubs/import')
            .set('X-CSRF-Token', csrfToken)
            .set('X-Test-Authenticated', 'yes')
            .send({ payload: importPayload })
            .expect(200, { payloadLength: importPayload.length })

        await client
            .post('/api/v1/metahubs/import')
            .set('X-Test-Authenticated', 'yes')
            .send({ _csrf: csrfToken, payload: 'b'.repeat(1_100_000) })
            .expect(200, { payloadLength: 1_100_000 })

        await client
            .post('/api/v1/metahubs/import')
            .set('X-Test-Authenticated', 'yes')
            .type('form')
            .send({ _csrf: csrfToken, payload: 'f'.repeat(1_100_000) })
            .expect(200, { payloadLength: 1_100_000 })

        await client
            .post('/api/v1/metahubs/import')
            .set('X-Test-Authenticated', 'yes')
            .query({ _csrf: csrfToken })
            .send({ payload: 'query-token' })
            .expect(200, { payloadLength: 'query-token'.length })

        const snapshotHandlerCallsBeforeCsrfFailures = snapshotHandlerCalls
        await client.post('/api/v1/metahubs/import').set('X-Test-Authenticated', 'yes').send({ payload: 'missing-csrf' }).expect(403)
        await client
            .post('/api/v1/metahubs/import')
            .set('X-Test-Authenticated', 'yes')
            .set('X-CSRF-Token', 'invalid-token')
            .send({ payload: 'invalid-csrf' })
            .expect(403)
        expect(snapshotHandlerCalls).toBe(snapshotHandlerCallsBeforeCsrfFailures)

        const projectFile = 'p'.repeat(6_800_000)
        await client
            .put('/api/v1/metahub/00000000-0000-7000-8000-000000000001/playcanvas/projects/00000000-0000-7000-8000-000000000002/files')
            .set('X-CSRF-Token', csrfToken)
            .set('X-Test-Authenticated', 'yes')
            .send({ contentBase64: projectFile })
            .expect(200, { payloadLength: projectFile.length })

        const projectHandlerCallsBeforeCsrfFailures = projectHandlerCalls
        await client
            .put('/api/v1/metahub/00000000-0000-7000-8000-000000000001/playcanvas/projects/00000000-0000-7000-8000-000000000002/files')
            .set('X-Test-Authenticated', 'yes')
            .send({ contentBase64: 'missing-csrf' })
            .expect(403)
        await client
            .put('/api/v1/metahub/00000000-0000-7000-8000-000000000001/playcanvas/projects/00000000-0000-7000-8000-000000000002/files')
            .set('X-Test-Authenticated', 'yes')
            .set('X-CSRF-Token', 'invalid-token')
            .send({ contentBase64: 'invalid-csrf' })
            .expect(403)
        expect(projectHandlerCalls).toBe(projectHandlerCallsBeforeCsrfFailures)

        await client
            .put('/api/v1/metahub/00000000-0000-7000-8000-000000000001/playcanvas/projects/not-a-uuid/files')
            .set('X-CSRF-Token', csrfToken)
            .set('X-Test-Authenticated', 'yes')
            .send({ payload: 'u'.repeat(80_000) })
            .expect(413)

        await client
            .put('/api/v1/metahub/00000000-0000-7000-8000-000000000001/playcanvas/projects/00000000-0000-7000-8000-000000000002/unknown')
            .set('X-CSRF-Token', csrfToken)
            .set('X-Test-Authenticated', 'yes')
            .send({ payload: 'u'.repeat(80_000) })
            .expect(413)

        await client
            .post('/metahubs/import')
            .set('X-CSRF-Token', csrfToken)
            .send({ payload: 'u'.repeat(80_000) })
            .expect(413)

        await client
            .post('/api/v1/ordinary')
            .set('X-CSRF-Token', csrfToken)
            .send({ payload: 'o'.repeat(80_000) })
            .expect(413)

        await client
            .post('/api/v1/metahubs/import')
            .set('X-Test-Authenticated', 'yes')
            .send({ payload: 'x'.repeat(2_100_000) })
            .expect(413)
    })

    it('parses matchmaking JSON and URL-encoded bodies before CSRF validation', async () => {
        const app = express()
        installTestBodyParsers(app)
        app.use(session({ secret: 'body-parser-regression-test-secret', resave: false, saveUninitialized: false }))
        const csrfProtection = createCsrfProtection()
        app.get('/csrf', csrfProtection, (req, res) => res.json({ token: req.csrfToken() }))
        app.post('/matchmake/join/:roomName', csrfProtection, respondWithBody)

        const client = request.agent(app)
        const jsonToken = (await client.get('/csrf').expect(200)).body.token
        await client
            .post('/matchmake/join/flight')
            .send({ _csrf: jsonToken, sessionId: 'json-session' })
            .expect(200, {
                body: { _csrf: jsonToken, sessionId: 'json-session' }
            })

        const formToken = (await client.get('/csrf').expect(200)).body.token
        await client
            .post('/matchmake/join/flight')
            .type('form')
            .send({ _csrf: formToken, sessionId: 'form-session' })
            .expect(200, { body: { _csrf: formToken, sessionId: 'form-session' } })
    })
})
