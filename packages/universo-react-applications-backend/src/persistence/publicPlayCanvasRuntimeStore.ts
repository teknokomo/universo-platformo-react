import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'

export interface PublicPlayCanvasRuntimeManifestRow {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

const isTableExistsValue = (value: boolean | string | number | null | undefined): boolean =>
    value === true || value === 't' || value === 'true' || value === 1

/** Read only the active public application's published PlayCanvas manifests. */
export const listPublicPlayCanvasRuntimeManifests = async (
    executor: DbExecutor,
    schemaName: string,
    publicationId: string | null
): Promise<PublicPlayCanvasRuntimeManifestRow[]> => {
    const tableRows = await executor.query<{ exists: boolean | string | number }>(
        `SELECT EXISTS (
            SELECT 1
              FROM information_schema.tables
             WHERE table_schema = $1
               AND table_name = '_app_playcanvas_manifests'
        ) AS "exists"`,
        [schemaName]
    )
    if (!isTableExistsValue(tableRows[0]?.exists)) return []

    return executor.query<PublicPlayCanvasRuntimeManifestRow>(
        `SELECT source_project_id, source_scene_id, manifest_checksum, runtime_manifest
           FROM ${qSchemaTable(schemaName, '_app_playcanvas_manifests')}
          WHERE _upl_archived = false
            AND _upl_deleted = false
            AND _app_published = true
            AND _app_archived = false
            AND _app_deleted = false
            AND publication_id IS NOT DISTINCT FROM $1
          ORDER BY source_project_id ASC, source_scene_id ASC NULLS FIRST`,
        [publicationId]
    )
}
