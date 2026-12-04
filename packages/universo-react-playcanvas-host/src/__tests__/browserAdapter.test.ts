import { describe, expect, it, vi } from 'vitest'
import { computeScriptArtifactDigest } from '../scriptAssets'
import { loadPlayCanvasBrowserProductAdapter, type PlayCanvasBrowserProductAdapter } from '../browserAdapter'
import { BROWSER_ADAPTER_ABI_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { PLAYCANVAS_HOST_CONTRACT_VERSION, type PlayCanvasHostAdapter } from '../types'

const createHostAdapter = (): PlayCanvasHostAdapter => ({
    contractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
    mount: () => ({ entities: new Map() })
})

const createBrowserAdapter = (overrides: Partial<PlayCanvasBrowserProductAdapter> = {}): PlayCanvasBrowserProductAdapter => ({
    descriptor: {
        adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
        productId: 'sample-product',
        productVersion: '1.2.3',
        protocolVersion: 4,
        schemaFingerprint: 'schema-v4'
    },
    projectRuntimeConfiguration: () => ({
        sceneObjects: [],
        sceneAvailable: false,
        productConfiguration: null,
        attachManifestScripts: false,
        realtimeEnabled: false
    }),
    createHostAdapter,
    ...overrides
})

const createDescriptor = async (bytes: ArrayBuffer) => ({
    adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
    productId: 'sample-product',
    productVersion: '1.2.3',
    protocolVersion: 4,
    schemaFingerprint: 'schema-v4',
    artifactHash: await computeScriptArtifactDigest(bytes)
})

describe('loadPlayCanvasBrowserProductAdapter', () => {
    it('verifies the artifact digest before importing product code', async () => {
        const bytes = new TextEncoder().encode('self-contained product runtime').buffer
        const descriptor = { ...(await createDescriptor(bytes)), artifactHash: '0'.repeat(64) }
        const importModule = vi.fn()

        await expect(loadPlayCanvasBrowserProductAdapter({ descriptor, bytes, importModule })).rejects.toMatchObject({
            code: 'artifactHashMismatch'
        })
        expect(importModule).not.toHaveBeenCalled()
    })

    it('rejects an invalid descriptor before importing product code', async () => {
        const bytes = new TextEncoder().encode('self-contained product runtime').buffer
        const importModule = vi.fn()

        await expect(
            loadPlayCanvasBrowserProductAdapter({ descriptor: { productId: 'sample-product' }, bytes, importModule })
        ).rejects.toMatchObject({ code: 'descriptorInvalid' })
        expect(importModule).not.toHaveBeenCalled()
    })

    it('passes host capabilities to the factory after verifying the product identity', async () => {
        const bytes = new TextEncoder().encode('self-contained product runtime').buffer
        const descriptor = await createDescriptor(bytes)
        const capabilities = { Client: class Client {} }
        const adapter = createBrowserAdapter()
        const factory = vi.fn(() => adapter)
        const importModule = vi.fn(async () => ({ createBrowserProductRuntimeAdapter: factory }))

        await expect(loadPlayCanvasBrowserProductAdapter({ descriptor, bytes, capabilities, importModule })).resolves.toBe(adapter)
        expect(importModule).toHaveBeenCalledOnce()
        expect(factory).toHaveBeenCalledWith(capabilities)
    })

    it('rejects a browser artifact whose embedded descriptor differs from the trusted descriptor', async () => {
        const bytes = new TextEncoder().encode('self-contained product runtime').buffer
        const descriptor = await createDescriptor(bytes)
        const adapter = createBrowserAdapter({ descriptor: { ...createBrowserAdapter().descriptor, productVersion: '9.9.9' } })

        await expect(
            loadPlayCanvasBrowserProductAdapter({
                descriptor,
                bytes,
                importModule: async () => ({ createBrowserProductRuntimeAdapter: () => adapter })
            })
        ).rejects.toMatchObject({ code: 'manifestMismatch' })
    })

    it('converts module import failures into a stable adapter error', async () => {
        const bytes = new TextEncoder().encode('self-contained product runtime').buffer
        const descriptor = await createDescriptor(bytes)

        await expect(
            loadPlayCanvasBrowserProductAdapter({
                descriptor,
                bytes,
                importModule: async () => {
                    throw new Error('private loader detail')
                }
            })
        ).rejects.toMatchObject({ code: 'artifactImportFailed', message: 'PlayCanvas product adapter failed: artifactImportFailed' })
    })
})
