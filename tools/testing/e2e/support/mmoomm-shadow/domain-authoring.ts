import type { Page } from '@playwright/test'
import { createRecord } from '../backend/api-session.mjs'
import type { ApiContext } from '../mmoomm-app-export/shared'
import {
    createObjectComponentsThroughBrowser,
    createStandardEntityThroughBrowser,
    resolveObjectIdByCodename,
    resolveSeedEnumerationReferences
} from '../mmoomm-app-export/metahub-authoring'
import type { DomainObjectDefinition, DomainSeedRowDefinition } from './types'

type PlannedDomainObjectIds = { objectIds: Record<string, string> }

/** Creates all planned domain objects before their components so cross-object refs can resolve. */
export const createDomainObjectsThroughBrowser = async (
    page: Page,
    api: ApiContext,
    metahubId: string,
    objects: DomainObjectDefinition[]
): Promise<PlannedDomainObjectIds> => {
    const plannedCodenames = new Set<string>()
    for (const object of objects) {
        if (plannedCodenames.has(object.codename)) throw new Error(`Domain object ${object.codename} was planned twice`)
        plannedCodenames.add(object.codename)
    }

    const objectIds = new Map<string, string>()
    for (const object of objects) {
        const objectId = await createStandardEntityThroughBrowser(page, metahubId, 'object', {
            name: object.name.en,
            codename: object.codename,
            localizedName: object.name
        })
        objectIds.set(object.codename, objectId)
    }
    for (const object of objects) {
        const objectId = objectIds.get(object.codename)
        if (!objectId) throw new Error(`Domain object ${object.codename} was not created`)
        await createObjectComponentsThroughBrowser(page, api, metahubId, objectId, object.components)
    }
    return { objectIds: Object.fromEntries(objectIds) }
}

const DOMAIN_ROW_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const domainRowIdentity = (objectCodename: string, key: string): string => JSON.stringify([objectCodename, key])

const resolveDomainSeedObjectReferences = (value: unknown, earlierRows: ReadonlyMap<string, string>, path = 'data'): unknown => {
    if (Array.isArray(value)) return value.map((entry, index) => resolveDomainSeedObjectReferences(entry, earlierRows, `${path}[${index}]`))
    if (!value || typeof value !== 'object') return value

    const item = value as Record<string, unknown>
    if (Object.prototype.hasOwnProperty.call(item, '$objectRef')) {
        const reference = item.$objectRef
        if (
            Object.keys(item).length !== 1 ||
            !reference ||
            typeof reference !== 'object' ||
            Array.isArray(reference) ||
            Object.keys(reference).length !== 2 ||
            typeof (reference as Record<string, unknown>).objectCodename !== 'string' ||
            typeof (reference as Record<string, unknown>).key !== 'string'
        ) {
            throw new Error(`Malformed object reference at ${path}`)
        }
        const { objectCodename, key } = reference as { objectCodename: string; key: string }
        const rowId = earlierRows.get(domainRowIdentity(objectCodename, key))
        if (!rowId) throw new Error(`Object reference ${objectCodename}/${key} at ${path} must target an earlier seeded row`)
        return rowId
    }

    return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [key, resolveDomainSeedObjectReferences(entry, earlierRows, `${path}.${key}`)])
    )
}

/** Seeds domain rows in plan order and resolves each object reference to an earlier row UUID. */
export const seedDomainRowsThroughApi = async (api: ApiContext, metahubId: string, rows: DomainSeedRowDefinition[]): Promise<void> => {
    const plannedKeysByObject = new Map<string, Set<string>>()
    for (const row of rows) {
        const keys = plannedKeysByObject.get(row.objectCodename) ?? new Set<string>()
        if (keys.has(row.key)) throw new Error(`Domain seed row key ${row.key} is duplicated for ${row.objectCodename}`)
        keys.add(row.key)
        plannedKeysByObject.set(row.objectCodename, keys)
    }

    const objectIds = new Map<string, string>()
    const earlierRows = new Map<string, string>()
    const enumerationReferenceCache = new Map<string, string>()

    for (const row of rows) {
        let objectId = objectIds.get(row.objectCodename)
        if (!objectId) {
            objectId = await resolveObjectIdByCodename(api, metahubId, row.objectCodename)
            objectIds.set(row.objectCodename, objectId)
        }

        const withEnumerationIds = await resolveSeedEnumerationReferences(api, metahubId, row.data, enumerationReferenceCache)
        const data = resolveDomainSeedObjectReferences(withEnumerationIds, earlierRows)
        let created: unknown
        try {
            created = await createRecord(api, metahubId, objectId, { data })
        } catch (error) {
            throw new Error(
                `Seeding planned domain row ${row.objectCodename}/${row.key} failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            )
        }
        const createdRecord = created && typeof created === 'object' ? (created as Record<string, unknown>) : undefined
        const recordId = createdRecord?.id ?? (createdRecord?.data as Record<string, unknown> | undefined)?.id
        if (typeof recordId !== 'string' || !DOMAIN_ROW_UUID_PATTERN.test(recordId)) {
            throw new Error(`Seeding planned domain row ${row.objectCodename}/${row.key} did not return a UUID`)
        }
        earlierRows.set(domainRowIdentity(row.objectCodename, row.key), recordId)
    }
}
