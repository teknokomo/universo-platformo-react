import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { ProductRuntimeAdapterRegistry, type ProductRuntimeAdapter } from '../../realtime/productRuntimeAdapterRegistry'
import { computePlayCanvasRuntimeManifestChecksum } from '../../shared/playCanvasRuntimeManifest'
import { resolveRuntimeMmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'

const schemaName = 'app_0190a9b53cde7abc8def0123456789ab'
const projectId = '0190a9b5-3cde-7abc-8def-0123456789ae'
const sceneId = '0190a9b5-3cde-7abc-8def-0123456789af'
const policyMethods = [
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

const createCommandPolicy = () =>
    Object.freeze(Object.fromEntries(policyMethods.map((name) => [name, jest.fn()])) as Record<(typeof policyMethods)[number], jest.Mock>)

const createRegistry = (options: { productId?: string; commandPolicy?: unknown; commandFactory?: boolean } = {}) => {
    const productId = options.productId ?? 'universo-mmoomm'
    const adapter = {
        policyVersion: 1,
        manifest: {
            productId,
            productVersion: '0.1.0',
            protocolVersion: 2,
            schemaFingerprint: `${productId}:schema-v1`,
            artifactHash: `${productId}:artifact`
        },
        createRoomPolicy: () => ({
            policyVersion: 1,
            onCreate: () => undefined,
            onJoin: () => true,
            onDrop: () => undefined,
            onReconnect: () => true,
            onLeave: () => undefined,
            onMessage: () => undefined,
            onTick: () => undefined,
            onDispose: () => undefined,
            resolveParticipantContext: () => null
        }),
        normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
            metadata && typeof metadata === 'object' && (metadata as { productId?: unknown }).productId === productId
                ? { productId }
                : undefined,
        ...(options.commandFactory === false ? {} : { createMmoommCommandPolicy: () => options.commandPolicy ?? createCommandPolicy() })
    } as ProductRuntimeAdapter & { createMmoommCommandPolicy?: () => unknown }
    const registry = new ProductRuntimeAdapterRegistry()
    registry.register(adapter)
    return registry
}

const createManifestRow = (productId: string) => {
    const value = {
        schemaVersion: '1' as const,
        projectId,
        sceneId,
        checksum: '',
        assets: [],
        scripts: [],
        metadata: { productId }
    }
    const runtimeManifest = { ...value, checksum: computePlayCanvasRuntimeManifestChecksum(value) }
    return {
        source_project_id: projectId,
        source_scene_id: sceneId,
        manifest_checksum: runtimeManifest.checksum,
        runtime_manifest: runtimeManifest
    }
}

const createExecutor = (rows: unknown[], tableExists: boolean | string | number = true) => {
    const query = jest
        .fn()
        .mockResolvedValueOnce([{ exists: tableExists }])
        .mockResolvedValueOnce(rows)
    return { executor: { query } as unknown as DbExecutor, query }
}

describe('resolveRuntimeMmoommCommandPolicy', () => {
    it('selects the immutable pure policy only from a checksum-validated published MMOOMM manifest', async () => {
        const policy = createCommandPolicy()
        const { executor, query } = createExecutor([createManifestRow('other-product'), createManifestRow('universo-mmoomm')])

        const resolved = await resolveRuntimeMmoommCommandPolicy(executor, schemaName, createRegistry({ commandPolicy: policy }))

        expect(resolved.manifest).toMatchObject({ productId: 'universo-mmoomm', productVersion: '0.1.0', protocolVersion: 2 })
        expect(resolved.policy).toBe(policy)
        expect(Object.isFrozen(resolved.policy)).toBe(true)
        expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('information_schema.tables'), [
            schemaName,
            '_app_playcanvas_manifests'
        ])
        expect(query).toHaveBeenNthCalledWith(
            2,
            expect.stringContaining(`FROM ${qSchemaTable(schemaName, '_app_playcanvas_manifests')}`),
            []
        )
        expect(String(query.mock.calls[1]?.[0])).toContain('_app_published = true')
    })

    it('fails closed when there is no published MMOOMM manifest or trusted policy', async () => {
        const noManifest = createExecutor([createManifestRow('other-product')])
        const noTable = createExecutor([], false)
        const noPolicy = createExecutor([createManifestRow('universo-mmoomm')])
        const noFactory = createExecutor([createManifestRow('universo-mmoomm')])

        await expect(resolveRuntimeMmoommCommandPolicy(noManifest.executor, schemaName, createRegistry())).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' }
        })
        await expect(resolveRuntimeMmoommCommandPolicy(noTable.executor, schemaName, createRegistry())).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' }
        })
        await expect(
            resolveRuntimeMmoommCommandPolicy(noPolicy.executor, schemaName, new ProductRuntimeAdapterRegistry())
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' } })
        await expect(
            resolveRuntimeMmoommCommandPolicy(noFactory.executor, schemaName, createRegistry({ commandFactory: false }))
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' } })
    })

    it('rejects tampered manifests and incomplete command-policy adapters', async () => {
        const tampered = createManifestRow('universo-mmoomm')
        tampered.manifest_checksum = 'f'.repeat(64)
        const invalidManifest = createExecutor([tampered])
        const incompletePolicy = createExecutor([createManifestRow('universo-mmoomm')])

        await expect(resolveRuntimeMmoommCommandPolicy(invalidManifest.executor, schemaName, createRegistry())).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' }
        })
        await expect(
            resolveRuntimeMmoommCommandPolicy(
                incompletePolicy.executor,
                schemaName,
                createRegistry({ commandPolicy: { createMmoommGateTransferState: jest.fn() } })
            )
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' } })

        const shipPolicy = Object.fromEntries(
            policyMethods.filter((name) => name !== 'applyMmoommShipFittingPreset').map((name) => [name, jest.fn()])
        )
        const missingShipPolicy = createExecutor([createManifestRow('universo-mmoomm')])
        await expect(
            resolveRuntimeMmoommCommandPolicy(missingShipPolicy.executor, schemaName, createRegistry({ commandPolicy: shipPolicy }))
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' } })

        const incompleteOrganizationPolicy = Object.fromEntries(
            policyMethods.filter((name) => name !== 'createMmoommOrganizationState').map((name) => [name, jest.fn()])
        )
        const missingOrganizationPolicy = createExecutor([createManifestRow('universo-mmoomm')])
        await expect(
            resolveRuntimeMmoommCommandPolicy(
                missingOrganizationPolicy.executor,
                schemaName,
                createRegistry({ commandPolicy: incompleteOrganizationPolicy })
            )
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'RUNTIME_COMMAND_NOT_AVAILABLE' } })
    })
})
