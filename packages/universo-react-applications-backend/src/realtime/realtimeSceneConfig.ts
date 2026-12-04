import type { DbExecutor } from '@universo-react/utils'
import { qSchemaTable } from '@universo-react/database'
import { parseAndValidatePlayCanvasRuntimeManifest } from '../shared/playCanvasRuntimeManifest'
import type { ProductRuntimeAdapterManifest, ProductRuntimeAdapterRegistry } from './productRuntimeAdapterRegistry'
import type { RuntimeSceneConfig } from './fixedTickSceneRoomTypes'

export type PlayCanvasManifestRow = {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

export interface LoadedPublishedRuntimeSceneConfig {
    scene: RuntimeSceneConfig
    product: ProductRuntimeAdapterManifest
    productConfiguration: unknown
}

export const loadPublishedRuntimeSceneConfig = async (
    executor: DbExecutor,
    schemaName: string,
    binding: {
        projectId: string
        sceneId?: string | null
        checksum: string
        publicationId?: string | null
    },
    productAdapterRegistry?: ProductRuntimeAdapterRegistry
): Promise<LoadedPublishedRuntimeSceneConfig> => {
    const publishedFilter =
        binding.publicationId === undefined
            ? ''
            : `AND _upl_archived = false
          AND _app_published = true
          AND _app_archived = false
          AND publication_id IS NOT DISTINCT FROM $4`
    const params = [binding.projectId, binding.sceneId ?? null, binding.checksum]
    if (binding.publicationId !== undefined) params.push(binding.publicationId as string | null)
    const rows = await executor.query<PlayCanvasManifestRow>(
        `
        SELECT source_project_id, source_scene_id, manifest_checksum, runtime_manifest
        FROM ${qSchemaTable(schemaName, '_app_playcanvas_manifests')}
        WHERE _upl_deleted = false
          AND _app_deleted = false
          AND source_project_id = $1
          AND (($2::uuid IS NULL AND source_scene_id IS NULL) OR source_scene_id = $2::uuid)
          AND manifest_checksum = $3
          ${publishedFilter}
        ORDER BY source_scene_id ASC NULLS FIRST
        LIMIT 2
        `,
        params
    )
    const row = rows[0]
    if (rows.length > 1) {
        throw Object.assign(new Error('Realtime published scene is ambiguous'), { statusCode: 404 })
    }
    const manifest = row
        ? parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, {
              sourceProjectId: row.source_project_id,
              sourceSceneId: row.source_scene_id,
              manifestChecksum: row.manifest_checksum
          })
        : null
    if (!manifest) {
        throw Object.assign(new Error('Realtime published scene is not available'), { statusCode: 404 })
    }
    const resolved = productAdapterRegistry?.resolveRuntimeSceneConfigFromManifestMetadata(manifest.metadata)
    if (!resolved) {
        throw Object.assign(new Error('Realtime published scene is not available'), { statusCode: 404 })
    }
    return {
        scene: resolved.scene,
        product: resolved.manifest,
        productConfiguration: resolved.productConfiguration
    }
}
