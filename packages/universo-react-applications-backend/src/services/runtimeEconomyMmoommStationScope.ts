import { isUuidV7 } from '@universo-react/utils'
import type { MmoommDomainRow, createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { MmoommDomainStoreError } from '../persistence/runtimeMmoommDomainStore'
import type { FlightContext } from './runtimeFlightRoomBridge'
import { parseShipOperationsStation } from './runtimeMmoommShipOperationsData'

const MAX_WORLD_STATIONS = 64
const SCENE_STATION_BINDING_TOLERANCE_METERS = 0.01

type Position = Readonly<{ x: number; y: number; z: number }>
export type MmoommDomainReader = Pick<ReturnType<typeof createMmoommDomainStore>, 'findByField' | 'findById' | 'listByField'>

const distanceMeters = (left: Position, right: Position): number => Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)

const readWorldId = (ship: MmoommDomainRow): string | null => {
    const worldId = ship.fields.WorldId
    return typeof worldId === 'string' && isUuidV7(worldId) ? worldId : null
}

/**
 * Resolve market proximity only when the authenticated pilot's saved world has
 * a public MMOOMM operations station bound to a station in the live scene.
 */
export const hasNearbyMmoommOperationsStationInWorld = async (input: {
    store: MmoommDomainReader
    actorId: string
    flight: FlightContext
    marketRadiusMeters: number
    isWithinMarketRadius: (shipPosition: Position | null, stationPositions: readonly Position[], radiusMeters: number) => boolean
}): Promise<boolean> => {
    try {
        const ship = await input.store.findByField('FlightShip', 'OwnerUserId', input.actorId, false)
        if (!ship) return false
        const worldId = readWorldId(ship)
        if (!worldId) return false
        await input.store.findById('GameWorld', worldId, false)

        const rows = await input.store.listByField({
            codename: 'MmoommOperationsStation',
            fieldCodename: 'WorldId',
            fieldValue: worldId,
            limit: MAX_WORLD_STATIONS + 1
        })
        if (rows.length > MAX_WORLD_STATIONS) return false
        const parsedStations = rows.map(parseShipOperationsStation)
        if (parsedStations.some((station) => station === null)) return false
        const stations = parsedStations.filter((station): station is NonNullable<typeof station> => station !== null)
        const publicStations = stations.filter((station) => station.isPublic)
        const nearbyStations = publicStations.filter((station) =>
            input.isWithinMarketRadius(input.flight.position, [station.position], input.marketRadiusMeters)
        )
        if (nearbyStations.length !== 1) return false

        const [station] = nearbyStations
        return input.flight.stations.some(
            (sceneStation) => distanceMeters(sceneStation.position, station.position) <= SCENE_STATION_BINDING_TOLERANCE_METERS
        )
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && (error.code === 'OBJECT_UNAVAILABLE' || error.code === 'ROW_NOT_FOUND')) {
            return false
        }
        throw error
    }
}
