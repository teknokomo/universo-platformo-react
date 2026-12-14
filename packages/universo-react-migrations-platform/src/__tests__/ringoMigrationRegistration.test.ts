import { platformMigrations } from '../platformMigrations'

describe('Ringo platform migration registration', () => {
    it('includes the Ringo provider migration after the runtime command receipts migration', () => {
        const ringoMigrations = platformMigrations.filter((migration) => migration.id === 'CreateRingoProvider1800000000410')

        expect(ringoMigrations).toHaveLength(1)
        expect(ringoMigrations[0]).toMatchObject({
            id: 'CreateRingoProvider1800000000410',
            version: '1800000000410'
        })
        expect(platformMigrations.findIndex((migration) => migration.id === 'CreateRingoProvider1800000000410')).toBeGreaterThan(
            platformMigrations.findIndex((migration) => migration.id === 'CreateRuntimeCommandReceipts1800000000400')
        )
    })

    it('registers Ringo retention after the metahub fork migration on a unique version', () => {
        const migrationId = 'CreateRingoPolicyAndRetention1800000000450'
        const migration = platformMigrations.find((entry) => entry.id === migrationId)
        const forkIndex = platformMigrations.findIndex((entry) => entry.id === 'CreateMetahubPublicationForkOrigins1800000000440')

        expect(migration).toMatchObject({ id: migrationId, version: '1800000000450' })
        expect(platformMigrations.findIndex((entry) => entry.id === migrationId)).toBeGreaterThan(forkIndex)
    })

    it('registers private Ringo event streams after retention on a unique version', () => {
        const migrationId = 'CreateRingoPrivateSystemEvents1800000000460'
        const migration = platformMigrations.find((entry) => entry.id === migrationId)
        const retentionIndex = platformMigrations.findIndex((entry) => entry.id === 'CreateRingoPolicyAndRetention1800000000450')

        expect(migration).toMatchObject({ id: migrationId, version: '1800000000460' })
        expect(platformMigrations.findIndex((entry) => entry.id === migrationId)).toBeGreaterThan(retentionIndex)
    })
})
