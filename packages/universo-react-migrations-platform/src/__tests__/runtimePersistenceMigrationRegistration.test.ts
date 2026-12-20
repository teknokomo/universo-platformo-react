import { platformMigrations } from '../platformMigrations'

describe('runtime treasury and market-book migration registration', () => {
    it('loads each applications migration exactly once into the central platform registry', () => {
        const treasuryId = 'CreateRuntimeOrganizationTreasury1800000000480'
        const bookStateId = 'CreateRuntimeMarketBookState1800000000490'

        expect(platformMigrations.filter((migration) => migration.id === treasuryId)).toHaveLength(1)
        expect(platformMigrations.filter((migration) => migration.id === bookStateId)).toHaveLength(1)
        expect(platformMigrations.find((migration) => migration.id === treasuryId)?.version).toBe('1800000000480')
        expect(platformMigrations.find((migration) => migration.id === bookStateId)?.version).toBe('1800000000490')
    })
})
