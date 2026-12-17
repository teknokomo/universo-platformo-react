jest.mock('@universo-react/colyseus-server', () => ({
    __esModule: true,
    Room: class {
        state: unknown
        metadata: unknown
        clients: unknown[] = []
        maxMessagesPerSecond = Number.POSITIVE_INFINITY
        private messageHandler: ((client: unknown, messageType: string | number, payload: unknown) => void) | null = null
        private simulationHandler: ((deltaMs: number) => void) | null = null

        setPatchRate = jest.fn()
        setMetadata = jest.fn((metadata: unknown) => {
            this.metadata = metadata
        })
        setState = jest.fn((state: unknown) => {
            this.state = state
        })
        onMessage = jest.fn((_type: '*', handler: (client: unknown, messageType: string | number, payload: unknown) => void) => {
            this.messageHandler = handler
        })
        setSimulationInterval = jest.fn((handler: (deltaMs: number) => void) => {
            this.simulationHandler = handler
        })
        allowReconnection = jest.fn(async (client: unknown) => client)
        broadcast = jest.fn()

        __emitMessage(client: unknown, messageType: string | number, payload: unknown): void {
            this.messageHandler?.(client, messageType, payload)
        }

        __tick(deltaMs: number): void {
            this.simulationHandler?.(deltaMs)
        }
    }
}))

import { randomUUID } from 'crypto'
import type { PlayCanvasRuntimeRoomCapabilities, PlayCanvasRuntimeRoomPolicy } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { __applicationsRealtimeRuntimeTestUtils } from '../../realtime/applicationsRealtimeRuntime'
import {
    ACCESS_DENIED_CLOSE_CODE,
    MAX_MESSAGES_PER_SECOND_PER_CLIENT,
    MAX_PRODUCT_MESSAGE_BYTES,
    RECONNECT_WINDOW_SECONDS,
    createFixedTickSceneRoom
} from '../../realtime/fixedTickSceneRoom'
import { ProductRuntimeAdapterRegistry } from '../../realtime/productRuntimeAdapterRegistry'
import { parseRoomOptions } from '../../realtime/realtimeRoomConfig'
import { productRoomIdentityKey } from '../../realtime/productRuntimeSelection'
import type { FixedTickSceneRoomOptions } from '../../realtime/fixedTickSceneRoomTypes'

const applicationId = '018f8a78-7b8f-7c1d-a111-2222333346aa'
const userId = '018f8a78-7b8f-7c1d-a111-2222333346ab'
const worldPartitionId = '018f8a78-7b8f-7c1d-a111-2222333346ac'
const otherWorldPartitionId = '018f8a78-7b8f-7c1d-a111-2222333346ad'
const productManifest = {
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    protocolVersion: 2,
    schemaFingerprint: 'mmoomm-schema-v1'
}
const identityKey = productRoomIdentityKey(productManifest)
const scopeId = `${applicationId}:member:global:widget:module:${identityKey}`

class TestSchema {}
class TestMapSchema extends Map {}

interface TestClient {
    sessionId: string
    auth: Record<string, unknown>
    send: jest.Mock
    leave: jest.Mock
}

interface TestRoom {
    state: unknown
    metadata: unknown
    maxMessagesPerSecond: number
    allowReconnection: jest.Mock
    onCreate(options: unknown): void
    onJoin(client: TestClient): Promise<void>
    onDrop(client: TestClient): void
    onReconnect(client: TestClient): Promise<void>
    onLeave(client: TestClient, code?: number): Promise<void>
    onDispose(): void
    applyRuntimeCommandOutboxEvent(scopeId: string, event: unknown): Promise<void>
    getProductRoomPolicy(): PlayCanvasRuntimeRoomPolicy | null
    __emitMessage(client: TestClient, messageType: string | number, payload: unknown): void
    __tick(deltaMs: number): void
}

const signRoomOptions = (overrides: Record<string, unknown> = {}): FixedTickSceneRoomOptions & { serverAuthSignature: string } => {
    const unsigned = parseRoomOptions({
        scopeId,
        accessMode: 'member',
        applicationId,
        roomPartitionId: worldPartitionId,
        publicationId: null,
        workspaceId: null,
        objectCollectionId: null,
        currentUserId: userId,
        displayName: 'Test pilot',
        clientCanControl: true,
        scene: { opaqueSceneData: { entities: ['scene-object'] } },
        productConfiguration: { opaqueProductData: { spawnPolicy: 'product-owned' } },
        ...productManifest,
        authIssuedAt: Date.now(),
        authNonce: randomUUID(),
        ...overrides
    })
    return {
        ...unsigned,
        ...overrides,
        serverAuthSignature: __applicationsRealtimeRuntimeTestUtils.signRoomAuthOptions({ ...unsigned, ...overrides })
    }
}

const createClient = (sessionId: string, overrides: Record<string, unknown> = {}): TestClient => ({
    sessionId,
    auth: {
        applicationId,
        scopeId,
        roomPartitionId: worldPartitionId,
        userId,
        displayName: 'Test pilot',
        clientCanControl: true,
        workspaceId: null,
        objectCollectionId: null,
        roomConfigHash: null,
        ...productManifest,
        ...overrides
    },
    send: jest.fn(),
    leave: jest.fn()
})

const createProductRegistry = (overrides: Partial<PlayCanvasRuntimeRoomPolicy> = {}) => {
    let capabilities: PlayCanvasRuntimeRoomCapabilities
    const policy: PlayCanvasRuntimeRoomPolicy = {
        policyVersion: 1,
        onCreate: jest.fn(() => capabilities.setState({ initialized: true })),
        onJoin: jest.fn(() => true),
        onDrop: jest.fn(async (client) => capabilities.allowReconnection(client, RECONNECT_WINDOW_SECONDS)),
        onReconnect: jest.fn(() => true),
        onLeave: jest.fn(),
        onMessage: jest.fn(),
        onTick: jest.fn(),
        onDispose: jest.fn(),
        resolveParticipantContext: jest.fn(() => ({ position: { x: 1, y: 2, z: 3 }, stations: [] })),
        ...overrides
    }
    const factory = jest.fn((_context, providedCapabilities) => {
        capabilities = providedCapabilities
        return policy
    })
    const registry = new ProductRuntimeAdapterRegistry()
    registry.register({ policyVersion: 1, manifest: productManifest, createRoomPolicy: factory })
    return { registry, policy, factory }
}

const createRoom = (registry: ProductRuntimeAdapterRegistry): TestRoom => {
    const RoomClass = createFixedTickSceneRoom(TestSchema, TestMapSchema, jest.fn(), registry)
    return new RoomClass() as unknown as TestRoom
}

const flushQueuedMessages = async (): Promise<void> => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await Promise.resolve()
}

const activeRooms: TestRoom[] = []

describe('Platformo realtime room host', () => {
    beforeEach(() => {
        __applicationsRealtimeRuntimeTestUtils.setRuntimeAccessValidatorForTests(async () => true)
    })

    afterEach(() => {
        for (const room of activeRooms.splice(0)) room.onDispose()
        __applicationsRealtimeRuntimeTestUtils.setRuntimeAccessValidatorForTests(null)
        jest.restoreAllMocks()
    })

    it('passes verified opaque scene and product configuration to the product policy', () => {
        const { registry, factory, policy } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        const options = signRoomOptions()

        room.onCreate(options)

        expect(factory).toHaveBeenCalledWith(
            expect.objectContaining({
                applicationId,
                scopeId,
                productId: productManifest.productId,
                scene: options.scene,
                productConfiguration: options.productConfiguration
            }),
            expect.objectContaining({ schema: expect.objectContaining({ SchemaBase: TestSchema, MapSchemaBase: TestMapSchema }) })
        )
        expect(factory.mock.calls[0]?.[0]).not.toHaveProperty('roomPartitionId')
        expect(policy.onCreate).toHaveBeenCalledTimes(1)
        expect(room.state).toEqual({ initialized: true })
        expect(room.metadata).toMatchObject({ productId: productManifest.productId, scopeId })
        expect(room.maxMessagesPerSecond).toBe(MAX_MESSAGES_PER_SECOND_PER_CLIENT)
    })

    it('authenticates signed room options once and rejects replay or tampering', async () => {
        const { registry } = createProductRegistry()
        const RoomClass = createFixedTickSceneRoom(TestSchema, TestMapSchema, jest.fn(), registry) as unknown as {
            onAuth(token: string, options: unknown): Promise<unknown>
        }
        const options = signRoomOptions()

        expect(await RoomClass.onAuth('', options)).toMatchObject({
            applicationId,
            scopeId,
            roomPartitionId: worldPartitionId,
            ...productManifest
        })
        expect(await RoomClass.onAuth('', options)).toBe(false)
        const tamperedOptions = signRoomOptions()
        tamperedOptions.productConfiguration = { opaqueProductData: { changed: true } }
        expect(await RoomClass.onAuth('', tamperedOptions)).toBe(false)
        const tamperedPartitionOptions = signRoomOptions()
        tamperedPartitionOptions.roomPartitionId = otherWorldPartitionId
        expect(await RoomClass.onAuth('', tamperedPartitionOptions)).toBe(false)
        expect(await RoomClass.onAuth('', signRoomOptions({ roomPartitionId: null }))).toBe(false)
        const otherApplicationId = '018f8a78-7b8f-7c1d-a111-2222333346af'
        expect(await RoomClass.onAuth('', signRoomOptions({ scopeId: `${otherApplicationId}:member:global:${identityKey}` }))).toBe(false)
    })

    it('requires the client auth partition to match the host-signed room partition', async () => {
        const { registry, policy } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())

        const otherWorldClient = createClient('other-world-client', { roomPartitionId: otherWorldPartitionId })
        await room.onJoin(otherWorldClient)
        expect(otherWorldClient.leave).toHaveBeenCalledWith(ACCESS_DENIED_CLOSE_CODE)
        expect(policy.onJoin).not.toHaveBeenCalled()

        const matchingClient = createClient('matching-world-client')
        await room.onJoin(matchingClient)
        expect(policy.onJoin).toHaveBeenCalledWith(expect.objectContaining({ sessionId: matchingClient.sessionId, canControl: true }))
    })

    it('fails closed when an adapter is not registered for the signed product identity', async () => {
        const RoomClass = createFixedTickSceneRoom(TestSchema, TestMapSchema, jest.fn()) as unknown as {
            onAuth(token: string, options: unknown): Promise<unknown>
        }

        expect(await RoomClass.onAuth('', signRoomOptions())).toBe(false)
    })

    it('revalidates role access before joining and before forwarding product messages', async () => {
        let accessAllowed = false
        __applicationsRealtimeRuntimeTestUtils.setRuntimeAccessValidatorForTests(async () => accessAllowed)
        const { registry, policy } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const deniedClient = createClient('denied-client')

        await room.onJoin(deniedClient)
        expect(deniedClient.leave).toHaveBeenCalledWith(ACCESS_DENIED_CLOSE_CODE)
        expect(policy.onJoin).not.toHaveBeenCalled()

        accessAllowed = true
        const joinedClient = createClient('joined-client')
        await room.onJoin(joinedClient)
        expect(policy.onJoin).toHaveBeenCalledWith(expect.objectContaining({ sessionId: joinedClient.sessionId, canControl: true }))

        accessAllowed = false
        room.__emitMessage(joinedClient, 'product:command', { command: 'interact' })
        await flushQueuedMessages()
        expect(policy.onMessage).not.toHaveBeenCalled()
        expect(joinedClient.leave).toHaveBeenCalledWith(ACCESS_DENIED_CLOSE_CODE)
    })

    it('does not forward or revoke a reconnected client when an old message access check resolves late', async () => {
        let releaseAccessCheck: ((allowed: boolean) => void) | undefined
        let holdNextAccessCheck = false
        __applicationsRealtimeRuntimeTestUtils.setRuntimeAccessValidatorForTests(async () => {
            if (!holdNextAccessCheck) return true
            holdNextAccessCheck = false
            return new Promise<boolean>((resolve) => {
                releaseAccessCheck = resolve
            })
        })
        const { registry, policy } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const droppedClient = createClient('late-message-client')
        await room.onJoin(droppedClient)

        holdNextAccessCheck = true
        room.__emitMessage(droppedClient, 'product:command', { command: 'stale' })
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(releaseAccessCheck).toBeDefined()

        room.onDrop(droppedClient)
        const reconnectedClient = createClient(droppedClient.sessionId)
        await room.onReconnect(reconnectedClient)
        releaseAccessCheck?.(false)
        await flushQueuedMessages()

        expect(policy.onMessage).not.toHaveBeenCalled()
        expect(reconnectedClient.leave).not.toHaveBeenCalled()
    })

    it('bounds generic product message size and forwards only bounded payloads', async () => {
        const { registry, policy } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const client = createClient('message-client')
        await room.onJoin(client)

        room.__emitMessage(client, 'product:command', 'x'.repeat(MAX_PRODUCT_MESSAGE_BYTES + 1))
        room.__emitMessage(client, 'product:command', { command: 'interact' })
        await flushQueuedMessages()

        expect(policy.onMessage).toHaveBeenCalledTimes(1)
        expect(policy.onMessage).toHaveBeenCalledWith(expect.objectContaining({ sessionId: client.sessionId }), 'product:command', {
            command: 'interact'
        })
    })

    it('applies committed host events through the private room RPC and deduplicates operation replay', async () => {
        const { registry, policy } = createProductRegistry()
        const onHostEvent = jest.fn()
        Object.assign(policy, { onHostEvent })
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const event = {
            contractVersion: 1,
            operationId: '018f8a78-7b8f-7c1d-a111-2222333346ad',
            eventType: 'mmoomm.ship.world.updated',
            aggregateType: 'ship',
            aggregateId: 'ship:018f8a78-7b8f-7c1d-a111-2222333346ae',
            occurredAt: '2026-12-05T00:00:00.000Z',
            payload: { worldId: 'world-b', stateVersion: 4 }
        }

        await room.applyRuntimeCommandOutboxEvent(scopeId, event)
        await room.applyRuntimeCommandOutboxEvent(scopeId, event)

        expect(onHostEvent).toHaveBeenCalledTimes(1)
        expect(onHostEvent).toHaveBeenCalledWith(event)
        expect(policy.onMessage).not.toHaveBeenCalled()
    })

    it('rejects host events with a different scope, extra authority fields, or no product host handler', async () => {
        const { registry } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const event = {
            contractVersion: 1,
            operationId: '018f8a78-7b8f-7c1d-a111-2222333346af',
            eventType: 'mmoomm.ship.world.updated',
            aggregateType: 'ship',
            aggregateId: 'ship:018f8a78-7b8f-7c1d-a111-2222333346ae',
            occurredAt: '2026-12-05T00:00:00.000Z',
            payload: { worldId: 'world-b', stateVersion: 4 }
        }

        await expect(room.applyRuntimeCommandOutboxEvent(`${scopeId}:wrong`, event)).rejects.toMatchObject({ code: 'INVALID_EVENT' })
        await expect(
            room.applyRuntimeCommandOutboxEvent(scopeId, { ...event, actorUserId: 'must-not-enter-product-event' })
        ).rejects.toMatchObject({ code: 'INVALID_EVENT' })
        await expect(room.applyRuntimeCommandOutboxEvent(scopeId, event)).rejects.toMatchObject({
            code: 'PRODUCT_ADAPTER_POLICY_MISMATCH'
        })
    })

    it('does not expose the host-event callback through the browser message channel', async () => {
        const { registry, policy } = createProductRegistry()
        const onHostEvent = jest.fn()
        Object.assign(policy, { onHostEvent })
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const client = createClient('forged-host-event-client')
        await room.onJoin(client)

        room.__emitMessage(client, 'runtime.host.event', {
            contractVersion: 1,
            operationId: '018f8a78-7b8f-7c1d-a111-2222333346b0',
            eventType: 'mmoomm.ship.world.updated'
        })
        await flushQueuedMessages()

        expect(onHostEvent).not.toHaveBeenCalled()
        expect(policy.onMessage).not.toHaveBeenCalled()
    })

    it('keeps the 30-second product reconnect reservation and delegates tick and final cleanup', async () => {
        const { registry, policy } = createProductRegistry()
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const client = createClient('reconnect-client')
        await room.onJoin(client)

        room.__tick(16)
        room.onDrop(client)
        await flushQueuedMessages()
        await room.onReconnect(client)
        await room.onLeave(client, 4000)

        expect(policy.onTick).toHaveBeenCalledWith(16)
        expect(room.allowReconnection).toHaveBeenCalledTimes(1)
        expect(room.allowReconnection).toHaveBeenCalledWith(client, RECONNECT_WINDOW_SECONDS)
        expect(policy.onDrop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: client.sessionId }))
        expect(policy.onReconnect).toHaveBeenCalledWith(expect.objectContaining({ sessionId: client.sessionId }))
        expect(policy.onLeave).toHaveBeenCalledWith(expect.objectContaining({ sessionId: client.sessionId }), true)
    })

    it('stops the room and disconnects clients when trusted product policy throws', async () => {
        const privateDetails = 'private-user@example.invalid'
        const { registry } = createProductRegistry({
            onTick: jest.fn(() => {
                throw new Error(privateDetails)
            })
        })
        const room = createRoom(registry)
        activeRooms.push(room)
        room.onCreate(signRoomOptions())
        const client = createClient('policy-failure-client')
        await room.onJoin(client)
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)

        room.__tick(16)

        expect(client.leave).toHaveBeenCalledWith(4421)
        expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(privateDetails)
    })
})
