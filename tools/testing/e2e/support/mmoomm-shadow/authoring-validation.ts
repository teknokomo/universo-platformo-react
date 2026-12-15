import {
    CODENAME_PATTERN,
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
    manifest,
    numberValue,
    record,
    sha256,
    sha256ShadowJson,
    source,
    text,
    unique
} from './validation-core'

const MENU_ICONS = new Set([
    'home',
    'analytics',
    'users',
    'tasks',
    'database',
    'folder',
    'apps',
    'dashboard',
    'page',
    'article',
    'school',
    'learning',
    'recent',
    'star',
    'trash',
    'settings',
    'more'
])

export const assertDelete = (params: JsonRecord, path: string): void => {
    const codenames = array(params.codenames, `${path}.codenames`, true).map((entry, index) =>
        text(entry, `${path}.codenames[${index}]`, { pattern: CODENAME_PATTERN })
    )
    const names = array(params.names, `${path}.names`, true).map((entry, index) => localized(entry, `${path}.names[${index}]`))
    if (codenames.length !== names.length) fail(path, 'codenames and names must describe the same metahubs')
    unique(codenames, `${path}.codenames`)
}

export const assertObjectCollections = (params: JsonRecord, path: string): void => {
    const objects = array(params.objects, `${path}.objects`, true)
    const codenames: string[] = []
    objects.forEach((entry, index) => {
        const itemPath = `${path}.objects[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['codename', 'name', 'showInMenu', 'menuIcon'], ['codename', 'name'])
        codenames.push(codename(item.codename, `${itemPath}.codename`))
        localized(item.name, `${itemPath}.name`)
        if (item.showInMenu !== undefined) boolean(item.showInMenu, `${itemPath}.showInMenu`)
        if (item.menuIcon !== undefined) {
            const icon = text(item.menuIcon, `${itemPath}.menuIcon`, { max: 64 })
            if (!MENU_ICONS.has(icon)) fail(`${itemPath}.menuIcon`, 'unknown Platformo navigation icon')
        }
    })
    unique(codenames, `${path}.objects.codename`)
}

export const assertEnumerationDefinition = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['codename', 'name', 'values'])
    codename(item.codename, `${path}.codename`)
    localized(item.name, `${path}.name`)
    const values = array(item.values, `${path}.values`, true)
    const codenames: string[] = []
    let defaultValues = 0
    values.forEach((entry, index) => {
        const itemPath = `${path}.values[${index}]`
        const value = record(entry, itemPath)
        assertKeys(value, itemPath, ['codename', 'name', 'isDefault'])
        codenames.push(codename(value.codename, `${itemPath}.codename`))
        localized(value.name, `${itemPath}.name`)
        if (boolean(value.isDefault, `${itemPath}.isDefault`)) defaultValues += 1
    })
    unique(codenames, `${path}.values.codename`)
    if (defaultValues !== 1) fail(`${path}.values`, 'must declare exactly one default value')
}

export const assertConstantSet = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['codename', 'name', 'values'])
    codename(item.codename, `${path}.codename`)
    localized(item.name, `${path}.name`)
    const values = array(item.values, `${path}.values`, true)
    const codenames: string[] = []
    values.forEach((entry, index) => {
        const itemPath = `${path}.values[${index}]`
        const value = record(entry, itemPath)
        assertKeys(value, itemPath, ['codename', 'name', 'value', 'dataType', 'scale', 'sortOrder'], ['codename', 'name', 'value'])
        codenames.push(codename(value.codename, `${itemPath}.codename`))
        localized(value.name, `${itemPath}.name`)
        if (value.dataType !== undefined && value.dataType !== 'Number' && value.dataType !== 'String') {
            fail(`${itemPath}.dataType`, 'expected Number or String')
        }
        if (value.dataType === 'String') {
            text(value.value, `${itemPath}.value`, { max: 4096 })
        } else {
            numberValue(value.value, `${itemPath}.value`)
        }
        if (value.scale !== undefined) {
            if (value.dataType === 'String') fail(`${itemPath}.scale`, 'is only valid for Number constants')
            integer(value.scale, `${itemPath}.scale`, 0, 18)
        }
        if (value.sortOrder !== undefined) integer(value.sortOrder, `${itemPath}.sortOrder`, 0, 10_000)
    })
    unique(codenames, `${path}.values.codename`)
}

export const assertWelcomePage = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['codename', 'name', 'text'])
    codename(params.codename, `${path}.codename`)
    localized(params.name, `${path}.name`)
    text(params.text, `${path}.text`, { max: 16_384 })
}

export const assertCreateMetahub = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['name', 'description', 'codename', 'template'])
    localized(params.name, `${path}.name`)
    localized(params.description, `${path}.description`)
    text(params.codename, `${path}.codename`, { pattern: CODENAME_PATTERN })
    literal(params.template, 'playcanvas', `${path}.template`)
}

export const assertConnectPackages = (params: JsonRecord, path: string): void => {
    const packages = array(params.packages, `${path}.packages`, true)
    const labels: string[] = []
    packages.forEach((entry, index) => {
        const itemPath = `${path}.packages[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['label', 'packageName', 'version', 'target', 'upstreamVersion'])
        labels.push(text(item.label, `${itemPath}.label`, { max: 256 }))
        text(item.packageName, `${path}.packages[${index}].packageName`, { max: 256 })
        text(item.version, `${path}.packages[${index}].version`, { max: 128 })
        if (item.target !== null) {
            const target = text(item.target, `${path}.packages[${index}].target`, { max: 256 })
            if (target !== 'client' && target !== 'server') fail(`${path}.packages[${index}].target`, 'expected client, server, or null')
        }
        text(item.upstreamVersion, `${path}.packages[${index}].upstreamVersion`, { max: 128 })
    })
    unique(labels, `${path}.packages.label`)
}

export const assertProjects = (params: JsonRecord, path: string, inventory: SourceInventory): void => {
    const projects = array(params.projects, `${path}.projects`, true)
    const codenames: string[] = []
    projects.forEach((entry, index) => {
        const itemPath = `${path}.projects[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['codename', 'name', 'manifest'])
        codenames.push(codename(item.codename, `${itemPath}.codename`))
        localized(item.name, `${path}.projects[${index}].name`)
        manifest(item.manifest, `${path}.projects[${index}].manifest`, inventory)
    })
    unique(codenames, `${path}.projects.codename`)
}

export const assertScenes = (params: JsonRecord, path: string, inventory: SourceInventory): void => {
    const scenes = array(params.scenes, `${path}.scenes`, true)
    const identities: string[] = []
    scenes.forEach((entry, index) => {
        const itemPath = `${path}.scenes[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['projectCodename', 'codename', 'name', 'payloadSchemaVersion', 'source', 'payloadSha256', 'payload'])
        const projectCodename = codename(item.projectCodename, `${itemPath}.projectCodename`)
        const sceneCodename = codename(item.codename, `${itemPath}.codename`)
        identities.push(`${projectCodename}/${sceneCodename}`)
        localized(item.name, `${itemPath}.name`)
        literal(item.payloadSchemaVersion, '1', `${itemPath}.payloadSchemaVersion`)
        source(item.source, `${itemPath}.source`, false, inventory)
        const payload = record(item.payload, `${itemPath}.payload`)
        const payloadHash = sha256(item.payloadSha256, `${itemPath}.payloadSha256`)
        if (sha256ShadowJson(payload) !== payloadHash) {
            fail(`${itemPath}.payloadSha256`, 'does not match the embedded JSON payload')
        }
        const entities = array(payload.entities, `${itemPath}.payload.entities`, true)
        const entityIds: string[] = []
        entities.forEach((entity, entityIndex) => {
            const entityRecord = record(entity, `${itemPath}.payload.entities[${entityIndex}]`)
            entityIds.push(text(entityRecord.id, `${itemPath}.payload.entities[${entityIndex}].id`, { max: 256 }))
            const components = record(entityRecord.components ?? {}, `${itemPath}.payload.entities[${entityIndex}].components`)
            if (Object.prototype.hasOwnProperty.call(components, 'script')) {
                fail(
                    `${itemPath}.payload.entities[${entityIndex}].components.script`,
                    'base authorScene payload must not contain script bindings'
                )
            }
        })
        unique(entityIds, `${itemPath}.payload.entities.id`)
    })
    unique(identities, `${path}.scenes`)
}

export const assertScripts = (params: JsonRecord, path: string, inventory: SourceInventory): void => {
    text(params.projectCodename, `${path}.projectCodename`, { pattern: CODENAME_PATTERN })
    const scripts = array(params.scripts, `${path}.scripts`, true)
    const names: string[] = []
    scripts.forEach((entry, index) => {
        const itemPath = `${path}.scripts[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['assetId', 'scriptName', 'source'])
        text(item.assetId, `${itemPath}.assetId`, { pattern: ID_PATTERN })
        names.push(text(item.scriptName, `${itemPath}.scriptName`, { pattern: SCRIPT_NAME_PATTERN }))
        const descriptor = source(item.source, `${itemPath}.source`, true, inventory)
        if (!descriptor.file.endsWith('.mjs')) fail(`${itemPath}.source.file`, 'script source must use the .mjs artifact contract')
    })
    unique(names, `${path}.scripts.scriptName`)
}

export const assertBindings = (params: JsonRecord, path: string): void => {
    text(params.projectCodename, `${path}.projectCodename`, { pattern: CODENAME_PATTERN })
    text(params.sceneCodename, `${path}.sceneCodename`, { pattern: CODENAME_PATTERN })
    const bindings = array(params.bindings, `${path}.bindings`, true)
    const names: string[] = []
    const entitySortOrders: string[] = []
    bindings.forEach((entry, index) => {
        const itemPath = `${path}.bindings[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['sceneEntityStableId', 'scriptName', 'attributeValues', 'sortOrder', 'enabled'])
        const sceneEntityStableId = text(item.sceneEntityStableId, `${itemPath}.sceneEntityStableId`, { max: 256 })
        names.push(text(item.scriptName, `${itemPath}.scriptName`, { pattern: SCRIPT_NAME_PATTERN }))
        record(item.attributeValues, `${itemPath}.attributeValues`)
        const sortOrder = integer(item.sortOrder, `${itemPath}.sortOrder`, 0, 10_000)
        entitySortOrders.push(`${sceneEntityStableId}:${sortOrder}`)
        boolean(item.enabled, `${itemPath}.enabled`)
    })
    unique(names, `${path}.bindings.scriptName`)
    unique(entitySortOrders, `${path}.bindings.sceneEntityStableId+sortOrder`)
}
