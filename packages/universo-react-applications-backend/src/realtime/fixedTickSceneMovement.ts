import type { FixedTickMovementState } from '@universo-react/colyseus-server'
import {
    DEFAULT_POSITION,
    type MovementCommandState,
    type MutableShipState,
    type MutableVector3State,
    type RealtimeVector3
} from './fixedTickSceneRoomTypes'

export const assignVector3State = (target: MutableVector3State, source: RealtimeVector3): void => {
    target.x = source.x
    target.y = source.y
    target.z = source.z
}

export const assignMovementState = (target: MutableShipState, source: FixedTickMovementState): void => {
    assignVector3State(target.position, source.position)
    assignVector3State(target.velocity, source.velocity)
    if (source.velocity.x !== 0 || source.velocity.y !== 0 || source.velocity.z !== 0) {
        assignVector3State(target.heading, source.velocity)
    }
    if (source.target) {
        assignVector3State(target.target, source.target)
        target.hasTarget = true
    } else {
        assignVector3State(target.target, DEFAULT_POSITION)
        target.hasTarget = false
    }
    target.speed = source.speed
}

export const resolveBodyRadius = (halfExtents: RealtimeVector3): number => Math.max(Math.abs(halfExtents.x), Math.abs(halfExtents.z))

export const createStoppedCommandState = (): MovementCommandState => ({ type: 'stop', objectId: '' })

export const assignMovementCommandState = (target: MutableShipState, source: MovementCommandState): void => {
    target.currentCommand = source.type
    target.currentCommandObjectId = source.objectId
}

export const cloneMovementVector = (source: RealtimeVector3): RealtimeVector3 => ({ x: source.x, y: source.y, z: source.z })

export const cloneMovementState = (source: FixedTickMovementState): FixedTickMovementState => ({
    position: cloneMovementVector(source.position),
    velocity: cloneMovementVector(source.velocity),
    target: source.target ? cloneMovementVector(source.target) : null,
    speed: source.speed
})

export const stopMovementAt = (position: RealtimeVector3): FixedTickMovementState => ({
    position: cloneMovementVector(position),
    velocity: { x: 0, y: 0, z: 0 },
    target: null,
    speed: 0
})

export const resolveMovementHeading = (movement: FixedTickMovementState, fallback: RealtimeVector3): RealtimeVector3 => {
    if (movement.velocity.x !== 0 || movement.velocity.y !== 0 || movement.velocity.z !== 0) {
        return cloneMovementVector(movement.velocity)
    }
    if (movement.target) {
        return {
            x: movement.target.x - movement.position.x,
            y: movement.target.y - movement.position.y,
            z: movement.target.z - movement.position.z
        }
    }
    return cloneMovementVector(fallback)
}
