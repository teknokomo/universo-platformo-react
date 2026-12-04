import type { ProductSchemaClasses } from './productRuntimeAdapterTypes'
import type { MutableFixedTickSceneState, MutableShipState, MutableVector3State } from './fixedTickSceneRoomTypes'

/** Generic fallback Schema; product rooms replace it through the verified adapter. */
export const createFixedTickSchemaClasses = (
    SchemaBase: new () => object,
    MapSchemaBase: new () => MutableFixedTickSceneState['ships'],
    defineTypes: (type: unknown, fields: Record<string, unknown>) => void
): ProductSchemaClasses => {
    class Vector3State extends SchemaBase implements MutableVector3State {
        declare x: number
        declare y: number
        declare z: number

        constructor() {
            super()
            this.x = 0
            this.y = 0
            this.z = 0
        }
    }
    defineTypes(Vector3State, { x: 'number', y: 'number', z: 'number' })

    class ShipState extends SchemaBase implements MutableShipState {
        declare shipId: string
        declare displayName: string
        declare connected: boolean
        declare currentCommand: string
        declare currentCommandObjectId: string
        declare lastProcessedInputSeq: number
        declare lastServerTick: number
        declare position: MutableVector3State
        declare velocity: MutableVector3State
        declare heading: MutableVector3State
        declare target: MutableVector3State
        declare hasTarget: boolean
        declare speed: number

        constructor() {
            super()
            this.shipId = ''
            this.displayName = ''
            this.connected = true
            this.currentCommand = 'stop'
            this.currentCommandObjectId = ''
            this.lastProcessedInputSeq = 0
            this.lastServerTick = 0
            this.position = new Vector3State()
            this.velocity = new Vector3State()
            this.heading = new Vector3State()
            this.target = new Vector3State()
            this.hasTarget = false
            this.speed = 0
        }
    }
    defineTypes(ShipState, {
        shipId: 'string',
        displayName: 'string',
        connected: 'boolean',
        currentCommand: 'string',
        currentCommandObjectId: 'string',
        lastProcessedInputSeq: 'number',
        lastServerTick: 'number',
        position: Vector3State,
        velocity: Vector3State,
        heading: Vector3State,
        target: Vector3State,
        hasTarget: 'boolean',
        speed: 'number'
    })

    class FixedTickSceneState extends SchemaBase implements MutableFixedTickSceneState {
        declare ships: MutableFixedTickSceneState['ships']
        declare serverTick: number

        constructor() {
            super()
            this.ships = new MapSchemaBase()
            this.serverTick = 0
        }
    }
    defineTypes(FixedTickSceneState, { ships: { map: ShipState }, serverTick: 'number' })
    return { Vector3State, ShipState, FixedTickSceneState }
}
