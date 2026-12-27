import { isStartupDatabaseResetEnabled, parseDatabasePoolMax, resolvePoolMax, resolvePoolMaxFromEnvironment } from '../poolConfig'

describe('resolvePoolMax', () => {
    it('reserves two bootstrap connections while the full startup reset holds its lifecycle-lock connection', () => {
        expect(resolvePoolMax(1, true)).toBe(3)
    })

    it('keeps the configured pool size when the reset is disabled', () => {
        expect(resolvePoolMax(1, false)).toBe(1)
    })

    it('does not reduce an already sufficient pool during the reset', () => {
        expect(resolvePoolMax(5, true)).toBe(5)
    })

    it('does not exceed the configured maximum outside startup reset', () => {
        expect(resolvePoolMax(1, false)).toBe(1)
        expect(resolvePoolMax(2, false)).toBe(2)
        expect(resolvePoolMax(5, false)).toBe(5)
        expect(resolvePoolMax(7, false)).toBe(7)
    })
})

describe('isStartupDatabaseResetEnabled', () => {
    it('recognizes the explicit force flag used by clean local startup', () => {
        const forcedResetEnabled = isStartupDatabaseResetEnabled(undefined, 'true')

        expect(forcedResetEnabled).toBe(true)
        expect(resolvePoolMax(1, forcedResetEnabled)).toBe(3)
    })

    it.each(['true', '1', ' TRUE '])('recognizes FULL_DATABASE_RESET=%s', (value) => {
        expect(isStartupDatabaseResetEnabled(value, undefined)).toBe(true)
    })

    it('does not reserve a reset connection when neither reset flag is enabled', () => {
        expect(isStartupDatabaseResetEnabled('false', 'false')).toBe(false)
    })
})

describe('parseDatabasePoolMax', () => {
    it('uses the configured positive integer and falls back for missing or invalid values', () => {
        expect(parseDatabasePoolMax('8')).toBe(8)
        expect(parseDatabasePoolMax(undefined)).toBe(15)
        expect(parseDatabasePoolMax('0')).toBe(15)
        expect(parseDatabasePoolMax('invalid')).toBe(15)
    })
})

describe('resolvePoolMaxFromEnvironment', () => {
    it('uses the same effective size for startup and import preflight', () => {
        expect(resolvePoolMaxFromEnvironment('1', 'false', 'true')).toBe(3)
        expect(resolvePoolMaxFromEnvironment('5', undefined, undefined)).toBe(5)
        expect(resolvePoolMaxFromEnvironment(undefined, undefined, undefined)).toBe(15)
    })
})
