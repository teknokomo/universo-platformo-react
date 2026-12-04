import type { IncomingMessage, Server as HttpServer } from 'http'
import type { Socket } from 'net'
import { createRequire } from 'module'
import type { RequestHandler } from 'express'
import { LocalPresence, Server, matchMaker, type Transport } from '@universo-react/colyseus-server'
import type { ProductRuntimeAdapterRegistry } from './productRuntimeAdapterRegistry'
import type { RuntimeAccessValidator } from './fixedTickSceneRoomTypes'
import { createFixedTickSceneRoom, MAX_MESSAGES_PER_SECOND_PER_CLIENT } from './fixedTickSceneRoom'
import { createSharedServerMatchmakingMiddleware, createSharedServerMatchmakingOriginMiddleware } from './realtimeMatchmaking'
import { loadRoomOptionsFromApplicationSchema } from './realtimeRoomOptions'
import { parseRoomOptions } from './realtimeRoomConfig'
import { initializeRoomAuthSignatureSecret, resolveRoomAuthSignatureSecret, signRoomAuthOptions } from './realtimeRoomAuth'
import { selectRealtimeDbExecutor, setRuntimeAccessValidator } from './realtimeRoomAccess'

const requireModule = createRequire(__filename)
let matchMakerAcceptPromise: Promise<void> | null = null

export interface ApplicationsRealtimeRuntimeHandle {
    gameServer: Server
    roomName: string
    matchmakeMiddleware: RequestHandler
    matchmakeOriginMiddleware: RequestHandler
}

export interface ApplicationsRealtimeRuntimeUpgradeOptions {
    shouldHandleUpgrade?: (request: IncomingMessage) => boolean
    isOriginAllowed?: (request: IncomingMessage) => boolean
    productAdapterRegistry?: ProductRuntimeAdapterRegistry
}

export const FIXED_TICK_SCENE_ROOM_NAME = 'fixed_tick_scene'

export const __applicationsRealtimeRuntimeTestUtils = {
    MAX_MESSAGES_PER_SECOND_PER_CLIENT,
    createFixedTickSceneRoom,
    loadRoomOptionsFromApplicationSchema,
    parseRoomOptions,
    resolveRoomAuthSignatureSecret,
    selectRealtimeDbExecutor,
    signRoomAuthOptions,
    setRuntimeAccessValidatorForTests: (validator: RuntimeAccessValidator | null) => {
        setRuntimeAccessValidator(validator)
    }
}

/** Mounts one single-process Colyseus runtime while retaining Platformo transport/auth policy. */
export const attachApplicationsRealtimeRuntime = async (
    server: HttpServer,
    options: ApplicationsRealtimeRuntimeUpgradeOptions = {}
): Promise<ApplicationsRealtimeRuntimeHandle> => {
    initializeRoomAuthSignatureSecret()
    if (process.env.COLYSEUS_CLOUD) {
        throw new Error('COLYSEUS_CLOUD must not be set: Universo realtime pins an explicit single-process presence configuration')
    }
    const { WebSocketTransport } = requireModule('@colyseus/ws-transport') as {
        WebSocketTransport: new (options: { server: HttpServer }) => Transport
    }
    const { Schema, MapSchema, defineTypes } = requireModule('@colyseus/schema') as {
        Schema: new () => object
        MapSchema: new () => unknown
        defineTypes: (type: unknown, fields: Record<string, unknown>) => void
    }
    const roomName = FIXED_TICK_SCENE_ROOM_NAME
    const upgradeListeners = new Map<(...args: unknown[]) => void, (...args: unknown[]) => void>()
    const rejectUpgrade = (socket: Socket | undefined) => {
        if (!socket || socket.destroyed) return
        socket.destroy()
    }

    // A shared HTTP server must explicitly opt into an origin policy.
    const isOriginAllowed = options.isOriginAllowed ?? (() => false)
    const filteredServer = new Proxy(server, {
        get(target, prop, receiver) {
            if (prop === 'on' || prop === 'addListener') {
                return (event: string, listener: (...args: unknown[]) => void) => {
                    if (event !== 'upgrade') {
                        target.on(event, listener)
                        return receiver
                    }
                    const wrapped = (...args: unknown[]) => {
                        const [request, socket, head] = args
                        const incomingRequest = request as IncomingMessage
                        if (options.shouldHandleUpgrade?.(incomingRequest) === false) return
                        if (!isOriginAllowed(incomingRequest)) {
                            // Strip control characters so a crafted header cannot forge logs.
                            const deniedOrigin = String(incomingRequest.headers.origin ?? '')
                                .replace(/[^\x20-\x7e]/g, '')
                                .slice(0, 100)
                            console.warn(
                                `[applicationsRealtime] WebSocket upgrade rejected for origin "${deniedOrigin}" — add it to APPLICATION_REALTIME_WS_ORIGINS`
                            )
                            rejectUpgrade(socket as Socket | undefined)
                            return
                        }
                        listener(request, socket, head)
                    }
                    upgradeListeners.set(listener, wrapped)
                    target.on('upgrade', wrapped)
                    return receiver
                }
            }
            if (prop === 'off' || prop === 'removeListener') {
                return (event: string, listener: (...args: unknown[]) => void) => {
                    if (event !== 'upgrade') {
                        target.removeListener(event, listener)
                        return receiver
                    }
                    const wrapped = upgradeListeners.get(listener)
                    if (wrapped) {
                        target.removeListener('upgrade', wrapped)
                        upgradeListeners.delete(listener)
                    }
                    return receiver
                }
            }
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
        }
    })

    const gameServer = new Server({
        presence: new LocalPresence(),
        transport: new WebSocketTransport({ server: filteredServer }),
        gracefullyShutdown: false,
        greet: false
    })
    gameServer
        .define(roomName, createFixedTickSceneRoom(Schema, MapSchema, defineTypes, options.productAdapterRegistry))
        .filterBy(['scopeId'])
    matchMakerAcceptPromise ??= matchMaker.accept()
    await matchMakerAcceptPromise

    return {
        gameServer,
        roomName,
        matchmakeMiddleware: createSharedServerMatchmakingMiddleware(options.productAdapterRegistry, isOriginAllowed),
        matchmakeOriginMiddleware: createSharedServerMatchmakingOriginMiddleware(isOriginAllowed)
    }
}
