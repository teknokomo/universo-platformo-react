export const SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT = 'universo-suite-metahub-snapshot' as const
export const SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION = 1 as const

export interface SuiteArchiveMetahubSnapshotFile {
    readonly publicationSnapshot: Readonly<Record<string, unknown>>
    readonly restoreSnapshot: Readonly<Record<string, unknown>> | null
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

export const createSuiteArchiveMetahubSnapshotFile = (
    publicationSnapshot: Readonly<Record<string, unknown>>,
    restoreSnapshot?: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> => {
    if (!restoreSnapshot) return publicationSnapshot
    return {
        archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
        archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
        publicationSnapshot,
        restoreSnapshot
    }
}

/** Removes only target-regenerated or trusted product-authoring sections before comparing with the published payload. */
export const createSuiteArchiveMetahubSnapshotPublicationProjection = (
    snapshot: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> => {
    const projection = { ...snapshot }
    delete projection.playcanvasProjects
    delete projection.playcanvasRuntimeManifests
    return projection
}

export const parseSuiteArchiveMetahubSnapshotFile = (value: unknown): SuiteArchiveMetahubSnapshotFile | null => {
    const record = asRecord(value)
    if (!record) return null

    if (!Object.prototype.hasOwnProperty.call(record, 'archiveFormat')) {
        return { publicationSnapshot: record, restoreSnapshot: null }
    }

    const allowedKeys = new Set(['archiveFormat', 'archiveFormatVersion', 'publicationSnapshot', 'restoreSnapshot'])
    if (
        record.archiveFormat !== SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT ||
        record.archiveFormatVersion !== SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION ||
        Object.keys(record).some((key) => !allowedKeys.has(key))
    ) {
        return null
    }

    const publicationSnapshot = asRecord(record.publicationSnapshot)
    const restoreSnapshot = asRecord(record.restoreSnapshot)
    if (!publicationSnapshot || !restoreSnapshot) return null
    return { publicationSnapshot, restoreSnapshot }
}
