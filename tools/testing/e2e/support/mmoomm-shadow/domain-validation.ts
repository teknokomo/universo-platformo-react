import {
    ID_PATTERN,
    SHADOW_PLAN_LIMITS,
    type JsonRecord,
    array,
    assertKeys,
    codename,
    fail,
    localized,
    numberValue,
    record,
    text,
    unique
} from './validation-core'
import { assertComponents } from './economy-validation'
import type { DomainObjectDefinition, DomainSeedRowDefinition, EconomyComponentDefinition } from './types'

/** A validated object-row or enumeration-value reference leaf in seed data. */
export type DomainSeedTypedReference =
    | { kind: 'object'; objectCodename: string; key: string }
    | { kind: 'enumeration'; enumerationCodename: string; valueCodename: string }

/** Visits nested typed leaves and rejects malformed reference objects. */
export const visitDomainSeedReferences = (
    value: unknown,
    path: string,
    visit: (reference: DomainSeedTypedReference, path: string) => void
): void => {
    if (Array.isArray(value)) {
        value.forEach((entry, index) => visitDomainSeedReferences(entry, `${path}[${index}]`, visit))
        return
    }
    if (!value || typeof value !== 'object') return

    const item = value as JsonRecord
    if (Object.prototype.hasOwnProperty.call(item, '$objectRef')) {
        assertKeys(item, path, ['$objectRef'])
        const referencePath = `${path}.$objectRef`
        const reference = record(item.$objectRef, referencePath)
        assertKeys(reference, referencePath, ['objectCodename', 'key'])
        visit(
            {
                kind: 'object',
                objectCodename: codename(reference.objectCodename, `${referencePath}.objectCodename`),
                key: text(reference.key, `${referencePath}.key`, { max: 160, pattern: ID_PATTERN })
            },
            referencePath
        )
        return
    }

    const hasEnumerationReferenceField =
        Object.prototype.hasOwnProperty.call(item, 'enumerationCodename') || Object.prototype.hasOwnProperty.call(item, 'valueCodename')
    if (hasEnumerationReferenceField) {
        assertKeys(item, path, ['enumerationCodename', 'valueCodename'])
        visit(
            {
                kind: 'enumeration',
                enumerationCodename: codename(item.enumerationCodename, `${path}.enumerationCodename`),
                valueCodename: codename(item.valueCodename, `${path}.valueCodename`)
            },
            path
        )
        return
    }

    Object.entries(item).forEach(([key, entry]) => visitDomainSeedReferences(entry, `${path}.${key}`, visit))
}

export const assertDomainObjects = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['objects'])
    const objects = array(params.objects, `${path}.objects`)
    const codenames: string[] = []
    objects.forEach((entry, index) => {
        const objectPath = `${path}.objects[${index}]`
        const object = record(entry, objectPath)
        assertKeys(object, objectPath, ['codename', 'name', 'components'])
        codenames.push(codename(object.codename, `${objectPath}.codename`))
        localized(object.name, `${objectPath}.name`)
        assertComponents(object.components, `${objectPath}.components`)
    })
    unique(codenames, `${path}.objects.codename`)
}

export const assertDomainRows = (params: JsonRecord, path: string): void => {
    assertKeys(params, path, ['rows'])
    const rows = array(params.rows, `${path}.rows`)
    const keysByObject = new Map<string, Set<string>>()
    rows.forEach((entry, index) => {
        const rowPath = `${path}.rows[${index}]`
        const row = record(entry, rowPath)
        assertKeys(row, rowPath, ['objectCodename', 'key', 'data'])
        const objectCodename = codename(row.objectCodename, `${rowPath}.objectCodename`)
        const key = text(row.key, `${rowPath}.key`, { max: 160, pattern: ID_PATTERN })
        const keys = keysByObject.get(objectCodename) ?? new Set<string>()
        if (keys.has(key)) fail(`${rowPath}.key`, `duplicate key ${key} for object ${objectCodename}`)
        keys.add(key)
        keysByObject.set(objectCodename, keys)
        visitDomainSeedReferences(record(row.data, `${rowPath}.data`), `${rowPath}.data`, () => undefined)
    })
}

const numberScale = (value: number): number => {
    const [coefficient = '', exponentText] = value.toString().toLowerCase().split('e')
    const fractionLength = coefficient.split('.')[1]?.length ?? 0
    const exponent = exponentText === undefined ? 0 : Number(exponentText)
    return Math.max(0, fractionLength - exponent)
}

/** Checks generic seed values against their planned Object components before any authoring API call. */
export const assertDomainRowsMatchObjects = (
    objects: DomainObjectDefinition[],
    rows: DomainSeedRowDefinition[],
    enumerationValues: ReadonlyMap<string, ReadonlySet<string>>,
    path: string
): void => {
    const objectsByCodename = new Map(objects.map((object) => [object.codename, object]))
    const earlierRows = new Set<string>()

    for (const [rowIndex, row] of rows.entries()) {
        const rowPath = `${path}[${rowIndex}]`
        const object = objectsByCodename.get(row.objectCodename)
        if (!object) fail(`${rowPath}.objectCodename`, 'seed rows must target a generic domain Object declared in this plan')

        const data = record(row.data, `${rowPath}.data`)
        const components = new Map<string, EconomyComponentDefinition>(
            object.components.map((component) => [component.codename, component])
        )
        for (const field of Object.keys(data)) {
            if (!components.has(field)) fail(`${rowPath}.data.${field}`, 'seed row field is not a component on its planned Object')
        }

        for (const component of object.components) {
            const fieldPath = `${rowPath}.data.${component.codename}`
            const hasValue = Object.prototype.hasOwnProperty.call(data, component.codename)
            if (component.required === true && !hasValue) fail(fieldPath, 'required Object component is missing from the seed row')
            if (!hasValue) continue

            const value = data[component.codename]
            if (value === null) {
                if (component.required === true) fail(fieldPath, 'required Object component cannot be null')
                continue
            }

            switch (component.dataType) {
                case 'STRING':
                    if (typeof value !== 'string' || value.length > SHADOW_PLAN_LIMITS.maxStringLength) {
                        fail(fieldPath, 'expected a bounded string value for the Object component')
                    }
                    break
                case 'NUMBER': {
                    const numericValue = numberValue(value, fieldPath)
                    if (component.scale !== undefined && numberScale(numericValue) > component.scale) {
                        fail(fieldPath, `number exceeds the declared scale of ${component.scale}`)
                    }
                    if (
                        component.precision !== undefined &&
                        Math.abs(numericValue) >= 10 ** (component.precision - (component.scale ?? 0))
                    ) {
                        fail(fieldPath, `number exceeds the declared precision of ${component.precision}`)
                    }
                    break
                }
                case 'DATE':
                    if (
                        typeof value !== 'string' ||
                        value.length > 128 ||
                        !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value) ||
                        !Number.isFinite(Date.parse(value))
                    ) {
                        fail(fieldPath, 'expected an ISO date or date-time string')
                    }
                    break
                case 'BOOLEAN':
                    if (typeof value !== 'boolean') fail(fieldPath, 'expected a boolean value for the Object component')
                    break
                case 'REF': {
                    if (!component.ref) fail(fieldPath, 'REF component is missing its declared target')
                    if (component.ref.kind === 'object') {
                        const referenceContainer = record(value, fieldPath)
                        assertKeys(referenceContainer, fieldPath, ['$objectRef'])
                        const referencePath = `${fieldPath}.$objectRef`
                        const reference = record(referenceContainer.$objectRef, referencePath)
                        assertKeys(reference, referencePath, ['objectCodename', 'key'])
                        const objectCodename = codename(reference.objectCodename, `${referencePath}.objectCodename`)
                        if (objectCodename !== component.ref.codename) {
                            fail(`${referencePath}.objectCodename`, 'does not match the declared REF target')
                        }
                        const key = text(reference.key, `${referencePath}.key`, { max: 160, pattern: ID_PATTERN })
                        if (!earlierRows.has(JSON.stringify([objectCodename, key]))) {
                            fail(referencePath, 'object references must target an earlier seeded row')
                        }
                    } else {
                        const reference = record(value, fieldPath)
                        assertKeys(reference, fieldPath, ['enumerationCodename', 'valueCodename'])
                        const enumerationCodename = codename(reference.enumerationCodename, `${fieldPath}.enumerationCodename`)
                        const valueCodename = codename(reference.valueCodename, `${fieldPath}.valueCodename`)
                        if (enumerationCodename !== component.ref.codename) {
                            fail(`${fieldPath}.enumerationCodename`, 'does not match the declared REF target')
                        }
                        if (!enumerationValues.get(enumerationCodename)?.has(valueCodename)) {
                            fail(`${fieldPath}.valueCodename`, 'references an unknown planned enumeration value')
                        }
                    }
                    break
                }
            }
        }

        earlierRows.add(JSON.stringify([row.objectCodename, row.key]))
    }
}
