import type { ApplicationLayoutContract } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { remapArchivedPlayCanvasWidgetIds, resolveArchivedPlayCanvasWidgetIds } from '../../persistence/applicationLayoutArchiveStateStore'

const projectId = '019ccefc-2f7b-7b36-82f4-85cdb1312305'
const sceneId = '019ccefc-2f7b-7b36-82f4-85cdb1312307'
const sourceWidgetId = '019ccefc-2f7b-7b36-82f4-85cdb1312309'
const targetWidgetId = '019ccefc-2f7b-7b36-82f4-85cdb1312310'
const checksum = 'c'.repeat(64)
const schemaName = 'app_123e4567e89b42d3a456426614174004'

const layout = {
    id: '019ccefc-2f7b-7b36-82f4-85cdb1312312',
    templateKey: 'playcanvas',
    scopeKind: 'global',
    scopeEntityId: null,
    name: { en: 'PlayCanvas' },
    description: null,
    config: {
        runtimeManifest: {
            source: 'publishedManifest',
            projectId,
            sceneId,
            checksum,
            widgetId: sourceWidgetId,
            failClosed: true
        }
    },
    sourceKind: 'application',
    sourceLayoutId: null,
    compositionMode: 'independent',
    baseLayoutId: null,
    isActive: true,
    isDefault: true,
    sortOrder: 0,
    widgets: []
} as unknown as ApplicationLayoutContract

describe('application layout archive PlayCanvas binding restore', () => {
    it('resolves the target source widget by the remapped published manifest identity', async () => {
        const query = jest.fn().mockResolvedValue([{ widgetId: targetWidgetId }])
        const executor = { query } as unknown as DbExecutor
        const mappings = await resolveArchivedPlayCanvasWidgetIds(executor, schemaName, [layout])

        expect(query).toHaveBeenCalledWith(expect.stringContaining('widget.widget_key = $1'), [
            'playcanvasCanvas',
            projectId,
            sceneId,
            checksum
        ])
        expect(remapArchivedPlayCanvasWidgetIds(layout.config, mappings)).toMatchObject({
            runtimeManifest: {
                source: 'publishedManifest',
                projectId,
                sceneId,
                checksum,
                widgetId: targetWidgetId,
                failClosed: true
            }
        })
    })

    it('fails closed when the target source widget is missing or ambiguous', async () => {
        const missingExecutor = { query: jest.fn().mockResolvedValue([]) } as unknown as DbExecutor
        await expect(resolveArchivedPlayCanvasWidgetIds(missingExecutor, schemaName, [layout])).rejects.toThrow(
            'APPLICATION_LAYOUT_ARCHIVE_PLAYCANVAS_WIDGET_MAPPING_MISSING'
        )

        const ambiguousExecutor = {
            query: jest.fn().mockResolvedValue([{ widgetId: targetWidgetId }, { widgetId: '019ccefc-2f7b-7b36-82f4-85cdb1312311' }])
        } as unknown as DbExecutor
        await expect(resolveArchivedPlayCanvasWidgetIds(ambiguousExecutor, schemaName, [layout])).rejects.toThrow(
            'APPLICATION_LAYOUT_ARCHIVE_PLAYCANVAS_WIDGET_MAPPING_AMBIGUOUS'
        )
    })
})
