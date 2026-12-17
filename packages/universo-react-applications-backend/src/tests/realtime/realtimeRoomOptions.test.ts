import type { Request } from 'express'
import { playcanvasCanvasWidgetConfigSchema } from '@universo-react/types'
import { computePlayCanvasRuntimeManifestChecksum } from '../../shared/playCanvasRuntimeManifest'
import { RuntimeModulesService } from '../../services/runtimeModulesService'
import { createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import { ensureMmoommStarterShip } from '../../services/runtimeMmoommStarterShip'
import { createMockDbExecutor } from '../utils/dbMocks'
import { ProductRuntimeAdapterRegistry, type PlayCanvasRuntimeSceneConfig } from '../../realtime/productRuntimeAdapterRegistry'
import { hashRoomConfig } from '../../realtime/realtimeRoomConfig'
import { authorizeAndBuildRoomOptions, loadRoomOptionsFromApplicationSchema } from '../../realtime/realtimeRoomOptions'

jest.mock('../../persistence/runtimeMmoommDomainStore', () => ({
    createMmoommDomainStore: jest.fn(),
    MmoommDomainStoreError: class MmoommDomainStoreError extends Error {}
}))

jest.mock('../../services/runtimeMmoommStarterShip', () => ({
    ensureMmoommStarterShip: jest.fn()
}))

const applicationId = '018f8a78-7b8f-7c1d-a111-2222333346aa'
const schemaName = 'app_018f8a787b8f7c1da1112222333346aa'
const widgetId = '018f8a78-7b8f-7c1d-a111-2222333346ab'
const userId = '550e8400-e29b-41d4-a716-446655440000'
const workspaceId = '018f8a78-7b8f-7c1d-a111-2222333346ad'
const starterShipId = '018f8a78-7b8f-7c1d-a111-2222333346b2'
const starterWorldId = '018f8a78-7b8f-7c1d-a111-2222333346b3'
const alternateWorldId = '018f8a78-7b8f-7c1d-a111-2222333346b4'
const publicationId = '018f8a78-7b8f-7c1d-a111-2222333346af'
const projectId = '018f8a78-7b8f-7c1d-8111-2222333347c0'
const sceneId = '018f8a78-7b8f-7c1d-8111-2222333347c1'
const productId = 'universo-mmoomm'
const productVersion = '0.1.0'
const protocolVersion = 2
const schemaFingerprint = 'product-schema-v2'
const artifactHash = 'a'.repeat(64)

const scene = {
    controlledObjectId: 'product-owned-actor-reference',
    cruiseSpeed: 'configured-by-product',
    objects: [
        {
            id: 'product-owned-object',
            position: { x: 1, y: 2, z: 3 },
            scale: { x: 4, y: 5, z: 6 },
            guard: 'product-owned-flag'
        }
    ],
    gameplaySettings: { movementModel: 'product-defined', tuning: ['opaque', 3] }
} as unknown as PlayCanvasRuntimeSceneConfig

const productConfiguration = {
    scene,
    gameplaySettings: { movementModel: 'product-defined', revision: 3 }
}

const createAdapterRegistry = (): ProductRuntimeAdapterRegistry => {
    const registry = new ProductRuntimeAdapterRegistry()
    registry.register({
        policyVersion: 1,
        manifest: { productId, productVersion, protocolVersion, schemaFingerprint, artifactHash },
        createRoomPolicy: () => ({} as never),
        normalizePlayCanvasRuntimeManifestMetadata: (metadata) => {
            if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
            const candidate = metadata as Record<string, unknown>
            return candidate.productId === productId && candidate.productConfiguration
                ? (candidate.productConfiguration as Record<string, unknown>)
                : undefined
        },
        resolveRuntimeSceneConfig: (metadata) => {
            const candidate = metadata as { productConfiguration?: { scene?: PlayCanvasRuntimeSceneConfig } } | null
            return candidate?.productConfiguration?.scene
        }
    })
    return registry
}

const createRoomOptionsFixture = async (
    params: {
        accessMode?: 'member' | 'public'
        objectCollectionId?: string
        publicationId?: string | null
        serverProductVersion?: string
        resolvedWorldId?: string
        clientRoomPartitionId?: string
    } = {}
) => {
    const accessMode = params.accessMode ?? 'member'
    const publication = params.publicationId ?? null
    const manifest = {
        schemaVersion: '1' as const,
        projectId,
        sceneId,
        checksum: '',
        assets: [],
        scripts: [],
        metadata: { productId, productConfiguration }
    }
    manifest.checksum = computePlayCanvasRuntimeManifestChecksum(manifest)
    const checksum = manifest.checksum
    const widgetConfig = {
        moduleCodename: 'mmoomm-flight-widget',
        serverModuleCodename: 'fixed-tick-flight-runtime',
        attachedToKind: 'metahub',
        runtimeManifest: { source: 'publishedManifest', projectId, sceneId, checksum },
        scene: {
            controlledObjectId: 'widget-config-fallback',
            objects: [
                {
                    id: 'widget-config-fallback',
                    position: { x: 0, y: 0, z: 0 },
                    scale: { x: 1, y: 1, z: 1 }
                }
            ]
        }
    }
    const serverRoomOptions = {
        product: { productId, productVersion: params.serverProductVersion ?? productVersion },
        occupiedSpheres: [{ id: 'obstacle-a', center: { x: 2, y: 3, z: 4 }, radius: 5 }],
        gameplaySettings: { customValue: ['opaque', 2] }
    }
    const { executor, txExecutor } = createMockDbExecutor()
    const { query } = executor
    const resolvedWorldId = params.resolvedWorldId ?? starterWorldId
    const domainStore = { findById: jest.fn(async (_codename: string, id: string) => ({ id, version: 1, fields: {} })) }
    ;(createMmoommDomainStore as jest.Mock).mockReset().mockReturnValue(domainStore)
    ;(ensureMmoommStarterShip as jest.Mock).mockReset().mockResolvedValue({
        id: starterShipId,
        version: 1,
        fields: { OwnerUserId: userId, WorldId: resolvedWorldId }
    })
    executor.query
        .mockResolvedValueOnce([{ id: applicationId, schemaName, workspacesEnabled: false, settings: { runtimePolicy: 'verified' } }])
        .mockResolvedValueOnce([{ widgetId, config: widgetConfig }])
        .mockResolvedValueOnce([
            {
                source_project_id: projectId,
                source_scene_id: sceneId,
                manifest_checksum: checksum,
                runtime_manifest: manifest
            }
        ])

    const widgetModule = {
        id: '018f8a78-7b8f-7c1d-a111-2222333346b0',
        codename: 'mmoomm-flight-widget',
        moduleRole: 'widget',
        attachedToKind: 'metahub',
        clientBundle: 'module.exports = class RuntimeWidget {}',
        serverBundle: null,
        checksum: 'widget-checksum',
        manifest: { methods: [{ name: 'mount', target: 'client', eventName: null }] }
    }
    const serverModule = {
        id: '018f8a78-7b8f-7c1d-a111-2222333346b1',
        codename: 'fixed-tick-flight-runtime',
        moduleRole: 'module',
        attachedToKind: 'metahub',
        clientBundle: null,
        serverBundle: 'module.exports = class RuntimeModule {}',
        checksum: 'server-module-checksum',
        manifest: { methods: [{ name: 'createRealtimeRoomOptions', target: 'server', eventName: null }] }
    }
    const getActiveModuleByCodename = jest.spyOn(RuntimeModulesService.prototype, 'getActiveModuleByCodename')
    getActiveModuleByCodename.mockImplementation(async ({ moduleRole }) => (moduleRole === 'widget' ? widgetModule : serverModule) as never)
    const serverModuleCall = jest.spyOn(RuntimeModulesService.prototype, 'callInternalServerMethod').mockResolvedValue(serverRoomOptions)

    const loadOptions = {
        applicationId,
        accessMode,
        moduleCodename: 'mmoomm-flight-widget',
        objectCollectionId: params.objectCollectionId ?? 'world-alpha',
        widgetId,
        workspaceId,
        publicationId: publication,
        currentUserId: accessMode === 'member' ? userId : null,
        permissions:
            accessMode === 'member'
                ? {
                      manageMembers: false,
                      manageApplication: false,
                      createContent: true,
                      editContent: true,
                      deleteContent: false,
                      readReports: true
                  }
                : null,
        productAdapterRegistry: createAdapterRegistry()
    }
    if (params.clientRoomPartitionId) Object.assign(loadOptions, { roomPartitionId: params.clientRoomPartitionId })
    const options = loadRoomOptionsFromApplicationSchema(executor, loadOptions)

    return {
        options,
        query,
        executor,
        txExecutor,
        domainStore,
        resolvedWorldId,
        widgetConfig,
        serverRoomOptions,
        serverModuleCall,
        checksum
    }
}

describe('loadRoomOptionsFromApplicationSchema', () => {
    afterEach(() => {
        jest.restoreAllMocks()
    })

    it('preserves product-owned options and binds the adapter artifact hash into room identity', async () => {
        const fixture = await createRoomOptionsFixture()
        const options = await fixture.options

        expect(options).toMatchObject({
            accessMode: 'member',
            applicationId,
            roomPartitionId: starterWorldId,
            publicationId: null,
            workspaceId,
            objectCollectionId: 'world-alpha',
            currentUserId: userId,
            productId,
            productVersion,
            protocolVersion,
            schemaFingerprint,
            roomConfigHash: expect.stringMatching(/^[a-f0-9]{16}$/),
            runtimeModuleChecksum: 'server-module-checksum',
            authIssuedAt: 0,
            authNonce: null,
            serverAuthSignature: null
        })
        expect(options.scene).toBe(scene)
        expect(options.productConfiguration).toEqual({
            manifestMetadata: productConfiguration,
            serverRoomOptions: fixture.serverRoomOptions
        })
        expect(options).not.toHaveProperty('initialPosition')
        expect(options).not.toHaveProperty('targetObjects')
        expect(options).not.toHaveProperty('guardBoxes')

        const expectedProductIdentity = {
            productId,
            productVersion,
            protocolVersion,
            schemaFingerprint,
            artifactHash
        }
        expect(options.roomConfigHash).toBe(
            hashRoomConfig({
                applicationSettings: { runtimePolicy: 'verified' },
                widgetConfig: playcanvasCanvasWidgetConfigSchema.parse(fixture.widgetConfig),
                publicationId: null,
                serverRoomOptions: {
                    product: fixture.serverRoomOptions.product,
                    gameplaySettings: fixture.serverRoomOptions.gameplaySettings
                },
                productIdentity: expectedProductIdentity
            })
        )
        expect(fixture.serverModuleCall).toHaveBeenCalledWith(
            expect.objectContaining({
                currentWorkspaceId: workspaceId,
                currentUserId: userId,
                permissions: expect.objectContaining({ createContent: true, editContent: true, readReports: true }),
                args: [expect.objectContaining({ scene })]
            })
        )
        expect(fixture.executor.transaction).toHaveBeenCalledTimes(1)
        expect(createMmoommDomainStore).toHaveBeenCalledWith({
            executor: fixture.txExecutor,
            schemaName,
            workspaceId,
            workspacesEnabled: false,
            actorId: userId
        })
        expect(ensureMmoommStarterShip).toHaveBeenCalledWith(fixture.domainStore, {
            applicationId,
            actorId: userId,
            workspaceId
        })
        expect(fixture.domainStore.findById).toHaveBeenCalledWith('GameWorld', starterWorldId, false)
    })

    it('includes the persisted starter ship world in the opaque scope identity', async () => {
        const first = await createRoomOptionsFixture()
        const firstOptions = await first.options
        const second = await createRoomOptionsFixture({ resolvedWorldId: alternateWorldId })
        const secondOptions = await second.options

        expect(firstOptions.roomPartitionId).toBe(starterWorldId)
        expect(secondOptions.roomPartitionId).toBe(alternateWorldId)
        expect(secondOptions.scopeId).not.toBe(firstOptions.scopeId)
    })

    it('ignores a request-supplied partition and uses the starter ship persisted world', async () => {
        const fixture = await createRoomOptionsFixture({ clientRoomPartitionId: alternateWorldId })
        const options = await fixture.options

        expect(options.roomPartitionId).toBe(starterWorldId)
        expect(options.scopeId).not.toContain(alternateWorldId)
        expect(ensureMmoommStarterShip).toHaveBeenCalledTimes(1)
    })

    it('fails matchmaking closed when starter ship bootstrap cannot produce a persisted world', async () => {
        const fixture = await createRoomOptionsFixture()
        const failure = Object.assign(new Error('MMOOMM default world is unavailable'), { statusCode: 409 })
        ;(ensureMmoommStarterShip as jest.Mock).mockRejectedValueOnce(failure)

        await expect(fixture.options).rejects.toBe(failure)
    })

    it('binds public room options to the exact active publication', async () => {
        const fixture = await createRoomOptionsFixture({ accessMode: 'public', publicationId })
        const options = await fixture.options
        const manifestQuery = fixture.query.mock.calls[2]

        expect(options).toMatchObject({
            accessMode: 'public',
            applicationId,
            publicationId,
            workspaceId,
            productId,
            runtimeModuleId: null,
            runtimeModuleChecksum: null,
            productConfiguration: { serverRoomOptions: {} }
        })
        expect(fixture.serverModuleCall).not.toHaveBeenCalled()
        expect(String(manifestQuery?.[0])).toContain('_app_published = true')
        expect(String(manifestQuery?.[0])).toContain('publication_id IS NOT DISTINCT FROM $4')
        expect(manifestQuery?.[1]).toEqual([projectId, sceneId, fixture.checksum, publicationId])
    })

    it('keeps anonymous matchmaking on one bounded room partition', async () => {
        const first = await createRoomOptionsFixture({ accessMode: 'public', publicationId, objectCollectionId: 'world-alpha' })
        const firstOptions = await first.options
        const second = await createRoomOptionsFixture({
            accessMode: 'public',
            publicationId,
            objectCollectionId: 'attacker-chosen-partition'
        })
        const secondOptions = await second.options

        expect(firstOptions.objectCollectionId).toBeNull()
        expect(secondOptions.objectCollectionId).toBeNull()
        expect(secondOptions.scopeId).toBe(firstOptions.scopeId)
    })

    it('rejects a product version that is not registered', async () => {
        const fixture = await createRoomOptionsFixture({ serverProductVersion: '0.2.0' })

        await expect(fixture.options).rejects.toMatchObject({ code: 'PRODUCT_ADAPTER_VERSION_MISMATCH' })
    })
})

describe('authorizeAndBuildRoomOptions', () => {
    it('rejects Origin-less public matchmaking even with a syntactically valid bearer token', async () => {
        await expect(
            authorizeAndBuildRoomOptions('unverified-bearer-token', { applicationId, accessMode: 'public' }, { headers: {} } as Request)
        ).rejects.toMatchObject({ statusCode: 403 })
    })
})
