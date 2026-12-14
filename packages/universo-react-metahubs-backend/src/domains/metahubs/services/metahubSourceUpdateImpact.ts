type JsonRecord = Record<string, unknown>

export interface SourceUpdateImpactCategory {
    added: number
    changed: number
    removed: number
    examples: {
        added: string[]
        changed: string[]
        removed: string[]
    }
}

export interface MetahubSourceUpdateImpact {
    entities: SourceUpdateImpactCategory
    fields: SourceUpdateImpactCategory
    seedRecords: SourceUpdateImpactCategory
    modules: SourceUpdateImpactCategory
    layouts: SourceUpdateImpactCategory
    runtimeData: 'preserved_until_application_sync' | 'destructive_schema_changes'
    localSettings: 'preserved'
}

const EXAMPLE_LIMIT = 12

const isRecord = (value: unknown): value is JsonRecord => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const readText = (value: unknown): string => {
    if (typeof value === 'string') return value.trim()
    if (!isRecord(value)) return ''
    const locales = value.locales
    if (isRecord(locales)) {
        const primary = typeof value._primary === 'string' ? value._primary : 'en'
        const primaryContent = isRecord(locales[primary]) ? locales[primary].content : undefined
        const englishContent = isRecord(locales.en) ? locales.en.content : undefined
        if (typeof primaryContent === 'string' && primaryContent.trim()) return primaryContent.trim()
        if (typeof englishContent === 'string' && englishContent.trim()) return englishContent.trim()
    }
    return ''
}

const stableValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stableValue)
    if (!isRecord(value)) return value
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map((key) => [key, stableValue(value[key])])
    )
}

const serialize = (value: unknown): string => JSON.stringify(stableValue(value))

const makeCategory = (before: Map<string, { label: string; value: unknown }>, after: Map<string, { label: string; value: unknown }>) => {
    const added: string[] = []
    const changed: string[] = []
    const removed: string[] = []

    for (const [key, next] of after) {
        const previous = before.get(key)
        if (!previous) added.push(next.label)
        else if (serialize(previous.value) !== serialize(next.value)) changed.push(next.label)
    }
    for (const [key, previous] of before) {
        if (!after.has(key)) removed.push(previous.label)
    }

    const sorted = (items: string[]) => [...new Set(items)].sort((left, right) => left.localeCompare(right, 'en'))
    const addedItems = sorted(added)
    const changedItems = sorted(changed)
    const removedItems = sorted(removed)
    return {
        added: addedItems.length,
        changed: changedItems.length,
        removed: removedItems.length,
        examples: {
            added: addedItems.slice(0, EXAMPLE_LIMIT),
            changed: changedItems.slice(0, EXAMPLE_LIMIT),
            removed: removedItems.slice(0, EXAMPLE_LIMIT)
        }
    } satisfies SourceUpdateImpactCategory
}

const requireSnapshot = (value: unknown, expectedMetahubId: string): JsonRecord & { entities: JsonRecord } => {
    if (!isRecord(value) || value.metahubId !== expectedMetahubId || !isRecord(value.entities)) {
        throw new Error('METAHUB_SOURCE_SNAPSHOT_INVALID')
    }
    return value as JsonRecord & { entities: JsonRecord }
}

const entityLabel = (entity: JsonRecord, fallback: string): string =>
    readText(entity.name) || readText(entity.codename) || (typeof entity.kind === 'string' ? entity.kind : fallback)

const collectEntities = (snapshot: JsonRecord & { entities: JsonRecord }) => {
    const items = new Map<string, { label: string; value: unknown }>()
    const entitiesById = new Map<string, { codename: string; label: string }>()
    for (const [id, rawEntity] of Object.entries(snapshot.entities)) {
        if (!isRecord(rawEntity)) continue
        const codename = readText(rawEntity.codename) || id
        const label = entityLabel(rawEntity, 'Unnamed entity')
        entitiesById.set(id, { codename, label })
        const entityShape = Object.fromEntries(Object.entries(rawEntity).filter(([key]) => key !== 'fields' && key !== 'id'))
        items.set(codename, { label, value: entityShape })
    }
    return { items, entitiesById }
}

const collectFields = (snapshot: JsonRecord & { entities: JsonRecord }) => {
    const items = new Map<string, { label: string; value: unknown }>()
    const visit = (entityKey: string, entityName: string, parentPath: string, fields: unknown) => {
        if (!Array.isArray(fields)) return
        for (const [index, rawField] of fields.entries()) {
            if (!isRecord(rawField)) continue
            const codename = readText(rawField.codename) || `field-${index + 1}`
            const path = parentPath ? `${parentPath}.${codename}` : codename
            items.set(`${entityKey}.${path}`, {
                label: `${entityName}.${path}`,
                value: Object.fromEntries(Object.entries(rawField).filter(([key]) => key !== 'id' && key !== 'parentComponentId'))
            })
            visit(entityKey, entityName, path, rawField.childFields)
        }
    }
    for (const [id, rawEntity] of Object.entries(snapshot.entities)) {
        if (!isRecord(rawEntity)) continue
        const entityCodename = readText(rawEntity.codename) || id
        visit(entityCodename, entityLabel(rawEntity, 'Unnamed entity'), '', rawEntity.fields)
    }
    return items
}

const collectRecords = (
    snapshot: JsonRecord & { entities: JsonRecord },
    entitiesById: Map<string, { codename: string; label: string }>
) => {
    const items = new Map<string, { label: string; value: unknown }>()
    if (!isRecord(snapshot.elements)) return items
    for (const [objectId, records] of Object.entries(snapshot.elements)) {
        if (!Array.isArray(records)) continue
        const entity = entitiesById.get(objectId)
        for (const [index, rawRecord] of records.entries()) {
            if (!isRecord(rawRecord)) continue
            const id = typeof rawRecord.id === 'string' ? rawRecord.id : `record-${index + 1}`
            const label = `${entity?.label ?? 'Seed record'} #${index + 1}`
            items.set(`${entity?.codename ?? objectId}:${id}`, { label, value: rawRecord.data ?? rawRecord })
        }
    }
    return items
}

const collectNamedItems = (value: unknown, keyField: string, labelField: string): Map<string, { label: string; value: unknown }> => {
    const items = new Map<string, { label: string; value: unknown }>()
    if (!Array.isArray(value)) return items
    for (const [index, rawItem] of value.entries()) {
        if (!isRecord(rawItem)) continue
        const key = readText(rawItem[keyField]) || `${labelField}-${index + 1}`
        const label = readText(rawItem[labelField]) || key
        items.set(key, { label, value: rawItem })
    }
    return items
}

const collectLayouts = (
    snapshot: JsonRecord & { entities: JsonRecord },
    entitiesById: Map<string, { codename: string; label: string }>
): Map<string, { label: string; value: unknown }> => {
    const layouts = [
        ...(Array.isArray(snapshot.layouts) ? snapshot.layouts : []),
        ...(Array.isArray(snapshot.scopedLayouts) ? snapshot.scopedLayouts : [])
    ].filter(isRecord)
    const layoutKeys = new Map<string, { key: string; label: string }>()
    for (const layout of layouts) {
        if (typeof layout.id !== 'string') continue
        const scopeEntity = typeof layout.scopeEntityId === 'string' ? entitiesById.get(layout.scopeEntityId) : undefined
        const scopeKey = scopeEntity?.codename ?? 'global'
        const scopeLabel = scopeEntity?.label
        const templateKey = readText(layout.templateKey) || 'layout'
        const name = readText(layout.name) || templateKey
        const key = `${scopeKey}:${templateKey}:${name}`
        layoutKeys.set(layout.id, { key, label: scopeLabel ? `${name} (${scopeLabel})` : name })
    }

    const widgetKeys = new Map<string, string>()
    for (const widget of Array.isArray(snapshot.layoutZoneWidgets) ? snapshot.layoutZoneWidgets : []) {
        if (!isRecord(widget) || typeof widget.id !== 'string' || typeof widget.layoutId !== 'string') continue
        const layout = layoutKeys.get(widget.layoutId)
        if (!layout) continue
        const instanceKey = readText(widget.instanceKey) || readText(widget.widgetKey) || 'widget'
        const zone = readText(widget.zone) || 'default'
        widgetKeys.set(widget.id, `${layout.key}:widget:${zone}:${instanceKey}`)
    }

    const widgetsByLayout = new Map<string, unknown[]>()
    for (const widget of Array.isArray(snapshot.layoutZoneWidgets) ? snapshot.layoutZoneWidgets : []) {
        if (!isRecord(widget) || typeof widget.layoutId !== 'string') continue
        const layout = layoutKeys.get(widget.layoutId)
        if (!layout) continue
        const instanceKey = readText(widget.instanceKey) || readText(widget.widgetKey) || 'widget'
        const zone = readText(widget.zone) || 'default'
        const value = {
            ...Object.fromEntries(Object.entries(widget).filter(([key]) => !['id', 'layoutId', 'parentWidgetId'].includes(key))),
            parentWidget: typeof widget.parentWidgetId === 'string' ? widgetKeys.get(widget.parentWidgetId) ?? null : null
        }
        const list = widgetsByLayout.get(layout.key) ?? []
        list.push({ key: `${zone}:${instanceKey}`, value })
        widgetsByLayout.set(layout.key, list)
    }

    const overridesByLayout = new Map<string, unknown[]>()
    for (const override of Array.isArray(snapshot.layoutWidgetOverrides) ? snapshot.layoutWidgetOverrides : []) {
        if (!isRecord(override) || typeof override.layoutId !== 'string') continue
        const layout = layoutKeys.get(override.layoutId)
        if (!layout) continue
        const baseWidget = typeof override.baseWidgetId === 'string' ? widgetKeys.get(override.baseWidgetId) ?? null : null
        const key = baseWidget ?? `${readText(override.zone) || 'default'}:${readText(override.widgetKey) || 'widget'}`
        const value = {
            ...Object.fromEntries(Object.entries(override).filter(([field]) => !['id', 'layoutId', 'baseWidgetId'].includes(field))),
            baseWidget
        }
        const list = overridesByLayout.get(layout.key) ?? []
        list.push({ key, value })
        overridesByLayout.set(layout.key, list)
    }

    const items = new Map<string, { label: string; value: unknown }>()
    for (const layout of layouts) {
        if (typeof layout.id !== 'string') continue
        const identity = layoutKeys.get(layout.id)
        if (!identity) continue
        const { baseLayoutId, scopeEntityId, ...layoutValue } = Object.fromEntries(Object.entries(layout).filter(([key]) => key !== 'id'))
        const value = {
            ...layoutValue,
            scope: typeof scopeEntityId === 'string' ? entitiesById.get(scopeEntityId)?.codename ?? 'unresolved' : 'global',
            baseLayout: typeof baseLayoutId === 'string' ? layoutKeys.get(baseLayoutId)?.key ?? null : null,
            widgets: (widgetsByLayout.get(identity.key) ?? []).sort((left, right) =>
                String((left as { key: string }).key).localeCompare(String((right as { key: string }).key), 'en')
            ),
            overrides: (overridesByLayout.get(identity.key) ?? []).sort((left, right) =>
                String((left as { key: string }).key).localeCompare(String((right as { key: string }).key), 'en')
            )
        }
        items.set(identity.key, { label: identity.label, value })
    }
    return items
}

export const buildMetahubSourceUpdateImpact = (
    beforeValue: unknown,
    afterValue: unknown,
    expectedMetahubId: string
): MetahubSourceUpdateImpact => {
    const before = requireSnapshot(beforeValue, expectedMetahubId)
    const after = requireSnapshot(afterValue, expectedMetahubId)
    const beforeEntities = collectEntities(before)
    const afterEntities = collectEntities(after)
    const entities = makeCategory(beforeEntities.items, afterEntities.items)
    const beforeFields = collectFields(before)
    const afterFields = collectFields(after)
    const fields = makeCategory(beforeFields, afterFields)
    const seedRecords = makeCategory(collectRecords(before, beforeEntities.entitiesById), collectRecords(after, afterEntities.entitiesById))
    const modules = makeCategory(
        collectNamedItems(before.modules, 'codename', 'codename'),
        collectNamedItems(after.modules, 'codename', 'codename')
    )
    const layouts = makeCategory(collectLayouts(before, beforeEntities.entitiesById), collectLayouts(after, afterEntities.entitiesById))
    const hasDestructiveFieldChanges = [...afterFields.entries()].some(([key, next]) => {
        const previous = beforeFields.get(key)?.value
        const nextValue = next.value
        if (!isRecord(nextValue)) return false
        if (!previous) return nextValue.isRequired === true
        if (!isRecord(previous)) return false
        return (
            previous.dataType !== nextValue.dataType ||
            (previous.isRequired !== true && nextValue.isRequired === true) ||
            (previous.targetEntityId ?? null) !== (nextValue.targetEntityId ?? null) ||
            (previous.targetEntityKind ?? null) !== (nextValue.targetEntityKind ?? null)
        )
    })
    const hasDestructiveChanges = entities.removed > 0 || fields.removed > 0 || hasDestructiveFieldChanges

    return {
        entities,
        fields,
        seedRecords,
        modules,
        layouts,
        runtimeData: hasDestructiveChanges ? 'destructive_schema_changes' : 'preserved_until_application_sync',
        localSettings: 'preserved'
    }
}
