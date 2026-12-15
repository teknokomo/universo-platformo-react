import { createRuntimeMmoommShipOperationsStore, MMOOMM_SHIP_OPERATIONS_OBJECTS } from '../../persistence/runtimeMmoommShipOperationsStore'
import type { MmoommDomainRow } from '../../persistence/runtimeMmoommDomainStore'

const row: MmoommDomainRow = { id: '019b0000-0000-7000-8000-000000000001', version: 4, fields: {} }
const domain = {
    findById: jest.fn(async () => row),
    findByField: jest.fn(async () => row),
    list: jest.fn(async () => [row]),
    listByField: jest.fn(async () => [row]),
    insert: jest.fn(async () => row),
    update: jest.fn(async () => row)
} as unknown as Parameters<typeof createRuntimeMmoommShipOperationsStore>[0]

describe('runtime MMOOMM ship operations store', () => {
    it('maps catalogue, owned state, station state, and journal operations to generic domain rows', async () => {
        const store = createRuntimeMmoommShipOperationsStore(domain)

        await expect(store.getShip(row.id)).resolves.toBe(row)
        await expect(store.listItems()).resolves.toEqual([row])
        await expect(store.listModels()).resolves.toEqual([row])
        await expect(store.getShipState(row.id)).resolves.toBe(row)
        await expect(store.getStation(row.id)).resolves.toBe(row)
        await expect(store.listStationsForWorld(row.id)).resolves.toEqual([row])
        await expect(store.getStationState(row.id)).resolves.toBe(row)
        await expect(store.insertShipState({ ShipId: row.id })).resolves.toBe(row)
        await expect(store.insertStationState({ StationId: row.id })).resolves.toBe(row)
        await expect(store.updateShipState(row, { CargoJson: '{}' })).resolves.toBe(row)
        await expect(store.updateStationState(row, { StockJson: '{}' })).resolves.toBe(row)
        await expect(store.appendJournal(row.id, { EventType: 'fitting_applied' })).resolves.toBe(row)

        expect(domain.findById).toHaveBeenNthCalledWith(1, MMOOMM_SHIP_OPERATIONS_OBJECTS.ship, row.id, true)
        expect(domain.list).toHaveBeenNthCalledWith(1, { codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.item, limit: 500, orderBy: 'Code' })
        expect(domain.update).toHaveBeenNthCalledWith(1, expect.objectContaining({ expectedVersion: row.version }))
        expect(domain.insert).toHaveBeenLastCalledWith({
            codename: MMOOMM_SHIP_OPERATIONS_OBJECTS.journal,
            rowId: row.id,
            values: { EventType: 'fitting_applied' }
        })
    })
})
