import type { NextFunction, Request, Response } from 'express'
import type { RateLimitRequestHandler } from 'express-rate-limit'
import type { DbExecutor } from '@universo-react/utils'
import { BROWSER_ADAPTER_ABI_VERSION, PLAYCANVAS_HOST_CONTRACT_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'

const mockResolvePublicApplication = jest.fn()

jest.mock('../../services/publicApplicationRuntime', () => ({
    __esModule: true,
    ...jest.requireActual('../../services/publicApplicationRuntime'),
    resolvePublicApplication: (...args: unknown[]) => mockResolvePublicApplication(...args)
}))

const express = require('express') as typeof import('express')
const request = require('supertest') as typeof import('supertest')
const readLimiter = ((_req: Request, _res: Response, next: NextFunction) => next()) as RateLimitRequestHandler

import { createPublicApplicationRuntimeRoutes } from '../../routes/publicApplicationRuntimeRoutes'
import { computePlayCanvasRuntimeManifestChecksum } from '../../shared/playCanvasRuntimeManifest'
import { PublicApplicationUnavailableError } from '../../services/publicApplicationRuntime'

const applicationRef = 'mmoomm-public-demo'
const applicationId = '0190a9b5-3cde-7abc-8def-0123456789ab'
const schemaName = 'app_0190a9b53cde7abc8def0123456789ab'
const publicationId = '0190a9b5-3cde-7abc-8def-0123456789ac'
const projectId = '0190a9b5-3cde-7abc-8def-0123456789ad'
const sceneId = '0190a9b5-3cde-7abc-8def-0123456789ae'
const descriptor = {
    adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    protocolVersion: 2,
    schemaFingerprint: 'mmoomm-schema-v1',
    artifactHash: 'a'.repeat(64)
}
const browserUiDescriptor = {
    artifactType: 'mmoomm-browser-ui',
    browserUiAbiVersion: 1,
    productId: descriptor.productId,
    productVersion: descriptor.productVersion,
    hostContractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
    moduleFormat: 'esm',
    artifactHash: 'c'.repeat(64)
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
            generatedFrom: 'playcanvasProjectStorageModel',
            sourceProjectChecksum: 'b'.repeat(64),
            accessToken: 'PUBLIC_ACCESS_TOKEN_SENTINEL',
            privateKey: 'PUBLIC_PRIVATE_KEY_SENTINEL',
            provenance: {
                accessToken: 'NESTED_ACCESS_TOKEN_SENTINEL',
                privateKey: 'NESTED_PRIVATE_KEY_SENTINEL'
            },
            mmoomm: {
                scene: {
                    id: 'public-scene',
                    accessToken: 'SCENE_ACCESS_TOKEN_SENTINEL',
                    privateKey: 'SCENE_PRIVATE_KEY_SENTINEL'
                },
                provenance: {
                    accessToken: 'PRODUCT_ACCESS_TOKEN_SENTINEL',
                    privateKey: 'PRODUCT_PRIVATE_KEY_SENTINEL'
                }
            }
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

const createExecutor = () => {
    const tx = {
        query: jest.fn(async (sql: string) => {
            if (sql.includes('information_schema.tables')) return [{ exists: true }]
            if (sql.includes(`"${schemaName}"."_app_playcanvas_manifests"`)) return [manifestRow]
            return []
        })
    } as unknown as DbExecutor
    const executor = {
        query: jest.fn(),
        transaction: jest.fn(async (callback: (transaction: DbExecutor) => Promise<unknown>) => callback(tx))
    } as unknown as DbExecutor
    return { executor, tx }
}

const resolvedPublicApplication = () => ({
    application: {
        id: applicationId,
        schemaName,
        installedReleaseMetadata: { sourceKind: 'publication', publicationId },
        lastSyncedPublicationVersionId: '0190a9b5-3cde-7abc-8def-0123456789af'
    },
    route: { applicationId, matchedBy: 'alias' }
})

const createRegistry = () => ({
    resolveBrowserDescriptorForManifestMetadata: jest.fn((metadata: unknown) =>
        metadata && typeof metadata === 'object' && 'mmoomm' in metadata ? descriptor : undefined
    ),
    resolveBrowserUiDescriptorForManifestMetadata: jest.fn(() => browserUiDescriptor),
    resolve: jest.fn(() => ({
        normalizePlayCanvasRuntimeManifestMetadata: jest.fn((metadata: unknown) => {
            const source = metadata as {
                generatedFrom?: string
                sourceProjectChecksum?: string
                mmoomm?: { scene?: { id?: string } }
            }
            return {
                generatedFrom: source.generatedFrom,
                sourceProjectChecksum: source.sourceProjectChecksum,
                ...(source.mmoomm?.scene?.id ? { mmoomm: { scene: { id: source.mmoomm.scene.id } } } : {})
            }
        })
    })),
    resolveBrowserArtifact: jest.fn(() => ({ descriptor, bytes: Buffer.from('verified-adapter') }))
})

const createApp = (executor: DbExecutor, registry?: ReturnType<typeof createRegistry>) => {
    const app = express()
    if (registry) app.locals.productRuntimeAdapterRegistry = registry
    app.use(createPublicApplicationRuntimeRoutes(() => executor, readLimiter))
    return app
}

const descriptorQuery = (value = descriptor): string =>
    new URLSearchParams({
        productId: value.productId,
        productVersion: value.productVersion,
        protocolVersion: String(value.protocolVersion),
        schemaFingerprint: value.schemaFingerprint,
        adapterAbiVersion: String(value.adapterAbiVersion),
        artifactHash: value.artifactHash
    }).toString()

describe('public PlayCanvas runtime routes', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockResolvePublicApplication.mockResolvedValue(resolvedPublicApplication())
    })

    it('returns only active published manifests for a publicly resolved application', async () => {
        const { executor, tx } = createExecutor()
        const registry = createRegistry()
        const response = await request(createApp(executor, registry))
            .get(`/public/applications/${applicationRef}/runtime/playcanvas-manifests`)
            .expect(200)

        expect(response.headers['cache-control']).toBe('no-store')
        expect(response.body.manifests).toHaveLength(1)
        expect(response.body.manifests[0]).toMatchObject({
            projectId,
            sceneId,
            checksum: manifest.checksum,
            metadata: {
                generatedFrom: 'playcanvasProjectStorageModel',
                sourceProjectChecksum: 'b'.repeat(64),
                mmoomm: { scene: { id: 'public-scene' } }
            },
            browserAdapter: descriptor
        })
        expect(response.body.manifests[0]).not.toHaveProperty('browserUi')
        expect(registry.resolveBrowserUiDescriptorForManifestMetadata).not.toHaveBeenCalled()
        expect(JSON.stringify(response.body)).not.toMatch(/(ACCESS_TOKEN|PRIVATE_KEY)_SENTINEL/u)
        expect(mockResolvePublicApplication).toHaveBeenCalledWith(tx, applicationRef)
        expect(tx.query).toHaveBeenCalledWith('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        expect(tx.query).toHaveBeenCalledWith(expect.stringContaining('_app_published = true'), [publicationId])
        expect(tx.query).toHaveBeenCalledWith(expect.stringContaining('publication_id IS NOT DISTINCT FROM $1'), [publicationId])
    })

    it('strips unrecognized product metadata when no trusted adapter can project it', async () => {
        const { executor } = createExecutor()
        const response = await request(createApp(executor))
            .get(`/public/applications/${applicationRef}/runtime/playcanvas-manifests`)
            .expect(200)

        expect(response.body.manifests[0].metadata).toEqual({
            generatedFrom: 'playcanvasProjectStorageModel',
            sourceProjectChecksum: 'b'.repeat(64)
        })
        expect(JSON.stringify(response.body)).not.toMatch(/(ACCESS_TOKEN|PRIVATE_KEY)_SENTINEL/u)
        expect(response.body.manifests[0].checksum).toBe(manifest.checksum)
    })

    it('serves bytes only when a published manifest selects the exact trusted descriptor', async () => {
        const { executor } = createExecutor()
        const registry = createRegistry()
        const response = await request(createApp(executor, registry))
            .get(`/public/applications/${applicationRef}/runtime/playcanvas-browser-adapter?${descriptorQuery()}`)
            .expect(200)

        expect(response.headers['cache-control']).toBe('no-store')
        expect(response.headers['x-content-type-options']).toBe('nosniff')
        expect(response.headers['content-type']).toMatch(/^text\/javascript/u)
        expect(response.text).toBe('verified-adapter')
        expect(registry.resolveBrowserArtifact).toHaveBeenCalledWith(descriptor)
    })

    it('does not expose private applications or adapters missing from their published manifests', async () => {
        const { executor, tx } = createExecutor()
        const registry = createRegistry()
        mockResolvePublicApplication.mockRejectedValueOnce(new PublicApplicationUnavailableError('application_private'))

        const privateApplication = await request(createApp(executor, registry))
            .get(`/public/applications/${applicationRef}/runtime/playcanvas-manifests`)
            .expect(404)
        expect(privateApplication.body).toEqual({ code: 'PUBLIC_APPLICATION_NOT_AVAILABLE' })
        expect(tx.query).toHaveBeenCalledTimes(1)

        const wrongDescriptor = { ...descriptor, artifactHash: 'b'.repeat(64) }
        const unpublishedAdapter = await request(createApp(executor, registry))
            .get(`/public/applications/${applicationRef}/runtime/playcanvas-browser-adapter?${descriptorQuery(wrongDescriptor)}`)
            .expect(404)
        expect(unpublishedAdapter.body).toEqual(privateApplication.body)
        expect(registry.resolveBrowserArtifact).not.toHaveBeenCalled()
    })

    it('fails closed on duplicate descriptor values and unknown public query fields', async () => {
        const { executor } = createExecutor()
        const registry = createRegistry()
        const app = createApp(executor, registry)

        await request(app)
            .get(`/public/applications/${applicationRef}/runtime/playcanvas-browser-adapter?${descriptorQuery()}&protocolVersion=1`)
            .expect(404)
        await request(app).get(`/public/applications/${applicationRef}/runtime/playcanvas-manifests?includeDrafts=true`).expect(404)
        expect(mockResolvePublicApplication).not.toHaveBeenCalled()
    })

    it('does not mount a public browser UI artifact route', async () => {
        const { executor } = createExecutor()

        await request(createApp(executor)).get(`/public/applications/${applicationRef}/runtime/playcanvas-browser-ui`).expect(404)

        expect(mockResolvePublicApplication).not.toHaveBeenCalled()
    })
})
