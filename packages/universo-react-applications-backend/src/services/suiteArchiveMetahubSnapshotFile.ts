import { LocalizedStringSchema, type VersionedLocalizedContent } from '@universo-react/types'

export const SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT = 'universo-suite-metahub-snapshot' as const
export const SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION = 1 as const
const sourceDisplayNameSchema = LocalizedStringSchema.superRefine((value, context) => {
    const entries = Object.entries(value.locales)
    if (entries.length > 16) {
        context.addIssue({ code: 'custom', message: 'Source display name has too many locales' })
    }
    for (const [locale, entry] of entries) {
        if (entry.content.length > 256) {
            context.addIssue({ code: 'custom', path: ['locales', locale, 'content'], message: 'Source display name is too long' })
        }
    }
})

export interface SuiteArchiveMetahubSnapshotFile {
    readonly publicationSnapshot: Readonly<Record<string, unknown>>
    readonly restoreSnapshot: Readonly<Record<string, unknown>> | null
    readonly sourceDisplayName?: VersionedLocalizedContent<string>
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

export const createSuiteArchiveMetahubSnapshotFile = (
    publicationSnapshot: Readonly<Record<string, unknown>>,
    restoreSnapshot?: Readonly<Record<string, unknown>>,
    sourceDisplayName?: VersionedLocalizedContent<string> | null
): Readonly<Record<string, unknown>> => {
    if (!restoreSnapshot && !sourceDisplayName) return publicationSnapshot
    return {
        archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
        archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
        publicationSnapshot,
        restoreSnapshot: restoreSnapshot ?? null,
        ...(sourceDisplayName ? { sourceDisplayName } : {})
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

    const allowedKeys = new Set(['archiveFormat', 'archiveFormatVersion', 'publicationSnapshot', 'restoreSnapshot', 'sourceDisplayName'])
    if (
        record.archiveFormat !== SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT ||
        record.archiveFormatVersion !== SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION ||
        Object.keys(record).some((key) => !allowedKeys.has(key))
    ) {
        return null
    }

    const publicationSnapshot = asRecord(record.publicationSnapshot)
    const restoreSnapshot = record.restoreSnapshot === null ? null : asRecord(record.restoreSnapshot)
    const sourceDisplayName = Object.prototype.hasOwnProperty.call(record, 'sourceDisplayName')
        ? sourceDisplayNameSchema.safeParse(record.sourceDisplayName)
        : null
    if (
        !publicationSnapshot ||
        (record.restoreSnapshot !== null && !restoreSnapshot) ||
        (sourceDisplayName && !sourceDisplayName.success) ||
        (!restoreSnapshot && !sourceDisplayName)
    ) {
        return null
    }
    return {
        publicationSnapshot,
        restoreSnapshot,
        ...(sourceDisplayName?.success ? { sourceDisplayName: sourceDisplayName.data } : {})
    }
}
