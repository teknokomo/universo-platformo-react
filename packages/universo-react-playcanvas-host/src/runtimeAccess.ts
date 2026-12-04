import type { PlayCanvasVector3Like } from '@teknokomo/platformo-react-contracts/playcanvas/host'

export type PlayCanvasRealtimeStatus =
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

export const isFinitePlayCanvasVector3 = (value: unknown): value is PlayCanvasVector3Like => {
    if (!value || typeof value !== 'object') return false
    const candidate = value as Partial<PlayCanvasVector3Like>
    return Number.isFinite(candidate.x) && Number.isFinite(candidate.y) && Number.isFinite(candidate.z)
}

export const isPlayCanvasMovementEnabled = (status: PlayCanvasRealtimeStatus, canControl: boolean): boolean =>
    (status === 'connected' || status === 'restored') && canControl
