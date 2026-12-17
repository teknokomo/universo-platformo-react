import { hasNearbyMmoommOperationsStationInWorld, type MmoommDomainReader } from '../../services/runtimeEconomyMmoommStationScope'
import type { FlightContext } from '../../services/runtimeFlightRoomBridge'

const USER_ID = '019a0000-0000-7000-8000-0000000000a1'
const SOL_WORLD_ID = '019a0000-0000-7000-8000-0000000000b1'
const FRONTIER_WORLD_ID = '019a0000-0000-7000-8000-0000000000b2'
const SHIP_ID = '019a0000-0000-7000-8000-0000000000c1'
const STATION_ID = '019a0000-0000-7000-8000-0000000000c2'

const stationRow = {
    id: STATION_ID,
    version: 1,
    fields: {
        Code: 'SOL_STATION',
        NameEn: 'Sol Operations Station',
        NameRu: 'Операционная станция Солнца',
        WorldId: SOL_WORLD_ID,
        PositionX: 72,
        PositionY: 0,
        PositionZ: -48,
        DockingRangeMeters: 100,
        IsPublic: true,
        InitialInventoryJson: '{}'
    }
}

const flight: FlightContext = {
    position: { x: 80, y: 0, z: -48 },
    stations: [{ id: 'mmoomm-station', position: { x: 72, y: 0, z: -48 } }]
}

const makeStore = (worldId: string, stations = [stationRow]): MmoommDomainReader =>
    ({
        findByField: jest.fn().mockResolvedValue({ id: SHIP_ID, version: 1, fields: { WorldId: worldId } }),
        findById: jest.fn().mockResolvedValue({ id: worldId, version: 1, fields: {} }),
        listByField: jest.fn().mockResolvedValue(stations)
    } as unknown as MmoommDomainReader)

const isWithinMarketRadius = (
    shipPosition: { x: number; y: number; z: number } | null,
    positions: readonly { x: number; y: number; z: number }[],
    radius: number
) =>
    shipPosition !== null &&
    positions.some(
        (position) => Math.hypot(shipPosition.x - position.x, shipPosition.y - position.y, shipPosition.z - position.z) <= radius
    )

describe('hasNearbyMmoommOperationsStationInWorld', () => {
    it('accepts the public operations station only when it belongs to the ship world and matches the live scene', async () => {
        const store = makeStore(SOL_WORLD_ID)

        await expect(
            hasNearbyMmoommOperationsStationInWorld({
                store,
                actorId: USER_ID,
                flight,
                marketRadiusMeters: 100,
                isWithinMarketRadius
            })
        ).resolves.toBe(true)

        expect(store.findByField).toHaveBeenCalledWith('FlightShip', 'OwnerUserId', USER_ID, false)
        expect(store.findById).toHaveBeenCalledWith('GameWorld', SOL_WORLD_ID, false)
        expect(store.listByField).toHaveBeenCalledWith({
            codename: 'MmoommOperationsStation',
            fieldCodename: 'WorldId',
            fieldValue: SOL_WORLD_ID,
            limit: 65
        })
    })

    it('rejects a station in a different world even when it is close to the ship and rendered in the scene', async () => {
        const store = makeStore(FRONTIER_WORLD_ID, [])

        await expect(
            hasNearbyMmoommOperationsStationInWorld({
                store,
                actorId: USER_ID,
                flight,
                marketRadiusMeters: 100,
                isWithinMarketRadius
            })
        ).resolves.toBe(false)
    })

    it('rejects a current-world station that is not bound to a live scene station', async () => {
        const store = makeStore(SOL_WORLD_ID)

        await expect(
            hasNearbyMmoommOperationsStationInWorld({
                store,
                actorId: USER_ID,
                flight: { ...flight, stations: [{ id: 'unrelated-scene-object', position: { x: 500, y: 0, z: 500 } }] },
                marketRadiusMeters: 100,
                isWithinMarketRadius
            })
        ).resolves.toBe(false)
    })

    it('rejects ambiguous nearby operations stations instead of selecting one arbitrarily', async () => {
        const store = makeStore(SOL_WORLD_ID, [stationRow, { ...stationRow, id: '019a0000-0000-7000-8000-0000000000c3' }])

        await expect(
            hasNearbyMmoommOperationsStationInWorld({
                store,
                actorId: USER_ID,
                flight,
                marketRadiusMeters: 100,
                isWithinMarketRadius
            })
        ).resolves.toBe(false)
    })
})
