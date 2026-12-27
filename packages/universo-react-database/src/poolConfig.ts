export const resolvePoolMax = (configuredPoolMax: number, fullDatabaseResetEnabled: boolean): number =>
    fullDatabaseResetEnabled && configuredPoolMax < 2 ? 2 : configuredPoolMax
