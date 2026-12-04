export interface ProductSimulationVector3 {
    x: number
    y: number
    z: number
}

export interface ProductSimulationAabb {
    center: ProductSimulationVector3
    halfExtents: ProductSimulationVector3
}

export interface ProductSimulationOccupiedEntity {
    position: ProductSimulationVector3
    radius: number
    halfExtents?: ProductSimulationVector3
    heading?: ProductSimulationVector3
}

export interface ProductSimulationOccupiedSphere extends ProductSimulationOccupiedEntity {
    code: string
}

export interface ProductSimulationMovementState {
    position: ProductSimulationVector3
    velocity: ProductSimulationVector3
    target: ProductSimulationVector3 | null
    speed: number
}

export interface ProductSimulationMovementCommand {
    type: 'move_to_point' | 'move_to_object' | 'stop'
    objectId: string
}

export interface ProductSimulationShipRuntime {
    shipId: string
    movement: ProductSimulationMovementState
    heading: ProductSimulationVector3
    currentCommand: ProductSimulationMovementCommand
    inputQueue: ProductMovementIntent[]
    reconnectingUntil: number | null
}

export interface ProductSimulationShipState {
    shipId: string
    currentCommand: string
    currentCommandObjectId: string
    lastProcessedInputSeq: number
    lastServerTick: number
    position: ProductSimulationVector3
    velocity: ProductSimulationVector3
    heading: ProductSimulationVector3
    target: ProductSimulationVector3
    hasTarget: boolean
    speed: number
}

export interface ProductSimulationState {
    ships: {
        get(shipId: string): ProductSimulationShipState | undefined
    }
    serverTick: number
}

export interface ProductRoomSimulationOptions {
    initialPosition: ProductSimulationVector3
    targetObjects: Readonly<Record<string, ProductSimulationVector3>>
    guardBoxes: readonly ProductSimulationAabb[]
    occupiedSpheres: readonly ProductSimulationOccupiedSphere[]
    controlledHalfExtents: ProductSimulationVector3
    spawnSafetyMargin: number
    spawnMaxAttempts: number
    spawnRingSpacing: number
    cruiseSpeed: number
    acceleration: number
    deceleration: number
    arrivalRadius: number
}

export interface ProductSimulationSpawnSearchOptions {
    origin: ProductSimulationVector3
    blockers?: readonly ProductSimulationAabb[]
    occupiedEntities?: readonly ProductSimulationOccupiedEntity[]
    bodyRadius: number
    safetyMargin: number
    maxAttempts: number
    ringSpacing: number
}

export interface ProductSimulationMovementOptions {
    cruiseSpeed: number
    acceleration: number
    deceleration: number
    arrivalRadius: number
    guards: readonly ProductSimulationAabb[]
    occupiedEntities: readonly ProductSimulationOccupiedEntity[]
    bodyRadius: number
    controlledHalfExtents: ProductSimulationVector3
}

export interface ProductSimulationMovementResult {
    state: ProductSimulationMovementState
    arrived: boolean
    blocked: boolean
}

export interface ProductSimulationSweptContactOptions {
    leftFrom: ProductSimulationVector3
    leftTo: ProductSimulationVector3
    leftHalfExtents: ProductSimulationVector3
    leftHeading: ProductSimulationVector3
    rightFrom: ProductSimulationVector3
    rightTo: ProductSimulationVector3
    rightHalfExtents: ProductSimulationVector3
    rightHeading: ProductSimulationVector3
}

export interface ProductSimulationSweptContact {
    left: ProductSimulationVector3
    right: ProductSimulationVector3
    contactTime: number
}

export interface ProductRoomMovementPrimitives {
    applyMoveToPointIntent(state: ProductSimulationMovementState, target: ProductSimulationVector3): ProductSimulationMovementState
    applyStopIntent(state: ProductSimulationMovementState): ProductSimulationMovementState
    createStoppedMovementState(position: ProductSimulationVector3): ProductSimulationMovementState
    findFreeSpawnPosition(options: ProductSimulationSpawnSearchOptions): ProductSimulationVector3 | null
    resolveSafeTargetOutsideGuards(
        from: ProductSimulationVector3,
        target: ProductSimulationVector3,
        guards: readonly ProductSimulationAabb[],
        controlledHalfExtents: ProductSimulationVector3,
        clearance: number
    ): ProductSimulationVector3
    resolveSafeTargetOutsideOccupiedEntities(
        from: ProductSimulationVector3,
        target: ProductSimulationVector3,
        occupiedEntities: readonly ProductSimulationOccupiedEntity[],
        controlledHalfExtents: ProductSimulationVector3,
        bodyRadius: number
    ): ProductSimulationVector3
    stepFixedTickMovement(
        state: ProductSimulationMovementState,
        deltaSeconds: number,
        options: ProductSimulationMovementOptions
    ): ProductSimulationMovementResult
    orientedBodyBoxesOverlap(
        leftPosition: ProductSimulationVector3,
        leftHalfExtents: ProductSimulationVector3,
        leftHeading: ProductSimulationVector3,
        rightPosition: ProductSimulationVector3,
        rightHalfExtents: ProductSimulationVector3,
        rightHeading: ProductSimulationVector3
    ): boolean
    resolveSweptOrientedBodyContact(options: ProductSimulationSweptContactOptions): ProductSimulationSweptContact | null
}

export interface ProductRoomSimulationTick {
    ships: Map<string, ProductSimulationShipRuntime>
    state: ProductSimulationState
    deltaMs: number
}

export interface ProductRoomSimulationPolicy {
    resolveSpawnPosition(ships: ReadonlyMap<string, ProductSimulationShipRuntime>): ProductSimulationVector3 | null
    simulateTick(tick: ProductRoomSimulationTick): void
}

export interface ProductMovementIntent {
    type: 'move_to_point' | 'move_to_object' | 'stop'
    seq: number
    target?: ProductSimulationVector3
    objectId?: string
}
