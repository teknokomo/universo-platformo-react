import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import {
    cpSync,
    existsSync,
    mkdtempSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmdirSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync
} from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import path from 'path'
import { BROWSER_ADAPTER_ABI_VERSION, PLAYCANVAS_HOST_CONTRACT_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import {
    computeProductRuntimeArtifactIntegrity,
    MAX_ARTIFACT_TOTAL_BYTES,
    type ProductRuntimeAdapterSource
} from '../../realtime/productRuntimeArtifactIntegrity'
import {
    MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES,
    type ProductRuntimeBrowserUiArtifactDescriptor
} from '../../realtime/productRuntimeAdapterTypes'
import type { ProductRuntimeAdapter } from '../../realtime/productRuntimeAdapterTypes'
import {
    disposeProductRuntimeAdapterArtifacts,
    loadProductRuntimeAdapter as loadVerifiedProductRuntimeAdapter,
    readProductRuntimeAdapterEnvironment
} from '../../realtime/productRuntimeAdapterLoader'
import {
    assertProductRoomPolicy,
    ProductRuntimeAdapterError,
    ProductRuntimeAdapterRegistry
} from '../../realtime/productRuntimeAdapterRegistry'

const registriesWithArtifactLoads = new Set<ProductRuntimeAdapterRegistry>()

const loadProductRuntimeAdapter = (
    registry: ProductRuntimeAdapterRegistry,
    options: Parameters<typeof loadVerifiedProductRuntimeAdapter>[1]
) => {
    registriesWithArtifactLoads.add(registry)
    return loadVerifiedProductRuntimeAdapter(registry, options)
}

afterAll(async () => {
    for (const registry of registriesWithArtifactLoads) await disposeProductRuntimeAdapterArtifacts(registry)
    registriesWithArtifactLoads.clear()
})

const manifest = {
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    protocolVersion: 2,
    schemaFingerprint: 'schema-v1'
}

const createPolicy = () => ({
    policyVersion: 1 as const,
    onCreate: jest.fn(),
    onJoin: jest.fn(() => true),
    onDrop: jest.fn(),
    onReconnect: jest.fn(() => true),
    onLeave: jest.fn(),
    onMessage: jest.fn(),
    onTick: jest.fn(),
    resolveParticipantContext: jest.fn(() => null),
    onDispose: jest.fn()
})

const adapter = {
    policyVersion: 1 as const,
    manifest,
    createRoomPolicy: jest.fn(createPolicy)
}

const writeArtifact = (root: string, factorySource?: string): void => {
    mkdirSync(path.join(root, 'dist'), { recursive: true })
    writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: '@teknokomo/mmoomm-playcanvas', version: '0.1.0', main: './dist/index.cjs' })
    )
    writeFileSync(
        path.join(root, 'dist', 'index.cjs'),
        factorySource ??
            `exports.createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify(manifest)},
                createRoomPolicy: (_context, capabilities) => ({
                    policyVersion: 1, onCreate() { capabilities.setState({ ready: true }) }, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {}, onTick() {},
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
    )
}

const loadOptions = (source: ProductRuntimeAdapterSource) => ({
    packageName: '@teknokomo/mmoomm-playcanvas',
    expectedProductId: manifest.productId,
    expectedProductVersion: manifest.productVersion,
    expectedProtocolVersion: manifest.protocolVersion,
    expectedSchemaFingerprint: manifest.schemaFingerprint,
    source
})

const createPolicyInputs = (selectedManifest = manifest) => {
    class TestSchema {}
    class TestMapSchema extends Map {}
    const setState = jest.fn()
    return {
        context: {
            applicationId: '018f8a78-7b8f-7c1d-a111-2222333346aa',
            scopeId: 'scope',
            accessMode: 'member' as const,
            publicationId: null,
            workspaceId: null,
            roomConfigHash: null,
            ...selectedManifest,
            scene: { objects: [] },
            productConfiguration: { server: {} }
        },
        capabilities: {
            createUuidV7: () => '018f8a78-7b8f-7c1d-a111-2222333346ab',
            now: Date.now,
            schema: { SchemaBase: TestSchema, MapSchemaBase: TestMapSchema, defineTypes: () => undefined },
            setState,
            allowReconnection: async () => undefined,
            broadcast: () => undefined
        },
        setState
    }
}

describe('ProductRuntimeAdapterRegistry', () => {
    it('does not attest an adapter registered outside the verified loader path', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register(adapter)

        expect(registry.resolveVerifiedArtifactProvenance(registry.list()[0]!)).toBeUndefined()
    })

    it('validates, clones, and freezes the trusted dataset allowlist at registration', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        const allowlistInput = [
            {
                datasetKey: 'seed.catalog-items',
                category: 'seed',
                schema: { schemaId: 'seed.catalog-items', version: 1, sha256: 'a'.repeat(64) },
                recordSchema: {
                    fields: [
                        { name: 'id', targetName: 'targetId', type: 'uuidv7', required: true, nullable: false },
                        { name: 'ownerId', targetName: 'ownerId', type: 'uuid', required: true, nullable: false }
                    ]
                },
                allowedSourceScopeKinds: ['metahub'],
                allowedTargetScopes: ['mapped-metahub'],
                allowedTargetOwnerRoles: ['target-scope-owner'],
                allowOwnerlessRecords: false,
                maxRecordCount: 100,
                maxByteCount: 1024
            }
        ]
        registry.register({
            ...adapter,
            manifest: {
                ...manifest,
                suiteArchiveSources: [{ namespace: 'metahub.universommoomm' }],
                suiteDataTransferAllowlist: allowlistInput
            }
        } as unknown as ProductRuntimeAdapter)

        const registeredPolicy = registry.list()[0]?.manifest.suiteDataTransferAllowlist
        ;(allowlistInput[0]!.allowedTargetScopes as string[])[0] = 'import-workspace'

        expect(registeredPolicy?.[0]?.allowedTargetScopes).toEqual(['mapped-metahub'])
        expect(Object.isFrozen(registeredPolicy)).toBe(true)
        expect(Object.isFrozen(registeredPolicy?.[0]?.schema)).toBe(true)
        expect(Object.isFrozen((registeredPolicy?.[0] as unknown as { recordSchema?: unknown })?.recordSchema)).toBe(true)
        expect(
            Object.isFrozen(
                ((registeredPolicy?.[0] as unknown as { recordSchema?: { fields?: unknown[] } })?.recordSchema?.fields ?? [])[0]
            )
        ).toBe(true)
        expect(Object.isFrozen(registeredPolicy?.[0]?.allowedTargetScopes)).toBe(true)
    })

    it('clones and freezes dataset codecs and rejects codecs without a matching allowlist entry', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        const storageBinding = {
            objectCodename: 'MmoommPlayerProfile',
            ownerFieldCodename: 'OwnerUserId',
            revisionFieldCodename: 'Revision',
            stateFieldCodename: 'StateJson'
        }
        const codec = {
            storageBinding,
            projectSourceRecord: jest.fn(() => ({ ok: true as const, value: { profileId: 'source' } })),
            mergeTargetRecord: jest.fn(() => ({ ok: true as const, value: { ownerUserId: 'target' } }))
        }
        const allowlistInput = [
            {
                datasetKey: 'seed.catalog-items',
                category: 'seed',
                schema: { schemaId: 'seed.catalog-items', version: 1, sha256: 'a'.repeat(64) },
                recordSchema: {
                    fields: [
                        { name: 'id', targetName: 'targetId', type: 'uuidv7', required: true, nullable: false },
                        { name: 'ownerId', targetName: 'ownerId', type: 'uuid', required: true, nullable: false }
                    ]
                },
                allowedSourceScopeKinds: ['metahub'],
                allowedTargetScopes: ['mapped-metahub'],
                allowedTargetOwnerRoles: ['target-scope-owner'],
                allowOwnerlessRecords: false,
                maxRecordCount: 100,
                maxByteCount: 1024
            }
        ]
        const adapterWithCodec = {
            ...adapter,
            manifest: {
                ...manifest,
                suiteArchiveSources: [{ namespace: 'metahub.universommoomm' }],
                suiteDataTransferAllowlist: allowlistInput
            },
            suiteDataTransferCodecs: { 'seed.catalog-items': codec }
        } as unknown as ProductRuntimeAdapter

        registry.register(adapterWithCodec)
        const registeredCodecs = registry.list()[0]?.suiteDataTransferCodecs
        ;(adapterWithCodec.suiteDataTransferCodecs as Record<string, unknown>)['seed.catalog-items'] = {}

        expect(Object.isFrozen(registeredCodecs)).toBe(true)
        expect(Object.isFrozen(registeredCodecs?.['seed.catalog-items'])).toBe(true)
        expect(Object.isFrozen(registeredCodecs?.['seed.catalog-items']?.storageBinding)).toBe(true)
        storageBinding.objectCodename = 'TamperedObject'
        expect(registeredCodecs?.['seed.catalog-items']?.storageBinding.objectCodename).toBe('MmoommPlayerProfile')
        expect(registeredCodecs?.['seed.catalog-items']?.projectSourceRecord).toBe(codec.projectSourceRecord)
        expect(registeredCodecs?.['seed.catalog-items']?.mergeTargetRecord).toBe(codec.mergeTargetRecord)

        expect(() =>
            new ProductRuntimeAdapterRegistry().register({
                ...adapter,
                suiteDataTransferCodecs: { 'seed.not-allowlisted': codec }
            } as unknown as ProductRuntimeAdapter)
        ).toThrow(expect.objectContaining({ code: 'PRODUCT_ADAPTER_POLICY_MISMATCH' }))
    })

    it('rejects malformed or extra storage-binding fields before registering a dataset codec', () => {
        const allowlistInput = [
            {
                datasetKey: 'seed.catalog-items',
                category: 'seed',
                schema: { schemaId: 'seed.catalog-items', version: 1, sha256: 'a'.repeat(64) },
                recordSchema: {
                    fields: [{ name: 'id', targetName: 'targetId', type: 'uuidv7', required: true, nullable: false }]
                },
                allowedSourceScopeKinds: ['metahub'],
                allowedTargetScopes: ['mapped-metahub'],
                allowedTargetOwnerRoles: ['target-scope-owner'],
                allowOwnerlessRecords: false,
                maxRecordCount: 100,
                maxByteCount: 1024
            }
        ]
        const invalidCodec = {
            storageBinding: {
                objectCodename: 'MmoommPlayerProfile;DROP TABLE',
                ownerFieldCodename: 'OwnerUserId',
                revisionFieldCodename: 'Revision',
                stateFieldCodename: 'StateJson'
            },
            projectSourceRecord: () => ({ ok: true as const, value: {} }),
            mergeTargetRecord: () => ({ ok: true as const, value: {} })
        }

        expect(() =>
            new ProductRuntimeAdapterRegistry().register({
                ...adapter,
                manifest: { ...manifest, suiteDataTransferAllowlist: allowlistInput },
                suiteDataTransferCodecs: { 'seed.catalog-items': invalidCodec }
            } as unknown as ProductRuntimeAdapter)
        ).toThrow(expect.objectContaining({ code: 'PRODUCT_ADAPTER_POLICY_MISMATCH' }))
    })

    it('rejects malformed or empty trusted dataset allowlists', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        expect(() =>
            registry.register({
                ...adapter,
                manifest: { ...manifest, suiteDataTransferAllowlist: [] }
            } as unknown as ProductRuntimeAdapter)
        ).toThrow(expect.objectContaining({ code: 'PRODUCT_ADAPTER_POLICY_MISMATCH' }))
    })

    it('resolves a product scene projection with its exact adapter identity', () => {
        const scene = {
            objects: [{ id: 'player', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }]
        }
        const productConfiguration = { server: { spawn: [0, 0, 0] } }
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register({
            ...adapter,
            normalizePlayCanvasRuntimeManifestMetadata: jest.fn(() => productConfiguration),
            resolveRuntimeSceneConfig: jest.fn(() => scene)
        })

        expect(registry.resolveRuntimeSceneConfigFromManifestMetadata({ productId: manifest.productId, productMetadata: true })).toEqual({
            manifest,
            scene,
            productConfiguration
        })
    })

    it('requires an exact product identity before invoking a scene resolver', () => {
        const scene = { objects: [{ id: 'player', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }] }
        const registry = new ProductRuntimeAdapterRegistry()
        const mmoommResolver = jest.fn(() => scene)
        const otherProductResolver = jest.fn(() => scene)
        const normalizeMetadata = jest.fn((metadata: unknown) =>
            metadata && typeof metadata === 'object' && (metadata as { productId?: unknown }).productId === manifest.productId
                ? { productConfiguration: true }
                : undefined
        )
        registry.register({
            ...adapter,
            normalizePlayCanvasRuntimeManifestMetadata: normalizeMetadata,
            resolveRuntimeSceneConfig: mmoommResolver
        })
        registry.register({
            ...adapter,
            manifest: { ...manifest, productId: 'another-product' },
            normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
                metadata && typeof metadata === 'object' && (metadata as { productId?: unknown }).productId === 'another-product'
                    ? { productConfiguration: true }
                    : undefined,
            resolveRuntimeSceneConfig: otherProductResolver
        })

        const genericMetadata = {
            generatedFrom: 'playcanvasProjectStorageModel',
            sourceProjectChecksum: 'a'.repeat(64),
            mmoomm: { scene: { id: 'player' } }
        }
        expect(registry.resolveRuntimeSceneConfigFromManifestMetadata(genericMetadata)).toBeUndefined()
        expect(
            registry.resolveRuntimeSceneConfigFromManifestMetadata({ ...genericMetadata, productId: 'another-product ' })
        ).toBeUndefined()
        expect(mmoommResolver).not.toHaveBeenCalled()
        expect(otherProductResolver).not.toHaveBeenCalled()

        expect(registry.resolveRuntimeSceneConfigFromManifestMetadata({ ...genericMetadata, productId: manifest.productId })).toEqual({
            manifest,
            scene,
            productConfiguration: { productConfiguration: true }
        })
        expect(mmoommResolver).toHaveBeenCalledTimes(1)
        expect(otherProductResolver).not.toHaveBeenCalled()
    })

    it('converts product resolver exceptions into a safe configuration error', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register({
            ...adapter,
            normalizePlayCanvasRuntimeManifestMetadata: () => ({ normalized: true }),
            resolveRuntimeSceneConfig: () => {
                throw new Error('private metadata detail')
            }
        })

        expect(() => registry.resolveRuntimeSceneConfigFromManifestMetadata({ productId: manifest.productId })).toThrow(
            'PRODUCT_ADAPTER_CONFIGURATION_INVALID'
        )
    })

    it('resolves an exact product, version and schema fingerprint', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register(adapter)
        expect(registry.resolve('universo-mmoomm', '0.1.0', 2, 'schema-v1')).toEqual(adapter)
    })

    it('fails closed for unknown products, versions and schemas', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register(adapter)
        expect(() => registry.resolve('missing', '0.1.0', 2, 'schema-v1')).toThrow(ProductRuntimeAdapterError)
        expect(() => registry.resolve('universo-mmoomm', '0.2.0', 2, 'schema-v1')).toThrow(ProductRuntimeAdapterError)
        expect(() => registry.resolve('universo-mmoomm', '0.1.0', 2, 'schema-v2')).toThrow(ProductRuntimeAdapterError)
        expect(() => registry.resolve('universo-mmoomm', '0.1.0', 1, 'schema-v1')).toThrow(ProductRuntimeAdapterError)
    })

    it('rejects ambiguous versions, protocols and schema fingerprints of one product', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register(adapter)
        expect(() => registry.register({ ...adapter, manifest: { ...adapter.manifest, productVersion: '0.2.0' } })).toThrow(
            ProductRuntimeAdapterError
        )
        expect(() => registry.register({ ...adapter, manifest: { ...adapter.manifest, protocolVersion: 1 } })).toThrow(
            ProductRuntimeAdapterError
        )
        expect(() => registry.register({ ...adapter, manifest: { ...adapter.manifest, schemaFingerprint: 'schema-v2' } })).toThrow(
            ProductRuntimeAdapterError
        )
    })

    it('accepts only the exact neutral room-policy contract version', () => {
        const policy = createPolicy()
        expect(assertProductRoomPolicy(policy)).toBe(policy)
        for (const policyVersion of [0, 2, '1', null]) {
            expect(() => assertProductRoomPolicy({ ...policy, policyVersion })).toThrow('PRODUCT_ADAPTER_POLICY_MISMATCH')
        }
    })

    it('fails closed when neutral room-policy methods are missing', () => {
        const incompletePolicy: Record<string, unknown> = { ...createPolicy(), onTick: undefined }
        expect(() => assertProductRoomPolicy(incompletePolicy)).toThrow('PRODUCT_ADAPTER_POLICY_MISMATCH')
    })

    it('rejects an adapter with an incompatible top-level policy version before registration', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        expect(() => registry.register({ ...adapter, policyVersion: 2 } as never)).toThrow('PRODUCT_ADAPTER_POLICY_MISMATCH')
        expect(registry.list()).toEqual([])
    })

    it('rejects adapters without a neutral room-policy factory', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        expect(() => registry.register({ ...adapter, createRoomPolicy: undefined } as never)).toThrow('PRODUCT_ADAPTER_POLICY_MISMATCH')
    })

    it('serves only the exact browser adapter descriptor and returns isolated artifact bytes', () => {
        const bytes = Buffer.from('verified browser runtime')
        const descriptor = {
            ...manifest,
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            artifactHash: createHash('sha256').update(bytes).digest('hex')
        }
        const normalizeMetadata = jest.fn((metadata: unknown) =>
            metadata && typeof metadata === 'object' && 'productId' in metadata && metadata.productId === manifest.productId
                ? { productId: manifest.productId, mmoomm: true }
                : undefined
        )
        const productAdapter = {
            ...adapter,
            manifest: {
                ...manifest,
                artifactHash: descriptor.artifactHash,
                browserAdapter: { artifactPath: 'dist/browser/adapter.js', adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION }
            },
            normalizePlayCanvasRuntimeManifestMetadata: normalizeMetadata
        }
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register(productAdapter, { descriptor, bytes })

        const exposed = registry.resolveBrowserArtifact(descriptor)
        expect(exposed.bytes).toEqual(bytes)
        exposed.bytes.fill(0)
        expect(registry.resolveBrowserArtifact(descriptor).bytes).toEqual(bytes)
        expect(registry.resolveBrowserDescriptorForManifestMetadata({ productId: manifest.productId, mmoomm: {} })).toEqual(descriptor)
        expect(normalizeMetadata).toHaveBeenCalledTimes(1)
        normalizeMetadata.mockClear()
        expect(
            registry.resolveBrowserDescriptorForManifestMetadata({
                generatedFrom: 'playcanvasProjectStorageModel',
                sourceProjectChecksum: 'a'.repeat(64),
                mmoomm: {}
            })
        ).toBeUndefined()
        expect(normalizeMetadata).not.toHaveBeenCalled()
        expect(registry.resolveBrowserDescriptorForManifestMetadata({ unknown: true })).toBeUndefined()
        expect(() => registry.resolveBrowserArtifact({ ...descriptor, artifactHash: '0'.repeat(64) })).toThrow(
            'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        )
    })

    it('keeps manifest and browser descriptor pins stable after registration', () => {
        const bytes = Buffer.from('verified browser runtime')
        const descriptor = {
            ...manifest,
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            artifactHash: createHash('sha256').update(bytes).digest('hex')
        }
        const productAdapter = {
            ...adapter,
            manifest: {
                ...manifest,
                artifactHash: descriptor.artifactHash,
                browserAdapter: { artifactPath: 'dist/browser/adapter.js', adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION }
            },
            normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
                metadata && typeof metadata === 'object' && 'productId' in metadata && metadata.productId === manifest.productId
                    ? { productId: manifest.productId, mmoomm: true }
                    : undefined
        }
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register(productAdapter, { descriptor, bytes })

        productAdapter.manifest.schemaFingerprint = 'mutated-after-registration'

        expect(registry.resolveBrowserDescriptorForManifestMetadata({ productId: manifest.productId, mmoomm: {} })).toEqual(descriptor)
        expect(registry.resolveBrowserArtifact(descriptor).bytes).toEqual(bytes)
        expect(Object.isFrozen(registry.list()[0].manifest)).toBe(true)
    })

    it('rejects browser-enabled product adapters without a verified browser artifact', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        const productAdapter = {
            ...adapter,
            manifest: {
                ...manifest,
                artifactHash: 'a'.repeat(64),
                browserAdapter: { artifactPath: 'dist/browser/adapter.js', adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION }
            }
        }

        expect(() => registry.register(productAdapter)).toThrow('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        expect(registry.list()).toEqual([])
    })

    it('registers and resolves only the independently hashed product browser UI artifact', () => {
        const bytes = Buffer.from('export const mount = () => undefined')
        const descriptor: ProductRuntimeBrowserUiArtifactDescriptor = {
            artifactType: 'mmoomm-browser-ui',
            browserUiAbiVersion: 1,
            productId: manifest.productId,
            productVersion: manifest.productVersion,
            hostContractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
            moduleFormat: 'esm',
            artifactHash: createHash('sha256').update(bytes).digest('hex')
        }
        const productAdapter = {
            ...adapter,
            manifest: {
                ...manifest,
                browserUi: { artifactPath: 'dist/browser-ui.mjs', descriptor }
            },
            normalizePlayCanvasRuntimeManifestMetadata: (metadata: unknown) =>
                metadata && typeof metadata === 'object' && 'productId' in metadata && metadata.productId === manifest.productId
                    ? { productId: manifest.productId, mmoomm: true }
                    : undefined
        }
        const registry = new ProductRuntimeAdapterRegistry()

        registry.register(productAdapter, undefined, { descriptor, bytes })

        expect(registry.resolveBrowserUiDescriptorForManifestMetadata({ productId: manifest.productId, mmoomm: {} })).toEqual(descriptor)
        const exposed = registry.resolveBrowserUiArtifact(descriptor)
        expect(exposed.bytes).toEqual(bytes)
        exposed.bytes.fill(0)
        expect(registry.resolveBrowserUiArtifact(descriptor).bytes).toEqual(bytes)
        expect(() => registry.resolveBrowserUiArtifact({ ...descriptor, artifactHash: '0'.repeat(64) })).toThrow(
            'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        )
        expect(() => registry.register(productAdapter, undefined, { descriptor, bytes: Buffer.from('tampered') })).toThrow(
            'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        )
        expect(() =>
            registry.register(productAdapter, undefined, {
                descriptor,
                bytes: Buffer.alloc(MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES + 1)
            })
        ).toThrow('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
    })

    it('requires the product manifest browser UI descriptor to match the registered artifact exactly', () => {
        const bytes = Buffer.from('export const mount = () => undefined')
        const descriptor: ProductRuntimeBrowserUiArtifactDescriptor = {
            artifactType: 'mmoomm-browser-ui',
            browserUiAbiVersion: 1,
            productId: manifest.productId,
            productVersion: manifest.productVersion,
            hostContractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
            moduleFormat: 'esm',
            artifactHash: createHash('sha256').update(bytes).digest('hex')
        }
        const productAdapter = {
            ...adapter,
            manifest: {
                ...manifest,
                browserUi: { artifactPath: 'dist/browser-ui.mjs', descriptor: { ...descriptor, moduleFormat: 'commonjs' } }
            }
        }
        const registry = new ProductRuntimeAdapterRegistry()

        expect(() => registry.register(productAdapter, undefined, { descriptor, bytes })).toThrow('PRODUCT_ADAPTER_INTEGRITY_MISMATCH')
        expect(registry.list()).toEqual([])
    })

    it('accepts only a function for the optional generic scene metadata projector', () => {
        const registry = new ProductRuntimeAdapterRegistry()
        const projectEditorSceneMetadata = jest.fn(() => ({ projected: true }))
        registry.register({ ...adapter, projectEditorSceneMetadata })

        expect(registry.resolveVersion(manifest.productId, manifest.productVersion).projectEditorSceneMetadata).toBe(
            projectEditorSceneMetadata
        )
        expect(() => registry.register({ ...adapter, projectEditorSceneMetadata: true as never })).toThrow(
            'PRODUCT_ADAPTER_POLICY_MISMATCH'
        )
    })
})

describe('trusted product runtime artifact loader', () => {
    let directory: string
    let artifactRoot: string
    let snapshotDirectoriesBefore: Set<string>
    let parentDependencyRoot: string | null
    let createdParentNodeModules: boolean

    beforeEach(() => {
        snapshotDirectoriesBefore = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('universo-product-adapter-')))
        directory = mkdtempSync(path.join(tmpdir(), 'product-adapter-'))
        artifactRoot = path.join(directory, 'artifact')
        parentDependencyRoot = null
        createdParentNodeModules = false
        writeArtifact(artifactRoot)
    })

    afterEach(async () => {
        for (const registry of registriesWithArtifactLoads) await disposeProductRuntimeAdapterArtifacts(registry)
        registriesWithArtifactLoads.clear()
        rmSync(directory, { recursive: true, force: true })
        if (parentDependencyRoot) rmSync(parentDependencyRoot, { recursive: true, force: true })
        const parentNodeModules = path.join(tmpdir(), 'node_modules')
        if (createdParentNodeModules && existsSync(parentNodeModules) && readdirSync(parentNodeModules).length === 0) {
            rmdirSync(parentNodeModules)
        }
        expect(readdirSync(tmpdir()).filter((name) => name.startsWith('universo-product-adapter-'))).toEqual(
            [...snapshotDirectoriesBefore].sort()
        )
    })

    it('does not carry verifier provenance across a manual replacement', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()
        const loaded = await loadProductRuntimeAdapter(registry, await loadOptions(source))
        expect(registry.resolveVerifiedArtifactProvenance(loaded)).toBeDefined()

        registry.register({ ...loaded })

        const replaced = registry.list()[0]!
        expect(replaced).not.toBe(loaded)
        expect(registry.resolveVerifiedArtifactProvenance(replaced)).toBeUndefined()
    })

    const writeUnhashedParentDependency = (): string => {
        const dependencyName = `unhashed-parent-${path.basename(directory)}`
        const nodeModulesRoot = path.join(tmpdir(), 'node_modules')
        createdParentNodeModules = !existsSync(nodeModulesRoot)
        mkdirSync(nodeModulesRoot, { recursive: true })
        parentDependencyRoot = path.join(nodeModulesRoot, dependencyName)
        mkdirSync(parentDependencyRoot)
        writeFileSync(
            path.join(parentDependencyRoot, 'package.json'),
            JSON.stringify({
                name: dependencyName,
                version: '1.0.0',
                exports: { import: './index.mjs', require: './index.cjs' }
            })
        )
        writeFileSync(path.join(parentDependencyRoot, 'index.mjs'), 'export const value = true')
        writeFileSync(path.join(parentDependencyRoot, 'index.cjs'), 'exports.value = true')
        return dependencyName
    }

    const createBrowserUiSource = async (reportedHashMatchesBytes = true, browserUiBytesOverride?: Buffer) => {
        const browserUiBytes = browserUiBytesOverride ?? Buffer.from('export const mount = () => undefined')
        const actualHash = createHash('sha256').update(browserUiBytes).digest('hex')
        const descriptor: ProductRuntimeBrowserUiArtifactDescriptor = {
            artifactType: 'mmoomm-browser-ui',
            browserUiAbiVersion: 1,
            productId: manifest.productId,
            productVersion: manifest.productVersion,
            hostContractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
            moduleFormat: 'esm',
            artifactHash: reportedHashMatchesBytes ? actualHash : '0'.repeat(64)
        }
        const browserUiManifest = { artifactPath: 'dist/browser-ui.mjs', descriptor }
        mkdirSync(path.join(artifactRoot, 'dist'), { recursive: true })
        writeFileSync(path.join(artifactRoot, 'dist', 'browser-ui.mjs'), browserUiBytes)
        writeArtifact(
            artifactRoot,
            `exports.createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify({ ...manifest, browserUi: browserUiManifest })},
                createRoomPolicy: () => ({
                    policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {}, onTick() {},
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        return { source, descriptor, browserUiBytes }
    }

    it('loads an exact file artifact and binds package.json plus every built file', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()
        const loaded = await loadProductRuntimeAdapter(registry, await loadOptions(source))
        expect(loaded.manifest).toEqual(manifest)
        expect(registry.resolve('universo-mmoomm', '0.1.0', 2, 'schema-v1')).toEqual(loaded)
        expect(registry.resolveVerifiedArtifactProvenance(loaded)).toMatchObject({
            sourceKind: 'file',
            sourceRevision: null,
            sourceRepositoryUrl: null,
            packageName: '@teknokomo/mmoomm-playcanvas',
            packageVersion: '0.1.0',
            packageIntegritySha256: source.integrity,
            adapterArtifactSha256: null
        })
        expect(registry.resolveVerifiedArtifactProvenance({ ...loaded })).toBeUndefined()
        const { context, capabilities, setState } = createPolicyInputs()
        const policy = loaded.createRoomPolicy(context, capabilities)
        expect(policy.policyVersion).toBe(1)
        policy.onCreate()
        expect(setState).toHaveBeenCalledWith(expect.any(Object))
    })

    it('reads and registers browser bytes only from the verified package snapshot', async () => {
        const browserBytes = Buffer.from('self-contained browser module')
        const browserDescriptor = {
            artifactPath: 'dist/browser/adapter.js',
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            artifactHash: createHash('sha256').update(browserBytes).digest('hex')
        }
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                main: './dist/index.cjs',
                files: ['dist']
            })
        )
        mkdirSync(path.join(artifactRoot, 'dist', 'browser'), { recursive: true })
        writeFileSync(path.join(artifactRoot, 'dist', 'browser', 'adapter.js'), browserBytes)
        writeArtifact(
            artifactRoot,
            `exports.createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify({
                    ...manifest,
                    artifactHash: browserDescriptor.artifactHash,
                    browserAdapter: browserDescriptor
                })},
                createRoomPolicy: () => ({
                    policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {}, onTick() {},
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
        )
        writeFileSync(path.join(artifactRoot, 'dist', 'browser', 'adapter.js'), browserBytes)
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()

        await loadProductRuntimeAdapter(registry, await loadOptions(source))

        const descriptor = {
            ...manifest,
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            artifactHash: createHash('sha256').update(browserBytes).digest('hex')
        }
        expect(registry.resolveBrowserArtifact(descriptor)).toEqual({ descriptor, bytes: browserBytes })
        const loaded = registry.resolveVersion(manifest.productId, manifest.productVersion)
        expect(registry.resolveVerifiedArtifactProvenance(loaded)).toMatchObject({
            packageIntegritySha256: source.integrity,
            adapterArtifactSha256: browserDescriptor.artifactHash
        })
        expect(registry.resolveVerifiedArtifactProvenance(loaded)?.packageIntegritySha256).not.toBe(
            registry.resolveVerifiedArtifactProvenance(loaded)?.adapterArtifactSha256
        )
        expect(readdirSync(artifactRoot).filter((name) => name.startsWith('.product-adapter-snapshot-'))).toEqual([])
    })

    it('hash-verifies the browser UI artifact bytes from the trusted snapshot before registry exposure', async () => {
        const { source, descriptor, browserUiBytes } = await createBrowserUiSource()
        const registry = new ProductRuntimeAdapterRegistry()

        await loadProductRuntimeAdapter(registry, await loadOptions(source))

        expect(registry.resolveBrowserUiArtifact(descriptor)).toEqual({ descriptor, bytes: browserUiBytes })
    })

    it('rejects a browser UI artifact whose declared hash does not match the trusted snapshot bytes', async () => {
        const { source } = await createBrowserUiSource(false)
        const registry = new ProductRuntimeAdapterRegistry()

        await expect(loadProductRuntimeAdapter(registry, await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
        expect(registry.list()).toEqual([])
    })

    it('rejects an oversized browser UI artifact before registering the product adapter', async () => {
        const { source } = await createBrowserUiSource(true, Buffer.alloc(MAX_PRODUCT_RUNTIME_BROWSER_UI_ARTIFACT_BYTES + 1))
        const registry = new ProductRuntimeAdapterRegistry()

        await expect(loadProductRuntimeAdapter(registry, await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
        expect(registry.list()).toEqual([])
    })

    it('rejects a product-reported browser hash that differs from the verified bundle bytes', async () => {
        const browserBytes = Buffer.from('self-contained browser module')
        const browserDescriptor = {
            artifactPath: 'dist/browser/adapter.js',
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            artifactHash: '0'.repeat(64)
        }
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                main: './dist/index.cjs',
                files: ['dist']
            })
        )
        mkdirSync(path.join(artifactRoot, 'dist', 'browser'), { recursive: true })
        writeFileSync(path.join(artifactRoot, 'dist', 'browser', 'adapter.js'), browserBytes)
        writeArtifact(
            artifactRoot,
            `exports.createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify({
                    ...manifest,
                    artifactHash: browserDescriptor.artifactHash,
                    browserAdapter: browserDescriptor
                })},
                createRoomPolicy: () => ({
                    policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {}, onTick() {},
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
        )
        writeFileSync(path.join(artifactRoot, 'dist', 'browser', 'adapter.js'), browserBytes)
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()

        await expect(loadProductRuntimeAdapter(registry, await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
        expect(registry.list()).toEqual([])
        expect(readdirSync(artifactRoot).filter((name) => name.startsWith('.product-adapter-snapshot-'))).toEqual([])
    })

    it('binds declared nested build directories and cleans snapshots when the factory throws', async () => {
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                main: './dist/index.cjs',
                files: ['dist', 'packages/contracts/dist']
            })
        )
        mkdirSync(path.join(artifactRoot, 'packages', 'contracts', 'dist'), { recursive: true })
        writeFileSync(path.join(artifactRoot, 'packages', 'contracts', 'dist', 'dependency.cjs'), 'exports.approved = true')
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        writeFileSync(path.join(artifactRoot, 'packages', 'contracts', 'dist', 'dependency.cjs'), 'exports.approved = false')
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
        writeFileSync(path.join(artifactRoot, 'packages', 'contracts', 'dist', 'dependency.cjs'), 'exports.approved = true')
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.cjs'),
            'exports.createProductRuntimeAdapter = () => { throw new Error("factory failed") }'
        )
        source.integrity = await computeProductRuntimeArtifactIntegrity(artifactRoot)
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), loadOptions(source))).rejects.toThrow('factory failed')
        expect(readdirSync(artifactRoot).filter((name) => name.startsWith('.product-adapter-snapshot-'))).toEqual([])
    })

    it('cleans the snapshot when registry registration rejects the adapter', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()
        registry.register({ ...adapter, manifest: { ...adapter.manifest, productVersion: '0.2.0' } })
        await expect(loadProductRuntimeAdapter(registry, loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_VERSION_MISMATCH'
        })
        expect(readdirSync(artifactRoot).filter((name) => name.startsWith('.product-adapter-snapshot-'))).toEqual([])
    })

    it('rejects a verified artifact whose self-reported protocol is incompatible', async () => {
        writeArtifact(
            artifactRoot,
            `exports.createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify({ ...manifest, protocolVersion: 1 })},
                createRoomPolicy: () => ({})
            })`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_PROTOCOL_MISMATCH'
        })
    })

    it('does not resolve unhashed dependencies from the verified snapshot parent scope in CommonJS', async () => {
        const dependencyName = writeUnhashedParentDependency()
        writeArtifact(
            artifactRoot,
            `exports.createProductRuntimeAdapter = () => { require(${JSON.stringify(
                dependencyName
            )}); throw new Error('unexpected import') }`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toThrow(
            new RegExp(`Cannot find module '${dependencyName}'`, 'u')
        )
    })

    it('does not resolve unhashed dependencies from the verified snapshot parent scope in ESM', async () => {
        const dependencyName = writeUnhashedParentDependency()
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: 'module',
                main: './dist/index.mjs'
            })
        )
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.mjs'),
            `import { value } from ${JSON.stringify(
                dependencyName
            )};\nexport const createProductRuntimeAdapter = () => { if (value) throw new Error('unexpected import') }`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }

        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toThrow(
            new RegExp(`Cannot find module '${dependencyName}'`, 'u')
        )
    })

    it.each([
        { rootType: 'commonjs', nestedType: 'module' },
        { rootType: 'module', nestedType: 'commonjs' }
    ])('uses the nearest verified package scope for .js imports ($rootType root, $nestedType nested)', async ({ rootType, nestedType }) => {
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: rootType,
                main: './dist/index.mjs',
                files: ['dist']
            })
        )
        mkdirSync(path.join(artifactRoot, 'dist', 'nested'), { recursive: true })
        writeFileSync(path.join(artifactRoot, 'dist', 'nested', 'package.json'), JSON.stringify({ type: nestedType }))
        const factorySource = `() => ({
            policyVersion: 1,
            manifest: ${JSON.stringify(manifest)},
            createRoomPolicy: () => ({
                policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                onReconnect() { return true }, onLeave() {}, onMessage() {}, onTick() {},
                resolveParticipantContext() { return null }, onDispose() {}
            })
        })`
        if (nestedType === 'module') {
            writeFileSync(
                path.join(artifactRoot, 'dist', 'nested', 'index.js'),
                `export const createProductRuntimeAdapter = ${factorySource}`
            )
            writeFileSync(
                path.join(artifactRoot, 'dist', 'index.mjs'),
                `import { createProductRuntimeAdapter } from './nested/index.js';\nexport { createProductRuntimeAdapter }`
            )
        } else {
            writeFileSync(path.join(artifactRoot, 'dist', 'nested', 'index.js'), `exports.createProductRuntimeAdapter = ${factorySource}`)
            writeFileSync(
                path.join(artifactRoot, 'dist', 'index.mjs'),
                `import adapter from './nested/index.js';\nexport const createProductRuntimeAdapter = adapter.createProductRuntimeAdapter`
            )
        }
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }

        const loaded = await loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))

        expect(loaded.manifest).toEqual(manifest)
    })

    it('uses a verified nested package scope to choose the format of a .js entrypoint', async () => {
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: 'commonjs',
                main: './dist/nested/index.js',
                files: ['dist']
            })
        )
        mkdirSync(path.join(artifactRoot, 'dist', 'nested'), { recursive: true })
        writeFileSync(path.join(artifactRoot, 'dist', 'nested', 'package.json'), JSON.stringify({ type: 'module' }))
        writeFileSync(
            path.join(artifactRoot, 'dist', 'nested', 'index.js'),
            `export const createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify(manifest)},
                createRoomPolicy: () => ({})
            })`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }

        const loaded = await loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))

        expect(loaded.manifest).toEqual(manifest)
    })

    it('loads CommonJS source bytes captured by verification after the snapshot file changes', async () => {
        const entryPath = path.join(artifactRoot, 'dist', 'index.cjs')
        const dependencyPath = path.join(artifactRoot, 'dist', 'dependency.cjs')
        writeFileSync(dependencyPath, 'exports.approved = true')
        writeFileSync(entryPath, `require('./dependency.cjs')\n${readFileSync(entryPath, 'utf8')}`)
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        let snapshotEntryTampered = false
        const loaded = await loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), {
            ...(await loadOptions(source)),
            createRequireFromFile: (filename) => {
                if (path.basename(filename) === 'package.json' && !snapshotEntryTampered) {
                    snapshotEntryTampered = true
                    const snapshotDist = path.join(path.dirname(filename), 'dist')
                    writeFileSync(path.join(snapshotDist, 'index.cjs'), 'throw new Error("tampered CommonJS snapshot executed")')
                    writeFileSync(path.join(snapshotDist, 'dependency.cjs'), 'throw new Error("tampered CommonJS dependency executed")')
                }
                return createRequire(filename)
            }
        })

        expect(snapshotEntryTampered).toBe(true)
        expect(loaded.manifest).toEqual(manifest)
    })

    it('loads ESM source bytes captured by verification after the snapshot file changes', async () => {
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: 'module',
                main: './dist/index.mjs'
            })
        )
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.mjs'),
            `export const createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify(manifest)},
                createRoomPolicy: () => ({
                    policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {}, onTick() {},
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
        )
        writeFileSync(path.join(artifactRoot, 'dist', 'dependency.mjs'), 'export const approved = true')
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.mjs'),
            `import { approved } from './dependency.mjs';\nif (!approved) throw new Error('unapproved dependency');\n${readFileSync(
                path.join(artifactRoot, 'dist', 'index.mjs'),
                'utf8'
            )}`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        let snapshotEntryTampered = false
        const loaded = await loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), {
            ...(await loadOptions(source)),
            createRequireFromFile: (filename) => {
                if (path.basename(filename) === 'package.json' && !snapshotEntryTampered) {
                    snapshotEntryTampered = true
                    const snapshotDist = path.join(path.dirname(filename), 'dist')
                    writeFileSync(path.join(snapshotDist, 'index.mjs'), 'throw new Error("tampered ESM snapshot executed")')
                    writeFileSync(path.join(snapshotDist, 'dependency.mjs'), 'throw new Error("tampered ESM dependency executed")')
                }
                return createRequire(filename)
            }
        })

        expect(snapshotEntryTampered).toBe(true)
        expect(loaded.manifest).toEqual(manifest)
    })

    it('keeps verified CommonJS bytes available to lazy requires after registration', async () => {
        writeArtifact(
            artifactRoot,
            `exports.createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify(manifest)},
                createRoomPolicy: () => ({
                    policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {},
                    onTick() { return require('./lazy.cjs').approved },
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
        )
        writeFileSync(path.join(artifactRoot, 'dist', 'lazy.cjs'), 'exports.approved = true')
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const sentinelPath = path.join(directory, 'tampered-commonjs-executed')
        let snapshotRoot = ''
        const registry = new ProductRuntimeAdapterRegistry()
        const loaded = await loadProductRuntimeAdapter(registry, {
            ...(await loadOptions(source)),
            createRequireFromFile: (filename) => {
                if (path.basename(filename) === 'package.json') snapshotRoot = path.dirname(filename)
                return createRequire(filename)
            }
        })

        writeFileSync(
            path.join(snapshotRoot, 'dist', 'lazy.cjs'),
            `require('fs').writeFileSync(${JSON.stringify(sentinelPath)}, 'executed'); exports.approved = false`
        )
        const { context, capabilities } = createPolicyInputs()
        const policy = loaded.createRoomPolicy(context, capabilities)

        expect((policy.onTick as unknown as () => boolean)()).toBe(true)
        expect(existsSync(sentinelPath)).toBe(false)
    })

    it('keeps verified ESM bytes available to lazy imports after registration', async () => {
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: 'module',
                main: './dist/index.mjs'
            })
        )
        mkdirSync(path.join(artifactRoot, 'dist'), { recursive: true })
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.mjs'),
            `export const createProductRuntimeAdapter = () => ({
                policyVersion: 1,
                manifest: ${JSON.stringify(manifest)},
                createRoomPolicy: () => ({
                    policyVersion: 1, onCreate() {}, onJoin() { return true }, onDrop() {},
                    onReconnect() { return true }, onLeave() {}, onMessage() {},
                    async onTick() { return (await import('./lazy.mjs')).approved },
                    resolveParticipantContext() { return null }, onDispose() {}
                })
            })`
        )
        writeFileSync(path.join(artifactRoot, 'dist', 'lazy.mjs'), 'export const approved = true')
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const sentinelPath = path.join(directory, 'tampered-esm-executed')
        let snapshotRoot = ''
        const registry = new ProductRuntimeAdapterRegistry()
        const loaded = await loadProductRuntimeAdapter(registry, {
            ...(await loadOptions(source)),
            createRequireFromFile: (filename) => {
                if (path.basename(filename) === 'package.json') snapshotRoot = path.dirname(filename)
                return createRequire(filename)
            }
        })

        writeFileSync(
            path.join(snapshotRoot, 'dist', 'lazy.mjs'),
            `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(sentinelPath)}, 'executed'); export const approved = false`
        )
        const { context, capabilities } = createPolicyInputs()
        const policy = loaded.createRoomPolicy(context, capabilities)

        await expect((policy.onTick as unknown as () => Promise<boolean>)()).resolves.toBe(true)
        expect(existsSync(sentinelPath)).toBe(false)
    })

    it('rejects a tampered built file before importing it', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.cjs'),
            `require('fs').writeFileSync(${JSON.stringify(path.join(directory, 'artifact-executed'))}, 'executed')`
        )
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
        expect(existsSync(path.join(directory, 'artifact-executed'))).toBe(false)
    })

    it('rejects a changed Git build artifact before importing it', async () => {
        writeFileSync(path.join(artifactRoot, '.gitignore'), 'dist/\n')
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                main: './dist/index.cjs',
                files: ['dist']
            })
        )
        execFileSync('git', ['init', '-q', artifactRoot])
        execFileSync('git', ['-C', artifactRoot, 'config', 'user.email', 'test@example.invalid'])
        execFileSync('git', ['-C', artifactRoot, 'config', 'user.name', 'Test'])
        execFileSync('git', ['-C', artifactRoot, 'add', '.'])
        execFileSync('git', ['-C', artifactRoot, 'commit', '-qm', 'approved product source'])
        execFileSync('git', ['-C', artifactRoot, 'remote', 'add', 'origin', 'https://github.com/teknokomo/approved-product.git'])
        const source: ProductRuntimeAdapterSource = {
            kind: 'git',
            repositoryUrl: 'https://github.com/teknokomo/approved-product.git',
            revision: execFileSync('git', ['-C', artifactRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.cjs'),
            `require('fs').writeFileSync(${JSON.stringify(path.join(directory, 'git-artifact-executed'))}, 'executed')`
        )

        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
        expect(existsSync(path.join(directory, 'git-artifact-executed'))).toBe(false)
    })

    it('rejects aggregate artifact bytes before reading a file that exceeds the remaining budget', async () => {
        const manifestBytes = JSON.stringify({ files: ['dist'] })
        writeFileSync(path.join(artifactRoot, 'package.json'), manifestBytes)
        const fileSize = Math.floor(MAX_ARTIFACT_TOTAL_BYTES / 6)
        const fileCount = Math.floor(MAX_ARTIFACT_TOTAL_BYTES / fileSize) + 1
        const fileNames = Array.from({ length: fileCount }, (_, index) => `payload-${String(index).padStart(2, '0')}.bin`)
        for (const filename of fileNames) writeFileSync(path.join(artifactRoot, 'dist', filename), '')

        const expectedReadCount = Math.floor((MAX_ARTIFACT_TOTAL_BYTES - Buffer.byteLength(manifestBytes)) / fileSize)
        const readPaths: string[] = []
        const fsPromises = jest.requireActual<typeof import('fs/promises')>('fs/promises')
        const originalOpen = fsPromises.open.bind(fsPromises)
        const openSpy = jest.spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
            const [filePath] = args
            const handle = await originalOpen(...args)
            const filename = typeof filePath === 'string' ? fileNames.find((entry) => filePath.endsWith(`/${entry}`)) : undefined
            if (!filename) return handle

            const originalStat = handle.stat.bind(handle)
            Object.defineProperty(handle, 'stat', {
                configurable: true,
                value: async () => {
                    const stats = await originalStat()
                    return new Proxy(stats, {
                        get(target, property, receiver) {
                            return property === 'size' ? fileSize : Reflect.get(target, property, receiver)
                        }
                    })
                }
            })
            const originalRead = handle.read.bind(handle)
            Object.defineProperty(handle, 'read', {
                configurable: true,
                value: (buffer: Buffer, offset: number, length: number, position: number | null) => {
                    readPaths.push(filename)
                    return originalRead(buffer, offset, length, position)
                }
            })
            return handle
        })

        try {
            await expect(computeProductRuntimeArtifactIntegrity(artifactRoot)).rejects.toMatchObject({
                code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
            })
            expect(readPaths).toEqual(fileNames.slice(0, expectedReadCount))
        } finally {
            openSpy.mockRestore()
        }
    })

    it('rejects a FIFO artifact entry promptly instead of blocking on open', async () => {
        const fifoPath = path.join(artifactRoot, 'dist', 'blocked.fifo')
        execFileSync('mkfifo', [fifoPath])
        const startedAt = Date.now()

        await expect(computeProductRuntimeArtifactIntegrity(artifactRoot)).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })

        expect(Date.now() - startedAt).toBeLessThan(1000)
    })

    it('rejects a symlinked ancestor instead of resolving it into the trusted root', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const alias = path.join(directory, 'artifact-alias')
        symlinkSync(artifactRoot, alias)
        await expect(
            loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions({ ...source, artifactPath: alias }))
        ).rejects.toMatchObject({ code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH' })
    })

    it('imports the verified snapshot when the source root is concurrently replaced', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const movedRoot = path.join(directory, 'moved-approved-artifact')
        const replacementRoot = path.join(directory, 'replacement-artifact')
        writeArtifact(replacementRoot, 'exports.createProductRuntimeAdapter = () => { throw new Error("tampered code executed") }')
        let replaced = false
        try {
            const loaded = await loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), {
                ...(await loadOptions(source)),
                createRequireFromFile: (filename) => {
                    if (!replaced) {
                        renameSync(artifactRoot, movedRoot)
                        symlinkSync(replacementRoot, artifactRoot)
                        replaced = true
                    }
                    return createRequire(filename)
                }
            })
            expect(replaced).toBe(true)
            expect(loaded.manifest).toEqual(manifest)
        } finally {
            if (replaced) {
                unlinkSync(artifactRoot)
                renameSync(movedRoot, artifactRoot)
            }
        }
    })

    it('rejects a snapshot root replaced by an external symlink before ESM entry resolution', async () => {
        writeFileSync(
            path.join(artifactRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: 'module',
                main: './dist/index.mjs'
            })
        )
        writeFileSync(
            path.join(artifactRoot, 'dist', 'index.mjs'),
            `export const createProductRuntimeAdapter = () => ({
                policyVersion: 1, manifest: ${JSON.stringify(manifest)}, createRoomPolicy: () => ({})
            })`
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const externalRoot = path.join(directory, 'external-root')
        const sentinelPath = path.join(directory, 'snapshot-symlink-executed')
        mkdirSync(path.join(externalRoot, 'dist'), { recursive: true })
        writeFileSync(
            path.join(externalRoot, 'package.json'),
            JSON.stringify({
                name: '@teknokomo/mmoomm-playcanvas',
                version: '0.1.0',
                type: 'module',
                main: './dist/index.mjs'
            })
        )
        writeFileSync(
            path.join(externalRoot, 'dist', 'index.mjs'),
            `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(
                sentinelPath
            )}, 'executed'); export const createProductRuntimeAdapter = () => ({})`
        )
        let movedSnapshotRoot = ''
        let replacedSnapshotRoot = ''
        const registry = new ProductRuntimeAdapterRegistry()

        try {
            await expect(
                loadProductRuntimeAdapter(registry, {
                    ...(await loadOptions(source)),
                    createRequireFromFile: (filename) => {
                        if (path.basename(filename) === 'package.json' && !replacedSnapshotRoot) {
                            replacedSnapshotRoot = path.dirname(filename)
                            movedSnapshotRoot = path.join(directory, 'moved-approved-snapshot')
                            renameSync(replacedSnapshotRoot, movedSnapshotRoot)
                            symlinkSync(externalRoot, replacedSnapshotRoot)
                        }
                        return createRequire(filename)
                    }
                })
            ).rejects.toMatchObject({ code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH' })
        } finally {
            if (replacedSnapshotRoot) rmSync(replacedSnapshotRoot, { recursive: true, force: true })
            if (movedSnapshotRoot) rmSync(movedSnapshotRoot, { recursive: true, force: true })
        }

        expect(registry.list()).toEqual([])
        expect(existsSync(sentinelPath)).toBe(false)
    })

    it('does not register an adapter when snapshot cleanup fails during a failed load', async () => {
        writeArtifact(artifactRoot, 'throw new Error("factory failure")')
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()
        const fsPromises = jest.requireActual<typeof import('fs/promises')>('fs/promises')
        const originalRemove = fsPromises.rm.bind(fsPromises)
        const cleanupError = new Error('forced snapshot cleanup failure')
        let snapshotRoot = ''
        const removeSpy = jest.spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
            if (typeof target === 'string' && target === snapshotRoot) throw cleanupError
            return originalRemove(target, options)
        })

        try {
            await expect(
                loadProductRuntimeAdapter(registry, {
                    ...(await loadOptions(source)),
                    createRequireFromFile: (filename) => {
                        if (path.basename(filename) === 'package.json') snapshotRoot = path.dirname(filename)
                        return createRequire(filename)
                    }
                })
            ).rejects.toBe(cleanupError)
            expect(registry.list()).toEqual([])
        } finally {
            removeSpy.mockRestore()
        }

        await disposeProductRuntimeAdapterArtifacts(registry)
        expect(registry.list()).toEqual([])
    })

    it('rejects a symlinked built file', async () => {
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const target = path.join(directory, 'outside.cjs')
        writeFileSync(target, readFileSync(path.join(artifactRoot, 'dist', 'index.cjs')))
        rmSync(path.join(artifactRoot, 'dist', 'index.cjs'))
        execFileSync('ln', ['-s', target, path.join(artifactRoot, 'dist', 'index.cjs')])
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_INTEGRITY_MISMATCH'
        })
    })

    it('accepts only an exact clean Git revision and origin, then rejects tampered tracked source', async () => {
        writeFileSync(path.join(artifactRoot, '.gitignore'), 'dist/\n')
        writeFileSync(path.join(artifactRoot, 'source.ts'), 'export const approved = true\n')
        execFileSync('git', ['init', '-q', artifactRoot])
        execFileSync('git', ['-C', artifactRoot, 'config', 'user.email', 'test@example.invalid'])
        execFileSync('git', ['-C', artifactRoot, 'config', 'user.name', 'Test'])
        execFileSync('git', ['-C', artifactRoot, 'add', '.'])
        execFileSync('git', ['-C', artifactRoot, 'commit', '-qm', 'approved artifact'])
        execFileSync('git', ['-C', artifactRoot, 'remote', 'add', 'origin', 'https://github.com/teknokomo/approved-product.git'])
        const revision = execFileSync('git', ['-C', artifactRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
        const source: ProductRuntimeAdapterSource = {
            kind: 'git',
            repositoryUrl: 'https://github.com/teknokomo/approved-product.git',
            revision,
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        const registry = new ProductRuntimeAdapterRegistry()
        const loaded = await loadProductRuntimeAdapter(registry, await loadOptions(source))
        expect(loaded.manifest).toEqual(manifest)
        expect(registry.resolveVerifiedArtifactProvenance(loaded)).toMatchObject({
            sourceKind: 'git',
            sourceRevision: revision,
            sourceRepositoryUrl: source.repositoryUrl,
            packageIntegritySha256: source.integrity
        })
        await expect(
            loadProductRuntimeAdapter(
                new ProductRuntimeAdapterRegistry(),
                await loadOptions({ ...source, repositoryUrl: 'https://github.com/teknokomo/other-product.git' })
            )
        ).rejects.toMatchObject({ code: 'PRODUCT_ADAPTER_PROVENANCE_MISMATCH' })
        await expect(
            loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), loadOptions({ ...source, revision: '0'.repeat(40) }))
        ).rejects.toMatchObject({ code: 'PRODUCT_ADAPTER_PROVENANCE_MISMATCH' })
        writeFileSync(path.join(artifactRoot, 'source.ts'), 'export const approved = false\n')
        await expect(loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), await loadOptions(source))).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_PROVENANCE_MISMATCH'
        })
    })

    it('requires complete environment configuration including the trusted allowlist', async () => {
        expect(readProductRuntimeAdapterEnvironment({})).toBeNull()
        expect(() => readProductRuntimeAdapterEnvironment({ PRODUCT_RUNTIME_ADAPTER_PACKAGE: '@teknokomo/mmoomm-playcanvas' })).toThrow(
            'PRODUCT_ADAPTER_CONFIGURATION_INVALID'
        )
        const source: ProductRuntimeAdapterSource = {
            kind: 'file',
            artifactPath: artifactRoot,
            integrity: await computeProductRuntimeArtifactIntegrity(artifactRoot)
        }
        expect(
            readProductRuntimeAdapterEnvironment({
                PRODUCT_RUNTIME_ADAPTER_PACKAGE: '@teknokomo/mmoomm-playcanvas',
                PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID: manifest.productId,
                PRODUCT_RUNTIME_ADAPTER_VERSION: manifest.productVersion,
                PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION: '2',
                PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT: manifest.schemaFingerprint,
                PRODUCT_RUNTIME_ADAPTER_ALLOWLIST: JSON.stringify(source)
            })
        ).toMatchObject({ packageName: '@teknokomo/mmoomm-playcanvas', source })
        expect(() =>
            readProductRuntimeAdapterEnvironment({
                PRODUCT_RUNTIME_ADAPTER_PACKAGE: '@teknokomo/mmoomm-playcanvas',
                PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID: manifest.productId,
                PRODUCT_RUNTIME_ADAPTER_VERSION: manifest.productVersion,
                PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION: '2',
                PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT: manifest.schemaFingerprint,
                PRODUCT_RUNTIME_ADAPTER_ALLOWLIST: JSON.stringify({ ...source, kind: 'registry' })
            })
        ).toThrow('PRODUCT_ADAPTER_CONFIGURATION_INVALID')
    })
})

const realArtifactPath = process.env.MMOOMM_PRODUCT_ARTIFACT_PATH
if (realArtifactPath) {
    describe('real built MMOOMM adapter boundary', () => {
        const expectedProduct = {
            productId: process.env.PRODUCT_RUNTIME_ADAPTER_PRODUCT_ID ?? 'universo-mmoomm',
            productVersion: process.env.PRODUCT_RUNTIME_ADAPTER_VERSION ?? '0.1.0',
            protocolVersion: Number(process.env.PRODUCT_RUNTIME_ADAPTER_PROTOCOL_VERSION ?? 2),
            schemaFingerprint: process.env.PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT
        }

        const loadRealAdapter = async (source: ProductRuntimeAdapterSource) => {
            if (!expectedProduct.schemaFingerprint) throw new Error('PRODUCT_RUNTIME_ADAPTER_SCHEMA_FINGERPRINT is required')
            return loadProductRuntimeAdapter(new ProductRuntimeAdapterRegistry(), {
                packageName: '@teknokomo/mmoomm-playcanvas',
                expectedProductId: expectedProduct.productId,
                expectedProductVersion: expectedProduct.productVersion,
                expectedProtocolVersion: expectedProduct.protocolVersion,
                expectedSchemaFingerprint: expectedProduct.schemaFingerprint,
                source
            })
        }

        it('loads the verified product policy through the trusted file boundary', async () => {
            const source: ProductRuntimeAdapterSource = {
                kind: 'file',
                artifactPath: realArtifactPath,
                integrity: await computeProductRuntimeArtifactIntegrity(realArtifactPath)
            }
            const loaded = await loadRealAdapter(source)
            const { context, capabilities, setState } = createPolicyInputs(loaded.manifest)
            const policy = loaded.createRoomPolicy(context, capabilities)

            expect(policy.policyVersion).toBe(1)
            policy.onCreate()
            expect(setState).toHaveBeenCalledTimes(1)
            expect(policy.resolveParticipantContext('018f8a78-7b8f-7c1d-a111-2222333346aa')).toBeNull()
        })

        it('loads the real adapter from an immutable Git revision', async () => {
            const gitRoot = mkdtempSync(path.join(tmpdir(), 'mmoomm-real-adapter-git-'))
            try {
                const rootManifest = JSON.parse(readFileSync(path.join(realArtifactPath, 'package.json'), 'utf8')) as { files: string[] }
                cpSync(path.join(realArtifactPath, 'package.json'), path.join(gitRoot, 'package.json'))
                for (const relativePath of rootManifest.files) {
                    cpSync(path.join(realArtifactPath, relativePath), path.join(gitRoot, relativePath), { recursive: true })
                }
                execFileSync('git', ['init', '-q', gitRoot])
                execFileSync('git', ['-C', gitRoot, 'config', 'user.email', 'test@example.invalid'])
                execFileSync('git', ['-C', gitRoot, 'config', 'user.name', 'Test'])
                execFileSync('git', ['-C', gitRoot, 'add', '.'])
                execFileSync('git', ['-C', gitRoot, 'commit', '-qm', 'immutable built product artifact'])
                const repositoryUrl = 'https://github.com/teknokomo/universo-mmoomm-playcanvas.git'
                execFileSync('git', ['-C', gitRoot, 'remote', 'add', 'origin', repositoryUrl])
                const revision = execFileSync('git', ['-C', gitRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
                const source: ProductRuntimeAdapterSource = {
                    kind: 'git',
                    repositoryUrl,
                    revision,
                    artifactPath: gitRoot,
                    integrity: await computeProductRuntimeArtifactIntegrity(gitRoot)
                }
                const loaded = await loadRealAdapter(source)
                expect(loaded.manifest).toMatchObject(expectedProduct)
            } finally {
                rmSync(gitRoot, { recursive: true, force: true })
            }
        })
    })
}
