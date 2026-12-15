import { createHmac, randomUUID, timingSafeEqual } from 'crypto'
import stableStringify from 'json-stable-stringify'
import type { FixedTickSceneRoomOptions, RealtimeClientAuth } from './fixedTickSceneRoomTypes'

export const ROOM_AUTH_MAX_AGE_MS = 60_000
export const USED_ROOM_AUTH_NONCES_MAX = 10_000
const usedRoomAuthNonces = new Map<string, number>()

export const resolveRoomAuthSignatureSecret = (): string => {
    const secret = process.env.UNIVERSO_REALTIME_ROOM_AUTH_SECRET || process.env.SESSION_SECRET
    if (secret) {
        return secret
    }
    if (process.env.NODE_ENV === 'production') {
        throw new Error('UNIVERSO_REALTIME_ROOM_AUTH_SECRET or SESSION_SECRET must be configured in production')
    }
    return randomUUID()
}

let roomAuthSignatureSecret: string | null = null

export const initializeRoomAuthSignatureSecret = (): string => {
    roomAuthSignatureSecret = resolveRoomAuthSignatureSecret()
    return roomAuthSignatureSecret
}

export const requireRoomAuthSignatureSecret = (): string => {
    roomAuthSignatureSecret ??= resolveRoomAuthSignatureSecret()
    return roomAuthSignatureSecret
}

export const readRoomAuthSignaturePayload = (options: FixedTickSceneRoomOptions): Record<string, unknown> => {
    const { serverAuthSignature: _serverAuthSignature, ...payload } = options
    return payload
}

export const signRoomAuthOptions = (options: FixedTickSceneRoomOptions): string =>
    createHmac('sha256', requireRoomAuthSignatureSecret())
        .update(stableStringify(readRoomAuthSignaturePayload(options)) ?? '{}')
        .digest('hex')

export const isRoomAuthSignatureValid = (options: FixedTickSceneRoomOptions): boolean => {
    if (typeof options.serverAuthSignature !== 'string' || !/^[a-f0-9]{64}$/i.test(options.serverAuthSignature)) {
        return false
    }
    const expected = signRoomAuthOptions(options)
    return timingSafeEqual(Buffer.from(options.serverAuthSignature, 'hex'), Buffer.from(expected, 'hex'))
}

export const pruneUsedRoomAuthNonces = (now: number): void => {
    for (const [nonce, issuedAt] of usedRoomAuthNonces) {
        if (now - issuedAt > ROOM_AUTH_MAX_AGE_MS || usedRoomAuthNonces.size > USED_ROOM_AUTH_NONCES_MAX) {
            usedRoomAuthNonces.delete(nonce)
        }
    }
}

export const consumeRoomAuthNonce = (options: FixedTickSceneRoomOptions, now = Date.now()): boolean => {
    if (!options.authNonce || !Number.isFinite(options.authIssuedAt) || options.authIssuedAt <= 0) {
        return false
    }
    if (Math.abs(now - options.authIssuedAt) > ROOM_AUTH_MAX_AGE_MS) {
        return false
    }
    pruneUsedRoomAuthNonces(now)
    if (usedRoomAuthNonces.has(options.authNonce)) {
        return false
    }
    usedRoomAuthNonces.set(options.authNonce, options.authIssuedAt)
    return true
}

export const isClientAuthScopedForRoom = (auth: RealtimeClientAuth | undefined, roomOptions: FixedTickSceneRoomOptions): boolean =>
    Boolean(
        auth &&
            (roomOptions.accessMode !== 'member' || (typeof auth.userId === 'string' && auth.userId.trim().length > 0)) &&
            auth.applicationId === roomOptions.applicationId &&
            auth.scopeId === roomOptions.scopeId &&
            (auth.roomPartitionId ?? null) === roomOptions.roomPartitionId &&
            (auth.workspaceId ?? null) === roomOptions.workspaceId &&
            (auth.objectCollectionId ?? null) === roomOptions.objectCollectionId &&
            (auth.roomConfigHash ?? null) === roomOptions.roomConfigHash &&
            (auth.productId ?? null) === roomOptions.productId &&
            (auth.productVersion ?? null) === roomOptions.productVersion &&
            (auth.protocolVersion ?? null) === roomOptions.protocolVersion &&
            (auth.schemaFingerprint ?? null) === roomOptions.schemaFingerprint
    )

export const isClientAuthControllingForRoom = (
    auth: RealtimeClientAuth | undefined,
    roomOptions: FixedTickSceneRoomOptions
): auth is RealtimeClientAuth & { userId: string; clientCanControl: true } =>
    isClientAuthScopedForRoom(auth, roomOptions) && auth?.clientCanControl === true
