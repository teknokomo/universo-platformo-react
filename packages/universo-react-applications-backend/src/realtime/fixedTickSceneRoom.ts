import { generateUuidV7 } from '@universo-react/utils'
import { Room, type Client as RoomClient } from '@universo-react/colyseus-server'
import type {
    PlayCanvasRuntimeRoomCapabilities,
    PlayCanvasRuntimeRoomClient,
    PlayCanvasRuntimeRoomContext,
    PlayCanvasRuntimeRoomPolicy
} from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { ProductRuntimeAdapterError, assertProductRoomPolicy, type ProductRuntimeAdapterRegistry } from './productRuntimeAdapterRegistry'
import {
    DEFAULT_ROOM_OPTIONS,
    type FixedTickSceneRoomOptions,
    type RealtimeClientAuth,
    type RoomClientSession
} from './fixedTickSceneRoomTypes'
import { isUuid, parseRoomOptions } from './realtimeRoomConfig'
import { parseProductRuntimeDescriptor, productRoomIdentityKey, resolveProductRuntimeAdapter } from './productRuntimeSelection'
import {
    consumeRoomAuthNonce,
    isClientAuthControllingForRoom,
    isClientAuthScopedForRoom,
    isRoomAuthSignatureValid
} from './realtimeRoomAuth'
import { executeRuntimeAccessValidator } from './realtimeRoomAccess'

export const MAX_MESSAGES_PER_SECOND_PER_CLIENT = 30
export const MAX_PRODUCT_MESSAGE_BYTES = 64 * 1024
export const MAX_QUEUED_PRODUCT_MESSAGES_PER_CLIENT = 32
export const RECONNECT_WINDOW_SECONDS = 30
export const ACCESS_REVALIDATION_INTERVAL_MS = 5000
export const ACCESS_DENIED_CLOSE_CODE = 4423
export const ROOM_UNAVAILABLE_CLOSE_CODE = 4421

const MAX_PRODUCT_MESSAGE_TYPE_LENGTH = 64

const safeErrorType = (error: unknown): string => {
    const name = error instanceof Error ? error.name : typeof error
    return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(name) ? name : 'Error'
}

const readAuth = (client: RoomClient): RealtimeClientAuth | undefined => (client as RoomClient & { auth?: RealtimeClientAuth }).auth

const createPolicyClient = (client: RoomClient, auth: RealtimeClientAuth | undefined): PlayCanvasRuntimeRoomClient => ({
    sessionId: client.sessionId,
    userId: typeof auth?.userId === 'string' ? auth.userId : null,
    displayName: typeof auth?.displayName === 'string' ? auth.displayName : null,
    canControl: auth?.clientCanControl === true,
    send: (messageType, payload) => client.send(messageType, payload)
})

const hasJsonMessageSize = (payload: unknown): boolean => {
    try {
        const serialized = JSON.stringify(payload)
        return Buffer.byteLength(serialized ?? 'null', 'utf8') <= MAX_PRODUCT_MESSAGE_BYTES
    } catch {
        return false
    }
}

type ProductMessageQueue = { pending: number; tail: Promise<void> }

/**
 * Creates the Platformo-owned matchmaking/auth/lifecycle host. Product schema,
 * participant state, message protocol, and simulation remain inside the verified
 * adapter selected by the signed product identity.
 */
export const createFixedTickSceneRoom = (
    SchemaBase: new () => object,
    MapSchemaBase: new () => unknown,
    defineTypes: (type: unknown, fields: Record<string, unknown>) => void,
    productAdapterRegistry?: ProductRuntimeAdapterRegistry
): new () => Room => {
    return class FixedTickSceneRoom extends Room {
        private roomOptions: FixedTickSceneRoomOptions = DEFAULT_ROOM_OPTIONS
        private productRoomPolicy: PlayCanvasRuntimeRoomPolicy | null = null
        private readonly clientSessions = new Map<string, RoomClientSession>()
        private readonly reconnectionPromises = new Map<string, Promise<void>>()
        private readonly messageQueues = new Map<string, ProductMessageQueue>()
        private accessRevalidationTimer: NodeJS.Timeout | null = null
        private policyFailed = false

        onCreate(options?: unknown): void {
            this.roomOptions = parseRoomOptions(options)
            const productRuntime = parseProductRuntimeDescriptor(this.roomOptions)
            const productAdapter = resolveProductRuntimeAdapter(productRuntime, productAdapterRegistry)
            if (!productRuntime || !productAdapter) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_NOT_FOUND')
            }
            if (!this.roomOptions.scopeId.endsWith(`:${productRoomIdentityKey(productRuntime)}`)) {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_PROVENANCE_MISMATCH')
            }

            const context: PlayCanvasRuntimeRoomContext = {
                applicationId: this.roomOptions.applicationId,
                scopeId: this.roomOptions.scopeId,
                accessMode: this.roomOptions.accessMode,
                publicationId: this.roomOptions.publicationId,
                workspaceId: this.roomOptions.workspaceId,
                roomConfigHash: this.roomOptions.roomConfigHash,
                productId: productRuntime.productId,
                productVersion: productRuntime.productVersion,
                protocolVersion: productRuntime.protocolVersion,
                schemaFingerprint: productRuntime.schemaFingerprint,
                scene: this.roomOptions.scene,
                productConfiguration: this.roomOptions.productConfiguration
            }
            const capabilities: PlayCanvasRuntimeRoomCapabilities = {
                createUuidV7: generateUuidV7,
                now: Date.now,
                schema: { SchemaBase, MapSchemaBase, defineTypes },
                setState: (state) => this.setState(state as never),
                allowReconnection: (client, seconds) => this.requestReconnection(client.sessionId, seconds),
                broadcast: (messageType, payload, exceptSessionId) => {
                    const except = exceptSessionId ? this.clients.find((client) => client.sessionId === exceptSessionId) : undefined
                    if (except) this.broadcast(messageType, payload, { except })
                    else this.broadcast(messageType, payload)
                }
            }
            this.productRoomPolicy = assertProductRoomPolicy(productAdapter.createRoomPolicy(context, capabilities))

            this.maxMessagesPerSecond = MAX_MESSAGES_PER_SECOND_PER_CLIENT
            this.setPatchRate(50)
            this.setMetadata({
                scopeId: this.roomOptions.scopeId,
                workspaceId: this.roomOptions.workspaceId,
                productId: productRuntime.productId,
                productVersion: productRuntime.productVersion,
                protocolVersion: productRuntime.protocolVersion,
                schemaFingerprint: productRuntime.schemaFingerprint
            })
            this.productRoomPolicy.onCreate()
            if (!this.state || typeof this.state !== 'object') {
                throw new ProductRuntimeAdapterError('PRODUCT_ADAPTER_POLICY_MISMATCH')
            }

            this.onMessage('*', (client, messageType, payload) => {
                if (typeof messageType !== 'string' || messageType.length === 0 || messageType.length > MAX_PRODUCT_MESSAGE_TYPE_LENGTH) {
                    return
                }
                if (!hasJsonMessageSize(payload)) return
                this.enqueueProductMessage(client, messageType, payload)
            })
            this.setSimulationInterval((deltaMs) => {
                if (this.policyFailed) return
                try {
                    this.productRoomPolicy?.onTick(deltaMs)
                } catch (error) {
                    this.failProductPolicy('tick', error)
                }
            })
            this.accessRevalidationTimer = setInterval(() => {
                void this.revalidateConnectedClients().catch((error) => {
                    console.error('[ApplicationsRealtimeRuntime] Periodic access revalidation failed', {
                        errorType: safeErrorType(error)
                    })
                })
            }, ACCESS_REVALIDATION_INTERVAL_MS)
            this.accessRevalidationTimer.unref?.()
        }

        async onJoin(client: RoomClient): Promise<void> {
            const auth = readAuth(client)
            if (!auth || !isClientAuthScopedForRoom(auth, this.roomOptions)) {
                this.rejectInvalidClient(client)
                return
            }
            const canControl = isClientAuthControllingForRoom(auth, this.roomOptions)
            const userId = typeof auth.userId === 'string' ? auth.userId : null
            if (!(await this.hasRuntimeAccess(userId, canControl))) {
                this.rejectInvalidClient(client)
                return
            }

            const participant = createPolicyClient(client, auth)
            let accepted = false
            try {
                accepted = Boolean(await this.productRoomPolicy?.onJoin(participant))
            } catch (error) {
                this.failProductPolicy('join', error)
            }
            if (!accepted || this.policyFailed) {
                this.rejectRoomUnavailableClient(client)
                return
            }
            this.clientSessions.set(client.sessionId, {
                client,
                participant,
                userId,
                canControl,
                active: true
            })
        }

        onDrop(client: RoomClient): void {
            const session = this.clientSessions.get(client.sessionId)
            if (!session) return
            session.active = false
            session.client = client
            session.participant = createPolicyClient(client, readAuth(client))
            this.messageQueues.delete(client.sessionId)

            const reconnection = this.requestReconnection(client.sessionId, RECONNECT_WINDOW_SECONDS)
            void reconnection.catch(() => undefined)
            try {
                void Promise.resolve(this.productRoomPolicy?.onDrop(session.participant)).catch((error) => {
                    this.failProductPolicy('drop', error)
                })
            } catch (error) {
                this.failProductPolicy('drop', error)
            }
        }

        async onReconnect(client: RoomClient): Promise<void> {
            const session = this.clientSessions.get(client.sessionId)
            const auth = readAuth(client)
            if (!session || !auth || !isClientAuthScopedForRoom(auth, this.roomOptions)) {
                this.rejectInvalidClient(client)
                return
            }
            const canControl = isClientAuthControllingForRoom(auth, this.roomOptions)
            const userId = typeof auth.userId === 'string' ? auth.userId : null
            if (userId !== session.userId || canControl !== session.canControl || !(await this.hasRuntimeAccess(userId, canControl))) {
                await this.removeSession(session, false)
                this.rejectInvalidClient(client)
                return
            }

            const participant = createPolicyClient(client, auth)
            let accepted = false
            try {
                accepted = Boolean(await this.productRoomPolicy?.onReconnect(participant))
            } catch (error) {
                this.failProductPolicy('reconnect', error)
            }
            if (!accepted || this.policyFailed) {
                await this.removeSession(session, false)
                this.rejectInvalidClient(client)
                return
            }
            session.client = client
            session.participant = participant
            session.active = true
        }

        async onLeave(client: RoomClient, code?: number): Promise<void> {
            const session = this.clientSessions.get(client.sessionId)
            if (!session) return
            session.active = false
            this.clientSessions.delete(client.sessionId)
            this.messageQueues.delete(client.sessionId)
            this.reconnectionPromises.delete(client.sessionId)
            try {
                await this.productRoomPolicy?.onLeave(session.participant, code === 4000)
            } catch (error) {
                this.failProductPolicy('leave', error)
            }
        }

        onDispose(): void {
            if (this.accessRevalidationTimer) {
                clearInterval(this.accessRevalidationTimer)
                this.accessRevalidationTimer = null
            }
            this.messageQueues.clear()
            this.reconnectionPromises.clear()
            this.clientSessions.clear()
            this.productRoomPolicy?.onDispose()
            this.productRoomPolicy = null
        }

        /** Opaque product-owned participant context for trusted server-side bridges. */
        resolveParticipantContext(userId: string): unknown | null {
            if (!this.productRoomPolicy || typeof userId !== 'string' || userId.length === 0) return null
            try {
                const value = this.productRoomPolicy.resolveParticipantContext(userId)
                if (value === null || value === undefined) return null
                const serialized = JSON.stringify(value)
                return serialized === undefined ? null : JSON.parse(serialized)
            } catch {
                return null
            }
        }

        getProductRoomPolicy(): PlayCanvasRuntimeRoomPolicy | null {
            return this.productRoomPolicy
        }

        static async onAuth(_token: string, options: unknown): Promise<false | Record<string, unknown>> {
            let parsed: FixedTickSceneRoomOptions
            try {
                parsed = parseRoomOptions(options)
                const productRuntime = parseProductRuntimeDescriptor(parsed)
                if (!productRuntime) return false
                resolveProductRuntimeAdapter(productRuntime, productAdapterRegistry)
                if (!parsed.scopeId.endsWith(`:${productRoomIdentityKey(productRuntime)}`)) return false
            } catch {
                return false
            }

            const authorized =
                isUuid(parsed.applicationId) &&
                parsed.scopeId !== DEFAULT_ROOM_OPTIONS.scopeId &&
                parsed.scopeId.startsWith(`${parsed.applicationId}:`) &&
                (parsed.workspaceId === null || isUuid(parsed.workspaceId)) &&
                (parsed.accessMode !== 'public' || Boolean(parsed.publicationId)) &&
                isRoomAuthSignatureValid(parsed) &&
                consumeRoomAuthNonce(parsed) &&
                (parsed.accessMode !== 'member' || !parsed.clientCanControl || Boolean(parsed.currentUserId))

            return authorized
                ? {
                      applicationId: parsed.applicationId,
                      scopeId: parsed.scopeId,
                      clientCanControl: parsed.clientCanControl,
                      userId: parsed.currentUserId,
                      displayName: parsed.displayName,
                      workspaceId: parsed.workspaceId,
                      objectCollectionId: parsed.objectCollectionId,
                      roomConfigHash: parsed.roomConfigHash,
                      productId: parsed.productId,
                      productVersion: parsed.productVersion,
                      protocolVersion: parsed.protocolVersion,
                      schemaFingerprint: parsed.schemaFingerprint
                  }
                : false
        }

        private enqueueProductMessage(client: RoomClient, messageType: string, payload: unknown): void {
            const session = this.clientSessions.get(client.sessionId)
            if (!session?.active || session.client !== client || this.policyFailed) return
            const queue = this.messageQueues.get(client.sessionId) ?? { pending: 0, tail: Promise.resolve() }
            if (queue.pending >= MAX_QUEUED_PRODUCT_MESSAGES_PER_CLIENT) return
            queue.pending += 1
            queue.tail = queue.tail
                .then(() => this.deliverProductMessage(client, session, messageType, payload))
                .catch((error: unknown) => this.failProductPolicy('message', error))
                .finally(() => {
                    queue.pending -= 1
                    if (queue.pending === 0 && this.messageQueues.get(client.sessionId) === queue)
                        this.messageQueues.delete(client.sessionId)
                })
            this.messageQueues.set(client.sessionId, queue)
        }

        private async deliverProductMessage(
            client: RoomClient,
            session: RoomClientSession,
            messageType: string,
            payload: unknown
        ): Promise<void> {
            if (!session.active || session.client !== client || this.policyFailed || this.clientSessions.get(client.sessionId) !== session)
                return
            const allowed = await this.hasRuntimeAccess(session.userId, session.canControl)
            if (!session.active || session.client !== client || this.policyFailed || this.clientSessions.get(client.sessionId) !== session)
                return
            if (!allowed) {
                await this.removeSession(session, false)
                this.rejectInvalidClient(client)
                return
            }
            await this.productRoomPolicy?.onMessage(session.participant, messageType, payload)
        }

        private requestReconnection(sessionId: string, requestedSeconds: number): Promise<void> {
            const existing = this.reconnectionPromises.get(sessionId)
            if (existing) return existing
            const session = this.clientSessions.get(sessionId)
            if (!session) return Promise.reject(new Error('Realtime session is unavailable'))
            const seconds = Number.isFinite(requestedSeconds)
                ? Math.max(1, Math.min(RECONNECT_WINDOW_SECONDS, Math.floor(requestedSeconds)))
                : RECONNECT_WINDOW_SECONDS
            let reconnection: Promise<unknown>
            try {
                reconnection = Promise.resolve(this.allowReconnection(session.client, seconds))
            } catch (error) {
                reconnection = Promise.reject(error)
            }
            const pending = reconnection.then(() => undefined)
            this.reconnectionPromises.set(sessionId, pending)
            const clearPending = () => {
                if (this.reconnectionPromises.get(sessionId) === pending) this.reconnectionPromises.delete(sessionId)
            }
            void pending.then(clearPending, clearPending)
            return pending
        }

        private async revalidateConnectedClients(): Promise<void> {
            const sessions = [...this.clientSessions.values()].filter((session) => session.active)
            await Promise.all(
                sessions.map(async (session) => {
                    const allowed = await this.hasRuntimeAccess(session.userId, session.canControl)
                    if (allowed || this.clientSessions.get(session.client.sessionId) !== session) return
                    await this.removeSession(session, false)
                    this.rejectInvalidClient(session.client)
                })
            )
        }

        private async removeSession(session: RoomClientSession, consented: boolean): Promise<void> {
            if (this.clientSessions.get(session.client.sessionId) !== session) return
            session.active = false
            this.clientSessions.delete(session.client.sessionId)
            this.messageQueues.delete(session.client.sessionId)
            this.reconnectionPromises.delete(session.client.sessionId)
            try {
                await this.productRoomPolicy?.onLeave(session.participant, consented)
            } catch (error) {
                this.failProductPolicy('leave', error)
            }
        }

        private async hasRuntimeAccess(userId: string | null, canControl: boolean): Promise<boolean> {
            try {
                return await executeRuntimeAccessValidator({ ownerUserId: userId, canControl }, this.roomOptions)
            } catch {
                return false
            }
        }

        private rejectInvalidClient(client: RoomClient): void {
            try {
                client.leave(ACCESS_DENIED_CLOSE_CODE)
            } catch {
                // A client may already be closing after an auth or reconnect failure.
            }
        }

        private rejectRoomUnavailableClient(client: RoomClient): void {
            try {
                client.leave(ROOM_UNAVAILABLE_CLOSE_CODE)
            } catch {
                // A client may already be closing after a product policy failure.
            }
        }

        private failProductPolicy(operation: string, error: unknown): void {
            if (this.policyFailed) return
            this.policyFailed = true
            console.error('[ApplicationsRealtimeRuntime] Product room policy failed', {
                operation,
                errorType: safeErrorType(error)
            })
            for (const session of this.clientSessions.values()) this.rejectRoomUnavailableClient(session.client)
        }
    }
}
