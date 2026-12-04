import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { MmoommVisualLabScene, PlayCanvasRuntimeScriptManifest } from '@universo-react/types'
import type { Vector3Like } from '@universo-react/playcanvas-engine'
import type { CanvasPickResult, PlayCanvasSceneObjectConfig } from '@universo-react/playcanvas-host'

export type SceneObjectConfig = PlayCanvasSceneObjectConfig

export interface FixedTickSceneState {
    ships?:
        | Map<string, FixedTickShipState>
        | Record<string, FixedTickShipState>
        | { forEach?: (callback: (value: FixedTickShipState, key: string) => void) => void }
    ship?: {
        position?: Vector3Like
    }
}

export interface FixedTickShipState {
    shipId?: string
    displayName?: string
    connected?: boolean
    lastProcessedInputSeq?: number
    position?: Vector3Like
    velocity?: Vector3Like
    heading?: Vector3Like
    target?: Vector3Like
    hasTarget?: boolean
    speed?: number
}

export type RealtimeStatus =
    | 'connecting'
    | 'connected'
    | 'reconnecting'
    | 'restored'
    | 'failed_reconnect'
    | 'disconnected'
    | 'unauthorized'
    | 'unavailable'
    | 'room_full'
    | 'version_mismatch'

export type PlayCanvasControlCanvas = HTMLCanvasElement & {
    __playcanvasMoveToTarget?: (target: Vector3Like | null, objectId?: string) => void
    __playcanvasPickAt?: (clientX: number, clientY: number, includeFlightPlane: boolean) => CanvasPickResult | null
    __playcanvasPickAsteroid?: (clientX: number, clientY: number) => { code: string; point: Vector3Like } | null
    __playcanvasPlayMiningEffect?: (detail: {
        asteroidCode: string
        chunkMassesKg: number[]
        lifetimeMs: number
        reducedMotion: boolean
    }) => void
}

export const isRealtimeMovementEnabled = (status: RealtimeStatus, canControlScene: boolean): boolean =>
    (status === 'connected' || status === 'restored') && canControlScene

export const isFiniteVector3 = (value: unknown): value is Vector3Like => {
    if (!value || typeof value !== 'object') {
        return false
    }
    const candidate = value as Partial<Vector3Like>
    return Number.isFinite(candidate.x) && Number.isFinite(candidate.y) && Number.isFinite(candidate.z)
}

export interface PlayCanvasRuntimeSceneConfig {
    intentDistance?: number
    cruiseSpeed?: number
}

export interface PlayCanvasMmoommRuntimeOptions {
    sceneReady: boolean
    canvasRef: MutableRefObject<HTMLCanvasElement | null>
    containerRef: MutableRefObject<HTMLDivElement | null>
    applicationId?: string
    apiBaseUrl: string
    canControlScene: boolean
    currentWorkspaceId?: string | null
    objectCollectionId?: string | null
    moduleCodename: string | null
    runtimeAccessMode: 'member' | 'public'
    widgetId?: string
    sceneObjects: SceneObjectConfig[]
    controlledObjectId: string
    targetObjectId?: string
    visualLabScene?: MmoommVisualLabScene
    requiresRuntimeModule: boolean
    publishedManifestScripts: PlayCanvasRuntimeScriptManifest[]
    selectedModuleCodename?: string | null
    sceneConfig?: PlayCanvasRuntimeSceneConfig
    cameraConfig?: unknown
    loadFailedMessageRef: MutableRefObject<string>
    scriptLoadFailedMessageRef: MutableRefObject<string>
    webglUnavailableMessageRef: MutableRefObject<string>
    setError: Dispatch<SetStateAction<string | null>>
    setReady: Dispatch<SetStateAction<boolean>>
    setRealtimeStatus: Dispatch<SetStateAction<RealtimeStatus>>
    setParticipantSummary: Dispatch<SetStateAction<{ total: number; remote: number }>>
    setLocalShipAssigned: Dispatch<SetStateAction<boolean>>
}
