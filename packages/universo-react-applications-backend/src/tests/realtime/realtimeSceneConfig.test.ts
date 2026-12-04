import type { DbExecutor } from '@universo-react/utils'
import { qSchemaTable } from '@universo-react/database'
import { computePlayCanvasRuntimeManifestChecksum } from '../../shared/playCanvasRuntimeManifest'
import { loadPublishedRuntimeSceneConfig } from '../../realtime/realtimeSceneConfig'
import { ProductRuntimeAdapterRegistry, type ProductRuntimeAdapter } from '../../realtime/productRuntimeAdapterRegistry'

const schemaName = 'app_0190a9b53cde7abc8def0123456789ab'
const projectId = '0190a9b5-3cde-7abc-8def-0123456789ae'
const sceneId = '0190a9b5-3cde-7abc-8def-0123456789af'
const publicationId = '0190a9b5-3cde-7abc-8def-0123456789ac'
const opaqueScene = {
    controlledObjectId: 'product-owned-actor-reference',
    cruiseSpeed: 'configured-by-product',
    objects: [
        {
            id: 'product-owned-object',
            position: { x: 'product-coordinate' },
            scale: null,
            guard: 'product-owned-flag',
            metadata: { collisionBehavior: ['product', 'specific'] }
        }
    ],
    gameplaySettings: { movement: { mode: 'product-defined', tuning: [1, 'two', null] } }
}

const manifest = (() => {
    const value = {
        schemaVersion: '1' as const,
        projectId,
        sceneId,
        checksum: '',
        assets: [],
        scripts: [],
        metadata: {
            productId: 'universo-mmoomm',
            generatedFrom: 'playCanvasProjectStorageModel',
            sourceProjectChecksum: 'b'.repeat(64),
            mmoomm: { scene: opaqueScene },
            productSpecificSettings: { movementModel: { revision: 3 } }
        }
    }
    return { ...value, checksum: computePlayCanvasRuntimeManifestChecksum(value) }
})()

const manifestRow = {
    source_project_id: projectId,
    source_scene_id: sceneId,
    manifest_checksum: manifest.checksum,
    runtime_manifest: manifest
}

const createExecutor = (rows: unknown[]) => {
    const query = jest.fn(async () => rows)
    return { executor: { query } as unknown as DbExecutor, query }
}

const createProductRuntimeAdapterRegistry = (): ProductRuntimeAdapterRegistry => {
    const registry = new ProductRuntimeAdapterRegistry()
    const productAdapter = {
        policyVersion: 1,
        manifest: {
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 1,
            schemaFingerprint: 'mmoomm:schema-v1'
        },
        createSchemaClasses: () => ({}),
        createRoomPolicy: () => ({}),
        normalizePlayCanvasRuntimeManifestMetadata: (metadata) => {
            const candidate = metadata as { productId?: unknown; mmoomm?: unknown } | null
            return candidate?.productId === 'universo-mmoomm' ? { mmoomm: candidate.mmoomm } : undefined
        },
        resolveRuntimeSceneConfig: (metadata) => {
            const candidate = metadata as { mmoomm?: { scene?: unknown } } | null
            return candidate?.mmoomm?.scene
        }
    } as unknown as ProductRuntimeAdapter
    registry.register(productAdapter)
    return registry
}

describe('loadPublishedRuntimeSceneConfig', () => {
    it('binds the active publication and excludes draft, archived, or deleted manifests', async () => {
        const { executor, query } = createExecutor([manifestRow])

        const result = await loadPublishedRuntimeSceneConfig(
            executor,
            schemaName,
            { projectId, sceneId, checksum: manifest.checksum, publicationId },
            createProductRuntimeAdapterRegistry()
        )

        expect(result.scene).toBe(opaqueScene)
        expect(result.productConfiguration).toEqual({ mmoomm: { scene: opaqueScene } })
        expect(result.product).toMatchObject({ productId: 'universo-mmoomm', productVersion: '0.1.0' })

        expect(query).toHaveBeenCalledWith(expect.stringContaining(`FROM ${qSchemaTable(schemaName, '_app_playcanvas_manifests')}`), [
            projectId,
            sceneId,
            manifest.checksum,
            publicationId
        ])
        const sql = String(query.mock.calls[0]?.[0])
        expect(sql).toContain('_upl_deleted = false')
        expect(sql).toContain('_app_deleted = false')
        expect(sql).toContain('_upl_archived = false')
        expect(sql).toContain('_app_published = true')
        expect(sql).toContain('_app_archived = false')
        expect(sql).toContain('publication_id IS NOT DISTINCT FROM $4')
    })

    it('rejects missing active-publication rows and ambiguous duplicate manifest identities', async () => {
        const binding = { projectId, sceneId, checksum: manifest.checksum, publicationId }
        const missing = createExecutor([])
        const duplicate = createExecutor([manifestRow, manifestRow])

        const registry = createProductRuntimeAdapterRegistry()
        await expect(loadPublishedRuntimeSceneConfig(missing.executor, schemaName, binding, registry)).rejects.toMatchObject({
            statusCode: 404
        })
        await expect(loadPublishedRuntimeSceneConfig(duplicate.executor, schemaName, binding, registry)).rejects.toMatchObject({
            statusCode: 404
        })
    })

    it('fails closed when no trusted product adapter resolves the manifest metadata', async () => {
        const { executor } = createExecutor([manifestRow])

        await expect(
            loadPublishedRuntimeSceneConfig(
                executor,
                schemaName,
                { projectId, sceneId, checksum: manifest.checksum },
                new ProductRuntimeAdapterRegistry()
            )
        ).rejects.toMatchObject({ statusCode: 404 })
    })
})
