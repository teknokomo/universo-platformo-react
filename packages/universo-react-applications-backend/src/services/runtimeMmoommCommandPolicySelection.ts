import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import type { ProductRuntimeAdapter, ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { ProductRuntimeAdapterError } from '../realtime/productRuntimeAdapterRegistry'
import { parseAndValidatePlayCanvasRuntimeManifest } from '../shared/playCanvasRuntimeManifest'
import { UpdateFailure } from '../shared/runtimeHelpers'
import type { MmoommShipOperationsPolicy } from './runtimeMmoommShipOperationsContract'

const MMOOMM_PRODUCT_ID = 'universo-mmoomm'
const COMMAND_POLICY_METHODS = [
    'createMmoommGateTransferState',
    'transitionMmoommGateTransfer',
    'createMmoommControllerLeaseState',
    'transitionMmoommControllerLease',
    'authorizeMmoommControllerWrite',
    'calculateMmoommShipOperationsCargo',
    'transferMmoommShipInventory',
    'validateMmoommShipFitting',
    'saveMmoommShipFittingPreset',
    'applyMmoommShipFittingPreset',
    'createMmoommOrganizationState',
    'transitionMmoommOrganizationState',
    'createMmoommLogisticsState',
    'transitionMmoommLogisticsShipment',
    'parseMmoommLogisticsState',
    'createMmoommPilotSkillsState',
    'transitionMmoommPilotSkills',
    'calculateMmoommPilotSkillEffects',
    'createMmoommStructurePlacementState',
    'transitionMmoommStructurePlacement',
    'createMmoommShipIntegrityState',
    'transitionMmoommShipIntegrity',
    'parseMmoommShipIntegrityState'
] as const

type RuntimePlayCanvasManifestRow = {
    source_project_id: string
    source_scene_id: string | null
    manifest_checksum: string
    runtime_manifest: unknown
}

export interface MmoommCommandPolicy extends Partial<MmoommShipOperationsPolicy> {
    createMmoommGateTransferState: (...args: unknown[]) => unknown
    transitionMmoommGateTransfer: (...args: unknown[]) => unknown
    createMmoommControllerLeaseState: (...args: unknown[]) => unknown
    transitionMmoommControllerLease: (...args: unknown[]) => unknown
    authorizeMmoommControllerWrite: (...args: unknown[]) => unknown
    createMmoommProductionState?: (...args: unknown[]) => unknown
    transitionMmoommProductionJob?: (...args: unknown[]) => unknown
    createRemoteFactoryState?: (...args: unknown[]) => unknown
    advanceRemoteFactory?: (...args: unknown[]) => unknown
    applyRemoteFactoryOperation?: (...args: unknown[]) => unknown
    parseRemoteFactoryConfig?: (...args: unknown[]) => unknown
    parseRemoteFactoryState?: (...args: unknown[]) => unknown
    createMmoommOnboardingState?: (...args: unknown[]) => unknown
    transitionMmoommOnboarding?: (...args: unknown[]) => unknown
    parseMmoommOnboardingState?: (...args: unknown[]) => unknown
    createMmoommLogisticsState?: (...args: unknown[]) => unknown
    transitionMmoommLogisticsShipment?: (...args: unknown[]) => unknown
    parseMmoommLogisticsState?: (...args: unknown[]) => unknown
    createMmoommPilotSkillsState?: (...args: unknown[]) => unknown
    transitionMmoommPilotSkills?: (...args: unknown[]) => unknown
    calculateMmoommPilotSkillEffects?: (...args: unknown[]) => unknown
    createMmoommStructurePlacementState?: (...args: unknown[]) => unknown
    transitionMmoommStructurePlacement?: (...args: unknown[]) => unknown
    createMmoommShipIntegrityState?: (...args: unknown[]) => unknown
    transitionMmoommShipIntegrity?: (...args: unknown[]) => unknown
    parseMmoommShipIntegrityState?: (...args: unknown[]) => unknown
    createMmoommOrganizationState?: (...args: unknown[]) => unknown
    transitionMmoommOrganizationState?: (...args: unknown[]) => unknown
    transitionMmoommMissionProgression?: (definition: unknown, state: unknown, command: unknown) => unknown
}

export interface ResolvedMmoommCommandPolicy {
    manifest: ProductRuntimeAdapter['manifest']
    policy: MmoommCommandPolicy
}

const isTableExistsValue = (value: boolean | string | number | null | undefined): boolean =>
    value === true || value === 't' || value === 'true' || value === 1

const policyIdentity = (manifest: ProductRuntimeAdapter['manifest']): string =>
    JSON.stringify([
        manifest.productId,
        manifest.productVersion,
        manifest.protocolVersion,
        manifest.schemaFingerprint,
        manifest.artifactHash ?? null,
        manifest.browserAdapter?.adapterAbiVersion ?? null
    ])

const failClosed = (): never => {
    throw new UpdateFailure(409, {
        error: 'MMOOMM runtime commands are unavailable for this application',
        code: 'RUNTIME_COMMAND_NOT_AVAILABLE'
    })
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

const readOwnDataProperty = (value: object, key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor && descriptor.enumerable && 'value' in descriptor ? descriptor.value : undefined
}

const resolveCommandPolicyFromManifestMetadata = (
    metadata: unknown,
    registry: ProductRuntimeAdapterRegistry
): ResolvedMmoommCommandPolicy | undefined => {
    if (!isPlainRecord(metadata) || readOwnDataProperty(metadata, 'productId') !== MMOOMM_PRODUCT_ID) return undefined

    const matches = registry.list().flatMap((adapter) => {
        if (adapter.manifest.productId !== MMOOMM_PRODUCT_ID || typeof adapter.normalizePlayCanvasRuntimeManifestMetadata !== 'function') {
            return []
        }

        try {
            const normalized = adapter.normalizePlayCanvasRuntimeManifestMetadata(metadata)
            if (!isPlainRecord(normalized) || normalized.productId !== MMOOMM_PRODUCT_ID) return []

            const candidate = adapter as ProductRuntimeAdapter & { createMmoommCommandPolicy?: () => unknown }
            if (typeof candidate.createMmoommCommandPolicy !== 'function') {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
            }
            const rawPolicy = candidate.createMmoommCommandPolicy()
            if (!isPlainRecord(rawPolicy) || COMMAND_POLICY_METHODS.some((name) => typeof rawPolicy[name] !== 'function')) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
            }

            return [
                {
                    manifest: { ...adapter.manifest },
                    policy: rawPolicy as unknown as MmoommCommandPolicy
                }
            ]
        } catch (error) {
            if (error instanceof ProductRuntimeAdapterError) throw error
            throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
    })

    if (matches.length > 1) throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
    return matches[0]
}

export const resolveMmoommPilotSkillEffectsPolicyFromManifestMetadata = (
    metadata: unknown,
    registry: ProductRuntimeAdapterRegistry
):
    | Readonly<{
          manifest: ProductRuntimeAdapter['manifest']
          policy: Readonly<{
              calculateMmoommPilotSkillEffects: (...args: unknown[]) => unknown
          }>
      }>
    | undefined => {
    const resolved = resolveCommandPolicyFromManifestMetadata(metadata, registry)
    if (!resolved) return undefined
    const calculate = resolved.policy.calculateMmoommPilotSkillEffects
    if (typeof calculate !== 'function') throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
    return {
        manifest: resolved.manifest,
        policy: { calculateMmoommPilotSkillEffects: calculate.bind(resolved.policy) }
    }
}

/** Resolve pure MMOOMM transitions only from the exact, checksum-validated publication installed by the trusted adapter loader. */
export const resolveRuntimeMmoommCommandPolicy = async (
    executor: DbExecutor,
    schemaName: string,
    registry: ProductRuntimeAdapterRegistry | undefined
): Promise<ResolvedMmoommCommandPolicy> => {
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

    const policies = new Map<string, ResolvedMmoommCommandPolicy>()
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
            const resolved = resolveCommandPolicyFromManifestMetadata(manifest.metadata, registry)
            if (resolved) policies.set(policyIdentity(resolved.manifest), resolved)
        } catch (error) {
            if (error instanceof ProductRuntimeAdapterError) return failClosed()
            throw error
        }
    }

    if (policies.size !== 1) return failClosed()
    return policies.values().next().value as ResolvedMmoommCommandPolicy
}
