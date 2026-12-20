import { qColumn, qSchemaTable } from '@universo-react/database'
import { isCanonicalSchemaName } from '@universo-react/migrations-core'
import { isUuidV7, isValidUuid, type DbExecutor } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import type { ProductRuntimeSuiteDataTransferStorageBinding } from '../realtime/productRuntimeAdapterTypes'
import { IDENTIFIER_REGEX, runtimeCodenameTextSql, runtimeObjectFilterSql } from '../shared/runtimeHelpers'

const META_OBJECTS_TABLE = '_app_objects'
const META_COMPONENTS_TABLE = '_app_components'
const MAX_PROFILE_STATE_BYTES = 256 * 1024

type FieldMetadata = Readonly<{ codename: string; columnName: string; dataType: string }>
type ObjectMetadata = Readonly<{ id: string; tableName: string; fields: ReadonlyMap<string, FieldMetadata> }>

export type SuiteArchiveImportDataTransferTargetRow = Readonly<{
    id: string
    version: number
    ownerUserId: string
    revision: number
    stateJson: string
}>

export type SuiteArchiveImportDataTransferStoreErrorCode =
    | 'OBJECT_UNAVAILABLE'
    | 'OBJECT_SCHEMA_INVALID'
    | 'TARGET_ROW_AMBIGUOUS'
    | 'TARGET_ROW_CONFLICT'

export class SuiteArchiveImportDataTransferStoreError extends Error {
    constructor(readonly code: SuiteArchiveImportDataTransferStoreErrorCode) {
        super(code)
        this.name = 'SuiteArchiveImportDataTransferStoreError'
    }
}

type ObjectMetadataRow = { id: string; table_name: string | null }
type ComponentMetadataRow = { codename: string; column_name: string; data_type: string }
type TargetRow = Record<string, unknown> & { id: string; _upl_version?: number | string | null }

const activeRowWhere = (alias: string): string =>
    [
        `${alias}.${qColumn('_upl_archived')} = false`,
        `${alias}.${qColumn('_upl_deleted')} = false`,
        `${alias}.${qColumn('_app_archived')} = false`,
        `${alias}.${qColumn('_app_deleted')} = false`
    ].join(' AND ')

const parseRevision = (value: unknown): number => {
    const revision = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : NaN
    if (!Number.isSafeInteger(revision) || revision < 0) throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
    return revision
}

const parseRowVersion = (value: unknown): number => {
    const version = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : NaN
    if (!Number.isSafeInteger(version) || version < 1) throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
    return version
}

const assertProfileState = (value: unknown): string => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_PROFILE_STATE_BYTES) {
        throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
    }
    return value
}

export interface SuiteArchiveImportDataTransferObjectStoreOptions {
    readonly executor: DbExecutor
    readonly schemaName: string
    readonly actorUserId: string
    readonly storageBinding: ProductRuntimeSuiteDataTransferStorageBinding
}

/** Resolves one trusted generated Object and applies owner-scoped profile writes inside the caller transaction. */
export const createSuiteArchiveImportDataTransferObjectStore = (options: SuiteArchiveImportDataTransferObjectStoreOptions) => {
    if (!isValidUuid(options.actorUserId)) throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
    if (!options.schemaName.startsWith('app_') || !isCanonicalSchemaName(options.schemaName)) {
        throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
    }

    let objectPromise: Promise<ObjectMetadata> | null = null
    const resolveObject = async (): Promise<ObjectMetadata> => {
        if (objectPromise) return objectPromise
        objectPromise = (async () => {
            const objectRows = await options.executor.query<ObjectMetadataRow>(
                `SELECT id, table_name
                   FROM ${qSchemaTable(options.schemaName, META_OBJECTS_TABLE)}
                  WHERE ${runtimeObjectFilterSql('kind', 'config')}
                    AND ${runtimeCodenameTextSql('codename')} = $1
                    AND _upl_archived = false
                    AND _upl_deleted = false
                    AND _app_archived = false
                    AND _app_deleted = false
                  ORDER BY id ASC
                  LIMIT 2`,
                [options.storageBinding.objectCodename]
            )
            const object = objectRows[0]
            if (!object || objectRows.length !== 1 || typeof object.table_name !== 'string' || !IDENTIFIER_REGEX.test(object.table_name)) {
                throw new SuiteArchiveImportDataTransferStoreError('OBJECT_UNAVAILABLE')
            }

            const componentRows = await options.executor.query<ComponentMetadataRow>(
                `SELECT ${runtimeCodenameTextSql('codename')} AS codename, column_name, data_type
                   FROM ${qSchemaTable(options.schemaName, META_COMPONENTS_TABLE)}
                  WHERE object_id = $1
                    AND parent_component_id IS NULL
                    AND _upl_archived = false
                    AND _upl_deleted = false
                    AND _app_archived = false
                    AND _app_deleted = false
                  ORDER BY sort_order ASC, id ASC`,
                [object.id]
            )
            const fields = new Map<string, FieldMetadata>()
            for (const component of componentRows) {
                if (
                    typeof component.codename !== 'string' ||
                    !component.codename ||
                    typeof component.column_name !== 'string' ||
                    !IDENTIFIER_REGEX.test(component.column_name) ||
                    typeof component.data_type !== 'string' ||
                    fields.has(component.codename)
                ) {
                    throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
                }
                fields.set(component.codename, {
                    codename: component.codename,
                    columnName: component.column_name,
                    dataType: component.data_type
                })
            }

            const requiredFields = [
                [options.storageBinding.ownerFieldCodename, 'STRING'],
                [options.storageBinding.revisionFieldCodename, 'NUMBER'],
                [options.storageBinding.stateFieldCodename, 'STRING']
            ] as const
            for (const [codename, expectedType] of requiredFields) {
                const field = fields.get(codename)
                if (!field || field.dataType !== expectedType) {
                    throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
                }
            }
            return { id: object.id, tableName: object.table_name, fields }
        })()
        try {
            return await objectPromise
        } catch (error) {
            objectPromise = null
            throw error
        }
    }

    const fieldFor = (object: ObjectMetadata, codename: string): FieldMetadata => {
        const field = object.fields.get(codename)
        if (!field || !IDENTIFIER_REGEX.test(field.columnName)) throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
        return field
    }

    const mapRow = (object: ObjectMetadata, row: TargetRow): SuiteArchiveImportDataTransferTargetRow => {
        const ownerUserId = row[fieldFor(object, options.storageBinding.ownerFieldCodename).columnName]
        const revision = row[fieldFor(object, options.storageBinding.revisionFieldCodename).columnName]
        const stateJson = row[fieldFor(object, options.storageBinding.stateFieldCodename).columnName]
        if (!isUuidV7(row.id) || typeof ownerUserId !== 'string' || !isValidUuid(ownerUserId)) {
            throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
        }
        return {
            id: row.id,
            version: parseRowVersion(row._upl_version),
            ownerUserId: ownerUserId.toLowerCase(),
            revision: parseRevision(revision),
            stateJson: assertProfileState(stateJson)
        }
    }

    const findOwned = async (ownerUserId: string): Promise<SuiteArchiveImportDataTransferTargetRow | null> => {
        if (!isValidUuid(ownerUserId) || ownerUserId.toLowerCase() !== options.actorUserId.toLowerCase()) {
            throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
        }
        const object = await resolveObject()
        const alias = 'transfer_target'
        const ownerField = fieldFor(object, options.storageBinding.ownerFieldCodename)
        const rows = await options.executor.query<TargetRow>(
            `SELECT ${alias}.*
               FROM ${qSchemaTable(options.schemaName, object.tableName)} AS ${alias}
              WHERE ${activeRowWhere(alias)}
                AND ${alias}.${qColumn(ownerField.columnName)} = $1
              ORDER BY ${alias}.${qColumn('id')} ASC
              LIMIT 2
              FOR UPDATE`,
            [ownerUserId]
        )
        if (rows.length > 1) throw new SuiteArchiveImportDataTransferStoreError('TARGET_ROW_AMBIGUOUS')
        return rows[0] ? mapRow(object, rows[0]) : null
    }

    const insertOwned = async (input: {
        readonly rowId: string
        readonly ownerUserId: string
        readonly revision: number
        readonly stateJson: string
    }): Promise<SuiteArchiveImportDataTransferTargetRow> => {
        if (!isUuidV7(input.rowId) || input.ownerUserId.toLowerCase() !== options.actorUserId.toLowerCase()) {
            throw new SuiteArchiveImportDataTransferStoreError('OBJECT_SCHEMA_INVALID')
        }
        const object = await resolveObject()
        const ownerField = fieldFor(object, options.storageBinding.ownerFieldCodename)
        const revisionField = fieldFor(object, options.storageBinding.revisionFieldCodename)
        const stateField = fieldFor(object, options.storageBinding.stateFieldCodename)
        const rows = await options.executor.query<TargetRow>(
            `INSERT INTO ${qSchemaTable(options.schemaName, object.tableName)} (
                ${qColumn('id')}, ${qColumn(ownerField.columnName)}, ${qColumn(revisionField.columnName)},
                ${qColumn(stateField.columnName)}, ${qColumn('_upl_created_by')}
             ) VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [input.rowId.toLowerCase(), input.ownerUserId, input.revision, assertProfileState(input.stateJson), options.actorUserId]
        )
        const inserted = rows[0]
        if (!inserted) throw new SuiteArchiveImportDataTransferStoreError('TARGET_ROW_CONFLICT')
        return mapRow(object, inserted)
    }

    const updateOwned = async (input: {
        readonly rowId: string
        readonly ownerUserId: string
        readonly expectedVersion: number
        readonly revision: number
        readonly stateJson: string
    }): Promise<SuiteArchiveImportDataTransferTargetRow> => {
        if (
            !isUuidV7(input.rowId) ||
            !isValidUuid(input.ownerUserId) ||
            input.ownerUserId.toLowerCase() !== options.actorUserId.toLowerCase() ||
            !Number.isSafeInteger(input.expectedVersion) ||
            input.expectedVersion < 1
        ) {
            throw new SuiteArchiveImportDataTransferStoreError('TARGET_ROW_CONFLICT')
        }
        const object = await resolveObject()
        const ownerField = fieldFor(object, options.storageBinding.ownerFieldCodename)
        const revisionField = fieldFor(object, options.storageBinding.revisionFieldCodename)
        const stateField = fieldFor(object, options.storageBinding.stateFieldCodename)
        const rows = await options.executor.query<TargetRow>(
            `UPDATE ${qSchemaTable(options.schemaName, object.tableName)}
                SET ${qColumn(revisionField.columnName)} = $1,
                    ${qColumn(stateField.columnName)} = $2,
                    ${qColumn('_upl_version')} = COALESCE(${qColumn('_upl_version')}, 1) + 1,
                    ${qColumn('_upl_updated_at')} = NOW(),
                    ${qColumn('_upl_updated_by')} = $3
              WHERE ${qColumn('id')} = $4
                AND ${qColumn(ownerField.columnName)} = $5
                AND COALESCE(${qColumn('_upl_version')}, 1) = $6
                AND ${qColumn('_upl_archived')} = false
                AND ${qColumn('_upl_deleted')} = false
                AND ${qColumn('_app_archived')} = false
                AND ${qColumn('_app_deleted')} = false
              RETURNING *`,
            [
                input.revision,
                assertProfileState(input.stateJson),
                options.actorUserId,
                input.rowId,
                input.ownerUserId,
                input.expectedVersion
            ]
        )
        const updated = rows[0]
        if (!updated) throw new SuiteArchiveImportDataTransferStoreError('TARGET_ROW_CONFLICT')
        return mapRow(object, updated)
    }

    return {
        lock: (key: string) => acquireAdvisoryXactLock(options.executor, key),
        findOwned,
        insertOwned,
        updateOwned
    }
}
