import type { WebSocket } from 'ws'

type SocketCloseListener = (event: Event) => void

const closeListeners = new WeakMap<WebSocket, Set<SocketCloseListener>>()
const closeDispatchers = new WeakMap<WebSocket, EventListener>()

/**
 * Registers close cleanup without adding another listener to the WebSocket.
 * The returned function removes only this cleanup and keeps explicit
 * cancellation available to authentication paths that finish before close.
 */
export const onSocketClose = (socket: WebSocket, listener: SocketCloseListener): (() => void) => {
    let listeners = closeListeners.get(socket)
    if (!listeners) {
        listeners = new Set<SocketCloseListener>()
        closeListeners.set(socket, listeners)
        const registeredListeners = listeners
        const dispatch: EventListener = (event) => {
            closeListeners.delete(socket)
            closeDispatchers.delete(socket)
            const pending = [...registeredListeners]
            registeredListeners.clear()
            let failed = false
            for (const cleanup of pending) {
                try {
                    cleanup(event)
                } catch {
                    // One failed cleanup must not prevent the remaining socket
                    // resources from being released. Do not log error details:
                    // cleanup callbacks can capture request or credential data.
                    failed = true
                }
            }
            if (failed) {
                console.error('[PlayCanvasEditorFullBootRuntime] socket close cleanup failed')
            }
        }
        closeDispatchers.set(socket, dispatch)
        socket.addEventListener('close', dispatch, { once: true })
    }
    listeners.add(listener)

    return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        const dispatch = closeDispatchers.get(socket)
        if (!dispatch || closeListeners.get(socket) !== listeners) return
        socket.removeEventListener('close', dispatch)
        closeDispatchers.delete(socket)
        closeListeners.delete(socket)
    }
}
