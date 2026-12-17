import type { PlayCanvasEditorScenePayload } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { MetahubConflictError, MetahubValidationError } from '../../domains/shared/domainErrors'
import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'
import {
    applyDirectSceneScriptBindingToPayload,
    parseNativeSceneScriptBindings
} from '../../domains/playcanvas-projects/services/playCanvasProjectsServiceSceneBindings'
import {
    installPlayCanvasFileServiceOutcomeTestSupport,
    installPlayCanvasTransactionOutcomeTestSupport
} from './playCanvasTransactionOutcomeTestSupport'

const sceneId = '019e8afa-0000-7000-8000-000000000002'

const payload = (components?: Record<string, unknown>): PlayCanvasEditorScenePayload =>
    ({
        schemaVersion: '1',
        entities: [{ id: 'entity-ship', components }]
    } as PlayCanvasEditorScenePayload)

describe('parseNativeSceneScriptBindings', () => {
    it('reports unmanaged scenes with an empty binding set', () => {
        expect(parseNativeSceneScriptBindings(payload(undefined), sceneId)).toEqual({ managed: false, bindings: [] })
    })

    it('parses the tagged Editor v2.30.4 script component shape', () => {
        expect(
            parseNativeSceneScriptBindings(
                payload({
                    script: {
                        scripts: {
                            flightControl: { enabled: true, attributes: { speed: 36 } },
                            followCamera: { enabled: false, attributes: {} }
                        },
                        order: ['followCamera', 'flightControl']
                    }
                }),
                sceneId
            )
        ).toEqual({
            managed: true,
            bindings: [
                {
                    sceneEntityStableId: 'entity-ship',
                    scriptName: 'followCamera',
                    attributeValues: {},
                    sortOrder: 0,
                    enabled: false,
                    effectiveEnabled: false
                },
                {
                    sceneEntityStableId: 'entity-ship',
                    scriptName: 'flightControl',
                    attributeValues: { speed: 36 },
                    sortOrder: 1,
                    enabled: true,
                    effectiveEnabled: true
                }
            ]
        })
    })

    it('keeps script enabled state while calculating effective component and entity enablement', () => {
        const parsed = parseNativeSceneScriptBindings(
            {
                schemaVersion: '1',
                entities: [
                    {
                        id: 'entity-disabled',
                        enabled: false,
                        components: {
                            script: {
                                enabled: true,
                                scripts: { disabledEntityScript: { enabled: true, attributes: {} } },
                                order: ['disabledEntityScript']
                            }
                        }
                    },
                    {
                        id: 'entity-enabled',
                        components: {
                            script: {
                                enabled: false,
                                scripts: {
                                    disabledComponentScript: { enabled: true, attributes: {} },
                                    disabledScript: { enabled: false, attributes: {} }
                                },
                                order: ['disabledComponentScript', 'disabledScript']
                            }
                        }
                    }
                ]
            },
            sceneId
        )

        expect(parsed.bindings).toEqual([
            {
                sceneEntityStableId: 'entity-disabled',
                scriptName: 'disabledEntityScript',
                attributeValues: {},
                sortOrder: 0,
                enabled: true,
                effectiveEnabled: false
            },
            {
                sceneEntityStableId: 'entity-enabled',
                scriptName: 'disabledComponentScript',
                attributeValues: {},
                sortOrder: 0,
                enabled: true,
                effectiveEnabled: false
            },
            {
                sceneEntityStableId: 'entity-enabled',
                scriptName: 'disabledScript',
                attributeValues: {},
                sortOrder: 1,
                enabled: false,
                effectiveEnabled: false
            }
        ])
    })

    it('keeps per-entity script order stable when Editor reorders scene entities', () => {
        const first: PlayCanvasEditorScenePayload = {
            schemaVersion: '1',
            entities: [
                {
                    id: 'entity-ship',
                    components: {
                        script: {
                            scripts: {
                                flightControl: { enabled: true, attributes: {} },
                                remoteShips: { enabled: true, attributes: {} }
                            },
                            order: ['flightControl', 'remoteShips']
                        }
                    }
                },
                {
                    id: 'entity-camera',
                    components: {
                        script: {
                            scripts: { followCamera: { enabled: true, attributes: {} } },
                            order: ['followCamera']
                        }
                    }
                }
            ]
        }
        const reordered: PlayCanvasEditorScenePayload = { ...first, entities: [...first.entities].reverse() }

        const project = (value: PlayCanvasEditorScenePayload) =>
            parseNativeSceneScriptBindings(value, sceneId)
                .bindings.map(({ sceneEntityStableId, scriptName, sortOrder }) => ({ sceneEntityStableId, scriptName, sortOrder }))
                .sort((left, right) => left.scriptName.localeCompare(right.scriptName))

        expect(project(reordered)).toEqual(project(first))
    })

    it('rejects order/content mismatch without dropping scripts', () => {
        expect(() =>
            parseNativeSceneScriptBindings(payload({ script: { scripts: { flightControl: { attributes: {} } }, order: [] } }), sceneId)
        ).toThrow(MetahubValidationError)
    })

    it('rejects the same script on multiple entities in the stage-1 profile', () => {
        const value: PlayCanvasEditorScenePayload = {
            schemaVersion: '1',
            entities: [
                {
                    id: 'entity-first',
                    components: { script: { scripts: { flightControl: { attributes: {} } }, order: ['flightControl'] } }
                },
                {
                    id: 'entity-second',
                    components: { script: { scripts: { flightControl: { attributes: {} } }, order: ['flightControl'] } }
                }
            ]
        }
        expect(() => parseNativeSceneScriptBindings(value, sceneId)).toThrow(MetahubValidationError)
    })

    it('rejects duplicate scene entity ids and non-object script attributes', () => {
        expect(() =>
            parseNativeSceneScriptBindings(
                {
                    schemaVersion: '1',
                    entities: [
                        { id: 'duplicate', components: {} },
                        { id: 'duplicate', components: {} }
                    ]
                },
                sceneId
            )
        ).toThrow(MetahubValidationError)
        expect(() =>
            parseNativeSceneScriptBindings(
                payload({ script: { scripts: { flightControl: { attributes: [] } }, order: ['flightControl'] } }),
                sceneId
            )
        ).toThrow(MetahubValidationError)
        expect(() =>
            parseNativeSceneScriptBindings(
                payload({ script: { scripts: { flightControl: { attributes: null } }, order: ['flightControl'] } }),
                sceneId
            )
        ).toThrow(MetahubValidationError)
    })

    it('moves a direct binding write into canonical scene JSON without duplicating the script', () => {
        const value: PlayCanvasEditorScenePayload = {
            schemaVersion: '1',
            entities: [
                {
                    id: 'entity-first',
                    components: {
                        script: {
                            scripts: {
                                flightControl: { enabled: true, attributes: { speed: 36 } },
                                followCamera: { enabled: true, attributes: {} }
                            },
                            order: ['flightControl', 'followCamera']
                        }
                    }
                },
                { id: 'entity-second', components: {} }
            ]
        }

        const next = applyDirectSceneScriptBindingToPayload(value, {
            sceneId,
            sceneEntityStableId: 'entity-second',
            scriptName: 'flightControl',
            attributeValues: { speed: 42 },
            sortOrder: 0,
            enabled: false
        })

        expect(parseNativeSceneScriptBindings(next, sceneId).bindings).toEqual([
            {
                sceneEntityStableId: 'entity-first',
                scriptName: 'followCamera',
                attributeValues: {},
                sortOrder: 0,
                enabled: true,
                effectiveEnabled: true
            },
            {
                sceneEntityStableId: 'entity-second',
                scriptName: 'flightControl',
                attributeValues: { speed: 42 },
                sortOrder: 0,
                enabled: false,
                effectiveEnabled: false
            }
        ])
        expect(value.entities[0].components?.script).toMatchObject({ order: ['flightControl', 'followCamera'] })
    })

    it('rejects a direct binding write to an entity missing from the canonical scene', () => {
        expect(() =>
            applyDirectSceneScriptBindingToPayload(payload({}), {
                sceneId,
                sceneEntityStableId: 'missing-entity',
                scriptName: 'flightControl',
                attributeValues: {},
                sortOrder: 0,
                enabled: true
            })
        ).toThrow(MetahubValidationError)
    })
})

class TestPlayCanvasProjectsService extends PlayCanvasProjectsService {
    reconcile(
        schemaName: string,
        projectId: string,
        targetSceneId: string,
        targetPayload: PlayCanvasEditorScenePayload,
        userId: string,
        executor: DbExecutor
    ) {
        return this.reconcileEditorSceneScriptBindings(schemaName, projectId, targetSceneId, targetPayload, userId, executor)
    }
}

describe('PlayCanvas scene binding reconciliation', () => {
    const projectId = '019e8afa-0000-7000-8000-000000000001'
    const userId = '019e8afa-0000-7000-8000-000000000009'
    const scriptAssetId = '019e8afa-0000-7000-8000-000000000003'

    it('persists native bindings and marks publication stale', async () => {
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('AS "assetFilePath"')) {
                return [{ id: scriptAssetId, scriptName: 'flightControl', version: 1 }]
            }
            if (sql.includes('FROM') && sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) {
                return []
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_scene_script_bindings')) {
                return [{ id: 'binding-1', sceneId, scriptAssetId, scriptName: 'flightControl', version: 1 }]
            }
            if (sql.includes('_mhb_playcanvas_publication_manifests')) return []
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const service = new TestPlayCanvasProjectsService({ query } as unknown as DbExecutor, {} as never)
        await service.reconcile(
            'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
            projectId,
            sceneId,
            payload({ script: { scripts: { flightControl: { attributes: { speed: 36 } } }, order: ['flightControl'] } }),
            userId,
            { query } as unknown as DbExecutor
        )
        expect(query.mock.calls.some(([sql]) => sql.includes('_mhb_playcanvas_publication_manifests'))).toBe(true)
    })

    it('fails closed when a native script has no matching script asset', async () => {
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('AS "assetFilePath"')) return []
            if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) return []
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const service = new TestPlayCanvasProjectsService({ query } as unknown as DbExecutor, {} as never)
        await expect(
            service.reconcile(
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                projectId,
                sceneId,
                payload({ script: { scripts: { missingScript: { attributes: {} } }, order: ['missingScript'] } }),
                userId,
                { query } as unknown as DbExecutor
            )
        ).rejects.toThrow(MetahubValidationError)
    })

    it('deletes every stale binding when the saved scene no longer has native script components', async () => {
        const bindings = [
            { id: 'binding-1', sceneId, scriptAssetId, scriptName: 'flightControl', version: 2 },
            { id: 'binding-2', sceneId, scriptAssetId: '019e8afa-0000-7000-8000-000000000004', scriptName: 'followCamera', version: 3 }
        ]
        const query = jest.fn(async (sql: string, params?: unknown[]) => {
            if (sql.includes('AS "assetFilePath"')) return []
            if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) return bindings
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_scene_script_bindings')) {
                return [{ id: params?.[2] }]
            }
            if (sql.includes('_mhb_playcanvas_publication_manifests')) return []
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const service = new TestPlayCanvasProjectsService({ query } as unknown as DbExecutor, {} as never)

        await service.reconcile('mhb_a1b2c3d4e5f67890abcdef1234567890_b1', projectId, sceneId, payload(undefined), userId, {
            query
        } as unknown as DbExecutor)

        const deletions = query.mock.calls.filter(
            ([sql]) => sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_scene_script_bindings')
        )
        expect(deletions).toHaveLength(2)
        expect(deletions.map(([, params]) => params?.slice(2, 4))).toEqual([
            ['binding-1', 2],
            ['binding-2', 3]
        ])
        expect(query.mock.calls.some(([sql]) => sql.includes('AS "assetFilePath"'))).toBe(false)
        expect(query.mock.calls.some(([sql]) => sql.includes('_mhb_playcanvas_publication_manifests'))).toBe(true)
    })

    it('fails closed without marking publications stale when unmanaged cleanup loses an optimistic race', async () => {
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('AS "assetFilePath"')) return []
            if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) {
                return [{ id: 'binding-1', sceneId, scriptAssetId, scriptName: 'flightControl', version: 2 }]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_scene_script_bindings')) return []
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const service = new TestPlayCanvasProjectsService({ query } as unknown as DbExecutor, {} as never)

        await expect(
            service.reconcile('mhb_a1b2c3d4e5f67890abcdef1234567890_b1', projectId, sceneId, payload(undefined), userId, {
                query
            } as unknown as DbExecutor)
        ).rejects.toThrow(MetahubConflictError)
        expect(query.mock.calls.some(([sql]) => sql.includes('_mhb_playcanvas_publication_manifests'))).toBe(false)
    })

    it('runs unmanaged binding cleanup inside the scene save transaction', async () => {
        const payloadPath = `playcanvas-projects/${projectId}/scenes/${sceneId}.json`
        const project = {
            id: projectId,
            codename: { _primary: 'en', locales: [{ locale: 'en', text: 'playcanvas_project' }] },
            displayName: { _primary: 'en', locales: [{ locale: 'en', text: 'PlayCanvas Project' }] },
            description: null,
            packageName: '@universo-react/playcanvas-editor-frontend',
            packageVersion: '0.1.0',
            compatibilityStatus: 'compatible',
            compatibilityNotes: {},
            schemaVersion: '1',
            settings: {},
            defaultSceneId: sceneId,
            publicationConfig: {},
            version: 1
        }
        let scene = {
            id: sceneId,
            projectId,
            codename: project.codename,
            displayName: project.displayName,
            payloadSchemaVersion: '1',
            payload: null,
            payloadFile: {
                provider: 'local',
                root: 'playcanvas-projects',
                path: payloadPath,
                mime: 'application/json',
                hash: 'a'.repeat(64),
                size: 42,
                status: 'ready'
            },
            checksum: 'a'.repeat(64),
            sortOrder: 0,
            publish: true,
            version: 1
        }
        let bindingDeleted = false
        const txQuery = jest.fn(async (sql: string) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.includes('SELECT') && sql.includes('_mhb_playcanvas_projects')) return [project]
            if (
                sql.includes('SELECT') &&
                sql.includes('_mhb_playcanvas_scenes') &&
                !sql.includes('_mhb_playcanvas_scene_script_bindings')
            ) {
                return [scene]
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_scenes')) {
                scene = { ...scene, payloadFile: { ...scene.payloadFile, status: 'missing' }, version: 2 }
                return [scene]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_scenes') && sql.includes("status = 'ready'")) {
                scene = { ...scene, checksum: 'b'.repeat(64), version: 3 }
                return [{ id: sceneId }]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_generated_artifacts')) return []
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_sourcefiles')) return []
            if (sql.includes('AS "assetFilePath"')) return []
            if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) {
                return [{ id: 'binding-1', sceneId, scriptAssetId, scriptName: 'flightControl', version: 2 }]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_scene_script_bindings')) {
                bindingDeleted = true
                return [{ id: 'binding-1' }]
            }
            if (sql.includes('_mhb_playcanvas_publication_manifests')) return []
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const tx = { query: txQuery } as unknown as DbExecutor
        const outerQuery = jest.fn()
        const exec = {
            query: outerQuery,
            transaction: jest.fn(async (callback: (executor: DbExecutor) => Promise<unknown>) => callback(tx))
        } as unknown as DbExecutor
        const fileService = {
            buildDefaultScenePath: jest.fn(() => payloadPath),
            stat: jest.fn(async () => ({ exists: true, checksum: 'a'.repeat(64), size: 42 })),
            write: jest.fn(async () => ({ sourcePath: payloadPath, checksum: 'b'.repeat(64), size: 42, mime: 'application/json' })),
            read: jest.fn(),
            deleteIfCurrentChecksum: jest.fn()
        }
        installPlayCanvasTransactionOutcomeTestSupport(exec)
        installPlayCanvasFileServiceOutcomeTestSupport(fileService)
        const service = new PlayCanvasProjectsService(
            exec,
            { ensureSchema: jest.fn(async () => 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1') } as never,
            fileService as never
        )

        await expect(
            service.saveEditorScene(
                'metahub-1',
                projectId,
                sceneId,
                { payload: payload(undefined), expectedCurrentChecksum: 'a'.repeat(64) },
                userId
            )
        ).resolves.toMatchObject({ checksum: 'b'.repeat(64) })

        expect(exec.transaction).toHaveBeenCalledTimes(1)
        expect(outerQuery).not.toHaveBeenCalled()
        expect(bindingDeleted).toBe(true)
        expect(txQuery.mock.calls.some(([sql]) => sql.includes('_mhb_playcanvas_publication_manifests'))).toBe(true)
    })

    it('routes direct binding writes through canonical scene save and preserves the requested binding id', async () => {
        const bindingId = '019e8afa-0000-7000-8000-000000000005'
        const input = {
            id: bindingId,
            sceneId,
            sceneEntityStableId: 'entity-ship',
            scriptAssetId,
            scriptName: 'flightControl',
            attributeValues: { speed: 42 },
            bindingSchemaVersion: '1' as const,
            platformoEntityId: null,
            sortOrder: 0,
            enabled: true
        }
        let bindingListReads = 0
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('FROM') && sql.includes('_mhb_playcanvas_projects')) {
                return [{ id: projectId, version: 1 }]
            }
            if (sql.includes('FROM') && sql.includes('_mhb_playcanvas_script_assets') && sql.includes('sa.id = $2')) {
                return [{ id: scriptAssetId, scriptName: 'flightControl', version: 1 }]
            }
            if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) {
                bindingListReads += 1
                return bindingListReads === 1 ? [] : [{ ...input, version: 1 }]
            }
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const service = new PlayCanvasProjectsService(
            { query } as unknown as DbExecutor,
            { ensureSchema: jest.fn(async () => 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1') } as never
        )
        jest.spyOn(service, 'readEditorScene').mockResolvedValue({
            scene: { id: sceneId, checksum: 'a'.repeat(64), version: 1 } as never,
            payload: payload({})
        })
        const save = jest.spyOn(service as never, 'saveEditorSceneUnlocked').mockResolvedValue({
            scene: { id: sceneId, version: 2 } as never,
            checksum: 'b'.repeat(64)
        })

        await expect(service.writeSceneScriptBinding('metahub-1', projectId, input, userId)).resolves.toMatchObject({ id: bindingId })
        expect(save).toHaveBeenCalledWith(
            'metahub-1',
            projectId,
            sceneId,
            expect.objectContaining({ expectedCurrentChecksum: 'a'.repeat(64) }),
            userId,
            expect.anything(),
            expect.objectContaining({ preferredBindingIds: new Map([[scriptAssetId, bindingId]]) })
        )
        const savedPayload = save.mock.calls[0]?.[3].payload as PlayCanvasEditorScenePayload
        expect(parseNativeSceneScriptBindings(savedPayload, sceneId).bindings[0]).toMatchObject({
            scriptName: 'flightControl',
            attributeValues: { speed: 42 }
        })
    })

    it('rejects duplicate direct bindings before changing the canonical scene', async () => {
        const input = {
            id: '019e8afa-0000-7000-8000-000000000005',
            sceneId,
            sceneEntityStableId: 'entity-ship',
            scriptAssetId,
            scriptName: 'flightControl',
            attributeValues: {},
            bindingSchemaVersion: '1' as const,
            platformoEntityId: null,
            sortOrder: 0,
            enabled: true
        }
        const query = jest.fn(async (sql: string) => {
            if (sql.includes('_mhb_playcanvas_projects')) return [{ id: projectId, version: 1 }]
            if (sql.includes('_mhb_playcanvas_script_assets') && sql.includes('sa.id = $2')) {
                return [{ id: scriptAssetId, scriptName: 'flightControl', version: 1 }]
            }
            if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('ORDER BY b.sort_order')) {
                return [
                    { ...input, id: 'binding-1', version: 1 },
                    { ...input, id: 'binding-2', version: 1 }
                ]
            }
            throw new Error(`Unexpected SQL: ${sql}`)
        })
        const service = new PlayCanvasProjectsService(
            { query } as unknown as DbExecutor,
            { ensureSchema: jest.fn(async () => 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1') } as never
        )
        jest.spyOn(service, 'readEditorScene').mockResolvedValue({ scene: {} as never, payload: payload({}) })
        const save = jest.spyOn(service as never, 'saveEditorSceneUnlocked')

        await expect(service.writeSceneScriptBinding('metahub-1', projectId, input, userId)).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.runtime.duplicateScriptBinding' })
        })
        expect(save).not.toHaveBeenCalled()
    })
})
