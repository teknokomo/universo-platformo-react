import { buildMetahubSourceUpdateImpact } from '../../domains/metahubs/services/metahubSourceUpdateImpact'

const metahubId = '018f14e7-7b6a-7c70-9f60-31b7dfc6f904'

const snapshot = (input: {
    fields: Array<Record<string, unknown>>
    elements?: Array<Record<string, unknown>>
    modules?: Array<Record<string, unknown>>
    layouts?: Array<Record<string, unknown>>
    scopedLayouts?: Array<Record<string, unknown>>
    layoutZoneWidgets?: Array<Record<string, unknown>>
    layoutWidgetOverrides?: Array<Record<string, unknown>>
}) => ({
    version: 1,
    metahubId,
    entities: {
        ship: {
            id: '018f14e7-7b6a-7c70-9f60-31b7dfc6f911',
            codename: 'ship',
            name: { _primary: 'en', locales: { en: { content: 'Ship' }, ru: { content: 'Корабль' } } },
            kind: 'object',
            fields: input.fields
        }
    },
    elements: { ship: input.elements ?? [] },
    modules: input.modules ?? [],
    layouts: input.layouts ?? [],
    scopedLayouts: input.scopedLayouts ?? [],
    layoutZoneWidgets: input.layoutZoneWidgets ?? [],
    layoutWidgetOverrides: input.layoutWidgetOverrides ?? []
})

describe('metahub source update impact', () => {
    it('summarizes added, changed, removed definitions and seed data without exposing entity IDs', () => {
        const before = snapshot({
            fields: [
                { id: 'old-name-id', codename: 'name', dataType: 'STRING', isRequired: true },
                { id: 'old-speed-id', codename: 'speed', dataType: 'NUMBER', isRequired: false }
            ],
            elements: [{ id: 'record-1', data: { name: 'Scout', speed: 4 } }],
            modules: [{ codename: 'flight', sourceCode: 'before' }],
            layouts: [{ id: 'layout-before', templateKey: 'playcanvas', name: 'Main', config: { panels: ['overview'] } }]
        })
        const after = snapshot({
            fields: [
                { id: 'new-name-id', codename: 'name', dataType: 'STRING', isRequired: true },
                { id: 'new-speed-id', codename: 'speed', dataType: 'NUMBER', isRequired: true },
                { id: 'new-role-id', codename: 'role', dataType: 'STRING', isRequired: false }
            ],
            elements: [{ id: 'record-1', data: { name: 'Scout', speed: 5 } }],
            modules: [
                { codename: 'flight', sourceCode: 'after' },
                { codename: 'economy', sourceCode: 'module' }
            ],
            layouts: [{ id: 'layout-after', templateKey: 'playcanvas', name: 'Main', config: { panels: ['overview', 'inventory'] } }]
        })

        const impact = buildMetahubSourceUpdateImpact(before, after, metahubId)

        expect(impact.entities).toMatchObject({ added: 0, changed: 0, removed: 0 })
        expect(impact.fields).toMatchObject({ added: 1, changed: 1, removed: 0 })
        expect(impact.fields.examples.added).toEqual(['Ship.role'])
        expect(impact.seedRecords).toMatchObject({ added: 0, changed: 1, removed: 0 })
        expect(impact.modules).toMatchObject({ added: 1, changed: 1, removed: 0 })
        expect(impact.layouts).toMatchObject({ added: 0, changed: 1, removed: 0 })
        expect(impact.runtimeData).toBe('destructive_schema_changes')
        expect(impact.localSettings).toBe('preserved')
        expect(JSON.stringify(impact)).not.toContain('018f14e7')
    })

    it('marks removed entities and fields as destructive and rejects snapshots from another source', () => {
        const before = snapshot({
            fields: [{ id: 'field-id', codename: 'oldField', dataType: 'STRING', isRequired: false }]
        })
        const after = snapshot({ fields: [] })
        const impact = buildMetahubSourceUpdateImpact(before, after, metahubId)

        expect(impact.fields).toMatchObject({ added: 0, changed: 0, removed: 1 })
        expect(impact.runtimeData).toBe('destructive_schema_changes')
        expect(() => buildMetahubSourceUpdateImpact(before, { ...after, metahubId: 'wrong-source' }, metahubId)).toThrow(
            'METAHUB_SOURCE_SNAPSHOT_INVALID'
        )
    })

    it('includes scoped layouts and widgets while ignoring regenerated transport IDs', () => {
        const before = snapshot({
            fields: [],
            scopedLayouts: [
                {
                    id: 'old-layout-id',
                    templateKey: 'playcanvas',
                    name: 'Ship Control',
                    scopeEntityId: 'ship',
                    compositionMode: 'independent',
                    baseLayoutId: null,
                    config: { density: 'compact' },
                    isDefault: true,
                    isActive: true,
                    sortOrder: 1
                }
            ],
            layoutZoneWidgets: [
                {
                    id: 'old-widget-id',
                    layoutId: 'old-layout-id',
                    instanceKey: 'flight-status',
                    parentWidgetId: null,
                    slotKey: null,
                    zone: 'left',
                    widgetKey: 'pcui.flight-status',
                    sortOrder: 1,
                    config: { collapsed: false },
                    isActive: true
                }
            ]
        })
        const after = snapshot({
            fields: [],
            scopedLayouts: [
                {
                    id: 'new-layout-id',
                    templateKey: 'playcanvas',
                    name: 'Ship Control',
                    scopeEntityId: 'ship',
                    compositionMode: 'independent',
                    baseLayoutId: null,
                    config: { density: 'compact' },
                    isDefault: true,
                    isActive: true,
                    sortOrder: 1
                }
            ],
            layoutZoneWidgets: [
                {
                    id: 'new-widget-id',
                    layoutId: 'new-layout-id',
                    instanceKey: 'flight-status',
                    parentWidgetId: null,
                    slotKey: null,
                    zone: 'left',
                    widgetKey: 'pcui.flight-status',
                    sortOrder: 1,
                    config: { collapsed: true },
                    isActive: true
                }
            ]
        })

        const impact = buildMetahubSourceUpdateImpact(before, after, metahubId)

        expect(impact.layouts).toMatchObject({ added: 0, changed: 1, removed: 0 })
        expect(impact.layouts.examples.changed).toEqual(['Ship Control (Ship)'])
        expect(JSON.stringify(impact)).not.toContain('old-layout-id')
        expect(JSON.stringify(impact)).not.toContain('old-widget-id')
    })
})
