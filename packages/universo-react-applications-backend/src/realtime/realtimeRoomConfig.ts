import { createHash } from 'crypto'
import stableStringify from 'json-stable-stringify'
import { isUuidV7 } from '@universo-react/utils'
import { DEFAULT_ROOM_OPTIONS, type FixedTickSceneRoomOptions } from './fixedTickSceneRoomTypes'
import { parseProductRuntimeDescriptor } from './productRuntimeSelection'

export const isUuid = (value: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)

export const toRoomOptionRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export const hashRoomConfig = (value: unknown): string =>
    createHash('sha256')
        .update(stableStringify(value) ?? '{}')
        .digest('hex')
        .slice(0, 16)

export const hashRoomIdentity = (value: unknown): string =>
    createHash('sha256')
        .update(stableStringify(value) ?? '{}')
        .digest('hex')
        .slice(0, 32)

export const parseRoomOptions = (value: unknown): FixedTickSceneRoomOptions => {
    const candidate = toRoomOptionRecord(value) as Partial<FixedTickSceneRoomOptions>
    const productRuntime = parseProductRuntimeDescriptor(candidate)
    const authIssuedAt = Number.isFinite(candidate.authIssuedAt) ? Math.floor(Number(candidate.authIssuedAt)) : 0

    return {
        scopeId:
            typeof candidate.scopeId === 'string' && candidate.scopeId.trim()
                ? candidate.scopeId.slice(0, 256)
                : DEFAULT_ROOM_OPTIONS.scopeId,
        accessMode: candidate.accessMode === 'public' ? 'public' : 'member',
        applicationId:
            typeof candidate.applicationId === 'string' && candidate.applicationId.trim()
                ? candidate.applicationId.slice(0, 128)
                : DEFAULT_ROOM_OPTIONS.applicationId,
        roomPartitionId:
            typeof candidate.roomPartitionId === 'string' && isUuidV7(candidate.roomPartitionId) ? candidate.roomPartitionId : null,
        publicationId: typeof candidate.publicationId === 'string' ? candidate.publicationId.slice(0, 128) : null,
        workspaceId: typeof candidate.workspaceId === 'string' && isUuid(candidate.workspaceId) ? candidate.workspaceId : null,
        objectCollectionId:
            typeof candidate.objectCollectionId === 'string' && candidate.objectCollectionId.trim()
                ? candidate.objectCollectionId.slice(0, 128)
                : null,
        clientCanControl: candidate.accessMode === 'member' && candidate.clientCanControl === true,
        currentUserId:
            typeof candidate.currentUserId === 'string' && candidate.currentUserId.trim() ? candidate.currentUserId.slice(0, 128) : null,
        displayName:
            typeof candidate.displayName === 'string' && candidate.displayName.trim() ? candidate.displayName.trim().slice(0, 80) : null,
        scene: candidate.scene ?? DEFAULT_ROOM_OPTIONS.scene,
        productConfiguration: candidate.productConfiguration ?? null,
        runtimeModuleId:
            typeof candidate.runtimeModuleId === 'string' && candidate.runtimeModuleId.trim()
                ? candidate.runtimeModuleId.slice(0, 128)
                : null,
        runtimeModuleChecksum:
            typeof candidate.runtimeModuleChecksum === 'string' && candidate.runtimeModuleChecksum.trim()
                ? candidate.runtimeModuleChecksum.slice(0, 128)
                : null,
        roomConfigHash:
            typeof candidate.roomConfigHash === 'string' && candidate.roomConfigHash.trim() ? candidate.roomConfigHash.slice(0, 128) : null,
        productId: productRuntime?.productId ?? null,
        productVersion: productRuntime?.productVersion ?? null,
        protocolVersion: productRuntime?.protocolVersion ?? null,
        schemaFingerprint: productRuntime?.schemaFingerprint ?? null,
        authIssuedAt,
        authNonce:
            typeof candidate.authNonce === 'string' && /^[0-9a-f-]{16,64}$/i.test(candidate.authNonce.trim())
                ? candidate.authNonce.trim().slice(0, 64)
                : null,
        serverAuthSignature:
            typeof candidate.serverAuthSignature === 'string' && candidate.serverAuthSignature.trim()
                ? candidate.serverAuthSignature.slice(0, 128)
                : null
    }
}
