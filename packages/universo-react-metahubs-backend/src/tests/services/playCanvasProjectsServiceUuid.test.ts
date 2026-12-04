import type { DbExecutor } from '@universo-react/utils'
import { PlayCanvasProjectsService } from '../../domains/playcanvas-projects/services/PlayCanvasProjectsService'

const PROJECT_ID = '019e8afa-0000-7000-8000-000000000001'
const LEGACY_SCENE_ID = '550e8400-e29b-41d4-a716-446655440000'
const TEST_SCHEMA = 'mhb_a1b2c3d4e5f67890abcdef1234567890_b1'

describe('PlayCanvas scene UUID policy', () => {
    it('rejects a UUID v4 when creating a scene through either save path before writes', async () => {
        const query = jest.fn(async () => [])
        const executor = { query } as unknown as DbExecutor
        const service = new PlayCanvasProjectsService(executor, { ensureSchema: jest.fn() } as never)
        const internals = service as unknown as {
            resolveSchemaName: jest.Mock
            requireProject: jest.Mock
            writeSceneUnlocked: (...args: unknown[]) => Promise<unknown>
        }
        jest.spyOn(internals, 'resolveSchemaName').mockResolvedValue(TEST_SCHEMA)
        jest.spyOn(internals, 'requireProject').mockResolvedValue(undefined)

        await expect(
            service.saveEditorScene(
                'metahub-1',
                PROJECT_ID,
                LEGACY_SCENE_ID,
                { payload: { schemaVersion: '1', entities: [] } as never },
                'user-1',
                executor
            )
        ).rejects.toThrow('New PlayCanvas scene IDs must use UUID v7')

        await expect(
            internals.writeSceneUnlocked(
                'metahub-1',
                PROJECT_ID,
                {
                    id: LEGACY_SCENE_ID,
                    codename: { _primary: 'en', locales: { en: { content: 'legacy-scene' } } },
                    displayName: { _primary: 'en', locales: { en: { content: 'Legacy scene' } } },
                    payloadSchemaVersion: '1',
                    payload: null,
                    payloadFile: null,
                    checksum: null,
                    sortOrder: 0,
                    publish: true
                },
                'user-1',
                executor
            )
        ).rejects.toThrow('New PlayCanvas scene IDs must use UUID v7')

        expect(query).toHaveBeenCalledTimes(2)
        expect(query.mock.calls.every(([sql]) => String(sql).startsWith('SELECT'))).toBe(true)
    })

    it('rejects UUID v4 identifiers for every PlayCanvas metadata upsert before database access', async () => {
        const query = jest.fn(async () => [])
        const executor = { query } as unknown as DbExecutor
        const service = new PlayCanvasProjectsService(executor, { ensureSchema: jest.fn() } as never)
        const legacyId = '550e8400-e29b-41d4-a716-446655440000'

        await expect(service.writeAssetMetadata('metahub-1', PROJECT_ID, { id: legacyId } as never, 'user-1')).rejects.toThrow(
            'PlayCanvas asset IDs must use UUID v7'
        )
        await expect(service.resolveScriptAsset('metahub-1', PROJECT_ID, { id: legacyId } as never, 'user-1')).rejects.toThrow(
            'PlayCanvas script asset IDs must use UUID v7'
        )
        await expect(service.writeSceneScriptBinding('metahub-1', PROJECT_ID, { id: legacyId } as never, 'user-1')).rejects.toThrow(
            'PlayCanvas script binding IDs must use UUID v7'
        )
        await expect(service.upsertGeneratedArtifact('metahub-1', PROJECT_ID, { id: legacyId } as never, 'user-1')).rejects.toThrow(
            'PlayCanvas generated artifact IDs must use UUID v7'
        )

        expect(query).not.toHaveBeenCalled()
    })
})
