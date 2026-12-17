import type { Request, Response } from 'express'
import { qSchemaTable } from '@universo-react/database'
import { playcanvasCanvasWidgetConfigSchema } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { createQueryHelper, resolveRuntimeSchema } from '../shared/runtimeHelpers'
import { computePlayCanvasRuntimeManifestChecksum, parseAndValidatePlayCanvasRuntimeManifest } from '../shared/playCanvasRuntimeManifest'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { parseProductRuntimeBrowserAdapterDescriptor } from '../realtime/productRuntimeAdapterDescriptor'
import {
    MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES,
    productRuntimeBrowserUiArtifactDescriptorSchema,
    type ProductRuntimeBrowserUiArtifactDescriptor
} from '../realtime/productRuntimeAdapterTypes'
import { projectPlayCanvasRuntimeManifestMetadata } from '../services/playCanvasRuntimeManifestMetadata'

export { computePlayCanvasRuntimeManifestChecksum }

type PlayCanvasManifestRow = {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

type PlayCanvasSourceWidgetRow = {
    widgetId: string
    scopeEntityId: string | null
    config: unknown
}

type PlayCanvasSourceWidgetBinding = {
    projectId: string
    sceneId: string | null
    checksum: string
    widgetId: string
    scopeEntityId: string | null
    title?: unknown
}

const isTableExistsValue = (value: boolean | string | number | null | undefined): boolean =>
    value === true || value === 't' || value === 'true' || value === 1

const browserUiQueryKeys = new Set([
    'artifactType',
    'browserUiAbiVersion',
    'productId',
    'productVersion',
    'hostContractVersion',
    'moduleFormat',
    'artifactHash'
])

const readSingleQueryString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

const readPositiveSafeInteger = (value: unknown): number | undefined => {
    if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value)) return undefined
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : undefined
}

const parseBrowserUiDescriptor = (query: Request['query']): ProductRuntimeBrowserUiArtifactDescriptor | undefined => {
    if (Object.keys(query).some((key) => !browserUiQueryKeys.has(key))) return undefined
    const parsed = productRuntimeBrowserUiArtifactDescriptorSchema.safeParse({
        artifactType: readSingleQueryString(query.artifactType),
        browserUiAbiVersion: readPositiveSafeInteger(query.browserUiAbiVersion),
        productId: readSingleQueryString(query.productId),
        productVersion: readSingleQueryString(query.productVersion),
        hostContractVersion: readPositiveSafeInteger(query.hostContractVersion),
        moduleFormat: readSingleQueryString(query.moduleFormat),
        artifactHash: readSingleQueryString(query.artifactHash)
    })
    return parsed.success ? parsed.data : undefined
}

const sameBrowserUiDescriptor = (
    left: ProductRuntimeBrowserUiArtifactDescriptor,
    right: ProductRuntimeBrowserUiArtifactDescriptor
): boolean =>
    left.artifactType === right.artifactType &&
    left.browserUiAbiVersion === right.browserUiAbiVersion &&
    left.productId === right.productId &&
    left.productVersion === right.productVersion &&
    left.hostContractVersion === right.hostContractVersion &&
    left.moduleFormat === right.moduleFormat &&
    left.artifactHash === right.artifactHash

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

        const widgetTables = await query<{ widgetsExist: boolean | string | number; layoutsExist: boolean | string | number }>(
            req,
            `SELECT
                EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = '_app_widgets') AS "widgetsExist",
                EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = $2 AND table_name = '_app_layouts') AS "layoutsExist"`,
            [ctx.schemaName, ctx.schemaName]
        )
        let sourceWidgets: PlayCanvasSourceWidgetBinding[] = []
        if (isTableExistsValue(widgetTables[0]?.widgetsExist) && isTableExistsValue(widgetTables[0]?.layoutsExist)) {
            const widgetRows = await query<PlayCanvasSourceWidgetRow>(
                req,
                `SELECT w.id::text AS "widgetId", l.scope_entity_id::text AS "scopeEntityId", w.config
                   FROM ${qSchemaTable(ctx.schemaName, '_app_widgets')} w
                   INNER JOIN ${qSchemaTable(ctx.schemaName, '_app_layouts')} l ON l.id = w.layout_id
                  WHERE w.widget_key = $1
                    AND w.is_active = true
                    AND w._upl_deleted = false
                    AND w._app_deleted = false
                    AND l.is_active = true
                    AND l._upl_deleted = false
                    AND l._app_deleted = false
                  ORDER BY l.is_default DESC, l.sort_order ASC, w.sort_order ASC, w.id ASC`,
                ['playcanvasCanvas']
            )
            sourceWidgets = widgetRows.flatMap((row) => {
                const parsed = playcanvasCanvasWidgetConfigSchema.safeParse(row.config)
                if (!parsed.success || !parsed.data) return []
                const binding = parsed.data.runtimeManifest
                if (!binding || binding.source !== 'publishedManifest') return []
                return [
                    {
                        projectId: binding.projectId,
                        sceneId: binding.sceneId ?? null,
                        checksum: binding.checksum,
                        widgetId: row.widgetId,
                        scopeEntityId: row.scopeEntityId,
                        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {})
                    }
                ]
            })
        }

        const registry = resolveRegistry(req)
        const manifests = rows.map((row) => {
            const parsed = parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, {
                sourceProjectId: row.source_project_id,
                sourceSceneId: row.source_scene_id,
                manifestChecksum: row.manifest_checksum
            })
            const projected = projectPlayCanvasRuntimeManifestMetadata(parsed.metadata, registry, { includeBrowserUi: true })
            const { metadata: _untrustedMetadata, ...manifestWithoutMetadata } = parsed
            return {
                ...manifestWithoutMetadata,
                ...(projected.metadata ? { metadata: projected.metadata } : {}),
                sceneId: parsed.sceneId ?? null,
                sourceWidgets: sourceWidgets
                    .filter(
                        (widget) =>
                            widget.projectId === parsed.projectId &&
                            widget.sceneId === (parsed.sceneId ?? null) &&
                            widget.checksum === parsed.checksum
                    )
                    .map(({ widgetId, scopeEntityId, title }) => ({ widgetId, scopeEntityId, ...(title !== undefined ? { title } : {}) })),
                ...(projected.browserAdapter ? { browserAdapter: projected.browserAdapter } : {}),
                ...(projected.browserUi ? { browserUi: projected.browserUi } : {})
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

    const getBrowserUi = async (req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        const { applicationId } = req.params
        const ctx = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId)
        if (!ctx) return

        const descriptor = parseBrowserUiDescriptor(req.query)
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

        const isPublishedForApplication = rows.some((row) => {
            const parsed = parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, {
                sourceProjectId: row.source_project_id,
                sourceSceneId: row.source_scene_id,
                manifestChecksum: row.manifest_checksum
            })
            const manifestDescriptor = projectPlayCanvasRuntimeManifestMetadata(parsed.metadata, registry, {
                includeBrowserUi: true
            }).browserUi
            return manifestDescriptor !== undefined && sameBrowserUiDescriptor(manifestDescriptor, descriptor)
        })
        if (!isPublishedForApplication) {
            res.status(404).json({ error: 'PRODUCT_ADAPTER_NOT_FOUND' })
            return
        }

        try {
            const artifact = registry.resolveBrowserUiArtifact(descriptor)
            if (artifact.bytes.length === 0 || artifact.bytes.length > MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
            }
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
            res.setHeader('Content-Length', artifact.bytes.byteLength)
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
        getBrowserAdapter,
        getBrowserUi
    }
}
