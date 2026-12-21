import type { DbExecutor } from '@universo-react/utils'
import {
    activateSuiteArchiveImportTargets,
    applicationRuntimeSchemaExists,
    checkpointSuiteArchiveMetahubRestore,
    completeSuiteArchiveMetahubRestore,
    prepareSuiteArchiveMetahubRestore,
    stageSuiteArchiveImportTargets,
    resolveSuiteArchiveTargetApplicationName,
    verifySuiteArchiveImportActivation
} from '../../persistence/suiteArchiveImportStore'
import type { ApplicationCopySourceRecord } from '../../persistence/applicationsStore'
import type { SuiteArchiveMetahubRestoreIdMap, SuiteArchiveMetahubRestoreJournalEntry } from '../../services/suiteArchiveImportService'

const userId = '019ccefc-2f7b-7b36-82f4-85cdb1312283'
const firstApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
const secondApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312293'
const firstSourceApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312268'
const secondSourceApplicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312291'
const operationId = 'c'.repeat(64)
const archiveSha256 = 'd'.repeat(64)
const firstTargetMetahubId = '019ccefc-2f7b-7b36-82f4-85cdb1312301'
const secondTargetMetahubId = '019ccefc-2f7b-7b36-82f4-85cdb1312302'
const firstPublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312303'
const secondPublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312304'
const firstPublicationVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312305'
const secondPublicationVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312306'
const firstSourcePublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312311'
const secondSourcePublicationId = '019ccefc-2f7b-7b36-82f4-85cdb1312312'
const firstSourcePublicationVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312313'
const secondSourcePublicationVersionId = '019ccefc-2f7b-7b36-82f4-85cdb1312314'
const firstSnapshotHash = 'a'.repeat(64)
const secondSnapshotHash = 'b'.repeat(64)
const emptyRestoreMappings = {
    entityIds: {},
    playCanvasProjectIds: {},
    playCanvasSceneIds: {},
    runtimeManifestChecksums: {}
}
const restoreSources = [
    {
        sourceId: firstSourceApplicationId,
        sourcePublicationId: firstSourcePublicationId,
        sourcePublicationVersionId: firstSourcePublicationVersionId
    },
    {
        sourceId: secondSourceApplicationId,
        sourcePublicationId: secondSourcePublicationId,
        sourcePublicationVersionId: secondSourcePublicationVersionId
    }
] as const

const createStartedJournal = (): SuiteArchiveMetahubRestoreJournalEntry[] => [
    {
        ...restoreSources[0],
        targetMetahubId: firstTargetMetahubId,
        state: 'started'
    },
    {
        ...restoreSources[1],
        targetMetahubId: secondTargetMetahubId,
        state: 'started'
    }
]

const createCompletedJournal = (): SuiteArchiveMetahubRestoreJournalEntry[] => [
    {
        ...restoreSources[0],
        sourceId: firstSourceApplicationId,
        targetMetahubId: firstTargetMetahubId,
        state: 'complete',
        target: {
            metahubId: firstTargetMetahubId,
            publicationId: firstPublicationId,
            publicationVersionId: firstPublicationVersionId,
            snapshotHash: firstSnapshotHash,
            restoreMappings: emptyRestoreMappings
        }
    },
    {
        ...restoreSources[1],
        sourceId: secondSourceApplicationId,
        targetMetahubId: secondTargetMetahubId,
        state: 'complete',
        target: {
            metahubId: secondTargetMetahubId,
            publicationId: secondPublicationId,
            publicationVersionId: secondPublicationVersionId,
            snapshotHash: secondSnapshotHash,
            restoreMappings: emptyRestoreMappings
        }
    }
]

const withFirstJournalRestoreMappings = (
    journal: readonly SuiteArchiveMetahubRestoreJournalEntry[],
    restoreMappings: SuiteArchiveMetahubRestoreIdMap['sources'][string]['restoreMappings']
): SuiteArchiveMetahubRestoreJournalEntry[] =>
    journal.map((entry) =>
        entry.state === 'complete' && entry.sourceId === firstSourceApplicationId
            ? { ...entry, target: { ...entry.target, restoreMappings } }
            : entry
    )

const createCompletedIdMap = (): SuiteArchiveMetahubRestoreIdMap => ({
    metahubIds: {
        [firstSourceApplicationId]: firstTargetMetahubId,
        [secondSourceApplicationId]: secondTargetMetahubId
    },
    publicationIds: {
        [firstSourcePublicationId]: firstPublicationId,
        [secondSourcePublicationId]: secondPublicationId
    },
    publicationVersionIds: {
        [firstSourcePublicationVersionId]: firstPublicationVersionId,
        [secondSourcePublicationVersionId]: secondPublicationVersionId
    },
    sources: {
        [firstSourceApplicationId]: {
            metahubId: firstTargetMetahubId,
            publicationId: firstPublicationId,
            publicationVersionId: firstPublicationVersionId,
            snapshotHash: firstSnapshotHash,
            restoreMappings: emptyRestoreMappings
        },
        [secondSourceApplicationId]: {
            metahubId: secondTargetMetahubId,
            publicationId: secondPublicationId,
            publicationVersionId: secondPublicationVersionId,
            snapshotHash: secondSnapshotHash,
            restoreMappings: emptyRestoreMappings
        }
    }
})

const createExecutor = (query: jest.Mock) => {
    const transactionExecutor = { query } as unknown as DbExecutor
    const executor = {
        query: jest.fn(),
        transaction: jest.fn(async (callback: (executor: DbExecutor) => Promise<unknown>) => callback(transactionExecutor)),
        isReleased: () => false
    } as unknown as DbExecutor
    return { executor, transactionExecutor }
}

describe('suite archive import persistence', () => {
    it('uses localized application display names while retaining the stable application key for identity', () => {
        const name = resolveSuiteArchiveTargetApplicationName('019ccefc-2f7b-7b36-82f4-85cdb1312268', {
            _schema: '1',
            _primary: 'ru',
            locales: {
                en: {
                    content: 'MMOOMM Space',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-18T00:00:00.000Z',
                    updatedAt: '2026-12-18T00:00:00.000Z'
                },
                ru: {
                    content: 'Пространство MMOOMM',
                    version: 1,
                    isActive: true,
                    createdAt: '2026-12-18T00:00:00.000Z',
                    updatedAt: '2026-12-18T00:00:00.000Z'
                }
            }
        })

        expect(name._primary).toBe('ru')
        expect(name.locales.en?.content).toBe('MMOOMM Space')
        expect(name.locales.ru?.content).toBe('Пространство MMOOMM')
        expect(name.locales.en?.content).not.toMatch(/^[0-9a-f-]{36}$/u)
    })

    it('keeps older archives importable by falling back to their application key', () => {
        const name = resolveSuiteArchiveTargetApplicationName('portable-mmoomm-app')

        expect(name._primary).toBe('en')
        expect(name.locales.en?.content).toBe('portable-mmoomm-app')
    })

    it('checks runtime schema existence through the persistence boundary', async () => {
        const query = jest.fn().mockResolvedValueOnce([{ schemaExists: true }])
        const executor = { query } as unknown as DbExecutor

        await expect(applicationRuntimeSchemaExists(executor, 'app_019ccefc2f7b7b3682f485cdb1312292')).resolves.toBe(true)

        expect(query).toHaveBeenCalledWith(
            'SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = $1) AS "schemaExists"',
            ['app_019ccefc2f7b7b3682f485cdb1312292']
        )
    })

    it('preserves an unmatched staging marker instead of replacing an interrupted import journal', async () => {
        const query = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([])
        const { executor } = createExecutor(query)
        const application: ApplicationCopySourceRecord = {
            id: firstApplicationId,
            name: { _schema: '1', _primary: 'en', locales: { en: { content: 'Existing application' } } },
            description: null,
            settings: { suiteArchiveImportStaging: { operationId: 'previous-import' } },
            isPublic: false,
            showInAppList: false,
            workspacesEnabled: false,
            schemaName: null,
            schemaStatus: 'draft',
            schemaSyncedAt: null,
            schemaError: null,
            schemaSnapshot: null,
            appStructureVersion: null,
            lastSyncedPublicationVersionId: null,
            version: 1,
            createdAt: new Date('2026-12-06T10:00:00.000Z'),
            updatedAt: new Date('2026-12-06T10:00:00.000Z'),
            updatedBy: userId
        }

        await expect(
            stageSuiteArchiveImportTargets(executor, {
                userId,
                operationId,
                archiveSha256,
                applications: [{ sourceApplicationId: firstSourceApplicationId, applicationKey: 'existing-app' }],
                existingTargetApplication: { sourceApplicationId: firstSourceApplicationId, application }
            })
        ).rejects.toMatchObject({
            code: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
            recoveryState: 'target-staging-marker-conflict'
        })

        expect(query).toHaveBeenCalledTimes(2)
        expect(String(query.mock.calls[1]?.[0])).toContain("a.settings->'suiteArchiveImportStaging' IS NULL")
    })

    it('writes a metahub restore intent before allowing the restore host to run', async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    settings: {
                        suiteArchiveImportStaging: {
                            operationId,
                            archiveSha256,
                            sourceApplicationId: firstSourceApplicationId,
                            createdTarget: true
                        }
                    },
                    installedReleaseMetadata: null
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }])
        const { executor } = createExecutor(query)

        await expect(
            prepareSuiteArchiveMetahubRestore(executor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                sources: restoreSources
            })
        ).resolves.toMatchObject({
            state: 'restore',
            journal: restoreSources.map((source) => ({ ...source, state: 'started' }))
        })

        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls[1]?.[0]).toContain("jsonb_build_object('metahubRestore'")
        const persistedRestoreState = JSON.parse(String(query.mock.calls[1]?.[1]?.[5])) as {
            state: string
            journal: SuiteArchiveMetahubRestoreJournalEntry[]
        }
        expect(persistedRestoreState.state).toBe('started')
        expect(persistedRestoreState.journal).toMatchObject(restoreSources.map((source) => ({ ...source, state: 'started' })))
        expect(persistedRestoreState.journal.every(({ targetMetahubId }) => targetMetahubId !== undefined)).toBe(true)
    })

    it('resumes an interrupted metahub restore from its durable per-source journal', async () => {
        const query = jest.fn().mockResolvedValueOnce([
            {
                settings: {
                    suiteArchiveImportStaging: {
                        operationId,
                        archiveSha256,
                        sourceApplicationId: firstSourceApplicationId,
                        metahubRestore: { state: 'started', journal: createStartedJournal() }
                    }
                },
                installedReleaseMetadata: null
            }
        ])
        const { executor } = createExecutor(query)

        await expect(
            prepareSuiteArchiveMetahubRestore(executor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                sources: restoreSources
            })
        ).resolves.toEqual({ state: 'restore', journal: createStartedJournal() })

        expect(query).toHaveBeenCalledTimes(1)
    })

    it('reuses the checkpointed metahub map on recovery and commits a completed restore map', async () => {
        const storedMap = createCompletedIdMap()
        const readQuery = jest.fn().mockResolvedValueOnce([
            {
                settings: {
                    suiteArchiveImportStaging: {
                        operationId,
                        archiveSha256,
                        sourceApplicationId: firstSourceApplicationId,
                        metahubRestore: { state: 'complete', idMap: storedMap, journal: createCompletedJournal() }
                    }
                },
                installedReleaseMetadata: null
            }
        ])
        const readExecutor = createExecutor(readQuery).executor
        await expect(
            prepareSuiteArchiveMetahubRestore(readExecutor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                sources: restoreSources
            })
        ).resolves.toEqual({ state: 'reuse', idMap: storedMap })
        expect(readQuery).toHaveBeenCalledTimes(1)

        const receiptQuery = jest.fn().mockResolvedValueOnce([
            {
                settings: {},
                installedReleaseMetadata: {
                    suiteArchiveImport: {
                        operationId,
                        archiveSha256,
                        sourceApplicationId: firstSourceApplicationId,
                        metahubSourceMappings: storedMap
                    }
                }
            }
        ])
        const receiptExecutor = createExecutor(receiptQuery).executor
        await expect(
            prepareSuiteArchiveMetahubRestore(receiptExecutor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                sources: restoreSources
            })
        ).resolves.toEqual({ state: 'reuse', idMap: storedMap })
        expect(receiptQuery).toHaveBeenCalledTimes(1)

        const writeQuery = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    settings: {
                        suiteArchiveImportStaging: {
                            operationId,
                            archiveSha256,
                            sourceApplicationId: firstSourceApplicationId,
                            metahubRestore: { state: 'started', journal: createCompletedJournal() }
                        }
                    }
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }])
        const writeExecutor = createExecutor(writeQuery).executor
        await completeSuiteArchiveMetahubRestore(writeExecutor, {
            userId,
            operationId,
            archiveSha256,
            sourceApplicationId: firstSourceApplicationId,
            targetApplicationId: firstApplicationId,
            idMap: storedMap
        })
        expect(writeQuery).toHaveBeenCalledTimes(2)
        expect(writeQuery.mock.calls[1]?.[1]?.[5]).toBe(
            JSON.stringify({ state: 'complete', journal: createCompletedJournal(), idMap: storedMap })
        )
    })

    it('persists a replacement target ID only while the prior source checkpoint is started', async () => {
        const rotatedJournal = createStartedJournal().map((entry) =>
            entry.sourceId === firstSourceApplicationId ? { ...entry, targetMetahubId: '019ccefc-2f7b-7b36-82f4-85cdb1312315' } : entry
        )
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    settings: {
                        suiteArchiveImportStaging: {
                            operationId,
                            archiveSha256,
                            sourceApplicationId: firstSourceApplicationId,
                            metahubRestore: { state: 'started', journal: createStartedJournal() }
                        }
                    }
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }])
        const { executor } = createExecutor(query)

        await checkpointSuiteArchiveMetahubRestore(executor, {
            userId,
            operationId,
            archiveSha256,
            sourceApplicationId: firstSourceApplicationId,
            targetApplicationId: firstApplicationId,
            journal: rotatedJournal
        })

        expect(query).toHaveBeenCalledTimes(2)
        expect(JSON.parse(String(query.mock.calls[1]?.[1]?.[5]))).toEqual({ state: 'started', journal: rotatedJournal })
    })

    it('compares completed restore journal mappings without depending on JSONB object key order', async () => {
        const persistedMappings = {
            ...emptyRestoreMappings,
            entityIds: {
                [firstSourceApplicationId]: firstTargetMetahubId,
                [secondSourceApplicationId]: secondTargetMetahubId
            }
        }
        const inMemoryMappings = {
            ...emptyRestoreMappings,
            entityIds: {
                [secondSourceApplicationId]: secondTargetMetahubId,
                [firstSourceApplicationId]: firstTargetMetahubId
            }
        }
        const persistedJournal = withFirstJournalRestoreMappings(createCompletedJournal(), persistedMappings)
        const incomingJournal = withFirstJournalRestoreMappings(createCompletedJournal(), inMemoryMappings)
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    settings: {
                        suiteArchiveImportStaging: {
                            operationId,
                            archiveSha256,
                            sourceApplicationId: firstSourceApplicationId,
                            metahubRestore: { state: 'started', journal: persistedJournal }
                        }
                    }
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }])
        const { executor } = createExecutor(query)

        await expect(
            checkpointSuiteArchiveMetahubRestore(executor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                journal: incomingJournal
            })
        ).resolves.toBeUndefined()

        expect(query).toHaveBeenCalledTimes(2)
    })

    it('compares the completed restore map without depending on JSONB object key order', async () => {
        const persistedMappings = {
            ...emptyRestoreMappings,
            entityIds: {
                [firstSourceApplicationId]: firstTargetMetahubId,
                [secondSourceApplicationId]: secondTargetMetahubId
            }
        }
        const inMemoryMappings = {
            ...emptyRestoreMappings,
            entityIds: {
                [secondSourceApplicationId]: secondTargetMetahubId,
                [firstSourceApplicationId]: firstTargetMetahubId
            }
        }
        const journal = withFirstJournalRestoreMappings(createCompletedJournal(), persistedMappings)
        const storedMap = createCompletedIdMap()
        const inputMap: SuiteArchiveMetahubRestoreIdMap = {
            ...storedMap,
            sources: {
                ...storedMap.sources,
                [firstSourceApplicationId]: {
                    ...storedMap.sources[firstSourceApplicationId]!,
                    restoreMappings: inMemoryMappings
                }
            }
        }
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    settings: {
                        suiteArchiveImportStaging: {
                            operationId,
                            archiveSha256,
                            sourceApplicationId: firstSourceApplicationId,
                            metahubRestore: { state: 'started', journal }
                        }
                    }
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }])
        const { executor } = createExecutor(query)

        await expect(
            completeSuiteArchiveMetahubRestore(executor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                idMap: inputMap
            })
        ).resolves.toBeUndefined()

        expect(query).toHaveBeenCalledTimes(2)
    })

    it('persists distinct source checksums that map to one canonical runtime checksum', async () => {
        const canonicalChecksum = 'c'.repeat(64)
        const journal: SuiteArchiveMetahubRestoreJournalEntry[] = [
            {
                ...restoreSources[0],
                targetMetahubId: firstTargetMetahubId,
                state: 'complete',
                target: {
                    metahubId: firstTargetMetahubId,
                    publicationId: firstPublicationId,
                    publicationVersionId: firstPublicationVersionId,
                    snapshotHash: firstSnapshotHash,
                    restoreMappings: {
                        ...emptyRestoreMappings,
                        runtimeManifestChecksums: {
                            ['a'.repeat(64)]: canonicalChecksum,
                            ['b'.repeat(64)]: canonicalChecksum
                        }
                    }
                }
            },
            createStartedJournal()[1]!
        ]
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    settings: {
                        suiteArchiveImportStaging: {
                            operationId,
                            archiveSha256,
                            sourceApplicationId: firstSourceApplicationId,
                            metahubRestore: { state: 'started', journal: createStartedJournal() }
                        }
                    }
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }])
        const { executor } = createExecutor(query)

        await checkpointSuiteArchiveMetahubRestore(executor, {
            userId,
            operationId,
            archiveSha256,
            sourceApplicationId: firstSourceApplicationId,
            targetApplicationId: firstApplicationId,
            journal
        })

        const persisted = JSON.parse(String(query.mock.calls[1]?.[1]?.[5])) as {
            state: string
            journal: SuiteArchiveMetahubRestoreJournalEntry[]
        }
        expect(persisted).toEqual({ state: 'started', journal })
    })

    it('rejects a changed archive publication identity when persisting restore progress', async () => {
        const query = jest.fn().mockResolvedValueOnce([
            {
                settings: {
                    suiteArchiveImportStaging: {
                        operationId,
                        archiveSha256,
                        sourceApplicationId: firstSourceApplicationId,
                        metahubRestore: { state: 'started', journal: createStartedJournal() }
                    }
                }
            }
        ])
        const { executor } = createExecutor(query)
        const changedIdentityJournal = createStartedJournal().map((entry) =>
            entry.sourceId === firstSourceApplicationId ? { ...entry, sourcePublicationId: secondSourcePublicationId } : entry
        )

        await expect(
            checkpointSuiteArchiveMetahubRestore(executor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                journal: changedIdentityJournal
            })
        ).rejects.toMatchObject({
            code: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
            recoveryState: 'metahub-restore-journal-invalid'
        })

        expect(query).toHaveBeenCalledTimes(1)
    })

    it('does not complete a mapping while any source checkpoint is still started', async () => {
        const query = jest.fn().mockResolvedValueOnce([
            {
                settings: {
                    suiteArchiveImportStaging: {
                        operationId,
                        archiveSha256,
                        sourceApplicationId: firstSourceApplicationId,
                        metahubRestore: { state: 'started', journal: createStartedJournal() }
                    }
                }
            }
        ])
        const { executor } = createExecutor(query)

        await expect(
            completeSuiteArchiveMetahubRestore(executor, {
                userId,
                operationId,
                archiveSha256,
                sourceApplicationId: firstSourceApplicationId,
                targetApplicationId: firstApplicationId,
                idMap: createCompletedIdMap()
            })
        ).rejects.toMatchObject({
            code: 'SUITE_ARCHIVE_IMPORT_RECOVERY_REQUIRED',
            recoveryState: 'metahub-restore-journal-incomplete'
        })

        expect(query).toHaveBeenCalledTimes(1)
    })

    it('verifies complete applicationLink replay without inserting or reactivating rows', async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    id: firstApplicationId,
                    sourceApplicationId: firstSourceApplicationId,
                    archiveSha256,
                    operationId,
                    showInAppList: true,
                    staging: null
                },
                {
                    id: secondApplicationId,
                    sourceApplicationId: secondSourceApplicationId,
                    archiveSha256,
                    operationId,
                    showInAppList: true,
                    staging: null
                }
            ])
            .mockResolvedValueOnce([{ id: '019ccefc-2f7b-7b36-82f4-85cdb1312294' }])
        const { executor } = createExecutor(query)

        await verifySuiteArchiveImportActivation(executor, {
            userId,
            operationId,
            archiveSha256,
            applicationIds: [firstApplicationId, secondApplicationId],
            applicationMappings: [
                { applicationId: firstApplicationId, sourceApplicationId: firstSourceApplicationId },
                { applicationId: secondApplicationId, sourceApplicationId: secondSourceApplicationId }
            ],
            newlyCreatedApplicationIds: [firstApplicationId, secondApplicationId],
            applicationLinks: [
                {
                    consumerApplicationId: firstApplicationId,
                    providerApplicationId: secondApplicationId,
                    capability: 'messaging.conversations',
                    contractVersion: '2'
                }
            ]
        })

        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls.every(([sql]) => String(sql).trimStart().startsWith('SELECT'))).toBe(true)
    })

    it('activates all targets in one transaction only after every receipt matches the UUID mapping', async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    id: firstApplicationId,
                    sourceApplicationId: firstSourceApplicationId,
                    archiveSha256,
                    operationId
                },
                {
                    id: secondApplicationId,
                    sourceApplicationId: secondSourceApplicationId,
                    archiveSha256,
                    operationId
                }
            ])
            .mockResolvedValueOnce([{ id: firstApplicationId }, { id: secondApplicationId }])
        const { executor } = createExecutor(query)

        await activateSuiteArchiveImportTargets(executor, {
            userId,
            operationId,
            archiveSha256,
            applicationIds: [secondApplicationId, firstApplicationId],
            applicationMappings: [
                { applicationId: firstApplicationId, sourceApplicationId: firstSourceApplicationId },
                { applicationId: secondApplicationId, sourceApplicationId: secondSourceApplicationId }
            ],
            newlyCreatedApplicationIds: [secondApplicationId, firstApplicationId]
        })

        expect(executor.transaction).toHaveBeenCalledTimes(1)
        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls[1]?.[0]).toContain("membership.role IN ('owner', 'admin')")
        expect(query.mock.calls[1]?.[1]).toEqual([
            userId,
            [firstApplicationId, secondApplicationId],
            [firstApplicationId, secondApplicationId],
            operationId,
            archiveSha256
        ])
    })

    it('does not activate any target when one suite receipt is missing', async () => {
        const query = jest.fn().mockResolvedValueOnce([
            {
                id: firstApplicationId,
                sourceApplicationId: firstSourceApplicationId,
                archiveSha256,
                operationId
            }
        ])
        const { executor } = createExecutor(query)

        await expect(
            activateSuiteArchiveImportTargets(executor, {
                userId,
                operationId,
                archiveSha256,
                applicationIds: [firstApplicationId, secondApplicationId],
                applicationMappings: [
                    { applicationId: firstApplicationId, sourceApplicationId: firstSourceApplicationId },
                    { applicationId: secondApplicationId, sourceApplicationId: secondSourceApplicationId }
                ],
                newlyCreatedApplicationIds: [firstApplicationId, secondApplicationId]
            })
        ).rejects.toThrow('Suite activation requires a verified receipt for every target application')

        expect(query).toHaveBeenCalledTimes(1)
    })

    it('restores only in-suite Ringo links in the same transaction as suite activation', async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    id: firstApplicationId,
                    sourceApplicationId: firstSourceApplicationId,
                    archiveSha256,
                    operationId
                },
                {
                    id: secondApplicationId,
                    sourceApplicationId: secondSourceApplicationId,
                    archiveSha256,
                    operationId
                }
            ])
            .mockResolvedValueOnce([{ id: '019ccefc-2f7b-7b36-82f4-85cdb1312294' }])
            .mockResolvedValueOnce([{ id: firstApplicationId }, { id: secondApplicationId }])
        const { executor } = createExecutor(query)

        await activateSuiteArchiveImportTargets(executor, {
            userId,
            operationId,
            archiveSha256,
            applicationIds: [firstApplicationId, secondApplicationId],
            applicationMappings: [
                { applicationId: firstApplicationId, sourceApplicationId: firstSourceApplicationId },
                { applicationId: secondApplicationId, sourceApplicationId: secondSourceApplicationId }
            ],
            newlyCreatedApplicationIds: [firstApplicationId, secondApplicationId],
            applicationLinks: [
                {
                    consumerApplicationId: firstApplicationId,
                    providerApplicationId: secondApplicationId,
                    capability: 'messaging.conversations',
                    contractVersion: '2'
                }
            ]
        })

        expect(query).toHaveBeenCalledTimes(3)
        expect(query.mock.calls[1]?.[0]).toContain('INSERT INTO applications.rel_ringo_provider_links')
        expect(query.mock.calls[1]?.[0]).toContain("consumer_member.role IN ('owner', 'admin')")
        expect(query.mock.calls[1]?.[0]).toContain("provider_member.role IN ('owner', 'admin')")
        expect(query.mock.calls[1]?.[1]).toEqual([
            expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu),
            firstApplicationId,
            secondApplicationId,
            'messaging.conversations',
            '2',
            userId
        ])
    })

    it('rejects Ringo links to applications outside the verified suite mapping before opening a transaction', async () => {
        const { executor } = createExecutor(jest.fn())

        await expect(
            activateSuiteArchiveImportTargets(executor, {
                userId,
                operationId,
                archiveSha256,
                applicationIds: [firstApplicationId],
                applicationMappings: [{ applicationId: firstApplicationId, sourceApplicationId: firstSourceApplicationId }],
                newlyCreatedApplicationIds: [firstApplicationId],
                applicationLinks: [
                    {
                        consumerApplicationId: firstApplicationId,
                        providerApplicationId: secondApplicationId,
                        capability: 'messaging.conversations',
                        contractVersion: '2'
                    }
                ]
            })
        ).rejects.toThrow('Suite application link is outside the verified archive application mapping')

        expect(executor.transaction).not.toHaveBeenCalled()
    })
})
