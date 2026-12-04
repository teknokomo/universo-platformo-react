import { applyMoveToPointIntent, applyStopIntent, stepFixedTickMovement } from '@universo-react/colyseus-server'
import type { FixedTickSceneRoomOptions, MovementIntent, MutableFixedTickSceneState, ShipRuntime } from './fixedTickSceneRoomTypes'
import {
    assignMovementCommandState,
    assignMovementState,
    assignVector3State,
    createStoppedCommandState,
    resolveBodyRadius,
    resolveMovementHeading
} from './fixedTickSceneMovement'

export const MAX_GENERIC_FORWARD_INPUT_SEQ_WINDOW = 32

export interface FixedTickSceneSimulationContext {
    roomOptions: FixedTickSceneRoomOptions
    ships: Map<string, ShipRuntime>
    state: MutableFixedTickSceneState
}

const applyGenericIntent = (runtime: ShipRuntime, intent: MovementIntent, roomOptions: FixedTickSceneRoomOptions): void => {
    if (intent.type === 'stop') {
        runtime.movement = applyStopIntent(runtime.movement)
        runtime.currentCommand = createStoppedCommandState()
        return
    }
    if (intent.type === 'move_to_point' && intent.target) {
        runtime.movement = applyMoveToPointIntent(runtime.movement, intent.target)
        runtime.currentCommand = { type: 'move_to_point', objectId: '' }
        return
    }
    if (intent.type === 'move_to_object') {
        const objectId = intent.objectId ?? ''
        const target = Object.prototype.hasOwnProperty.call(roomOptions.targetObjects, objectId)
            ? roomOptions.targetObjects[objectId]
            : undefined
        if (target) {
            runtime.movement = applyMoveToPointIntent(runtime.movement, target)
            runtime.currentCommand = { type: 'move_to_object', objectId }
        }
    }
}

/** Advances generic point movement; Product rooms delegate their complete tick policy through the adapter. */
export const stepFixedTickSceneSimulation = (context: FixedTickSceneSimulationContext, deltaMs: number): void => {
    const { roomOptions, ships, state } = context
    state.serverTick += 1
    const lastProcessedInputSeqByShip = new Map<string, number>()

    for (const runtime of ships.values()) {
        let lastProcessedInputSeq = state.ships.get(runtime.shipId)?.lastProcessedInputSeq ?? 0
        const queued = runtime.inputQueue.splice(0).sort((left, right) => left.seq - right.seq)
        for (const intent of queued) {
            if (intent.seq <= lastProcessedInputSeq) continue
            if (intent.seq > lastProcessedInputSeq + MAX_GENERIC_FORWARD_INPUT_SEQ_WINDOW) {
                runtime.inputQueue = []
                break
            }
            applyGenericIntent(runtime, intent, roomOptions)
            lastProcessedInputSeq = intent.seq
        }
        lastProcessedInputSeqByShip.set(runtime.shipId, lastProcessedInputSeq)
    }

    for (const runtime of ships.values()) {
        const result = stepFixedTickMovement(runtime.movement, deltaMs / 1000, {
            cruiseSpeed: roomOptions.cruiseSpeed,
            acceleration: roomOptions.acceleration,
            deceleration: roomOptions.deceleration,
            arrivalRadius: roomOptions.arrivalRadius,
            bodyRadius: resolveBodyRadius(roomOptions.controlledHalfExtents),
            controlledHalfExtents: roomOptions.controlledHalfExtents
        })
        runtime.movement = result.state
        runtime.heading = resolveMovementHeading(runtime.movement, runtime.heading)
        if (result.arrived || result.blocked || !runtime.movement.target) {
            runtime.currentCommand = createStoppedCommandState()
        }

        const shipState = state.ships.get(runtime.shipId)
        if (shipState) {
            assignMovementState(shipState, runtime.movement)
            assignVector3State(shipState.heading, runtime.heading)
            assignMovementCommandState(shipState, runtime.currentCommand)
            shipState.lastProcessedInputSeq = lastProcessedInputSeqByShip.get(runtime.shipId) ?? shipState.lastProcessedInputSeq
            shipState.lastServerTick = state.serverTick
        }
    }
}
