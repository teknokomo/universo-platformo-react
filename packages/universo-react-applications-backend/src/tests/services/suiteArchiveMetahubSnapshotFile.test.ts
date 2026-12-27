import {
    createSuiteArchiveMetahubSnapshotPublicationProjection,
    createSuiteArchiveMetahubSnapshotFile,
    parseSuiteArchiveMetahubSnapshotFile,
    SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
    SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION
} from '../../services/suiteArchiveMetahubSnapshotFile'

describe('suite archive metahub snapshot file', () => {
    it('keeps the immutable publication payload separate from the restore payload', () => {
        const publicationSnapshot = { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } }
        const restoreSnapshot = {
            ...publicationSnapshot,
            playcanvasProjects: { projects: [{ id: 'project-a' }] }
        }
        const sourceDisplayName = {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: 'MMOOMM',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                },
                ru: {
                    content: 'Universo MMOOMM',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                }
            }
        } as const

        const payload = createSuiteArchiveMetahubSnapshotFile(publicationSnapshot, restoreSnapshot, sourceDisplayName)

        expect(payload).toEqual({
            archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
            archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
            publicationSnapshot,
            restoreSnapshot,
            sourceDisplayName
        })
        expect(parseSuiteArchiveMetahubSnapshotFile(payload)).toMatchObject({ publicationSnapshot, restoreSnapshot })
        expect(parseSuiteArchiveMetahubSnapshotFile(payload)?.sourceDisplayName).toEqual(sourceDisplayName)
    })

    it('transports a localized metahub name even when there is no additional restore snapshot', () => {
        const publicationSnapshot = { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } }
        const sourceDisplayName = {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: 'Flight Operations',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                },
                ru: {
                    content: 'Управление полётом',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                }
            }
        } as const

        const payload = createSuiteArchiveMetahubSnapshotFile(publicationSnapshot, undefined, sourceDisplayName)

        expect(parseSuiteArchiveMetahubSnapshotFile(payload)).toEqual({
            publicationSnapshot,
            restoreSnapshot: null,
            sourceDisplayName
        })
    })

    it('leaves ordinary publication snapshots unwrapped', () => {
        const snapshot = { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } }

        expect(createSuiteArchiveMetahubSnapshotFile(snapshot)).toBe(snapshot)
        expect(parseSuiteArchiveMetahubSnapshotFile(snapshot)).toEqual({ publicationSnapshot: snapshot, restoreSnapshot: null })
    })

    it('projects only trusted authoring and target-regenerated runtime sections out of restore comparisons', () => {
        const publicationSnapshot = {
            metahubId: 'metahub-a',
            sourceGraph: { sourceId: 'source-a' },
            runtimePolicy: { workspaceMode: 'optional' },
            playcanvasRuntimeManifests: [{ checksum: 'published-runtime' }]
        }
        const restoreSnapshot = {
            ...publicationSnapshot,
            playcanvasProjects: { projects: [{ id: 'trusted-project' }] },
            playcanvasRuntimeManifests: [{ checksum: 'stale-derived-runtime' }]
        }

        expect(createSuiteArchiveMetahubSnapshotPublicationProjection(restoreSnapshot)).toEqual(
            createSuiteArchiveMetahubSnapshotPublicationProjection(publicationSnapshot)
        )
        expect(
            createSuiteArchiveMetahubSnapshotPublicationProjection({
                ...restoreSnapshot,
                runtimePolicy: { workspaceMode: 'required' }
            })
        ).not.toEqual(createSuiteArchiveMetahubSnapshotPublicationProjection(publicationSnapshot))
    })

    it.each([
        null,
        [],
        { archiveFormat: 'unknown', archiveFormatVersion: 1, publicationSnapshot: {}, restoreSnapshot: {} },
        {
            archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
            archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
            publicationSnapshot: {},
            restoreSnapshot: {},
            extra: true
        },
        {
            archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
            archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
            publicationSnapshot: {},
            restoreSnapshot: null
        },
        {
            archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
            archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
            publicationSnapshot: {},
            restoreSnapshot: null,
            sourceDisplayName: { en: 'Not a versioned localized string' }
        }
    ])('rejects malformed snapshot envelopes %#', (value) => {
        expect(parseSuiteArchiveMetahubSnapshotFile(value)).toBeNull()
    })
})
