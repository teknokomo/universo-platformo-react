import type { Request, Response } from 'express'
import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { createQueryHelper, resolveRuntimeSchema } from '../shared/runtimeHelpers'
import { computePlayCanvasRuntimeManifestChecksum, parseAndValidatePlayCanvasRuntimeManifest } from '../shared/playCanvasRuntimeManifest'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { parseProductRuntimeBrowserAdapterDescriptor } from '../realtime/productRuntimeAdapterDescriptor'
import { projectPlayCanvasRuntimeManifestMetadata } from '../services/playCanvasRuntimeManifestMetadata'

export { computePlayCanvasRuntimeManifestChecksum }

type PlayCanvasManifestRow = {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

const isTableExistsValue = (value: boolean | string | number | null | undefined): boolean =>
    value === true || value === 't' || value === 'true' || value === 1

export function createRuntimePlayCanvasController(getDbExecutor: () => DbExecutor) {
    const query = createQueryHelper(getDbExecutor)
    const resolveRegistry = (req: Request): ProductRuntimeAdapterRegistry | undefined =>
        req.app.locals.productRuntimeAdapterRegistry as ProductRuntimeAdapterRegistry | undefined

    const listManifests = async (req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'private, no-store')
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return

        const tableRows = await query<{ exists: boolean | string | number }>(
            req,
            `SELECT EXISTS (
                SELECT 1
                  FROM information_schema.tables
                 WHERE table_schema = $1
                   AND table_name = '_app_playcanvas_manifests'
            ) AS "exists"`,
            [ctx.schemaName]
        )
        if (!isTableExistsValue(tableRows[0]?.exists)) {
            res.json({ manifests: [] })
            return
        }

        const rows = await query<PlayCanvasManifestRow>(
            req,
            `SELECT source_project_id, source_scene_id, manifest_checksum, runtime_manifest
               FROM ${qSchemaTable(ctx.schemaName, '_app_playcanvas_manifests')}
              WHERE _upl_deleted = false
                AND _app_deleted = false
              ORDER BY source_project_id ASC, source_scene_id ASC NULLS FIRST`,
            []
        )

        const registry = resolveRegistry(req)
        const manifests = rows.map((row) => {
            const parsed = parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, {
                sourceProjectId: row.source_project_id,
                sourceSceneId: row.source_scene_id,
                manifestChecksum: row.manifest_checksum
            })
            const projected = projectPlayCanvasRuntimeManifestMetadata(parsed.metadata, registry)
            const { metadata: _untrustedMetadata, ...manifestWithoutMetadata } = parsed
            return {
                ...manifestWithoutMetadata,
                ...(projected.metadata ? { metadata: projected.metadata } : {}),
                sceneId: parsed.sceneId ?? null,
                ...(projected.browserAdapter ? { browserAdapter: projected.browserAdapter } : {})
            }
        })

        res.json({ manifests })
    }

    const getBrowserAdapter = async (req: Request, res: Response) => {
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return

        const descriptor = parseProductRuntimeBrowserAdapterDescriptor(req.query)
        if (!descriptor) {
            res.status(400).json({ error: 'PRODUCT_ADAPTER_CONFIGURATION_INVALID' })
            return
        }

        const registry = resolveRegistry(req)
        if (!registry) {
            res.status(404).json({ error: 'PRODUCT_ADAPTER_NOT_FOUND' })
            return
        }

        const tableRows = await query<{ exists: boolean | string | number }>(
            req,
            `SELECT EXISTS (
                SELECT 1
                  FROM information_schema.tables
                 WHERE table_schema = $1
                   AND table_name = '_app_playcanvas_manifests'
            ) AS "exists"`,
            [ctx.schemaName]
        )
        if (!isTableExistsValue(tableRows[0]?.exists)) {
            res.status(404).json({ error: 'PRODUCT_ADAPTER_NOT_FOUND' })
            return
        }

        const rows = await query<PlayCanvasManifestRow>(
            req,
            `SELECT source_project_id, source_scene_id, manifest_checksum, runtime_manifest
               FROM ${qSchemaTable(ctx.schemaName, '_app_playcanvas_manifests')}
              WHERE _upl_deleted = false
                AND _app_deleted = false
              ORDER BY source_project_id ASC, source_scene_id ASC NULLS FIRST`,
            []
        )

        let isBoundToApplicationManifest = false
        for (const row of rows) {
            const parsed = parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, {
                sourceProjectId: row.source_project_id,
                sourceSceneId: row.source_scene_id,
                manifestChecksum: row.manifest_checksum
            })
            const manifestDescriptor = projectPlayCanvasRuntimeManifestMetadata(parsed.metadata, registry).browserAdapter
            if (
                manifestDescriptor &&
                manifestDescriptor.productId === descriptor.productId &&
                manifestDescriptor.productVersion === descriptor.productVersion &&
                manifestDescriptor.protocolVersion === descriptor.protocolVersion &&
                manifestDescriptor.schemaFingerprint === descriptor.schemaFingerprint &&
                manifestDescriptor.adapterAbiVersion === descriptor.adapterAbiVersion &&
                manifestDescriptor.artifactHash === descriptor.artifactHash
            ) {
                isBoundToApplicationManifest = true
            }
        }

        if (!isBoundToApplicationManifest) {
            res.status(404).json({ error: 'PRODUCT_ADAPTER_NOT_FOUND' })
            return
        }

        try {
            const artifact = registry.resolveBrowserArtifact(descriptor)
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
            res.setHeader('Content-Length', artifact.bytes.byteLength)
            res.setHeader('Cache-Control', 'private, no-store')
            res.setHeader('X-Content-Type-Options', 'nosniff')
            res.send(artifact.bytes)
        } catch (error) {
            if (error instanceof ProductRuntimeAdapterError) {
                res.status(error.statusCode).json({ error: error.code })
                return
            }
            throw error
        }
    }

    return {
        listManifests,
        getBrowserAdapter
    }
}
