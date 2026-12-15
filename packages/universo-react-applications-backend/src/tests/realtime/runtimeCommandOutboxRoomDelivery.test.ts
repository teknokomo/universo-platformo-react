import { generateUuidV7 } from '@universo-react/utils'
import { validateRuntimeCommandOutboxPayload, type RuntimeCommandOutboxDispatchEvent } from '../../realtime/runtimeCommandOutboxStore'
import { productRoomIdentityKey } from '../../realtime/productRuntimeSelection'
import {
    createRuntimeCommandOutboxRoomDelivery,
    RuntimeCommandOutboxRoomDeliveryError,
    type RuntimeCommandOutboxRoomDeliveryHost,
    type RuntimeCommandOutboxRoomDirectoryEntry
} from '../../realtime/runtimeCommandOutboxRoomDelivery'

const APPLICATION_ID = generateUuidV7()
const OTHER_APPLICATION_ID = generateUuidV7()
const ACTOR_ID = generateUuidV7()
const WORKSPACE_ID = generateUuidV7()
const OTHER_WORKSPACE_ID = generateUuidV7()
const PRODUCT_IDENTITY = {
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    protocolVersion: 2,
    schemaFingerprint: 'mmoomm-runtime-test-schema'
}
const PRODUCT_IDENTITY_KEY = productRoomIdentityKey(PRODUCT_IDENTITY)
const ROOM_SCOPE_HASH = 'a'.repeat(32)
const ROOM_SCOPE_ID = `${APPLICATION_ID}:member:${WORKSPACE_ID}:${ROOM_SCOPE_HASH}:product:${PRODUCT_IDENTITY_KEY}`
const ROOM_APPLY_HOST_EVENT_METHOD = 'applyRuntimeCommandOutboxEvent'

const buildRoomMetadata = (overrides: Record<string, unknown> = {}) => ({
    scopeId: ROOM_SCOPE_ID,
    workspaceId: WORKSPACE_ID,
    ...PRODUCT_IDENTITY,
    ...overrides
})

const buildEvent = (overrides: Partial<RuntimeCommandOutboxDispatchEvent> = {}): RuntimeCommandOutboxDispatchEvent => ({
    id: generateUuidV7(),
    operationId: generateUuidV7(),
    applicationId: APPLICATION_ID,
    workspaceId: WORKSPACE_ID,
    aggregateType: 'ship',
    aggregateId: 'ship-42',
    eventType: 'ship.updated',
    payload: { runtimeScopeId: ROOM_SCOPE_ID, shipStateVersion: 3 },
    createdAt: '2026-12-05T00:00:00.000Z',
    trustedActorId: ACTOR_ID,
    ...overrides
})

const buildRoom = (overrides: Partial<RuntimeCommandOutboxRoomDirectoryEntry> = {}): RuntimeCommandOutboxRoomDirectoryEntry => ({
    roomId: 'server-room-1',
    name: 'fixed_tick_scene',
    metadata: buildRoomMetadata(),
    ...overrides
})

const createHost = (rooms: readonly RuntimeCommandOutboxRoomDirectoryEntry[]) => {
    const query = jest.fn(async () => rooms)
    const remoteRoomCall = jest.fn(async () => undefined)
    const host: RuntimeCommandOutboxRoomDeliveryHost = { query, remoteRoomCall }
    return { host, query, remoteRoomCall }
}

const expectDeliveryError = async (
    delivery: (event: RuntimeCommandOutboxDispatchEvent) => Promise<void>,
    event: RuntimeCommandOutboxDispatchEvent,
    code: RuntimeCommandOutboxRoomDeliveryError['code']
) => {
    await expect(delivery(event)).rejects.toMatchObject({
        name: 'RuntimeCommandOutboxRoomDeliveryError',
        code
    })
}

describe('runtime command outbox room delivery', () => {
    it('uses the generated six-segment scope and selects only the exact fixed-tick room', async () => {
        expect(PRODUCT_IDENTITY_KEY).toMatch(/^[a-f0-9]{16}$/)
        expect(ROOM_SCOPE_ID.split(':')).toEqual([APPLICATION_ID, 'member', WORKSPACE_ID, ROOM_SCOPE_HASH, 'product', PRODUCT_IDENTITY_KEY])

        const matchingRoom = buildRoom({ roomId: 'server-room-exact' })
        const unrelatedRoom = buildRoom({
            roomId: 'server-room-other-scope',
            metadata: buildRoomMetadata({
                scopeId: `${APPLICATION_ID}:member:${WORKSPACE_ID}:${'c'.repeat(32)}:product:${PRODUCT_IDENTITY_KEY}`
            })
        })
        const otherApplicationRoom = buildRoom({
            roomId: 'server-room-other-app',
            metadata: buildRoomMetadata({
                scopeId: `${OTHER_APPLICATION_ID}:member:${WORKSPACE_ID}:${ROOM_SCOPE_HASH}:product:${PRODUCT_IDENTITY_KEY}`
            })
        })
        const { host, query, remoteRoomCall } = createHost([unrelatedRoom, otherApplicationRoom, matchingRoom])

        expect(() => validateRuntimeCommandOutboxPayload(buildEvent().payload)).not.toThrow()
        await createRuntimeCommandOutboxRoomDelivery(host)(buildEvent())

        expect(query).toHaveBeenCalledWith({ name: 'fixed_tick_scene' })
        expect(remoteRoomCall).toHaveBeenCalledTimes(1)
        expect(remoteRoomCall).toHaveBeenCalledWith('server-room-exact', ROOM_APPLY_HOST_EVENT_METHOD, [
            ROOM_SCOPE_ID,
            {
                contractVersion: 1,
                operationId: expect.any(String),
                eventType: 'ship.updated',
                aggregateType: 'ship',
                aggregateId: 'ship-42',
                occurredAt: '2026-12-05T00:00:00.000Z',
                payload: { shipStateVersion: 3 }
            },
            null
        ])
    })

    it('rejects room metadata that names a different application', async () => {
        const room = buildRoom({ metadata: buildRoomMetadata({ applicationId: OTHER_APPLICATION_ID }) })
        const { host, remoteRoomCall } = createHost([room])

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), buildEvent(), 'NO_ACTIVE_ROOM')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('rejects room metadata from a different workspace', async () => {
        const room = buildRoom({ metadata: buildRoomMetadata({ workspaceId: OTHER_WORKSPACE_ID }) })
        const { host, remoteRoomCall } = createHost([room])

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), buildEvent(), 'NO_ACTIVE_ROOM')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('rejects room metadata with a different access mode', async () => {
        const room = buildRoom({ metadata: buildRoomMetadata({ accessMode: 'public' }) })
        const { host, remoteRoomCall } = createHost([room])

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), buildEvent(), 'NO_ACTIVE_ROOM')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('rejects a product identity key that does not match the room metadata', async () => {
        const room = buildRoom({
            metadata: buildRoomMetadata({
                scopeId: `${APPLICATION_ID}:member:${WORKSPACE_ID}:${ROOM_SCOPE_HASH}:product:${'c'.repeat(16)}`
            })
        })
        const { host, remoteRoomCall } = createHost([room])

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), buildEvent(), 'NO_ACTIVE_ROOM')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('rejects when no active exact-scope room exists so the dispatcher can retry', async () => {
        const { host, remoteRoomCall } = createHost([])

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), buildEvent(), 'NO_ACTIVE_ROOM')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('fails closed when more than one room exactly matches the scope', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom({ roomId: 'duplicate-1' }), buildRoom({ roomId: 'duplicate-2' })])

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), buildEvent(), 'AMBIGUOUS_ROOM')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('rejects browser room ids and invalid or missing runtime scopes before querying', async () => {
        const { host, query, remoteRoomCall } = createHost([buildRoom()])
        const delivery = createRuntimeCommandOutboxRoomDelivery(host)

        await expectDeliveryError(
            delivery,
            { ...buildEvent(), roomId: 'browser-room-1' } as RuntimeCommandOutboxDispatchEvent,
            'INVALID_EVENT'
        )
        await expectDeliveryError(
            delivery,
            buildEvent({ payload: { runtimeScopeId: ROOM_SCOPE_ID, roomId: 'browser-room-1' } }),
            'INVALID_EVENT'
        )
        await expectDeliveryError(delivery, buildEvent({ payload: { runtimeScopeId: 'browser-room-1' } }), 'INVALID_EVENT')
        await expectDeliveryError(
            delivery,
            buildEvent({
                payload: {
                    runtimeScopeId: `${OTHER_APPLICATION_ID}:member:${WORKSPACE_ID}:${ROOM_SCOPE_HASH}:product:${PRODUCT_IDENTITY_KEY}`
                }
            }),
            'INVALID_EVENT'
        )
        await expectDeliveryError(
            delivery,
            buildEvent({
                payload: { runtimeScopeId: `${APPLICATION_ID}:unknown:${WORKSPACE_ID}:${ROOM_SCOPE_HASH}:product:${PRODUCT_IDENTITY_KEY}` }
            }),
            'INVALID_EVENT'
        )
        await expectDeliveryError(delivery, buildEvent({ payload: {} }), 'INVALID_EVENT')

        expect(query).not.toHaveBeenCalled()
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('passes the validated domain event without routing scope or private fields', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const safeEvent = buildEvent({
            payload: { runtimeScopeId: ROOM_SCOPE_ID, destinationWorldId: 'world-b', stateVersion: 4 }
        })

        await createRuntimeCommandOutboxRoomDelivery(host)(safeEvent)

        expect(remoteRoomCall).toHaveBeenCalledTimes(1)
        expect(remoteRoomCall).toHaveBeenCalledWith('server-room-1', ROOM_APPLY_HOST_EVENT_METHOD, [
            ROOM_SCOPE_ID,
            {
                contractVersion: 1,
                operationId: safeEvent.operationId,
                eventType: safeEvent.eventType,
                aggregateType: safeEvent.aggregateType,
                aggregateId: safeEvent.aggregateId,
                occurredAt: safeEvent.createdAt,
                payload: { destinationWorldId: 'world-b', stateVersion: 4 }
            },
            null
        ])
        const deliveredEvent = remoteRoomCall.mock.calls[0]?.[2]?.[1]
        expect(deliveredEvent).not.toHaveProperty('applicationId')
        expect(deliveredEvent).not.toHaveProperty('workspaceId')
        expect(JSON.stringify(deliveredEvent)).not.toContain('runtimeScopeId')
        expect(JSON.stringify(deliveredEvent)).not.toContain(ACTOR_ID)
        expect(remoteRoomCall.mock.calls[0]?.[2]?.[2]).toBeNull()
    })

    it('routes lease changes with a receipt actor outside the event payload', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const shipId = generateUuidV7()
        const leaseEvent = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.controller-lease.changed',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipId,
                shipStateVersion: 2,
                controllerId: 'controller-a',
                fencingToken: 1,
                expiresAtMs: Date.now() + 30_000
            }
        })

        await createRuntimeCommandOutboxRoomDelivery(host)(leaseEvent)

        const delivered = remoteRoomCall.mock.calls[0]?.[2]
        expect(delivered?.[1].payload).not.toHaveProperty('ownerUserId')
        expect(delivered?.[2]).toBe(ACTOR_ID)
    })

    it('routes an arrived gate event to the stored source scope while its ship world is already the destination', async () => {
        const sourceRoom = buildRoom({ roomId: 'source-world-room', metadata: buildRoomMetadata({ scopeId: ROOM_SCOPE_ID }) })
        const destinationScopeId = `${APPLICATION_ID}:member:${WORKSPACE_ID}:${'b'.repeat(32)}:product:${PRODUCT_IDENTITY_KEY}`
        const destinationRoom = buildRoom({
            roomId: 'destination-world-room',
            metadata: buildRoomMetadata({ scopeId: destinationScopeId })
        })
        const { host, remoteRoomCall } = createHost([destinationRoom, sourceRoom])
        const sourceWorldId = generateUuidV7()
        const destinationWorldId = generateUuidV7()
        const shipId = generateUuidV7()
        const transferId = generateUuidV7()
        const arrival = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                transferId,
                shipId,
                sourceWorldId,
                destinationWorldId,
                sourceGateId: generateUuidV7(),
                destinationGateId: generateUuidV7(),
                shipStateVersion: 4,
                transferVersion: 3,
                status: 'arrived',
                shipWorldId: destinationWorldId,
                positionX: 4,
                positionY: 5,
                positionZ: 6,
                controllerLeaseRevocation: { fencingToken: 2 }
            }
        })

        await createRuntimeCommandOutboxRoomDelivery(host)(arrival)

        expect(remoteRoomCall).toHaveBeenCalledTimes(1)
        expect(remoteRoomCall).toHaveBeenCalledWith('source-world-room', ROOM_APPLY_HOST_EVENT_METHOD, [
            ROOM_SCOPE_ID,
            expect.objectContaining({ eventType: 'mmoomm.gate-transfer.arrived' }),
            ACTOR_ID
        ])
    })

    it('delivers a trusted destination ship snapshot after the source gate handoff', async () => {
        const sourceRoom = buildRoom({ roomId: 'source-world-room', metadata: buildRoomMetadata({ scopeId: ROOM_SCOPE_ID }) })
        const destinationScopeId = `${APPLICATION_ID}:member:${WORKSPACE_ID}:${'b'.repeat(32)}:product:${PRODUCT_IDENTITY_KEY}`
        const destinationRoom = buildRoom({
            roomId: 'destination-world-room',
            metadata: buildRoomMetadata({ scopeId: destinationScopeId })
        })
        const shipId = generateUuidV7()
        const sourceWorldId = generateUuidV7()
        const destinationWorldId = generateUuidV7()
        const { host, query, remoteRoomCall } = createHost([sourceRoom, destinationRoom])
        const arrival = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                transferId: generateUuidV7(),
                shipId,
                sourceWorldId,
                destinationWorldId,
                sourceGateId: generateUuidV7(),
                destinationGateId: generateUuidV7(),
                shipStateVersion: 4,
                transferVersion: 3,
                status: 'arrived',
                shipWorldId: destinationWorldId,
                positionX: 4,
                positionY: 5,
                positionZ: 6,
                controllerLeaseRevocation: { fencingToken: 2 },
                runtimeDestination: {
                    scopeId: destinationScopeId,
                    aggregateType: 'flight_ship',
                    aggregateId: shipId,
                    eventType: 'mmoomm.ship-integrity.updated',
                    payload: {
                        shipId,
                        revision: 2,
                        integrity: 75_000,
                        maxIntegrity: 100_000,
                        disabled: false,
                        shipStateVersion: 4,
                        controllerId: null,
                        fencingToken: 2,
                        expiresAtMs: null,
                        position: { x: 4, y: 5, z: 6 }
                    }
                }
            }
        })

        await createRuntimeCommandOutboxRoomDelivery(host)(arrival)

        expect(query).toHaveBeenCalledTimes(2)
        expect(remoteRoomCall).toHaveBeenCalledTimes(2)
        expect(remoteRoomCall).toHaveBeenNthCalledWith(1, 'source-world-room', ROOM_APPLY_HOST_EVENT_METHOD, [
            ROOM_SCOPE_ID,
            expect.objectContaining({
                operationId: arrival.operationId,
                eventType: 'mmoomm.gate-transfer.arrived',
                payload: expect.not.objectContaining({ runtimeDestination: expect.anything(), runtimeScopeId: expect.anything() })
            }),
            ACTOR_ID
        ])
        expect(remoteRoomCall).toHaveBeenNthCalledWith(2, 'destination-world-room', ROOM_APPLY_HOST_EVENT_METHOD, [
            destinationScopeId,
            {
                contractVersion: 1,
                operationId: arrival.operationId,
                eventType: 'mmoomm.ship-integrity.updated',
                aggregateType: 'flight_ship',
                aggregateId: shipId,
                occurredAt: arrival.createdAt,
                payload: {
                    shipId,
                    revision: 2,
                    integrity: 75_000,
                    maxIntegrity: 100_000,
                    disabled: false,
                    shipStateVersion: 4,
                    controllerId: null,
                    fencingToken: 2,
                    expiresAtMs: null,
                    position: { x: 4, y: 5, z: 6 }
                }
            },
            ACTOR_ID
        ])
    })

    it('briefly re-queries for the destination room after the source gate handoff', async () => {
        const sourceRoom = buildRoom({ roomId: 'source-world-room', metadata: buildRoomMetadata({ scopeId: ROOM_SCOPE_ID }) })
        const destinationScopeId = `${APPLICATION_ID}:member:${WORKSPACE_ID}:${'b'.repeat(32)}:product:${PRODUCT_IDENTITY_KEY}`
        const destinationRoom = buildRoom({
            roomId: 'destination-world-room',
            metadata: buildRoomMetadata({ scopeId: destinationScopeId })
        })
        const shipId = generateUuidV7()
        const arrival = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipId,
                runtimeDestination: {
                    scopeId: destinationScopeId,
                    aggregateType: 'flight_ship',
                    aggregateId: shipId,
                    eventType: 'mmoomm.ship-integrity.updated',
                    payload: {
                        shipId,
                        revision: 2,
                        integrity: 75_000,
                        maxIntegrity: 100_000,
                        disabled: false,
                        shipStateVersion: 4,
                        controllerId: null,
                        fencingToken: 2,
                        expiresAtMs: null,
                        position: { x: 4, y: 5, z: 6 }
                    }
                }
            }
        })
        const query = jest
            .fn()
            .mockResolvedValueOnce([sourceRoom])
            .mockResolvedValueOnce([sourceRoom])
            .mockResolvedValueOnce([sourceRoom])
            .mockResolvedValueOnce([sourceRoom, destinationRoom])
        const remoteRoomCall = jest.fn(async () => undefined)
        const waitForNextAttempt = jest.fn(async () => undefined)
        const host: RuntimeCommandOutboxRoomDeliveryHost = { query, remoteRoomCall }

        await createRuntimeCommandOutboxRoomDelivery(host, {
            destinationRoomMaxAttempts: 3,
            destinationRoomPollIntervalMs: 25,
            wait: waitForNextAttempt
        })(arrival)

        expect(query).toHaveBeenCalledTimes(4)
        expect(waitForNextAttempt).toHaveBeenCalledTimes(2)
        expect(waitForNextAttempt).toHaveBeenNthCalledWith(1, 25)
        expect(waitForNextAttempt).toHaveBeenNthCalledWith(2, 25)
        expect(remoteRoomCall).toHaveBeenCalledTimes(2)
        expect(remoteRoomCall).toHaveBeenNthCalledWith(2, 'destination-world-room', ROOM_APPLY_HOST_EVENT_METHOD, [
            destinationScopeId,
            expect.objectContaining({
                operationId: arrival.operationId,
                eventType: 'mmoomm.ship-integrity.updated',
                aggregateId: shipId
            }),
            ACTOR_ID
        ])
    })

    it('retries destination rehydration when the owner has not joined the destination room yet', async () => {
        const destinationScopeId = `${APPLICATION_ID}:member:${WORKSPACE_ID}:${'b'.repeat(32)}:product:${PRODUCT_IDENTITY_KEY}`
        const sourceRoom = buildRoom({ roomId: 'source-world-room', metadata: buildRoomMetadata({ scopeId: ROOM_SCOPE_ID }) })
        const shipId = generateUuidV7()
        const arrival = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipId,
                runtimeDestination: {
                    scopeId: destinationScopeId,
                    aggregateType: 'flight_ship',
                    aggregateId: shipId,
                    eventType: 'mmoomm.ship-integrity.updated',
                    payload: {
                        shipId,
                        revision: 2,
                        integrity: 75_000,
                        maxIntegrity: 100_000,
                        disabled: false,
                        shipStateVersion: 4,
                        controllerId: null,
                        fencingToken: 2,
                        expiresAtMs: null,
                        position: { x: 4, y: 5, z: 6 }
                    }
                }
            }
        })
        const query = jest.fn().mockResolvedValueOnce([sourceRoom]).mockResolvedValueOnce([sourceRoom])
        const remoteRoomCall = jest.fn(async () => undefined)
        const host: RuntimeCommandOutboxRoomDeliveryHost = { query, remoteRoomCall }

        await expectDeliveryError(
            createRuntimeCommandOutboxRoomDelivery(host, { destinationRoomMaxAttempts: 1 }),
            arrival,
            'NO_ACTIVE_ROOM'
        )

        expect(remoteRoomCall).toHaveBeenCalledTimes(1)
        expect(remoteRoomCall).toHaveBeenCalledWith('source-world-room', ROOM_APPLY_HOST_EVENT_METHOD, [
            ROOM_SCOPE_ID,
            expect.objectContaining({ eventType: 'mmoomm.gate-transfer.arrived' }),
            ACTOR_ID
        ])
    })

    it('completes a retry from the destination room after the source room has closed', async () => {
        const destinationScopeId = `${APPLICATION_ID}:member:${WORKSPACE_ID}:${'b'.repeat(32)}:product:${PRODUCT_IDENTITY_KEY}`
        const destinationRoom = buildRoom({
            roomId: 'destination-world-room',
            metadata: buildRoomMetadata({ scopeId: destinationScopeId })
        })
        const shipId = generateUuidV7()
        const arrival = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipId,
                runtimeDestination: {
                    scopeId: destinationScopeId,
                    aggregateType: 'flight_ship',
                    aggregateId: shipId,
                    eventType: 'mmoomm.ship-integrity.updated',
                    payload: {
                        shipId,
                        revision: 2,
                        integrity: 75_000,
                        maxIntegrity: 100_000,
                        disabled: false,
                        shipStateVersion: 4,
                        controllerId: null,
                        fencingToken: 2,
                        expiresAtMs: null,
                        position: { x: 4, y: 5, z: 6 }
                    }
                }
            }
        })
        const query = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([destinationRoom])
        const remoteRoomCall = jest.fn(async () => undefined)
        const host: RuntimeCommandOutboxRoomDeliveryHost = { query, remoteRoomCall }

        await createRuntimeCommandOutboxRoomDelivery(host)(arrival)

        expect(remoteRoomCall).toHaveBeenCalledTimes(1)
        expect(remoteRoomCall).toHaveBeenCalledWith('destination-world-room', ROOM_APPLY_HOST_EVENT_METHOD, [
            destinationScopeId,
            expect.objectContaining({
                operationId: arrival.operationId,
                eventType: 'mmoomm.ship-integrity.updated',
                aggregateId: shipId
            }),
            ACTOR_ID
        ])
    })

    it('rejects malformed destination routes before delivering the source event', async () => {
        const { host, query, remoteRoomCall } = createHost([buildRoom()])
        const shipId = generateUuidV7()
        const malformedArrival = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.gate-transfer.arrived',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipId,
                runtimeDestination: {
                    scopeId: ROOM_SCOPE_ID,
                    roomId: 'client-selected-room',
                    aggregateType: 'flight_ship',
                    aggregateId: shipId,
                    eventType: 'mmoomm.ship-integrity.updated',
                    payload: {}
                }
            }
        })

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), malformedArrival, 'INVALID_EVENT')

        expect(query).not.toHaveBeenCalled()
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('rejects a controller event with no trusted receipt actor', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const shipId = generateUuidV7()
        const leaseEvent = buildEvent({
            aggregateType: 'flight_ship',
            aggregateId: shipId,
            eventType: 'mmoomm.controller-lease.changed',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipId,
                shipStateVersion: 2,
                controllerId: 'controller-a',
                fencingToken: 1,
                expiresAtMs: Date.now() + 30_000
            },
            trustedActorId: null
        })

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), leaseEvent, 'INVALID_EVENT')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('routes production job updates with the receipt actor outside the event payload', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const productionStateId = generateUuidV7()
        const productionEvent = buildEvent({
            aggregateType: 'production_state',
            aggregateId: productionStateId,
            eventType: 'mmoomm.production.job.updated',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                productionStateId,
                facilityId: generateUuidV7(),
                worldId: generateUuidV7(),
                jobId: generateUuidV7(),
                status: 'running',
                revision: 2
            }
        })

        await createRuntimeCommandOutboxRoomDelivery(host)(productionEvent)

        const delivered = remoteRoomCall.mock.calls[0]?.[2]
        expect(delivered?.[1].payload).not.toHaveProperty('runtimeScopeId')
        expect(delivered?.[2]).toBe(ACTOR_ID)
    })

    it('rejects production job updates with no trusted receipt actor', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const productionStateId = generateUuidV7()
        const productionEvent = buildEvent({
            aggregateType: 'production_state',
            aggregateId: productionStateId,
            eventType: 'mmoomm.production.job.updated',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                productionStateId,
                facilityId: generateUuidV7(),
                worldId: generateUuidV7(),
                jobId: generateUuidV7(),
                status: 'running',
                revision: 2
            },
            trustedActorId: null
        })

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), productionEvent, 'INVALID_EVENT')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('routes logistics shipment updates with the receipt actor outside the event payload', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const logisticsStateId = generateUuidV7()
        const logisticsEvent = buildEvent({
            aggregateType: 'logistics_state',
            aggregateId: logisticsStateId,
            eventType: 'mmoomm.logistics.shipment.updated',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipmentId: generateUuidV7(),
                revision: 2,
                status: 'in_transit'
            }
        })

        await createRuntimeCommandOutboxRoomDelivery(host)(logisticsEvent)

        const delivered = remoteRoomCall.mock.calls[0]?.[2]
        expect(delivered?.[1].payload).not.toHaveProperty('runtimeScopeId')
        expect(delivered?.[2]).toBe(ACTOR_ID)
    })

    it('rejects logistics shipment updates without a trusted receipt actor', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const logisticsStateId = generateUuidV7()
        const logisticsEvent = buildEvent({
            aggregateType: 'logistics_state',
            aggregateId: logisticsStateId,
            eventType: 'mmoomm.logistics.shipment.updated',
            payload: {
                runtimeScopeId: ROOM_SCOPE_ID,
                shipmentId: generateUuidV7(),
                revision: 2,
                status: 'in_transit'
            },
            trustedActorId: null
        })

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), logisticsEvent, 'INVALID_EVENT')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('fails closed instead of delivering credentials or personal data in stored payloads', async () => {
        const { host, remoteRoomCall } = createHost([buildRoom()])
        const unsafeEvent = buildEvent({
            payload: { runtimeScopeId: ROOM_SCOPE_ID, ownerUserId: 'private-user-9', accessToken: 'never-send-this' }
        })

        await expectDeliveryError(createRuntimeCommandOutboxRoomDelivery(host), unsafeEvent, 'INVALID_EVENT')
        expect(remoteRoomCall).not.toHaveBeenCalled()
    })

    it('propagates room-call failures unchanged for the outbox dispatcher retry path', async () => {
        const transportError = new Error('temporary room transport failure')
        const { host, remoteRoomCall } = createHost([buildRoom()])
        remoteRoomCall.mockRejectedValue(transportError)

        await expect(createRuntimeCommandOutboxRoomDelivery(host)(buildEvent())).rejects.toBe(transportError)
    })
})
