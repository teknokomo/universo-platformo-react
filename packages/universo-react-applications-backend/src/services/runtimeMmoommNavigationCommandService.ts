import { isUuidV7 } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import {
    commandResponse,
    commandUnavailable,
    OBJECTS,
    readFieldNumber,
    readFieldString,
    readFiniteNumber,
    readString
} from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import { describeFlightContextForRuntimeScope } from './runtimeFlightRoomBridge'

const MAX_WORLDS = 64
const MAX_GATES = 256
const worldCodeSchema = z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_-]{0,63}$/u)
const routeCodeSchema = z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/u)
const localizedNameSchema = z.string().trim().min(1).max(256)
const vectorCoordinateSchema = z.number().finite().min(-100_000).max(100_000)

export const navigationPayloadSchemas = {
    'mmoomm.navigation.snapshot': z.object({}).strict()
} as const

type WorldView = {
    id: string
    code: string
    name: { en: string; ru: string }
    isCurrent: boolean
}

type GateView = {
    id: string
    name: { en: string; ru: string }
    routeCode: string
    destinationGateId: string
    destinationWorldId: string
    destinationWorldName: { en: string; ru: string }
    distance: number
    interactionRange: number
    inRange: boolean
}

const assertObjectFields = async (
    store: ReturnType<typeof createMmoommDomainStore>,
    codename: string,
    fields: readonly (readonly [string, string])[]
): Promise<void> => {
    const object = await store.resolveObject(codename)
    for (const [fieldCodename, dataType] of fields) {
        if (object.fields.get(fieldCodename)?.dataType !== dataType) commandUnavailable()
    }
}

const assertWorldSchema = (store: ReturnType<typeof createMmoommDomainStore>): Promise<void> =>
    assertObjectFields(store, OBJECTS.world, [
        ['Code', 'STRING'],
        ['NameEn', 'STRING'],
        ['NameRu', 'STRING'],
        ['IsDefault', 'BOOLEAN']
    ])

const assertGateSchema = async (store: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    await assertObjectFields(store, OBJECTS.gate, [
        ['Code', 'STRING'],
        ['NameEn', 'STRING'],
        ['NameRu', 'STRING'],
        ['RouteCode', 'STRING'],
        ['WorldId', 'REF'],
        ['DestinationWorldId', 'REF'],
        ['PositionX', 'NUMBER'],
        ['PositionY', 'NUMBER'],
        ['PositionZ', 'NUMBER'],
        ['InteractionRange', 'NUMBER']
    ])
}

const readWorld = (row: MmoommDomainRow): WorldView => {
    const code = worldCodeSchema.safeParse(readFieldString(row, 'Code'))
    const nameEn = localizedNameSchema.safeParse(readFieldString(row, 'NameEn'))
    const nameRu = localizedNameSchema.safeParse(readFieldString(row, 'NameRu'))
    if (!isUuidV7(row.id) || code.success === false || nameEn.success === false || nameRu.success === false) {
        return commandUnavailable()
    }
    return {
        id: row.id,
        code: code.data,
        name: { en: nameEn.data, ru: nameRu.data },
        isCurrent: false
    }
}

const readGate = (row: MmoommDomainRow) => {
    const code = routeCodeSchema.safeParse(readFieldString(row, 'Code'))
    const routeCode = routeCodeSchema.safeParse(readFieldString(row, 'RouteCode'))
    const nameEn = localizedNameSchema.safeParse(readFieldString(row, 'NameEn'))
    const nameRu = localizedNameSchema.safeParse(readFieldString(row, 'NameRu'))
    const worldId = readFieldString(row, 'WorldId')
    const destinationWorldId = readFieldString(row, 'DestinationWorldId')
    const position = {
        x: vectorCoordinateSchema.parse(readFieldNumber(row, 'PositionX')),
        y: vectorCoordinateSchema.parse(readFieldNumber(row, 'PositionY')),
        z: vectorCoordinateSchema.parse(readFieldNumber(row, 'PositionZ'))
    }
    const interactionRange = z.number().finite().positive().max(300_000).parse(readFieldNumber(row, 'InteractionRange'))
    if (
        !isUuidV7(row.id) ||
        !isUuidV7(worldId) ||
        !isUuidV7(destinationWorldId) ||
        code.success === false ||
        routeCode.success === false ||
        nameEn.success === false ||
        nameRu.success === false
    ) {
        return commandUnavailable()
    }
    return {
        id: row.id,
        code: code.data,
        worldId,
        destinationWorldId,
        routeCode: routeCode.data,
        name: { en: nameEn.data, ru: nameRu.data },
        position,
        interactionRange
    }
}

const distance = (left: { x: number; y: number; z: number }, right: { x: number; y: number; z: number }): number => {
    const value = Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)
    if (!Number.isFinite(value) || value > 300_000) commandUnavailable()
    return Math.round(value * 100) / 100
}

export const executeMmoommNavigationCommand = async (params: {
    executor: import('@universo-react/utils').DbExecutor
    context: MmoommRuntimeCommandContext
    operationId: string
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    if (!isUuidV7(params.operationId) || !Number.isSafeInteger(params.nowMs) || params.nowMs < 0) commandUnavailable()
    const store = createMmoommDomainStore({
        executor: params.executor,
        schemaName: params.context.schemaName,
        workspaceId: params.context.workspaceId,
        workspacesEnabled: params.context.workspacesEnabled,
        actorId: params.context.actorId
    })
    await Promise.all([
        assertWorldSchema(store),
        assertGateSchema(store),
        assertObjectFields(store, OBJECTS.ship, [
            ['OwnerUserId', 'STRING'],
            ['NameEn', 'STRING'],
            ['NameRu', 'STRING'],
            ['WorldId', 'REF'],
            ['ActiveTransferId', 'STRING']
        ]),
        assertObjectFields(store, OBJECTS.transfer, [
            ['ShipId', 'REF'],
            ['OwnerUserId', 'STRING'],
            ['SourceWorldId', 'REF'],
            ['SourceGateId', 'REF'],
            ['DestinationWorldId', 'REF'],
            ['DestinationGateId', 'REF'],
            ['Status', 'STRING']
        ])
    ])
    const [ship, worldRows, gateRows] = await Promise.all([
        store.findByField(OBJECTS.ship, 'OwnerUserId', params.context.actorId, false),
        store.list({ codename: OBJECTS.world, limit: MAX_WORLDS + 1, orderBy: 'Code' }),
        store.list({ codename: OBJECTS.gate, limit: MAX_GATES + 1, orderBy: 'Code' })
    ])
    if (worldRows.length > MAX_WORLDS || gateRows.length > MAX_GATES) commandUnavailable()
    const worlds = worldRows.map(readWorld)
    if (worlds.length === 0) commandUnavailable()
    const gates = gateRows.map(readGate)
    if (!ship) {
        return { response: commandResponse(params.operationId, { status: 'ship_required', worlds, gates: [] }) }
    }
    if (readFieldString(ship, 'OwnerUserId').toLowerCase() !== params.context.actorId.toLowerCase()) commandUnavailable()

    const currentWorldId = readFieldString(ship, 'WorldId')
    if (!isUuidV7(currentWorldId)) commandUnavailable()
    const currentWorld = worlds.find((world) => world.id === currentWorldId)
    if (currentWorld === undefined) return commandUnavailable()
    currentWorld.isCurrent = true
    const flightContext = await describeFlightContextForRuntimeScope(
        params.context.applicationId,
        params.context.actorId,
        params.context.workspaceId,
        params.context.runtimeScopeId
    )
    const shipName = {
        en: localizedNameSchema.parse(readFieldString(ship, 'NameEn')),
        ru: localizedNameSchema.parse(readFieldString(ship, 'NameRu'))
    }
    const controllerId = readString(ship.fields.ControllerId)
    const controllerFencingToken = readFiniteNumber(ship.fields.ControllerFencingToken)
    const controllerExpiresAtMs = readFiniteNumber(ship.fields.ControllerExpiresAtMs)
    const hasPilotControl = Boolean(
        controllerId &&
            controllerFencingToken !== null &&
            Number.isSafeInteger(controllerFencingToken) &&
            controllerFencingToken > 0 &&
            controllerExpiresAtMs !== null &&
            Number.isSafeInteger(controllerExpiresAtMs) &&
            controllerExpiresAtMs > params.nowMs
    )
    const activeTransferId = readString(ship.fields.ActiveTransferId)
    const activeTransfer = activeTransferId
        ? await store.findById(OBJECTS.transfer, activeTransferId, false).then((row) => {
              const status = readFieldString(row, 'Status')
              const ownerUserId = readFieldString(row, 'OwnerUserId')
              const transferShipId = readFieldString(row, 'ShipId')
              const sourceWorldId = readFieldString(row, 'SourceWorldId')
              const destinationWorldId = readFieldString(row, 'DestinationWorldId')
              const sourceGateId = readFieldString(row, 'SourceGateId')
              const destinationGateId = readFieldString(row, 'DestinationGateId')
              const sourceGate = gates.find((gate) => gate.id === sourceGateId)
              const destinationGate = gates.find((gate) => gate.id === destinationGateId)
              if (
                  !isUuidV7(row.id) ||
                  row.id !== activeTransferId ||
                  transferShipId !== ship.id ||
                  ownerUserId.toLowerCase() !== params.context.actorId.toLowerCase() ||
                  sourceWorldId !== currentWorldId ||
                  !isUuidV7(sourceGateId) ||
                  !isUuidV7(destinationGateId) ||
                  !sourceGate ||
                  !destinationGate ||
                  sourceGate.worldId !== sourceWorldId ||
                  destinationGate.worldId !== destinationWorldId ||
                  sourceGate.destinationWorldId !== destinationWorldId ||
                  destinationGate.destinationWorldId !== sourceWorldId ||
                  sourceGate.routeCode !== destinationGate.routeCode ||
                  !['reserved', 'committed', 'recovering'].includes(status)
              ) {
                  commandUnavailable()
              }
              return {
                  id: row.id,
                  sourceGateId,
                  destinationGateId,
                  status: status as 'reserved' | 'committed' | 'recovering'
              }
          })
        : null
    if (!flightContext) {
        return {
            response: commandResponse(params.operationId, {
                status: 'session_unavailable',
                shipName,
                currentWorld,
                worlds,
                gates: [],
                activeTransfer,
                hasPilotControl
            })
        }
    }
    const gatesFromCurrentWorld: GateView[] = gates
        .filter((gate) => gate.worldId === currentWorldId)
        .flatMap((source) => {
            const destination = gates.find(
                (candidate) =>
                    candidate.id !== source.id &&
                    candidate.worldId === source.destinationWorldId &&
                    candidate.destinationWorldId === source.worldId &&
                    candidate.routeCode === source.routeCode
            )
            const destinationWorld = worlds.find((world) => world.id === source.destinationWorldId)
            if (!destination || !destinationWorld) return []
            const gateDistance = distance(flightContext.position, source.position)
            return [
                {
                    id: source.id,
                    name: source.name,
                    routeCode: source.routeCode,
                    destinationGateId: destination.id,
                    destinationWorldId: destinationWorld.id,
                    destinationWorldName: destinationWorld.name,
                    distance: gateDistance,
                    interactionRange: source.interactionRange,
                    inRange: gateDistance <= source.interactionRange
                }
            ]
        })

    return {
        response: commandResponse(params.operationId, {
            status: 'ready',
            shipName,
            currentWorld,
            worlds,
            gates: gatesFromCurrentWorld,
            activeTransfer,
            hasPilotControl
        })
    }
}
