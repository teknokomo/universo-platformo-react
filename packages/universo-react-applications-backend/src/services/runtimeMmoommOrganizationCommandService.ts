import type { DbExecutor } from '@universo-react/utils'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { commandUnavailable } from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import {
    parseMmoommOrganizationCommandPayload,
    type MmoommOrganizationCommandName,
    type MmoommOrganizationPolicyBridge
} from './runtimeMmoommOrganizationCommandContract'
import { assertOrganizationSchema } from './runtimeMmoommOrganizationPersistence'
import { assertContext, organizationFailure, storeFailure } from './runtimeMmoommOrganizationCommandSupport'
import { executeOrganizationMembershipCommand } from './runtimeMmoommOrganizationMembershipCommands'
import { executeOrganizationQueryCommand } from './runtimeMmoommOrganizationQueryCommands'
import { executeOrganizationStorageCommand } from './runtimeMmoommOrganizationStorageCommands'
import { executeOrganizationMarketInventoryCommand } from './runtimeMmoommOrganizationMarketInventoryCommands'
import { executeOrganizationTreasuryCommand } from './runtimeMmoommOrganizationTreasuryCommands'

/** Runs through the caller's request-scoped transaction executor so records and journals commit atomically. */
export const executeMmoommOrganizationCommand = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    commandName: MmoommOrganizationCommandName
    operationId: string
    payload: unknown
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    assertContext(params.context, params.operationId, params.nowMs)
    if (
        typeof params.policy?.createMmoommOrganizationState !== 'function' ||
        typeof params.policy?.transitionMmoommOrganizationState !== 'function'
    ) {
        organizationFailure('unavailable', 503, 'POLICY_UNAVAILABLE')
    }
    const payload = parseMmoommOrganizationCommandPayload(params.commandName, params.payload)
    const store = createMmoommDomainStore({
        executor: params.executor,
        schemaName: params.context.schemaName,
        workspaceId: params.context.workspaceId,
        workspacesEnabled: params.context.workspacesEnabled,
        actorId: params.context.actorId
    })

    try {
        await assertOrganizationSchema(store)
        const shared = {
            store,
            executor: params.executor,
            context: params.context,
            policy: params.policy,
            operationId: params.operationId,
            commandName: params.commandName,
            payload,
            nowMs: params.nowMs
        }
        const query = await executeOrganizationQueryCommand({
            store,
            executor: params.executor,
            context: params.context,
            actorId: params.context.actorId,
            commandName: params.commandName,
            operationId: params.operationId,
            payload,
            nowMs: params.nowMs
        })
        if (query) return query
        const membership = await executeOrganizationMembershipCommand(shared)
        if (membership) return membership
        const storage = await executeOrganizationStorageCommand(shared)
        if (storage) return storage
        const marketInventory = await executeOrganizationMarketInventoryCommand(shared)
        if (marketInventory) return marketInventory
        const treasury = await executeOrganizationTreasuryCommand(shared)
        if (treasury) return treasury
        return commandUnavailable()
    } catch (error) {
        return storeFailure(error)
    }
}
