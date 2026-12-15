import { matchMaker } from '@universo-react/colyseus-server'
import { isUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, type MmoommDomainObject } from '../persistence/runtimeMmoommDomainStore'
import { createRuntimeMmoommExplorationStore, type RuntimeMmoommExplorationScope } from '../persistence/runtimeMmoommExplorationStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { queryFixedTickRoomsForApplication } from './runtimeFlightRoomBridge'
import {
    commandResponse,
    commandUnavailable,
    OBJECTS,
    readFieldString,
    readFiniteNumber,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, MmoommRuntimeCommandName } from './runtimeMmoommCommandTypes'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'

const SCAN_COOLDOWN_MS = 3_000
const ROOM_CONTEXT_TIMEOUT_MS = 2_000
const MAX_JOURNAL_ENTRIES = 100
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const worldCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_-]{0,63}$/u)
const siteCodeSchema = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u)
const vectorSchema = z
    .object({
        x: z.number().finite().min(-100_000).max(100_000),
        y: z.number().finite().min(-100_000).max(100_000),
        z: z.number().finite().min(-100_000).max(100_000)
    })
    .strict()
const participantContextSchema = z
    .object({
        shipId: z.string().min(1).max(128).optional(),
        position: vectorSchema,
        stations: z.array(z.object({ id: z.string().min(1).max(128), position: vectorSchema }).strict()).max(256)
    })
    .strict()
const policyResultSchema = z.discriminatedUnion('status', [
    z.object({ status: z.literal('no_signal') }).strict(),
    z
        .object({
            status: z.literal('discovery'),
            discovery: z
                .object({
                    code: siteCodeSchema,
                    worldCode: worldCodeSchema,
                    name: z.object({ en: z.string().min(1).max(256), ru: z.string().min(1).max(256) }).strict(),
                    rewardExperience: z.number().int().min(0).max(1_000_000)
                })
                .strict()
        })
        .strict()
])

type ExplorationCommandName = Extract<MmoommRuntimeCommandName, `mmoomm.exploration.${string}`>
type ExplorationPolicy = MmoommCommandPolicy & {
    scanMmoommExploration?: (input: {
        worldCode: string
        position: { x: number; y: number; z: number }
        hasPilotAccess: boolean
    }) => unknown
}
type ExplorationRoom = { resolveParticipantContext: (userId: string) => Promise<unknown | null> }

export const explorationPayloadSchemas = {
    'mmoomm.exploration.scan': z.object({}).strict(),
    'mmoomm.exploration.journal': z.object({ limit: z.number().int().min(1).max(MAX_JOURNAL_ENTRIES).optional() }).strict()
} satisfies Record<ExplorationCommandName, z.ZodType<PlainRecord>>

const scopeFor = (context: MmoommRuntimeCommandContext): RuntimeMmoommExplorationScope => ({
    applicationId: context.applicationId,
    actorId: context.actorId,
    workspaceId: context.workspaceId
})

const validateScope = (context: MmoommRuntimeCommandContext, nowMs: number): void => {
    if (
        !UUID_PATTERN.test(context.applicationId) ||
        !UUID_PATTERN.test(context.actorId) ||
        (context.workspaceId !== null && !UUID_PATTERN.test(context.workspaceId)) ||
        !context.runtimeScopeId.startsWith(`${context.applicationId}:`) ||
        !Number.isSafeInteger(nowMs) ||
        nowMs < 0
    ) {
        throw new UpdateFailure(403, { error: 'Runtime exploration scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }
    if (context.workspacesEnabled && !context.workspaceId) {
        throw new UpdateFailure(403, { error: 'An active workspace is required', code: 'RUNTIME_COMMAND_WORKSPACE_REQUIRED' })
    }
}

const assertField = (object: MmoommDomainObject, codename: string, dataType: string): void => {
    if (object.fields.get(codename)?.dataType !== dataType) commandUnavailable()
}

const assertExplorationSchema = async (store: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    const [ship, world] = await Promise.all([store.resolveObject(OBJECTS.ship), store.resolveObject(OBJECTS.world)])
    assertField(ship, 'OwnerUserId', 'STRING')
    assertField(ship, 'WorldId', 'REF')
    assertField(ship, 'ActiveTransferId', 'STRING')
    assertField(ship, 'ControllerId', 'STRING')
    assertField(ship, 'ControllerFencingToken', 'NUMBER')
    assertField(ship, 'ControllerExpiresAtMs', 'NUMBER')
    assertField(world, 'Code', 'STRING')
}

const controlRequired = (operationId: string): MmoommRuntimeCommandExecution => ({
    response: commandResponse(operationId, { status: 'control_required' })
})

const resolveAuthoritativePosition = async (context: MmoommRuntimeCommandContext): Promise<{ x: number; y: number; z: number } | null> => {
    let rooms: Array<{ roomId: string; scopeId: string }>
    try {
        rooms = await queryFixedTickRoomsForApplication(context.applicationId, context.workspaceId)
    } catch {
        return null
    }
    const matchingRooms = rooms.filter((room) => room.scopeId === context.runtimeScopeId)
    if (matchingRooms.length === 0) return null
    if (matchingRooms.length !== 1 || matchingRooms[0].roomId.length === 0) commandUnavailable()

    let rawContext: unknown | null
    try {
        rawContext = await matchMaker.remoteRoomCall<ExplorationRoom, 'resolveParticipantContext'>(
            matchingRooms[0].roomId,
            'resolveParticipantContext',
            [context.actorId],
            ROOM_CONTEXT_TIMEOUT_MS
        )
    } catch {
        return null
    }
    if (rawContext === null || rawContext === undefined) return null
    const parsed = participantContextSchema.safeParse(rawContext)
    if (parsed.success === false) return commandUnavailable()
    return parsed.data.position
}

const executeJournal = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    operationId: string
    payload: PlainRecord
}): Promise<MmoommRuntimeCommandExecution> => {
    const store = createRuntimeMmoommExplorationStore(params.executor)
    const requestedLimit = params.payload.limit
    const limit = typeof requestedLimit === 'number' ? requestedLimit : MAX_JOURNAL_ENTRIES
    const journal = await store.listDiscoveries(scopeFor(params.context), limit)
    return { response: commandResponse(params.operationId, { journal }) }
}

const executeScan = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    operationId: string
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const domainStore = createMmoommDomainStore({
        executor: params.executor,
        schemaName: params.context.schemaName,
        workspaceId: params.context.workspaceId,
        workspacesEnabled: params.context.workspacesEnabled,
        actorId: params.context.actorId
    })
    await assertExplorationSchema(domainStore)

    const ship = await domainStore.findByField(OBJECTS.ship, 'OwnerUserId', params.context.actorId)
    if (!ship || readFieldString(ship, 'OwnerUserId').toLowerCase() !== params.context.actorId.toLowerCase()) {
        return controlRequired(params.operationId)
    }
    const activeTransferId = ship.fields.ActiveTransferId
    const controllerId = ship.fields.ControllerId
    const fencingToken = readFiniteNumber(ship.fields.ControllerFencingToken)
    const leaseExpiresAtMs = readFiniteNumber(ship.fields.ControllerExpiresAtMs)
    if (
        (activeTransferId !== null && activeTransferId !== undefined && activeTransferId !== '') ||
        typeof controllerId !== 'string' ||
        controllerId.trim().length === 0 ||
        fencingToken === null ||
        !Number.isSafeInteger(fencingToken) ||
        fencingToken < 1 ||
        leaseExpiresAtMs === null ||
        !Number.isSafeInteger(leaseExpiresAtMs) ||
        leaseExpiresAtMs <= params.nowMs
    ) {
        return controlRequired(params.operationId)
    }

    const worldId = readFieldString(ship, 'WorldId')
    if (!isUuidV7(worldId)) commandUnavailable()
    const world = await domainStore.findById(OBJECTS.world, worldId, false)
    const worldCodeResult = worldCodeSchema.safeParse(readFieldString(world, 'Code'))
    if (worldCodeResult.success === false) return commandUnavailable()

    const position = await resolveAuthoritativePosition(params.context)
    if (!position) return controlRequired(params.operationId)

    const explorationStore = createRuntimeMmoommExplorationStore(params.executor)
    const throttle = await explorationStore.consumeScanAttempt(scopeFor(params.context), params.nowMs, SCAN_COOLDOWN_MS)
    if (!throttle.allowed) {
        return { response: commandResponse(params.operationId, { status: 'cooldown', retryAfterMs: throttle.retryAfterMs }) }
    }

    const scan = (params.policy as ExplorationPolicy).scanMmoommExploration
    if (typeof scan !== 'function') return commandUnavailable()
    const policyResult = policyResultSchema.safeParse(scan({ worldCode: worldCodeResult.data, position, hasPilotAccess: true }))
    if (policyResult.success === false) return commandUnavailable()
    if (policyResult.data.status === 'no_signal') {
        return { response: commandResponse(params.operationId, { status: 'no_signal' }) }
    }

    const discovery = policyResult.data.discovery
    if (discovery.worldCode !== worldCodeResult.data) commandUnavailable()
    const firstDiscovery = await explorationStore.recordDiscovery({
        ...scopeFor(params.context),
        operationId: params.operationId,
        worldCode: discovery.worldCode,
        siteCode: discovery.code,
        nameEn: discovery.name.en,
        nameRu: discovery.name.ru,
        rewardExperience: discovery.rewardExperience,
        occurredAtMs: params.nowMs
    })
    if (!firstDiscovery) return { response: commandResponse(params.operationId, { status: 'already_discovered' }) }
    return {
        response: commandResponse(params.operationId, {
            status: 'discovered',
            name: discovery.name,
            rewardExperience: discovery.rewardExperience
        })
    }
}

export const executeMmoommExplorationCommand = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    commandName: ExplorationCommandName
    operationId: string
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    if (!isUuidV7(params.operationId) || !Object.prototype.hasOwnProperty.call(explorationPayloadSchemas, params.commandName)) {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    validateScope(params.context, params.nowMs)
    if (params.commandName === 'mmoomm.exploration.journal') {
        return executeJournal({ ...params, payload: params.payload })
    }
    return executeScan(params)
}
