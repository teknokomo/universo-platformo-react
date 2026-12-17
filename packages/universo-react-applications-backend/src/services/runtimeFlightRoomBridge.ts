import { matchMaker } from '@universo-react/colyseus-server'
import { z } from 'zod'

import { FIXED_TICK_SCENE_ROOM_NAME } from '../realtime/applicationsRealtimeRuntime'

export interface FlightStationTarget {
    id: string
    position: { x: number; y: number; z: number }
}

export interface FlightContext {
    shipId?: string
    position: { x: number; y: number; z: number }
    stations: FlightStationTarget[]
}

const DESCRIBE_SHIP_TIMEOUT_MS = 2_000
const flightVectorSchema = z
    .object({
        x: z.number().finite().min(-100_000).max(100_000),
        y: z.number().finite().min(-100_000).max(100_000),
        z: z.number().finite().min(-100_000).max(100_000)
    })
    .strict()
const flightContextSchema = z
    .object({
        shipId: z.string().min(1).max(128).optional(),
        position: flightVectorSchema,
        stations: z
            .array(
                z
                    .object({
                        id: z.string().min(1).max(128),
                        position: flightVectorSchema
                    })
                    .strict()
            )
            .max(256)
    })
    .strict()

type DescribableFixedTickRoom = {
    resolveParticipantContext: (userId: string) => Promise<unknown | null>
}

/**
 * Server-side bridge between the economy REST routes and the authoritative
 * Colyseus flight state. The ship position never comes from the client: it is
 * read from the live room that owns the user's flight session. A missing or
 * disposed room yields null, which callers map to ECONOMY_NOT_AT_STATION.
 */
export async function describeFlightContext(
    applicationId: string,
    userId: string,
    workspaceId: string | null
): Promise<FlightContext | null> {
    let rooms: Array<{ roomId: string; scopeId: string }>
    try {
        rooms = await queryFixedTickRoomsForApplication(applicationId, workspaceId)
    } catch {
        return null
    }

    for (const room of rooms) {
        try {
            const context = await matchMaker.remoteRoomCall<DescribableFixedTickRoom, 'resolveParticipantContext'>(
                room.roomId,
                'resolveParticipantContext',
                [userId],
                DESCRIBE_SHIP_TIMEOUT_MS
            )
            const parsed = flightContextSchema.safeParse(context)
            if (parsed.success) return parsed.data
        } catch {
            // Room disposed between the query and the call, or IPC timeout in a
            // multi-process setup — treat as "no session" and keep probing.
        }
    }

    return null
}

/** Resolves the controlled ship and its position from the unique live room selected by the authenticated runtime scope. */
export async function describeFlightContextForRuntimeScope(
    applicationId: string,
    userId: string,
    workspaceId: string | null,
    runtimeScopeId: string
): Promise<FlightContext | null> {
    if (!runtimeScopeId.startsWith(`${applicationId}:`)) return null
    let rooms: Array<{ roomId: string; scopeId: string }>
    try {
        rooms = await queryFixedTickRoomsForApplication(applicationId, workspaceId)
    } catch {
        return null
    }
    const matchingRooms = rooms.filter((room) => room.scopeId === runtimeScopeId)
    if (matchingRooms.length !== 1 || matchingRooms[0].roomId.length === 0) return null
    try {
        const context = await matchMaker.remoteRoomCall<DescribableFixedTickRoom, 'resolveParticipantContext'>(
            matchingRooms[0].roomId,
            'resolveParticipantContext',
            [userId],
            DESCRIBE_SHIP_TIMEOUT_MS
        )
        const parsed = flightContextSchema.safeParse(context)
        return parsed.success ? parsed.data : null
    } catch {
        return null
    }
}

/**
 * Enumerate live fixed-tick rooms belonging to one application, scoped to the
 * requesting workspace (scopeId prefix match + room metadata workspace
 * equality). Rooms joined without a workspace (`'global'` / metadata null) only
 * match workspace-less requests, so a docked ship in one workspace can never
 * enable trades in another (Greptile P1, QA 2026-11-17).
 */
export async function queryFixedTickRoomsForApplication(
    applicationId: string,
    workspaceId: string | null
): Promise<Array<{ roomId: string; scopeId: string }>> {
    const rooms = await matchMaker.query({ name: FIXED_TICK_SCENE_ROOM_NAME })
    return rooms
        .map((room) => ({
            roomId: String(room.roomId),
            scopeId: String(room.metadata?.scopeId ?? ''),
            productId: typeof room.metadata?.productId === 'string' ? room.metadata.productId : null,
            roomWorkspaceId:
                room.metadata?.workspaceId === null || room.metadata?.workspaceId === undefined ? null : String(room.metadata.workspaceId)
        }))
        .filter(
            (room) =>
                room.scopeId.startsWith(`${applicationId}:`) &&
                room.productId === 'universo-mmoomm' &&
                room.roomWorkspaceId === (workspaceId && workspaceId.trim() !== '' ? workspaceId : null)
        )
        .map((room) => ({ roomId: room.roomId, scopeId: room.scopeId }))
}
