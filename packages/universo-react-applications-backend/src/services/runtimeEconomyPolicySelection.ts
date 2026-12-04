import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { parseAndValidatePlayCanvasRuntimeManifest } from '../shared/playCanvasRuntimeManifest'
import { throwEconomyFailure } from './runtimeEconomySupport'

type RuntimePlayCanvasManifestRow = {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

type ResolvedEconomyPolicy = NonNullable<ReturnType<ProductRuntimeAdapterRegistry['resolveEconomyPolicyFromManifestMetadata']>>

const isTableExistsValue = (value: boolean | string | number | null | undefined): boolean =>
    value === true || value === 't' || value === 'true' || value === 1

const policyIdentity = (manifest: ResolvedEconomyPolicy['manifest']): string =>
    JSON.stringify([
        manifest.productId,
        manifest.productVersion,
        manifest.protocolVersion,
        manifest.schemaFingerprint,
        manifest.artifactHash ?? null,
        manifest.browserAdapter?.adapterAbiVersion ?? null
    ])

const failClosed = (): never => throwEconomyFailure('ECONOMY_MARKET_DISABLED', 'The application economy policy is unavailable')

/** Resolve the product rules only from checksum-validated manifests persisted in the authorized application schema. */
export const resolveRuntimeEconomyPolicy = async (
    executor: DbExecutor,
    schemaName: string,
    registry: ProductRuntimeAdapterRegistry | undefined
): Promise<ResolvedEconomyPolicy['policy']> => {
    if (!registry) return failClosed()

    const tableStatus = await executor.query<{ exists: boolean | string | number }>(
        `SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = $1
              AND table_name = $2
        ) AS "exists"`,
        [schemaName, '_app_playcanvas_manifests']
    )
    if (!isTableExistsValue(tableStatus[0]?.exists)) return failClosed()

    const rows = await executor.query<RuntimePlayCanvasManifestRow>(
        `SELECT source_project_id, source_scene_id, manifest_checksum, runtime_manifest
         FROM ${qSchemaTable(schemaName, '_app_playcanvas_manifests')}
         WHERE _upl_deleted = false
           AND _app_deleted = false
           AND _upl_archived = false
           AND _app_published = true
           AND _app_archived = false
         ORDER BY source_project_id ASC, source_scene_id ASC NULLS FIRST`,
        []
    )

    const policies = new Map<string, ResolvedEconomyPolicy['policy']>()
    for (const row of rows) {
        let manifest
        try {
            manifest = parseAndValidatePlayCanvasRuntimeManifest(row.runtime_manifest, {
                sourceProjectId: row.source_project_id,
                sourceSceneId: row.source_scene_id,
                manifestChecksum: row.manifest_checksum
            })
        } catch {
            return failClosed()
        }

        try {
            const resolved = registry.resolveEconomyPolicyFromManifestMetadata(manifest.metadata)
            if (resolved) policies.set(policyIdentity(resolved.manifest), resolved.policy)
        } catch (error) {
            if (error instanceof ProductRuntimeAdapterError) return failClosed()
            throw error
        }
    }

    if (policies.size !== 1) return failClosed()
    return policies.values().next().value as ResolvedEconomyPolicy['policy']
}
