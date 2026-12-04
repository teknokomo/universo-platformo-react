import { Decoder, Encoder, MapSchema, Schema, defineTypes } from '@colyseus/schema'
import { createFixedTickSchemaClasses } from '../../realtime/fixedTickSceneSchema'
import type { MutableFixedTickSceneState, MutableShipState } from '../../realtime/fixedTickSceneRoomTypes'

describe('fixed-tick Schema factory wire compatibility', () => {
    it('round-trips full state and incremental map value patches with Schema 4.0.31', () => {
        const classes = createFixedTickSchemaClasses(Schema, MapSchema, defineTypes)
        const state = new classes.FixedTickSceneState() as MutableFixedTickSceneState
        const ship = new classes.ShipState() as MutableShipState
        ship.shipId = 'ship-a'
        ship.position.x = 18
        ship.position.z = -9
        state.ships.set(ship.shipId, ship)

        const encoder = new Encoder(state as unknown as Schema)
        const decoded = new classes.FixedTickSceneState() as MutableFixedTickSceneState
        const decoder = new Decoder(decoded as unknown as Schema)
        decoder.decode(encoder.encodeAll())

        expect(decoded.ships.get('ship-a')).toMatchObject({
            shipId: 'ship-a',
            position: { x: 18, y: 0, z: -9 },
            velocity: { x: 0, y: 0, z: 0 },
            heading: { x: 0, y: 0, z: 0 },
            target: { x: 0, y: 0, z: 0 }
        })

        state.serverTick = 3
        ship.position.x = 24
        ship.speed = 5
        decoder.decode(encoder.encode())

        expect(decoded.serverTick).toBe(3)
        expect(decoded.ships.get('ship-a')).toMatchObject({
            position: { x: 24, y: 0, z: -9 },
            speed: 5
        })
    })
})
