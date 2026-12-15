import {
    CODENAME_PATTERN,
    ID_PATTERN,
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
    numberValue,
    record,
    source,
    stringArray,
    text,
    unique
} from './validation-core'

const assertComponent = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['codename', 'dataType', 'precision', 'scale', 'required', 'serverOwned', 'ref'], ['codename', 'dataType'])
    codename(item.codename, `${path}.codename`)
    if (!['STRING', 'NUMBER', 'DATE', 'BOOLEAN', 'REF'].includes(String(item.dataType))) {
        fail(`${path}.dataType`, 'unknown economy component data type')
    }
    if (item.precision !== undefined) {
        if (item.dataType !== 'NUMBER') fail(`${path}.precision`, 'is only valid for NUMBER components')
        integer(item.precision, `${path}.precision`, 1, 15)
    }
    if (item.scale !== undefined) {
        if (item.dataType !== 'NUMBER') fail(`${path}.scale`, 'is only valid for NUMBER components')
        integer(item.scale, `${path}.scale`, 0, 18)
        const precision = typeof item.precision === 'number' ? item.precision : 10
        if (item.scale > precision - 1) fail(`${path}.scale`, 'must be at most one less than precision')
    }
    if (item.required !== undefined) boolean(item.required, `${path}.required`)
    if (item.serverOwned !== undefined) boolean(item.serverOwned, `${path}.serverOwned`)
    if (item.dataType === 'REF') {
        const ref = record(item.ref, `${path}.ref`)
        assertKeys(ref, `${path}.ref`, ['kind', 'codename'])
        if (ref.kind !== 'object' && ref.kind !== 'enumeration') fail(`${path}.ref.kind`, 'expected object or enumeration')
        codename(ref.codename, `${path}.ref.codename`)
    } else if (item.ref !== undefined) {
        fail(`${path}.ref`, 'is only valid for REF components')
    }
}

export const assertComponents = (value: unknown, path: string): void => {
    const components = array(value, path, true)
    const codenames: string[] = []
    components.forEach((entry, index) => {
        assertComponent(entry, `${path}[${index}]`)
        codenames.push(codename(record(entry, `${path}[${index}]`).codename, `${path}[${index}].codename`))
    })
    unique(codenames, `${path}.codename`)
}

const assertEconomyObject = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['codename', 'name', 'recordAccess', 'components'], ['codename', 'name', 'components'])
    codename(item.codename, `${path}.codename`)
    localized(item.name, `${path}.name`)
    assertComponents(item.components, `${path}.components`)
    if (item.recordAccess !== undefined) {
        const access = record(item.recordAccess, `${path}.recordAccess`)
        assertKeys(access, `${path}.recordAccess`, ['mode', 'ownerColumnName'])
        literal(access.mode, 'ownerOnly', `${path}.recordAccess.mode`)
        text(access.ownerColumnName, `${path}.recordAccess.ownerColumnName`, { max: 128 })
    }
}

export const assertEconomyObjects = (params: JsonRecord, path: string): void => {
    const objects = array(params.objects, `${path}.objects`, true)
    const codenames: string[] = []
    objects.forEach((entry, index) => {
        assertEconomyObject(entry, `${path}.objects[${index}]`)
        codenames.push(codename(record(entry, `${path}.objects[${index}]`).codename, `${path}.objects[${index}].codename`))
    })
    unique(codenames, `${path}.objects.codename`)
}

const assertLedgerRegister = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['codename', 'name', 'components', 'fieldRoles', 'projections'])
    codename(item.codename, `${path}.codename`)
    localized(item.name, `${path}.name`)
    assertComponents(item.components, `${path}.components`)
    const componentCodenames = new Set((item.components as JsonRecord[]).map((component) => String(component.codename)))
    const roles = array(item.fieldRoles, `${path}.fieldRoles`, true)
    const roleFields: string[] = []
    roles.forEach((entry, index) => {
        const rolePath = `${path}.fieldRoles[${index}]`
        const role = record(entry, rolePath)
        assertKeys(role, rolePath, ['fieldCodename', 'role', 'aggregate'], ['fieldCodename', 'role'])
        const fieldCodename = codename(role.fieldCodename, `${rolePath}.fieldCodename`)
        if (!componentCodenames.has(fieldCodename)) fail(`${rolePath}.fieldCodename`, 'must reference a register component')
        roleFields.push(fieldCodename)
        if (!['dimension', 'resource', 'component'].includes(String(role.role))) fail(`${rolePath}.role`, 'unknown ledger field role')
        if (role.aggregate !== undefined) literal(role.aggregate, 'sum', `${rolePath}.aggregate`)
    })
    unique(roleFields, `${path}.fieldRoles.fieldCodename`)
    const projections = array(item.projections, `${path}.projections`, true)
    const projectionCodenames: string[] = []
    projections.forEach((entry, index) => {
        const projectionPath = `${path}.projections[${index}]`
        const projection = record(entry, projectionPath)
        assertKeys(projection, projectionPath, ['codename', 'kind', 'dimensions', 'resources'])
        projectionCodenames.push(codename(projection.codename, `${projectionPath}.codename`))
        if (projection.kind !== 'balance' && projection.kind !== 'turnover') {
            fail(`${projectionPath}.kind`, 'expected balance or turnover')
        }
        for (const key of ['dimensions', 'resources'] as const) {
            const fields = stringArray(projection[key], `${projectionPath}.${key}`, { nonEmpty: true, pattern: CODENAME_PATTERN })
            for (const field of fields) {
                if (!componentCodenames.has(field)) fail(`${projectionPath}.${key}`, `references unknown component ${field}`)
            }
        }
    })
    unique(projectionCodenames, `${path}.projections.codename`)
}

export const assertRegisters = (params: JsonRecord, path: string): void => {
    const registers = array(params.registers, `${path}.registers`, true)
    const codenames: string[] = []
    registers.forEach((entry, index) => {
        assertLedgerRegister(entry, `${path}.registers[${index}]`)
        codenames.push(codename(record(entry, `${path}.registers[${index}]`).codename, `${path}.registers[${index}].codename`))
    })
    unique(codenames, `${path}.registers.codename`)
}

export const assertOperationBehavior = (params: JsonRecord, path: string): void => {
    const behavior = record(params.behavior, `${path}.behavior`)
    assertKeys(behavior, `${path}.behavior`, [
        'objectCodename',
        'mode',
        'postingMode',
        'moduleCodename',
        'targetLedgers',
        'lifecycleStates',
        'recordNumberPrefix',
        'effectiveDateFieldCodename',
        'immutability'
    ])
    codename(behavior.objectCodename, `${path}.behavior.objectCodename`)
    literal(behavior.mode, 'transactional', `${path}.behavior.mode`)
    literal(behavior.postingMode, 'manual', `${path}.behavior.postingMode`)
    text(behavior.moduleCodename, `${path}.behavior.moduleCodename`, { pattern: ID_PATTERN })
    stringArray(behavior.targetLedgers, `${path}.behavior.targetLedgers`, { nonEmpty: true, pattern: CODENAME_PATTERN })
    const states = array(behavior.lifecycleStates, `${path}.behavior.lifecycleStates`, true)
    const stateCodenames: string[] = []
    let initialStates = 0
    states.forEach((entry, index) => {
        const statePath = `${path}.behavior.lifecycleStates[${index}]`
        const state = record(entry, statePath)
        assertKeys(state, statePath, ['codename', 'isInitial'])
        stateCodenames.push(codename(state.codename, `${statePath}.codename`))
        if (boolean(state.isInitial, `${statePath}.isInitial`)) initialStates += 1
    })
    unique(stateCodenames, `${path}.behavior.lifecycleStates.codename`)
    if (initialStates !== 1) fail(`${path}.behavior.lifecycleStates`, 'must declare exactly one initial state')
    text(behavior.recordNumberPrefix, `${path}.behavior.recordNumberPrefix`, { max: 32 })
    codename(behavior.effectiveDateFieldCodename, `${path}.behavior.effectiveDateFieldCodename`)
    literal(behavior.immutability, 'posted', `${path}.behavior.immutability`)
}

const assertEnumerationReference = (value: unknown, path: string): void => {
    const item = record(value, path)
    assertKeys(item, path, ['enumerationCodename', 'valueCodename'])
    codename(item.enumerationCodename, `${path}.enumerationCodename`)
    codename(item.valueCodename, `${path}.valueCodename`)
}

const assertSeedEnumerationReferences = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
        value.forEach((entry, index) => assertSeedEnumerationReferences(entry, `${path}[${index}]`))
        return
    }
    if (!value || typeof value !== 'object') return
    const item = value as JsonRecord
    if (Object.prototype.hasOwnProperty.call(item, 'enumerationCodename') || Object.prototype.hasOwnProperty.call(item, 'valueCodename')) {
        assertEnumerationReference(item, path)
    }
    Object.entries(item).forEach(([key, entry]) => assertSeedEnumerationReferences(entry, `${path}.${key}`))
}

export const assertEconomyRows = (params: JsonRecord, path: string): void => {
    const rows = array(params.rows, `${path}.rows`, true)
    const keys: string[] = []
    rows.forEach((entry, index) => {
        const itemPath = `${path}.rows[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, ['objectCodename', 'key', 'data'])
        codename(item.objectCodename, `${itemPath}.objectCodename`)
        keys.push(text(item.key, `${itemPath}.key`, { max: 160, pattern: ID_PATTERN }))
        const data = record(item.data, `${itemPath}.data`)
        if (Object.keys(data).length === 0) fail(`${itemPath}.data`, 'must not be empty')
        assertSeedEnumerationReferences(data, `${itemPath}.data`)
    })
    unique(keys, `${path}.rows.key`)
}

export const assertMiningObjects = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['object'])
    assertEconomyObject(params.object, `${path}.object`)
}

export const assertAsteroidRows = (params: JsonRecord, path: string): void => {
    codename(params.objectCodename, `${path}.objectCodename`)
    const rows = array(params.rows, `${path}.rows`, true)
    const codes: string[] = []
    rows.forEach((entry, index) => {
        const itemPath = `${path}.rows[${index}]`
        const item = record(entry, itemPath)
        assertKeys(item, itemPath, [
            'Code',
            'Name',
            'ResourceCode',
            'PositionX',
            'PositionY',
            'PositionZ',
            'Scale',
            'TotalQuantityKg',
            'RemainingQuantityKg',
            'Status',
            'VisualVariant',
            'ChunkMinKg',
            'ChunkMaxKg'
        ])
        codes.push(text(item.Code, `${itemPath}.Code`, { max: 128 }))
        text(item.Name, `${itemPath}.Name`, { max: 256 })
        text(item.ResourceCode, `${itemPath}.ResourceCode`, { max: 128 })
        for (const key of [
            'PositionX',
            'PositionY',
            'PositionZ',
            'Scale',
            'TotalQuantityKg',
            'RemainingQuantityKg',
            'VisualVariant',
            'ChunkMinKg',
            'ChunkMaxKg'
        ] as const) {
            numberValue(item[key], `${itemPath}.${key}`)
        }
        assertEnumerationReference(item.Status, `${itemPath}.Status`)
    })
    unique(codes, `${path}.rows.Code`)
}

export const assertPostingModule = (params: JsonRecord, path: string, inventory: SourceInventory): void => {
    assertKeys(params, path, ['codename', 'name', 'role', 'scope', 'capabilities', 'attachedToObjectCodename', 'source'])
    codename(params.codename, `${path}.codename`)
    localized(params.name, `${path}.name`)
    literal(params.role, 'module', `${path}.role`)
    literal(params.scope, 'metahub', `${path}.scope`)
    stringArray(params.capabilities, `${path}.capabilities`, { max: 128 })
    codename(params.attachedToObjectCodename, `${path}.attachedToObjectCodename`)
    source(params.source, `${path}.source`, true, inventory)
}
