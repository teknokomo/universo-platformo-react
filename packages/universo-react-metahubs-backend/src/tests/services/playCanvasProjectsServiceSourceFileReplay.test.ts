import { createHash } from 'node:crypto'
import type { DbExecutor } from '@universo-react/utils'
import { createLocalizedContent } from '@universo-react/utils'
import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'
import {
    installPlayCanvasFileServiceOutcomeTestSupport,
    installPlayCanvasTransactionOutcomeTestSupport
} from './playCanvasTransactionOutcomeTestSupport'

jest.mock('../../domains/playcanvas-projects/services/playCanvasProjectsStore', () => ({
    ...jest.requireActual('../../domains/playcanvas-projects/services/playCanvasProjectsStore'),
    listPlayCanvasScriptAssetsBySourceFileId: jest.fn(async () => [])
}))

const TEST_SCHEMA = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'
const PROJECT_ID = '019e8afa-0000-7000-8000-000000000001'
const SCENE_ID = '019e8afa-0000-7000-8000-000000000002'

const makeSchemaService = () => ({
    ensureSchema: jest.fn(async () => TEST_SCHEMA)
})

describe('PlayCanvas sourcefile replay identity', () => {
    it('shares request replay across normalized aliases and rejects a changed checksum fingerprint', async () => {
        const sourceFileId = 'pilot'
        const aliasedSourceFileId = `${sourceFileId}.mjs`
        const sourcePath = `playcanvas-projects/${PROJECT_ID}/sourcefiles/${sourceFileId}.mjs`
        const content = 'export default class Pilot {}'
        const checksum = createHash('sha256').update(content).digest('hex')
        const size = Buffer.byteLength(content)
        const requestId = '019e8afa-0000-7000-8000-000000000204'
        const replayRows = new Map<string, Record<string, unknown>>()
        const exec = {
            query: jest.fn(async (sql: string, params?: unknown[]) => {
                if (sql.includes('SELECT') && sql.includes('_mhb_playcanvas_projects')) {
                    return [
                        {
                            id: PROJECT_ID,
                            codename: createLocalizedContent('en', 'playcanvas_project'),
                            displayName: createLocalizedContent('en', 'PlayCanvas Project'),
                            description: null,
                            packageName: '@universo-react/playcanvas-editor-frontend',
                            packageVersion: '0.1.0',
                            compatibilityStatus: 'compatible',
                            compatibilityNotes: {},
                            schemaVersion: '1',
                            settings: {},
                            defaultSceneId: SCENE_ID,
                            publicationConfig: {},
                            version: 1
                        }
                    ]
                }
                if (sql.includes('_app_settings')) {
                    if (sql.includes('DELETE')) return []
                    const key = String(params?.[1])
                    if (sql.includes('ON CONFLICT (key) DO NOTHING')) {
                        if (replayRows.has(key)) return []
                        const value = JSON.parse(String(params?.[2])) as Record<string, unknown>
                        replayRows.set(key, value)
                        return [{ id: params?.[0] }]
                    }
                    if (sql.includes('SELECT value')) {
                        const value = replayRows.get(String(params?.[0]))
                        if (!value) return []
                        const matches =
                            value.sessionId === params?.[1] &&
                            value.requestId === params?.[2] &&
                            value.commandType === params?.[3] &&
                            value.fingerprint === params?.[4] &&
                            value.metahubId === params?.[6] &&
                            value.projectId === params?.[7]
                        return matches ? [{ value }] : []
                    }
                    if (sql.includes('ON CONFLICT (key) DO UPDATE')) {
                        const value = replayRows.get(key)
                        if (!value || value.fingerprint !== params?.[6] || value.sessionId !== params?.[3]) return []
                        replayRows.set(key, { ...value, status: 'completed', response: JSON.parse(String(params?.[10])) })
                        return [{ id: params?.[0] }]
                    }
                    throw new Error(`Unexpected replay SQL: ${sql}`)
                }
                if (sql.includes('SELECT') && sql.includes('_mhb_playcanvas_sourcefiles') && sql.includes('stable_sourcefile_id = $2')) {
                    return []
                }
                if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_sourcefiles')) {
                    return [
                        {
                            id: params?.[0],
                            projectId: PROJECT_ID,
                            stableSourceFileId: params?.[2],
                            name: params?.[3],
                            virtualPath: JSON.parse(String(params?.[4])),
                            file: JSON.parse(String(params?.[5])),
                            scriptKind: params?.[10],
                            checksum: params?.[7],
                            parsedAttributes: JSON.parse(String(params?.[11])),
                            parseStatus: params?.[12],
                            parseDiagnostics: JSON.parse(String(params?.[13])),
                            publish: params?.[14],
                            version: params?.[17] === null ? 1 : 2
                        }
                    ]
                }
                throw new Error(`Unexpected SQL: ${sql}`)
            })
        } as unknown as DbExecutor
        const fileService = {
            buildDefaultSourceFilePath: jest.fn(() => sourcePath),
            stat: jest.fn(async () => ({ exists: false, checksum: null, size: null })),
            write: jest.fn(async () => ({ sourcePath, checksum, size, mime: 'text/javascript' })),
            deleteIfCurrentChecksum: jest.fn(async () => true)
        }
        installPlayCanvasTransactionOutcomeTestSupport(exec)
        installPlayCanvasFileServiceOutcomeTestSupport(fileService)
        const service = new PlayCanvasProjectsService(exec, makeSchemaService() as never, fileService as never)
        const input = {
            requestId,
            path: 'scripts/pilot.mjs',
            content,
            expectedCurrentChecksum: null
        }

        await expect(
            service.writeEditorCompatibilitySourceFile('metahub-1', PROJECT_ID, sourceFileId, input, 'user-1')
        ).resolves.toMatchObject({
            id: sourceFileId,
            path: sourcePath,
            hash: checksum,
            size
        })
        await expect(
            service.writeEditorCompatibilitySourceFile('metahub-1', PROJECT_ID, aliasedSourceFileId, input, 'user-1')
        ).resolves.toMatchObject({ id: sourceFileId, path: sourcePath, hash: checksum })
        await expect(
            service.writeEditorCompatibilitySourceFile(
                'metahub-1',
                PROJECT_ID,
                aliasedSourceFileId,
                {
                    ...input,
                    expectedCurrentChecksum: 'a'.repeat(64)
                },
                'user-1'
            )
        ).rejects.toMatchObject({ details: expect.objectContaining({ messageCode: 'playcanvas.editorCompatibility.replayRejected' }) })

        expect(fileService.write).toHaveBeenCalledTimes(1)
        expect(replayRows.size).toBe(1)
    })
})
