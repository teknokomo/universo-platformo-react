import { isUuidV7 } from '@universo-react/utils'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import type { EnqueueRuntimeCommandOutboxEventInput, RuntimeCommandOutboxPayload } from '../realtime/runtimeCommandOutboxStore'
import { describeFlightContextForRuntimeScope } from './runtimeFlightRoomBridge'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import { loadMmoommShipIntegrityRuntimeSnapshot } from './runtimeMmoommShipIntegrityCommandService'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import {
    commandConflict,
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readFieldString,
    readFiniteNumber,
    readOptionalNumber,
    readString,
    type PlainRecord
} from './runtimeMmoommCommandSupport'

const LEASE_DURATION_MS = 15_000

const MAX_IDENTIFIER_LENGTH = 128

type GateTransferStatus = 'reserved' | 'committed' | 'recovering' | 'arrived' | 'cancelled'

export const mapStoreError = (error: unknown): never => {
    if (!(error instanceof MmoommDomainStoreError)) throw error
    if (error.code === 'ROW_NOT_FOUND' || error.code === 'OBJECT_UNAVAILABLE') {
        throw new UpdateFailure(404, { error: 'Runtime object or row was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
    }
    if (error.code === 'ROW_AMBIGUOUS' || error.code === 'ROW_CONFLICT') return commandConflict()
    return commandUnavailable()
}

const assertShipWorld = async (store: ReturnType<typeof createMmoommDomainStore>, ship: MmoommDomainRow): Promise<string> => {
    const worldId = readFieldString(ship, 'WorldId')
    if (!isUuidV7(worldId)) commandUnavailable()
    try {
        await store.findById(OBJECTS.world, worldId, false)
    } catch (error) {
        return mapStoreError(error)
    }
    return worldId
}

const resolveGatePair = async (
    store: ReturnType<typeof createMmoommDomainStore>,
    ship: MmoommDomainRow,
    sourceGateId: string,
    destinationGateId: string,
    requireShipAtSource = true
): Promise<{
    source: MmoommDomainRow
    destination: MmoommDomainRow
    sourceWorldId: string
    destinationWorldId: string
}> => {
    const shipWorldId = await assertShipWorld(store, ship)
    let source: MmoommDomainRow
    let destination: MmoommDomainRow
    try {
        const gateRows = await Promise.all([
            store.findById(OBJECTS.gate, sourceGateId, false),
            store.findById(OBJECTS.gate, destinationGateId, false)
        ])
        ;[source, destination] = gateRows
    } catch (error) {
        return mapStoreError(error)
    }
    const sourceWorldId = readFieldString(source, 'WorldId')
    const destinationWorldId = readFieldString(destination, 'WorldId')
    if (
        (requireShipAtSource && sourceWorldId !== shipWorldId) ||
        readFieldString(source, 'DestinationWorldId') !== destinationWorldId ||
        readFieldString(destination, 'DestinationWorldId') !== sourceWorldId ||
        readFieldString(source, 'RouteCode') !== readFieldString(destination, 'RouteCode')
    ) {
        commandConflict()
    }
    return { source, destination, sourceWorldId, destinationWorldId }
}

const readTransfer = (row: MmoommDomainRow): PlainRecord => {
    const transferId = row.id
    const shipId = readFieldString(row, 'ShipId')
    const ownerUserId = readFieldString(row, 'OwnerUserId')
    const sourceWorldId = readFieldString(row, 'SourceWorldId')
    const sourceGateId = readFieldString(row, 'SourceGateId')
    const destinationWorldId = readFieldString(row, 'DestinationWorldId')
    const destinationGateId = readFieldString(row, 'DestinationGateId')
    const status = readFieldString(row, 'Status') as GateTransferStatus
    const reservedAtMs = readFieldNumber(row, 'ReservedAtMs')
    if (
        !isUuidV7(transferId) ||
        !isUuidV7(shipId) ||
        !isUuidV7(sourceWorldId) ||
        !isUuidV7(sourceGateId) ||
        !isUuidV7(destinationWorldId) ||
        !isUuidV7(destinationGateId)
    ) {
        commandUnavailable()
    }
    if (!['reserved', 'committed', 'recovering', 'arrived', 'cancelled'].includes(status)) commandUnavailable()
    return {
        transferId,
        shipId,
        ownerUserId,
        sourceWorldId,
        sourceGateId,
        destinationWorldId,
        destinationGateId,
        status,
        reservedAtMs,
        ...(readOptionalNumber(row.fields.CommittedAtMs) !== undefined
            ? { committedAtMs: readOptionalNumber(row.fields.CommittedAtMs) }
            : {}),
        ...(readOptionalNumber(row.fields.RecoveringAtMs) !== undefined
            ? { recoveringAtMs: readOptionalNumber(row.fields.RecoveringAtMs) }
            : {}),
        ...(readOptionalNumber(row.fields.ArrivedAtMs) !== undefined ? { arrivedAtMs: readOptionalNumber(row.fields.ArrivedAtMs) } : {}),
        ...(readOptionalNumber(row.fields.CancelledAtMs) !== undefined
            ? { cancelledAtMs: readOptionalNumber(row.fields.CancelledAtMs) }
            : {})
    }
}

const transferFields = (transfer: PlainRecord): PlainRecord => ({
    ShipId: transfer.shipId,
    OwnerUserId: transfer.ownerUserId,
    SourceWorldId: transfer.sourceWorldId,
    SourceGateId: transfer.sourceGateId,
    DestinationWorldId: transfer.destinationWorldId,
    DestinationGateId: transfer.destinationGateId,
    Status: transfer.status,
    ReservedAtMs: transfer.reservedAtMs,
    CommittedAtMs: transfer.committedAtMs ?? null,
    RecoveringAtMs: transfer.recoveringAtMs ?? null,
    ArrivedAtMs: transfer.arrivedAtMs ?? null,
    CancelledAtMs: transfer.cancelledAtMs ?? null
})

const parseTransition = (value: unknown): { changed: boolean; hostCommands: PlainRecord[]; state: PlainRecord; transfer?: PlainRecord } => {
    if (!isPlainRecord(value) || typeof value.ok !== 'boolean') return commandUnavailable()
    if (value.ok === false) return commandConflict()
    if (typeof value.changed !== 'boolean' || !Array.isArray(value.hostCommands) || !isPlainRecord(value.state)) {
        return commandUnavailable()
    }
    const hostCommands = value.hostCommands.filter(isPlainRecord)
    if (hostCommands.length !== value.hostCommands.length) return commandUnavailable()
    if ((value.changed && hostCommands.length !== 1) || (!value.changed && hostCommands.length !== 0)) return commandUnavailable()
    return {
        changed: value.changed,
        hostCommands,
        state: value.state,
        ...(isPlainRecord(value.transfer) ? { transfer: value.transfer } : {})
    }
}

type LeaseHostCommand = PlainRecord & { expectedState: PlainRecord; nextState: PlainRecord }

const parseLeaseCommand = (value: unknown): LeaseHostCommand => {
    if (
        !isPlainRecord(value) ||
        value.type !== 'compare_and_set_controller_lease' ||
        !isPlainRecord(value.expectedState) ||
        !isPlainRecord(value.nextState)
    ) {
        return commandUnavailable()
    }
    return value as LeaseHostCommand
}

const leaseFields = (state: PlainRecord): PlainRecord => {
    const fencingToken = readFiniteNumber(state.fencingToken)
    if (fencingToken === null || !Number.isSafeInteger(fencingToken) || fencingToken < 0 || !isUuidV7(state.shipId)) {
        return commandUnavailable()
    }
    const lease = state.lease
    if (lease === null) {
        return {
            ControllerId: null,
            ControllerFencingToken: fencingToken,
            ControllerAcquiredAtMs: null,
            ControllerExpiresAtMs: null,
            ControllerRenewedAtMs: null
        }
    }
    if (!isPlainRecord(lease)) return commandUnavailable()
    if (typeof lease.controllerId !== 'string' || !lease.controllerId || lease.controllerId.length > MAX_IDENTIFIER_LENGTH) {
        return commandUnavailable()
    }
    const acquiredAtMs = readFiniteNumber(lease.acquiredAtMs)
    const expiresAtMs = readFiniteNumber(lease.expiresAtMs)
    const lastRenewedAtMs = readOptionalNumber(lease.lastRenewedAtMs)
    if (
        acquiredAtMs === null ||
        expiresAtMs === null ||
        expiresAtMs <= acquiredAtMs ||
        (lastRenewedAtMs !== undefined && lastRenewedAtMs < acquiredAtMs)
    ) {
        return commandUnavailable()
    }
    return {
        ControllerId: lease.controllerId,
        ControllerFencingToken: fencingToken,
        ControllerAcquiredAtMs: acquiredAtMs,
        ControllerExpiresAtMs: expiresAtMs,
        ControllerRenewedAtMs: lastRenewedAtMs ?? null
    }
}

export const buildEvent = (
    context: MmoommRuntimeCommandContext,
    operationId: string,
    shipId: string,
    eventType: string,
    payload: RuntimeCommandOutboxPayload
): EnqueueRuntimeCommandOutboxEventInput => ({
    operationId,
    applicationId: context.applicationId,
    workspaceId: context.workspaceId,
    aggregateType: 'flight_ship',
    aggregateId: shipId,
    eventType,
    payload: { ...payload, runtimeScopeId: context.runtimeScopeId }
})

export const createOrReadShip = async (
    store: ReturnType<typeof createMmoommDomainStore>,
    context: MmoommRuntimeCommandContext,
    shipId?: string
): Promise<{ row: MmoommDomainRow; worldId: string }> => {
    const row = await ensureMmoommStarterShip(store, context, shipId)
    const worldId = await assertShipWorld(store, row)
    return { row, worldId }
}

export const executeControllerCommand = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const { store, policy, context, command, payload, nowMs } = params
    let { row: ship } = await createOrReadShip(store, context, typeof payload.shipId === 'string' ? payload.shipId : undefined)
    const integrity = await loadMmoommShipIntegrityRuntimeSnapshot({
        domain: store,
        context,
        policy,
        shipRow: ship,
        expectedShipId: ship.id,
        nowMs
    })
    ship = await store.findById(OBJECTS.ship, ship.id, true)
    if (readString(ship.fields.ActiveTransferId)) commandConflict()
    const ownerUserId = readFieldString(ship, 'OwnerUserId')
    if (ownerUserId !== context.actorId) commandConflict()
    const fencingToken = readFieldNumber(ship, 'ControllerFencingToken', 0)
    const controllerId = readString(ship.fields.ControllerId)
    const acquiredAtMs = readOptionalNumber(ship.fields.ControllerAcquiredAtMs)
    const expiresAtMs = readOptionalNumber(ship.fields.ControllerExpiresAtMs)
    const lastRenewedAtMs = readOptionalNumber(ship.fields.ControllerRenewedAtMs)
    let lease: PlainRecord | null = null
    if (controllerId !== null) {
        if (acquiredAtMs === undefined || expiresAtMs === undefined || fencingToken < 1) commandUnavailable()
        lease = {
            controllerId,
            ownerUserId,
            fencingToken,
            acquiredAtMs,
            expiresAtMs,
            ...(lastRenewedAtMs !== undefined ? { lastRenewedAtMs } : {})
        }
    } else if (acquiredAtMs !== undefined || expiresAtMs !== undefined || lastRenewedAtMs !== undefined) {
        commandUnavailable()
    }

    const state = policy.createMmoommControllerLeaseState({ shipId: ship.id, ownerUserId, fencingToken, lease })
    const transitionValue = policy.transitionMmoommControllerLease(state, {
        type: command.commandName.slice('mmoomm.control.'.length),
        ship: { shipId: ship.id, ownerUserId },
        actorUserId: context.actorId,
        controllerId: payload.controllerId,
        ...(command.commandName === 'mmoomm.control.acquire' ? {} : { fencingToken: payload.fencingToken }),
        nowMs,
        ...(command.commandName === 'mmoomm.control.revoke' ? {} : { leaseDurationMs: LEASE_DURATION_MS })
    })
    if (
        command.commandName === 'mmoomm.control.acquire' &&
        isPlainRecord(transitionValue) &&
        transitionValue.ok === false &&
        transitionValue.code === 'LEASE_HELD' &&
        isPlainRecord(transitionValue.state) &&
        isPlainRecord(transitionValue.state.lease)
    ) {
        const leaseExpiresAtMs = readFiniteNumber(transitionValue.state.lease.expiresAtMs)
        if (leaseExpiresAtMs !== null && leaseExpiresAtMs > nowMs) {
            throw new UpdateFailure(409, {
                error: 'Ship control is held by another controller',
                code: 'RUNTIME_MMOOMM_CONTROL_LEASE_HELD',
                details: { retryAfterMs: leaseExpiresAtMs - nowMs }
            })
        }
    }
    const transition = parseTransition(transitionValue)
    if (!transition.changed) {
        return {
            response: commandResponse(command.operationId, {
                shipId: ship.id,
                controllerId,
                fencingToken,
                leaseExpiresAtMs: expiresAtMs ?? null
            })
        }
    }
    const hostCommand = parseLeaseCommand(transition.hostCommands[0])
    const expectedState = hostCommand.expectedState
    const nextState = hostCommand.nextState
    if (
        expectedState.shipId !== ship.id ||
        expectedState.ownerUserId !== ownerUserId ||
        readFiniteNumber(expectedState.fencingToken) !== fencingToken ||
        nextState.shipId !== ship.id ||
        nextState.ownerUserId !== ownerUserId
    ) {
        return commandUnavailable()
    }
    const changedShip = await store.update({
        codename: OBJECTS.ship,
        rowId: ship.id,
        expectedVersion: ship.version,
        values: leaseFields(nextState)
    })
    const nextLease = isPlainRecord(nextState.lease) ? nextState.lease : null
    const nextFencingToken = readFiniteNumber(nextState.fencingToken)
    if (nextFencingToken === null) return commandUnavailable()
    const leaseControllerId = nextLease ? readString(nextLease.controllerId) : null
    const leaseExpiresAtMs = nextLease ? readFiniteNumber(nextLease.expiresAtMs) : null
    if (nextLease && (!leaseControllerId || leaseExpiresAtMs === null)) return commandUnavailable()
    const eventPayload: RuntimeCommandOutboxPayload = {
        shipId: ship.id,
        shipStateVersion: changedShip.version,
        controllerId: leaseControllerId,
        fencingToken: nextFencingToken,
        expiresAtMs: leaseExpiresAtMs,
        integrityRevision: integrity.revision,
        integrity: integrity.integrity,
        maxIntegrity: integrity.maxIntegrity,
        disabled: integrity.disabled,
        position: {
            x: readFieldNumber(changedShip, 'PositionX'),
            y: readFieldNumber(changedShip, 'PositionY'),
            z: readFieldNumber(changedShip, 'PositionZ')
        }
    }
    return {
        response: commandResponse(command.operationId, {
            shipId: changedShip.id,
            controllerId: leaseControllerId,
            fencingToken: nextFencingToken,
            leaseExpiresAtMs
        }),
        outboxEvent: buildEvent(context, command.operationId, ship.id, 'mmoomm.controller-lease.changed', eventPayload)
    }
}

export const executeGateCommand = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const { store, policy, context, command, payload, nowMs } = params
    const shipId = typeof payload.shipId === 'string' ? payload.shipId : undefined
    const { row: ship, worldId } = await createOrReadShip(store, context, shipId)
    const actorUserId = readFieldString(ship, 'OwnerUserId')
    if (actorUserId !== context.actorId) commandConflict()
    const activeTransferId = readString(ship.fields.ActiveTransferId)
    let transferRow: MmoommDomainRow | null = null
    let transferSnapshot: PlainRecord | null = null
    const reserve = command.commandName === 'mmoomm.gate.reserve'
    const transferId = reserve ? command.operationId : typeof payload.transferId === 'string' ? payload.transferId : ''
    if (!isUuidV7(transferId)) commandConflict()
    if (!reserve) {
        try {
            transferRow = await store.findById(OBJECTS.transfer, transferId)
            transferSnapshot = readTransfer(transferRow)
        } catch (error) {
            return mapStoreError(error)
        }
        if (!transferSnapshot) return commandUnavailable()
        if (transferSnapshot.shipId !== ship.id || transferSnapshot.ownerUserId !== actorUserId) commandConflict()
        if (activeTransferId !== transferId && transferSnapshot.status !== 'arrived' && transferSnapshot.status !== 'cancelled') {
            commandConflict()
        }
    } else if (activeTransferId !== null) {
        commandConflict()
    }

    let sourceGate: MmoommDomainRow
    let destinationGate: MmoommDomainRow
    let sourceWorldId: string
    let destinationWorldId: string
    if (reserve) {
        const pair = await resolveGatePair(store, ship, String(payload.sourceGateId), String(payload.destinationGateId))
        ;({ source: sourceGate, destination: destinationGate, sourceWorldId, destinationWorldId } = pair)
        const controllerId = readString(ship.fields.ControllerId)
        const controllerFencingToken = readFiniteNumber(ship.fields.ControllerFencingToken)
        const controllerExpiresAtMs = readFiniteNumber(ship.fields.ControllerExpiresAtMs)
        if (
            !controllerId ||
            controllerFencingToken === null ||
            !Number.isSafeInteger(controllerFencingToken) ||
            controllerFencingToken < 1 ||
            controllerExpiresAtMs === null ||
            !Number.isSafeInteger(controllerExpiresAtMs) ||
            controllerExpiresAtMs <= nowMs
        ) {
            commandConflict()
        }
        const flightContext = await describeFlightContextForRuntimeScope(
            context.applicationId,
            context.actorId,
            context.workspaceId,
            context.runtimeScopeId
        )
        if (flightContext === null) return commandConflict()
        const gatePosition = {
            x: readFieldNumber(sourceGate, 'PositionX'),
            y: readFieldNumber(sourceGate, 'PositionY'),
            z: readFieldNumber(sourceGate, 'PositionZ')
        }
        const gateInteractionRange = readFieldNumber(sourceGate, 'InteractionRange')
        const distanceToGate = Math.hypot(
            flightContext.position.x - gatePosition.x,
            flightContext.position.y - gatePosition.y,
            flightContext.position.z - gatePosition.z
        )
        if (
            !Number.isFinite(distanceToGate) ||
            !Number.isFinite(gateInteractionRange) ||
            gateInteractionRange <= 0 ||
            distanceToGate > gateInteractionRange
        ) {
            commandConflict()
        }
    } else {
        const persistedTransfer = transferSnapshot
        if (!persistedTransfer) return commandUnavailable()
        const pair = await resolveGatePair(
            store,
            ship,
            String(persistedTransfer.sourceGateId),
            String(persistedTransfer.destinationGateId),
            persistedTransfer.status !== 'arrived'
        )
        ;({ source: sourceGate, destination: destinationGate, sourceWorldId, destinationWorldId } = pair)
        if (
            sourceWorldId !== persistedTransfer.sourceWorldId ||
            destinationWorldId !== persistedTransfer.destinationWorldId ||
            (worldId !== persistedTransfer.sourceWorldId && persistedTransfer.status !== 'arrived')
        ) {
            commandConflict()
        }
    }

    const state = policy.createMmoommGateTransferState()
    const transferState = transferSnapshot ? { transfers: [transferSnapshot] } : state
    // The persisted ship remains in the source world until this command commits.
    // The destination value is safe for the pure policy because it comes from
    // the host-validated reciprocal gate pair above, not from client input.
    const policyShipWorldId = command.commandName === 'mmoomm.gate.arrive' ? destinationWorldId : worldId
    const transition = parseTransition(
        policy.transitionMmoommGateTransfer(
            transferState,
            reserve
                ? {
                      type: 'reserve',
                      transferId,
                      actorUserId,
                      ship: { shipId: ship.id, ownerUserId: actorUserId, worldId },
                      sourceWorldId,
                      sourceGate: { gateId: sourceGate.id, worldId: sourceWorldId },
                      destinationWorldId,
                      destinationGate: { gateId: destinationGate.id, worldId: destinationWorldId },
                      nowMs
                  }
                : {
                      type: command.commandName.slice('mmoomm.gate.'.length),
                      transferId,
                      actorUserId,
                      ship: { shipId: ship.id, ownerUserId: actorUserId, worldId: policyShipWorldId },
                      nowMs
                  }
        )
    )
    if (!transition.transfer) return commandConflict()
    if (!transition.changed) {
        return {
            response: commandResponse(command.operationId, {
                transferId,
                shipId: ship.id,
                status: transferSnapshot?.status ?? transition.transfer.status
            })
        }
    }
    const hostCommand = transition.hostCommands[0]
    if (
        hostCommand.type !== 'compare_and_set_transfer' ||
        (hostCommand.expectedStatus ?? null) !== (transferSnapshot?.status ?? null) ||
        !isPlainRecord(hostCommand.transfer) ||
        hostCommand.transfer.transferId !== transferId ||
        hostCommand.transfer.shipId !== ship.id
    ) {
        return commandUnavailable()
    }

    const changedTransfer = transferFields(hostCommand.transfer)
    let changedTransferRow: MmoommDomainRow
    if (reserve) {
        changedTransferRow = await store.insert({ codename: OBJECTS.transfer, rowId: transferId, values: changedTransfer })
    } else if (transferRow) {
        changedTransferRow = await store.update({
            codename: OBJECTS.transfer,
            rowId: transferRow.id,
            expectedVersion: transferRow.version,
            values: changedTransfer
        })
    } else {
        return commandUnavailable()
    }

    let changedShip = ship
    const transferStatus = hostCommand.transfer.status as GateTransferStatus
    const shipValues: PlainRecord = {}
    let controllerLeaseRevocationFencingToken: number | undefined
    if (reserve) shipValues.ActiveTransferId = transferId
    if (transferStatus === 'arrived') {
        const fencingToken = readFieldNumber(ship, 'ControllerFencingToken', 0)
        if (!Number.isSafeInteger(fencingToken) || fencingToken < 0 || fencingToken >= Number.MAX_SAFE_INTEGER) {
            return commandUnavailable()
        }
        shipValues.WorldId = destinationWorldId
        shipValues.PositionX = readFieldNumber(destinationGate, 'PositionX')
        shipValues.PositionY = readFieldNumber(destinationGate, 'PositionY')
        shipValues.PositionZ = readFieldNumber(destinationGate, 'PositionZ')
        shipValues.ActiveTransferId = null
        shipValues.ControllerId = null
        shipValues.ControllerFencingToken = fencingToken + 1
        shipValues.ControllerAcquiredAtMs = null
        shipValues.ControllerExpiresAtMs = null
        shipValues.ControllerRenewedAtMs = null
        controllerLeaseRevocationFencingToken = fencingToken + 1
    } else if (transferStatus === 'cancelled') {
        shipValues.ActiveTransferId = null
    }
    if (Object.keys(shipValues).length > 0) {
        changedShip = await store.update({
            codename: OBJECTS.ship,
            rowId: ship.id,
            expectedVersion: ship.version,
            values: shipValues
        })
    }

    const safeTransfer = {
        transferId,
        shipId: ship.id,
        sourceWorldId,
        sourceGateId: sourceGate.id,
        destinationWorldId,
        destinationGateId: destinationGate.id,
        status: transferStatus
    }
    let destinationRoomEvent: MmoommRuntimeCommandExecution['destinationRoomEvent']
    if (transferStatus === 'arrived') {
        const integrity = await loadMmoommShipIntegrityRuntimeSnapshot({
            domain: store,
            context,
            policy,
            shipRow: changedShip,
            expectedShipId: changedShip.id,
            nowMs
        })
        const fencingToken = controllerLeaseRevocationFencingToken
        if (fencingToken === undefined) return commandUnavailable()
        destinationRoomEvent = {
            aggregateType: 'flight_ship',
            aggregateId: changedShip.id,
            eventType: 'mmoomm.ship-integrity.updated',
            payload: {
                shipId: changedShip.id,
                revision: integrity.revision,
                integrity: integrity.integrity,
                maxIntegrity: integrity.maxIntegrity,
                disabled: integrity.disabled,
                shipStateVersion: changedShip.version,
                controllerId: null,
                fencingToken,
                expiresAtMs: null,
                position: {
                    x: readFieldNumber(changedShip, 'PositionX'),
                    y: readFieldNumber(changedShip, 'PositionY'),
                    z: readFieldNumber(changedShip, 'PositionZ')
                }
            }
        }
    }
    return {
        response: commandResponse(command.operationId, safeTransfer),
        outboxEvent: buildEvent(context, command.operationId, ship.id, `mmoomm.gate-transfer.${transferStatus}`, {
            ...safeTransfer,
            shipStateVersion: changedShip.version,
            transferVersion: changedTransferRow.version,
            shipWorldId: readFieldString(changedShip, 'WorldId'),
            positionX: readFieldNumber(changedShip, 'PositionX'),
            positionY: readFieldNumber(changedShip, 'PositionY'),
            positionZ: readFieldNumber(changedShip, 'PositionZ'),
            ...(controllerLeaseRevocationFencingToken !== undefined
                ? { controllerLeaseRevocation: { fencingToken: controllerLeaseRevocationFencingToken } }
                : {})
        }),
        ...(destinationRoomEvent ? { destinationRoomEvent } : {})
    }
}
