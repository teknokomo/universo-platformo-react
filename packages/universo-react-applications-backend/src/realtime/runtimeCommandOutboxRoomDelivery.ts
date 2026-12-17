import { matchMaker } from '@universo-react/colyseus-server'
import { isUuidV7 } from '@universo-react/utils'
import {
    validateRuntimeCommandOutboxPayload,
    type RuntimeCommandOutboxDispatchEvent,
    type RuntimeCommandOutboxPayload
} from './runtimeCommandOutboxStore'
import { productRoomIdentityKey, type ProductRuntimeDescriptor } from './productRuntimeSelection'

const FIXED_TICK_SCENE_ROOM_NAME = 'fixed_tick_scene'
const MMOOMM_PRODUCT_ID = 'universo-mmoomm'
const ROOM_APPLY_HOST_EVENT_METHOD = 'applyRuntimeCommandOutboxEvent'
const ROOM_DELIVERY_REJECTION_TIMEOUT_MS = 2_000
const DESTINATION_ROOM_POLL_INTERVAL_MS = 100
const DESTINATION_ROOM_MAX_ATTEMPTS = 51
const SCOPE_HASH_PATTERN = /^[0-9a-f]{32}$/
const PRODUCT_IDENTITY_KEY_PATTERN = /^[0-9a-f]{16}$/
const ACTOR_UUID_PATTERN = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$(?![\s\S])/iu
const HOST_EVENT_KEYS = new Set(['contractVersion', 'operationId', 'eventType', 'aggregateType', 'aggregateId', 'occurredAt', 'payload'])
const RUNTIME_DESTINATION_KEYS = new Set(['scopeId', 'aggregateType', 'aggregateId', 'eventType', 'payload'])

const hasControlCharacters = (value: string): boolean => {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index)
        if (code < 0x20 || code === 0x7f) return true
    }
    return false
}

export interface RuntimeCommandOutboxHostEvent {
    readonly contractVersion: 1
    readonly operationId: string
    readonly eventType: string
    readonly aggregateType: string
    readonly aggregateId: string
    readonly occurredAt: string
    readonly payload: RuntimeCommandOutboxPayload
}

export interface RuntimeCommandOutboxRoomDirectoryEntry {
    roomId: unknown
    name: unknown
    metadata?: unknown
}

/** Narrow injectable surface around the official Colyseus host APIs. */
export interface RuntimeCommandOutboxRoomDeliveryHost {
    query: (conditions: { name: typeof FIXED_TICK_SCENE_ROOM_NAME }) => Promise<readonly RuntimeCommandOutboxRoomDirectoryEntry[]>
    remoteRoomCall: (
        roomId: string,
        method: typeof ROOM_APPLY_HOST_EVENT_METHOD,
        args: readonly [string, RuntimeCommandOutboxHostEvent, string | null]
    ) => Promise<unknown>
}

export interface RuntimeCommandOutboxRoomDeliveryOptions {
    destinationRoomMaxAttempts?: number
    destinationRoomPollIntervalMs?: number
    wait?: (delayMs: number) => Promise<void>
}

export type RuntimeCommandOutboxRoomDeliveryErrorCode = 'INVALID_EVENT' | 'NO_ACTIVE_ROOM' | 'AMBIGUOUS_ROOM' | 'INVALID_ROOM_DIRECTORY'

export class RuntimeCommandOutboxRoomDeliveryError extends Error {
    constructor(readonly code: RuntimeCommandOutboxRoomDeliveryErrorCode) {
        super(code)
        this.name = 'RuntimeCommandOutboxRoomDeliveryError'
    }
}

/** Parses the strict host-to-product envelope before it enters product policy. */
export const parseRuntimeCommandOutboxHostEvent = (value: unknown): RuntimeCommandOutboxHostEvent => {
    if (!isRecord(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    const keys = Object.keys(value)
    if (keys.length !== HOST_EVENT_KEYS.size || keys.some((key) => !HOST_EVENT_KEYS.has(key))) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    const fields = new Map<string, unknown>()
    for (const key of HOST_EVENT_KEYS) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
            throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
        }
        fields.set(key, descriptor.value)
    }

    const contractVersion = fields.get('contractVersion')
    const operationId = fields.get('operationId')
    const eventType = fields.get('eventType')
    const aggregateType = fields.get('aggregateType')
    const aggregateId = fields.get('aggregateId')
    const occurredAt = fields.get('occurredAt')
    const rawPayload = fields.get('payload')
    if (
        contractVersion !== 1 ||
        !isUuidV7(operationId) ||
        typeof eventType !== 'string' ||
        !/^[a-z][a-z0-9_.:-]{0,127}$/.test(eventType) ||
        typeof aggregateType !== 'string' ||
        !/^[a-z][a-z0-9_.:-]{0,63}$/.test(aggregateType) ||
        typeof aggregateId !== 'string' ||
        aggregateId.length < 1 ||
        aggregateId.length > 128 ||
        hasControlCharacters(aggregateId) ||
        typeof occurredAt !== 'string' ||
        occurredAt.length > 64 ||
        !Number.isFinite(Date.parse(occurredAt))
    ) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    let payload: RuntimeCommandOutboxPayload
    try {
        payload = validateRuntimeCommandOutboxPayload(rawPayload)
    } catch {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    if (hasOwn(payload, 'runtimeScopeId') || hasOwn(payload, 'roomId')) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    return Object.freeze({
        contractVersion,
        operationId,
        eventType,
        aggregateType,
        aggregateId,
        occurredAt,
        payload
    })
}

interface RuntimeDeliveryScope {
    applicationId: string
    accessMode: 'member' | 'public'
    workspaceId: string | null
    runtimeScopeId: string
}

interface HostEventRuntimeRoom {
    applyRuntimeCommandOutboxEvent: (scopeId: string, event: RuntimeCommandOutboxHostEvent, trustedActorId: string | null) => Promise<void>
}

const colyseusHost: RuntimeCommandOutboxRoomDeliveryHost = {
    query: (conditions) => matchMaker.query(conditions),
    remoteRoomCall: (roomId, method, args) =>
        matchMaker.remoteRoomCall<HostEventRuntimeRoom, 'applyRuntimeCommandOutboxEvent'>(
            roomId,
            method,
            [...args],
            ROOM_DELIVERY_REJECTION_TIMEOUT_MS
        )
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

const parseRuntimeScopeId = (
    value: unknown,
    applicationId: string,
    workspaceId: string | null
): RuntimeDeliveryScope['accessMode'] | null => {
    if (typeof value !== 'string' || value.length > 256) return null

    const parts = value.split(':')
    if (parts.length !== 6) return null

    const [scopeApplicationId, accessMode, workspaceKey, scopeHash, productMarker, productIdentityKey] = parts
    if (
        scopeApplicationId !== applicationId ||
        !isUuidV7(scopeApplicationId) ||
        (accessMode !== 'member' && accessMode !== 'public') ||
        workspaceKey !== (workspaceId ?? 'global') ||
        (workspaceId !== null && !isUuidV7(workspaceKey)) ||
        !SCOPE_HASH_PATTERN.test(scopeHash ?? '') ||
        productMarker !== 'product' ||
        !PRODUCT_IDENTITY_KEY_PATTERN.test(productIdentityKey ?? '')
    ) {
        return null
    }

    return accessMode
}

const readProductDescriptor = (metadata: Record<string, unknown>): ProductRuntimeDescriptor | null => {
    const productId = metadata.productId
    const productVersion = metadata.productVersion
    const protocolVersion = metadata.protocolVersion
    const schemaFingerprint = metadata.schemaFingerprint

    if (
        productId !== MMOOMM_PRODUCT_ID ||
        typeof productVersion !== 'string' ||
        productVersion.trim().length === 0 ||
        productVersion.length > 80 ||
        typeof protocolVersion !== 'number' ||
        !Number.isInteger(protocolVersion) ||
        protocolVersion <= 0 ||
        typeof schemaFingerprint !== 'string' ||
        schemaFingerprint.trim().length === 0 ||
        schemaFingerprint.length > 512
    ) {
        return null
    }

    return {
        productId,
        productVersion: productVersion.trim(),
        protocolVersion,
        schemaFingerprint: schemaFingerprint.trim()
    }
}

const readDeliveryScope = (event: RuntimeCommandOutboxDispatchEvent): RuntimeDeliveryScope => {
    if (!isRecord(event) || hasOwn(event, 'roomId') || !isUuidV7(event.applicationId)) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    const workspaceId = event.workspaceId
    if (workspaceId !== null && !isUuidV7(workspaceId)) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    const payload: unknown = event.payload
    if (!isRecord(payload) || hasOwn(payload, 'roomId')) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    // runtimeScopeId is the only payload field used for routing. Gate arrival
    // payloads already name the destination ship world, so this host-derived
    // pre-command scope deliberately keeps delivery on the source room.
    // Domain payload fields are never inspected or copied to the room.
    const scopeDescriptor = Object.getOwnPropertyDescriptor(payload, 'runtimeScopeId')
    if (!scopeDescriptor || !('value' in scopeDescriptor)) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    const runtimeScopeId: unknown = scopeDescriptor.value
    if (typeof runtimeScopeId !== 'string') throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    const accessMode = parseRuntimeScopeId(runtimeScopeId, event.applicationId, workspaceId)
    if (accessMode === null) throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')

    return { applicationId: event.applicationId, accessMode, workspaceId, runtimeScopeId }
}

const metadataMatchesScope = (metadataValue: unknown, scope: RuntimeDeliveryScope): boolean => {
    if (!isRecord(metadataValue)) return false

    const metadataApplicationId = metadataValue.applicationId
    const metadataAccessMode = metadataValue.accessMode
    const productDescriptor = readProductDescriptor(metadataValue)
    if (!productDescriptor) return false

    const productIdentityKey = scope.runtimeScopeId.split(':')[5]
    return (
        (metadataApplicationId === undefined || metadataApplicationId === scope.applicationId) &&
        (metadataAccessMode === undefined || metadataAccessMode === scope.accessMode) &&
        metadataValue.scopeId === scope.runtimeScopeId &&
        metadataValue.workspaceId === scope.workspaceId &&
        productIdentityKey === productRoomIdentityKey(productDescriptor)
    )
}

const toHostEvent = (event: RuntimeCommandOutboxDispatchEvent): RuntimeCommandOutboxHostEvent => {
    let validatedPayload: RuntimeCommandOutboxPayload
    try {
        validatedPayload = validateRuntimeCommandOutboxPayload(event.payload)
    } catch {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    const payload = Object.fromEntries(
        Object.entries(validatedPayload).filter(([key]) => key !== 'runtimeScopeId' && key !== 'runtimeDestination')
    )
    return parseRuntimeCommandOutboxHostEvent({
        contractVersion: 1,
        operationId: event.operationId,
        eventType: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        occurredAt: event.createdAt,
        payload
    })
}

interface RuntimeDestinationDelivery {
    scope: RuntimeDeliveryScope
    event: RuntimeCommandOutboxHostEvent
}

const parseRuntimeDestinationDelivery = (
    source: RuntimeCommandOutboxDispatchEvent,
    sourceScope: RuntimeDeliveryScope,
    sourceEvent: RuntimeCommandOutboxHostEvent
): RuntimeDestinationDelivery | null => {
    let payload: RuntimeCommandOutboxPayload
    try {
        payload = validateRuntimeCommandOutboxPayload(source.payload)
    } catch {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    if (!hasOwn(payload, 'runtimeDestination')) return null

    const route = payload.runtimeDestination
    if (!isRecord(route) || Object.keys(route).length !== RUNTIME_DESTINATION_KEYS.size) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    const routeKeys = Object.keys(route)
    if (routeKeys.some((key) => !RUNTIME_DESTINATION_KEYS.has(key))) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    const scopeId = route.scopeId
    const accessMode = parseRuntimeScopeId(scopeId, source.applicationId, source.workspaceId)
    if (
        sourceEvent.eventType !== 'mmoomm.gate-transfer.arrived' ||
        sourceEvent.aggregateType !== 'flight_ship' ||
        sourceEvent.payload.shipId !== sourceEvent.aggregateId ||
        typeof scopeId !== 'string' ||
        accessMode !== 'member' ||
        sourceScope.accessMode !== 'member' ||
        scopeId === sourceScope.runtimeScopeId
    ) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    const destinationEvent = parseRuntimeCommandOutboxHostEvent({
        contractVersion: 1,
        operationId: source.operationId,
        eventType: route.eventType,
        aggregateType: route.aggregateType,
        aggregateId: route.aggregateId,
        occurredAt: source.createdAt,
        payload: route.payload
    })
    if (
        destinationEvent.eventType !== 'mmoomm.ship-integrity.updated' ||
        destinationEvent.aggregateType !== 'flight_ship' ||
        destinationEvent.aggregateId !== sourceEvent.aggregateId ||
        destinationEvent.payload.shipId !== sourceEvent.aggregateId ||
        hasOwn(destinationEvent.payload, 'runtimeScopeId') ||
        hasOwn(destinationEvent.payload, 'runtimeDestination') ||
        hasOwn(destinationEvent.payload, 'roomId') ||
        !isValidDestinationShipIntegrityPayload(destinationEvent.payload)
    ) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    return {
        scope: {
            applicationId: source.applicationId,
            accessMode,
            workspaceId: source.workspaceId,
            runtimeScopeId: scopeId
        },
        event: destinationEvent
    }
}

const isValidDestinationShipIntegrityPayload = (payload: RuntimeCommandOutboxPayload): boolean => {
    const position = payload.position
    if (!isRecord(position)) return false
    const positionKeys = Object.keys(position)
    return (
        positionKeys.length === 3 &&
        positionKeys.every((key) => key === 'x' || key === 'y' || key === 'z') &&
        Number.isSafeInteger(payload.revision) &&
        typeof payload.revision === 'number' &&
        payload.revision >= 0 &&
        Number.isSafeInteger(payload.integrity) &&
        typeof payload.integrity === 'number' &&
        payload.integrity >= 0 &&
        Number.isSafeInteger(payload.maxIntegrity) &&
        typeof payload.maxIntegrity === 'number' &&
        payload.maxIntegrity > 0 &&
        payload.integrity <= payload.maxIntegrity &&
        typeof payload.disabled === 'boolean' &&
        Number.isSafeInteger(payload.shipStateVersion) &&
        typeof payload.shipStateVersion === 'number' &&
        payload.shipStateVersion >= 1 &&
        payload.controllerId === null &&
        Number.isSafeInteger(payload.fencingToken) &&
        typeof payload.fencingToken === 'number' &&
        payload.fencingToken >= 1 &&
        payload.expiresAtMs === null &&
        Number.isFinite(position.x) &&
        Number.isFinite(position.y) &&
        Number.isFinite(position.z)
    )
}

const findExactRoomId = async (host: RuntimeCommandOutboxRoomDeliveryHost, scope: RuntimeDeliveryScope): Promise<string> => {
    const rooms = await host.query({ name: FIXED_TICK_SCENE_ROOM_NAME })
    if (!Array.isArray(rooms)) throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_ROOM_DIRECTORY')
    const matches = rooms.filter(
        (room) => isRecord(room) && room.name === FIXED_TICK_SCENE_ROOM_NAME && metadataMatchesScope(room.metadata, scope)
    )
    if (matches.length === 0) throw new RuntimeCommandOutboxRoomDeliveryError('NO_ACTIVE_ROOM')
    if (matches.length !== 1) throw new RuntimeCommandOutboxRoomDeliveryError('AMBIGUOUS_ROOM')
    const roomId = matches[0]?.roomId
    if (typeof roomId !== 'string' || roomId.trim().length === 0) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_ROOM_DIRECTORY')
    }
    return roomId
}

const wait = (delayMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, delayMs))

const findExactDestinationRoomIdWhenReady = async (
    host: RuntimeCommandOutboxRoomDeliveryHost,
    scope: RuntimeDeliveryScope,
    options: RuntimeCommandOutboxRoomDeliveryOptions
): Promise<string> => {
    const maxAttempts = options.destinationRoomMaxAttempts ?? DESTINATION_ROOM_MAX_ATTEMPTS
    const pollIntervalMs = options.destinationRoomPollIntervalMs ?? DESTINATION_ROOM_POLL_INTERVAL_MS
    const waitForNextAttempt = options.wait ?? wait

    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 0 || pollIntervalMs > 1_000) {
        throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            return await findExactRoomId(host, scope)
        } catch (error) {
            if (!(error instanceof RuntimeCommandOutboxRoomDeliveryError) || error.code !== 'NO_ACTIVE_ROOM' || attempt === maxAttempts) {
                throw error
            }
        }
        await waitForNextAttempt(pollIntervalMs)
    }

    throw new RuntimeCommandOutboxRoomDeliveryError('NO_ACTIVE_ROOM')
}

const requiresTrustedActor = (hostEvent: RuntimeCommandOutboxHostEvent): boolean =>
    hostEvent.eventType === 'mmoomm.controller-lease.changed' ||
    hostEvent.eventType === 'mmoomm.production.job.updated' ||
    hostEvent.eventType === 'mmoomm.logistics.shipment.updated' ||
    hostEvent.eventType === 'mmoomm.ship-integrity.updated' ||
    hostEvent.eventType === 'mmoomm.structure-placement.updated' ||
    /^mmoomm\.gate-transfer\.(?:reserved|committed|recovering|arrived|cancelled)$/.test(hostEvent.eventType)

/**
 * Applies one at-least-once host event to the exact authorized room.
 * Missing or ambiguous room matches reject so the existing dispatcher can
 * schedule its bounded retry. A retry re-queries the current room directory;
 * remote query/call failures are intentionally allowed to propagate.
 */
export const createRuntimeCommandOutboxRoomDelivery =
    (
        host: RuntimeCommandOutboxRoomDeliveryHost = colyseusHost,
        options: RuntimeCommandOutboxRoomDeliveryOptions = {}
    ): ((event: RuntimeCommandOutboxDispatchEvent) => Promise<void>) =>
    async (event) => {
        const scope = readDeliveryScope(event)
        const hostEvent = toHostEvent(event)
        const destination = parseRuntimeDestinationDelivery(event, scope, hostEvent)
        const actorRequired = requiresTrustedActor(hostEvent) || Boolean(destination && requiresTrustedActor(destination.event))
        if (actorRequired && (!event.trustedActorId || !ACTOR_UUID_PATTERN.test(event.trustedActorId))) {
            throw new RuntimeCommandOutboxRoomDeliveryError('INVALID_EVENT')
        }

        const trustedActorId = actorRequired ? event.trustedActorId! : null
        let roomId: string
        try {
            roomId = await findExactRoomId(host, scope)
        } catch (error) {
            if (!destination || !(error instanceof RuntimeCommandOutboxRoomDeliveryError) || error.code !== 'NO_ACTIVE_ROOM') {
                throw error
            }
            // On an outbox retry the source client may already have left after
            // receiving the handoff. If the destination room is now active, the
            // durable destination snapshot can finish the operation by itself.
            const destinationRoomId = await findExactRoomId(host, destination.scope)
            await host.remoteRoomCall(destinationRoomId, ROOM_APPLY_HOST_EVENT_METHOD, [
                destination.scope.runtimeScopeId,
                destination.event,
                trustedActorId
            ])
            return
        }
        await host.remoteRoomCall(roomId, ROOM_APPLY_HOST_EVENT_METHOD, [scope.runtimeScopeId, hostEvent, trustedActorId])
        if (destination) {
            // The source event starts the owner handoff. The destination room may only
            // appear after that client reconnects. Re-query briefly so an interactive
            // handoff does not wait for the coarse durable retry interval. If the room
            // never appears, NO_ACTIVE_ROOM still falls back to the outbox retry.
            const destinationRoomId = await findExactDestinationRoomIdWhenReady(host, destination.scope, options)
            await host.remoteRoomCall(destinationRoomId, ROOM_APPLY_HOST_EVENT_METHOD, [
                destination.scope.runtimeScopeId,
                destination.event,
                trustedActorId
            ])
        }
    }
