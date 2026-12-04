import express from 'express'
import type { Request, Response } from 'express'
import request from 'supertest'
import {
    PLAYCANVAS_PROJECT_JSON_BODY_LIMIT_BYTES,
    createPlayCanvasProjectJsonBodyParser,
    createSnapshotImportJsonBodyParser,
    isRouteScopedJsonBodyRequest
} from '../domains/shared/routeScopedJsonBodyParsers'

const metahubId = '00000000-0000-7000-8000-000000000001'
const publicationId = '00000000-0000-7000-8000-000000000002'
const projectId = '00000000-0000-7000-8000-000000000003'
const sceneId = '00000000-0000-7000-8000-000000000004'

describe('route-scoped large body parsers', () => {
    it('matches only registered snapshot, native PlayCanvas and large Editor JSON write routes', () => {
        expect(isRouteScopedJsonBodyRequest('POST', '/metahubs/import')).toBe(false)
        expect(isRouteScopedJsonBodyRequest('POST', '/api/v1/metahubs/import')).toBe(true)
        expect(isRouteScopedJsonBodyRequest('POST', '/api/v1/metahubs/import/')).toBe(true)
        expect(isRouteScopedJsonBodyRequest('POST', '/api/v1/metahubs/import//')).toBe(false)
        expect(
            isRouteScopedJsonBodyRequest('POST', `/api/v1/metahub/${metahubId}/publication/${publicationId}/versions/import?source=test`)
        ).toBe(true)
        expect(isRouteScopedJsonBodyRequest('PUT', `/api/v1/metahub/${metahubId}/playcanvas/projects/${projectId}/scenes/${sceneId}`)).toBe(
            true
        )
        expect(isRouteScopedJsonBodyRequest('PATCH', `/api/v1/metahub/${metahubId}/playcanvas/projects/${projectId}`)).toBe(true)
        expect(
            isRouteScopedJsonBodyRequest(
                'PUT',
                `/api/v1/metahub/${metahubId}/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`
            )
        ).toBe(true)
        expect(
            isRouteScopedJsonBodyRequest(
                'PUT',
                `/api/v1/metahub/${metahubId}/playcanvas/editor-compatible/projects/${projectId}/sourcefiles/main.mjs`
            )
        ).toBe(true)
        expect(isRouteScopedJsonBodyRequest('PUT', `/API/V1/METAHUB/${metahubId}/PLAYCANVAS/PROJECTS/${projectId}/FILES/`)).toBe(true)
        expect(isRouteScopedJsonBodyRequest('GET', '/api/v1/metahubs/import')).toBe(false)
        expect(isRouteScopedJsonBodyRequest('POST', '/api/v1/metahubs')).toBe(false)
        expect(isRouteScopedJsonBodyRequest('POST', `/metahub/${metahubId}/playcanvas/projects`)).toBe(false)
        expect(isRouteScopedJsonBodyRequest('PUT', `/metahub/${metahubId}/playcanvas/projects/${projectId}/unknown`)).toBe(false)
        expect(isRouteScopedJsonBodyRequest('PUT', `/metahub/not-a-uuid/playcanvas/projects/${projectId}/files`)).toBe(false)
        expect(
            isRouteScopedJsonBodyRequest('POST', `/metahub/${metahubId}/playcanvas/editor-compatible/projects/${projectId}/assets`)
        ).toBe(false)
    })

    it('accepts snapshot imports larger than the shared API body limit', async () => {
        const app = express()
        app.post('/metahubs/import', createSnapshotImportJsonBodyParser('2mb'), (req, res) => respondWithLength(req, res, 'payload'))

        const payload = 's'.repeat(1_100_000)
        await request(app).post('/metahubs/import').send({ payload }).expect(200, { payloadLength: payload.length })
    })

    it('accepts a large URL-encoded snapshot import within the route limit', async () => {
        const app = express()
        app.post('/metahubs/import', createSnapshotImportJsonBodyParser('2mb'), (req, res) => respondWithLength(req, res, 'payload'))

        const payload = 'f'.repeat(1_100_000)
        await request(app)
            .post('/metahubs/import')
            .type('form')
            .send({ _csrf: 'test-token', payload })
            .expect(200, { payloadLength: payload.length })
    })

    it('rejects snapshot imports above their configured parser limit', async () => {
        const app = express()
        app.post('/metahubs/import', createSnapshotImportJsonBodyParser('1kb'), (_req, res) => res.sendStatus(200))

        await request(app)
            .post('/metahubs/import')
            .send({ payload: 's'.repeat(2_000) })
            .expect(413)
    })

    it('bounds native PlayCanvas writes to cover the combined scene and file envelopes', async () => {
        expect(PLAYCANVAS_PROJECT_JSON_BODY_LIMIT_BYTES).toBeGreaterThan(22 * 1024 * 1024)
        const app = express()
        app.put('/metahub/hub/playcanvas/projects/project/files', createPlayCanvasProjectJsonBodyParser(), (req, res) =>
            respondWithLength(req, res, 'contentBase64')
        )

        const contentBase64 = 'p'.repeat(6_800_000)
        await request(app)
            .put('/metahub/hub/playcanvas/projects/project/files')
            .send({ contentBase64 })
            .expect(200, { payloadLength: contentBase64.length })
    })

    it('rejects native PlayCanvas writes above the configured parser limit', async () => {
        const app = express()
        app.put('/projects/:projectId/files', createPlayCanvasProjectJsonBodyParser('1kb'), (_req, res) => res.sendStatus(200))

        await request(app)
            .put(`/projects/${projectId}/files`)
            .send({ contentBase64: 'p'.repeat(2_000) })
            .expect(413)
    })
})

const respondWithLength = (req: Request, res: Response, field: string): void => {
    const value = req.body?.[field]
    res.json({ payloadLength: typeof value === 'string' ? value.length : null })
}
