import type { PlayCanvasAsset } from '@universo-react/types'
import { PLAYCANVAS_PROJECT_FILE_ROOT } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'

import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'
import { MetahubConflictError } from '../../domains/shared/domainErrors'
import { installPlayCanvasTransactionOutcomeTestSupport } from './playCanvasTransactionOutcomeTestSupport'

const PROJECT_ID = '019e8afa-0000-7000-8000-000000000001'
const SCENE_ID = '019e8afa-0000-7000-8000-000000000002'
const ASSET_ID = '019e8afa-0000-7000-8000-000000000003'
const SCRIPT_ASSET_ID = '019e8afa-0000-7000-8000-000000000005'
const ARTIFACT_ID = '019e8afa-0000-7000-8000-000000000006'
const DOCUMENT_ID = 700001
const ASSET_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/assets/pilot.mjs`
const ARTIFACT_PATH = `${PLAYCANVAS_PROJECT_FILE_ROOT}/${PROJECT_ID}/generated/${ARTIFACT_ID}.mjs`

const createHarness = (deleteAssetRows: boolean, scenePayload: Record<string, unknown> | null = null) => {
    const asset: PlayCanvasAsset & { version: number } = {
        id: ASSET_ID,
        projectId: PROJECT_ID,
        stableAssetId: 'pilot-stable-id',
        type: 'script',
        name: 'pilot.mjs',
        virtualPath: ['pilot.mjs'],
        file: {
            provider: 'local',
            root: PLAYCANVAS_PROJECT_FILE_ROOT,
            path: ASSET_PATH,
            hash: 'a'.repeat(64),
            size: 20,
            mime: 'text/javascript',
            status: 'ready'
        },
        metadata: { editorDocumentId: DOCUMENT_ID },
        publish: true,
        version: 1
    }
    const query = jest.fn(async (sql: string) => {
        if (sql.includes('pg_advisory_xact_lock')) return []
        if (sql.includes('COALESCE(s.status') && sql.includes('UNION ALL')) return []
        if (sql.includes("metadata->>'editorDocumentId'")) return [{ documentId: DOCUMENT_ID }]
        if (sql.includes('SELECT') && sql.includes('_mhb_playcanvas_projects')) return [{ id: PROJECT_ID, version: 1 }]
        if (sql.includes('SELECT ga.id') && sql.includes('AS "outputFile"')) {
            return [
                {
                    id: ARTIFACT_ID,
                    scriptAssetId: SCRIPT_ASSET_ID,
                    outputFile: {
                        provider: 'local',
                        root: PLAYCANVAS_PROJECT_FILE_ROOT,
                        path: ARTIFACT_PATH,
                        hash: 'b'.repeat(64),
                        size: 20,
                        mime: 'text/javascript',
                        status: 'ready'
                    }
                }
            ]
        }
        if (sql.includes('AS "assetFilePath"') && sql.includes('_mhb_playcanvas_script_assets')) {
            return [{ id: SCRIPT_ASSET_ID, assetId: ASSET_ID, scriptName: 'pilot', version: 1 }]
        }
        if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_scenes')) {
            return scenePayload ? [{ id: SCENE_ID, projectId: PROJECT_ID, payload: scenePayload, payloadFile: null }] : []
        }
        if (sql.includes('SELECT sa.id') && sql.includes('_mhb_playcanvas_script_assets')) return [{ id: SCRIPT_ASSET_ID }]
        if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_assets')) {
            return deleteAssetRows ? [{ id: ASSET_ID, file_ref: asset.file }] : []
        }
        if (sql.includes('UPDATE')) return []
        throw new Error(`Unexpected SQL: ${sql}`)
    })
    const stagedFiles = new Map<string, Buffer>()
    let failNextCommit = false
    const exec = {
        query,
        transaction: jest.fn(async (callback: (tx: DbExecutor) => Promise<unknown>) => {
            const result = await callback(exec as unknown as DbExecutor)
            if (failNextCommit) {
                failNextCommit = false
                throw new Error('database commit failed')
            }
            return result
        })
    } as unknown as DbExecutor
    const files = new Map<string, Buffer>([
        [ASSET_PATH, Buffer.from('source script')],
        [ARTIFACT_PATH, Buffer.from('generated script')]
    ])
    const fileService = {
        read: jest.fn(async (_scope: unknown, sourcePath: string) => {
            const content = files.get(sourcePath)
            if (!content) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
            return { content, checksum: sourcePath === ASSET_PATH ? 'a'.repeat(64) : 'b'.repeat(64), sourcePath, size: content.length }
        }),
        deleteIfCurrentChecksum: jest.fn(async (_scope: unknown, sourcePath: string) => {
            files.delete(sourcePath)
            return true
        }),
        stageDeleteIfCurrentChecksum: jest.fn(async (_scope: unknown, sourcePath: string, expectedChecksum: string) => {
            if (!files.has(sourcePath)) return null
            const checksum = sourcePath === ASSET_PATH ? 'a'.repeat(64) : 'b'.repeat(64)
            if (checksum !== expectedChecksum) return null
            const receipt = { sourcePath, stagedPath: `.test-trash/${sourcePath}`, checksum }
            stagedFiles.set(receipt.stagedPath, files.get(sourcePath)!)
            files.delete(sourcePath)
            return receipt
        }),
        restoreStagedDelete: jest.fn(async (receipt: { sourcePath: string; stagedPath: string }) => {
            const content = stagedFiles.get(receipt.stagedPath)
            if (content && !files.has(receipt.sourcePath)) files.set(receipt.sourcePath, content)
            stagedFiles.delete(receipt.stagedPath)
        }),
        finalizeStagedDelete: jest.fn(async (receipt: { stagedPath: string }) => {
            stagedFiles.delete(receipt.stagedPath)
        }),
        write: jest.fn(async (_scope: unknown, sourcePath: string, content: Buffer) => {
            files.set(sourcePath, content)
            return { sourcePath, checksum: sourcePath === ASSET_PATH ? 'a'.repeat(64) : 'b'.repeat(64), size: content.length }
        })
    }
    const service = new PlayCanvasProjectsService(
        exec,
        { ensureSchema: jest.fn(async () => 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1') } as never,
        fileService as never
    )
    installPlayCanvasTransactionOutcomeTestSupport(exec)
    const privateService = service as unknown as { loadEditorCompatibilityAssetEntries: jest.Mock }
    privateService.loadEditorCompatibilityAssetEntries = jest.fn().mockResolvedValue([{ asset, documentId: DOCUMENT_ID }])
    return { service, files, fileService, query, stagedFiles, failNextCommit: () => (failNextCommit = true) }
}

describe('PlayCanvas asset delete lifecycle', () => {
    it('finalizes script and generated file deletion only after the database commit', async () => {
        const { service, files, fileService, query, stagedFiles } = createHarness(true)

        await expect(service.deleteEditorCompatibilityAssets('metahub-1', PROJECT_ID, [DOCUMENT_ID], 'user-1')).resolves.toEqual({
            deletedDocumentIds: [DOCUMENT_ID]
        })

        expect(files.has(ASSET_PATH)).toBe(false)
        expect(files.has(ARTIFACT_PATH)).toBe(false)
        expect(stagedFiles.size).toBe(0)
        expect(fileService.deleteIfCurrentChecksum).not.toHaveBeenCalled()
        const sql = query.mock.calls.map(([statement]) => String(statement))
        expect(sql.some((statement) => statement.includes('_mhb_playcanvas_scene_script_bindings') && statement.includes('UPDATE'))).toBe(
            true
        )
        expect(sql.some((statement) => statement.includes('_mhb_playcanvas_generated_artifacts') && statement.includes('UPDATE'))).toBe(
            true
        )
        expect(sql.some((statement) => statement.includes('_mhb_playcanvas_script_assets') && statement.includes('UPDATE'))).toBe(true)
    })

    it('restores script and generated bytes when the outer transaction commit fails', async () => {
        const { service, files, failNextCommit, stagedFiles } = createHarness(true)
        failNextCommit()

        await expect(service.deleteEditorCompatibilityAssets('metahub-1', PROJECT_ID, [DOCUMENT_ID], 'user-1')).rejects.toThrow(
            'database commit failed'
        )

        expect(files.get(ASSET_PATH)).toEqual(Buffer.from('source script'))
        expect(files.get(ARTIFACT_PATH)).toEqual(Buffer.from('generated script'))
        expect(stagedFiles.size).toBe(0)
    })

    it('keeps source and generated bytes when the asset row delete confirms zero rows', async () => {
        const { service, files, fileService } = createHarness(false)

        await expect(service.deleteEditorCompatibilityAssets('metahub-1', PROJECT_ID, [DOCUMENT_ID], 'user-1')).rejects.toBeInstanceOf(
            MetahubConflictError
        )

        expect(files.has(ASSET_PATH)).toBe(true)
        expect(files.has(ARTIFACT_PATH)).toBe(true)
        expect(fileService.deleteIfCurrentChecksum).not.toHaveBeenCalled()
        expect(fileService.write).not.toHaveBeenCalled()
    })

    it('fails closed when canonical scene JSON still references the script asset', async () => {
        const { service, files, fileService } = createHarness(true, {
            schemaVersion: '1',
            entities: [
                {
                    id: 'ship-1',
                    components: { script: { scripts: { pilot: { enabled: true, attributes: {} } }, order: ['pilot'] } }
                }
            ]
        })

        await expect(service.deleteEditorCompatibilityAssets('metahub-1', PROJECT_ID, [DOCUMENT_ID], 'user-1')).rejects.toMatchObject({
            details: expect.objectContaining({
                messageCode: 'playcanvas.scriptAssets.sceneDependencyExists',
                dependencies: [expect.objectContaining({ sceneId: SCENE_ID, sceneEntityStableId: 'ship-1', scriptName: 'pilot' })]
            })
        })

        expect(files.has(ASSET_PATH)).toBe(true)
        expect(files.has(ARTIFACT_PATH)).toBe(true)
        expect(fileService.deleteIfCurrentChecksum).not.toHaveBeenCalled()
    })
})
