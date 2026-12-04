import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { computePlayCanvasRuntimeManifestChecksum } from '@universo-react/utils/serialization/playCanvasRuntimeManifest'
import type { DbExecutor } from '@universo-react/utils'
import { createLocalizedContent, isUuidV7 } from '@universo-react/utils'
import {
    PLAYCANVAS_EDITOR_PACKAGE_NAME,
    PLAYCANVAS_PROJECT_FILE_ROOT,
    PLAYCANVAS_RUNTIME_MANIFEST_SCHEMA_VERSION,
    PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
    type PlayCanvasFileReference,
    type PlayCanvasProjectSnapshotSection,
    type PlayCanvasSceneScriptBinding
} from '@universo-react/types'
import {
    computePlayCanvasProjectFileChecksum,
    PlayCanvasProjectFileService
} from '../../domains/playcanvas-projects/services/PlayCanvasProjectFileService'
import { PlayCanvasProjectSnapshotService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectSnapshotService'

const makeExec = (responses: Record<string, unknown[]>): DbExecutor =>
    ({
        query: jest.fn(async (sql: string) => {
            if (sql.includes('information_schema.tables')) return responses.storageTables ?? [{ exists: true }]
            if (sql.includes('_mhb_playcanvas_scene_script_bindings')) return responses.bindings ?? []
            if (sql.includes('_mhb_playcanvas_generated_artifacts')) return responses.generatedArtifacts ?? []
            if (sql.includes('_mhb_playcanvas_script_assets')) return responses.scriptAssets ?? []
            if (sql.includes('_mhb_playcanvas_assets')) return responses.assets ?? []
            if (sql.includes('_mhb_playcanvas_scenes')) return responses.scenes ?? []
            if (sql.includes('_mhb_playcanvas_publication_manifests')) return responses.manifests ?? []
            if (sql.includes('_mhb_playcanvas_sourcefiles')) return responses.sourceFiles ?? []
            if (sql.includes('_mhb_playcanvas_projects')) return responses.projects ?? []
            return []
        })
    } as unknown as DbExecutor)

const TEST_SCHEMA = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

const makeSchemaService = () => ({ ensureSchema: jest.fn(async () => TEST_SCHEMA) })

const normalizeTestRuntimeMetadata = (metadata: unknown): Record<string, unknown> | undefined => {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined
    const source = metadata as Record<string, unknown>
    const mmoomm = source.mmoomm as Record<string, unknown> | undefined
    const visualLab = mmoomm?.visualLab as Record<string, unknown> | undefined
    const { internalEditorPath: _internalEditorPath, ...portableVisualLab } = visualLab ?? {}
    if (Array.isArray(portableVisualLab.objects)) {
        portableVisualLab.objects = portableVisualLab.objects.map((object) => {
            if (!object || typeof object !== 'object' || Array.isArray(object)) return object
            const { storageRoot: _storageRoot, ...portableObject } = object as Record<string, unknown>
            return portableObject
        })
    }
    return {
        generatedFrom: source.generatedFrom,
        sourceProjectChecksum: source.sourceProjectChecksum,
        ...(mmoomm
            ? {
                  mmoomm: {
                      ...(mmoomm.scene ? { scene: mmoomm.scene } : {}),
                      ...(visualLab ? { visualLab: portableVisualLab } : {})
                  }
              }
            : {})
    }
}

const makeRestoreSnapshotForFileReferenceValidation = (): PlayCanvasProjectSnapshotSection => {
    const projectId = '019e8afa-0000-7000-8000-000000000041'
    const sceneId = '019e8afa-0000-7000-8000-000000000042'
    const assetId = '019e8afa-0000-7000-8000-000000000043'
    const scriptAssetId = '019e8afa-0000-7000-8000-000000000044'
    const artifactId = '019e8afa-0000-7000-8000-000000000045'
    const sourceFileId = '019e8afa-0000-7000-8000-000000000046'
    const missingFile = (filePath: string, mime: PlayCanvasFileReference['mime']): PlayCanvasFileReference => ({
        provider: 'local',
        root: PLAYCANVAS_PROJECT_FILE_ROOT,
        path: filePath,
        mime,
        status: 'missing',
        snapshotContentBase64: null
    })

    return {
        schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
        projects: [
            {
                id: projectId,
                codename: createLocalizedContent('en', 'snapshot_validation_project'),
                displayName: createLocalizedContent('en', 'Snapshot Validation Project'),
                packageRef: {
                    packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                    version: '0.1.0',
                    compatibilityStatus: 'compatible'
                },
                schemaVersion: '1',
                settings: {},
                defaultSceneId: sceneId,
                publicationConfig: {}
            }
        ],
        scenes: [
            {
                id: sceneId,
                projectId,
                codename: createLocalizedContent('en', 'snapshot_validation_scene'),
                displayName: createLocalizedContent('en', 'Snapshot Validation Scene'),
                payloadSchemaVersion: '1',
                payload: {},
                payloadFile: missingFile(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scenes/${sceneId}.json`, 'application/json'),
                checksum: null,
                sortOrder: 0,
                publish: true
            }
        ],
        assets: [
            {
                id: assetId,
                projectId,
                stableAssetId: 'snapshot-validation-script',
                type: 'script',
                name: 'Snapshot Validation Script',
                virtualPath: ['scripts'],
                file: missingFile(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/assets/validation.mjs`, 'text/javascript'),
                metadata: {},
                publish: true
            }
        ],
        scriptAssets: [
            {
                id: scriptAssetId,
                assetId,
                scriptName: 'SnapshotValidationScript',
                scriptKind: 'esm',
                parsedAttributes: {},
                parseStatus: 'missing'
            }
        ],
        sceneScriptBindings: [],
        generatedArtifacts: [
            {
                id: artifactId,
                scriptAssetId,
                outputFile: missingFile(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/generated/validation.mjs`, 'text/javascript'),
                scriptName: 'SnapshotValidationScript',
                scriptKind: 'esm',
                parseStatus: 'missing'
            }
        ],
        sourceFiles: [
            {
                id: sourceFileId,
                projectId,
                stableSourceFileId: 'snapshot-validation-source',
                name: 'validation.mjs',
                virtualPath: ['sourcefiles'],
                file: missingFile(`${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/sourcefiles/validation.mjs`, 'text/javascript'),
                scriptKind: 'esm',
                checksum: null,
                parsedAttributes: {},
                parseStatus: 'missing',
                publish: true
            }
        ],
        runtimeManifests: []
    }
}

const setCanonicalBindingInSnapshot = (
    snapshot: PlayCanvasProjectSnapshotSection,
    projection: Partial<PlayCanvasSceneScriptBinding> | null = {}
): void => {
    const scene = snapshot.scenes[0]
    const script = snapshot.scriptAssets[0]
    if (!scene || !script) throw new Error('Restore snapshot fixture is incomplete')
    scene.payload = {
        entities: [
            {
                id: 'ship-entity',
                components: {
                    script: {
                        scripts: { [script.scriptName]: { enabled: true, attributes: { speed: 36 } } },
                        order: [script.scriptName]
                    }
                }
            }
        ]
    }
    snapshot.sceneScriptBindings = projection
        ? [
              {
                  id: '019e8afa-0000-7000-8000-000000000047',
                  sceneId: scene.id,
                  sceneEntityStableId: 'ship-entity',
                  scriptAssetId: script.id,
                  scriptName: script.scriptName,
                  attributeValues: { speed: 36 },
                  bindingSchemaVersion: '1',
                  platformoEntityId: null,
                  sortOrder: 0,
                  enabled: true,
                  ...projection
              }
          ]
        : []
}

const expectRestoreRejectedBeforeWrites = async (
    mutate: (snapshot: PlayCanvasProjectSnapshotSection) => void,
    expectedDetails: Record<string, unknown>
): Promise<void> => {
    const del = jest.fn(async () => undefined)
    const insert = jest.fn(async () => undefined)
    const trx = {
        withSchema: jest.fn(() => ({
            from: jest.fn(() => ({ del })),
            into: jest.fn(() => ({ insert }))
        }))
    }
    const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)
    const snapshot = makeRestoreSnapshotForFileReferenceValidation()
    mutate(snapshot)

    await expect(
        service.restoreSnapshot({
            trx: trx as never,
            metahubId: 'metahub-1',
            schemaName: TEST_SCHEMA,
            snapshot,
            moduleIdMap: new Map(),
            entityIdMap: new Map(),
            userId: 'user-1'
        })
    ).rejects.toMatchObject({ details: expect.objectContaining(expectedDetails) })
    expect(del).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
}

const makeRuntimeScriptSnapshotService = async (
    options: {
        binding?: Partial<{
            scriptName: string
            sceneEntityStableId: string
            enabled: boolean
            sortOrder: number
            attributeValues: Record<string, unknown>
        }> | null
        componentEnabled?: boolean
        entityEnabled?: boolean
        canonicalScriptEnabled?: boolean
    } = {}
) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-runtime-script-contract-'))
    const fileService = new PlayCanvasProjectFileService(root)
    const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene.json`
    const sourcePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/assets/ship.mjs`
    const artifactPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/generated/ship.mjs`
    const scenePayload = {
        entities: [
            {
                id: 'ship-entity',
                ...(options.entityEnabled === undefined ? {} : { enabled: options.entityEnabled }),
                components: {
                    script: {
                        enabled: options.componentEnabled ?? true,
                        scripts: { Ship: { enabled: options.canonicalScriptEnabled ?? true, attributes: {} } },
                        order: ['Ship']
                    }
                }
            }
        ]
    }
    const writtenScene = await fileService.write(
        { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
        scenePath,
        JSON.stringify(scenePayload)
    )
    const writtenSource = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, sourcePath, 'export class Ship {}')
    const writtenArtifact = await fileService.write(
        { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
        artifactPath,
        'export default class Ship {}'
    )
    const service = new PlayCanvasProjectSnapshotService(
        makeExec({
            projects: [
                {
                    id: 'project-1',
                    codename: createLocalizedContent('en', 'project_one'),
                    displayName: createLocalizedContent('en', 'Project One'),
                    packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                    compatibilityStatus: 'compatible',
                    schemaVersion: '1',
                    settings: {},
                    defaultSceneId: 'scene-1',
                    publicationConfig: {}
                }
            ],
            scenes: [
                {
                    id: 'scene-1',
                    projectId: 'project-1',
                    codename: createLocalizedContent('en', 'scene_one'),
                    displayName: createLocalizedContent('en', 'Scene One'),
                    payloadSchemaVersion: '1',
                    payloadFile: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: scenePath,
                        hash: writtenScene.checksum
                    },
                    sortOrder: 0,
                    publish: true
                }
            ],
            assets: [
                {
                    id: 'asset-1',
                    projectId: 'project-1',
                    stableAssetId: 'ship-script-1',
                    type: 'script',
                    name: 'Ship',
                    virtualPath: ['scripts', 'ship.mjs'],
                    file: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: sourcePath,
                        hash: writtenSource.checksum,
                        mime: 'text/javascript'
                    },
                    metadata: {},
                    publish: true
                }
            ],
            scriptAssets: [
                {
                    id: 'script-1',
                    assetId: 'asset-1',
                    scriptName: 'Ship',
                    scriptKind: 'esm',
                    parsedAttributes: {},
                    parseStatus: 'ready'
                }
            ],
            bindings:
                options.binding === undefined
                    ? [
                          {
                              id: 'binding-1',
                              sceneId: 'scene-1',
                              sceneEntityStableId: 'ship-entity',
                              scriptAssetId: 'script-1',
                              scriptName: 'Ship',
                              attributeValues: {},
                              bindingSchemaVersion: '1',
                              enabled: true
                          }
                      ]
                    : options.binding
                    ? [
                          {
                              id: 'binding-1',
                              sceneId: 'scene-1',
                              sceneEntityStableId: options.binding.sceneEntityStableId ?? 'ship-entity',
                              scriptAssetId: 'script-1',
                              scriptName: options.binding.scriptName ?? 'Ship',
                              attributeValues: options.binding.attributeValues ?? {},
                              bindingSchemaVersion: '1',
                              sortOrder: options.binding.sortOrder ?? 0,
                              enabled: options.binding.enabled ?? options.canonicalScriptEnabled ?? true
                          }
                      ]
                    : [],
            generatedArtifacts: [
                {
                    id: 'artifact-1',
                    scriptAssetId: 'script-1',
                    sourceChecksum: writtenSource.checksum,
                    outputFile: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: artifactPath,
                        hash: writtenArtifact.checksum,
                        mime: 'text/javascript'
                    },
                    scriptName: 'Ship',
                    scriptKind: 'esm',
                    parseStatus: 'ready'
                }
            ]
        }),
        makeSchemaService() as never,
        fileService
    )
    return { root, service }
}

describe('PlayCanvasProjectSnapshotService', () => {
    it('rejects conflicting references to the same destination path before replacing rows', async () => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                const asset = snapshot.assets[0]!
                const sharedPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${asset.projectId}/assets/shared.mjs`
                const firstContent = 'export default 1'
                const secondContent = 'export default 2'
                const firstHash = computePlayCanvasProjectFileChecksum(firstContent)
                const secondHash = computePlayCanvasProjectFileChecksum(secondContent)
                asset.file = {
                    provider: 'local',
                    root: PLAYCANVAS_PROJECT_FILE_ROOT,
                    path: sharedPath,
                    mime: 'text/javascript',
                    status: 'ready',
                    hash: firstHash,
                    snapshotContentBase64: Buffer.from(firstContent).toString('base64')
                }
                snapshot.assets.push({
                    ...asset,
                    id: '019e8afa-0000-7000-8000-000000000048',
                    stableAssetId: 'snapshot-validation-second-script',
                    name: 'Second Script',
                    file: {
                        ...asset.file,
                        hash: secondHash,
                        snapshotContentBase64: Buffer.from(secondContent).toString('base64')
                    }
                })
            },
            { messageCode: 'playcanvas.snapshot.filePathCollision' }
        )
    })

    it('writes identical references to a shared destination path only once', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-duplicate-path-'))
        const snapshot = makeRestoreSnapshotForFileReferenceValidation()
        const firstAsset = snapshot.assets[0]!
        const content = 'export default 1'
        const hash = computePlayCanvasProjectFileChecksum(content)
        const sharedFile: PlayCanvasFileReference = {
            provider: 'local',
            root: PLAYCANVAS_PROJECT_FILE_ROOT,
            path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${firstAsset.projectId}/assets/shared.mjs`,
            mime: 'text/javascript',
            status: 'ready',
            hash,
            snapshotContentBase64: Buffer.from(content).toString('base64')
        }
        firstAsset.file = sharedFile
        snapshot.assets.push({
            ...firstAsset,
            id: '019e8afa-0000-7000-8000-000000000048',
            stableAssetId: 'snapshot-validation-second-script',
            name: 'Second Script',
            file: { ...sharedFile }
        })
        const fileService = new PlayCanvasProjectFileService(root)
        const del = jest.fn(async () => undefined)
        const insert = jest.fn(async () => undefined)
        const trx = {
            raw: jest.fn(async () => ({ rows: [] })),
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const backups: Array<{
            sourcePath: string
            previousContent: Buffer | null
            writtenChecksum: string
            mime: string | null
            recoveryOperationId: string
        }> = []
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never, fileService)

        try {
            await service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot,
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1',
                restoredFileBackups: backups
            })

            expect(backups).toHaveLength(1)
            expect(backups[0]?.sourcePath).toMatch(/^playcanvas-projects\/[0-9a-f-]+\/assets\/shared\.mjs$/)
            await expect(
                fileService.read({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, backups[0]!.sourcePath)
            ).resolves.toMatchObject({ content: Buffer.from(content) })
        } finally {
            await fs.rm(root, { recursive: true, force: true })
        }
    })

    it('treats missing PlayCanvas storage tables as an empty export section', async () => {
        const exec = makeExec({ storageTables: [{ exists: false }] })
        const service = new PlayCanvasProjectSnapshotService(exec, makeSchemaService() as never)

        await expect(service.exportSnapshotFromSchema('metahub-1', TEST_SCHEMA)).resolves.toBeUndefined()

        expect(jest.mocked(exec.query)).toHaveBeenCalledTimes(1)
        expect(jest.mocked(exec.query).mock.calls[0]?.[0]).toContain('information_schema.tables')
    })

    it('exports PlayCanvas project metadata with local file payloads', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene-1.json`
        const assetPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/assets/ship.mjs`
        const artifactPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/generated/artifact-1.mjs`
        const staleArtifactPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/generated/artifact-stale.mjs`
        const scenePayload = {
            entities: [
                {
                    id: 'ship-entity',
                    components: {
                        script: {
                            scripts: { Ship: { enabled: true, attributes: { speed: 3 } } },
                            order: ['Ship']
                        }
                    }
                }
            ]
        }
        const sceneJson = JSON.stringify(scenePayload)
        const writtenScene = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, sceneJson)
        const writtenAsset = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, assetPath, 'export class Ship {}')
        await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, artifactPath, 'export default class Ship {}')
        await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, staleArtifactPath, 'export default class OldShip {}')

        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: writtenScene.checksum
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [
                    {
                        id: 'asset-1',
                        projectId: 'project-1',
                        stableAssetId: 'script-asset-1',
                        type: 'script',
                        name: 'Ship',
                        virtualPath: ['scripts'],
                        file: { provider: 'local', root: PLAYCANVAS_PROJECT_FILE_ROOT, path: assetPath, hash: writtenAsset.checksum },
                        metadata: {},
                        publish: true
                    }
                ],
                scriptAssets: [
                    {
                        id: 'script-1',
                        assetId: 'asset-1',
                        scriptName: 'Ship',
                        scriptKind: 'esm',
                        parsedAttributes: {},
                        parseStatus: 'ready'
                    }
                ],
                bindings: [
                    {
                        id: 'binding-1',
                        sceneId: 'scene-1',
                        sceneEntityStableId: 'ship-entity',
                        scriptAssetId: 'script-1',
                        scriptName: 'Ship',
                        attributeValues: { speed: 3 },
                        bindingSchemaVersion: '1',
                        enabled: true
                    }
                ],
                generatedArtifacts: [
                    {
                        id: 'artifact-1',
                        scriptAssetId: 'script-1',
                        sourceChecksum: writtenAsset.checksum,
                        outputFile: { provider: 'local', root: PLAYCANVAS_PROJECT_FILE_ROOT, path: artifactPath },
                        scriptName: 'Ship',
                        scriptKind: 'esm',
                        parseStatus: 'ready'
                    },
                    {
                        id: 'artifact-stale',
                        scriptAssetId: 'script-1',
                        sourceChecksum: '0'.repeat(64),
                        outputFile: { provider: 'local', root: PLAYCANVAS_PROJECT_FILE_ROOT, path: staleArtifactPath },
                        scriptName: 'Ship',
                        scriptKind: 'esm',
                        parseStatus: 'ready'
                    }
                ],
                manifests: [
                    {
                        runtimeManifest: {
                            schemaVersion: 1,
                            projectId: 'stale-project',
                            sceneId: null,
                            checksum: 'stale',
                            assets: [],
                            scripts: []
                        }
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        const snapshot = await service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })

        expect(snapshot?.schemaVersion).toBe(PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION)
        expect(snapshot?.projects).toHaveLength(1)
        expect(snapshot?.scenes[0].payload).toEqual(scenePayload)
        expect(snapshot?.scenes[0].payloadFile?.hash).toBe(writtenScene.checksum)
        expect(snapshot?.scenes[0].payloadFile?.snapshotContentBase64).toBe(Buffer.from(sceneJson).toString('base64'))
        expect(snapshot?.generatedArtifacts[0].outputFile.snapshotContentBase64).toBe(
            Buffer.from('export default class Ship {}').toString('base64')
        )
        expect(snapshot?.runtimeManifests).toHaveLength(1)
        expect(snapshot?.runtimeManifests?.[0].projectId).toBe('project-1')
        expect(snapshot?.runtimeManifests?.[0].sceneId).toBe('scene-1')
        expect(snapshot?.runtimeManifests?.[0].assets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    id: 'scene:scene-1',
                    type: 'scene',
                    url: `data:application/octet-stream;base64,${Buffer.from(sceneJson).toString('base64')}`,
                    hash: writtenScene.checksum
                }),
                expect.objectContaining({
                    id: 'script-asset-1',
                    type: 'script',
                    // Script assets must travel as text/javascript so the runtime
                    // can import the artifact as an ES module.
                    url: `data:text/javascript;base64,${Buffer.from('export class Ship {}').toString('base64')}`,
                    hash: writtenAsset.checksum
                })
            ])
        )
        expect(snapshot?.runtimeManifests?.[0].scripts[0].scriptName).toBe('Ship')
        expect(snapshot?.runtimeManifests?.[0].scripts[0].artifactUrl).toBe(
            `data:text/javascript;base64,${Buffer.from('export default class Ship {}').toString('base64')}`
        )
        expect(snapshot?.runtimeManifests?.[0].scripts[0]).toMatchObject({
            attributeValues: { speed: 3 },
            sceneEntityStableId: 'ship-entity'
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('rejects a missing binding projection before runtime publication', async () => {
        const { root, service } = await makeRuntimeScriptSnapshotService({ binding: null })

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.sceneScriptBindingProjectionMismatch',
                sceneId: 'scene-1',
                scriptName: 'Ship',
                reason: 'missingProjection'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('rejects a binding name projection that differs from canonical Scene JSON', async () => {
        const { root, service } = await makeRuntimeScriptSnapshotService({ binding: { scriptName: 'DifferentScript' } })

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.sceneScriptBindingProjectionMismatch',
                reason: 'scriptName',
                bindingId: 'binding-1'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('rejects a binding entity projection that differs from canonical Scene JSON', async () => {
        const { root, service } = await makeRuntimeScriptSnapshotService({ binding: { sceneEntityStableId: 'missing-entity' } })

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.sceneScriptBindingProjectionMismatch',
                reason: 'sceneEntityStableId',
                bindingId: 'binding-1'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it.each([
        ['sort order', { sortOrder: 1 }, 'sortOrder'],
        ['attribute values', { attributeValues: { speed: 42 } }, 'attributeValues'],
        ['enabled flag', { enabled: false }, 'enabled']
    ] as const)('rejects a binding %s projection that differs from Scene JSON', async (_label, binding, reason) => {
        const { root, service } = await makeRuntimeScriptSnapshotService({ binding })

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.sceneScriptBindingProjectionMismatch',
                reason,
                bindingId: 'binding-1'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it.each([
        ['disabled script', { canonicalScriptEnabled: false, binding: { enabled: false } }],
        ['disabled script component', { componentEnabled: false }],
        ['disabled entity', { entityEnabled: false }]
    ] as const)('keeps a %s binding valid and omits its script from runtime output', async (_label, options) => {
        const { root, service } = await makeRuntimeScriptSnapshotService(options)

        const snapshot = await service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })

        expect(snapshot?.sceneScriptBindings).toHaveLength(1)
        expect(snapshot?.runtimeManifests?.[0]?.scripts).toEqual([])

        await fs.rm(root, { recursive: true, force: true })
    })

    it('strips private PlayCanvas Editor user data from exported project settings', async () => {
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {
                            playCanvasEditorRealtime: {
                                documents: { project_123: { data: { width: 1280 }, version: 1 } },
                                userDataDocuments: { legacy: { data: { cameras: {} }, version: 1 } },
                                userDataDocumentsByScene: { 'scene-1': { 'user-1': { data: { cameras: {} }, version: 2 } } }
                            }
                        },
                        publicationConfig: {}
                    }
                ]
            }),
            makeSchemaService() as never
        )

        const snapshot = await service.exportSnapshotFromSchema('metahub-1', TEST_SCHEMA)
        expect(snapshot?.projects[0]?.settings).toEqual({
            playCanvasEditorRealtime: {
                documents: { project_123: { data: { width: 1280 }, version: 1 } }
            }
        })
    })

    it('exports a single project snapshot before runtime manifest generation so broken sibling projects do not block it', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-scoped-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const healthyScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene-1.json`
        const brokenScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-2/scenes/broken.json`
        const writtenHealthyScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            healthyScenePath,
            '{"entities":[]}'
        )
        const rows = {
            projects: [
                {
                    id: 'project-1',
                    codename: createLocalizedContent('en', 'project_one'),
                    displayName: createLocalizedContent('en', 'Project One'),
                    packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                    compatibilityStatus: 'compatible',
                    schemaVersion: '1',
                    settings: {},
                    defaultSceneId: 'scene-1',
                    publicationConfig: {}
                },
                {
                    id: 'project-2',
                    codename: createLocalizedContent('en', 'project_two'),
                    displayName: createLocalizedContent('en', 'Project Two'),
                    packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                    compatibilityStatus: 'compatible',
                    schemaVersion: '1',
                    settings: {},
                    defaultSceneId: 'broken-scene',
                    publicationConfig: {}
                }
            ],
            scenes: [
                {
                    id: 'scene-1',
                    projectId: 'project-1',
                    codename: createLocalizedContent('en', 'scene_one'),
                    displayName: createLocalizedContent('en', 'Scene One'),
                    payloadSchemaVersion: '1',
                    payloadFile: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: healthyScenePath,
                        hash: writtenHealthyScene.checksum
                    },
                    sortOrder: 0,
                    publish: true
                },
                {
                    id: 'broken-scene',
                    projectId: 'project-2',
                    codename: createLocalizedContent('en', 'broken_scene'),
                    displayName: createLocalizedContent('en', 'Broken Scene'),
                    payloadSchemaVersion: '1',
                    payloadFile: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: brokenScenePath,
                        hash: computePlayCanvasProjectFileChecksum('{"missing":true}'),
                        status: 'processing'
                    },
                    sortOrder: 0,
                    publish: true
                }
            ],
            assets: [],
            scriptAssets: [],
            bindings: [],
            generatedArtifacts: []
        }
        const scopedExec = {
            query: jest.fn(async (sql: string, params?: unknown[]) => {
                if (sql.includes('information_schema.tables')) return [{ exists: true }]
                const scopedProjectIds = Array.isArray(params?.[0]) ? new Set(params[0] as string[]) : null
                const byProject = <T extends { projectId?: string; id?: string }>(items: T[]) => {
                    if (!scopedProjectIds) return items
                    return items.filter((item) => scopedProjectIds.has(item.projectId ?? item.id ?? ''))
                }
                if (sql.includes('_mhb_playcanvas_scene_script_bindings')) return rows.bindings
                if (sql.includes('_mhb_playcanvas_generated_artifacts')) return rows.generatedArtifacts
                if (sql.includes('_mhb_playcanvas_script_assets')) return rows.scriptAssets
                if (sql.includes('_mhb_playcanvas_assets')) return byProject(rows.assets)
                if (sql.includes('_mhb_playcanvas_scenes')) return byProject(rows.scenes)
                if (sql.includes('_mhb_playcanvas_sourcefiles')) return []
                if (sql.includes('_mhb_playcanvas_projects')) return byProject(rows.projects)
                return []
            })
        } as unknown as DbExecutor
        const service = new PlayCanvasProjectSnapshotService(scopedExec, makeSchemaService() as never, fileService)

        const snapshot = await service.exportProjectSnapshot('metahub-1', 'project-1')

        expect(snapshot?.projects).toHaveLength(1)
        expect(snapshot?.projects[0].id).toBe('project-1')
        expect(snapshot?.scenes.map((scene) => scene.id)).toEqual(['scene-1'])
        expect(snapshot?.runtimeManifests).toHaveLength(1)
        expect(snapshot?.runtimeManifests?.[0].projectId).toBe('project-1')
        expect(jest.mocked(scopedExec.query).mock.calls.some((call) => String(call[0]).includes('p.id::text = ANY($1::text[])'))).toBe(true)
        expect(
            jest
                .mocked(scopedExec.query)
                .mock.calls.filter((call) => !String(call[0]).includes('information_schema.tables'))
                .every((call) => (call[1]?.[0] as string[] | undefined)?.[0] === 'project-1')
        ).toBe(true)

        await fs.rm(root, { recursive: true, force: true })
    })

    it('preserves not-ready PlayCanvas projects in authoring snapshots without generating runtime manifests', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-authoring-not-ready-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/draft.json`
        const writtenScene = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"draft":true}')
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'draft_project'),
                        displayName: createLocalizedContent('en', 'Draft Project'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-draft',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-draft',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'draft_scene'),
                        displayName: createLocalizedContent('en', 'Draft Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: writtenScene.checksum,
                            status: 'processing'
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        const snapshot = await service.exportSnapshot('metahub-1')

        expect(snapshot?.projects).toHaveLength(1)
        expect(snapshot?.scenes[0].payloadFile?.status).toBe('processing')
        expect(snapshot?.scenes[0].payloadFile?.snapshotContentBase64).toBe(Buffer.from('{"draft":true}').toString('base64'))
        expect(snapshot?.runtimeManifests).toBeUndefined()

        await fs.rm(root, { recursive: true, force: true })
    })

    it('rejects runtime publication for a selected PlayCanvas project without a publishable scene', async () => {
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: null,
                        publicationConfig: {}
                    }
                ],
                scenes: []
            }),
            makeSchemaService() as never
        )

        await expect(service.exportProjectSnapshot('metahub-1', 'project-1')).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.runtime.publishableSceneRequired',
                projectId: 'project-1'
            })
        })
    })

    it('persists generated runtime manifests when publishing PlayCanvas project snapshots', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-published-manifest-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene.json`
        const scenePayload = {
            metadata: {
                mmoomm: {
                    scene: {
                        controlledObjectId: 'stable-ship',
                        targetObjectId: 'stable-station',
                        objects: [
                            { id: 'stable-ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 12, y: 4, z: 4 } },
                            { id: 'stable-station', position: { x: 72, y: 0, z: -48 }, scale: { x: 48, y: 16, z: 16 } }
                        ]
                    },
                    visualLab: {
                        projectRole: 'visual-linkup-lab',
                        variantCount: 16,
                        objectTypes: ['ship', 'station', 'rockAsteroid', 'iceAsteroid'],
                        internalEditorPath: 'playcanvas-projects/project-1/scenes/scene.json',
                        objects: [
                            {
                                id: 'lab-ship-core',
                                name: 'Linkup Lab 01 ship Core',
                                variant: 'white-link-halo',
                                family: 'softWhiteLinkup',
                                objectType: 'ship',
                                primitive: 'box',
                                position: { x: 0, y: 0, z: 0 },
                                scale: { x: 5, y: 1.5, z: 1.2 },
                                coreOpacity: 0.55,
                                glowColor: { r: 0.15, g: 0.85, b: 1 },
                                glowOpacity: 0.16,
                                shellScale: 1.1,
                                storageRoot: 'playcanvas-projects/project-1'
                            }
                        ]
                    }
                }
            },
            entities: []
        }
        const writtenScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            scenePath,
            JSON.stringify(scenePayload)
        )
        const exec = makeExec({
            projects: [
                {
                    id: 'project-1',
                    codename: createLocalizedContent('en', 'project_one'),
                    displayName: createLocalizedContent('en', 'Project One'),
                    packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                    compatibilityStatus: 'compatible',
                    schemaVersion: '1',
                    settings: {},
                    defaultSceneId: 'scene-1',
                    publicationConfig: {}
                }
            ],
            scenes: [
                {
                    id: 'scene-1',
                    projectId: 'project-1',
                    codename: createLocalizedContent('en', 'scene_one'),
                    displayName: createLocalizedContent('en', 'Scene One'),
                    payloadSchemaVersion: '1',
                    payloadFile: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: scenePath,
                        hash: writtenScene.checksum
                    },
                    sortOrder: 0,
                    publish: true
                }
            ],
            assets: []
        })
        const service = new PlayCanvasProjectSnapshotService(exec, makeSchemaService() as never, fileService, normalizeTestRuntimeMetadata)

        const snapshot = await service.exportSnapshotFromSchema('metahub-1', TEST_SCHEMA, {
            includeRuntimeManifests: true,
            projectIds: ['project-1']
        })

        expect(snapshot?.runtimeManifests).toHaveLength(1)
        const generatedManifest = snapshot?.runtimeManifests?.[0]
        if (!generatedManifest) throw new Error('Runtime manifest was not generated')
        const { checksum: generatedChecksum, ...generatedManifestWithoutChecksum } = generatedManifest
        expect(generatedChecksum).toBe(computePlayCanvasRuntimeManifestChecksum(generatedManifestWithoutChecksum))
        expect(snapshot?.runtimeManifests?.[0].metadata?.mmoomm?.scene).toEqual(scenePayload.metadata.mmoomm.scene)
        expect(snapshot?.runtimeManifests?.[0].metadata?.mmoomm?.visualLab).toEqual(
            expect.objectContaining({ projectRole: 'visual-linkup-lab', variantCount: 16 })
        )
        expect(snapshot?.runtimeManifests?.[0].metadata?.mmoomm?.visualLab).not.toHaveProperty('internalEditorPath')
        expect(
            ((snapshot?.runtimeManifests?.[0].metadata?.mmoomm?.visualLab as { objects?: Array<Record<string, unknown>> } | undefined)
                ?.objects?.[0] as Record<string, unknown> | undefined) ?? {}
        ).not.toHaveProperty('storageRoot')
        const manifestCalls = jest
            .mocked(exec.query)
            .mock.calls.filter(([sql]) => String(sql).includes('_mhb_playcanvas_publication_manifests'))
        expect(manifestCalls).toHaveLength(0)

        await fs.rm(root, { recursive: true, force: true })
    })

    it('fails closed when a requested PlayCanvas project id is missing during snapshot export', async () => {
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        packageVersion: '0.1.0',
                        compatibilityStatus: 'compatible',
                        compatibilityNotes: {},
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: null,
                        publicationConfig: {}
                    }
                ]
            }),
            makeSchemaService() as never
        )

        await expect(
            service.exportSnapshotFromSchema('metahub-1', TEST_SCHEMA, {
                includeRuntimeManifests: true,
                projectIds: ['project-1', 'missing-project']
            })
        ).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.projectNotFound',
                projectIds: ['missing-project']
            })
        })
    })

    it('does not let unpublished draft files block runtime manifest export', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-unpublished-draft-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const publishedScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/published.json`
        const unpublishedScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/draft-missing.json`
        const writtenScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            publishedScenePath,
            '{"published":true}'
        )
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-published',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-published',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'published_scene'),
                        displayName: createLocalizedContent('en', 'Published Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: publishedScenePath,
                            hash: writtenScene.checksum
                        },
                        sortOrder: 0,
                        publish: true
                    },
                    {
                        id: 'scene-draft',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'draft_scene'),
                        displayName: createLocalizedContent('en', 'Draft Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: unpublishedScenePath,
                            hash: computePlayCanvasProjectFileChecksum('{"missing":true}')
                        },
                        sortOrder: 1,
                        publish: false
                    }
                ],
                assets: [
                    {
                        id: 'asset-draft-script',
                        projectId: 'project-1',
                        stableAssetId: 'draft-script',
                        type: 'script',
                        name: 'Draft Script',
                        virtualPath: ['scripts'],
                        file: null,
                        metadata: {},
                        publish: false
                    }
                ],
                scriptAssets: [
                    {
                        id: 'script-draft',
                        assetId: 'asset-draft-script',
                        scriptName: 'DraftShip',
                        scriptKind: 'esm',
                        parsedAttributes: {},
                        parseStatus: 'missing'
                    }
                ],
                bindings: [
                    {
                        id: '019e8afa-0000-7000-8000-00000000004d',
                        sceneId: 'scene-draft',
                        sceneEntityStableId: 'draft-ship',
                        scriptAssetId: 'script-draft',
                        scriptName: 'DraftShip',
                        attributeValues: {},
                        bindingSchemaVersion: '1',
                        sortOrder: 0,
                        enabled: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        const snapshot = await service.exportProjectSnapshot('metahub-1', 'project-1')

        expect(snapshot?.scenes.map((scene) => scene.id)).toEqual(['scene-published', 'scene-draft'])
        expect(snapshot?.runtimeManifests?.[0].sceneId).toBe('scene-published')
        expect(snapshot?.runtimeManifests?.[0].assets.map((asset) => asset.id)).toContain('scene:scene-published')
        expect(snapshot?.runtimeManifests?.[0].assets.map((asset) => asset.id)).not.toContain('scene:scene-draft')
        expect(snapshot?.sceneScriptBindings).toEqual([])

        await fs.rm(root, { recursive: true, force: true })
    })

    it('skips publishable metadata-only assets that do not have resolved runtime files', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-metadata-asset-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene.json`
        const writtenScene = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"scene":true}')
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-1',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: writtenScene.checksum
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [
                    {
                        id: 'asset-placeholder',
                        projectId: 'project-1',
                        stableAssetId: 'texture-placeholder',
                        type: 'texture',
                        name: 'Texture Placeholder',
                        virtualPath: ['textures'],
                        file: null,
                        metadata: {},
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        const snapshot = await service.exportProjectSnapshot('metahub-1', 'project-1')

        expect(snapshot?.runtimeManifests?.[0].assets.map((asset) => asset.id)).toEqual(['scene:scene-1'])

        await fs.rm(root, { recursive: true, force: true })
    })

    it('rejects exported script rows whose asset owner is outside the exported project set', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-orphan-script-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene.json`
        const writtenScene = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"scene":true}')
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-1',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: writtenScene.checksum
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ],
                scriptAssets: [
                    {
                        id: 'script-orphan',
                        assetId: 'asset-outside-export',
                        scriptName: 'Orphan',
                        scriptKind: 'esm',
                        parsedAttributes: {},
                        parseStatus: 'ready'
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        await expect(service.exportSnapshot('metahub-1')).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.missingAssetReference',
                sourceId: 'asset-outside-export'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('fails runtime manifest generation when the default scene file is not ready instead of selecting another scene', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-default-scene-not-ready-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const defaultScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/default.json`
        const fallbackScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/fallback.json`
        const writtenDefaultScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            defaultScenePath,
            '{"name":"default"}'
        )
        const writtenFallbackScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            fallbackScenePath,
            '{"name":"fallback"}'
        )
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-default',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-default',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'default_scene'),
                        displayName: createLocalizedContent('en', 'Default Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: defaultScenePath,
                            hash: writtenDefaultScene.checksum
                        },
                        sortOrder: 0,
                        publish: true,
                        status: 'processing'
                    },
                    {
                        id: 'scene-fallback',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'fallback_scene'),
                        displayName: createLocalizedContent('en', 'Fallback Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: fallbackScenePath,
                            hash: writtenFallbackScene.checksum
                        },
                        sortOrder: 1,
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.runtime.sceneFileNotReady',
                sceneId: 'scene-default'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('selects the first runtime-ready publishable scene when no default scene is configured', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-runtime-ready-fallback-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const draftScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/draft.json`
        const readyScenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/ready.json`
        const writtenDraftScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            draftScenePath,
            '{"name":"draft"}'
        )
        const writtenReadyScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            readyScenePath,
            '{"name":"ready"}'
        )
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: null,
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-draft',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'draft_scene'),
                        displayName: createLocalizedContent('en', 'Draft Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: draftScenePath,
                            hash: writtenDraftScene.checksum
                        },
                        sortOrder: 0,
                        publish: true,
                        status: 'processing'
                    },
                    {
                        id: 'scene-ready',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'ready_scene'),
                        displayName: createLocalizedContent('en', 'Ready Scene'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: readyScenePath,
                            hash: writtenReadyScene.checksum
                        },
                        sortOrder: 1,
                        publish: true,
                        status: 'ready'
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        const snapshot = await service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })

        expect(snapshot?.runtimeManifests?.[0]?.sceneId).toBe('scene-ready')

        await fs.rm(root, { recursive: true, force: true })
    })

    it('fails runtime manifest generation when the selected publishable scene has no resolved file', async () => {
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-1',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: null,
                        sortOrder: 0,
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never
        )

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.runtime.sceneFileNotReady',
                sceneId: 'scene-1'
            })
        })
    })

    it('fails runtime manifest generation when a publishable asset file is not ready', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-asset-not-ready-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene.json`
        const assetPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/assets/texture.json`
        const writtenScene = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"entities":[]}')
        const writtenAsset = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, assetPath, '{"texture":true}')
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-1',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: writtenScene.checksum
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [
                    {
                        id: 'asset-1',
                        projectId: 'project-1',
                        stableAssetId: 'texture-1',
                        type: 'texture',
                        name: 'Texture',
                        virtualPath: ['textures'],
                        file: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: assetPath,
                            hash: writtenAsset.checksum
                        },
                        metadata: {},
                        publish: true,
                        status: 'processing'
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.runtime.assetFileNotReady',
                assetId: 'asset-1'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('fails runtime manifest generation when a script artifact file is not ready', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-script-artifact-not-ready-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene.json`
        const assetPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/assets/ship.mjs`
        const artifactPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/generated/ship.mjs`
        const writtenScene = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            scenePath,
            JSON.stringify({
                entities: [
                    {
                        id: 'ship-entity',
                        components: { script: { scripts: { Ship: { enabled: true, attributes: {} } }, order: ['Ship'] } }
                    }
                ]
            })
        )
        const writtenAsset = await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, assetPath, 'export class Ship {}')
        const writtenArtifact = await fileService.write(
            { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA },
            artifactPath,
            'export default class Ship {}'
        )
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: 'scene-1',
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: writtenScene.checksum
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [
                    {
                        id: 'asset-1',
                        projectId: 'project-1',
                        stableAssetId: 'script-asset-1',
                        type: 'script',
                        name: 'Ship',
                        virtualPath: ['scripts'],
                        file: { provider: 'local', root: PLAYCANVAS_PROJECT_FILE_ROOT, path: assetPath, hash: writtenAsset.checksum },
                        metadata: {},
                        publish: true
                    }
                ],
                scriptAssets: [
                    {
                        id: 'script-1',
                        assetId: 'asset-1',
                        scriptName: 'Ship',
                        scriptKind: 'esm',
                        parsedAttributes: {},
                        parseStatus: 'ready'
                    }
                ],
                bindings: [
                    {
                        id: '019e8afa-0000-7000-8000-00000000004c',
                        sceneId: 'scene-1',
                        sceneEntityStableId: 'ship-entity',
                        scriptAssetId: 'script-1',
                        scriptName: 'Ship',
                        attributeValues: {},
                        bindingSchemaVersion: '1',
                        sortOrder: 0,
                        enabled: true
                    }
                ],
                generatedArtifacts: [
                    {
                        id: 'artifact-1',
                        scriptAssetId: 'script-1',
                        outputFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: artifactPath,
                            hash: writtenArtifact.checksum,
                            status: 'processing'
                        },
                        sourceChecksum: writtenAsset.checksum,
                        scriptName: 'Ship',
                        scriptKind: 'esm',
                        parseStatus: 'ready'
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        await expect(service.exportSnapshot('metahub-1', { includeRuntimeManifests: true })).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.runtime.scriptArtifactFileNotReady',
                artifactId: 'artifact-1'
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('fails snapshot export when a local file checksum drifts from stored metadata', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-drift-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene-1.json`
        await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"changed":true}')

        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: computePlayCanvasProjectFileChecksum('{"expected":true}')
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        await expect(service.exportSnapshot('metahub-1')).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.files.path.checksumMismatch',
                expectedChecksum: computePlayCanvasProjectFileChecksum('{"expected":true}')
            })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('preserves missing local file references in authoring snapshots without requiring bundled content', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-recovery-missing-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/missing.json`
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: null,
                            status: 'missing'
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        const snapshot = await service.exportSnapshot('metahub-1')

        expect(snapshot?.scenes[0].payloadFile).toMatchObject({
            path: scenePath,
            status: 'missing',
            snapshotContentBase64: null
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('fails snapshot export when a referenced local file is missing', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-missing-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/missing.json`
        const service = new PlayCanvasProjectSnapshotService(
            makeExec({
                projects: [
                    {
                        id: 'project-1',
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                        compatibilityStatus: 'compatible',
                        schemaVersion: '1',
                        settings: {},
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: 'scene-1',
                        projectId: 'project-1',
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: null
                        },
                        sortOrder: 0,
                        publish: true
                    }
                ]
            }),
            makeSchemaService() as never,
            fileService
        )

        await expect(service.exportSnapshot('metahub-1')).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.files.path.missing', sourcePath: scenePath })
        })

        await fs.rm(root, { recursive: true, force: true })
    })

    it('collects local file candidates for stale cleanup before snapshot restore replaces rows', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-stale-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/project-1/scenes/scene-1.json`
        await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"stale":true}')

        const service = new PlayCanvasProjectSnapshotService(
            {
                query: jest.fn(async () => [
                    {
                        fileRef: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath
                        }
                    }
                ])
            } as unknown as DbExecutor,
            makeSchemaService() as never,
            fileService
        )

        const candidates = await service.collectStoredLocalFileCandidates('metahub-1', TEST_SCHEMA)

        expect(candidates.get(scenePath)?.checksum).toBeTruthy()

        await fs.rm(root, { recursive: true, force: true })
    })

    it('rejects unsupported future snapshot section versions before restore writes rows', async () => {
        const insert = jest.fn()
        const del = jest.fn()
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)
        const snapshot = {
            schemaVersion: 999,
            projects: [],
            scenes: [],
            assets: [],
            scriptAssets: [],
            sceneScriptBindings: [],
            generatedArtifacts: []
        } as unknown as PlayCanvasProjectSnapshotSection

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot,
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).rejects.toMatchObject({ details: expect.objectContaining({ messageCode: 'playcanvas.snapshot.unsupportedVersion' }) })
        expect(insert).not.toHaveBeenCalled()
        expect(del).not.toHaveBeenCalled()
    })

    it('skips restore cleanup when the PlayCanvas snapshot section is absent', async () => {
        const del = jest.fn()
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot: undefined,
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).resolves.toEqual({ projectIdMap: new Map(), sceneIdMap: new Map(), runtimeManifestChecksumMap: new Map() })
        expect(trx.withSchema).not.toHaveBeenCalled()
        expect(del).not.toHaveBeenCalled()
    })

    it('rejects restore when inline scene payload differs from the bundled scene file payload', async () => {
        const projectId = '019e8afa-0000-7000-8000-000000000001'
        const sceneId = '019e8afa-0000-7000-8000-000000000002'
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scenes/${sceneId}.json`
        const bundledContent = '{"fog_density":0.036}'
        const bundledChecksum = computePlayCanvasProjectFileChecksum(bundledContent)
        const del = jest.fn(async () => undefined)
        const insert = jest.fn(async () => undefined)
        const trx = {
            raw: jest.fn(async () => ({ rows: [] })),
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot: {
                    schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                    projects: [
                        {
                            id: projectId,
                            codename: createLocalizedContent('en', 'project_one'),
                            displayName: createLocalizedContent('en', 'Project One'),
                            packageRef: {
                                packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                                version: '0.1.0',
                                compatibilityStatus: 'compatible'
                            },
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: sceneId,
                            publicationConfig: {}
                        }
                    ],
                    scenes: [
                        {
                            id: sceneId,
                            projectId,
                            codename: createLocalizedContent('en', 'scene_one'),
                            displayName: createLocalizedContent('en', 'Scene One'),
                            payloadSchemaVersion: '1',
                            payload: { fog_density: 0.014 },
                            payloadFile: {
                                provider: 'local',
                                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                                path: scenePath,
                                hash: bundledChecksum,
                                mime: 'application/json',
                                snapshotContentBase64: Buffer.from(bundledContent).toString('base64')
                            },
                            checksum: null,
                            sortOrder: 0,
                            publish: true
                        }
                    ],
                    assets: [],
                    scriptAssets: [],
                    sceneScriptBindings: [],
                    generatedArtifacts: [],
                    runtimeManifests: []
                },
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).rejects.toMatchObject({ details: expect.objectContaining({ messageCode: 'playcanvas.snapshot.scenePayloadFileMismatch' }) })
        expect(del).not.toHaveBeenCalled()
        expect(insert).not.toHaveBeenCalled()
    })

    it('tracks restored local file backups for transaction rollback cleanup', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-snapshot-restore-'))
        const fileService = new PlayCanvasProjectFileService(root)
        const projectId = '019e8afa-0000-7000-8000-000000000001'
        const sceneId = '019e8afa-0000-7000-8000-000000000002'
        const scenePath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scenes/${sceneId}.json`
        await fileService.write({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, scenePath, '{"previous":true}')
        const insert = jest.fn(async () => undefined)
        const trx = {
            raw: jest.fn(async () => ({ rows: [] })),
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const backups: Array<{
            sourcePath: string
            previousContent: Buffer | null
            writtenChecksum: string
            mime: string | null
            recoveryOperationId: string
        }> = []
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never, fileService)
        const nextContent = '{"previous":false}'
        const nextChecksum = computePlayCanvasProjectFileChecksum(nextContent)

        await service.restoreSnapshot({
            trx: trx as never,
            metahubId: 'metahub-1',
            schemaName: TEST_SCHEMA,
            snapshot: {
                schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                projects: [
                    {
                        id: projectId,
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageRef: {
                            packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: sceneId,
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: sceneId,
                        projectId,
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payload: { previous: false },
                        payloadFile: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: scenePath,
                            hash: nextChecksum,
                            mime: 'application/json',
                            snapshotContentBase64: Buffer.from(nextContent).toString('base64')
                        },
                        checksum: null,
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [],
                scriptAssets: [],
                sceneScriptBindings: [],
                generatedArtifacts: [],
                runtimeManifests: []
            },
            moduleIdMap: new Map(),
            entityIdMap: new Map(),
            userId: 'user-1',
            restoredFileBackups: backups
        })

        expect(backups).toHaveLength(1)
        expect(backups[0].sourcePath).not.toBe(scenePath)
        expect(backups[0].sourcePath).toMatch(/^playcanvas-projects\/[0-9a-f-]+\/scenes\//)
        const restoredSceneRow = insert.mock.calls
            .map((call) => call[0] as { id?: string; project_id?: string; payload_file?: { path?: string } })
            .find((row) => row.payload_file?.path)
        expect(restoredSceneRow?.payload_file?.path).toBe(
            `${PLAYCANVAS_PROJECT_FILE_ROOT}/${restoredSceneRow?.project_id}/scenes/${restoredSceneRow?.id}.json`
        )
        expect(backups[0].sourcePath).toBe(restoredSceneRow?.payload_file?.path)
        expect(backups[0].previousContent).toBeNull()
        expect(
            (await fileService.read({ metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }, backups[0].sourcePath)).content.toString('utf8')
        ).toBe(nextContent)

        await fs.rm(root, { recursive: true, force: true })
    })

    it('restores missing local file references without bundled snapshot content', async () => {
        const projectId = '019e8afa-0000-7000-8000-000000000031'
        const sceneId = '019e8afa-0000-7000-8000-000000000032'
        const insert = jest.fn(async () => undefined)
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot: {
                    schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                    projects: [
                        {
                            id: projectId,
                            codename: createLocalizedContent('en', 'project_one'),
                            displayName: createLocalizedContent('en', 'Project One'),
                            packageRef: {
                                packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                                version: '0.1.0',
                                compatibilityStatus: 'compatible'
                            },
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: sceneId,
                            publicationConfig: {}
                        }
                    ],
                    scenes: [
                        {
                            id: sceneId,
                            projectId,
                            codename: createLocalizedContent('en', 'scene_one'),
                            displayName: createLocalizedContent('en', 'Scene One'),
                            payloadSchemaVersion: '1',
                            payload: {},
                            payloadFile: {
                                provider: 'local',
                                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                                path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scenes/missing.json`,
                                hash: null,
                                status: 'missing',
                                snapshotContentBase64: null
                            },
                            checksum: null,
                            sortOrder: 0,
                            publish: true
                        }
                    ],
                    assets: [],
                    scriptAssets: [],
                    sceneScriptBindings: [],
                    generatedArtifacts: [],
                    runtimeManifests: []
                },
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).resolves.toEqual({
            projectIdMap: expect.any(Map),
            sceneIdMap: expect.any(Map),
            runtimeManifestChecksumMap: expect.any(Map)
        })

        expect(insert).toHaveBeenCalled()
    })

    it.each([
        [
            'scene payload',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                const file = snapshot.scenes[0]?.payloadFile
                snapshot.scenes[0]!.payloadFile = {
                    ...file!,
                    path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/019e8afa-0000-7000-8000-000000000041/scenes/../escape.json`
                }
            }
        ],
        [
            'asset',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                const file = snapshot.assets[0]?.file
                snapshot.assets[0]!.file = {
                    ...file!,
                    path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/019e8afa-0000-7000-8000-000000000041/assets/../escape.mjs`
                }
            }
        ],
        [
            'generated artifact',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                const file = snapshot.generatedArtifacts[0]?.outputFile
                snapshot.generatedArtifacts[0]!.outputFile = {
                    ...file,
                    path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/019e8afa-0000-7000-8000-000000000041/generated/../escape.mjs`
                }
            }
        ],
        [
            'source file',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                const file = snapshot.sourceFiles?.[0]?.file
                snapshot.sourceFiles![0]!.file = {
                    ...file!,
                    path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/019e8afa-0000-7000-8000-000000000041/sourcefiles/../escape.mjs`
                }
            }
        ]
    ])('rejects traversal in missing %s references before deleting rows', async (_label, mutate) => {
        await expectRestoreRejectedBeforeWrites(mutate, {
            messageCode: 'playcanvas.files.path.hiddenOrParentSegment'
        })
    })

    it.each([
        [
            'scene payload',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                snapshot.scenes[0]!.payloadFile = { ...snapshot.scenes[0]!.payloadFile!, provider: 's3' }
            }
        ],
        [
            'asset',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                snapshot.assets[0]!.file = { ...snapshot.assets[0]!.file!, provider: 's3' }
            }
        ],
        [
            'generated artifact',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                snapshot.generatedArtifacts[0]!.outputFile = { ...snapshot.generatedArtifacts[0]!.outputFile, provider: 's3' }
            }
        ],
        [
            'source file',
            (snapshot: PlayCanvasProjectSnapshotSection) => {
                snapshot.sourceFiles![0]!.file = { ...snapshot.sourceFiles![0]!.file, provider: 's3' }
            }
        ]
    ])('rejects unsupported provider in %s references before deleting rows', async (_label, mutate) => {
        await expectRestoreRejectedBeforeWrites(mutate, {
            messageCode: 'playcanvas.files.provider.unsupported'
        })
    })

    it('rejects a missing local reference outside the PlayCanvas storage namespace before deleting rows', async () => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                snapshot.scenes[0]!.payloadFile = {
                    ...snapshot.scenes[0]!.payloadFile!,
                    path: 'external-files/019e8afa-0000-7000-8000-000000000041/scene.json'
                }
            },
            { messageCode: 'playcanvas.files.path.namespaceRequired' }
        )
    })

    it('rejects a local reference belonging to another project before deleting rows', async () => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                snapshot.scenes[0]!.payloadFile = {
                    ...snapshot.scenes[0]!.payloadFile!,
                    path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/019e8afa-0000-7000-8000-000000000099/scenes/scene.json`
                }
            },
            { messageCode: 'playcanvas.files.path.projectMismatch' }
        )
    })

    it('rejects restored local file references without bundled snapshot content', async () => {
        const projectId = '019e8afa-0000-7000-8000-000000000021'
        const sceneId = '019e8afa-0000-7000-8000-000000000022'
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn(() => ({ insert: jest.fn(async () => undefined) }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot: {
                    schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                    projects: [
                        {
                            id: projectId,
                            codename: createLocalizedContent('en', 'project_one'),
                            displayName: createLocalizedContent('en', 'Project One'),
                            packageRef: {
                                packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                                version: '0.1.0',
                                compatibilityStatus: 'compatible'
                            },
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: sceneId,
                            publicationConfig: {}
                        }
                    ],
                    scenes: [
                        {
                            id: sceneId,
                            projectId,
                            codename: createLocalizedContent('en', 'scene_one'),
                            displayName: createLocalizedContent('en', 'Scene One'),
                            payloadSchemaVersion: '1',
                            payload: {},
                            payloadFile: {
                                provider: 'local',
                                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                                path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scenes/${sceneId}.json`,
                                hash: computePlayCanvasProjectFileChecksum('{}'),
                                mime: 'application/json'
                            },
                            checksum: null,
                            sortOrder: 0,
                            publish: true
                        }
                    ],
                    assets: [],
                    scriptAssets: [],
                    sceneScriptBindings: [],
                    generatedArtifacts: [],
                    runtimeManifests: []
                },
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.snapshot.fileContentRequired'
            })
        })
    })

    it('runs restore preflight before deleting existing rows', async () => {
        const projectId = '019e8afa-0000-7000-8000-000000000031'
        const sceneId = '019e8afa-0000-7000-8000-000000000032'
        const del = jest.fn(async () => undefined)
        const insert = jest.fn(async () => undefined)
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot: {
                    schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                    projects: [
                        {
                            id: projectId,
                            codename: createLocalizedContent('en', 'project_one'),
                            displayName: createLocalizedContent('en', 'Project One'),
                            packageRef: {
                                packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                                version: '0.1.0',
                                compatibilityStatus: 'compatible'
                            },
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: sceneId,
                            publicationConfig: {}
                        },
                        {
                            id: projectId,
                            codename: createLocalizedContent('en', 'project_duplicate'),
                            displayName: createLocalizedContent('en', 'Project Duplicate'),
                            packageRef: {
                                packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                                version: '0.1.0',
                                compatibilityStatus: 'compatible'
                            },
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: sceneId,
                            publicationConfig: {}
                        }
                    ],
                    scenes: [
                        {
                            id: sceneId,
                            projectId,
                            codename: createLocalizedContent('en', 'scene_one'),
                            displayName: createLocalizedContent('en', 'Scene One'),
                            payloadSchemaVersion: '1',
                            payload: {},
                            payloadFile: null,
                            checksum: null,
                            sortOrder: 0,
                            publish: true
                        }
                    ],
                    assets: [],
                    scriptAssets: [],
                    sceneScriptBindings: [],
                    generatedArtifacts: [],
                    runtimeManifests: []
                },
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.snapshot.duplicateId' })
        })
        expect(del).not.toHaveBeenCalled()
        expect(insert).not.toHaveBeenCalled()
    })

    it('derives restored binding rows from canonical Scene JSON when the snapshot projection is absent', async () => {
        const snapshot = makeRestoreSnapshotForFileReferenceValidation()
        setCanonicalBindingInSnapshot(snapshot, null)
        const insertedRows: Record<string, unknown>[] = []
        const insert = jest.fn(async (row: Record<string, unknown>) => {
            insertedRows.push(row)
        })
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await service.restoreSnapshot({
            trx: trx as never,
            metahubId: 'metahub-1',
            schemaName: TEST_SCHEMA,
            snapshot,
            moduleIdMap: new Map(),
            entityIdMap: new Map(),
            userId: 'user-1'
        })

        expect(insertedRows.find((row) => row.scene_entity_stable_id)).toMatchObject({
            scene_entity_stable_id: 'ship-entity',
            script_name: 'SnapshotValidationScript',
            attribute_values: { speed: 36 },
            binding_schema_version: '1',
            sort_order: 0,
            enabled: true
        })
    })

    it.each([
        ['entity', (binding: PlayCanvasSceneScriptBinding) => (binding.sceneEntityStableId = 'missing-entity'), 'sceneEntityStableId'],
        ['name', (binding: PlayCanvasSceneScriptBinding) => (binding.scriptName = 'OtherScript'), 'scriptName'],
        ['order', (binding: PlayCanvasSceneScriptBinding) => (binding.sortOrder = 1), 'sortOrder'],
        ['attributes', (binding: PlayCanvasSceneScriptBinding) => (binding.attributeValues = { speed: 42 }), 'attributeValues'],
        ['enabled flag', (binding: PlayCanvasSceneScriptBinding) => (binding.enabled = false), 'enabled']
    ] as const)('rejects a contradictory %s binding projection before restore writes', async (_label, mutate, reason) => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                setCanonicalBindingInSnapshot(snapshot)
                const binding = snapshot.sceneScriptBindings[0]
                if (!binding) throw new Error('Binding projection fixture is incomplete')
                mutate(binding)
            },
            {
                messageCode: 'playcanvas.snapshot.sceneScriptBindingProjectionMismatch',
                reason
            }
        )
    })

    it('rejects a cross-project binding projection before restore writes', async () => {
        const foreignProjectId = '019e8afa-0000-7000-8000-000000000048'
        const foreignAssetId = '019e8afa-0000-7000-8000-000000000049'
        const foreignScriptId = '019e8afa-0000-7000-8000-00000000004a'
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                setCanonicalBindingInSnapshot(snapshot)
                const project = snapshot.projects[0]
                const asset = snapshot.assets[0]
                const script = snapshot.scriptAssets[0]
                const binding = snapshot.sceneScriptBindings[0]
                if (!project || !asset || !script || !binding) throw new Error('Cross-project fixture is incomplete')
                snapshot.projects.push({ ...project, id: foreignProjectId, defaultSceneId: null })
                snapshot.assets.push({
                    ...asset,
                    id: foreignAssetId,
                    projectId: foreignProjectId,
                    stableAssetId: 'foreign-script-asset',
                    file: null
                })
                snapshot.scriptAssets.push({ ...script, id: foreignScriptId, assetId: foreignAssetId })
                binding.scriptAssetId = foreignScriptId
            },
            { messageCode: 'playcanvas.snapshot.bindingProjectMismatch' }
        )
    })

    it('rejects canonical Scene JSON script references with no project script asset before restore writes', async () => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                setCanonicalBindingInSnapshot(snapshot, null)
                const scene = snapshot.scenes[0]
                if (!scene) throw new Error('Scene fixture is incomplete')
                scene.payload = {
                    entities: [
                        {
                            id: 'ship-entity',
                            components: {
                                script: {
                                    scripts: { MissingScript: { enabled: true, attributes: {} } },
                                    order: ['MissingScript']
                                }
                            }
                        }
                    ]
                }
            },
            { messageCode: 'playcanvas.runtime.scriptBindingRequired' }
        )
    })

    it('remaps project and module IDs inside restored runtime manifests', async () => {
        const insertedRows: Record<string, unknown>[] = []
        const projectId = '019e8afa-0000-7000-8000-000000000011'
        const sceneId = '019e8afa-0000-7000-8000-000000000012'
        const oldModuleId = '019e8afa-0000-7000-8000-000000000013'
        const newModuleId = '019e8afa-0000-7000-8000-000000000014'
        const assetId = '019e8afa-0000-7000-8000-000000000015'
        const scriptAssetId = '019e8afa-0000-7000-8000-000000000016'
        const restoredFileBackups: Array<{
            sourcePath: string
            previousContent: Buffer | null
            writtenChecksum: string
            mime: string | null
            recoveryOperationId: string
        }> = []
        const trx = {
            raw: jest.fn(async () => ({ rows: [] })),
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn(() => ({
                    insert: jest.fn(async (row: Record<string, unknown>) => {
                        insertedRows.push(row)
                    })
                }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await service.restoreSnapshot({
            trx: trx as never,
            metahubId: 'metahub-1',
            schemaName: TEST_SCHEMA,
            snapshot: {
                schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                projects: [
                    {
                        id: projectId,
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageRef: {
                            packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        schemaVersion: '1',
                        settings: {},
                        defaultSceneId: sceneId,
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: sceneId,
                        projectId,
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payload: {
                            entities: [
                                {
                                    id: 'ship-entity',
                                    components: {
                                        script: {
                                            scripts: { Ship: { enabled: true, attributes: {} } },
                                            order: ['Ship']
                                        }
                                    }
                                }
                            ]
                        },
                        payloadFile: null,
                        checksum: null,
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [
                    {
                        id: assetId,
                        projectId,
                        stableAssetId: 'ship-script',
                        type: 'script',
                        name: 'Ship',
                        virtualPath: ['scripts', 'ship.mjs'],
                        file: {
                            provider: 'local',
                            root: PLAYCANVAS_PROJECT_FILE_ROOT,
                            path: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scripts/ship.mjs`,
                            hash: computePlayCanvasProjectFileChecksum('export class Ship {}'),
                            mime: 'text/javascript',
                            snapshotContentBase64: Buffer.from('export class Ship {}').toString('base64')
                        },
                        metadata: {},
                        publish: true
                    }
                ],
                scriptAssets: [
                    {
                        id: scriptAssetId,
                        assetId,
                        moduleId: oldModuleId,
                        moduleCodename: 'ship',
                        moduleSourcePath: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scripts/ship.mjs`,
                        scriptName: 'Ship',
                        scriptKind: 'esm',
                        parsedAttributes: {},
                        parseStatus: 'ready'
                    }
                ],
                sceneScriptBindings: [
                    {
                        id: '019e8afa-0000-7000-8000-00000000004b',
                        sceneId,
                        sceneEntityStableId: 'ship-entity',
                        scriptAssetId,
                        scriptName: 'Ship',
                        attributeValues: {},
                        bindingSchemaVersion: '1',
                        platformoEntityId: null,
                        sortOrder: 0,
                        enabled: true
                    }
                ],
                generatedArtifacts: [],
                runtimeManifests: [
                    {
                        schemaVersion: '1',
                        projectId,
                        sceneId,
                        checksum: 'old-checksum',
                        assets: [
                            {
                                id: 'ship-script',
                                type: 'script',
                                name: 'Ship',
                                url: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/scripts/ship.mjs`
                            }
                        ],
                        scripts: [
                            {
                                id: scriptAssetId,
                                scriptName: 'Ship',
                                scriptKind: 'esm',
                                artifactUrl: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/generated/ship.mjs`,
                                moduleId: oldModuleId,
                                attributes: {},
                                attributeValues: {},
                                sceneEntityStableId: 'ship-entity'
                            }
                        ]
                    }
                ]
            },
            moduleIdMap: new Map([[oldModuleId, newModuleId]]),
            entityIdMap: new Map(),
            userId: 'user-1',
            restoredFileBackups
        })

        const manifestRow = insertedRows.find((row) => row.runtime_manifest)
        const runtimeManifest = manifestRow?.runtime_manifest as {
            checksum: string
            projectId: string
            assets: Array<{ url: string | null }>
            scripts: Array<{ id: string; artifactUrl: string | null; moduleId: string | null }>
        }
        expect(manifestRow?.project_id).toBe(runtimeManifest.projectId)
        expect(runtimeManifest.projectId).not.toBe(projectId)
        expect(runtimeManifest.scripts[0].moduleId).toBe(newModuleId)
        expect(runtimeManifest.scripts[0].id).not.toBe(scriptAssetId)
        expect(runtimeManifest.assets[0].url).toBeNull()
        expect(runtimeManifest.scripts[0].artifactUrl).toBeNull()
        expect(runtimeManifest.checksum).not.toBe('old-checksum')
        expect(manifestRow?.manifest_checksum).toBe(runtimeManifest.checksum)
        expect(restoredFileBackups).toHaveLength(1)
        expect(restoredFileBackups[0]).toMatchObject({
            previousContent: null,
            writtenChecksum: computePlayCanvasProjectFileChecksum('export class Ship {}'),
            mime: 'text/javascript'
        })
    })

    it.each([
        ['asset URL', 'assetUrl'],
        ['script artifact URL', 'artifactUrl']
    ] as const)('rejects non-portable runtime manifest %s during restore', async (_label, field) => {
        const snapshot = makeRestoreSnapshotForFileReferenceValidation()
        const projectId = snapshot.projects[0]?.id
        const sceneId = snapshot.scenes[0]?.id
        const scriptAssetId = snapshot.scriptAssets[0]?.id
        if (!projectId || !sceneId || !scriptAssetId) throw new Error('Snapshot fixture is incomplete')

        snapshot.runtimeManifests = [
            {
                schemaVersion: PLAYCANVAS_RUNTIME_MANIFEST_SCHEMA_VERSION,
                projectId,
                sceneId,
                checksum: 'runtime-checksum',
                assets: [
                    {
                        id: 'snapshot-validation-script',
                        type: 'script',
                        name: 'Snapshot Validation Script',
                        url:
                            field === 'assetUrl'
                                ? 'https://attacker.example/ship.mjs'
                                : 'data:text/javascript;base64,ZXhwb3J0IGNsYXNzIFNoaXAge30='
                    }
                ],
                scripts: [
                    {
                        id: scriptAssetId,
                        scriptName: 'SnapshotValidationScript',
                        scriptKind: 'esm',
                        artifactUrl:
                            field === 'artifactUrl'
                                ? 'https://attacker.example/ship-artifact.mjs'
                                : 'data:text/javascript;base64,ZXhwb3J0IGRlZmF1bHQgY2xhc3MgU2hpcCB7fQ==',
                        attributes: {}
                    }
                ]
            }
        ]

        const del = jest.fn(async () => undefined)
        const insert = jest.fn(async () => undefined)
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del })),
                into: jest.fn(() => ({ insert }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await expect(
            service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot,
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1'
            })
        ).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.runtime.manifestUrlUnsupported' })
        })
        expect(del).not.toHaveBeenCalled()
        expect(insert).not.toHaveBeenCalled()
    })

    it('rejects traversal in a local runtime manifest URL before restore writes', async () => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                const projectId = snapshot.projects[0]?.id
                const sceneId = snapshot.scenes[0]?.id
                if (!projectId || !sceneId) throw new Error('Snapshot fixture is incomplete')
                snapshot.runtimeManifests = [
                    {
                        schemaVersion: PLAYCANVAS_RUNTIME_MANIFEST_SCHEMA_VERSION,
                        projectId,
                        sceneId,
                        checksum: 'runtime-checksum',
                        assets: [
                            {
                                id: 'snapshot-validation-script',
                                type: 'script',
                                name: 'Snapshot Validation Script',
                                url: `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/assets/../escape.mjs`
                            }
                        ],
                        scripts: []
                    }
                ]
            },
            { messageCode: 'playcanvas.files.path.hiddenOrParentSegment' }
        )
    })

    it('rejects a runtime manifest whose scene belongs to another project before deleting rows', async () => {
        await expectRestoreRejectedBeforeWrites(
            (snapshot) => {
                const sourceProject = snapshot.projects[0]
                const sceneId = snapshot.scenes[0]?.id
                if (!sourceProject || !sceneId) throw new Error('Snapshot fixture is incomplete')
                const foreignProjectId = '019e8afa-0000-7000-8000-000000000047'
                snapshot.projects.push({ ...sourceProject, id: foreignProjectId, defaultSceneId: null })
                snapshot.runtimeManifests = [
                    {
                        schemaVersion: PLAYCANVAS_RUNTIME_MANIFEST_SCHEMA_VERSION,
                        projectId: foreignProjectId,
                        sceneId,
                        checksum: 'runtime-checksum',
                        assets: [],
                        scripts: []
                    }
                ]
            },
            { messageCode: 'playcanvas.snapshot.manifestSceneProjectMismatch' }
        )
    })

    it('filters user-scoped PlayCanvas Editor compatibility settings and remaps project-private ids during restore', async () => {
        const insertedRows: Record<string, unknown>[] = []
        const oldProjectId = '019e8afa-0000-7000-8000-000000000021'
        const sceneId = '019e8afa-0000-7000-8000-000000000022'
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn(() => ({
                    insert: jest.fn(async (row: Record<string, unknown>) => {
                        insertedRows.push(row)
                    })
                }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)

        await service.restoreSnapshot({
            trx: trx as never,
            metahubId: 'metahub-1',
            schemaName: TEST_SCHEMA,
            snapshot: {
                schemaVersion: PLAYCANVAS_PROJECT_SNAPSHOT_SCHEMA_VERSION,
                projects: [
                    {
                        id: oldProjectId,
                        codename: createLocalizedContent('en', 'project_one'),
                        displayName: createLocalizedContent('en', 'Project One'),
                        packageRef: {
                            packageName: PLAYCANVAS_EDITOR_PACKAGE_NAME,
                            version: '0.1.0',
                            compatibilityStatus: 'compatible'
                        },
                        schemaVersion: '1',
                        settings: {
                            playCanvasEditorCompatibility: {
                                settingsDocuments: {
                                    [`project_${oldProjectId}_user-1`]: {
                                        kind: 'projectUser',
                                        documentId: `project_${oldProjectId}_user-1`,
                                        data: { grid: { snap: true } },
                                        revision: 'project-3'
                                    },
                                    [`project-private_${oldProjectId}`]: {
                                        kind: 'projectPrivate',
                                        documentId: `project-private_${oldProjectId}`,
                                        data: { panels: { hierarchy: true } },
                                        revision: 'project-3'
                                    },
                                    'user_user-1': {
                                        kind: 'user',
                                        documentId: 'user_user-1',
                                        data: { theme: 'dark' },
                                        revision: 'project-3'
                                    }
                                }
                            }
                        },
                        defaultSceneId: sceneId,
                        publicationConfig: {}
                    }
                ],
                scenes: [
                    {
                        id: sceneId,
                        projectId: oldProjectId,
                        codename: createLocalizedContent('en', 'scene_one'),
                        displayName: createLocalizedContent('en', 'Scene One'),
                        payloadSchemaVersion: '1',
                        payload: {},
                        payloadFile: null,
                        checksum: null,
                        sortOrder: 0,
                        publish: true
                    }
                ],
                assets: [],
                scriptAssets: [],
                sceneScriptBindings: [],
                generatedArtifacts: []
            },
            moduleIdMap: new Map(),
            entityIdMap: new Map(),
            userId: 'user-1'
        })

        const projectRow = insertedRows.find((row) => 'settings' in row)
        const restoredProjectId = projectRow?.id as string
        const settings = projectRow?.settings as {
            playCanvasEditorCompatibility?: {
                settingsDocuments?: Record<string, { documentId?: string }>
            }
        }
        const documents = settings.playCanvasEditorCompatibility?.settingsDocuments

        expect(restoredProjectId).toBeTruthy()
        expect(restoredProjectId).not.toBe(oldProjectId)
        expect(documents).toHaveProperty(`project-private_${restoredProjectId}`)
        expect(documents).not.toHaveProperty('user_user-1')
        expect(documents).not.toHaveProperty(`project_${restoredProjectId}_user-1`)
        expect(documents).not.toHaveProperty(`project_${oldProjectId}_user-1`)
        expect(documents).not.toHaveProperty(`project-private_${oldProjectId}`)
        expect(documents?.[`project-private_${restoredProjectId}`]?.documentId).toBe(`project-private_${restoredProjectId}`)
    })

    it('assigns unique UUID v7 identities when re-importing legacy UUID v4 snapshot identities', async () => {
        const snapshot = makeRestoreSnapshotForFileReferenceValidation()
        const originalProjectId = snapshot.projects[0]!.id
        const originalSceneId = snapshot.scenes[0]!.id
        const legacyIds = {
            project: '00000000-0000-4000-8000-000000000101',
            scene: '00000000-0000-4000-8000-000000000102',
            asset: '00000000-0000-4000-8000-000000000103',
            scriptAsset: '00000000-0000-4000-8000-000000000104',
            artifact: '00000000-0000-4000-8000-000000000105',
            sourceFile: '00000000-0000-4000-8000-000000000106',
            binding: '00000000-0000-4000-8000-000000000107'
        }
        const remapPath = (value: string): string =>
            value.replaceAll(originalProjectId, legacyIds.project).replaceAll(originalSceneId, legacyIds.scene)

        snapshot.projects[0]!.id = legacyIds.project
        snapshot.projects[0]!.defaultSceneId = legacyIds.scene
        snapshot.scenes[0]!.id = legacyIds.scene
        snapshot.scenes[0]!.projectId = legacyIds.project
        snapshot.scenes[0]!.payloadFile!.path = remapPath(snapshot.scenes[0]!.payloadFile!.path)
        snapshot.assets[0]!.id = legacyIds.asset
        snapshot.assets[0]!.projectId = legacyIds.project
        snapshot.assets[0]!.file.path = remapPath(snapshot.assets[0]!.file.path)
        snapshot.scriptAssets[0]!.id = legacyIds.scriptAsset
        snapshot.scriptAssets[0]!.assetId = legacyIds.asset
        snapshot.generatedArtifacts[0]!.id = legacyIds.artifact
        snapshot.generatedArtifacts[0]!.scriptAssetId = legacyIds.scriptAsset
        snapshot.generatedArtifacts[0]!.outputFile.path = remapPath(snapshot.generatedArtifacts[0]!.outputFile.path)
        snapshot.sourceFiles![0]!.id = legacyIds.sourceFile
        snapshot.sourceFiles![0]!.projectId = legacyIds.project
        snapshot.sourceFiles![0]!.file.path = remapPath(snapshot.sourceFiles![0]!.file.path)
        setCanonicalBindingInSnapshot(snapshot, { id: legacyIds.binding })

        const insertedRows: Array<{ table: string; row: Record<string, unknown> }> = []
        const trx = {
            withSchema: jest.fn(() => ({
                from: jest.fn(() => ({ del: jest.fn(async () => undefined) })),
                into: jest.fn((table: string) => ({
                    insert: jest.fn(async (row: Record<string, unknown>) => {
                        insertedRows.push({ table, row })
                    })
                }))
            }))
        }
        const service = new PlayCanvasProjectSnapshotService(makeExec({}), makeSchemaService() as never)
        const restoredIdsByCopy: string[][] = []

        for (let copy = 0; copy < 2; copy += 1) {
            insertedRows.length = 0
            await service.restoreSnapshot({
                trx: trx as never,
                metahubId: 'metahub-1',
                schemaName: TEST_SCHEMA,
                snapshot,
                moduleIdMap: new Map(),
                entityIdMap: new Map(),
                userId: 'user-1',
                restoredFileBackups: []
            })
            restoredIdsByCopy.push(insertedRows.map(({ row }) => String(row.id)))
        }

        const [firstCopy, secondCopy] = restoredIdsByCopy
        expect(firstCopy).toHaveLength(7)
        expect(secondCopy).toHaveLength(7)
        expect([...firstCopy, ...secondCopy].every(isUuidV7)).toBe(true)
        expect(new Set(firstCopy).size).toBe(firstCopy.length)
        expect(new Set(secondCopy).size).toBe(secondCopy.length)
        expect(secondCopy.some((id) => firstCopy.includes(id))).toBe(false)
        expect(new Set(insertedRows.map(({ table }) => table)).size).toBe(7)
    })
})
