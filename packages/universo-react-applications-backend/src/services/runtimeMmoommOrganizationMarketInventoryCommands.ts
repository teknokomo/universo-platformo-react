import type { DbExecutor } from '@universo-react/utils'
import {
    appendRuntimeMmoommOrganizationMarketMovement,
    lockRuntimeMmoommOrganizationMarketInventory,
    readRuntimeMmoommOrganizationMarketInventory,
    type RuntimeMmoommInventoryContext
} from './runtimeMmoommInventoryLedger'
import { assertActiveMember, organizationFailure, policyCall } from './runtimeMmoommOrganizationCommandSupport'
import {
    loadOrganizationAggregate,
    readItemCatalog,
    canonicalizeOrganizationUserId,
    type DomainStore
} from './runtimeMmoommOrganizationData'
import { persistSnapshot } from './runtimeMmoommOrganizationPersistence'
import { executeMutation } from './runtimeMmoommOrganizationJournal'
import type { MmoommOrganizationCommandName, MmoommOrganizationPolicyBridge } from './runtimeMmoommOrganizationCommandContract'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import { MMOOMM_MARKET_CODE } from './runtimeMmoommMarketOrderCommandContract'

export const executeOrganizationMarketInventoryCommand = async (params: {
    store: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution | null> => {
    if (params.commandName !== 'mmoomm.organization.market-inventory.deposit') return null
    const organizationId = typeof params.payload.organizationId === 'string' ? params.payload.organizationId : ''
    const resourceCode = typeof params.payload.resourceCode === 'string' ? params.payload.resourceCode : ''
    const quantity = typeof params.payload.quantity === 'number' ? params.payload.quantity : NaN
    const expectedRevision = typeof params.payload.expectedRevision === 'number' ? params.payload.expectedRevision : NaN

    const inventoryContext: RuntimeMmoommInventoryContext = {
        executor: params.executor,
        applicationId: params.context.applicationId,
        schemaName: params.context.schemaName,
        actorId: params.context.actorId,
        workspaceId: params.context.workspaceId
    }

    return executeMutation({
        ...params,
        work: async () => {
            await lockRuntimeMmoommOrganizationMarketInventory(inventoryContext, organizationId, MMOOMM_MARKET_CODE)
            await params.store.lockAdvisory(
                `mmoomm-organization:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${organizationId}`
            )
            const aggregate = await loadOrganizationAggregate(params.store, organizationId, true)
            const actorId = canonicalizeOrganizationUserId(params.context.actorId)
            const member = assertActiveMember(aggregate.snapshot, actorId)
            if (member.role !== 'owner' && member.role !== 'manager') {
                organizationFailure('permission_denied', 403, 'MARKET_INVENTORY_DEPOSIT_PERMISSION_DENIED')
            }
            const item = (await readItemCatalog(params.store)).find((candidate) => candidate.code === resourceCode)
            if (!item) return organizationFailure('invalid_input', 400, 'MARKET_INVENTORY_ITEM_NOT_FOUND')

            const result = policyCall(() =>
                params.policy.transitionMmoommOrganizationState({
                    snapshot: aggregate.snapshot,
                    command: {
                        type: 'storage-withdraw',
                        actorUserId: actorId,
                        expectedRevision,
                        itemDefinitionId: item.id,
                        resourceCode: item.code,
                        unitCode: item.unitCode,
                        quantity
                    }
                })
            )
            if (result.ok === false) return organizationFailure('conflict', 409, 'MARKET_INVENTORY_WITHDRAW_REJECTED')

            await persistSnapshot(params.store, aggregate, result.snapshot, params.nowMs)
            await appendRuntimeMmoommOrganizationMarketMovement(inventoryContext, organizationId, MMOOMM_MARKET_CODE, {
                itemCode: item.code,
                quantityDelta: quantity,
                sourceObjectId: 'MMOOMMOrganizationMarketInventory',
                sourceRowId: params.operationId,
                sourceLineId: `organization-market-inventory:deposit:${item.code}`,
                occurredAtMs: params.nowMs
            })
            const holdings = await readRuntimeMmoommOrganizationMarketInventory(inventoryContext, organizationId, MMOOMM_MARKET_CODE)
            return {
                organizationId,
                eventType: 'organization.market_inventory.deposited',
                occurredAtMs: params.nowMs,
                result: {
                    organizationId,
                    resourceCode: item.code,
                    itemName: { en: item.nameEn, ru: item.nameRu },
                    unitCode: item.unitCode,
                    quantity,
                    organizationRevision: result.snapshot.revision,
                    marketInventoryQuantity: holdings[item.code] ?? 0
                },
                eventData: { resourceCode: item.code, itemDefinitionId: item.id, unitCode: item.unitCode, quantity }
            }
        }
    })
}
