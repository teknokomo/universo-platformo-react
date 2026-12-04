import type { Dispatch, SetStateAction } from 'react'
import * as pc from '@universo-react/playcanvas-engine'
import { Client, dropAcknowledgedPredictions, type Room } from '@universo-react/colyseus-client'
import type { Vector3Like } from '@universo-react/playcanvas-engine'
import { normalizeForward } from '@universo-react/playcanvas-host'
import type { FlightControlRuntimeApi, RemoteShipRenderState, RemoteShipsRuntimeApi } from './playcanvasRuntimeMath'
import { isFiniteVector3, type FixedTickSceneState, type FixedTickShipState, type RealtimeStatus } from './playcanvasMmoommRuntimeContract'

export interface MmoommRealtimeConnectionOptions {
    applicationId?: string
    apiBaseUrl: string
    runtimeAccessMode: 'member' | 'public'
    widgetId?: string
    currentWorkspaceId?: string | null
    objectCollectionId?: string | null
    moduleCodename: string | null
    canvas: HTMLCanvasElement
    canControlScene: boolean
    controlledObjectId: string
    entities: Map<string, pc.Entity>
    isDisposed(): boolean
    resolveFlightControl(): FlightControlRuntimeApi | null
    resolveRemoteShips(): RemoteShipsRuntimeApi | null
    localShipIdRef: { current: string | null }
    intentSeqRef: { current: number }
    predictionQueueRef: { current: Array<{ seq: number; target: Vector3Like | null }> }
    authoritativeUpdateCountRef: { current: number }
    setRealtimeStatus: Dispatch<SetStateAction<RealtimeStatus>>
    setParticipantSummary: Dispatch<SetStateAction<{ total: number; remote: number }>>
    setLocalShipAssigned: Dispatch<SetStateAction<boolean>>
}

export interface MmoommRealtimeConnection {
    ready: Promise<void>
    getRoom(): Room<unknown, FixedTickSceneState> | null
    dispose(): void
}

export const connectMmoommRealtime = (options: MmoommRealtimeConnectionOptions): MmoommRealtimeConnection => {
    const {
        applicationId,
        apiBaseUrl,
        runtimeAccessMode,
        widgetId,
        currentWorkspaceId,
        objectCollectionId,
        moduleCodename,
        canvas,
        canControlScene,
        controlledObjectId,
        entities,
        isDisposed,
        resolveFlightControl,
        resolveRemoteShips,
        localShipIdRef,
        intentSeqRef,
        predictionQueueRef,
        authoritativeUpdateCountRef,
        setRealtimeStatus,
        setParticipantSummary,
        setLocalShipAssigned
    } = options
    let disposed = false
    let room: Room<unknown, FixedTickSceneState> | null = null
    let resolveReady: () => void = () => undefined
    const ready = new Promise<void>((resolve) => {
        resolveReady = resolve
    })
    const leaveRoom = (target: Room<unknown, FixedTickSceneState> | null): void => {
        const leaving = target?.leave(true)
        if (leaving) void leaving.catch(() => undefined)
    }

    const readShipEntries = (state: FixedTickSceneState | undefined): Array<[string, FixedTickShipState]> => {
        const ships = state?.ships
        if (!ships) {
            return []
        }
        if (ships instanceof Map) {
            return Array.from(ships.entries())
        }
        if (typeof ships.forEach === 'function') {
            const entries: Array<[string, FixedTickShipState]> = []
            ships.forEach((value, key) => entries.push([key, value]))
            return entries
        }
        if (typeof ships === 'object') {
            return Object.entries(ships as Record<string, FixedTickShipState>)
        }
        return []
    }

    const readAuthoritativePosition = (state: FixedTickSceneState | undefined, localShipId: string | null): Vector3Like | null => {
        const localShip = localShipId
            ? readShipEntries(state).find(([id, ship]) => id === localShipId || ship.shipId === localShipId)?.[1]
            : null
        const position = localShip?.position ?? state?.ship?.position
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
            return null
        }
        return { x: position.x, y: position.y, z: position.z }
    }

    const resolveRealtimeEndpoint = (apiBaseUrl: string) => {
        if (typeof window === 'undefined') {
            return 'ws://127.0.0.1:2567'
        }

        const runtimeApiUrl = new URL(apiBaseUrl.trim() || '/api/v1', window.location.origin)
        const protocol = runtimeApiUrl.protocol === 'https:' ? 'wss:' : 'ws:'
        return `${protocol}//${runtimeApiUrl.host}`
    }

    const buildRuntimeApiUrl = (apiBaseUrl: string, path: string): string => {
        const normalizedBase = apiBaseUrl.replace(/\/$/, '')
        const apiPath = `${normalizedBase}${path.startsWith('/') ? path : `/${path}`}`
        return /^https?:\/\//i.test(normalizedBase) ? new URL(apiPath).toString() : new URL(apiPath, window.location.origin).toString()
    }

    const resolveCsrfToken = async (apiBaseUrl: string): Promise<string> => {
        const response = await fetch(buildRuntimeApiUrl(apiBaseUrl, '/auth/csrf'), { credentials: 'include' })
        if (!response.ok) {
            throw Object.assign(new Error('Realtime authorization failed'), { status: response.status })
        }

        const payload = (await response.json()) as { csrfToken?: unknown }
        if (typeof payload.csrfToken !== 'string' || payload.csrfToken.trim().length === 0) {
            throw Object.assign(new Error('Realtime authorization failed'), { status: 403 })
        }
        return payload.csrfToken
    }

    let restoredTimer: number | null = null
    let lastRealtimeStatus: RealtimeStatus = 'connecting'

    const clearRealtimeTimers = () => {
        if (restoredTimer) {
            window.clearTimeout(restoredTimer)
            restoredTimer = null
        }
    }

    const updateRealtimeStatus = (status: RealtimeStatus) => {
        if (isDisposed()) return
        lastRealtimeStatus = status
        setRealtimeStatus(status)
        canvas.dataset.realtimeStatus = status
    }

    const resolveRealtimeFailureStatus = (cause: unknown, isReconnect: boolean): RealtimeStatus => {
        const code = Number((cause as { code?: unknown; status?: unknown; statusCode?: unknown })?.code)
        const status = Number((cause as { code?: unknown; status?: unknown; statusCode?: unknown })?.status)
        const statusCode = Number((cause as { code?: unknown; status?: unknown; statusCode?: unknown })?.statusCode)
        const values = [code, status, statusCode]
        if (values.some((value) => value === 401 || value === 403 || value === 4423)) {
            return 'unauthorized'
        }
        if (values.some((value) => value === 409 || value === 426)) {
            return 'version_mismatch'
        }
        if (values.some((value) => value === 421 || value === 429 || value === 4421)) {
            return 'room_full'
        }
        return isReconnect ? 'failed_reconnect' : 'disconnected'
    }

    const connectRealtime = async () => {
        if (!applicationId) {
            updateRealtimeStatus('unavailable')
            resolveReady()
            return
        }

        updateRealtimeStatus('connecting')
        try {
            const csrfToken = await resolveCsrfToken(apiBaseUrl)
            const client = new Client(resolveRealtimeEndpoint(apiBaseUrl), {
                headers: { 'X-CSRF-Token': csrfToken }
            })
            const joinedRoom = await client.joinOrCreate<FixedTickSceneState>('fixed_tick_scene', {
                accessMode: runtimeAccessMode,
                applicationId,
                widgetId,
                workspaceId: currentWorkspaceId ?? undefined,
                objectCollectionId,
                moduleCodename: moduleCodename ?? undefined
            })
            if (isDisposed()) {
                await joinedRoom.leave(true)
                return
            }
            joinedRoom.reconnection.enabled = true
            joinedRoom.reconnection.minUptime = 0
            joinedRoom.reconnection.maxRetries = 10
            joinedRoom.reconnection.minDelay = 250
            joinedRoom.reconnection.maxDelay = 2000
            room = joinedRoom
            const updateAuthoritativeState = (state: FixedTickSceneState): void => {
                if (isDisposed()) return
                const shipEntries = readShipEntries(state)
                const localShip = localShipIdRef.current
                    ? shipEntries.find(([id, ship]) => id === localShipIdRef.current || ship.shipId === localShipIdRef.current)?.[1]
                    : null
                const primaryShipId =
                    localShipIdRef.current ??
                    (!canControlScene && shipEntries.length > 0 ? shipEntries[0][1].shipId ?? shipEntries[0][0] : null)
                const remoteShips = new Map<string, RemoteShipRenderState>()
                for (const [shipId, ship] of shipEntries) {
                    const id = ship.shipId ?? shipId
                    if (id === primaryShipId || !ship.position) {
                        continue
                    }
                    remoteShips.set(id, {
                        position: { x: ship.position.x, y: ship.position.y, z: ship.position.z },
                        heading: ship.heading ? normalizeForward(ship.heading) : null
                    })
                }
                if (localShip && typeof localShip.lastProcessedInputSeq === 'number') {
                    intentSeqRef.current = Math.max(intentSeqRef.current, localShip.lastProcessedInputSeq)
                    predictionQueueRef.current = dropAcknowledgedPredictions(predictionQueueRef.current, localShip.lastProcessedInputSeq)
                    const nextPredictedTarget =
                        predictionQueueRef.current[predictionQueueRef.current.length - 1]?.target ??
                        (remoteShips.size === 0 && localShip.hasTarget === true && localShip.target ? localShip.target : null)
                    resolveFlightControl()?.applyPredictionAck(nextPredictedTarget, localShip.speed)
                    resolveFlightControl()?.setPendingPredictionCount(predictionQueueRef.current.length)
                    canvas.dataset.lastProcessedInputSeq = String(localShip.lastProcessedInputSeq)
                    canvas.dataset.pendingPredictionCount = String(predictionQueueRef.current.length)
                }
                if (primaryShipId && !localShipIdRef.current && !canControlScene) {
                    canvas.dataset.observedShipAssigned = 'true'
                }
                const authoritativeVelocity =
                    localShip?.velocity && isFiniteVector3(localShip.velocity)
                        ? { x: localShip.velocity.x, y: localShip.velocity.y, z: localShip.velocity.z }
                        : null
                const authoritativePosition = readAuthoritativePosition(state, primaryShipId)
                // E2E oracle: the ROOM's ship position (the client
                // entity may be a prediction running ahead of the
                // server — range checks and arrivals must use this one).
                if (authoritativePosition) {
                    canvas.dataset.authoritativeShipX = authoritativePosition.x.toFixed(2)
                    canvas.dataset.authoritativeShipY = authoritativePosition.y.toFixed(2)
                    canvas.dataset.authoritativeShipZ = authoritativePosition.z.toFixed(2)
                } else {
                    delete canvas.dataset.authoritativeShipX
                    delete canvas.dataset.authoritativeShipY
                    delete canvas.dataset.authoritativeShipZ
                }
                const flightControl = resolveFlightControl()
                flightControl?.setAuthoritativeState(authoritativePosition, authoritativeVelocity)
                if (!flightControl && authoritativePosition) {
                    const controlledEntity = entities.get(controlledObjectId)
                    controlledEntity?.setPosition(authoritativePosition.x, authoritativePosition.y, authoritativePosition.z)
                }
                resolveRemoteShips()?.applySnapshot(remoteShips)
                const nextParticipantSummary = {
                    total: shipEntries.length || (state.ship?.position ? 1 : 0),
                    remote: remoteShips.size
                }
                setParticipantSummary((current) =>
                    current.total === nextParticipantSummary.total && current.remote === nextParticipantSummary.remote
                        ? current
                        : nextParticipantSummary
                )
                canvas.dataset.shipCount = String(nextParticipantSummary.total)
                canvas.dataset.remoteShipCount = String(nextParticipantSummary.remote)
                const firstRemoteShip = remoteShips.values().next().value as RemoteShipRenderState | undefined
                if (firstRemoteShip) {
                    canvas.dataset.remoteShipX = firstRemoteShip.position.x.toFixed(2)
                    canvas.dataset.remoteShipY = firstRemoteShip.position.y.toFixed(2)
                    canvas.dataset.remoteShipZ = firstRemoteShip.position.z.toFixed(2)
                    if (firstRemoteShip.heading) {
                        canvas.dataset.remoteShipForwardX = firstRemoteShip.heading.x.toFixed(4)
                        canvas.dataset.remoteShipForwardY = firstRemoteShip.heading.y.toFixed(4)
                        canvas.dataset.remoteShipForwardZ = firstRemoteShip.heading.z.toFixed(4)
                    } else {
                        delete canvas.dataset.remoteShipForwardX
                        delete canvas.dataset.remoteShipForwardY
                        delete canvas.dataset.remoteShipForwardZ
                    }
                } else {
                    delete canvas.dataset.remoteShipX
                    delete canvas.dataset.remoteShipY
                    delete canvas.dataset.remoteShipZ
                    delete canvas.dataset.remoteShipForwardX
                    delete canvas.dataset.remoteShipForwardY
                    delete canvas.dataset.remoteShipForwardZ
                }
                if (authoritativePosition) {
                    authoritativeUpdateCountRef.current += 1
                    canvas.dataset.authoritativeUpdates = String(authoritativeUpdateCountRef.current)
                }
            }
            ;(joinedRoom as unknown as { onMessage?: (type: string, callback: (payload: unknown) => void) => void }).onMessage?.(
                'local_ship_assigned',
                (payload) => {
                    const shipId = (payload as { shipId?: unknown })?.shipId
                    if (typeof shipId === 'string' && shipId.trim()) {
                        localShipIdRef.current = shipId
                        setLocalShipAssigned(true)
                        canvas.dataset.localShipIdAssigned = 'true'
                        updateAuthoritativeState(joinedRoom.state)
                        const assignedPosition = readAuthoritativePosition(joinedRoom.state, shipId)
                        const controlledEntity = entities.get(controlledObjectId)
                        if (assignedPosition && controlledEntity) {
                            controlledEntity.setPosition(assignedPosition.x, assignedPosition.y, assignedPosition.z)
                            resolveFlightControl()?.syncPosition(assignedPosition)
                        }
                    }
                }
            )
            joinedRoom.send('identify_local_ship', {})
            updateRealtimeStatus('connected')
            updateAuthoritativeState(joinedRoom.state)
            joinedRoom.onStateChange(updateAuthoritativeState)
            ;(joinedRoom as unknown as { onDrop?: (callback: () => void) => void }).onDrop?.(() => {
                if (!isDisposed()) {
                    updateRealtimeStatus('reconnecting')
                    clearRealtimeTimers()
                }
            })
            ;(joinedRoom as unknown as { onReconnect?: (callback: () => void) => void }).onReconnect?.(() => {
                if (isDisposed()) {
                    return
                }
                updateRealtimeStatus('restored')
                canvas.dataset.reconnectRestored = 'true'
                clearRealtimeTimers()
                restoredTimer = window.setTimeout(() => {
                    if (!isDisposed()) {
                        updateRealtimeStatus('connected')
                    }
                    restoredTimer = null
                }, 1200)
                joinedRoom.send('identify_local_ship', {})
                updateAuthoritativeState(joinedRoom.state)
            })
            joinedRoom.onLeave((code?: number) => {
                if (isDisposed()) {
                    return
                }
                room = null
                clearRealtimeTimers()
                updateRealtimeStatus(
                    code === 4421
                        ? 'room_full'
                        : code === 4423
                        ? 'unauthorized'
                        : code === 4214 || lastRealtimeStatus === 'reconnecting'
                        ? 'failed_reconnect'
                        : 'disconnected'
                )
            })
            resolveReady()
        } catch (cause) {
            room = null
            resolveFlightControl()?.clearAuthoritativeState()
            setLocalShipAssigned(false)
            updateRealtimeStatus(resolveRealtimeFailureStatus(cause, false))
            resolveReady()
        }
    }

    void connectRealtime()

    return {
        ready,
        getRoom: () => room,
        dispose: () => {
            if (disposed) return
            disposed = true
            clearRealtimeTimers()
            leaveRoom(room)
            room = null
            setParticipantSummary({ total: 0, remote: 0 })
            setLocalShipAssigned(false)
        }
    }
}
