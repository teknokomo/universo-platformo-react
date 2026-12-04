import {
    ID_PATTERN,
    SCRIPT_NAME_PATTERN,
    type JsonRecord,
    type SourceInventory,
    array,
    assertKeys,
    boolean,
    codename,
    fail,
    integer,
    literal,
    localized,
    record,
    source,
    stringArray,
    text,
    unique
} from './validation-core'

export const assertModules = (params: JsonRecord, path: string, inventory: SourceInventory): void => {
    const modules = array(params.modules, `${path}.modules`, true)
    const codenames: string[] = []
    modules.forEach((entry, index) => {
        const itemPath = `${path}.modules[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['codename', 'name', 'role', 'scope', 'capabilities', 'source'])
        codenames.push(codename(item.codename, `${itemPath}.codename`))
        localized(item.name, `${itemPath}.name`)
        if (item.role !== 'module' && item.role !== 'library') fail(`${itemPath}.role`, 'unknown runtime module role')
        if (item.scope !== 'metahub' && item.scope !== 'general') fail(`${itemPath}.scope`, 'unknown runtime module scope')
        if (item.scope === 'general' && item.role !== 'library') {
            fail(`${itemPath}.scope`, 'general runtime modules must use the library role')
        }
        stringArray(item.capabilities, `${itemPath}.capabilities`, { max: 128 })
        source(item.source, `${itemPath}.source`, true, inventory)
    })
    unique(codenames, `${path}.modules.codename`)
}

const assertLayoutBehaviorConfig = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['objectBehavior'])
    const behavior = record(item.objectBehavior, `${path}.objectBehavior`)
    assertKeys(behavior, `${path}.objectBehavior`, ['showCreateButton'])
    literal(behavior.showCreateButton, false, `${path}.objectBehavior.showCreateButton`)
}

export const assertLayouts = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['baseLayout', 'scopedLayouts'])
    const base = record(params.baseLayout, `${path}.baseLayout`)
    assertKeys(base, `${path}.baseLayout`, ['key', 'name', 'isDefault'])
    literal(base.key, 'default', `${path}.baseLayout.key`)
    localized(base.name, `${path}.baseLayout.name`)
    literal(base.isDefault, true, `${path}.baseLayout.isDefault`)
    const layouts = array(params.scopedLayouts, `${path}.scopedLayouts`, true)
    const keys: string[] = []
    layouts.forEach((entry, index) => {
        const itemPath = `${path}.scopedLayouts[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['key', 'name', 'scopeObjectCodename', 'behaviorConfig'])
        keys.push(text(item.key, `${itemPath}.key`, { pattern: ID_PATTERN }))
        localized(item.name, `${itemPath}.name`)
        codename(item.scopeObjectCodename, `${itemPath}.scopeObjectCodename`)
        assertLayoutBehaviorConfig(item.behaviorConfig, `${itemPath}.behaviorConfig`)
    })
    unique(keys, `${path}.scopedLayouts.key`)
}

export const assertRuntimeLayout = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['baseLayoutKey', 'welcome', 'widgets'])
    literal(params.baseLayoutKey, 'default', `${path}.baseLayoutKey`)
    const welcome = record(params.welcome, `${path}.welcome`)
    assertKeys(welcome, `${path}.welcome`, ['layoutKey', 'title', 'text', 'behaviorConfig'])
    text(welcome.layoutKey, `${path}.welcome.layoutKey`, { pattern: ID_PATTERN })
    localized(welcome.title, `${path}.welcome.title`)
    text(welcome.text, `${path}.welcome.text`, { max: 16_384 })
    assertLayoutBehaviorConfig(welcome.behaviorConfig, `${path}.welcome.behaviorConfig`)
    const widgets = array(params.widgets, `${path}.widgets`, true)
    const layoutKeys: string[] = []
    widgets.forEach((entry, index) => {
        const itemPath = `${path}.widgets[${index}]`
        const item = record(entry, itemPath)
        assertKeys(
            item,
            itemPath,
            ['layoutKey', 'widgetKey', 'title', 'projectCodename', 'sceneCodename', 'realtimeServerModuleCodename'],
            ['layoutKey', 'widgetKey', 'title', 'projectCodename', 'sceneCodename']
        )
        layoutKeys.push(text(item.layoutKey, `${itemPath}.layoutKey`, { pattern: ID_PATTERN }))
        literal(item.widgetKey, 'playcanvas-canvas', `${itemPath}.widgetKey`)
        localized(item.title, `${itemPath}.title`)
        codename(item.projectCodename, `${itemPath}.projectCodename`)
        codename(item.sceneCodename, `${itemPath}.sceneCodename`)
        if (item.realtimeServerModuleCodename !== undefined) {
            codename(item.realtimeServerModuleCodename, `${itemPath}.realtimeServerModuleCodename`)
        }
    })
    unique(layoutKeys, `${path}.widgets.layoutKey`)
}

export const assertPublication = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['publication', 'application', 'createConnectorSchema'])
    const publication = record(params.publication, `${path}.publication`)
    assertKeys(publication, `${path}.publication`, ['key', 'name'])
    text(publication.key, `${path}.publication.key`, { pattern: ID_PATTERN })
    localized(publication.name, `${path}.publication.name`)
    const application = record(params.application, `${path}.application`)
    assertKeys(application, `${path}.application`, ['key', 'name'])
    text(application.key, `${path}.application.key`, { pattern: ID_PATTERN })
    localized(application.name, `${path}.application.name`)
    if (publication.key === application.key) fail(`${path}.application.key`, 'must differ from the publication key')
    literal(params.createConnectorSchema, true, `${path}.createConnectorSchema`)
}

const assertViewports = (value: unknown, path: string): void => {
    const viewports = array(value, path, true)
    if (viewports.length > 12) fail(path, 'viewport matrix exceeds 12 entries')
    const names: string[] = []
    viewports.forEach((entry, index) => {
        const itemPath = `${path}[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['name', 'width', 'height'])
        names.push(text(item.name, `${itemPath}.name`, { pattern: ID_PATTERN }))
        integer(item.width, `${path}[${index}].width`, 320, 7680)
        integer(item.height, `${path}[${index}].height`, 320, 4320)
    })
    unique(names, `${path}.name`)
}

export const assertVerify = (params: JsonRecord, path: string): void => {
    const projects = array(params.projects, `${path}.projects`, true)
    const codenames: string[] = []
    projects.forEach((entry, index) => {
        const itemPath = `${path}.projects[${index}]`
        const item = record(entry, itemPath)
        assertKeys(
            item,
            itemPath,
            ['projectCodename', 'expectedScriptNames', 'expectNoScripts'],
            ['projectCodename', 'expectedScriptNames']
        )
        codenames.push(codename(item.projectCodename, `${itemPath}.projectCodename`))
        const names = array(item.expectedScriptNames, `${itemPath}.expectedScriptNames`).map((name, nameIndex) =>
            text(name, `${itemPath}.expectedScriptNames[${nameIndex}]`, { pattern: SCRIPT_NAME_PATTERN })
        )
        unique(names, `${itemPath}.expectedScriptNames`)
        if (item.expectNoScripts !== undefined) boolean(item.expectNoScripts, `${itemPath}.expectNoScripts`)
        if (item.expectNoScripts === true && names.length > 0)
            fail(`${itemPath}.expectedScriptNames`, 'must be empty when expectNoScripts is true')
    })
    unique(codenames, `${path}.projects.projectCodename`)
    integer(params.scopedLayoutCount, `${path}.scopedLayoutCount`, 0, 100)
    assertViewports(params.viewports, `${path}.viewports`)
}

export const assertExport = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['format', 'include', 'snapshotOwner'])
    literal(params.format, 'platformo-shadow-export-v1', `${path}.format`)
    const include = array(params.include, `${path}.include`)
    const expected = ['metahub', 'snapshot']
    if (include.length !== expected.length || include.some((entry, index) => entry !== expected[index])) {
        fail(`${path}.include`, 'must contain exactly metahub, snapshot in order')
    }
    literal(params.snapshotOwner, 'platformo', `${path}.snapshotOwner`)
}
