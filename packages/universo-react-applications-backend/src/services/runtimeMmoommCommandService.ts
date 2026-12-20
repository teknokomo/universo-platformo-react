import { isUuidV7 } from '@universo-react/utils'
import { uuidV7Schema } from '@universo-react/types'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { EnqueueRuntimeCommandOutboxEventInput } from '../realtime/runtimeCommandOutboxStore'
import {
    mapStoreError,
    buildEvent,
    createOrReadShip,
    executeControllerCommand,
    executeGateCommand
} from './runtimeMmoommControlGateCommands'
import {
    MMOOMM_RUNTIME_COMMAND_NAMES,
    type MmoommRuntimeCommandContext,
    type MmoommRuntimeCommandExecution,
    type MmoommRuntimeCommandName,
    type ParsedMmoommRuntimeCommand
} from './runtimeMmoommCommandTypes'
import { executeMmoommProductionCommand, productionPayloadSchemas } from './runtimeMmoommProductionCommandService'
import { executeMmoommMissionCommand, missionPayloadSchemas, type GrantMissionReward } from './runtimeMmoommMissionCommandService'
import { executeMmoommExplorationCommand, explorationPayloadSchemas } from './runtimeMmoommExplorationCommandService'
import { executeMmoommNavigationCommand, navigationPayloadSchemas } from './runtimeMmoommNavigationCommandService'
import { executeMmoommShipOperationsCommand } from './runtimeMmoommShipOperationsCommandService'
import { executeMmoommRemoteFactoryCommand } from './runtimeMmoommRemoteFactoryCommandService'
import { remoteFactoryPayloadSchemas } from './runtimeMmoommRemoteFactoryContract'
import { executeMmoommOnboardingCommand } from './runtimeMmoommOnboardingCommandService'
import { onboardingPayloadSchemas } from './runtimeMmoommOnboardingContract'
import type { RuntimeMmoommInventoryContext } from './runtimeMmoommInventoryLedger'
import { executeMmoommOrganizationCommand } from './runtimeMmoommOrganizationCommandService'
import { executeMmoommLogisticsCommand, logisticsPayloadSchemas } from './runtimeMmoommLogisticsCommandService'
import { executeMmoommPilotSkillsCommand, pilotSkillsPayloadSchemas } from './runtimeMmoommPilotSkillsCommandService'
import { executeMmoommShipIntegrityCommand, loadMmoommShipIntegrityRuntimeSnapshot } from './runtimeMmoommShipIntegrityCommandService'
import { shipIntegrityPayloadSchemas } from './runtimeMmoommShipIntegrityContract'
import { marketOrderPayloadSchemas } from './runtimeMmoommMarketOrderCommandContract'
import { executeMmoommMarketOrderCommand } from './runtimeMmoommMarketOrderCommandService'
import { executeMmoommStructurePlacementCommand, structurePlacementPayloadSchemas } from './runtimeMmoommStructurePlacementCommandService'
import { organizationPayloadSchemas, type MmoommOrganizationPolicyBridge } from './runtimeMmoommOrganizationCommandContract'
import {
    mmoommShipOperationsPayloadSchemas,
    type MmoommShipOperationsCommandName,
    type MmoommShipOperationsPolicy
} from './runtimeMmoommShipOperationsContract'
import {
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readOptionalNumber,
    readString,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import { z } from 'zod'

export { MMOOMM_RUNTIME_COMMAND_NAMES }
export type {
    MmoommRuntimeCommandContext,
    MmoommRuntimeCommandExecution,
    MmoommRuntimeCommandName,
    ParsedMmoommRuntimeCommand
} from './runtimeMmoommCommandTypes'

const controllerIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u)
const optionalShipIdSchema = uuidV7Schema.optional()
const shipOperationsPolicyMethods = [
    'calculateMmoommShipOperationsCargo',
    'transferMmoommShipInventory',
    'validateMmoommShipFitting',
    'saveMmoommShipFittingPreset',
    'applyMmoommShipFittingPreset'
] as const

const requireShipOperationsPolicy = (policy: MmoommCommandPolicy): MmoommShipOperationsPolicy => {
    const record = policy as MmoommCommandPolicy & Record<string, unknown>
    if (shipOperationsPolicyMethods.some((method) => typeof record[method] !== 'function')) commandUnavailable()
    return policy as MmoommShipOperationsPolicy
}

const organizationPolicyMethods = ['createMmoommOrganizationState', 'transitionMmoommOrganizationState'] as const

const requireOrganizationPolicy = (policy: MmoommCommandPolicy): MmoommOrganizationPolicyBridge => {
    const record = policy as MmoommCommandPolicy & Record<string, unknown>
    requireShipOperationsPolicy(policy)
    if (organizationPolicyMethods.some((method) => typeof record[method] !== 'function')) commandUnavailable()
    return policy as MmoommOrganizationPolicyBridge
}

const payloadSchemas = {
    'mmoomm.control.acquire': z.object({ shipId: optionalShipIdSchema, controllerId: controllerIdSchema }).strict(),
    'mmoomm.control.renew': z
        .object({
            shipId: optionalShipIdSchema,
            controllerId: controllerIdSchema,
            fencingToken: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
        })
        .strict(),
    'mmoomm.control.revoke': z
        .object({
            shipId: optionalShipIdSchema,
            controllerId: controllerIdSchema,
            fencingToken: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
        })
        .strict(),
    'mmoomm.gate.reserve': z
        .object({ shipId: optionalShipIdSchema, sourceGateId: uuidV7Schema, destinationGateId: uuidV7Schema })
        .strict()
        .refine((value) => value.sourceGateId !== value.destinationGateId),
    'mmoomm.gate.commit': z.object({ shipId: optionalShipIdSchema, transferId: uuidV7Schema }).strict(),
    'mmoomm.gate.recover': z.object({ shipId: optionalShipIdSchema, transferId: uuidV7Schema }).strict(),
    'mmoomm.gate.arrive': z.object({ shipId: optionalShipIdSchema, transferId: uuidV7Schema }).strict(),
    'mmoomm.gate.cancel': z.object({ shipId: optionalShipIdSchema, transferId: uuidV7Schema }).strict(),
    ...productionPayloadSchemas,
    ...missionPayloadSchemas,
    ...explorationPayloadSchemas,
    ...navigationPayloadSchemas,
    ...mmoommShipOperationsPayloadSchemas,
    ...remoteFactoryPayloadSchemas,
    ...onboardingPayloadSchemas,
    ...organizationPayloadSchemas,
    ...logisticsPayloadSchemas,
    ...pilotSkillsPayloadSchemas,
    ...structurePlacementPayloadSchemas,
    ...shipIntegrityPayloadSchemas,
    ...marketOrderPayloadSchemas
} satisfies Record<MmoommRuntimeCommandName, z.ZodType<PlainRecord>>

export const parseMmoommRuntimeCommandPayload = (commandName: MmoommRuntimeCommandName, input: unknown): PlainRecord => {
    const parsed = payloadSchemas[commandName].safeParse(input)
    if (!parsed.success) {
        throw new UpdateFailure(400, { error: 'Runtime command payload is invalid', code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' })
    }
    return parsed.data
}

const assertDomainSchema = async (store: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    const world = await store.resolveObject(OBJECTS.world)
    const gate = await store.resolveObject(OBJECTS.gate)
    const ship = await store.resolveObject(OBJECTS.ship)
    const transfer = await store.resolveObject(OBJECTS.transfer)
    const expected: Array<[typeof world, string, string]> = [
        [world, 'IsDefault', 'BOOLEAN'],
        [world, 'Code', 'STRING'],
        [world, 'NameEn', 'STRING'],
        [world, 'NameRu', 'STRING'],
        [gate, 'Code', 'STRING'],
        [gate, 'NameEn', 'STRING'],
        [gate, 'NameRu', 'STRING'],
        [gate, 'RouteCode', 'STRING'],
        [gate, 'WorldId', 'REF'],
        [gate, 'DestinationWorldId', 'REF'],
        [gate, 'PositionX', 'NUMBER'],
        [gate, 'PositionY', 'NUMBER'],
        [gate, 'PositionZ', 'NUMBER'],
        [gate, 'InteractionRange', 'NUMBER'],
        [ship, 'NameEn', 'STRING'],
        [ship, 'NameRu', 'STRING'],
        [ship, 'OwnerUserId', 'STRING'],
        [ship, 'WorldId', 'REF'],
        [ship, 'PositionX', 'NUMBER'],
        [ship, 'PositionY', 'NUMBER'],
        [ship, 'PositionZ', 'NUMBER'],
        [ship, 'ActiveTransferId', 'STRING'],
        [ship, 'ControllerId', 'STRING'],
        [ship, 'ControllerFencingToken', 'NUMBER'],
        [ship, 'ControllerAcquiredAtMs', 'NUMBER'],
        [ship, 'ControllerExpiresAtMs', 'NUMBER'],
        [ship, 'ControllerRenewedAtMs', 'NUMBER'],
        [transfer, 'ShipId', 'REF'],
        [transfer, 'OwnerUserId', 'STRING'],
        [transfer, 'SourceWorldId', 'REF'],
        [transfer, 'SourceGateId', 'REF'],
        [transfer, 'DestinationWorldId', 'REF'],
        [transfer, 'DestinationGateId', 'REF'],
        [transfer, 'Status', 'STRING'],
        [transfer, 'ReservedAtMs', 'NUMBER'],
        [transfer, 'CommittedAtMs', 'NUMBER'],
        [transfer, 'RecoveringAtMs', 'NUMBER'],
        [transfer, 'ArrivedAtMs', 'NUMBER'],
        [transfer, 'CancelledAtMs', 'NUMBER']
    ]
    for (const [object, fieldCodename, expectedType] of expected) {
        const field = object.fields.get(fieldCodename)
        if (!field || field.dataType !== expectedType) commandUnavailable()
    }
}

const buildOnboardingShipAssignmentEvent = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    nowMs: number
}): Promise<EnqueueRuntimeCommandOutboxEventInput> => {
    const { row: ship } = await createOrReadShip(params.store, params.context)
    const integrity = await loadMmoommShipIntegrityRuntimeSnapshot({
        domain: params.store,
        context: params.context,
        policy: params.policy,
        shipRow: ship,
        expectedShipId: ship.id,
        nowMs: params.nowMs
    })
    const controllerId = readString(ship.fields.ControllerId)
    const controllerExpiresAtMs = readOptionalNumber(ship.fields.ControllerExpiresAtMs)
    const fencingToken = readFieldNumber(ship, 'ControllerFencingToken', 0)
    if ((controllerId === null) !== (controllerExpiresAtMs === undefined) || !Number.isSafeInteger(fencingToken) || fencingToken < 0) {
        return commandUnavailable()
    }

    return buildEvent(params.context, params.command.operationId, ship.id, 'mmoomm.ship-integrity.updated', {
        shipId: ship.id,
        revision: integrity.revision,
        integrity: integrity.integrity,
        maxIntegrity: integrity.maxIntegrity,
        disabled: integrity.disabled,
        shipStateVersion: ship.version,
        controllerId,
        fencingToken,
        expiresAtMs: controllerExpiresAtMs ?? null,
        position: {
            x: readFieldNumber(ship, 'PositionX'),
            y: readFieldNumber(ship, 'PositionY'),
            z: readFieldNumber(ship, 'PositionZ')
        }
    })
}

const hasCompletedOnboardingStartSelection = (response: unknown): boolean => {
    if (!isPlainRecord(response)) return false
    const result = response.result
    if (!isPlainRecord(result)) return false
    const selection = result.selection
    if (!isPlainRecord(selection)) return false
    return ['avatarCode', 'shipModelCode', 'worldCode'].every((field) => {
        const value = selection[field]
        return typeof value === 'string' && value.trim().length > 0
    })
}

export const executeMmoommRuntimeCommand = async (params: {
    executor: import('@universo-react/utils').DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    grantMissionReward?: GrantMissionReward
    nowMs?: number
}): Promise<MmoommRuntimeCommandExecution> => {
    if (
        params.command.contractVersion !== 1 ||
        params.command.scope !== 'runtime' ||
        !isUuidV7(params.command.operationId) ||
        !MMOOMM_RUNTIME_COMMAND_NAMES.includes(params.command.commandName)
    ) {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    if (!params.context.workspaceId && params.context.workspacesEnabled) {
        throw new UpdateFailure(403, { error: 'An active workspace is required', code: 'RUNTIME_COMMAND_WORKSPACE_REQUIRED' })
    }
    const nowMs = params.nowMs ?? Date.now()
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new UpdateFailure(500, { error: 'Runtime clock is unavailable' })
    if (params.command.commandName.startsWith('mmoomm.market.')) {
        return executeMmoommMarketOrderCommand({
            executor: params.executor,
            context: params.context,
            policy: params.policy,
            command: params.command,
            payload: params.payload,
            nowMs
        })
    }
    if (params.command.commandName.startsWith('mmoomm.organization.')) {
        return executeMmoommOrganizationCommand({
            executor: params.executor,
            context: params.context,
            policy: requireOrganizationPolicy(params.policy),
            commandName: params.command.commandName as keyof typeof organizationPayloadSchemas,
            operationId: params.command.operationId,
            payload: params.payload,
            nowMs
        })
    }
    if (params.command.commandName.startsWith('mmoomm.ship.')) {
        return executeMmoommShipOperationsCommand({
            executor: params.executor,
            context: params.context,
            policy: requireShipOperationsPolicy(params.policy),
            commandName: params.command.commandName as MmoommShipOperationsCommandName,
            operationId: params.command.operationId,
            payload: params.payload,
            nowMs
        })
    }
    const store = createMmoommDomainStore({
        executor: params.executor,
        schemaName: params.context.schemaName,
        workspaceId: params.context.workspaceId,
        workspacesEnabled: params.context.workspacesEnabled,
        actorId: params.context.actorId
    })
    try {
        if (params.command.commandName.startsWith('mmoomm.exploration.')) {
            return await executeMmoommExplorationCommand({
                executor: params.executor,
                context: params.context,
                policy: params.policy,
                commandName: params.command.commandName as keyof typeof explorationPayloadSchemas,
                operationId: params.command.operationId,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.logistics.')) {
            return await executeMmoommLogisticsCommand({
                store,
                executor: params.executor,
                policy: params.policy,
                context: params.context,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.pilot-skills.')) {
            return await executeMmoommPilotSkillsCommand({
                executor: params.executor,
                policy: params.policy,
                context: params.context,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.ship-integrity.')) {
            return await executeMmoommShipIntegrityCommand({
                executor: params.executor,
                context: params.context,
                policy: params.policy,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.structure-placement.')) {
            return await executeMmoommStructurePlacementCommand({
                executor: params.executor,
                context: params.context,
                policy: params.policy,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName === 'mmoomm.navigation.snapshot') {
            return await executeMmoommNavigationCommand({
                executor: params.executor,
                context: params.context,
                operationId: params.command.operationId,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.mission.')) {
            return await executeMmoommMissionCommand({
                store,
                context: params.context,
                executor: params.executor,
                policy: params.policy,
                commandName: params.command.commandName as keyof typeof missionPayloadSchemas,
                operationId: params.command.operationId,
                payload: params.payload,
                nowMs,
                grantReward: params.grantMissionReward
            })
        }
        if (params.command.commandName.startsWith('mmoomm.production.')) {
            return await executeMmoommProductionCommand({
                store,
                policy: params.policy,
                context: params.context,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.remote-factory.')) {
            return await executeMmoommRemoteFactoryCommand({
                executor: params.executor,
                store,
                context: params.context,
                policy: params.policy,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        if (params.command.commandName.startsWith('mmoomm.onboarding.')) {
            const execution = await executeMmoommOnboardingCommand({
                store,
                inventoryContext: {
                    executor: params.executor,
                    applicationId: params.context.applicationId,
                    schemaName: params.context.schemaName,
                    actorId: params.context.actorId,
                    workspaceId: params.context.workspaceId
                } satisfies RuntimeMmoommInventoryContext,
                context: params.context,
                policy: params.policy,
                command: params.command,
                payload: params.payload,
                nowMs
            })
            const update =
                params.command.commandName === 'mmoomm.onboarding.update'
                    ? onboardingPayloadSchemas['mmoomm.onboarding.update'].safeParse(params.payload)
                    : null
            if (update?.success && update.data.change.type === 'select-start') {
                return {
                    ...execution,
                    outboxEvent: await buildOnboardingShipAssignmentEvent({
                        store,
                        context: params.context,
                        policy: params.policy,
                        command: params.command,
                        nowMs
                    })
                }
            }
            if (params.command.commandName === 'mmoomm.onboarding.snapshot' && hasCompletedOnboardingStartSelection(execution.response)) {
                // Re-emit the trusted persisted ship snapshot on each selected onboarding load.
                // This rebuilds room-local ship state after a cold room or browser reconnect.
                return {
                    ...execution,
                    outboxEvent: await buildOnboardingShipAssignmentEvent({
                        store,
                        context: params.context,
                        policy: params.policy,
                        command: params.command,
                        nowMs
                    })
                }
            }
            return execution
        }
        await assertDomainSchema(store)
        if (params.command.commandName.startsWith('mmoomm.control.')) {
            return await executeControllerCommand({
                store,
                policy: params.policy,
                context: params.context,
                command: params.command,
                payload: params.payload,
                nowMs
            })
        }
        return await executeGateCommand({
            store,
            policy: params.policy,
            context: params.context,
            command: params.command,
            payload: params.payload,
            nowMs
        })
    } catch (error) {
        return mapStoreError(error)
    }
}
