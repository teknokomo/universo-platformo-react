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

        const payload = createSuiteArchiveMetahubSnapshotFile(publicationSnapshot, restoreSnapshot)

        expect(payload).toEqual({
            archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
            archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
            publicationSnapshot,
            restoreSnapshot
        })
        expect(parseSuiteArchiveMetahubSnapshotFile(payload)).toEqual({ publicationSnapshot, restoreSnapshot })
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
        }
    ])('rejects malformed snapshot envelopes %#', (value) => {
        expect(parseSuiteArchiveMetahubSnapshotFile(value)).toBeNull()
    })
})
