import http from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'

import { createPlayCanvasEditorCompatibilityTokenService } from '../tokens/index.js'
import { attachPlayCanvasEditorFullBootRuntime } from './index.js'

const metahubId = 'metahub-1'
const projectId = '019e9146-fd1b-7d1d-a858-d1e96485d901'
const sceneId = '019e9147-16c4-738c-ab0f-b98c443ee676'
const artifactOrigin = 'https://editor-assets.example.test'
const originalAllowedOrigins = process.env.PLAYCANVAS_EDITOR_FULL_BOOT_WS_ORIGINS

const waitForMessage = (socket: WebSocket): Promise<string> =>
    new Promise((resolve) => socket.once('message', (data) => resolve(data.toString())))

afterEach(() => {
    vi.restoreAllMocks()
    if (originalAllowedOrigins === undefined) {
        delete process.env.PLAYCANVAS_EDITOR_FULL_BOOT_WS_ORIGINS
    } else {
        process.env.PLAYCANVAS_EDITOR_FULL_BOOT_WS_ORIGINS = originalAllowedOrigins
    }
})

describe('PlayCanvas Editor WebSocket lifecycle', () => {
    it('uses one application close listener for an authenticated realtime socket', async () => {
        process.env.PLAYCANVAS_EDITOR_FULL_BOOT_WS_ORIGINS = artifactOrigin
        const server = http.createServer()
        const tokenService = createPlayCanvasEditorCompatibilityTokenService()
        const handle = attachPlayCanvasEditorFullBootRuntime({
            server,
            tokenService,
            authorize: async () => undefined,
            documentPort: {
                loadDocument: async () => null,
                listAssetDocuments: async () => [],
                persistDocument: async () => undefined
            }
        })
        let serverSocket: WebSocket | undefined
        let nativeCloseListenerCount = 0
        const handleUpgrade = WebSocketServer.prototype.handleUpgrade
        vi.spyOn(WebSocketServer.prototype, 'handleUpgrade').mockImplementation(function (
            this: WebSocketServer,
            request: IncomingMessage,
            socket: Duplex,
            head: Buffer,
            callback: (client: WebSocket) => void
        ) {
            handleUpgrade.call(this, request, socket, head, (client) => {
                serverSocket = client
                nativeCloseListenerCount = client.listenerCount('close')
                callback(client)
            })
        })
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port')
        const { token } = tokenService.create({
            metahubId,
            projectId,
            sceneId,
            userId: 'user-1',
            packageSlug: 'playcanvas-editor',
            mode: 'universo-full-upstream-ui',
            origin: artifactOrigin,
            sessionId: 'socket-lifecycle-session',
            nonce: 'socket-lifecycle-nonce'
        })
        const client = new WebSocket(
            `ws://127.0.0.1:${address.port}/api/v1/metahub/${metahubId}/playcanvas/editor-compatible/projects/${projectId}/realtime`,
            { headers: { Origin: artifactOrigin } }
        )
        try {
            await new Promise<void>((resolve) => client.once('open', resolve))
            const authenticated = waitForMessage(client)
            client.send(`auth${JSON.stringify({ accessToken: token })}`)
            await expect(authenticated).resolves.toMatch(/^auth/)

            expect(serverSocket).toBeDefined()
            // ws owns its native close handling; all application cleanup shares one dispatcher.
            expect(serverSocket?.listenerCount('close')).toBe(nativeCloseListenerCount + 1)
        } finally {
            const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
            client.close()
            await closed
            await handle.close()
            await new Promise<void>((resolve) => server.close(() => resolve()))
        }
    })
})
