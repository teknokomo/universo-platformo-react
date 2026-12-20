import type { EnqueueRuntimeCommandOutboxEventInput } from '../realtime/runtimeCommandOutboxStore'
import type { RuntimeLifecycleDispatchRequest } from './runtimeLifecycleDispatch'
import { MMOOMM_ORGANIZATION_COMMAND_NAMES } from './runtimeMmoommOrganizationCommandContract'
import { MMOOMM_SHIP_OPERATIONS_COMMAND_NAMES } from './runtimeMmoommShipOperationsContract'
import { MMOOMM_MARKET_ORDER_COMMAND_NAMES } from './runtimeMmoommMarketOrderCommandContract'

export const MMOOMM_RUNTIME_COMMAND_NAMES = [
    'mmoomm.control.acquire',
    'mmoomm.control.renew',
    'mmoomm.control.revoke',
    'mmoomm.gate.reserve',
    'mmoomm.gate.commit',
    'mmoomm.gate.recover',
    'mmoomm.gate.arrive',
    'mmoomm.gate.cancel',
    'mmoomm.production.initialize',
    'mmoomm.production.reserve',
    'mmoomm.production.start',
    'mmoomm.production.complete',
    'mmoomm.production.cancel',
    'mmoomm.production.recover',
    'mmoomm.remote-factory.snapshot',
    'mmoomm.remote-factory.initialize',
    'mmoomm.remote-factory.operate',
    'mmoomm.onboarding.snapshot',
    'mmoomm.onboarding.update',
    'mmoomm.mission.list',
    'mmoomm.mission.accept',
    'mmoomm.mission.decline',
    'mmoomm.mission.refresh',
    'mmoomm.mission.claim',
    'mmoomm.mission.abandon',
    'mmoomm.exploration.scan',
    'mmoomm.exploration.journal',
    'mmoomm.navigation.snapshot',
    'mmoomm.logistics.snapshot',
    'mmoomm.logistics.update',
    'mmoomm.pilot-skills.snapshot',
    'mmoomm.pilot-skills.training.start',
    'mmoomm.pilot-skills.training.complete',
    'mmoomm.pilot-skills.training.cancel',
    'mmoomm.structure-placement.snapshot',
    'mmoomm.structure-placement.place',
    'mmoomm.ship-integrity.snapshot',
    'mmoomm.ship-integrity.trigger-hazard',
    'mmoomm.ship-integrity.repair',
    ...MMOOMM_MARKET_ORDER_COMMAND_NAMES,
    ...MMOOMM_ORGANIZATION_COMMAND_NAMES,
    ...MMOOMM_SHIP_OPERATIONS_COMMAND_NAMES
] as const

export type MmoommRuntimeCommandName = (typeof MMOOMM_RUNTIME_COMMAND_NAMES)[number]

export type ParsedMmoommRuntimeCommand = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime' | 'session'
    commandName: MmoommRuntimeCommandName
    payload: Readonly<Record<string, unknown>>
}>

export type MmoommRuntimeCommandContext = Readonly<{
    applicationId: string
    schemaName: string
    actorId: string
    workspaceId: string | null
    workspacesEnabled: boolean
    runtimeScopeId: string
}>

export type MmoommRuntimeDestinationRoomEvent = Readonly<{
    aggregateType: 'flight_ship'
    aggregateId: string
    eventType: 'mmoomm.ship-integrity.updated'
    payload: EnqueueRuntimeCommandOutboxEventInput['payload']
}>

export type MmoommRuntimeCommandExecution = Readonly<{
    response: unknown
    outboxEvent?: EnqueueRuntimeCommandOutboxEventInput
    destinationRoomEvent?: MmoommRuntimeDestinationRoomEvent
    afterLifecycleRequests?: RuntimeLifecycleDispatchRequest[]
}>
