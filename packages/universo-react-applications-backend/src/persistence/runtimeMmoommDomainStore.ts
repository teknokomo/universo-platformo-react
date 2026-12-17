import { qColumn, qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { generateUuidV7, isUuidV7 } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import { runtimeCodenameTextSql, runtimeObjectFilterSql, IDENTIFIER_REGEX } from '../shared/runtimeHelpers'

const META_OBJECTS_TABLE = '_app_objects'
const META_COMPONENTS_TABLE = '_app_components'
const MAX_DOMAIN_LIST_LIMIT = 1_024

export type MmoommDomainField = Readonly<{
    codename: string
    columnName: string
    dataType: string
}>

export type MmoommDomainObject = Readonly<{
    id: string
    codename: string
    tableName: string
    fields: ReadonlyMap<string, MmoommDomainField>
}>

export type MmoommDomainRow = Readonly<{
    id: string
    version: number
    fields: Readonly<Record<string, unknown>>
}>

export type MmoommDomainStoreErrorCode = 'OBJECT_UNAVAILABLE' | 'OBJECT_SCHEMA_INVALID' | 'ROW_NOT_FOUND' | 'ROW_AMBIGUOUS' | 'ROW_CONFLICT'

export class MmoommDomainStoreError extends Error {
    constructor(readonly code: MmoommDomainStoreErrorCode) {
        super(code)
        this.name = 'MmoommDomainStoreError'
    }
}

export interface MmoommDomainStoreOptions {
    executor: DbExecutor
    schemaName: string
    workspaceId: string | null
    workspacesEnabled: boolean
    actorId: string
}

type ObjectMetadataRow = {
    id: string
    codename: string
    table_name: string | null
}

type ComponentMetadataRow = {
    codename: string
    column_name: string
    data_type: string
}

type StoredDomainRow = Record<string, unknown> & {
    id: string
    _upl_version?: number | string | null
}

const quoteField = (field: MmoommDomainField): string => {
    if (!IDENTIFIER_REGEX.test(field.columnName)) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
    return qColumn(field.columnName)
}

const readVersion = (value: unknown): number => {
    const version = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : NaN
    if (!Number.isSafeInteger(version) || version < 1) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
    return version
}

const ensureRecordInput = (values: Readonly<Record<string, unknown>>): void => {
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
    const prototype = Object.getPrototypeOf(values)
    if (prototype !== Object.prototype && prototype !== null) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
}

const activeRowWhere = (tableAlias: string): string => {
    const clauses = [
        `${tableAlias}.${qColumn('_upl_archived')} = false`,
        `${tableAlias}.${qColumn('_upl_deleted')} = false`,
        `${tableAlias}.${qColumn('_app_archived')} = false`,
        `${tableAlias}.${qColumn('_app_deleted')} = false`
    ]
    return clauses.join(' AND ')
}

/**
 * Resolves MMOOMM domain Objects from application metadata and writes their
 * ordinary generated rows. This boundary never creates product-specific DDL.
 */
export const createMmoommDomainStore = (options: MmoommDomainStoreOptions) => {
    const { executor, schemaName, workspaceId, workspacesEnabled, actorId } = options
    if (workspacesEnabled && !workspaceId) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')

    const resolveObject = async (codename: string): Promise<MmoommDomainObject> => {
        const rows = await executor.query<ObjectMetadataRow>(
            `SELECT id, ${runtimeCodenameTextSql('codename')} AS codename, table_name
               FROM ${qSchemaTable(schemaName, META_OBJECTS_TABLE)}
              WHERE ${runtimeObjectFilterSql('kind', 'config')}
                AND ${runtimeCodenameTextSql('codename')} = $1
                AND _upl_archived = false
                AND _upl_deleted = false
                AND _app_archived = false
                AND _app_deleted = false
              ORDER BY id ASC
              LIMIT 2`,
            [codename]
        )
        const object = rows[0]
        if (!object || typeof object.table_name !== 'string' || !IDENTIFIER_REGEX.test(object.table_name) || rows.length !== 1) {
            throw new MmoommDomainStoreError(rows.length > 1 ? 'ROW_AMBIGUOUS' : 'OBJECT_UNAVAILABLE')
        }
        const componentRows = await executor.query<ComponentMetadataRow>(
            `SELECT ${runtimeCodenameTextSql('codename')} AS codename, column_name, data_type
               FROM ${qSchemaTable(schemaName, META_COMPONENTS_TABLE)}
              WHERE object_id = $1
                AND parent_component_id IS NULL
                AND _upl_archived = false
                AND _upl_deleted = false
                AND _app_archived = false
                AND _app_deleted = false
              ORDER BY sort_order ASC, id ASC`,
            [object.id]
        )
        const fields = new Map<string, MmoommDomainField>()
        for (const component of componentRows) {
            if (
                typeof component.codename !== 'string' ||
                !component.codename ||
                typeof component.column_name !== 'string' ||
                !IDENTIFIER_REGEX.test(component.column_name) ||
                typeof component.data_type !== 'string' ||
                fields.has(component.codename)
            ) {
                throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
            }
            fields.set(component.codename, {
                codename: component.codename,
                columnName: component.column_name,
                dataType: component.data_type
            })
        }
        return { id: object.id, codename, tableName: object.table_name, fields }
    }

    const fieldFor = (object: MmoommDomainObject, codename: string): MmoommDomainField => {
        const field = object.fields.get(codename)
        if (!field) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        quoteField(field)
        return field
    }

    const mapRow = (object: MmoommDomainObject, row: StoredDomainRow): MmoommDomainRow => {
        if (!isUuidV7(row.id)) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        const fields: Record<string, unknown> = Object.create(null)
        for (const [codename, field] of object.fields) fields[codename] = row[field.columnName]
        return { id: row.id, version: readVersion(row._upl_version), fields }
    }

    const rowScope = (alias: string, firstParameterIndex: number): { sql: string; parameters: unknown[] } => {
        const active = activeRowWhere(alias)
        if (!workspacesEnabled) return { sql: active, parameters: [] }
        return {
            sql: `${active} AND ${alias}.${qColumn('workspace_id')} = $${firstParameterIndex}`,
            parameters: [workspaceId]
        }
    }

    const findRows = async (params: {
        object: MmoommDomainObject
        fieldCodename?: string
        fieldValue?: unknown
        rowId?: string
        lock: boolean
        limit?: number
    }): Promise<MmoommDomainRow[]> => {
        if (params.rowId !== undefined && !isUuidV7(params.rowId)) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
        const table = qSchemaTable(schemaName, params.object.tableName)
        const alias = 'domain_row'
        const scope = rowScope(alias, 1)
        const conditions = [scope.sql]
        const values = [...scope.parameters]
        if (params.rowId !== undefined) {
            values.push(params.rowId)
            conditions.push(`${alias}.${qColumn('id')} = $${values.length}`)
        }
        if (params.fieldCodename !== undefined) {
            const field = fieldFor(params.object, params.fieldCodename)
            values.push(params.fieldValue)
            conditions.push(`${alias}.${quoteField(field)} = $${values.length}`)
        }
        const limit = params.limit ?? 2
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        const rows = await executor.query<StoredDomainRow>(
            `SELECT ${alias}.*
               FROM ${table} AS ${alias}
              WHERE ${conditions.join(' AND ')}
              ORDER BY ${alias}.${qColumn('id')} ASC
              LIMIT ${limit}${params.lock ? ' FOR UPDATE' : ''}`,
            values
        )
        return rows.map((row) => mapRow(params.object, row))
    }

    const findById = async (codename: string, rowId: string, lock = true): Promise<MmoommDomainRow> => {
        const object = await resolveObject(codename)
        const rows = await findRows({ object, rowId, lock, limit: 1 })
        if (rows.length !== 1) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
        return rows[0]
    }

    const findByField = async (
        codename: string,
        fieldCodename: string,
        fieldValue: unknown,
        lock = true
    ): Promise<MmoommDomainRow | null> => {
        const object = await resolveObject(codename)
        const rows = await findRows({ object, fieldCodename, fieldValue, lock, limit: 2 })
        if (rows.length > 1) throw new MmoommDomainStoreError('ROW_AMBIGUOUS')
        return rows[0] ?? null
    }

    const listByField = async (params: {
        codename: string
        fieldCodename: string
        fieldValue: unknown
        limit: number
        orderBy?: string
        direction?: 'asc' | 'desc'
    }): Promise<MmoommDomainRow[]> => {
        if (!Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > 500) {
            throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        }
        const object = await resolveObject(params.codename)
        const field = fieldFor(object, params.fieldCodename)
        const orderField = params.orderBy ? fieldFor(object, params.orderBy) : null
        const alias = 'domain_row'
        const scope = rowScope(alias, 1)
        const parameters = [...scope.parameters, params.fieldValue]
        const fieldParameter = parameters.length
        parameters.push(params.limit)
        const orderColumn = orderField ? quoteField(orderField) : qColumn('id')
        const direction = params.direction === 'desc' ? 'DESC' : 'ASC'
        const rows = await executor.query<StoredDomainRow>(
            `SELECT ${alias}.*
               FROM ${qSchemaTable(schemaName, object.tableName)} AS ${alias}
              WHERE ${scope.sql}
                AND ${alias}.${quoteField(field)} = $${fieldParameter}
              ORDER BY ${alias}.${orderColumn} ${direction}, ${alias}.${qColumn('id')} ASC
              LIMIT $${parameters.length}`,
            parameters
        )
        return rows.map((row) => mapRow(object, row))
    }

    const list = async (params: {
        codename: string
        limit: number
        orderBy?: string
        direction?: 'asc' | 'desc'
    }): Promise<MmoommDomainRow[]> => {
        if (!Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > MAX_DOMAIN_LIST_LIMIT) {
            throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        }
        const object = await resolveObject(params.codename)
        const orderField = params.orderBy ? fieldFor(object, params.orderBy) : null
        const alias = 'domain_row'
        const scope = rowScope(alias, 1)
        const parameters = [...scope.parameters, params.limit]
        const orderColumn = orderField ? quoteField(orderField) : qColumn('id')
        const direction = params.direction === 'desc' ? 'DESC' : 'ASC'
        const rows = await executor.query<StoredDomainRow>(
            `SELECT ${alias}.*
               FROM ${qSchemaTable(schemaName, object.tableName)} AS ${alias}
              WHERE ${scope.sql}
              ORDER BY ${alias}.${orderColumn} ${direction}, ${alias}.${qColumn('id')} ASC
              LIMIT $${parameters.length}`,
            parameters
        )
        return rows.map((row) => mapRow(object, row))
    }

    const listOwned = async (params: {
        codename: string
        limit: number
        orderBy?: string
        direction?: 'asc' | 'desc'
    }): Promise<MmoommDomainRow[]> => {
        if (!Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > 500) {
            throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        }
        const object = await resolveObject(params.codename)
        const orderField = params.orderBy ? fieldFor(object, params.orderBy) : null
        const alias = 'domain_row'
        const scope = rowScope(alias, 1)
        const parameters = [...scope.parameters, actorId, params.limit]
        const ownerParameter = scope.parameters.length + 1
        const orderColumn = orderField ? quoteField(orderField) : qColumn('id')
        const direction = params.direction === 'desc' ? 'DESC' : 'ASC'
        const rows = await executor.query<StoredDomainRow>(
            `SELECT ${alias}.*
               FROM ${qSchemaTable(schemaName, object.tableName)} AS ${alias}
              WHERE ${scope.sql}
                AND ${alias}.${qColumn('_upl_created_by')} = $${ownerParameter}
              ORDER BY ${alias}.${orderColumn} ${direction}, ${alias}.${qColumn('id')} ASC
              LIMIT $${parameters.length}`,
            parameters
        )
        return rows.map((row) => mapRow(object, row))
    }

    const sumOwnedField = async (params: {
        codename: string
        sumField: string
        filters: readonly { fieldCodename: string; value: unknown }[]
    }): Promise<number> => {
        if (!Array.isArray(params.filters) || params.filters.length > 5) {
            throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        }
        const object = await resolveObject(params.codename)
        const sumField = fieldFor(object, params.sumField)
        if (sumField.dataType !== 'NUMBER') throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        const alias = 'domain_row'
        const scope = rowScope(alias, 1)
        const parameters = [...scope.parameters, actorId]
        const conditions = [scope.sql, `${alias}.${qColumn('_upl_created_by')} = $${parameters.length}`]
        for (const filter of params.filters) {
            const field = fieldFor(object, filter.fieldCodename)
            parameters.push(filter.value)
            conditions.push(`${alias}.${quoteField(field)} = $${parameters.length}`)
        }
        const rows = await executor.query<{ total: number | string | null }>(
            `SELECT COALESCE(SUM(${alias}.${quoteField(sumField)}), 0) AS total
               FROM ${qSchemaTable(schemaName, object.tableName)} AS ${alias}
              WHERE ${conditions.join(' AND ')}`,
            parameters
        )
        const total = Number(rows[0]?.total ?? 0)
        if (!Number.isFinite(total) || total < 0 || total > Number.MAX_SAFE_INTEGER) {
            throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        }
        return total
    }

    const insert = async (params: {
        codename: string
        values: Readonly<Record<string, unknown>>
        rowId?: string
    }): Promise<MmoommDomainRow> => {
        ensureRecordInput(params.values)
        const rowId = params.rowId ?? generateUuidV7()
        if (!isUuidV7(rowId)) throw new MmoommDomainStoreError('ROW_CONFLICT')
        const object = await resolveObject(params.codename)
        const columns: string[] = []
        const values: unknown[] = []
        const append = (column: string, value: unknown): void => {
            columns.push(qColumn(column))
            values.push(value)
        }
        append('id', rowId)
        for (const [fieldCodename, value] of Object.entries(params.values)) {
            append(fieldFor(object, fieldCodename).columnName, value)
        }
        if (workspacesEnabled && workspaceId) append('workspace_id', workspaceId)
        append('_upl_created_by', actorId)
        const placeholders = values.map((_, index) => `$${index + 1}`)
        const rows = await executor.query<StoredDomainRow>(
            `INSERT INTO ${qSchemaTable(schemaName, object.tableName)} (${columns.join(', ')})
             VALUES (${placeholders.join(', ')})
             RETURNING *`,
            values
        )
        const inserted = rows[0]
        if (!inserted) throw new MmoommDomainStoreError('ROW_CONFLICT')
        return mapRow(object, inserted)
    }

    const update = async (params: {
        codename: string
        rowId: string
        expectedVersion: number
        values: Readonly<Record<string, unknown>>
    }): Promise<MmoommDomainRow> => {
        if (!isUuidV7(params.rowId)) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
        if (!Number.isSafeInteger(params.expectedVersion) || params.expectedVersion < 1) throw new MmoommDomainStoreError('ROW_CONFLICT')
        ensureRecordInput(params.values)
        const object = await resolveObject(params.codename)
        const assignments: string[] = []
        const values: unknown[] = []
        for (const [fieldCodename, value] of Object.entries(params.values)) {
            const field = fieldFor(object, fieldCodename)
            values.push(value)
            assignments.push(`${quoteField(field)} = $${values.length}`)
        }
        if (assignments.length === 0) throw new MmoommDomainStoreError('OBJECT_SCHEMA_INVALID')
        values.push(params.rowId)
        const idParameter = values.length
        values.push(params.expectedVersion)
        const versionParameter = values.length
        values.push(actorId)
        const actorParameter = values.length
        const workspace = workspacesEnabled ? `AND ${qColumn('workspace_id')} = $${actorParameter + 1}` : ''
        if (workspacesEnabled) values.push(workspaceId)
        const rows = await executor.query<StoredDomainRow>(
            `UPDATE ${qSchemaTable(schemaName, object.tableName)}
                SET ${assignments.join(', ')},
                    ${qColumn('_upl_version')} = COALESCE(${qColumn('_upl_version')}, 1) + 1,
                    ${qColumn('_upl_updated_at')} = NOW(),
                    ${qColumn('_upl_updated_by')} = $${actorParameter}
              WHERE ${qColumn('id')} = $${idParameter}
                AND COALESCE(${qColumn('_upl_version')}, 1) = $${versionParameter}
                AND ${qColumn('_upl_archived')} = false
                AND ${qColumn('_upl_deleted')} = false
                AND ${qColumn('_app_archived')} = false
                AND ${qColumn('_app_deleted')} = false
                ${workspace}
              RETURNING *`,
            values
        )
        const updated = rows[0]
        if (!updated) throw new MmoommDomainStoreError('ROW_CONFLICT')
        return mapRow(object, updated)
    }

    return {
        resolveObject,
        findById,
        findByField,
        listByField,
        list,
        listOwned,
        sumOwnedField,
        insert,
        update,
        lockAdvisory: (key: string) => acquireAdvisoryXactLock(executor, key)
    }
}
