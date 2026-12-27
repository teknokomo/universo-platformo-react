import { LocalizedStringSchema, NonBlankLocalizedStringSchema, type VersionedLocalizedContent } from '@universo-react/types'

export const SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT = 'universo-suite-metahub-snapshot' as const
export const SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION = 2 as const
const LEGACY_SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION = 1 as const
const sourceDisplayNameSchema = NonBlankLocalizedStringSchema
const legacySourceDisplayNameSchema = LocalizedStringSchema.superRefine((value, context) => {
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
    const parsedSourceDisplayName = sourceDisplayName ? sourceDisplayNameSchema.safeParse(sourceDisplayName) : null
    const validSourceDisplayName = parsedSourceDisplayName?.success ? parsedSourceDisplayName.data : undefined
    const legacySourceDisplayName = validSourceDisplayName ? legacySourceDisplayNameSchema.safeParse(validSourceDisplayName) : null
    if (!restoreSnapshot && !validSourceDisplayName) return publicationSnapshot

    return {
        archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
        archiveFormatVersion: validSourceDisplayName
            ? legacySourceDisplayName?.success
                ? LEGACY_SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION
                : SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION
            : LEGACY_SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
        publicationSnapshot,
        restoreSnapshot: restoreSnapshot ?? null,
        ...(validSourceDisplayName ? { sourceDisplayName: validSourceDisplayName } : {})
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

    const archiveFormatVersion = record.archiveFormatVersion
    const hasSourceDisplayName = Object.prototype.hasOwnProperty.call(record, 'sourceDisplayName')
    const allowedKeys =
        archiveFormatVersion === LEGACY_SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION
            ? new Set(['archiveFormat', 'archiveFormatVersion', 'publicationSnapshot', 'restoreSnapshot', 'sourceDisplayName'])
            : archiveFormatVersion === SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION
            ? new Set(['archiveFormat', 'archiveFormatVersion', 'publicationSnapshot', 'restoreSnapshot', 'sourceDisplayName'])
            : null
    if (
        record.archiveFormat !== SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT ||
        !allowedKeys ||
        Object.keys(record).some((key) => !allowedKeys.has(key)) ||
        (archiveFormatVersion === SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION && !hasSourceDisplayName)
    ) {
        return null
    }

    const publicationSnapshot = asRecord(record.publicationSnapshot)
    const restoreSnapshot = record.restoreSnapshot === null ? null : asRecord(record.restoreSnapshot)
    const sourceDisplayName = hasSourceDisplayName
        ? (archiveFormatVersion === LEGACY_SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION
              ? legacySourceDisplayNameSchema
              : sourceDisplayNameSchema
          ).safeParse(record.sourceDisplayName)
        : null
    const legacyDisplayNameIsBlank =
        archiveFormatVersion === LEGACY_SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION &&
        sourceDisplayName?.success === true &&
        Object.values(sourceDisplayName.data.locales).every(({ content }) => content.trim().length === 0)
    if (
        !publicationSnapshot ||
        (record.restoreSnapshot !== null && !restoreSnapshot) ||
        (sourceDisplayName && !sourceDisplayName.success) ||
        (!restoreSnapshot && !sourceDisplayName?.success)
    ) {
        return null
    }
    return {
        publicationSnapshot,
        restoreSnapshot,
        ...(sourceDisplayName?.success && !legacyDisplayNameIsBlank ? { sourceDisplayName: sourceDisplayName.data } : {})
    }
}
