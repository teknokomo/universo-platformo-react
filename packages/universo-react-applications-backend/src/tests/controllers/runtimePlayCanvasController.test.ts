import type { Request, Response } from 'express'
import { createHash } from 'crypto'
import { BROWSER_ADAPTER_ABI_VERSION, PLAYCANVAS_HOST_CONTRACT_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'

const mockQuery = jest.fn()
const mockResolveRuntimeSchema = jest.fn()

jest.mock('../../shared/runtimeHelpers', () => ({
    __esModule: true,
    createQueryHelper: () => mockQuery,
    resolveRuntimeSchema: (...args: unknown[]) => mockResolveRuntimeSchema(...args)
}))

import { createRuntimePlayCanvasController } from '../../controllers/runtimePlayCanvasController'
import { ProductRuntimeAdapterRegistry, type ProductRuntimeAdapter } from '../../realtime/productRuntimeAdapterRegistry'
import { computePlayCanvasRuntimeManifestChecksum } from '../../shared/playCanvasRuntimeManifest'

const applicationId = '0190a9b5-3cde-7abc-8def-0123456789a0'
const projectId = '0190a9b5-3cde-7abc-8def-0123456789ae'
const sceneId = '0190a9b5-3cde-7abc-8def-0123456789af'
const schemaName = 'app_0190a9b53cde7abc8def0123456789a0'
const productId = 'universo-mmoomm'

const createProductRegistry = () => {
    const bytes = Buffer.from('verified application browser adapter')
    const descriptor = {
        productId,
        productVersion: '0.1.0',
        protocolVersion: 2,
        schemaFingerprint: 'schema-v1',
        adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
        artifactHash: createHash('sha256').update(bytes).digest('hex')
    }
    const registry = new ProductRuntimeAdapterRegistry()
    const adapter = {
        policyVersion: 1,
        manifest: {
            productId,
            productVersion: descriptor.productVersion,
            protocolVersion: descriptor.protocolVersion,
            schemaFingerprint: descriptor.schemaFingerprint,
            artifactHash: descriptor.artifactHash,
            browserAdapter: { artifactPath: 'dist/browser/adapter.js', adapterAbiVersion: descriptor.adapterAbiVersion }
        },
        createRoomPolicy: () => ({}),
        normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
            metadata && typeof metadata === 'object' && (metadata as { productId?: unknown }).productId === productId
                ? { productId, mmoomm: true }
                : undefined
    } as unknown as ProductRuntimeAdapter
    registry.register(adapter, { descriptor, bytes })
    return { registry, descriptor, bytes }
}

const createManifestRow = (metadata?: Record<string, unknown>) => {
    const manifestWithoutChecksum = {
        schemaVersion: '1' as const,
        projectId,
        sceneId,
        checksum: '',
        assets: [],
        scripts: [],
        ...(metadata ? { metadata } : {})
    }
    const manifest = {
        ...manifestWithoutChecksum,
        checksum: computePlayCanvasRuntimeManifestChecksum(manifestWithoutChecksum)
    }
    return {
        source_project_id: projectId,
        source_scene_id: sceneId,
        manifest_checksum: manifest.checksum,
        runtime_manifest: manifest
    }
}

const createResponse = () => {
    const json = jest.fn()
    const send = jest.fn()
    const status = jest.fn().mockReturnValue({ json, send })
    const setHeader = jest.fn()
    return { json, send, status, setHeader } as unknown as Response & {
        json: jest.Mock
        send: jest.Mock
        status: jest.Mock
        setHeader: jest.Mock
    }
}

const createRequest = (registry: ProductRuntimeAdapterRegistry, query: Record<string, unknown>): Request =>
    ({
        params: { applicationId },
        query,
        app: { locals: { productRuntimeAdapterRegistry: registry } }
    } as unknown as Request)

const descriptorQuery = (descriptor: ReturnType<typeof createProductRegistry>['descriptor']) => ({
    productId: descriptor.productId,
    productVersion: descriptor.productVersion,
    protocolVersion: String(descriptor.protocolVersion),
    schemaFingerprint: descriptor.schemaFingerprint,
    adapterAbiVersion: String(descriptor.adapterAbiVersion),
    artifactHash: descriptor.artifactHash
})

const createBrowserUiRegistry = () => {
    const bytes = Buffer.from('verified MMOOMM browser UI module')
    const descriptor = {
        artifactType: 'mmoomm-browser-ui' as const,
        browserUiAbiVersion: 1 as const,
        productId,
        productVersion: '0.1.0',
        hostContractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
        moduleFormat: 'esm' as const,
        artifactHash: createHash('sha256').update(bytes).digest('hex')
    }
    const registry = new ProductRuntimeAdapterRegistry()
    const adapter = {
        policyVersion: 1,
        manifest: {
            productId,
            productVersion: descriptor.productVersion,
            protocolVersion: 2,
            schemaFingerprint: 'schema-v1',
            browserUi: { artifactPath: 'dist/browser-ui.mjs', descriptor }
        },
        createRoomPolicy: () => ({}),
        normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
            metadata && typeof metadata === 'object' && (metadata as { productId?: unknown }).productId === productId
                ? { productId, mmoomm: true }
                : undefined
    } as unknown as ProductRuntimeAdapter
    registry.register(adapter, undefined, { descriptor, bytes })
    return { registry, descriptor, bytes }
}

const browserUiDescriptorQuery = (descriptor: ReturnType<typeof createBrowserUiRegistry>['descriptor']) => ({
    artifactType: descriptor.artifactType,
    browserUiAbiVersion: String(descriptor.browserUiAbiVersion),
    productId: descriptor.productId,
    productVersion: descriptor.productVersion,
    hostContractVersion: String(descriptor.hostContractVersion),
    moduleFormat: descriptor.moduleFormat,
    artifactHash: descriptor.artifactHash
})

describe('runtimePlayCanvasController browser adapter delivery', () => {
    beforeEach(() => {
        mockQuery.mockReset()
        mockResolveRuntimeSchema.mockReset().mockResolvedValue({ schemaName })
    })

    it("rejects a globally registered adapter that is absent from this application's manifests", async () => {
        const { registry, descriptor } = createProductRegistry()
        const resolveBrowserArtifact = jest.spyOn(registry, 'resolveBrowserArtifact')
        mockQuery.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([createManifestRow({ productId: 'another-product' })])
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).getBrowserAdapter(
            createRequest(registry, descriptorQuery(descriptor)),
            response
        )

        expect(response.status).toHaveBeenCalledWith(404)
        expect(response.status.mock.results[0]?.value.json).toHaveBeenCalledWith({ error: 'PRODUCT_ADAPTER_NOT_FOUND' })
        expect(resolveBrowserArtifact).not.toHaveBeenCalled()
        expect(mockQuery.mock.calls[1]?.[1]).toContain(`FROM "${schemaName}"."_app_playcanvas_manifests"`)
    })

    it('serves the adapter selected by a valid manifest stored in this application', async () => {
        const { registry, descriptor, bytes } = createProductRegistry()
        const resolveBrowserArtifact = jest.spyOn(registry, 'resolveBrowserArtifact')
        mockQuery.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([createManifestRow({ productId, mmoomm: {} })])
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).getBrowserAdapter(
            createRequest(registry, descriptorQuery(descriptor)),
            response
        )

        expect(resolveBrowserArtifact).toHaveBeenCalledWith(descriptor)
        expect(response.send).toHaveBeenCalledWith(bytes)
        expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store')
    })

    it('rejects malformed descriptors before querying manifests', async () => {
        const { registry } = createProductRegistry()
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).getBrowserAdapter(
            createRequest(registry, { productId, protocolVersion: '1.5' }),
            response
        )

        expect(response.status).toHaveBeenCalledWith(400)
        expect(response.status.mock.results[0]?.value.json).toHaveBeenCalledWith({ error: 'PRODUCT_ADAPTER_CONFIGURATION_INVALID' })
        expect(mockQuery).not.toHaveBeenCalled()
    })

    it('rejects stale descriptors and invalid stored manifests without serving registry bytes', async () => {
        const { registry, descriptor } = createProductRegistry()
        const resolveBrowserArtifact = jest.spyOn(registry, 'resolveBrowserArtifact')
        mockQuery.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([createManifestRow({ productId, mmoomm: {} })])
        const staleResponse = createResponse()
        const staleDescriptor = { ...descriptorQuery(descriptor), artifactHash: '0'.repeat(64) }

        await createRuntimePlayCanvasController(() => ({} as never)).getBrowserAdapter(
            createRequest(registry, staleDescriptor),
            staleResponse
        )

        expect(staleResponse.status).toHaveBeenCalledWith(404)
        expect(staleResponse.send).not.toHaveBeenCalled()
        expect(resolveBrowserArtifact).not.toHaveBeenCalled()

        const invalidRow = createManifestRow({ productId, mmoomm: {} })
        ;(invalidRow.runtime_manifest as { checksum: string }).checksum = 'f'.repeat(64)
        invalidRow.manifest_checksum = 'f'.repeat(64)
        mockQuery.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([invalidRow])
        const invalidManifestResponse = createResponse()

        await expect(
            createRuntimePlayCanvasController(() => ({} as never)).getBrowserAdapter(
                createRequest(registry, descriptorQuery(descriptor)),
                invalidManifestResponse
            )
        ).rejects.toThrow('Published PlayCanvas runtime manifest checksum is invalid')

        expect(invalidManifestResponse.send).not.toHaveBeenCalled()
        expect(resolveBrowserArtifact).not.toHaveBeenCalled()
    })

    it('lists the exact browser UI descriptor only on the authenticated manifest projection', async () => {
        const { registry, descriptor } = createBrowserUiRegistry()
        const manifestRow = createManifestRow({ productId, mmoomm: {} })
        const widgetId = '0190a9b5-3cde-7abc-8def-0123456789b0'
        mockQuery
            .mockResolvedValueOnce([{ exists: true }])
            .mockResolvedValueOnce([manifestRow])
            .mockResolvedValueOnce([{ widgetsExist: true, layoutsExist: true }])
            .mockResolvedValueOnce([
                {
                    widgetId,
                    scopeEntityId: null,
                    config: {
                        title: { en: 'Main flight' },
                        runtimeManifest: {
                            source: 'publishedManifest',
                            projectId,
                            sceneId,
                            checksum: manifestRow.manifest_checksum,
                            failClosed: true
                        }
                    }
                },
                {
                    widgetId: '0190a9b5-3cde-7abc-8def-0123456789b1',
                    scopeEntityId: null,
                    config: {
                        runtimeManifest: {
                            source: 'publishedManifest',
                            projectId: '0190a9b5-3cde-7abc-8def-0123456789b2',
                            sceneId,
                            checksum: manifestRow.manifest_checksum,
                            failClosed: true
                        }
                    }
                }
            ])
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).listManifests(createRequest(registry, {}), response)

        expect(response.json).toHaveBeenCalledWith({
            manifests: [
                expect.objectContaining({
                    browserUi: descriptor,
                    sourceWidgets: [{ widgetId, scopeEntityId: null, title: { en: 'Main flight' } }]
                })
            ]
        })
    })

    it('returns an empty source-widget list when application widget tables are not present', async () => {
        const { registry } = createBrowserUiRegistry()
        mockQuery
            .mockResolvedValueOnce([{ exists: true }])
            .mockResolvedValueOnce([createManifestRow({ productId, mmoomm: {} })])
            .mockResolvedValueOnce([{ widgetsExist: false, layoutsExist: false }])
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).listManifests(createRequest(registry, {}), response)

        expect(response.json).toHaveBeenCalledWith({
            manifests: [expect.objectContaining({ sourceWidgets: [] })]
        })
        expect(mockQuery).toHaveBeenCalledTimes(3)
    })

    it('serves browser UI bytes only for the exact descriptor published by this application', async () => {
        const { registry, descriptor, bytes } = createBrowserUiRegistry()
        const resolveBrowserUiArtifact = jest.spyOn(registry, 'resolveBrowserUiArtifact')
        mockQuery.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([createManifestRow({ productId, mmoomm: {} })])
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).getBrowserUi(
            createRequest(registry, browserUiDescriptorQuery(descriptor)),
            response
        )

        expect(resolveBrowserUiArtifact).toHaveBeenCalledWith(descriptor)
        expect(response.send).toHaveBeenCalledWith(bytes)
        expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'text/javascript; charset=utf-8')
        expect(response.setHeader).toHaveBeenCalledWith('Content-Length', bytes.byteLength)
        expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store')
        expect(response.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff')
    })

    it('rejects browser UI fetches with repeated or unknown query fields before reading manifests', async () => {
        const { registry, descriptor } = createBrowserUiRegistry()
        const unknownFieldResponse = createResponse()
        const repeatedFieldResponse = createResponse()
        const controller = createRuntimePlayCanvasController(() => ({} as never))

        await controller.getBrowserUi(
            createRequest(registry, { ...browserUiDescriptorQuery(descriptor), unexpected: 'value' }),
            unknownFieldResponse
        )
        await controller.getBrowserUi(
            createRequest(registry, { ...browserUiDescriptorQuery(descriptor), productId: [productId, productId] }),
            repeatedFieldResponse
        )

        expect(unknownFieldResponse.status).toHaveBeenCalledWith(400)
        expect(repeatedFieldResponse.status).toHaveBeenCalledWith(400)
        expect(mockQuery).not.toHaveBeenCalled()
    })

    it('does not serve a globally registered browser UI absent from the application manifests', async () => {
        const { registry, descriptor } = createBrowserUiRegistry()
        const resolveBrowserUiArtifact = jest.spyOn(registry, 'resolveBrowserUiArtifact')
        mockQuery.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([createManifestRow({ productId: 'another-product' })])
        const response = createResponse()

        await createRuntimePlayCanvasController(() => ({} as never)).getBrowserUi(
            createRequest(registry, browserUiDescriptorQuery(descriptor)),
            response
        )

        expect(response.status).toHaveBeenCalledWith(404)
        expect(response.status.mock.results[0]?.value.json).toHaveBeenCalledWith({ error: 'PRODUCT_ADAPTER_NOT_FOUND' })
        expect(resolveBrowserUiArtifact).not.toHaveBeenCalled()
    })
})
