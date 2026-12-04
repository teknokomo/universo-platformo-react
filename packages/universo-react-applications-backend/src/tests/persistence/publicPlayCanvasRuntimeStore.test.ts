import { qSchemaTable } from '@universo-react/database'
import { listPublicPlayCanvasRuntimeManifests } from '../../persistence/publicPlayCanvasRuntimeStore'
import { createMockDbExecutor } from '../utils/dbMocks'

const schemaName = 'app_0190a9b53cde7abc8def0123456789ab'
const publicationId = '0190a9b5-3cde-7abc-8def-0123456789ac'
const manifestRow = {
    source_project_id: '0190a9b5-3cde-7abc-8def-0123456789ad',
    source_scene_id: null,
    manifest_checksum: 'a'.repeat(64),
    runtime_manifest: { schemaVersion: '1' }
}

describe('listPublicPlayCanvasRuntimeManifests', () => {
    it.each([false, 'f', 'false', 0, null, undefined])('returns no rows when information_schema reports %p', async (exists) => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([{ exists }])

        await expect(listPublicPlayCanvasRuntimeManifests(executor as never, schemaName, publicationId)).resolves.toEqual([])
        expect(executor.query).toHaveBeenCalledTimes(1)
    })

    it.each([true, 't', 'true', 1])('reads only the exact published snapshot when information_schema reports %p', async (exists) => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([{ exists }]).mockResolvedValueOnce([manifestRow])

        await expect(listPublicPlayCanvasRuntimeManifests(executor as never, schemaName, publicationId)).resolves.toEqual([manifestRow])

        expect(executor.query).toHaveBeenNthCalledWith(1, expect.stringContaining('information_schema.tables'), [schemaName])
        const [sql, values] = executor.query.mock.calls[1] ?? []
        expect(String(sql)).toContain(`FROM ${qSchemaTable(schemaName, '_app_playcanvas_manifests')}`)
        expect(String(sql)).toContain('_upl_archived = false')
        expect(String(sql)).toContain('_upl_deleted = false')
        expect(String(sql)).toContain('_app_published = true')
        expect(String(sql)).toContain('_app_archived = false')
        expect(String(sql)).toContain('_app_deleted = false')
        expect(String(sql)).toContain('publication_id IS NOT DISTINCT FROM $1')
        expect(String(sql)).not.toContain(publicationId)
        expect(values).toEqual([publicationId])
    })

    it('matches release bundles using the null publication identity', async () => {
        const { executor } = createMockDbExecutor()
        executor.query.mockResolvedValueOnce([{ exists: true }]).mockResolvedValueOnce([manifestRow])

        await expect(listPublicPlayCanvasRuntimeManifests(executor as never, schemaName, null)).resolves.toEqual([manifestRow])
        expect(executor.query.mock.calls[1]?.[1]).toEqual([null])
    })
})
