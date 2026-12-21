import { qColumn, qSchemaTable } from '@universo-react/database'
import { isCanonicalSchemaName } from '@universo-react/migrations-core'
import type { DbExecutor } from '@universo-react/utils'
import { IDENTIFIER_REGEX, runtimeCodenameTextSql, runtimeObjectFilterSql } from '../shared/runtimeHelpers'

const META_OBJECTS_TABLE = '_app_objects'
const META_COMPONENTS_TABLE = '_app_components'
const ACTIVE_ROW_FILTER = [
    'source_row."_upl_archived" = false',
    'source_row."_upl_deleted" = false',
    'source_row."_app_archived" = false',
    'source_row."_app_deleted" = false'
].join(' AND ')

export type SuiteArchiveDataTransferSourceObjectRow = Readonly<{ id: string; table_name: string | null }>
export type SuiteArchiveDataTransferSourceFieldRow = Readonly<{ codename: string; column_name: string; data_type: string }>
export type SuiteArchiveDataTransferSourceRuntimeRow = Record<string, unknown> & { id: string }

export const createSuiteArchiveDataTransferExportStore = (executor: DbExecutor) => ({
    findActiveObject: (schemaName: string, objectCodename: string): Promise<SuiteArchiveDataTransferSourceObjectRow[]> => {
        if (!isCanonicalSchemaName(schemaName)) throw new TypeError('Invalid suite archive source schema.')
        return executor.query<SuiteArchiveDataTransferSourceObjectRow>(
            `SELECT id, table_name
               FROM ${qSchemaTable(schemaName, META_OBJECTS_TABLE)}
              WHERE ${runtimeObjectFilterSql('kind', 'config')}
                AND ${runtimeCodenameTextSql('codename')} = $1
                AND _upl_archived = false
                AND _upl_deleted = false
                AND _app_archived = false
                AND _app_deleted = false
              ORDER BY id ASC
              LIMIT 2`,
            [objectCodename]
        )
    },

    listActiveRootFields: (schemaName: string, objectId: string): Promise<SuiteArchiveDataTransferSourceFieldRow[]> => {
        if (!isCanonicalSchemaName(schemaName)) throw new TypeError('Invalid suite archive source schema.')
        return executor.query<SuiteArchiveDataTransferSourceFieldRow>(
            `SELECT ${runtimeCodenameTextSql('codename')} AS codename, column_name, data_type
               FROM ${qSchemaTable(schemaName, META_COMPONENTS_TABLE)}
              WHERE object_id = $1
                AND parent_component_id IS NULL
                AND _upl_archived = false
                AND _upl_deleted = false
                AND _app_archived = false
                AND _app_deleted = false
              ORDER BY sort_order ASC, id ASC`,
            [objectId]
        )
    },

    listOwnedActiveRows: (input: {
        schemaName: string
        tableName: string
        ownerColumnName: string
        projectedColumnNames: readonly string[]
        ownerId: string
        maxRecords: number
    }): Promise<SuiteArchiveDataTransferSourceRuntimeRow[]> => {
        if (
            !isCanonicalSchemaName(input.schemaName) ||
            !IDENTIFIER_REGEX.test(input.tableName) ||
            !IDENTIFIER_REGEX.test(input.ownerColumnName) ||
            input.projectedColumnNames.some((columnName) => !IDENTIFIER_REGEX.test(columnName)) ||
            !Number.isSafeInteger(input.maxRecords) ||
            input.maxRecords < 0
        ) {
            throw new TypeError('Invalid suite archive source row query.')
        }
        const projection = input.projectedColumnNames.map(
            (columnName, index) => `source_row.${qColumn(columnName)} AS ${qColumn(`field_${index}`)}`
        )
        const projectionSql = projection.length > 0 ? `, ${projection.join(', ')}` : ''
        return executor.query<SuiteArchiveDataTransferSourceRuntimeRow>(
            `SELECT source_row.${qColumn('id')} AS id${projectionSql}
               FROM ${qSchemaTable(input.schemaName, input.tableName)} AS source_row
              WHERE ${ACTIVE_ROW_FILTER}
                AND LOWER(source_row.${qColumn(input.ownerColumnName)}::text) = LOWER($1::text)
              ORDER BY source_row.${qColumn('id')} ASC
              LIMIT $2`,
            [input.ownerId, input.maxRecords + 1]
        )
    }
})
