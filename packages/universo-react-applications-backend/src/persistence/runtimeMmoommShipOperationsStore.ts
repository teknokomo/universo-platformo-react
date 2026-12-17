import { createMmoommDomainStore, type MmoommDomainRow } from './runtimeMmoommDomainStore'

type DomainStore = ReturnType<typeof createMmoommDomainStore>

export const MMOOMM_SHIP_OPERATIONS_OBJECTS = Object.freeze({
    ship: 'FlightShip',
    world: 'GameWorld',
    item: 'MmoommItemDefinition',
    model: 'MmoommShipModel',
    station: 'MmoommOperationsStation',
    shipState: 'MmoommShipOperationsState',
    stationState: 'MmoommStationInventoryState',
    journal: 'MmoommShipOperationJournal'
})

export interface RuntimeMmoommShipOperationsStore {
    getShip(shipId: string): Promise<MmoommDomainRow>
    findShipByOwner(actorId: string): Promise<MmoommDomainRow | null>
    listItems(): Promise<MmoommDomainRow[]>
    listModels(): Promise<MmoommDomainRow[]>
    getShipState(shipId: string): Promise<MmoommDomainRow | null>
    insertShipState(values: Readonly<Record<string, unknown>>): Promise<MmoommDomainRow>
    updateShipState(row: MmoommDomainRow, values: Readonly<Record<string, unknown>>): Promise<MmoommDomainRow>
    getStation(stationId: string): Promise<MmoommDomainRow>
    listStationsForWorld(worldId: string): Promise<MmoommDomainRow[]>
    getStationState(stationId: string): Promise<MmoommDomainRow | null>
    insertStationState(values: Readonly<Record<string, unknown>>): Promise<MmoommDomainRow>
    updateStationState(row: MmoommDomainRow, values: Readonly<Record<string, unknown>>): Promise<MmoommDomainRow>
    appendJournal(operationId: string, values: Readonly<Record<string, unknown>>): Promise<MmoommDomainRow>
}

/** Domain-only adapter. Every query stays on the caller's request-scoped transaction executor. */
export const createRuntimeMmoommShipOperationsStore = (domain: DomainStore): RuntimeMmoommShipOperationsStore => ({
    getShip: (shipId) => domain.findById(MMOOMM_SHIP_OPERATIONS_OBJECTS.ship, shipId, true),
    findShipByOwner: (actorId) => domain.findByField(MMOOMM_SHIP_OPERATIONS_OBJECTS.ship, 'OwnerUserId', actorId, true),
    listItems: () => domain.list({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.item, limit: 500, orderBy: 'Code' }),
    listModels: () => domain.list({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.model, limit: 100, orderBy: 'Code' }),
    getShipState: (shipId) => domain.findByField(MMOOMM_SHIP_OPERATIONS_OBJECTS.shipState, 'ShipId', shipId, true),
    insertShipState: (values) => domain.insert({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.shipState, values }),
    updateShipState: (row, values) =>
        domain.update({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.shipState, rowId: row.id, expectedVersion: row.version, values }),
    getStation: (stationId) => domain.findById(MMOOMM_SHIP_OPERATIONS_OBJECTS.station, stationId, true),
    listStationsForWorld: (worldId) =>
        domain.listByField({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.station, fieldCodename: 'WorldId', fieldValue: worldId, limit: 100 }),
    getStationState: (stationId) => domain.findByField(MMOOMM_SHIP_OPERATIONS_OBJECTS.stationState, 'StationId', stationId, true),
    insertStationState: (values) => domain.insert({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.stationState, values }),
    updateStationState: (row, values) =>
        domain.update({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.stationState, rowId: row.id, expectedVersion: row.version, values }),
    appendJournal: (operationId, values) => domain.insert({ codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.journal, rowId: operationId, values })
})
