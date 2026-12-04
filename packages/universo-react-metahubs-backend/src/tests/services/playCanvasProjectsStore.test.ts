import type { DbExecutor } from '@universo-react/utils'
import { findSystemTableDefinition } from '../../domains/metahubs/services/systemTableDefinitions'
import {
    clearPlayCanvasDefaultProjectPointers,
    deletePlayCanvasAssetsByIds,
    listPlayCanvasEditorDocumentIds,
    listPlayCanvasEditorDocumentIdHistory,
    listPlayCanvasAssetsByEditorDocumentIds,
    markPlayCanvasAssetFileReferenceReady,
    markPlayCanvasAssetFileReferenceMissing,
    listPlayCanvasReadyArtifactScriptIds,
    markPlayCanvasGeneratedArtifactsStale,
    markPlayCanvasProjectFileReferenceReady,
    playCanvasProjectFileReferenceExists,
    playCanvasProjectMetadataFileReferenceExists,
    persistPlayCanvasAssetEditorDocumentId,
    replacePlayCanvasPublicationManifests,
    restoreSoftDeletedPlayCanvasProject,
    softDeletePlayCanvasProject,
    softDeletePlayCanvasSceneScriptBinding,
    summarizePlayCanvasProject,
    updatePlayCanvasAssetTreeMetadata,
    upsertPlayCanvasAsset,
    upsertPlayCanvasGeneratedArtifact,
    upsertPlayCanvasScene,
    upsertPlayCanvasSceneScriptBinding,
    upsertPlayCanvasScriptAsset,
    upsertPlayCanvasSourceFile
} from '../../domains/playcanvas-projects/services/playCanvasProjectsStore'

const makeExec = (responses: unknown[][] = []): DbExecutor => {
    const query = jest.fn(async () => responses.shift() ?? [])
    const exec = {
        query,
        transaction: jest.fn(async (callback: (tx: DbExecutor) => Promise<unknown>) => callback(exec as unknown as DbExecutor))
    }
    return exec as unknown as DbExecutor
}

describe('playCanvasProjectsStore', () => {
    it('defines active scene/script binding uniqueness without a new structure version', () => {
        const table = findSystemTableDefinition('_mhb_playcanvas_scene_script_bindings')
        expect(table?.indexes).toContainEqual({
            name: 'idx_mhb_playcanvas_scene_binding_script_active',
            columns: ['scene_id', 'script_asset_id'],
            unique: true,
            where: '_upl_deleted = false AND _mhb_deleted = false'
        })
    })

    it('guards historical editor document id casts with canonical integer bounds', async () => {
        const exec = makeExec([[{ documentId: 1 }, { documentId: 2_147_483_647 }, { documentId: null }]])

        await expect(listPlayCanvasEditorDocumentIds(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1')).resolves.toEqual([
            1, 2_147_483_647
        ])

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain('CASE')
        expect(String(sql)).toContain("THEN (metadata->>'editorDocumentId')::integer")
        expect(String(sql)).not.toContain("SELECT DISTINCT (metadata->>'editorDocumentId')::integer")
        expect(params).toEqual(['project-1'])
    })

    it('keeps tombstoned asset document identities in the editor id history', async () => {
        const exec = makeExec([
            [
                { assetId: 'deleted-asset', documentId: 77 },
                { assetId: 'active-asset', documentId: 88 },
                { assetId: 'invalid-metadata', documentId: null }
            ]
        ])

        await expect(listPlayCanvasEditorDocumentIdHistory(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1')).resolves.toEqual([
            { assetId: 'deleted-asset', documentId: 77 },
            { assetId: 'active-asset', documentId: 88 }
        ])

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain('id::text AS "assetId"')
        expect(String(sql)).not.toContain('_upl_deleted = false')
        expect(String(sql)).not.toContain('_mhb_deleted = false')
        expect(params).toEqual(['project-1'])
    })

    it('looks up only requested active assets by their persisted Editor document ids', async () => {
        const exec = makeExec([
            [
                { documentId: '123', assetCount: 1 },
                { documentId: '2147483647', assetCount: 1 }
            ]
        ])

        await expect(
            listPlayCanvasAssetsByEditorDocumentIds(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1', [123, 2_147_483_647])
        ).resolves.toEqual([123, 2_147_483_647])

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain("metadata->>'editorDocumentId' = ANY($2::text[])")
        expect(String(sql)).toContain('_upl_deleted = false')
        expect(String(sql)).toContain('_mhb_deleted = false')
        expect(params).toEqual(['project-1', ['123', '2147483647']])
    })

    it('fails closed when persisted Editor document ids collide', async () => {
        const exec = makeExec([[{ documentId: '123', assetCount: 2 }]])

        await expect(
            listPlayCanvasAssetsByEditorDocumentIds(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1', [123])
        ).rejects.toThrow('PlayCanvas Editor asset document identity is ambiguous')
    })

    it('casts UUID asset ids before soft-deleting editor assets', async () => {
        const assetId = '019e8afa-0000-7000-8000-000000000001'
        const exec = makeExec([[], [{ id: assetId, file_ref: null }]])

        await expect(
            deletePlayCanvasAssetsByIds(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                [assetId],
                '019e8afa-0000-7000-8000-000000000002'
            )
        ).resolves.toEqual([{ id: assetId, file_ref: null }])

        const [sql, params] = jest.mocked(exec.query).mock.calls.at(-1) ?? []
        expect(String(sql)).toContain('id = ANY($2::uuid[])')
        expect(params).toEqual(['project-1', [assetId], '019e8afa-0000-7000-8000-000000000002'])
    })

    it('guards asset deletion with the captured optimistic versions', async () => {
        const assetId = '019e8afa-0000-7000-8000-000000000001'
        const exec = makeExec([[], [{ id: assetId, file_ref: null }]])

        await deletePlayCanvasAssetsByIds(
            exec,
            'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
            'project-1',
            [assetId],
            '019e8afa-0000-7000-8000-000000000002',
            [{ id: assetId, version: 3 }]
        )

        const [sql, params] = jest.mocked(exec.query).mock.calls.at(-1) ?? []
        expect(String(sql)).toContain('jsonb_to_recordset($4::jsonb)')
        expect(params).toEqual([
            'project-1',
            [assetId],
            '019e8afa-0000-7000-8000-000000000002',
            JSON.stringify([{ id: assetId, version: 3 }])
        ])
    })

    it('soft-deletes script bindings, generated artifacts and script assets before their owning asset', async () => {
        const assetId = '019e8afa-0000-7000-8000-000000000001'
        const scriptAssetId = '019e8afa-0000-7000-8000-000000000003'
        const exec = makeExec([
            [{ id: scriptAssetId }],
            [{ id: 'binding-1' }],
            [{ id: 'artifact-1' }],
            [{ id: scriptAssetId }],
            [{ id: 'manifest-1' }],
            [{ id: assetId, file_ref: null }]
        ])

        await deletePlayCanvasAssetsByIds(
            exec,
            'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
            'project-1',
            [assetId],
            '019e8afa-0000-7000-8000-000000000002',
            [{ id: assetId, version: 3 }]
        )

        const sqlCalls = jest.mocked(exec.query).mock.calls.map(([sql]) => String(sql))
        expect(sqlCalls[1]).toContain('UPDATE')
        expect(sqlCalls[1]).toContain('_mhb_playcanvas_scene_script_bindings')
        expect(sqlCalls[2]).toContain('_mhb_playcanvas_generated_artifacts')
        expect(sqlCalls[3]).toContain('_mhb_playcanvas_script_assets')
        expect(sqlCalls[4]).toContain('published = false')
        expect(sqlCalls[5]).toContain('UPDATE')
        expect(sqlCalls[5]).toContain('_mhb_playcanvas_assets')
        // Every PostgreSQL placeholder used by the cascade must be bound;
        // mocked stores otherwise hide `$3`-with-two-params mistakes.
        for (const [sql, params] of jest.mocked(exec.query).mock.calls) {
            const maximumPlaceholder = Math.max(...Array.from(String(sql).matchAll(/\$(\d+)/g), (match) => Number(match[1])))
            expect(params?.length ?? 0).toBeGreaterThanOrEqual(maximumPlaceholder)
        }
    })

    it('soft-deletes a project and its dependent PlayCanvas rows', async () => {
        const exec = makeExec([
            [
                {
                    id: 'project-1',
                    codename: {},
                    displayName: {},
                    description: null,
                    packageName: '@universo-react/playcanvas-editor-frontend',
                    packageVersion: null,
                    compatibilityStatus: 'compatible',
                    compatibilityNotes: {},
                    schemaVersion: '1',
                    settings: {},
                    defaultSceneId: null,
                    publicationConfig: {},
                    version: 2
                }
            ]
        ])

        const deleted = await softDeletePlayCanvasProject(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1', 'user-1')

        expect(deleted?.id).toBe('project-1')
        const sqlCalls = jest.mocked(exec.query).mock.calls.map(([sql]) => String(sql))
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_scene_script_bindings'))).toBe(true)
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_generated_artifacts'))).toBe(true)
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_script_assets'))).toBe(true)
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_publication_manifests'))).toBe(true)
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_assets'))).toBe(true)
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_scenes'))).toBe(true)
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_package_compatibility'))).toBe(true)
    })

    it('restores the parent project when a child soft-delete update fails', async () => {
        const exec = {
            query: jest.fn(async (sql: string) => {
                if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_projects') && sql.includes('RETURNING')) {
                    return [
                        {
                            id: 'project-1',
                            codename: {},
                            displayName: {},
                            description: null,
                            packageName: '@universo-react/playcanvas-editor-frontend',
                            packageVersion: null,
                            compatibilityStatus: 'compatible',
                            compatibilityNotes: {},
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: null,
                            publicationConfig: {},
                            version: 2
                        }
                    ]
                }
                if (sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('_upl_deleted = true')) {
                    throw new Error('child update failed')
                }
                return []
            })
        } as unknown as DbExecutor

        await expect(softDeletePlayCanvasProject(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1', 'user-1')).rejects.toThrow(
            'child update failed'
        )

        const sqlCalls = jest.mocked(exec.query).mock.calls.map(([sql]) => String(sql))
        expect(sqlCalls.some((sql) => sql.includes('_upl_deleted = false') && sql.includes('_mhb_playcanvas_projects'))).toBe(true)
    })

    it('replaces branch PlayCanvas publication manifests and marks stale rows deleted', async () => {
        const exec = makeExec()

        await replacePlayCanvasPublicationManifests(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', {
            projectIds: ['019e8afa-0000-7000-8000-000000000001'],
            manifests: [
                {
                    schemaVersion: '1',
                    projectId: '019e8afa-0000-7000-8000-000000000001',
                    sceneId: '019e8afa-0000-7000-8000-000000000002',
                    checksum: 'manifest-checksum',
                    assets: [],
                    scripts: [],
                    metadata: { sourceProjectChecksum: 'source-checksum' }
                }
            ],
            userId: 'user-1',
            replaceScope: 'branch'
        })

        const calls = jest.mocked(exec.query).mock.calls
        expect(calls).toHaveLength(2)
        expect(jest.mocked(exec.transaction)).toHaveBeenCalledTimes(1)
        expect(String(calls[0]?.[0])).toContain('UPDATE "mhb_a1b2c3d4e5f67890abcdef1234567890_b1"."_mhb_playcanvas_publication_manifests"')
        expect(String(calls[0]?.[0])).toContain('published = false')
        expect(String(calls[0]?.[0])).not.toContain('project_id::text = ANY')
        expect(String(calls[0]?.[0])).toContain('_upl_deleted_by = $1')
        expect(String(calls[0]?.[0])).not.toContain('$2')
        expect(calls[0]?.[1]).toEqual(['user-1'])
        expect(String(calls[1]?.[0])).toContain(
            'INSERT INTO "mhb_a1b2c3d4e5f67890abcdef1234567890_b1"."_mhb_playcanvas_publication_manifests"'
        )
        expect(calls[1]?.[1]).toEqual([
            '019e8afa-0000-7000-8000-000000000001',
            '019e8afa-0000-7000-8000-000000000002',
            '1',
            JSON.stringify({
                schemaVersion: '1',
                projectId: '019e8afa-0000-7000-8000-000000000001',
                sceneId: '019e8afa-0000-7000-8000-000000000002',
                checksum: 'manifest-checksum',
                assets: [],
                scripts: [],
                metadata: { sourceProjectChecksum: 'source-checksum' }
            }),
            'manifest-checksum',
            'source-checksum',
            'user-1'
        ])
    })

    it('keeps previous publication manifests when inserting a replacement fails', async () => {
        const tx = { query: jest.fn(async () => []) } as unknown as DbExecutor
        jest.mocked(tx.query)
            .mockImplementationOnce(async () => [])
            .mockRejectedValueOnce(new Error('insert failed'))
        const exec = {
            query: jest.fn(),
            transaction: jest.fn(async (callback: (transactionExec: DbExecutor) => Promise<unknown>) => callback(tx))
        } as unknown as DbExecutor

        await expect(
            replacePlayCanvasPublicationManifests(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', {
                projectIds: ['019e8afa-0000-7000-8000-000000000001'],
                manifests: [
                    {
                        schemaVersion: '1',
                        projectId: '019e8afa-0000-7000-8000-000000000001',
                        sceneId: '019e8afa-0000-7000-8000-000000000002',
                        checksum: 'manifest-checksum',
                        assets: [],
                        scripts: [],
                        metadata: {}
                    }
                ],
                userId: 'user-1',
                replaceScope: 'projects'
            })
        ).rejects.toThrow('insert failed')

        expect(jest.mocked(exec.transaction)).toHaveBeenCalledTimes(1)
        expect(jest.mocked(exec.query)).not.toHaveBeenCalled()
        expect(jest.mocked(tx.query)).toHaveBeenCalledTimes(2)
    })

    it('clears package config default project pointers when the referenced project is deleted', async () => {
        const exec = makeExec()

        await clearPlayCanvasDefaultProjectPointers(exec, 'metahub-1', 'project-1', 'user-1')

        expect(jest.mocked(exec.query).mock.calls[0]?.[0]).toContain('"metahubs"."rel_metahub_packages"')
        expect(jest.mocked(exec.query).mock.calls[0]?.[0]).toContain("config #>> '{playcanvasProject,defaultProjectId}' = $2")
        expect(jest.mocked(exec.query).mock.calls[0]?.[1]).toEqual(['metahub-1', 'project-1', 'user-1'])
    })

    it('can restore soft-deleted project metadata when file cleanup fails', async () => {
        const exec = makeExec()
        const deletionToken = new Date('2026-06-03T00:00:00.000Z')

        await restoreSoftDeletedPlayCanvasProject(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1', 'user-1', deletionToken)

        const sqlCalls = jest.mocked(exec.query).mock.calls.map(([sql]) => String(sql))
        expect(sqlCalls).toHaveLength(9)
        expect(sqlCalls[0]).toContain('_mhb_playcanvas_projects')
        expect(sqlCalls[0]).toContain('_upl_deleted = false')
        expect(sqlCalls.some((sql) => sql.includes('_mhb_playcanvas_publication_manifests'))).toBe(true)
        expect(sqlCalls.every((sql) => sql.includes('_upl_deleted_by = $2'))).toBe(true)
        expect(sqlCalls.every((sql) => sql.includes('_upl_deleted_at = $3'))).toBe(true)
        expect(jest.mocked(exec.query).mock.calls.every((call) => call[1]?.[2] === deletionToken)).toBe(true)
    })

    it('checks project-level file references against scene, asset, and generated artifact metadata', async () => {
        const exec = makeExec([[{ exists: 't' }]])

        await expect(
            playCanvasProjectFileReferenceExists(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'playcanvas-projects/project-1/scenes/main.json'
            )
        ).resolves.toBe(true)

        const sql = String(jest.mocked(exec.query).mock.calls[0]?.[0])
        expect(sql).toContain('_mhb_playcanvas_scenes')
        expect(sql).toContain("s.payload_file #>> '{path}' = $2")
        expect(sql).toContain('_mhb_playcanvas_assets')
        expect(sql).toContain("a.file_ref #>> '{path}' = $2")
        expect(sql).toContain('_mhb_playcanvas_generated_artifacts')
        expect(sql).toContain("ga.output_file #>> '{path}' = $2")
    })

    it('checks project metadata file references without treating asset files as project-level owners', async () => {
        const exec = makeExec([[{ exists: false }]])

        await expect(
            playCanvasProjectMetadataFileReferenceExists(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'playcanvas-projects/project-1/assets/texture.png'
            )
        ).resolves.toBe(false)

        const sql = String(jest.mocked(exec.query).mock.calls[0]?.[0])
        expect(sql).toContain('_mhb_playcanvas_scenes')
        expect(sql).toContain('_mhb_playcanvas_generated_artifacts')
        expect(sql).toContain('_mhb_playcanvas_assets')
        expect(sql).toContain('JOIN')
        expect(sql).not.toContain("a.file_ref #>> '{path}' = $2")
    })

    it('keeps generated artifact output checksum nullable until a file write supplies a hash', async () => {
        const exec = makeExec([
            [
                {
                    id: 'artifact-1',
                    scriptAssetId: 'script-1',
                    sourceModuleId: null,
                    sourceModuleCodename: null,
                    sourceModulePath: null,
                    sourceChecksum: null,
                    outputFile: {
                        provider: 'local',
                        root: 'playcanvas-projects',
                        path: 'playcanvas-projects/project-1/generated/script.mjs',
                        mime: 'text/javascript',
                        status: 'missing'
                    },
                    scriptName: 'FlightController',
                    moduleExportName: null,
                    scriptKind: 'esm',
                    parseStatus: 'missing',
                    generatedAt: null,
                    parsedAt: null,
                    version: 1
                }
            ]
        ])

        await upsertPlayCanvasGeneratedArtifact(
            exec,
            'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
            'project-1',
            {
                id: 'artifact-1',
                scriptAssetId: 'script-1',
                sourceModuleId: null,
                sourceModuleCodename: null,
                sourceModulePath: null,
                sourceChecksum: null,
                outputFile: {
                    provider: 'local',
                    root: 'playcanvas-projects',
                    path: 'playcanvas-projects/project-1/generated/script.mjs',
                    hash: null,
                    mime: 'text/javascript',
                    status: 'missing'
                },
                scriptName: 'FlightController',
                moduleExportName: null,
                scriptKind: 'esm',
                parseStatus: 'missing',
                generatedAt: null,
                parsedAt: null
            },
            'user-1'
        )

        expect(jest.mocked(exec.query).mock.calls[0]?.[1]?.[9]).toBeNull()
    })

    it('does not insert a new sourcefile row when a guarded upsert misses the expected version', async () => {
        const exec = makeExec([[]])

        await expect(
            upsertPlayCanvasSourceFile(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                '019e8afa-0000-7000-8000-000000000001',
                {
                    id: '019e8afa-0000-7000-8000-000000000105',
                    stableSourceFileId: 'main-script',
                    name: 'main-script.js',
                    virtualPath: ['main-script.js'],
                    file: {
                        provider: 'local',
                        root: 'playcanvas-projects',
                        path: 'playcanvas-projects/019e8afa-0000-7000-8000-000000000001/sourcefiles/main-script.js',
                        hash: null,
                        size: null,
                        mime: 'text/javascript',
                        status: 'missing'
                    },
                    scriptKind: 'esm',
                    checksum: null,
                    parsedAttributes: {},
                    parseStatus: 'missing',
                    parseDiagnostics: null,
                    publish: true,
                    expectedVersion: 7
                },
                'user-1'
            )
        ).resolves.toBeNull()

        const sql = String(jest.mocked(exec.query).mock.calls[0]?.[0])
        expect(sql).toContain('SELECT $1, $2, $3')
        expect(sql).toContain('WHERE $18::integer IS NULL')
        expect(sql).toContain('OR EXISTS')
        expect(sql).toContain('current_sourcefile.id = $1')
        expect(sql).toContain('current_sourcefile._upl_version = $18')
        expect(jest.mocked(exec.query).mock.calls[0]?.[1]?.[17]).toBe(7)
    })

    it('reports whether project file metadata ready markers touched any rows', async () => {
        const exec = makeExec([[{ id: 'scene-1' }], []])

        await expect(
            markPlayCanvasProjectFileReferenceReady(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'playcanvas-projects/project-1/scenes/main.json',
                { checksum: 'a'.repeat(64), size: 2, mime: 'application/json' },
                'user-1'
            )
        ).resolves.toBe(true)

        const sqlCalls = jest.mocked(exec.query).mock.calls.map(([sql]) => String(sql))
        expect(sqlCalls[0]).toContain('RETURNING id')
        expect(sqlCalls[1]).toContain('RETURNING ga.id')
        expect(sqlCalls[0]).toContain("'hash', $3::text")
        expect(sqlCalls[0]).toContain("'size', $4::integer")
        expect(sqlCalls[0]).toContain("'mime', $5::text")
        expect(sqlCalls[0]).toContain('checksum = $3::text')
        expect(sqlCalls[0]).toContain('_upl_updated_by = $6::uuid')
        expect(sqlCalls[1]).toContain("'hash', $3::text")
        expect(sqlCalls[1]).toContain("'size', $4::integer")
        expect(sqlCalls[1]).toContain("'mime', $5::text")
        expect(sqlCalls[1]).toContain('output_checksum = $3::text')
        expect(sqlCalls[1]).toContain('_upl_updated_by = $6::uuid')
    })

    it('reports false when asset file metadata missing markers touch no rows', async () => {
        const exec = makeExec([[]])

        await expect(
            markPlayCanvasAssetFileReferenceMissing(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'asset-1',
                'playcanvas-projects/project-1/assets/texture.png',
                'user-1'
            )
        ).resolves.toBe(false)

        expect(String(jest.mocked(exec.query).mock.calls[0]?.[0])).toContain('RETURNING id')
    })

    it('casts asset file ready marker parameters for nullable MIME updates', async () => {
        const exec = makeExec([[{ id: 'asset-1' }]])

        await expect(
            markPlayCanvasAssetFileReferenceReady(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'asset-1',
                'playcanvas-projects/project-1/assets/data.json',
                { checksum: 'b'.repeat(64), size: 12, mime: null },
                'user-1'
            )
        ).resolves.toBe(true)

        const sql = String(jest.mocked(exec.query).mock.calls[0]?.[0])
        expect(sql).toContain("'hash', $4::text")
        expect(sql).toContain("'size', $5::integer")
        expect(sql).toContain("'mime', $6::text")
        expect(sql).toContain('file_hash = $4::text')
        expect(sql).toContain('mime = $6::text')
        expect(sql).toContain('_upl_updated_by = $7::uuid')
    })

    it('only treats generated artifacts with the current source checksum as ready', async () => {
        const exec = makeExec([[{ script_asset_id: 'script-1' }]])

        await expect(listPlayCanvasReadyArtifactScriptIds(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', 'project-1')).resolves.toEqual(
            new Set(['script-1'])
        )

        const sql = String(jest.mocked(exec.query).mock.calls[0]?.[0])
        expect(sql).toContain('ga.source_checksum IS NOT NULL')
        expect(sql).toContain('ga.source_checksum = a.file_hash')
    })

    it('marks stale generated artifacts unavailable before recompilation', async () => {
        const exec = makeExec([[]])

        await expect(
            markPlayCanvasGeneratedArtifactsStale(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'script-1',
                'a'.repeat(64),
                'user-1'
            )
        ).resolves.toBeUndefined()

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain("parse_status = 'missing'")
        expect(String(sql)).toContain('ga.source_checksum IS DISTINCT FROM $3::text')
        expect(params).toEqual(['project-1', 'script-1', 'a'.repeat(64), 'user-1'])
    })

    it('summarizes PlayCanvas project health across scene, asset, script, and generated artifact blockers', async () => {
        const exec = makeExec([[{ sceneCount: '1', assetCount: '1', scriptCount: '1', generatedArtifactCount: '1', blockingCount: '3' }]])

        const summary = await summarizePlayCanvasProject(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', {
            id: 'project-1',
            codename: {},
            displayName: {},
            description: null,
            packageName: '@universo-react/playcanvas-editor-frontend',
            packageVersion: null,
            compatibilityStatus: 'compatible',
            compatibilityNotes: {},
            schemaVersion: '1',
            settings: {},
            defaultSceneId: null,
            publicationConfig: {},
            version: 1
        })

        expect(summary.status).toBe('publishBlocking')
        expect(summary.publishable).toBe(false)
        const sql = String(jest.mocked(exec.query).mock.calls[0]?.[0])
        expect(sql).toContain("COALESCE(status, 'missing') <> 'ready'")
        expect(sql).toContain('file_ref IS NOT NULL')
        expect(sql).toContain("COALESCE(file_ref->>'path', '') <> ''")
        expect(sql).toContain("COALESCE(sa.parse_status, 'missing') <> 'ready'")
        expect(sql).toContain("COALESCE(ga.parse_status, 'missing') <> 'ready'")
        expect(sql).toContain('"publishableSceneCount"')
        expect(sql).toContain("s.payload_file->>'provider' = 'local'")
    })

    it('marks a project publishable only when a ready publishable scene can be exported', async () => {
        const exec = makeExec([
            [
                {
                    sceneCount: '1',
                    assetCount: '0',
                    scriptCount: '0',
                    generatedArtifactCount: '0',
                    blockingCount: '0',
                    publishableSceneCount: '1'
                }
            ]
        ])

        const summary = await summarizePlayCanvasProject(exec, 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1', {
            id: 'project-1',
            codename: {},
            displayName: {},
            description: null,
            packageName: '@universo-react/playcanvas-editor-frontend',
            packageVersion: null,
            compatibilityStatus: 'compatible',
            compatibilityNotes: {},
            schemaVersion: '1',
            settings: {},
            defaultSceneId: '018f8a78-7b8f-7c1d-a111-222233334445',
            publicationConfig: {},
            version: 1
        })

        expect(summary.status).toBe('ready')
        expect(summary.publishable).toBe(true)
        expect(jest.mocked(exec.query).mock.calls[0]?.[1]).toEqual(['project-1', '018f8a78-7b8f-7c1d-a111-222233334445'])
    })

    it('soft-deletes scene script bindings with project scope, optimistic version confirmation, and RETURNING', async () => {
        const schema = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'
        const bindingId = '019e8afa-0000-7000-8000-000000000001'
        const sceneId = '019e8afa-0000-7000-8000-000000000002'
        const userId = '019e8afa-0000-7000-8000-000000000003'
        const exec = makeExec([[{ id: bindingId }]])

        await expect(softDeletePlayCanvasSceneScriptBinding(exec, schema, 'project-1', sceneId, bindingId, 4, userId)).resolves.toBe(true)

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain('UPDATE')
        expect(String(sql)).toContain('_mhb_playcanvas_scene_script_bindings')
        expect(String(sql)).toContain('s.project_id = $1')
        expect(String(sql)).toContain('b.scene_id = $2')
        expect(String(sql)).toContain('b.id = $3')
        expect(String(sql)).toContain('b._upl_version = $4')
        expect(String(sql)).toContain('b._upl_deleted = false')
        expect(String(sql)).toContain('b._mhb_deleted = false')
        expect(String(sql)).toContain('RETURNING b.id')
        expect(params).toEqual(['project-1', sceneId, bindingId, 4, userId])
    })

    it('returns false when a scene script binding optimistic delete confirms zero rows', async () => {
        const exec = makeExec([[]])

        await expect(
            softDeletePlayCanvasSceneScriptBinding(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                'scene-1',
                'binding-1',
                4,
                'user-1'
            )
        ).resolves.toBe(false)
    })

    it('guards child PlayCanvas upserts against cross-project conflict ownership changes', async () => {
        const exec = makeExec()
        const schema = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

        await upsertPlayCanvasScriptAsset(
            exec,
            schema,
            'project-1',
            {
                id: 'script-1',
                assetId: 'asset-1',
                moduleId: null,
                moduleCodename: null,
                moduleSourcePath: null,
                scriptName: 'Ship',
                scriptKind: 'esm',
                parsedAttributes: {},
                parseStatus: 'ready',
                parseDiagnostics: null
            },
            'user-1'
        )
        await upsertPlayCanvasSceneScriptBinding(
            exec,
            schema,
            'project-1',
            {
                id: 'binding-1',
                sceneId: 'scene-1',
                sceneEntityStableId: 'entity-1',
                scriptAssetId: 'script-1',
                scriptName: 'Ship',
                attributeValues: {},
                bindingSchemaVersion: '1',
                platformoEntityId: null,
                sortOrder: 0,
                enabled: true
            },
            'user-1'
        )
        await upsertPlayCanvasGeneratedArtifact(
            exec,
            schema,
            'project-1',
            {
                id: 'artifact-1',
                scriptAssetId: 'script-1',
                sourceModuleId: null,
                sourceModuleCodename: null,
                sourceModulePath: null,
                sourceChecksum: null,
                outputFile: {
                    provider: 'local',
                    root: 'playcanvas-projects',
                    path: 'playcanvas-projects/project-1/generated/ship.mjs',
                    hash: null,
                    mime: 'text/javascript'
                },
                scriptName: 'Ship',
                moduleExportName: null,
                scriptKind: 'esm',
                parseStatus: 'ready',
                generatedAt: null,
                parsedAt: null
            },
            'user-1'
        )

        const sqlCalls = jest.mocked(exec.query).mock.calls.map(([sql]) => String(sql))
        expect(sqlCalls[0]).toContain('current_asset.project_id = $2')
        expect(sqlCalls[1]).toContain('current_scene.project_id = $2')
        expect(sqlCalls[1]).toContain('current_asset.project_id = $2')
        expect(sqlCalls[2]).toContain('current_asset.project_id = $2')
        expect(sqlCalls[0]).toContain('$13::integer IS NULL')
        expect(sqlCalls[1]).toContain('$13::integer IS NULL')
        expect(sqlCalls[1]).toContain('duplicate_binding.script_asset_id = $5')
        expect(sqlCalls[1]).toContain('duplicate_binding.id <> $1')
        expect(sqlCalls[1]).toContain('."_mhb_playcanvas_scene_script_bindings".scene_id = $3')
        expect(sqlCalls[1]).toContain('."_mhb_playcanvas_scene_script_bindings".script_asset_id = $5')
        expect(sqlCalls[2]).toContain('$19::integer IS NULL')
        expect(jest.mocked(exec.query).mock.calls[0]?.[1]?.[12]).toBeNull()
        expect(jest.mocked(exec.query).mock.calls[1]?.[1]?.[12]).toBeNull()
        expect(jest.mocked(exec.query).mock.calls[2]?.[1]?.[18]).toBeNull()
        expect(sqlCalls[2]).toContain("jsonb_build_object('path', output_path, 'hash', output_checksum, 'mime', output_mime)")
        expect(jest.mocked(exec.query).mock.calls[2]?.[1]?.slice(8, 11)).toEqual([
            'playcanvas-projects/project-1/generated/ship.mjs',
            null,
            'text/javascript'
        ])
        expect(jest.mocked(exec.query).mock.calls[2]?.[1]?.[14]).toBe('missing')
    })

    it('defaults new local scene and asset file references to missing until file storage confirms readiness', async () => {
        const exec = makeExec([
            [
                {
                    id: 'scene-1',
                    projectId: 'project-1',
                    codename: {},
                    displayName: {},
                    payloadSchemaVersion: '1',
                    payload: null,
                    payloadFile: null,
                    checksum: null,
                    sortOrder: 0,
                    publish: true,
                    version: 1
                }
            ],
            [
                {
                    id: 'asset-1',
                    projectId: 'project-1',
                    stableAssetId: 'asset-1',
                    type: 'texture',
                    name: 'Texture',
                    virtualPath: ['assets', 'texture.json'],
                    file: null,
                    metadata: {},
                    publish: true,
                    version: 1
                }
            ]
        ])
        const schema = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

        await upsertPlayCanvasScene(
            exec,
            schema,
            'project-1',
            {
                id: 'scene-1',
                codename: {},
                displayName: {},
                payloadSchemaVersion: '1',
                payload: null,
                payloadFile: {
                    provider: 'local',
                    root: 'playcanvas-projects',
                    path: 'playcanvas-projects/project-1/scenes/main.json',
                    hash: null,
                    mime: 'application/json'
                },
                checksum: null,
                sortOrder: 0,
                publish: true
            },
            'user-1'
        )
        await upsertPlayCanvasAsset(
            exec,
            schema,
            'project-1',
            {
                id: 'asset-1',
                stableAssetId: 'asset-1',
                type: 'texture',
                name: 'Texture',
                virtualPath: ['assets', 'texture.json'],
                file: {
                    provider: 'local',
                    root: 'playcanvas-projects',
                    path: 'playcanvas-projects/project-1/assets/texture.json',
                    hash: null,
                    mime: 'application/json'
                },
                metadata: {},
                publish: true
            },
            'user-1'
        )

        expect(jest.mocked(exec.query).mock.calls[0]?.[1]?.[10]).toBe('missing')
        expect(jest.mocked(exec.query).mock.calls[1]?.[1]?.[13]).toBe('missing')
        expect(String(jest.mocked(exec.query).mock.calls[0]?.[0])).toContain('$13::integer IS NULL')
        expect(String(jest.mocked(exec.query).mock.calls[1]?.[0])).toContain('$16::integer IS NULL')
        expect(jest.mocked(exec.query).mock.calls[0]?.[1]?.[12]).toBeNull()
        expect(jest.mocked(exec.query).mock.calls[1]?.[1]?.[15]).toBeNull()
    })

    it('allows an existing scene update when expectedVersion is omitted', async () => {
        const exec = makeExec([[{ id: 'scene-1', version: 2 }]])

        await expect(
            upsertPlayCanvasScene(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                {
                    id: 'scene-1',
                    codename: {},
                    displayName: {},
                    payloadSchemaVersion: '1',
                    payload: null,
                    payloadFile: null,
                    checksum: null,
                    sortOrder: 0,
                    publish: true
                },
                'user-1'
            )
        ).resolves.toMatchObject({ id: 'scene-1', version: 2 })

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain('$13::integer IS NULL')
        expect(params?.[12]).toBeNull()
    })

    it('keeps the optimistic guard when an asset update supplies a stale expectedVersion', async () => {
        const exec = makeExec([[]])

        await expect(
            upsertPlayCanvasAsset(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                {
                    id: 'asset-1',
                    stableAssetId: 'asset-1',
                    type: 'folder',
                    name: 'Folder',
                    virtualPath: ['Folder'],
                    file: null,
                    metadata: {},
                    publish: true,
                    expectedVersion: 7
                },
                'user-1'
            )
        ).resolves.toBeUndefined()

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain('$16::integer IS NULL')
        expect(String(sql)).toContain('_upl_version = $16')
        expect(params?.[15]).toBe(7)
    })

    it('rejects client-supplied PlayCanvas asset lifecycle metadata before SQL execution', async () => {
        const exec = makeExec()

        await expect(
            upsertPlayCanvasAsset(
                exec,
                'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
                'project-1',
                {
                    id: 'asset-1',
                    stableAssetId: 'asset-1',
                    type: 'folder',
                    name: 'Folder',
                    virtualPath: ['Folder'],
                    file: null,
                    metadata: { editorDocumentId: 700001 },
                    publish: true
                },
                'user-1'
            )
        ).rejects.toThrow('PlayCanvas asset lifecycle metadata is reserved')

        expect(exec.query).not.toHaveBeenCalled()
    })

    it('accepts server-managed lifecycle metadata separately from generic asset metadata', async () => {
        const assetId = '019e8afa-0000-7000-8000-000000000001'
        const exec = makeExec([[{ id: assetId }]])

        await upsertPlayCanvasAsset(
            exec,
            'mhb_a1b2c3d4e5f67890abcdef1234567890_b1',
            'project-1',
            {
                id: assetId,
                stableAssetId: 'asset-1',
                type: 'folder',
                name: 'Folder',
                virtualPath: ['Folder'],
                file: null,
                metadata: { custom: true },
                lifecycleMetadata: { editorDocumentId: 700001, editorDocumentKey: 'folder:project-1:Folder' },
                publish: true
            },
            'user-1'
        )

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain("'editorDocumentId'")
        expect(String(sql)).toContain("'editorDocumentKey'")
        expect(params?.[11]).toBe(JSON.stringify({ custom: true, editorDocumentId: 700001, editorDocumentKey: 'folder:project-1:Folder' }))
    })

    it('persists an editor document id through the existing asset metadata column with optimistic locking', async () => {
        const assetId = '019e8afa-0000-7000-8000-000000000001'
        const exec = makeExec([[{ id: assetId }]])
        const schema = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

        await expect(
            persistPlayCanvasAssetEditorDocumentId(exec, schema, 'project-1', assetId, 700001, 4, '019e8afa-0000-7000-8000-000000000002')
        ).resolves.toBe(true)

        const [sql, params] = jest.mocked(exec.query).mock.calls[0] ?? []
        expect(String(sql)).toContain("jsonb_build_object('editorDocumentId', $3::integer)")
        expect(String(sql)).toContain('_upl_version = $5')
        expect(params).toEqual(['project-1', assetId, 700001, '019e8afa-0000-7000-8000-000000000002', 4])
    })

    it('updates a complete asset tree inside one transaction and keeps every optimistic version guarded', async () => {
        const firstId = '019e8afa-0000-7000-8000-000000000001'
        const secondId = '019e8afa-0000-7000-8000-000000000002'
        const exec = makeExec([
            [{ id: firstId, projectId: 'project-1', type: 'folder', name: 'Renamed', virtualPath: ['Renamed'], file: null, version: 2 }],
            [
                {
                    id: secondId,
                    projectId: 'project-1',
                    type: 'script',
                    name: 'pilot.mjs',
                    virtualPath: ['Renamed', 'pilot.mjs'],
                    file: null,
                    version: 5
                }
            ]
        ])
        const schema = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

        await expect(
            updatePlayCanvasAssetTreeMetadata(
                exec,
                schema,
                'project-1',
                [
                    { id: firstId, name: 'Renamed', virtualPath: ['Renamed'], file: null, expectedVersion: 1 },
                    { id: secondId, name: 'pilot.mjs', virtualPath: ['Renamed', 'pilot.mjs'], file: null, expectedVersion: 4 }
                ],
                '019e8afa-0000-7000-8000-000000000003'
            )
        ).resolves.toHaveLength(2)

        expect(exec.transaction).toHaveBeenCalledTimes(1)
        expect(jest.mocked(exec.query).mock.calls[0]?.[1]?.at(-1)).toBe(1)
        expect(jest.mocked(exec.query).mock.calls[1]?.[1]?.at(-1)).toBe(4)
    })
})
