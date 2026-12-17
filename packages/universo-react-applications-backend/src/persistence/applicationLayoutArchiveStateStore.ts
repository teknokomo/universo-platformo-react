import { qSchemaTable } from '@universo-react/database'
import {
    applicationLayoutContractSchema,
    applicationLayoutSnapshotSchema,
    decodeLayoutConfigEnvelope,
    encodeSnapshotLayoutConfigEnvelope,
    getLayoutZoneDefinition,
    type ApplicationLayoutContract,
    type ApplicationLayoutSnapshot,
    type EffectiveLayoutWidget,
    type PersistedLayoutNeutralMetadata
} from '@universo-react/types'
import { uuidV7Schema } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { hashApplicationLayoutContentFromStore } from './applicationLayoutHashContext'
import {
    encodeLayoutConfigForStorage,
    encodeWidgetConfigForStorage,
    lockApplicationLayoutMutationFamily,
    lockApplicationLayoutRow,
    lockApplicationLayoutScope,
    lockApplicationLayoutWidgetSet,
    runApplicationLayoutTransaction
} from './applicationLayoutStoreSupport'
import { insertApplicationLayoutSyncWidget, listApplicationLayoutSyncRows } from './applicationLayoutSyncStore'
import { getApplicationLayoutDetail } from './applicationLayoutsStore'
import { stableLineageUuidV7 } from '../shared/applicationLayoutWidgetLineage'

const archiveLayoutTargetId = (applicationId: string, sourceLayoutId: string): string =>
    stableLineageUuidV7(applicationId, `suite-archive-layout:${sourceLayoutId}`)

const archiveWidgetTargetId = (targetLayoutId: string, sourceWidgetId: string): string =>
    stableLineageUuidV7(targetLayoutId, `suite-archive-widget:${sourceWidgetId}`)

const assertPortableApplicationOwnedLayout = (layout: ApplicationLayoutContract): void => {
    if (
        layout.sourceKind !== 'application' ||
        layout.sourceLayoutId !== null ||
        layout.compositionMode !== 'independent' ||
        layout.baseLayoutId !== null
    ) {
        throw new Error('APPLICATION_LAYOUT_ARCHIVE_STATE_UNSUPPORTED')
    }
    if (layout.isDefault === true && layout.isActive === false) {
        throw new Error('APPLICATION_LAYOUT_ARCHIVE_DEFAULT_INACTIVE')
    }
    if (!layout.name) throw new Error('APPLICATION_LAYOUT_ARCHIVE_NAME_REQUIRED')
    for (const widget of layout.widgets) {
        if (widget.sourceWidgetId || widget.sourceBaseWidgetId || widget.sourceConfig) {
            throw new Error('APPLICATION_LAYOUT_ARCHIVE_WIDGET_LINEAGE_UNSUPPORTED')
        }
    }
}

const assertSingleDefaultPerScope = (snapshot: ApplicationLayoutSnapshot): void => {
    const defaultScopes = new Set<string>()
    for (const layout of [...snapshot.layouts, ...(snapshot.scopedLayouts ?? [])]) {
        if (layout.isDefault !== true) continue
        const scopeKey = layout.scopeEntityId ?? 'global'
        if (defaultScopes.has(scopeKey)) throw new Error('APPLICATION_LAYOUT_ARCHIVE_MULTIPLE_DEFAULTS')
        defaultScopes.add(scopeKey)
    }
}

interface PublishedPlayCanvasBinding {
    readonly projectId: string
    readonly sceneId: string | null
    readonly checksum: string
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const parsePublishedPlayCanvasBinding = (value: unknown): PublishedPlayCanvasBinding | null => {
    const binding = asRecord(value)
    if (!binding || binding.source !== 'publishedManifest') return null
    const sceneId = binding.sceneId
    if (
        typeof binding.projectId !== 'string' ||
        typeof binding.checksum !== 'string' ||
        typeof binding.widgetId !== 'string' ||
        (sceneId !== null && sceneId !== undefined && typeof sceneId !== 'string')
    ) {
        throw new Error('APPLICATION_LAYOUT_ARCHIVE_PLAYCANVAS_BINDING_INVALID')
    }
    return {
        projectId: binding.projectId,
        sceneId: typeof sceneId === 'string' ? sceneId : null,
        checksum: binding.checksum
    }
}

const playCanvasBindingKey = (binding: PublishedPlayCanvasBinding): string =>
    JSON.stringify([binding.projectId, binding.sceneId, binding.checksum])

const collectPublishedPlayCanvasBindings = (value: unknown, bindings: Map<string, PublishedPlayCanvasBinding>): void => {
    if (Array.isArray(value)) {
        value.forEach((item) => collectPublishedPlayCanvasBindings(item, bindings))
        return
    }
    const record = asRecord(value)
    if (!record) return
    for (const [key, item] of Object.entries(record)) {
        if (key === 'runtimeManifest') {
            const binding = parsePublishedPlayCanvasBinding(item)
            if (binding) bindings.set(playCanvasBindingKey(binding), binding)
        } else {
            collectPublishedPlayCanvasBindings(item, bindings)
        }
    }
}

export const remapArchivedPlayCanvasWidgetIds = (value: unknown, widgetIdsByBinding: ReadonlyMap<string, string>): unknown => {
    if (Array.isArray(value)) return value.map((item) => remapArchivedPlayCanvasWidgetIds(item, widgetIdsByBinding))
    const record = asRecord(value)
    if (!record) return value
    return Object.fromEntries(
        Object.entries(record).map(([key, item]) => {
            if (key !== 'runtimeManifest') return [key, remapArchivedPlayCanvasWidgetIds(item, widgetIdsByBinding)]
            const binding = parsePublishedPlayCanvasBinding(item)
            if (!binding) return [key, item]
            const widgetId = widgetIdsByBinding.get(playCanvasBindingKey(binding))
            if (!widgetId) throw new Error('APPLICATION_LAYOUT_ARCHIVE_PLAYCANVAS_WIDGET_MAPPING_MISSING')
            return [key, { ...asRecord(item), widgetId }]
        })
    )
}

export const resolveArchivedPlayCanvasWidgetIds = async (
    executor: DbExecutor,
    schemaName: string,
    layouts: readonly ApplicationLayoutContract[]
): Promise<Map<string, string>> => {
    const bindings = new Map<string, PublishedPlayCanvasBinding>()
    for (const layout of layouts) {
        const decoded = decodeLayoutConfigEnvelope(layout.config ?? {}, { templateKey: layout.templateKey })
        collectPublishedPlayCanvasBindings(decoded.rendererConfig, bindings)
        for (const widget of layout.widgets) collectPublishedPlayCanvasBindings(widget.config, bindings)
    }
    const widgetIdsByBinding = new Map<string, string>()
    if (bindings.size === 0) return widgetIdsByBinding

    const widgetsTable = qSchemaTable(schemaName, '_app_widgets')
    const layoutsTable = qSchemaTable(schemaName, '_app_layouts')
    for (const [bindingKey, binding] of bindings) {
        const rows = await executor.query<{ widgetId: string }>(
            `SELECT widget.id::text AS "widgetId"
             FROM ${widgetsTable} AS widget
             INNER JOIN ${layoutsTable} AS layout ON layout.id = widget.layout_id
             WHERE widget.widget_key = $1
               AND widget.config->'runtimeManifest'->>'source' = 'publishedManifest'
               AND widget.config->'runtimeManifest'->>'projectId' = $2
               AND widget.config->'runtimeManifest'->>'sceneId' IS NOT DISTINCT FROM $3
               AND widget.config->'runtimeManifest'->>'checksum' = $4
               AND widget.is_active = true
               AND widget._upl_deleted = false
               AND widget._app_deleted = false
               AND layout.is_active = true
               AND layout._upl_deleted = false
               AND layout._app_deleted = false
             ORDER BY layout.is_default DESC, layout.sort_order ASC, widget.sort_order ASC, widget.id ASC
             LIMIT 2
             FOR SHARE OF widget, layout`,
            ['playcanvasCanvas', binding.projectId, binding.sceneId, binding.checksum]
        )
        if (rows.length !== 1 || !uuidV7Schema.safeParse(rows[0]?.widgetId).success) {
            throw new Error(
                rows.length > 1
                    ? 'APPLICATION_LAYOUT_ARCHIVE_PLAYCANVAS_WIDGET_MAPPING_AMBIGUOUS'
                    : 'APPLICATION_LAYOUT_ARCHIVE_PLAYCANVAS_WIDGET_MAPPING_MISSING'
            )
        }
        widgetIdsByBinding.set(bindingKey, rows[0]!.widgetId)
    }
    return widgetIdsByBinding
}

const projectApplicationOwnedWidget = (
    layout: Awaited<ReturnType<typeof getApplicationLayoutDetail>>,
    widget: NonNullable<Awaited<ReturnType<typeof getApplicationLayoutDetail>>>['widgets'][number],
    instanceKeyByWidgetId: ReadonlyMap<string, string>
): EffectiveLayoutWidget => {
    if (!layout) throw new Error('APPLICATION_LAYOUT_ARCHIVE_LAYOUT_MISSING')
    const semanticRegion = getLayoutZoneDefinition(widget.zone, layout.item.templateKey)?.semanticRegion
    if (!semanticRegion) throw new Error('APPLICATION_LAYOUT_ARCHIVE_WIDGET_ZONE_INVALID')
    const parentInstanceKey = widget.parentWidgetId === null ? null : instanceKeyByWidgetId.get(widget.parentWidgetId) ?? null
    if (widget.parentWidgetId !== null && parentInstanceKey === null) {
        throw new Error('APPLICATION_LAYOUT_ARCHIVE_WIDGET_PARENT_MISSING')
    }
    if (widget.sourceWidgetId || widget.sourceBaseWidgetId || widget.sourceConfig) {
        throw new Error('APPLICATION_LAYOUT_ARCHIVE_WIDGET_LINEAGE_UNSUPPORTED')
    }

    return {
        id: widget.id,
        layoutId: layout.item.id,
        zone: widget.zone,
        semanticRegion,
        widgetKey: widget.widgetKey,
        instanceKey: widget.instanceKey,
        parentInstanceKey,
        slotKey: widget.slotKey,
        sortOrder: widget.sortOrder,
        config: widget.config,
        ...(widget.placement ? { placement: widget.placement } : {}),
        isCustomized: widget.isCustomized,
        isActive: widget.isActive,
        version: widget.version
    }
}

export const buildApplicationLayoutArchiveState = async (
    executor: DbExecutor,
    schemaName: string
): Promise<ApplicationLayoutSnapshot | undefined> => {
    const rows = (await listApplicationLayoutSyncRows(executor, schemaName, { includeDeleted: false })).filter(
        (row) => row.source_kind === 'application'
    )
    if (rows.length === 0) return undefined

    const layouts: ApplicationLayoutContract[] = []
    const scopedLayouts: ApplicationLayoutContract[] = []
    for (const row of rows) {
        const detail = await getApplicationLayoutDetail(executor, schemaName, row.id)
        if (!detail) throw new Error('APPLICATION_LAYOUT_ARCHIVE_LAYOUT_MISSING')
        const item = detail.item
        if (
            item.sourceKind !== 'application' ||
            item.sourceLayoutId !== null ||
            item.compositionMode !== 'independent' ||
            item.baseLayoutId !== null
        ) {
            throw new Error('APPLICATION_LAYOUT_ARCHIVE_STATE_UNSUPPORTED')
        }

        const instanceKeyByWidgetId = new Map(detail.widgets.map((widget) => [widget.id, widget.instanceKey]))
        const rawConfig = encodeSnapshotLayoutConfigEnvelope(
            { rendererConfig: item.config, neutral: item.neutral ?? {} },
            { templateKey: item.templateKey }
        )
        const projected = applicationLayoutContractSchema.parse({
            id: item.id,
            templateKey: item.templateKey,
            scopeKind: item.scopeKind,
            scopeEntityId: item.scopeEntityId,
            ...(item.scopeEntityKind ? { scopeEntityKind: item.scopeEntityKind } : {}),
            name: item.name,
            description: item.description ?? null,
            config: rawConfig,
            sourceKind: 'application',
            sourceLayoutId: null,
            compositionMode: 'independent',
            baseLayoutId: null,
            isActive: item.isActive,
            isDefault: item.isDefault,
            sortOrder: item.sortOrder,
            version: item.version,
            widgets: detail.widgets.map((widget) => projectApplicationOwnedWidget(detail, widget, instanceKeyByWidgetId))
        })
        assertPortableApplicationOwnedLayout(projected)
        if (projected.scopeKind === 'global') layouts.push(projected)
        else scopedLayouts.push(projected)
    }

    const snapshot = applicationLayoutSnapshotSchema.parse({
        layouts,
        ...(scopedLayouts.length > 0 ? { scopedLayouts } : {})
    })
    assertSingleDefaultPerScope(snapshot)
    return snapshot
}

const assertScopeExists = async (executor: DbExecutor, schemaName: string, scopeEntityId: string | null): Promise<void> => {
    if (scopeEntityId === null) return
    const objectsTable = qSchemaTable(schemaName, '_app_objects')
    const rows = await executor.query<{ id: string }>(
        `SELECT id FROM ${objectsTable} WHERE id = $1 AND _upl_deleted = false AND _app_deleted = false LIMIT 2`,
        [scopeEntityId]
    )
    if (rows.length !== 1) throw new Error('APPLICATION_LAYOUT_ARCHIVE_SCOPE_MISSING')
}

export const restoreApplicationLayoutArchiveState = async (options: {
    executor: DbExecutor
    schemaName: string
    applicationId: string
    userId: string
    snapshot?: ApplicationLayoutSnapshot
}): Promise<void> => {
    if (!options.snapshot) return
    const snapshot = applicationLayoutSnapshotSchema.parse(options.snapshot)
    assertSingleDefaultPerScope(snapshot)
    const sourceLayouts = [...snapshot.layouts, ...(snapshot.scopedLayouts ?? [])]
    if (sourceLayouts.length === 0) return
    sourceLayouts.forEach(assertPortableApplicationOwnedLayout)

    const targetLayoutIdBySourceId = new Map(
        sourceLayouts.map((layout) => [layout.id, archiveLayoutTargetId(options.applicationId, layout.id)] as const)
    )
    const layoutsTable = qSchemaTable(options.schemaName, '_app_layouts')
    const widgetsTable = qSchemaTable(options.schemaName, '_app_widgets')

    await runApplicationLayoutTransaction(options.executor, async (tx) => {
        await lockApplicationLayoutMutationFamily(tx, options.schemaName)
        const scopeIds = [...new Set(sourceLayouts.map((layout) => layout.scopeEntityId ?? ''))].sort()
        for (const scopeId of scopeIds) {
            await lockApplicationLayoutScope(tx, options.schemaName, scopeId || null)
            await assertScopeExists(tx, options.schemaName, scopeId || null)
        }
        const targetWidgetIdsByBinding = await resolveArchivedPlayCanvasWidgetIds(tx, options.schemaName, sourceLayouts)

        for (const sourceLayout of sourceLayouts) {
            const targetLayoutId = targetLayoutIdBySourceId.get(sourceLayout.id)!
            await lockApplicationLayoutRow(tx, options.schemaName, targetLayoutId)
            await lockApplicationLayoutWidgetSet(tx, options.schemaName, targetLayoutId)

            const existingRows = await tx.query<{ id: string; source_kind: string }>(
                `SELECT id, source_kind FROM ${layoutsTable} WHERE id = $1 FOR UPDATE`,
                [targetLayoutId]
            )
            if (existingRows.some((row) => row.source_kind !== 'application')) {
                throw new Error('APPLICATION_LAYOUT_ARCHIVE_TARGET_COLLISION')
            }

            const decodedConfig = decodeLayoutConfigEnvelope(sourceLayout.config ?? {}, { templateKey: sourceLayout.templateKey })
            const neutral: PersistedLayoutNeutralMetadata = {
                ...decodedConfig.neutral,
                composition: { mode: 'independent', baseLayoutId: null }
            }
            delete neutral.sourceZoneSettings
            const remappedRendererConfig = remapArchivedPlayCanvasWidgetIds(decodedConfig.rendererConfig, targetWidgetIdsByBinding)
            const storedConfig = encodeLayoutConfigForStorage(sourceLayout.templateKey, remappedRendererConfig, neutral, {
                omitSourceZoneSettings: true
            })
            const isActive = sourceLayout.isActive ?? true
            const isDefault = sourceLayout.isDefault ?? false
            const sortOrder = sourceLayout.sortOrder ?? 0

            if (isDefault) {
                await tx.query(
                    `UPDATE ${layoutsTable}
                     SET is_default = false,
                         _upl_updated_at = NOW(),
                         _upl_updated_by = $2,
                         _upl_version = COALESCE(_upl_version, 1) + 1
                     WHERE scope_entity_id IS NOT DISTINCT FROM $1
                       AND id <> $3
                       AND is_default = true
                       AND is_active = true
                       AND _upl_deleted = false
                       AND _app_deleted = false`,
                    [sourceLayout.scopeEntityId, options.userId, targetLayoutId]
                )
            }

            const layoutRows = await tx.query<{ id: string }>(
                `INSERT INTO ${layoutsTable} AS target (
                    id, scope_entity_id, template_key, name, description, config, is_active, is_default, sort_order,
                    owner_id, source_kind, source_layout_id, source_snapshot_hash, source_content_hash, local_content_hash,
                    sync_state, is_source_excluded, source_deleted_at, source_deleted_by,
                    _upl_created_at, _upl_created_by, _upl_updated_at, _upl_updated_by, _upl_version,
                    _upl_archived, _upl_deleted, _upl_locked, _app_published, _app_archived, _app_deleted
                 ) VALUES (
                    $1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9,
                    $10, 'application', NULL, NULL, NULL, NULL,
                    'clean', false, NULL, NULL,
                    NOW(), $10, NOW(), $10, 1,
                    false, false, false, true, false, false
                 )
                 ON CONFLICT (id) DO UPDATE SET
                    scope_entity_id = EXCLUDED.scope_entity_id,
                    template_key = EXCLUDED.template_key,
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    config = EXCLUDED.config,
                    is_active = EXCLUDED.is_active,
                    is_default = EXCLUDED.is_default,
                    sort_order = EXCLUDED.sort_order,
                    owner_id = EXCLUDED.owner_id,
                    source_kind = 'application',
                    source_layout_id = NULL,
                    source_snapshot_hash = NULL,
                    source_content_hash = NULL,
                    local_content_hash = NULL,
                    sync_state = 'clean',
                    is_source_excluded = false,
                    source_deleted_at = NULL,
                    source_deleted_by = NULL,
                    _upl_updated_at = NOW(),
                    _upl_updated_by = EXCLUDED._upl_updated_by,
                    _upl_version = target._upl_version + 1,
                    _upl_deleted = false,
                    _upl_deleted_at = NULL,
                    _upl_deleted_by = NULL,
                    _app_deleted = false,
                    _app_deleted_at = NULL,
                    _app_deleted_by = NULL
                 WHERE target.source_kind = 'application'
                 RETURNING id`,
                [
                    targetLayoutId,
                    sourceLayout.scopeEntityId,
                    sourceLayout.templateKey,
                    JSON.stringify(sourceLayout.name),
                    JSON.stringify(sourceLayout.description ?? null),
                    JSON.stringify(storedConfig),
                    isActive,
                    isDefault,
                    sortOrder,
                    options.userId
                ]
            )
            if (layoutRows.length !== 1 || layoutRows[0]?.id !== targetLayoutId) {
                throw new Error('APPLICATION_LAYOUT_ARCHIVE_TARGET_COLLISION')
            }

            const targetWidgetIdByInstanceKey = new Map(
                sourceLayout.widgets.map((widget) => [widget.instanceKey, archiveWidgetTargetId(targetLayoutId, widget.id)] as const)
            )
            // The deterministic archive-owned layout is replaced atomically so a
            // retry after sync cannot duplicate widgets or preserve stale ones.
            await tx.query(`DELETE FROM ${widgetsTable} WHERE layout_id = $1`, [targetLayoutId])

            const hashedWidgets: Array<{
                id: string
                layoutId: string
                zone: EffectiveLayoutWidget['zone']
                widgetKey: EffectiveLayoutWidget['widgetKey']
                instanceKey: string
                parentWidgetId: string | null
                slotKey: string | null
                sortOrder: number
                config: Record<string, unknown>
                isActive: boolean
            }> = []
            for (const widget of sourceLayout.widgets) {
                const targetWidgetId = targetWidgetIdByInstanceKey.get(widget.instanceKey)!
                const parentWidgetId =
                    widget.parentInstanceKey === null ? null : targetWidgetIdByInstanceKey.get(widget.parentInstanceKey) ?? null
                if (widget.parentInstanceKey !== null && parentWidgetId === null) {
                    throw new Error('APPLICATION_LAYOUT_ARCHIVE_WIDGET_PARENT_MISSING')
                }
                const storedWidgetConfig = encodeWidgetConfigForStorage(
                    sourceLayout.templateKey,
                    widget.widgetKey,
                    widget.zone,
                    remapArchivedPlayCanvasWidgetIds(widget.config, targetWidgetIdsByBinding),
                    widget.placement
                )
                await insertApplicationLayoutSyncWidget(
                    tx,
                    widgetsTable,
                    targetWidgetId,
                    targetLayoutId,
                    {
                        id: targetWidgetId,
                        layoutId: targetLayoutId,
                        instanceKey: widget.instanceKey,
                        parentWidgetId,
                        slotKey: widget.slotKey,
                        zone: widget.zone,
                        widgetKey: widget.widgetKey,
                        sortOrder: widget.sortOrder,
                        config: storedWidgetConfig,
                        isActive: widget.isActive,
                        sourceContentHash: ''
                    },
                    null,
                    options.userId,
                    { ownership: 'application' }
                )
                hashedWidgets.push({
                    id: targetWidgetId,
                    layoutId: targetLayoutId,
                    zone: widget.zone,
                    widgetKey: widget.widgetKey,
                    instanceKey: widget.instanceKey,
                    parentWidgetId,
                    slotKey: widget.slotKey,
                    sortOrder: widget.sortOrder,
                    config: storedWidgetConfig,
                    isActive: widget.isActive
                })
            }

            const localContentHash = await hashApplicationLayoutContentFromStore(tx, options.schemaName, {
                layout: {
                    templateKey: sourceLayout.templateKey,
                    name: sourceLayout.name!,
                    description: sourceLayout.description ?? null,
                    config: storedConfig,
                    scopeEntityId: sourceLayout.scopeEntityId,
                    sourceComposition: { mode: 'independent', baseLayoutId: null },
                    isActive,
                    isDefault,
                    sortOrder
                },
                widgets: hashedWidgets
            })
            const hashRows = await tx.query<{ id: string }>(
                `UPDATE ${layoutsTable}
                 SET local_content_hash = $2,
                     _upl_updated_at = NOW(),
                     _upl_updated_by = $3,
                     _upl_version = COALESCE(_upl_version, 1) + 1
                 WHERE id = $1 AND source_kind = 'application' AND _upl_deleted = false AND _app_deleted = false
                 RETURNING id`,
                [targetLayoutId, localContentHash, options.userId]
            )
            if (hashRows.length !== 1) throw new Error('APPLICATION_LAYOUT_ARCHIVE_HASH_PERSIST_FAILED')
        }
    })
}
