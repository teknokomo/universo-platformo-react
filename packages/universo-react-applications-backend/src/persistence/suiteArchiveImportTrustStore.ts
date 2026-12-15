import { qSchemaTable } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'

export interface SuiteArchiveHostPackageRegistryRow {
    package_name: string
    version: string
    source: unknown
}

const PACKAGE_REGISTRY_TABLE = qSchemaTable('metahubs', 'obj_packages')

export const listActiveSuiteArchiveHostPackageTrustRows = async (
    executor: Pick<DbExecutor, 'query'>,
    packageNames: readonly string[],
    productIds: readonly string[]
): Promise<SuiteArchiveHostPackageRegistryRow[]> => {
    const rows = await executor.query<SuiteArchiveHostPackageRegistryRow>(
        `SELECT package_name, version, source
         FROM ${PACKAGE_REGISTRY_TABLE}
         WHERE _upl_deleted = false
           AND _app_deleted = false
           AND _upl_archived = false
           AND _app_archived = false
           AND is_active = true
           AND (
                package_name = ANY($1::text[])
                OR source ->> 'upstreamPackageName' = ANY($1::text[])
                OR source ->> 'productId' = ANY($2::text[])
           )`,
        [packageNames, productIds]
    )
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row.package_name !== 'string' || typeof row.version !== 'string')) {
        throw new Error('Host package trust registry returned an invalid result')
    }
    return rows
}
