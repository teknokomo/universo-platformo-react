import express from 'express'
import type { ErrorRequestHandler, RequestHandler } from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import {
    createEditorSceneJsonBodyParser,
    createEditorSourceFileJsonBodyParser,
    EDITOR_SCENE_JSON_BODY_LIMIT_BYTES,
    EDITOR_SOURCE_FILE_JSON_BODY_LIMIT_BYTES
} from './bodyParser'

const bodyParserErrorHandler: ErrorRequestHandler = (error, _req, res, _next) =>
    res.status(typeof error?.status === 'number' ? error.status : 500).end()

describe('PlayCanvas Editor JSON body parsers', () => {
    it('covers the maximum schema payloads after JSON escaping', () => {
        expect(EDITOR_SCENE_JSON_BODY_LIMIT_BYTES).toBeGreaterThan(15 * 1024 * 1024)
        expect(EDITOR_SOURCE_FILE_JSON_BODY_LIMIT_BYTES).toBeGreaterThan(30 * 1024 * 1024)
    })

    it('rejects Editor scene writes above their configured parser limit', async () => {
        const app = express()
        app.put('/scenes/:sceneId', createEditorSceneJsonBodyParser('1kb'), (_req, res) => res.sendStatus(200))
        app.use(bodyParserErrorHandler)

        await request(app)
            .put('/scenes/scene-1')
            .send({ payload: 's'.repeat(2_000) })
            .expect(413)
    })

    it('rejects Editor sourcefile writes above their configured parser limit', async () => {
        const app = express()
        app.put('/sourcefiles/:sourceFileId', createEditorSourceFileJsonBodyParser('1kb'), (_req, res) => res.sendStatus(200))
        app.use(bodyParserErrorHandler)

        await request(app)
            .put('/sourcefiles/ship-script.mjs')
            .send({ content: 's'.repeat(2_000) })
            .expect(413)
    })

    it('parses bounded URL-encoded Editor writes before the compatibility CSRF guard', async () => {
        const app = express()
        const requireBodyCsrfToken: RequestHandler = (req, res, next) =>
            req.body?._csrf === 'session-token' ? next() : res.sendStatus(403)
        app.put(
            '/scenes/:sceneId',
            (_req, _res, next) => next(),
            createEditorSceneJsonBodyParser('2mb'),
            requireBodyCsrfToken,
            (req, res) => res.json({ scene: req.body.scene })
        )

        await request(app)
            .put('/scenes/scene-1')
            .type('form')
            .send({ _csrf: 'session-token', scene: 's'.repeat(1_100_000) })
            .expect(200, { scene: 's'.repeat(1_100_000) })
    })
})
