import type { Request, Response } from 'express'
import { z } from 'zod'
import { uuidV7Schema } from '@universo-react/types'
import { getRequestDbExecutor, getRequestDbSession, type DbExecutor } from '../../../utils'
import { ensureMetahubAccess } from '../../shared/guards'
import { resolveUserId } from '../../shared/routeAuth'
import type { PlayCanvasRuntimeManifestMetadataNormalizer } from '../../playcanvas-projects/services/playCanvasRuntimeManifestMetadata'
import {
    applyMetahubPublicationForkUpdate,
    MetahubPublicationForkUpdateError,
    previewMetahubPublicationForkUpdate
} from '../services/MetahubPublicationForkUpdateService'

const snapshotHashSchema = z.string().regex(/^[a-f0-9]{64}$/u)

const previewInputSchema = z
    .object({
        publicationId: uuidV7Schema,
        publicationVersionId: uuidV7Schema,
        snapshotHash: snapshotHashSchema
    })
    .strict()

const applyInputSchema = previewInputSchema.extend({ previewFingerprint: snapshotHashSchema }).strict()

export function createMetahubPublicationForkController(
    getDbExecutor: () => DbExecutor,
    normalizeRuntimeManifestMetadata?: PlayCanvasRuntimeManifestMetadataNormalizer
) {
    const previewUpdate = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })
        const parsed = previewInputSchema.safeParse(req.body ?? {})
        if (!parsed.success) return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })

        const { metahubId } = req.params
        const executor = getRequestDbExecutor(req, getDbExecutor())
        await ensureMetahubAccess(executor, userId, metahubId, 'manageMetahub', getRequestDbSession(req))

        try {
            const data = await previewMetahubPublicationForkUpdate(
                executor,
                userId,
                metahubId,
                parsed.data,
                normalizeRuntimeManifestMetadata
            )
            return res.json({ success: true, data })
        } catch (error) {
            if (!(error instanceof MetahubPublicationForkUpdateError)) throw error
            return res.status(error.statusCode).json({
                error: error.code,
                code: error.code,
                ...(error.details ? { details: error.details } : {})
            })
        }
    }

    const applyUpdate = async (req: Request, res: Response) => {
        const userId = resolveUserId(req)
        if (!userId) return res.status(401).json({ error: 'Unauthorized' })
        const parsed = applyInputSchema.safeParse(req.body ?? {})
        if (!parsed.success) return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })

        const { metahubId } = req.params
        const executor = getRequestDbExecutor(req, getDbExecutor())
        await ensureMetahubAccess(executor, userId, metahubId, 'manageMetahub', getRequestDbSession(req))

        try {
            const { previewFingerprint, ...incomingPin } = parsed.data
            const result = await applyMetahubPublicationForkUpdate(
                executor,
                userId,
                metahubId,
                incomingPin,
                previewFingerprint,
                normalizeRuntimeManifestMetadata
            )
            return res.json({ success: true, data: result })
        } catch (error) {
            if (!(error instanceof MetahubPublicationForkUpdateError)) throw error
            return res.status(error.statusCode).json({
                error: error.code,
                code: error.code,
                ...(error.details ? { details: error.details } : {})
            })
        }
    }

    return { previewUpdate, applyUpdate }
}
