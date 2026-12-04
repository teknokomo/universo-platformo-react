import { createHash } from 'node:crypto'

import type {
    PlayCanvasAsset,
    PlayCanvasGeneratedArtifact,
    PlayCanvasProject,
    PlayCanvasRuntimeManifest,
    PlayCanvasScene,
    PlayCanvasSceneScriptBinding,
    PlayCanvasScriptAsset,
    PlayCanvasSourceFile
} from '@universo-react/types'
import { PLAYCANVAS_PROJECT_FILE_ROOT, PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY } from '@universo-react/types'
import { createLocalizedContent, type DbExecutor } from '@universo-react/utils'

import { PlayCanvasEditorBridgeSessionService } from '../../domains/playcanvas-projects/services/PlayCanvasEditorBridgeSessionService'
import { PlayCanvasProjectSnapshotService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectSnapshotService'
import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'
import type { PlayCanvasProjectFileWriteResult } from '../../domains/playcanvas-projects/services/PlayCanvasProjectFileService'
import { installPlayCanvasTransactionOutcomeTestSupport } from './playCanvasTransactionOutcomeTestSupport'

jest.mock('@playcanvas/attribute-parser', () => ({
    JSDocParser: class {
        private sourceCode = ''

        async init() {
            return this
        }

        updateProgram(files: Array<[string, string]>) {
            this.sourceCode = files.at(-1)?.[1] ?? ''
        }

        parseAttributes() {
            const scriptName = this.sourceCode.match(/static scriptName = '([^']+)'/)?.[1] ?? 'pilot'
            const speed = Number(this.sourceCode.match(/new Vec3\((\d+), 0, 0\)/)?.[1] ?? 0)
            return [
                {
                    [scriptName]: {
                        attributes: {
                            speed: { type: 'vec3', name: 'speed', array: false, description: '', default: [speed, 0, 0] }
                        },
                        errors: []
                    }
                },
                []
            ]
        }
    }
}))

const TEST_SCHEMA = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'
const PROJECT_ID = '019e8afa-0000-7000-8000-000000000001'
const SCENE_ID = '019e8afa-0000-7000-8000-000000000002'
const ASSET_ID = '019e8afa-0000-7000-8000-000000000003'
const SECOND_ASSET_ID = '019e8afa-0000-7000-8000-000000000004'
const SCRIPT_ASSET_ID = '019e8afa-0000-7000-8000-000000000005'
const SECOND_SCRIPT_ASSET_ID = '019e8afa-0000-7000-8000-000000000009'
const ARTIFACT_ID = '019e8afa-0000-7000-8000-000000000006'
const SOURCEFILE_ID = '019e8afa-0000-7000-8000-000000000007'
const BINDING_ID = '019e8afa-0000-7000-8000-000000000008'
const STABLE_SOURCEFILE_ID = 'pilot'
const SOURCE_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/sourcefiles/${STABLE_SOURCEFILE_ID}.mjs`
const ASSET_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/assets/pilot.mjs`
const SECOND_ASSET_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/assets/pilot-copy.mjs`
const SCENE_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/scenes/${SCENE_ID}.json`
const ARTIFACT_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/generated/${ARTIFACT_ID}.mjs`

const checksum = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex')

const scriptSource = (speed: number): string => `import { Script, Vec3 } from 'playcanvas';

export default class Pilot extends Script {
    static scriptName = 'pilot';

    /**
     * @attribute
     * @type {Vec3}
     */
    speed = new Vec3(${speed}, 0, 0);
}
`

const scenePayload = {
    schemaVersion: '1',
    entities: [
        {
            id: 'ship-1',
            components: {
                script: {
                    scripts: { pilot: { enabled: true, attributes: { speed: 2 } } },
                    order: ['pilot']
                }
            }
        }
    ]
}

type SourceFileRow = PlayCanvasSourceFile & { version: number; status: string; isDeleted?: boolean; isMetahubDeleted?: boolean }
type AssetRow = PlayCanvasAsset & { version: number; status: string }
type SceneRow = PlayCanvasScene & { version: number; status: string }
type ScriptRow = PlayCanvasScriptAsset & { version: number }
type ArtifactRow = PlayCanvasGeneratedArtifact & { version: number }
type BindingRow = PlayCanvasSceneScriptBinding & { version: number }

const createInitialSource = (speed: number) => {
    const content = scriptSource(speed)
    const hash = checksum(content)
    return { content, hash }
}

const createHarness = (options: { secondaryLinkedAsset?: boolean } = {}) => {
    const initial = createInitialSource(1)
    const files = new Map<string, Buffer>([
        [SOURCE_PATH, Buffer.from(initial.content)],
        [ASSET_PATH, Buffer.from(initial.content)],
        [SCENE_PATH, Buffer.from(JSON.stringify(scenePayload))],
        [ARTIFACT_PATH, Buffer.from('old compiled artifact')]
    ])
    const state: {
        project: PlayCanvasProject & { version: number }
        scene: SceneRow
        asset: AssetRow
        script: ScriptRow
        artifact: ArtifactRow
        binding: BindingRow
        sourceFile: SourceFileRow
        sourceFileDeleted: boolean
        assetDeleted: boolean
        scriptDeleted: boolean
        bindingDeleted: boolean
        publicationPublished: boolean
        publishedManifest: PlayCanvasRuntimeManifest | null
    } = {
        project: {
            schemaVersion: '1',
            id: PROJECT_ID,
            codename: createLocalizedContent('en', 'playcanvas_project'),
            displayName: createLocalizedContent('en', 'PlayCanvas Project'),
            packageRef: {
                packageName: '@test/playcanvas-editor',
                version: '0.1.0',
                compatibilityStatus: 'compatible'
            },
            settings: {},
            defaultSceneId: SCENE_ID,
            publicationConfig: {},
            version: 1
        },
        scene: {
            id: SCENE_ID,
            projectId: PROJECT_ID,
            codename: createLocalizedContent('en', 'main_scene'),
            displayName: createLocalizedContent('en', 'Main Scene'),
            payloadSchemaVersion: '1',
            payload: null,
            payloadFile: {
                provider: 'local',
                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                path: SCENE_PATH,
                hash: checksum(JSON.stringify(scenePayload)),
                size: JSON.stringify(scenePayload).length,
                mime: 'application/json',
                status: 'ready'
            },
            checksum: checksum(JSON.stringify(scenePayload)),
            sortOrder: 0,
            publish: true,
            version: 1,
            status: 'ready'
        },
        asset: {
            id: ASSET_ID,
            projectId: PROJECT_ID,
            stableAssetId: 'pilot-asset',
            type: 'script',
            name: 'pilot.mjs',
            virtualPath: ['pilot.mjs'],
            file: {
                provider: 'local',
                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                path: ASSET_PATH,
                hash: initial.hash,
                size: Buffer.byteLength(initial.content),
                mime: 'text/javascript',
                status: 'ready'
            },
            metadata: { [PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY]: STABLE_SOURCEFILE_ID },
            publish: true,
            version: 1,
            status: 'ready'
        },
        script: {
            id: SCRIPT_ASSET_ID,
            assetId: ASSET_ID,
            moduleId: null,
            moduleCodename: null,
            moduleSourcePath: null,
            scriptName: 'pilot',
            scriptKind: 'esm',
            parsedAttributes: {},
            parseStatus: 'ready',
            parseDiagnostics: null,
            version: 1
        },
        artifact: {
            id: ARTIFACT_ID,
            scriptAssetId: SCRIPT_ASSET_ID,
            sourceModuleId: null,
            sourceModuleCodename: null,
            sourceModulePath: null,
            sourceChecksum: initial.hash,
            outputFile: {
                provider: 'local',
                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                path: ARTIFACT_PATH,
                hash: checksum('old compiled artifact'),
                size: 20,
                mime: 'text/javascript',
                status: 'ready'
            },
            scriptName: 'pilot',
            moduleExportName: null,
            scriptKind: 'esm',
            parseStatus: 'ready',
            generatedAt: null,
            parsedAt: null,
            version: 1
        },
        binding: {
            id: BINDING_ID,
            sceneId: SCENE_ID,
            sceneEntityStableId: 'ship-1',
            scriptAssetId: SCRIPT_ASSET_ID,
            scriptName: 'pilot',
            attributeValues: { speed: 2 },
            bindingSchemaVersion: '1',
            platformoEntityId: null,
            sortOrder: 0,
            enabled: true,
            version: 1
        },
        sourceFile: {
            id: SOURCEFILE_ID,
            projectId: PROJECT_ID,
            stableSourceFileId: STABLE_SOURCEFILE_ID,
            name: `${STABLE_SOURCEFILE_ID}.mjs`,
            virtualPath: [`${STABLE_SOURCEFILE_ID}.mjs`],
            file: {
                provider: 'local',
                root: PLAYCANVAS_PROJECT_FILE_ROOT,
                path: SOURCE_PATH,
                hash: initial.hash,
                size: Buffer.byteLength(initial.content),
                mime: 'text/javascript',
                status: 'ready'
            },
            scriptKind: 'esm',
            checksum: initial.hash,
            parsedAttributes: {},
            parseStatus: 'ready',
            parseDiagnostics: null,
            publish: true,
            version: 1,
            status: 'ready'
        },
        sourceFileDeleted: false,
        assetDeleted: false,
        scriptDeleted: false,
        bindingDeleted: false,
        publicationPublished: true,
        publishedManifest: null
    }

    const secondaryAsset: AssetRow = {
        ...state.asset,
        id: SECOND_ASSET_ID,
        name: 'pilot-copy.mjs',
        virtualPath: ['pilot-copy.mjs'],
        file: {
            ...state.asset.file!,
            path: SECOND_ASSET_PATH
        },
        version: 1
    }
    if (options.secondaryLinkedAsset) files.set(SECOND_ASSET_PATH, Buffer.from(initial.content))

    const readFile = (sourcePath: string) => {
        const content = files.get(sourcePath)
        if (!content) {
            throw Object.assign(new Error(`Missing ${sourcePath}`), { code: 'ENOENT' })
        }
        return {
            content,
            checksum: checksum(content),
            sourcePath,
            absolutePath: `/virtual/${sourcePath}`,
            size: content.byteLength
        }
    }
    const fileService = {
        buildDefaultSourceFilePath: (projectId: string, sourceFileId: string, extension: '.js' | '.mjs') =>
            `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/sourcefiles/${sourceFileId}${extension}`,
        buildDefaultArtifactPath: (projectId: string, artifactId: string, extension: '.js' | '.mjs') =>
            `${PLAYCANVAS_PROJECT_FILE_ROOT}/${projectId}/generated/${artifactId}${extension}`,
        stat: jest.fn(async (_scope: unknown, sourcePath: string) => {
            const content = files.get(sourcePath)
            return content
                ? { exists: true, checksum: checksum(content), size: content.byteLength }
                : { exists: false, checksum: null, size: null }
        }),
        read: jest.fn(async (_scope: unknown, sourcePath: string) => readFile(sourcePath)),
        write: jest.fn(
            async (
                _scope: unknown,
                sourcePath: string,
                content: string | Buffer,
                options: { expectedChecksum?: string | null; expectedCurrentChecksum?: string | null; mime?: string | null } = {}
            ): Promise<PlayCanvasProjectFileWriteResult> => {
                const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
                const nextChecksum = checksum(buffer)
                if (options.expectedChecksum && options.expectedChecksum !== nextChecksum) {
                    throw new Error('expectedChecksum mismatch')
                }
                const current = files.get(sourcePath)
                if (options.expectedCurrentChecksum !== undefined) {
                    if (options.expectedCurrentChecksum === null && current) throw new Error('currentChecksum mismatch')
                    if (options.expectedCurrentChecksum !== null && (!current || checksum(current) !== options.expectedCurrentChecksum)) {
                        throw new Error('currentChecksum mismatch')
                    }
                }
                files.set(sourcePath, buffer)
                return { ...readFile(sourcePath), mime: options.mime ?? 'text/javascript' }
            }
        ),
        rename: jest.fn(
            async (
                _scope: unknown,
                sourcePath: string,
                targetPath: string,
                options: { expectedChecksum?: string | null; mime?: string | null } = {}
            ) => {
                const content = files.get(sourcePath)
                if (!content || files.has(targetPath)) throw new Error('rename unavailable')
                if (options.expectedChecksum && checksum(content) !== options.expectedChecksum) {
                    throw new Error('currentChecksum mismatch')
                }
                files.delete(sourcePath)
                files.set(targetPath, content)
                return { ...readFile(targetPath), mime: options.mime ?? 'text/javascript' }
            }
        ),
        deleteIfCurrentChecksum: jest.fn(async (_scope: unknown, sourcePath: string, expectedChecksum: string) => {
            const content = files.get(sourcePath)
            if (!content || checksum(content) !== expectedChecksum) return false
            files.delete(sourcePath)
            return true
        }),
        stageDeleteIfCurrentChecksum: jest.fn(async (_scope: unknown, sourcePath: string, expectedChecksum: string) => {
            const content = files.get(sourcePath)
            if (!content || checksum(content) !== expectedChecksum) return null
            files.delete(sourcePath)
            const receipt = { sourcePath, stagedPath: `.test-trash/${sourcePath}`, checksum: expectedChecksum }
            stagedFiles.set(receipt, content)
            return receipt
        }),
        restoreStagedDelete: jest.fn(async (receipt: { sourcePath: string }) => {
            const content = stagedFiles.get(receipt)
            if (content && !files.has(receipt.sourcePath)) files.set(receipt.sourcePath, content)
            stagedFiles.delete(receipt)
        }),
        finalizeStagedDelete: jest.fn(async (receipt: object) => {
            stagedFiles.delete(receipt)
        })
    }

    const artifacts: ArtifactRow[] = [state.artifact]
    const stagedFiles = new Map<object, Buffer>()
    const exec = {
        query: jest.fn(async (sql: string, params?: unknown[]) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.includes('COALESCE(s.status') && sql.includes('UNION ALL')) return []
            if (sql.includes('information_schema.tables')) return [{ exists: true }]
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_projects') && !sql.includes('JOIN')) {
                return [state.project]
            }
            if (
                sql.trimStart().startsWith('SELECT') &&
                sql.includes('_mhb_playcanvas_sourcefiles') &&
                sql.includes('stable_sourcefile_id = $2')
            ) {
                if (state.sourceFileDeleted) {
                    return [{ ...state.sourceFile, isDeleted: true, isMetahubDeleted: true }]
                }
                return [state.sourceFile]
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_sourcefiles')) {
                return state.sourceFileDeleted ? [] : [state.sourceFile]
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_sourcefiles')) {
                const expectedVersion = params?.[17] as number | null
                if (expectedVersion != null && expectedVersion !== state.sourceFile.version) return []
                const file = JSON.parse(String(params?.[5])) as Record<string, unknown>
                state.sourceFile = {
                    ...state.sourceFile,
                    id: String(params?.[0]),
                    stableSourceFileId: String(params?.[2]),
                    name: String(params?.[3]),
                    virtualPath: JSON.parse(String(params?.[4])),
                    file: {
                        ...file,
                        path: String(params?.[6]),
                        hash: String(params?.[7]),
                        mime: String(params?.[8]),
                        size: Number(params?.[9]),
                        status: String(params?.[15])
                    },
                    scriptKind: String(params?.[10]) as 'esm' | 'classic',
                    checksum: String(params?.[7]),
                    parsedAttributes: JSON.parse(String(params?.[11])),
                    parseStatus: String(params?.[12]) as SourceFileRow['parseStatus'],
                    parseDiagnostics: JSON.parse(String(params?.[13])),
                    publish: Boolean(params?.[14]),
                    status: String(params?.[15]),
                    version: state.sourceFile.version + 1
                }
                state.sourceFileDeleted = false
                return [state.sourceFile]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_sourcefiles') && sql.includes('_upl_deleted = true')) {
                if (params?.[3] !== state.sourceFile.version) return []
                state.sourceFile.version += 1
                state.sourceFileDeleted = true
                return [{ id: state.sourceFile.id }]
            }
            if (sql.includes('"sourceAsset"') && sql.includes('_mhb_playcanvas_script_assets')) {
                if (state.asset.metadata[PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY] !== params?.[1]) return []
                return [
                    { ...state.script, sourceAsset: state.asset },
                    ...(options.secondaryLinkedAsset
                        ? [
                              {
                                  ...state.script,
                                  id: SECOND_SCRIPT_ASSET_ID,
                                  assetId: SECOND_ASSET_ID,
                                  sourceAsset: secondaryAsset
                              }
                          ]
                        : [])
                ]
            }
            if (sql.includes('SET file_ref = $4::jsonb') && sql.includes('_mhb_playcanvas_assets')) {
                if (params?.[2] !== state.asset.version) return []
                state.asset = {
                    ...state.asset,
                    file: JSON.parse(String(params?.[3])),
                    status: String(params?.[8]),
                    version: state.asset.version + 1
                }
                return [state.asset]
            }
            if (
                sql.trimStart().startsWith('SELECT') &&
                sql.includes('SELECT DISTINCT') &&
                sql.includes('_mhb_playcanvas_generated_artifacts')
            ) {
                return artifacts
                    .filter(
                        (artifact) =>
                            artifact.parseStatus === 'ready' &&
                            artifact.sourceChecksum !== null &&
                            artifact.sourceChecksum === state.asset.file?.hash
                    )
                    .map((artifact) => ({ script_asset_id: artifact.scriptAssetId }))
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_generated_artifacts')) return artifacts
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_scene_script_bindings')) {
                return state.bindingDeleted ? [] : [state.binding]
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('assetFilePath') && sql.includes('_mhb_playcanvas_script_assets')) {
                return state.scriptDeleted
                    ? []
                    : [
                          {
                              ...state.script,
                              assetFilePath: state.asset.file?.path ?? null,
                              assetFileHash: state.asset.file?.hash ?? null
                          }
                      ]
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_generated_artifacts')) {
                const outputFile = JSON.parse(String(params?.[7]))
                const artifact: ArtifactRow = {
                    id: String(params?.[0]),
                    scriptAssetId: String(params?.[2]),
                    sourceModuleId: (params?.[3] as string | null) ?? null,
                    sourceModuleCodename: (params?.[4] as string | null) ?? null,
                    sourceModulePath: (params?.[5] as string | null) ?? null,
                    sourceChecksum: String(params?.[6]),
                    outputFile,
                    scriptName: String(params?.[11]),
                    moduleExportName: (params?.[12] as string | null) ?? null,
                    scriptKind: String(params?.[13]) as 'esm' | 'classic',
                    parseStatus: String(params?.[14]) as ArtifactRow['parseStatus'],
                    generatedAt: null,
                    parsedAt: null,
                    version: 1
                }
                artifacts.push(artifact)
                return [artifact]
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_script_assets')) {
                const expectedVersion = params?.[12] as number | null
                if (expectedVersion != null && expectedVersion !== state.script.version) return []
                state.script = {
                    ...state.script,
                    moduleId: (params?.[2] as string | null) ?? null,
                    moduleCodename: (params?.[3] as string | null) ?? null,
                    moduleSourcePath: (params?.[4] as string | null) ?? null,
                    scriptName: String(params?.[5]),
                    scriptKind: String(params?.[6]) as 'esm' | 'classic',
                    parsedAttributes: JSON.parse(String(params?.[7])),
                    parseStatus: String(params?.[8]) as ScriptRow['parseStatus'],
                    parseDiagnostics: JSON.parse(String(params?.[9])),
                    version: state.script.version + 1
                }
                return [state.script]
            }
            if (sql.includes('_mhb_playcanvas_script_assets') && sql.includes('JOIN') && sql.includes('AND a.id = ANY($2::uuid[])')) {
                return state.scriptDeleted ? [] : [{ id: state.script.id }]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_scene_script_bindings') && sql.includes('_upl_deleted = true')) {
                state.bindingDeleted = true
                return [{ id: state.binding.id }]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_generated_artifacts') && sql.includes('_upl_deleted = true')) {
                artifacts.length = 0
                return []
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_script_assets') && sql.includes('_upl_deleted = true')) {
                state.scriptDeleted = true
                return [{ id: state.script.id }]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_assets') && sql.includes('_upl_deleted = true')) {
                state.assetDeleted = true
                return [{ id: state.asset.id, file_ref: state.asset.file }]
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_script_assets')) {
                return state.scriptDeleted ? [] : [state.script]
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_assets')) {
                return state.assetDeleted ? [] : [state.asset]
            }
            if (sql.includes('sa.id = ANY($2::uuid[])') && sql.includes('_mhb_playcanvas_generated_artifacts')) {
                const ids = new Set((params?.[1] as string[]) ?? [])
                for (const artifact of artifacts) {
                    if (!ids.has(artifact.scriptAssetId)) continue
                    artifact.parseStatus = 'missing'
                    artifact.outputFile = { ...artifact.outputFile, status: 'missing' }
                    artifact.version += 1
                }
                return []
            }
            if (sql.includes('ga.source_checksum IS DISTINCT FROM') && sql.includes('_mhb_playcanvas_generated_artifacts')) {
                for (const artifact of artifacts) {
                    if (artifact.scriptAssetId !== params?.[1] || artifact.sourceChecksum === params?.[2]) continue
                    artifact.parseStatus = 'missing'
                    artifact.outputFile = { ...artifact.outputFile, status: 'missing' }
                    artifact.version += 1
                }
                return []
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_modules')) return []
            if (sql.includes('_mhb_playcanvas_publication_manifests') && sql.includes('SET published = false')) {
                state.publicationPublished = false
                return []
            }
            if (sql.includes('_mhb_playcanvas_publication_manifests') && sql.includes('_upl_deleted = true')) {
                state.publicationPublished = false
                return []
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_publication_manifests')) {
                state.publishedManifest = JSON.parse(String(params?.[3])) as PlayCanvasRuntimeManifest
                state.publicationPublished = true
                return []
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_scenes')) return [state.scene]
            throw new Error(`Unexpected SQL: ${sql}`)
        }),
        transaction: jest.fn(async (callback: (tx: DbExecutor) => Promise<unknown>) => {
            const stateSnapshot = structuredClone(state)
            const artifactSnapshot = structuredClone(artifacts)
            try {
                const result = await callback(exec as unknown as DbExecutor)
                if (failNextCommit) {
                    failNextCommit = false
                    throw new Error('database commit failed')
                }
                return result
            } catch (error) {
                Object.assign(state, stateSnapshot)
                artifacts.splice(0, artifacts.length, ...artifactSnapshot)
                throw error
            }
        })
    } as unknown as DbExecutor
    installPlayCanvasTransactionOutcomeTestSupport(exec)
    installPlayCanvasTransactionOutcomeTestSupport(exec)

    let failNextCommit = false
    const failNextTransactionCommit = () => {
        failNextCommit = true
    }
    const setCanonicalScenePayload = (payload: unknown) => {
        const content = Buffer.from(JSON.stringify(payload))
        files.set(SCENE_PATH, content)
        state.scene.payloadFile = {
            ...state.scene.payloadFile!,
            hash: checksum(content),
            size: content.byteLength
        }
    }

    const schemaService = { ensureSchema: jest.fn(async () => TEST_SCHEMA) }
    const service = new PlayCanvasProjectsService(exec, schemaService as never, fileService as never)
    const snapshotService = new PlayCanvasProjectSnapshotService(exec, schemaService as never, fileService as never)
    return { service, snapshotService, state, artifacts, files, fileService, exec, failNextTransactionCommit, setCanonicalScenePayload }
}

describe('PlayCanvas sourcefile to script asset linkage', () => {
    beforeEach(() => {
        jest.spyOn(PlayCanvasEditorBridgeSessionService.prototype, 'claimReplay').mockResolvedValue(true)
        jest.spyOn(PlayCanvasEditorBridgeSessionService.prototype, 'completeReplay').mockResolvedValue(true)
        jest.spyOn(PlayCanvasEditorBridgeSessionService.prototype, 'releaseReplay').mockResolvedValue(true)
        jest.spyOn(PlayCanvasEditorBridgeSessionService.prototype, 'hasActiveReplayClaims').mockResolvedValue(false)
    })

    afterEach(() => {
        jest.restoreAllMocks()
    })

    it('reparses and recompiles an edited script-bearing sourcefile through export and publish', async () => {
        const { service, snapshotService, state, artifacts, files } = createHarness()
        const content = scriptSource(5)
        const nextChecksum = checksum(content)

        await service.writeEditorCompatibilitySourceFile(
            'metahub-1',
            PROJECT_ID,
            STABLE_SOURCEFILE_ID,
            {
                requestId: '019e8afa-0000-7000-8000-000000000101',
                path: SOURCE_PATH,
                content,
                expectedCurrentChecksum: state.sourceFile.file.hash
            },
            'user-1'
        )

        expect(files.get(SOURCE_PATH)?.toString('utf8')).toBe(content)
        expect(files.get(ASSET_PATH)?.toString('utf8')).toBe(content)
        expect(state.sourceFile.parsedAttributes).toMatchObject({
            pilot: { attributes: { speed: { default: [5, 0, 0] } } }
        })
        expect(state.asset.file?.hash).toBe(nextChecksum)
        expect(state.script.parsedAttributes).toMatchObject({ speed: { default: [5, 0, 0] } })
        expect(state.script.parseStatus).toBe('ready')
        expect(artifacts.every((artifact) => artifact.parseStatus === 'missing')).toBe(true)
        expect(state.publicationPublished).toBe(false)

        const exported = await snapshotService.exportSnapshot('metahub-1', { projectIds: [PROJECT_ID] })
        expect(exported?.sourceFiles?.[0]).toMatchObject({
            stableSourceFileId: STABLE_SOURCEFILE_ID,
            checksum: nextChecksum,
            parsedAttributes: { pilot: { attributes: { speed: { default: [5, 0, 0] } } } }
        })
        expect(exported?.scriptAssets[0]).toMatchObject({
            id: SCRIPT_ASSET_ID,
            parsedAttributes: { speed: { default: [5, 0, 0] } }
        })
        expect(exported?.generatedArtifacts.every((artifact) => artifact.parseStatus === 'missing')).toBe(true)

        const manifests = await service.publishProjectState('metahub-1', PROJECT_ID, 'user-1')
        const readyArtifact = artifacts.find((artifact) => artifact.parseStatus === 'ready')
        expect(readyArtifact?.sourceChecksum).toBe(nextChecksum)
        expect(manifests[0].scripts[0]).toMatchObject({
            id: SCRIPT_ASSET_ID,
            scriptName: 'pilot',
            artifactHash: readyArtifact?.outputFile.hash,
            attributes: { speed: { default: [5, 0, 0] } }
        })
        expect(state.publicationPublished).toBe(true)
        expect(state.publishedManifest?.checksum).toBe(manifests[0].checksum)
    })

    it('fails closed before writing when a linked script asset mirror checksum has drifted', async () => {
        const { service, state, artifacts, files, fileService } = createHarness()
        const originalSource = files.get(SOURCE_PATH)
        const originalVersion = state.sourceFile.version
        files.set(ASSET_PATH, Buffer.from('externally changed mirror'))

        await expect(
            service.writeEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000104',
                    path: SOURCE_PATH,
                    content: scriptSource(7),
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toMatchObject({
            details: expect.objectContaining({ messageCode: 'playcanvas.publish.scriptSourceChecksumMismatch' })
        })

        expect(files.get(SOURCE_PATH)).toEqual(originalSource)
        expect(state.sourceFile.version).toBe(originalVersion)
        expect(state.asset.file?.hash).toBe(checksum(scriptSource(1)))
        expect(artifacts[0].parseStatus).toBe('ready')
        expect(state.publicationPublished).toBe(true)
        expect(fileService.write).not.toHaveBeenCalled()
    })

    it('compensates a sourcefile write that replaces bytes and then fails verification', async () => {
        const { service, state, files, fileService } = createHarness()
        const originalSource = Buffer.from(files.get(SOURCE_PATH)!)
        const originalAsset = Buffer.from(files.get(ASSET_PATH)!)
        const writeFile = fileService.write.getMockImplementation()
        if (!writeFile) throw new Error('Expected file write mock implementation')
        let writeCount = 0
        fileService.write.mockImplementation(async (scope, sourcePath, content, options) => {
            writeCount += 1
            if (writeCount === 1) {
                await writeFile(scope, sourcePath, content, options)
                throw new Error('sourcefile write verification failed after replacement')
            }
            return writeFile(scope, sourcePath, content, options)
        })

        await expect(
            service.writeEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000114',
                    path: SOURCE_PATH,
                    content: scriptSource(6),
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toThrow('sourcefile write verification failed after replacement')

        expect(files.get(SOURCE_PATH)).toEqual(originalSource)
        expect(files.get(ASSET_PATH)).toEqual(originalAsset)
        expect(state.sourceFile.version).toBe(1)
        expect(state.asset.file?.hash).toBe(checksum(scriptSource(1)))
    })

    it('compensates an earlier linked asset write when the second source asset write fails', async () => {
        const { service, state, files, fileService } = createHarness({ secondaryLinkedAsset: true })
        const originalSource = Buffer.from(files.get(SOURCE_PATH)!)
        const originalPrimaryAsset = Buffer.from(files.get(ASSET_PATH)!)
        const originalSecondaryAsset = Buffer.from(files.get(SECOND_ASSET_PATH)!)
        const writeFile = fileService.write.getMockImplementation()
        if (!writeFile) throw new Error('Expected file write mock implementation')
        let writeCount = 0
        fileService.write.mockImplementation(async (scope, sourcePath, content, options) => {
            writeCount += 1
            if (writeCount === 3) {
                await writeFile(scope, sourcePath, content, options)
                throw new Error('second source asset write failed after replacement')
            }
            return writeFile(scope, sourcePath, content, options)
        })

        await expect(
            service.writeEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000110',
                    path: SOURCE_PATH,
                    content: scriptSource(8),
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toThrow('second source asset write failed after replacement')

        expect(files.get(SOURCE_PATH)).toEqual(originalSource)
        expect(files.get(ASSET_PATH)).toEqual(originalPrimaryAsset)
        expect(files.get(SECOND_ASSET_PATH)).toEqual(originalSecondaryAsset)
        expect(state.sourceFile.version).toBe(1)
        expect(state.asset.file?.hash).toBe(checksum(scriptSource(1)))
    })

    it('compensates source and linked asset bytes when the enclosing transaction commit fails', async () => {
        const { service, state, files, failNextTransactionCommit } = createHarness()
        const originalSource = Buffer.from(files.get(SOURCE_PATH)!)
        const originalAsset = Buffer.from(files.get(ASSET_PATH)!)
        failNextTransactionCommit()

        await expect(
            service.writeEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000111',
                    path: SOURCE_PATH,
                    content: scriptSource(9),
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toThrow('database commit failed')

        expect(files.get(SOURCE_PATH)).toEqual(originalSource)
        expect(files.get(ASSET_PATH)).toEqual(originalAsset)
        expect(state.sourceFile.version).toBe(1)
        expect(state.asset.file?.hash).toBe(checksum(scriptSource(1)))
    })

    it('removes the old sourcefile path after the renamed write commits', async () => {
        const { service, snapshotService, state, artifacts, files } = createHarness()
        const renamedPath = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/sourcefiles/${STABLE_SOURCEFILE_ID}.js`
        const content = scriptSource(3)

        await service.writeEditorCompatibilitySourceFile(
            'metahub-1',
            PROJECT_ID,
            `${STABLE_SOURCEFILE_ID}.mjs`,
            {
                requestId: '019e8afa-0000-7000-8000-000000000102',
                path: `scripts/${STABLE_SOURCEFILE_ID}.js`,
                content,
                expectedCurrentChecksum: state.sourceFile.file.hash
            },
            'user-1'
        )

        expect(files.has(SOURCE_PATH)).toBe(false)
        expect(files.get(renamedPath)?.toString('utf8')).toBe(content)
        expect(state.sourceFile).toMatchObject({
            stableSourceFileId: STABLE_SOURCEFILE_ID,
            name: `${STABLE_SOURCEFILE_ID}.js`,
            file: { path: renamedPath }
        })
        expect(state.asset.metadata[PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY]).toBe(STABLE_SOURCEFILE_ID)
        expect(state.script.id).toBe(SCRIPT_ASSET_ID)
        expect(state.binding.scriptAssetId).toBe(SCRIPT_ASSET_ID)
        expect(artifacts.every((artifact) => artifact.parseStatus === 'missing')).toBe(true)

        const exported = await snapshotService.exportSnapshot('metahub-1', { projectIds: [PROJECT_ID] })
        expect(exported?.sourceFiles?.[0].file.path).toBe(renamedPath)
        expect(exported?.assets[0].metadata[PLAYCANVAS_SCRIPT_SOURCEFILE_METADATA_KEY]).toBe(STABLE_SOURCEFILE_ID)
        expect(exported?.scriptAssets[0].id).toBe(SCRIPT_ASSET_ID)
        expect(exported?.sceneScriptBindings[0].scriptAssetId).toBe(SCRIPT_ASSET_ID)

        const manifests = await service.publishProjectState('metahub-1', PROJECT_ID, 'user-1')
        expect(manifests[0].scripts[0]).toMatchObject({ id: SCRIPT_ASSET_ID, scriptName: 'pilot' })
        expect(state.publishedManifest?.scripts[0].id).toBe(SCRIPT_ASSET_ID)
    })

    it('deletes source, linked script and generated bytes after invalidating their metadata', async () => {
        const { service, snapshotService, state, artifacts, files, setCanonicalScenePayload } = createHarness()
        setCanonicalScenePayload({ schemaVersion: '1', entities: [{ id: 'ship-1', components: {} }] })

        await service.deleteEditorCompatibilitySourceFile(
            'metahub-1',
            PROJECT_ID,
            STABLE_SOURCEFILE_ID,
            {
                requestId: '019e8afa-0000-7000-8000-000000000103',
                expectedCurrentChecksum: state.sourceFile.file.hash
            },
            'user-1'
        )

        expect(files.has(SOURCE_PATH)).toBe(false)
        expect(files.has(ASSET_PATH)).toBe(false)
        expect(files.has(ARTIFACT_PATH)).toBe(false)
        expect(state.sourceFileDeleted).toBe(true)
        expect(state.assetDeleted).toBe(true)
        expect(state.scriptDeleted).toBe(true)
        expect(state.bindingDeleted).toBe(true)
        expect(artifacts).toEqual([])
        expect(state.publicationPublished).toBe(false)

        const exported = await snapshotService.exportSnapshot('metahub-1', { projectIds: [PROJECT_ID] })
        expect(exported?.sourceFiles ?? []).toEqual([])
        expect(exported?.assets).toEqual([])
        expect(exported?.scriptAssets).toEqual([])
        expect(exported?.sceneScriptBindings).toEqual([])
        expect(exported?.generatedArtifacts).toEqual([])

        const manifests = await service.publishProjectState('metahub-1', PROJECT_ID, 'user-1')
        expect(manifests[0].scripts).toEqual([])
        expect(state.publishedManifest?.scripts ?? []).toEqual([])
    })

    it('keeps source, linked script and generated bytes when delete metadata fails', async () => {
        const { service, state, files, exec, setCanonicalScenePayload, fileService } = createHarness()
        setCanonicalScenePayload({ schemaVersion: '1', entities: [{ id: 'ship-1', components: {} }] })
        const originalQuery = jest.mocked(exec.query).getMockImplementation()
        jest.mocked(exec.query).mockImplementation(async (sql: string, params?: unknown[]) => {
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_assets') && sql.includes('_upl_deleted = true')) {
                throw new Error('linked asset metadata update failed')
            }
            return originalQuery?.(sql, params)
        })

        await expect(
            service.deleteEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000105',
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toThrow('linked asset metadata update failed')

        expect(files.has(SOURCE_PATH)).toBe(true)
        expect(files.has(ASSET_PATH)).toBe(true)
        expect(files.has(ARTIFACT_PATH)).toBe(true)
        expect(fileService.deleteIfCurrentChecksum).not.toHaveBeenCalled()
    })

    it('fails closed with canonical scene dependency context before deleting a referenced script asset', async () => {
        const { service, state, files, fileService } = createHarness()

        await expect(
            service.deleteEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000112',
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.scriptAssets.sceneDependencyExists',
                dependencies: [
                    expect.objectContaining({
                        sceneId: SCENE_ID,
                        sceneEntityStableId: 'ship-1',
                        scriptName: 'pilot',
                        scriptAssetIds: [SCRIPT_ASSET_ID]
                    })
                ]
            })
        })

        expect(state.sourceFileDeleted).toBe(false)
        expect(state.assetDeleted).toBe(false)
        expect(files.has(SOURCE_PATH)).toBe(true)
        expect(files.has(ASSET_PATH)).toBe(true)
        expect(files.has(ARTIFACT_PATH)).toBe(true)
        expect(fileService.deleteIfCurrentChecksum).not.toHaveBeenCalled()
    })

    it('keeps all source-linked bytes when the outer delete transaction commit fails', async () => {
        const { service, state, files, fileService, setCanonicalScenePayload, failNextTransactionCommit } = createHarness()
        setCanonicalScenePayload({ schemaVersion: '1', entities: [{ id: 'ship-1', components: {} }] })
        failNextTransactionCommit()

        await expect(
            service.deleteEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                STABLE_SOURCEFILE_ID,
                {
                    requestId: '019e8afa-0000-7000-8000-000000000113',
                    expectedCurrentChecksum: state.sourceFile.file.hash
                },
                'user-1'
            )
        ).rejects.toThrow('database commit failed')

        expect(state.sourceFileDeleted).toBe(false)
        expect(state.assetDeleted).toBe(false)
        expect(state.scriptDeleted).toBe(false)
        expect(files.has(SOURCE_PATH)).toBe(true)
        expect(files.has(ASSET_PATH)).toBe(true)
        expect(files.has(ARTIFACT_PATH)).toBe(true)
        expect(fileService.deleteIfCurrentChecksum).not.toHaveBeenCalled()
    })
})
