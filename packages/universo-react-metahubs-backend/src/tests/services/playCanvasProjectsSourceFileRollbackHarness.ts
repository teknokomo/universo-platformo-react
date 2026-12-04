import type { PlayCanvasSourceFile } from '@universo-react/types'
import { createLocalizedContent, type DbExecutor } from '@universo-react/utils'

import { PlayCanvasProjectFileService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectFileService'
import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'
import { installPlayCanvasTransactionOutcomeTestSupport } from './playCanvasTransactionOutcomeTestSupport'

const TEST_SCHEMA = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'
const PROJECT_ID = '019e8afa-0000-7000-8000-000000000001'
const SCENE_ID = '019e8afa-0000-7000-8000-000000000002'

type DurableSourceFileRow = PlayCanvasSourceFile & {
    version: number
    isDeleted?: boolean
    isMetahubDeleted?: boolean
}

export const createSourceFileRollbackHarness = (root: string) => {
    const fileService = new PlayCanvasProjectFileService(root)
    const scope = { metahubId: 'metahub-1', branchSlug: TEST_SCHEMA }
    let sourceFile: DurableSourceFileRow | null = null
    let failReadyMetadataWrite = false
    const project = {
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
    const exec = {
        query: jest.fn(async (sql: string, params?: unknown[]) => {
            if (sql.includes('pg_advisory_xact_lock')) return []
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_projects')) {
                return [project]
            }
            if (sql.trimStart().startsWith('SELECT') && sql.includes('_mhb_playcanvas_sourcefiles')) {
                return sourceFile && !sourceFile.isDeleted && !sourceFile.isMetahubDeleted ? [sourceFile] : []
            }
            if (sql.includes('INSERT INTO') && sql.includes('_mhb_playcanvas_sourcefiles')) {
                const expectedVersion = params?.[17] as number | null
                if (expectedVersion !== null && (!sourceFile || sourceFile.version !== expectedVersion)) return []
                if (params?.[12] === 'ready' && failReadyMetadataWrite) {
                    failReadyMetadataWrite = false
                    return []
                }
                const file = JSON.parse(String(params?.[5])) as PlayCanvasSourceFile['file']
                sourceFile = {
                    id: String(params?.[0]),
                    projectId: PROJECT_ID,
                    stableSourceFileId: String(params?.[2]),
                    name: String(params?.[3]),
                    virtualPath: JSON.parse(String(params?.[4])) as string[],
                    file: {
                        ...file,
                        path: String(params?.[6]),
                        hash: (params?.[7] as string | null) ?? null,
                        mime: (params?.[8] as string | null) ?? null,
                        size: (params?.[9] as number | null) ?? null,
                        status: String(params?.[15])
                    },
                    scriptKind: String(params?.[10]) as PlayCanvasSourceFile['scriptKind'],
                    checksum: (params?.[7] as string | null) ?? null,
                    parsedAttributes: JSON.parse(String(params?.[11])) as Record<string, unknown>,
                    parseStatus: String(params?.[12]) as PlayCanvasSourceFile['parseStatus'],
                    parseDiagnostics: JSON.parse(String(params?.[13])) as Record<string, unknown> | null,
                    publish: Boolean(params?.[14]),
                    version: sourceFile ? sourceFile.version + 1 : 1
                }
                return [sourceFile]
            }
            if (sql.includes('UPDATE') && sql.includes('_mhb_playcanvas_sourcefiles')) {
                if (!sourceFile || params?.[3] !== sourceFile.version) return []
                sourceFile = {
                    ...sourceFile,
                    isDeleted: true,
                    isMetahubDeleted: true,
                    version: sourceFile.version + 1
                }
                return [{ id: sourceFile.id }]
            }
            throw new Error(`Unexpected SQL: ${sql}`)
        }),
        // Keep the real SQL store functions in the path while modelling the
        // transaction boundary that production executors provide.
        transaction: async (callback: (tx: DbExecutor) => Promise<unknown>) => {
            const snapshot = sourceFile
            try {
                return await callback(exec as unknown as DbExecutor)
            } catch (error) {
                sourceFile = snapshot
                throw error
            }
        }
    } as unknown as DbExecutor
    installPlayCanvasTransactionOutcomeTestSupport(exec)
    const service = new PlayCanvasProjectsService(exec, { ensureSchema: jest.fn(async () => TEST_SCHEMA) } as never, fileService)
    return {
        service,
        fileService,
        scope,
        exec,
        getSourceFile: () => sourceFile,
        failNextReadyMetadataWrite: () => {
            failReadyMetadataWrite = true
        }
    }
}
