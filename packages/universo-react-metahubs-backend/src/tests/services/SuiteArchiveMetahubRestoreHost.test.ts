import { computeSnapshotHash, type DbExecutor } from '@universo-react/utils'
import {
    orderSuiteArchiveMetahubSources,
    remapSuiteArchiveMetahubSourceGraph,
    verifySuiteArchiveMetahubIdMap,
    type SuiteArchiveMetahubRestoreIdMap,
    type SuiteArchiveMetahubSnapshotInput,
    type SuiteArchiveMetahubSourceTarget
} from '../../domains/metahubs/services/SuiteArchiveMetahubRestoreHost'

const userId = '123e4567-e89b-42d3-a456-426614174004'
const sourceA = '019ccefc-2f7b-7b36-82f4-85cdb1312282'
const sourceB = '019ccefc-2f7b-7b36-82f4-85cdb1312283'
const publicationA = '019ccefc-2f7b-7b36-82f4-85cdb1312284'
const publicationB = '019ccefc-2f7b-7b36-82f4-85cdb1312285'
const versionA = '019ccefc-2f7b-7b36-82f4-85cdb1312286'
const versionB = '019ccefc-2f7b-7b36-82f4-85cdb1312287'
const ownerId = '123e4567-e89b-42d3-a456-426614174005'
const targetA = '019ccefc-2f7b-7b36-82f4-85cdb1312289'
const targetB = '019ccefc-2f7b-7b36-82f4-85cdb1312291'
const targetPublicationA = '019ccefc-2f7b-7b36-82f4-85cdb1312292'
const targetVersionA = '019ccefc-2f7b-7b36-82f4-85cdb1312293'
const digest = 'a'.repeat(64)
const emptyRestoreMappings = {
    entityIds: {},
    playCanvasProjectIds: {},
    playCanvasSceneIds: {},
    runtimeManifestChecksums: {}
}

const makeNode = (input: {
    sourceId: string
    publicationId: string
    publicationVersionId: string
    namespace: string
    dependencies?: Array<{
        sourceId: string
        namespace: string
        sourceMetahubId: string
        publicationId: string
        publicationVersionId: string
        snapshotHash: string
        required: boolean
    }>
}): SuiteArchiveMetahubSnapshotInput => {
    const sourceGraph = {
        schemaVersion: 1,
        sourceId: input.sourceId,
        namespace: input.namespace,
        owner: { kind: 'user' as const, id: ownerId },
        dependencies: input.dependencies ?? []
    }
    const snapshot: Record<string, unknown> = {
        version: 1,
        metahubId: input.sourceId,
        versionEnvelope: { structureVersion: '0.1.0', templateVersion: null, snapshotFormatVersion: 1 },
        entities: {},
        sourceGraph
    }
    return {
        sourceLock: {
            sourceId: input.sourceId,
            namespace: input.namespace,
            owner: sourceGraph.owner,
            sourceMetahubId: input.sourceId,
            publicationId: input.publicationId,
            publicationVersionId: input.publicationVersionId,
            snapshotHash: computeSnapshotHash(snapshot),
            dependencies: input.dependencies ?? []
        },
        snapshot
    }
}

describe('suite archive metahub restore host', () => {
    it('orders exact source snapshots dependency first regardless of archive order', () => {
        const base = makeNode({ sourceId: sourceA, publicationId: publicationA, publicationVersionId: versionA, namespace: 'metahub.base' })
        const dependent = makeNode({
            sourceId: sourceB,
            publicationId: publicationB,
            publicationVersionId: versionB,
            namespace: 'metahub.dependent',
            dependencies: [
                {
                    sourceId: sourceA,
                    namespace: 'metahub.base',
                    sourceMetahubId: sourceA,
                    publicationId: publicationA,
                    publicationVersionId: versionA,
                    snapshotHash: String(base.sourceLock.snapshotHash),
                    required: true
                }
            ]
        })

        expect(orderSuiteArchiveMetahubSources([dependent, base]).map(({ sourceLock }) => sourceLock.sourceId)).toEqual([sourceA, sourceB])
    })

    it('keeps the source-hash snapshot separate from a sanitized restore snapshot', () => {
        const archived = makeNode({
            sourceId: sourceA,
            publicationId: publicationA,
            publicationVersionId: versionA,
            namespace: 'metahub.base'
        })
        const snapshot = { ...archived.snapshot, modules: [{ sourceCode: 'export const value = 1', serverBundle: 'compiled' }] }
        const sourceLock = { ...archived.sourceLock, snapshotHash: computeSnapshotHash(snapshot) }
        const sourceNode = { ...archived, sourceLock, snapshot }
        const restoreSnapshot = { ...snapshot, modules: [{ sourceCode: 'export const value = 1' }] }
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
        }
        const ordered = orderSuiteArchiveMetahubSources([{ ...sourceNode, restoreSnapshot, sourceDisplayName }])

        expect(ordered[0]?.snapshot).toBe(snapshot)
        expect(ordered[0]?.restoreSnapshot).toEqual(restoreSnapshot)
        expect(ordered[0]?.sourceDisplayName).toEqual(sourceDisplayName)
        expect(computeSnapshotHash(ordered[0]!.snapshot)).toBe(sourceLock.snapshotHash)
        expect(() =>
            orderSuiteArchiveMetahubSources([{ ...sourceNode, restoreSnapshot: { ...restoreSnapshot, metahubId: sourceB } }])
        ).toThrow('METAHUB_ARCHIVE_RESTORE_SNAPSHOT_IDENTITY_MISMATCH')
    })

    it('rejects a source display name whose localized values are all blank', () => {
        const archived = makeNode({
            sourceId: sourceA,
            publicationId: publicationA,
            publicationVersionId: versionA,
            namespace: 'metahub.base'
        })

        expect(() =>
            orderSuiteArchiveMetahubSources([
                {
                    ...archived,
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
            ])
        ).toThrow()
    })

    it('remaps dependency source, publication, version, hash, and owner references', () => {
        const base = makeNode({ sourceId: sourceA, publicationId: publicationA, publicationVersionId: versionA, namespace: 'metahub.base' })
        const dependent = makeNode({
            sourceId: sourceB,
            publicationId: publicationB,
            publicationVersionId: versionB,
            namespace: 'metahub.dependent',
            dependencies: [
                {
                    sourceId: sourceA,
                    namespace: 'metahub.base',
                    sourceMetahubId: sourceA,
                    publicationId: publicationA,
                    publicationVersionId: versionA,
                    snapshotHash: String(base.sourceLock.snapshotHash),
                    required: true
                }
            ]
        })
        const ordered = orderSuiteArchiveMetahubSources([dependent, base])
        const targets = new Map<string, SuiteArchiveMetahubSourceTarget>([
            [
                sourceA,
                {
                    metahubId: targetA,
                    publicationId: targetPublicationA,
                    publicationVersionId: targetVersionA,
                    snapshotHash: digest,
                    restoreMappings: emptyRestoreMappings
                }
            ]
        ])

        const graph = remapSuiteArchiveMetahubSourceGraph(ordered[1]!, userId, targetB, targets)

        expect(graph).toEqual({
            schemaVersion: 1,
            sourceId: targetB,
            namespace: 'metahub.dependent',
            owner: { kind: 'user', id: userId },
            dependencies: [
                {
                    sourceId: targetA,
                    namespace: 'metahub.base',
                    sourceMetahubId: targetA,
                    publicationId: targetPublicationA,
                    publicationVersionId: targetVersionA,
                    snapshotHash: digest,
                    required: true
                }
            ]
        })
    })

    it('rejects a source graph with a dependency outside the archived closure before any host write', () => {
        const missingDependency = makeNode({
            sourceId: sourceB,
            publicationId: publicationB,
            publicationVersionId: versionB,
            namespace: 'metahub.dependent',
            dependencies: [
                {
                    sourceId: sourceA,
                    namespace: 'metahub.base',
                    sourceMetahubId: sourceA,
                    publicationId: publicationA,
                    publicationVersionId: versionA,
                    snapshotHash: digest,
                    required: true
                }
            ]
        })

        expect(() => orderSuiteArchiveMetahubSources([missingDependency])).toThrow('METAHUB_ARCHIVE_SOURCE_DEPENDENCY_CLOSURE_INVALID')
    })

    it('verifies a stored metahub mapping and source graph without importing another graph', async () => {
        const archived = makeNode({
            sourceId: sourceA,
            publicationId: publicationA,
            publicationVersionId: versionA,
            namespace: 'metahub.base'
        })
        const ordered = orderSuiteArchiveMetahubSources([archived])
        const initialTarget = {
            metahubId: targetA,
            publicationId: targetPublicationA,
            publicationVersionId: targetVersionA,
            snapshotHash: digest,
            restoreMappings: emptyRestoreMappings
        }
        const expectedGraph = remapSuiteArchiveMetahubSourceGraph(ordered[0]!, userId, targetA, new Map())
        const snapshot = { ...archived.snapshot, metahubId: targetA, sourceGraph: expectedGraph }
        const snapshotHash = computeSnapshotHash(snapshot)
        const target = { ...initialTarget, snapshotHash }
        const idMap: SuiteArchiveMetahubRestoreIdMap = {
            metahubIds: { [sourceA]: targetA },
            publicationIds: { [publicationA]: targetPublicationA },
            publicationVersionIds: { [versionA]: targetVersionA },
            sources: { [sourceA]: target }
        }
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    metahubId: targetA,
                    publicationId: targetPublicationA,
                    publicationVersionId: targetVersionA,
                    snapshotJson: snapshot,
                    snapshotHash
                }
            ])
            .mockResolvedValueOnce([])
        const executor = { query } as unknown as DbExecutor

        await verifySuiteArchiveMetahubIdMap(executor, userId, [archived], idMap)

        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls.every(([sql]) => String(sql).trimStart().startsWith('SELECT'))).toBe(true)
    })

    it('rejects malformed archived runtime checksums instead of omitting them from restore-map validation', async () => {
        const base = makeNode({
            sourceId: sourceA,
            publicationId: publicationA,
            publicationVersionId: versionA,
            namespace: 'metahub.base'
        })
        const snapshot = {
            ...base.snapshot,
            playcanvasRuntimeManifests: [{ projectId: targetA, sceneId: null, checksum: 'invalid-checksum' }]
        }
        const node = {
            ...base,
            snapshot,
            sourceLock: { ...base.sourceLock, snapshotHash: computeSnapshotHash(snapshot) }
        }
        const target = {
            metahubId: targetA,
            publicationId: targetPublicationA,
            publicationVersionId: targetVersionA,
            snapshotHash: digest,
            restoreMappings: emptyRestoreMappings
        }
        const idMap: SuiteArchiveMetahubRestoreIdMap = {
            metahubIds: { [sourceA]: targetA },
            publicationIds: { [publicationA]: targetPublicationA },
            publicationVersionIds: { [versionA]: targetVersionA },
            sources: { [sourceA]: target }
        }
        const executor = { query: jest.fn() } as unknown as DbExecutor

        await expect(verifySuiteArchiveMetahubIdMap(executor, userId, [node], idMap)).rejects.toThrow(
            'METAHUB_ARCHIVE_RUNTIME_MANIFEST_CHECKSUM_INVALID'
        )
        expect(executor.query).not.toHaveBeenCalled()
    })

    it('accepts distinct source checksums that canonicalize to the same restored runtime checksum', async () => {
        const base = makeNode({
            sourceId: sourceA,
            publicationId: publicationA,
            publicationVersionId: versionA,
            namespace: 'metahub.base'
        })
        const authoringChecksum = 'a'.repeat(64)
        const publicationChecksum = 'b'.repeat(64)
        const snapshot = {
            ...base.snapshot,
            playcanvasRuntimeManifests: [{ projectId: sourceB, sceneId: null, checksum: publicationChecksum }]
        }
        const restoreSnapshot = {
            ...snapshot,
            playcanvasProjects: {
                projects: [{ id: sourceB }],
                scenes: [],
                runtimeManifests: [{ projectId: sourceB, sceneId: null, checksum: authoringChecksum }]
            }
        }
        const node: SuiteArchiveMetahubSnapshotInput = {
            ...base,
            snapshot,
            sourceLock: { ...base.sourceLock, snapshotHash: computeSnapshotHash(snapshot) },
            restoreSnapshot
        }
        const restoreMappings = {
            ...emptyRestoreMappings,
            playCanvasProjectIds: { [sourceB]: targetB },
            runtimeManifestChecksums: {
                [authoringChecksum]: digest,
                [publicationChecksum]: digest
            }
        }
        const ordered = orderSuiteArchiveMetahubSources([node])
        const expectedGraph = remapSuiteArchiveMetahubSourceGraph(ordered[0]!, userId, targetA, new Map())
        const targetSnapshot = { ...snapshot, metahubId: targetA, sourceGraph: expectedGraph }
        const targetSnapshotHash = computeSnapshotHash(targetSnapshot)
        const target: SuiteArchiveMetahubSourceTarget = {
            metahubId: targetA,
            publicationId: targetPublicationA,
            publicationVersionId: targetVersionA,
            snapshotHash: targetSnapshotHash,
            restoreMappings
        }
        const idMap: SuiteArchiveMetahubRestoreIdMap = {
            metahubIds: { [sourceA]: targetA },
            publicationIds: { [publicationA]: targetPublicationA },
            publicationVersionIds: { [versionA]: targetVersionA },
            sources: { [sourceA]: target }
        }
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    metahubId: targetA,
                    publicationId: targetPublicationA,
                    publicationVersionId: targetVersionA,
                    snapshotJson: targetSnapshot,
                    snapshotHash: targetSnapshotHash
                }
            ])
            .mockResolvedValueOnce([])
        const executor = { query } as unknown as DbExecutor

        await expect(verifySuiteArchiveMetahubIdMap(executor, userId, [node], idMap)).resolves.toBeUndefined()
    })
})
