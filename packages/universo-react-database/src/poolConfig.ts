export const parseDatabasePoolMax = (value: string | undefined, defaultPoolMax = 15): number => {
    const parsed = Number.parseInt(value ?? '', 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : defaultPoolMax
}

export const resolvePoolMax = (configuredPoolMax: number, startupDatabaseResetEnabled: boolean): number =>
    Math.max(configuredPoolMax, startupDatabaseResetEnabled ? 3 : 1)

export const isStartupDatabaseResetEnabled = (fullDatabaseReset: string | undefined, forceDatabaseReset: string | undefined): boolean =>
    ['true', '1'].includes(fullDatabaseReset?.trim().toLowerCase() ?? '') || forceDatabaseReset?.trim() === 'true'

export const resolvePoolMaxFromEnvironment = (
    configuredPoolMax: string | undefined,
    fullDatabaseReset: string | undefined,
    forceDatabaseReset: string | undefined
): number => resolvePoolMax(parseDatabasePoolMax(configuredPoolMax), isStartupDatabaseResetEnabled(fullDatabaseReset, forceDatabaseReset))
