import type { Client as RoomClient } from '@universo-react/colyseus-server'
import type {
    PlayCanvasRuntimeRoomClient,
    PlayCanvasRuntimeSceneConfig,
    PlayCanvasVector3Like
} from '@teknokomo/platformo-react-contracts/playcanvas/host'

export type RealtimeVector3 = PlayCanvasVector3Like
export type RuntimeSceneObjectConfig = NonNullable<PlayCanvasRuntimeSceneConfig['objects']>[number]
/** Product-owned scene data is carried across the host boundary without gameplay interpretation. */
export type RuntimeSceneConfig = PlayCanvasRuntimeSceneConfig

export interface FixedTickSceneRoomOptions {
    scopeId: string
    accessMode: 'member' | 'public'
    applicationId: string
    roomPartitionId: string | null
    publicationId: string | null
    workspaceId: string | null
    objectCollectionId: string | null
    currentUserId: string | null
    displayName: string | null
    clientCanControl: boolean
    scene: RuntimeSceneConfig
    productConfiguration: unknown
    runtimeModuleId: string | null
    runtimeModuleChecksum: string | null
    roomConfigHash: string | null
    productId: string | null
    productVersion: string | null
    protocolVersion: number | null
    schemaFingerprint: string | null
    authIssuedAt: number
    authNonce: string | null
    serverAuthSignature: string | null
}

export const DEFAULT_ROOM_OPTIONS: FixedTickSceneRoomOptions = {
    scopeId: 'default',
    accessMode: 'member',
    applicationId: 'default',
    roomPartitionId: null,
    publicationId: null,
    workspaceId: null,
    objectCollectionId: null,
    currentUserId: null,
    displayName: null,
    clientCanControl: false,
    scene: { objects: [] },
    productConfiguration: null,
    runtimeModuleId: null,
    runtimeModuleChecksum: null,
    roomConfigHash: null,
    productId: null,
    productVersion: null,
    protocolVersion: null,
    schemaFingerprint: null,
    authIssuedAt: 0,
    authNonce: null,
    serverAuthSignature: null
}

export interface RealtimeClientAuth {
    clientCanControl?: unknown
    userId?: unknown
    displayName?: unknown
    applicationId?: unknown
    scopeId?: unknown
    roomPartitionId?: unknown
    workspaceId?: unknown
    objectCollectionId?: unknown
    roomConfigHash?: unknown
    productId?: unknown
    productVersion?: unknown
    protocolVersion?: unknown
    schemaFingerprint?: unknown
}

export interface RoomClientSession {
    client: RoomClient
    participant: PlayCanvasRuntimeRoomClient
    userId: string | null
    canControl: boolean
    active: boolean
}

export interface RuntimeAccessSubject {
    ownerUserId: string | null
    canControl: boolean
}

export type RuntimeAccessValidator = (subject: RuntimeAccessSubject, roomOptions: FixedTickSceneRoomOptions) => Promise<boolean>
