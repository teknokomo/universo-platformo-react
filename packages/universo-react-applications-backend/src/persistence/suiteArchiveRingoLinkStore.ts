import type { DbExecutor } from '@universo-react/utils'

export interface SuiteArchiveRingoProviderLinkRecord {
    consumerApplicationId: string
    providerApplicationId: string
    capability: string
    contractVersion: string
    consumerWorkspaceId: string | null
    providerWorkspaceId: string | null
}

/** Lists active links from the selected consumers so export can preserve or reject every dependency explicitly. */
export const listSuiteArchiveRingoProviderLinks = async (
    executor: DbExecutor,
    consumerApplicationIds: readonly string[]
): Promise<SuiteArchiveRingoProviderLinkRecord[]> => {
    if (consumerApplicationIds.length === 0) return []
    return executor.query<SuiteArchiveRingoProviderLinkRecord>(
        `SELECT consumer_application_id AS "consumerApplicationId",
                provider_application_id AS "providerApplicationId",
                capability,
                contract_version AS "contractVersion",
                consumer_workspace_id AS "consumerWorkspaceId",
                provider_workspace_id AS "providerWorkspaceId"
         FROM applications.rel_ringo_provider_links
         WHERE consumer_application_id = ANY($1::uuid[])
           AND access_state = 'active'
         ORDER BY consumer_application_id, provider_application_id, capability, contract_version`,
        [consumerApplicationIds]
    )
}
