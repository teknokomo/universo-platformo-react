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
            archiveFormatVersion: 1,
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

        expect(payload.archiveFormatVersion).toBe(1)
        expect(parseSuiteArchiveMetahubSnapshotFile(payload)).toEqual({
            publicationSnapshot,
            restoreSnapshot: null,
            sourceDisplayName
        })
    })

    it('preserves long localized names and locale sets beyond the old arbitrary archive limits', () => {
        const localeCodes = ['en', 'ru', 'de', 'fr', 'it', 'pt', 'nl', 'sv', 'no', 'da', 'fi', 'pl', 'cs', 'sk', 'uk', 'es', 'ja']
        const sourceDisplayName = {
            _schema: '1',
            _primary: 'en',
            locales: Object.fromEntries(
                localeCodes.map((locale) => [
                    locale,
                    {
                        content: locale === 'en' ? 'A'.repeat(257) : `Name ${locale}`,
                        version: 1,
                        isActive: true,
                        createdAt: '2026-12-01T00:00:00.000Z',
                        updatedAt: '2026-12-01T00:00:00.000Z'
                    }
                ])
            )
        } as const
        const payload = createSuiteArchiveMetahubSnapshotFile(
            { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } },
            undefined,
            sourceDisplayName
        )

        expect(payload.archiveFormatVersion).toBe(SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION)
        expect(parseSuiteArchiveMetahubSnapshotFile(payload)?.sourceDisplayName).toEqual(sourceDisplayName)
    })

    it('continues reading the legacy unnamed version-one restore envelope', () => {
        const publicationSnapshot = { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } }
        const restoreSnapshot = { ...publicationSnapshot, playcanvasProjects: { projects: [{ id: 'project-a' }] } }

        expect(
            parseSuiteArchiveMetahubSnapshotFile({
                archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
                archiveFormatVersion: 1,
                publicationSnapshot,
                restoreSnapshot
            })
        ).toEqual({ publicationSnapshot, restoreSnapshot })
    })

    it('continues reading version-one envelopes that already carried a localized metahub name', () => {
        const publicationSnapshot = { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } }
        const restoreSnapshot = { ...publicationSnapshot, playcanvasProjects: { projects: [{ id: 'project-a' }] } }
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
                }
            }
        } as const

        expect(
            parseSuiteArchiveMetahubSnapshotFile({
                archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
                archiveFormatVersion: 1,
                publicationSnapshot,
                restoreSnapshot,
                sourceDisplayName
            })
        ).toEqual({ publicationSnapshot, restoreSnapshot, sourceDisplayName })
    })

    it('keeps the previous version-one name limits while accepting larger version-two names', () => {
        const sourceDisplayName = {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: 'A'.repeat(257),
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                }
            }
        }

        expect(
            parseSuiteArchiveMetahubSnapshotFile({
                archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
                archiveFormatVersion: 1,
                publicationSnapshot: { metahubId: 'metahub-a' },
                restoreSnapshot: null,
                sourceDisplayName
            })
        ).toBeNull()
    })

    it('omits empty and whitespace-only legacy names while preserving version-one snapshots', () => {
        const publicationSnapshot = { metahubId: 'metahub-a' }
        const emptyName = { _schema: '1', _primary: 'en', locales: {} }
        const whitespaceName = {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: '   ',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                }
            }
        }

        for (const sourceDisplayName of [emptyName, whitespaceName]) {
            expect(
                parseSuiteArchiveMetahubSnapshotFile({
                    archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
                    archiveFormatVersion: 1,
                    publicationSnapshot,
                    restoreSnapshot: null,
                    sourceDisplayName
                })
            ).toEqual({ publicationSnapshot, restoreSnapshot: null })
        }
    })

    it('omits empty or whitespace-only localized names from new exports', () => {
        const publicationSnapshot = { metahubId: 'metahub-a', sourceGraph: { sourceId: 'source-a' } }
        const restoreSnapshot = { ...publicationSnapshot, playcanvasProjects: { projects: [{ id: 'project-a' }] } }
        const emptyName = { _schema: '1', _primary: 'en', locales: {} } as Parameters<typeof createSuiteArchiveMetahubSnapshotFile>[2]
        const whitespaceName = {
            _schema: '1',
            _primary: 'en',
            locales: {
                en: {
                    content: '   ',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    updatedAt: '2026-12-01T00:00:00.000Z'
                }
            }
        } as Parameters<typeof createSuiteArchiveMetahubSnapshotFile>[2]

        const payload = createSuiteArchiveMetahubSnapshotFile(publicationSnapshot, restoreSnapshot, emptyName)
        expect(parseSuiteArchiveMetahubSnapshotFile(payload)).toEqual({ publicationSnapshot, restoreSnapshot })
        expect(createSuiteArchiveMetahubSnapshotFile(publicationSnapshot, undefined, whitespaceName)).toBe(publicationSnapshot)
    })

    it('rejects source display names with no non-blank localized value', () => {
        const payload = {
            archiveFormat: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_FORMAT,
            archiveFormatVersion: SUITE_ARCHIVE_METAHUB_SNAPSHOT_FILE_VERSION,
            publicationSnapshot: { metahubId: 'metahub-a' },
            restoreSnapshot: null,
            sourceDisplayName: {
                _schema: '1',
                _primary: 'en',
                locales: {
                    en: {
                        content: '   ',
                        version: 1,
                        isActive: true,
                        createdAt: '2026-12-01T00:00:00.000Z',
                        updatedAt: '2026-12-01T00:00:00.000Z'
                    }
                }
            }
        }

        expect(parseSuiteArchiveMetahubSnapshotFile(payload)).toBeNull()
    })

    it('keeps legacy plain publication snapshots readable without a wrapper', () => {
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
            archiveFormatVersion: 1,
            publicationSnapshot: {},
            restoreSnapshot: {},
            sourceDisplayName: 'not a versioned localized string'
        },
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
