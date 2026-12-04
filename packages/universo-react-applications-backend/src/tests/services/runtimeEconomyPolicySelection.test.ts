import type { DbExecutor } from '@universo-react/utils'
import { qSchemaTable } from '@universo-react/database'
import {
    ProductRuntimeAdapterRegistry,
    type ProductRuntimeAdapter,
    type ProductRuntimeEconomyPolicy
} from '../../realtime/productRuntimeAdapterRegistry'
import { computePlayCanvasRuntimeManifestChecksum } from '../../shared/playCanvasRuntimeManifest'
import { resolveRuntimeEconomyPolicy } from '../../services/runtimeEconomyPolicySelection'

const schemaName = 'app_0190a9b53cde7abc8def0123456789ab'
const projectId = '0190a9b5-3cde-7abc-8def-0123456789ae'
const sceneId = '0190a9b5-3cde-7abc-8def-0123456789af'

const createPolicy = (): ProductRuntimeEconomyPolicy =>
    ({
        marketNomenclatureCodes: ['ORE', 'FUEL'],
        defaultMiningResourceCode: 'ORE',
        miningOperationKind: 'Mine',
        resolveNomenclatureUnit: (_code, unit) => unit ?? 'Kg',
        buildMarketEntries: () => ({ ok: true, value: [] }),
        summarizeCargo: () => ({ quantities: [], quantityByCode: {}, usedKg: 0 }),
        isWithinMarketRadius: () => true,
        evaluateTrade: () => ({
            ok: true,
            value: { operationTypeCode: 'Sell', operationKind: 'Sell', quantity: 1, unitPrice: 1, totalPrice: 1 }
        }),
        validateMiningConfig: () => ({ ok: true, value: undefined }),
        evaluateMiningFire: () => ({
            ok: true,
            value: {
                operationTypeCode: 'Mine',
                operationKind: 'Mine',
                nomenclatureCode: 'ORE',
                asteroidCode: 'A-1',
                quantity: 1,
                unitPrice: 0,
                totalPrice: 0,
                chunks: [],
                remainingQuantityKg: 1,
                asteroidStatus: 'Active',
                capacityKg: 1
            }
        }),
        roundMiningMass: (value) => value
    } as ProductRuntimeEconomyPolicy)

const createRoomPolicy = () => ({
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
})

const createRegistry = (...productIds: string[]): ProductRuntimeAdapterRegistry => {
    const registry = new ProductRuntimeAdapterRegistry()
    for (const productId of productIds) {
        const adapter = {
            policyVersion: 1,
            manifest: {
                productId,
                productVersion: '0.1.0',
                protocolVersion: 1,
                schemaFingerprint: `${productId}:schema-v1`,
                artifactHash: `${productId}:artifact`
            },
            createRoomPolicy,
            normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) => {
                if (!metadata || typeof metadata !== 'object' || (metadata as { productId?: unknown }).productId !== productId) {
                    return undefined
                }
                return { productId }
            },
            createEconomyPolicy: createPolicy
        } as ProductRuntimeAdapter
        registry.register(adapter)
    }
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

describe('resolveRuntimeEconomyPolicy', () => {
    it('selects the trusted policy from a checksum-validated persisted application manifest', async () => {
        const persistedManifest = createManifestRow('universo-mmoomm')
        const { executor, query } = createExecutor([createManifestRow('other-product'), persistedManifest])
        const registry = createRegistry('universo-mmoomm')

        const policy = await resolveRuntimeEconomyPolicy(executor, schemaName, registry)

        expect(policy.marketNomenclatureCodes).toEqual(['ORE', 'FUEL'])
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

    it('fails closed when the application has no published manifests or no registered product policy', async () => {
        const empty = createExecutor([])
        const missingAdapter = createExecutor([createManifestRow('universo-mmoomm')])
        const missingTable = createExecutor([], false)

        await expect(resolveRuntimeEconomyPolicy(empty.executor, schemaName, createRegistry('universo-mmoomm'))).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_MARKET_DISABLED' }
        })
        await expect(
            resolveRuntimeEconomyPolicy(missingAdapter.executor, schemaName, new ProductRuntimeAdapterRegistry())
        ).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_MARKET_DISABLED' }
        })
        await expect(
            resolveRuntimeEconomyPolicy(missingTable.executor, schemaName, createRegistry('universo-mmoomm'))
        ).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_MARKET_DISABLED' }
        })
    })

    it('rejects invalid persisted checksums and conflicting policy-bearing product identities', async () => {
        const tampered = createManifestRow('universo-mmoomm')
        tampered.manifest_checksum = 'f'.repeat(64)
        const invalid = createExecutor([tampered])
        const conflicting = createExecutor([createManifestRow('universo-mmoomm'), createManifestRow('another-product')])

        await expect(resolveRuntimeEconomyPolicy(invalid.executor, schemaName, createRegistry('universo-mmoomm'))).rejects.toMatchObject({
            statusCode: 409,
            body: { code: 'ECONOMY_MARKET_DISABLED' }
        })
        await expect(
            resolveRuntimeEconomyPolicy(conflicting.executor, schemaName, createRegistry('universo-mmoomm', 'another-product'))
        ).rejects.toMatchObject({ statusCode: 409, body: { code: 'ECONOMY_MARKET_DISABLED' } })
    })
})
