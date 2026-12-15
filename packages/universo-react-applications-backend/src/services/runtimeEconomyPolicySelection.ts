import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { ProductRuntimeAdapterError, type ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { parseAndValidatePlayCanvasRuntimeManifest } from '../shared/playCanvasRuntimeManifest'
import { throwEconomyFailure } from './runtimeEconomySupport'
import { resolveMmoommPilotSkillEffectsPolicyFromManifestMetadata } from './runtimeMmoommCommandPolicySelection'

type RuntimePlayCanvasManifestRow = {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

type ResolvedEconomyPolicy = NonNullable<ReturnType<ProductRuntimeAdapterRegistry['resolveEconomyPolicyFromManifestMetadata']>>
type PilotSkillEffectsPolicy = Readonly<{
    calculateMmoommPilotSkillEffects: (...args: unknown[]) => unknown
}>

export interface RuntimeEconomyPolicySelection {
    economyPolicy: ResolvedEconomyPolicy['policy']
    pilotSkillEffectsPolicy?: PilotSkillEffectsPolicy
}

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
const resolveRuntimeEconomyPolicySelectionInternal = async (
    executor: DbExecutor,
    schemaName: string,
    registry: ProductRuntimeAdapterRegistry | undefined,
    includePilotSkillEffectsPolicy: boolean
): Promise<RuntimeEconomyPolicySelection> => {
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

    const policies = new Map<string, RuntimeEconomyPolicySelection>()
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
            if (resolved) {
                const identity = policyIdentity(resolved.manifest)
                if (includePilotSkillEffectsPolicy && resolved.manifest.productId === 'universo-mmoomm') {
                    const pilotEffects = resolveMmoommPilotSkillEffectsPolicyFromManifestMetadata(manifest.metadata, registry)
                    if (!pilotEffects || policyIdentity(pilotEffects.manifest) !== identity) return failClosed()
                    policies.set(identity, {
                        economyPolicy: resolved.policy,
                        pilotSkillEffectsPolicy: pilotEffects.policy
                    })
                } else {
                    policies.set(identity, { economyPolicy: resolved.policy })
                }
            }
        } catch (error) {
            if (error instanceof ProductRuntimeAdapterError) return failClosed()
            throw error
        }
    }

    if (policies.size !== 1) return failClosed()
    return policies.values().next().value as RuntimeEconomyPolicySelection
}

export const resolveRuntimeEconomyPolicySelection = (
    executor: DbExecutor,
    schemaName: string,
    registry: ProductRuntimeAdapterRegistry | undefined
): Promise<RuntimeEconomyPolicySelection> => resolveRuntimeEconomyPolicySelectionInternal(executor, schemaName, registry, true)

export const resolveRuntimeEconomyPolicy = async (
    executor: DbExecutor,
    schemaName: string,
    registry: ProductRuntimeAdapterRegistry | undefined
): Promise<ResolvedEconomyPolicy['policy']> =>
    (await resolveRuntimeEconomyPolicySelectionInternal(executor, schemaName, registry, false)).economyPolicy
