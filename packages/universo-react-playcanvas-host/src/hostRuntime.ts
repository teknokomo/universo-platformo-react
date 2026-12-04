import {
    createBasicApplication,
    resizeApplicationCanvas,
    type AppBase,
    type BasicApplicationHandle
} from '@universo-react/playcanvas-engine'
import * as playCanvasEngine from '@universo-react/playcanvas-engine'
import type { PlayCanvasRuntimeScriptManifest } from '@universo-react/types'
import { attachManifestScripts, loadManifestScripts, ManifestScriptAssetError } from './scriptAssets'
import {
    PLAYCANVAS_HOST_CONTRACT_VERSION,
    type PlayCanvasHostAdapter,
    type PlayCanvasHostAdapterMount,
    type PlayCanvasHostBridge,
    type PlayCanvasWidgetController
} from './types'

/** Failure categories reported by the generic host without leaking engine details to UI code. */
export type PlayCanvasHostFailurePhase = 'webglUnavailable' | 'scene' | 'script' | 'contextLost'

/** Raised before mounting when a product adapter does not match the host contract version. */
export class PlayCanvasHostAdapterVersionError extends Error {
    readonly code = 'hostAdapterVersionMismatch' as const

    constructor(readonly expectedVersion: number, readonly actualVersion: number) {
        super(`PlayCanvas host adapter version mismatch: expected ${expectedVersion}, received ${actualVersion}`)
        this.name = 'PlayCanvasHostAdapterVersionError'
    }
}

export interface PlayCanvasHostRuntimeOptions {
    canvas: HTMLCanvasElement
    container: HTMLDivElement
    applicationId?: string
    /** Reuse a preceding WebGL2 capability probe; omit this to let the host check. */
    webgl2Available?: boolean
    adapter: PlayCanvasHostAdapter
    scripts?: readonly PlayCanvasRuntimeScriptManifest[]
    diagnostics?: {
        runtimeModuleExecuted?: 'true' | 'not_required'
        runtimeModuleCodename?: string | null
    }
    onReady?(): void
    onWidgetController?(controller: PlayCanvasWidgetController | null): void
    onScriptsLoaded?(status: 'true' | 'failed' | 'none'): void
    onError?(error: unknown, phase: PlayCanvasHostFailurePhase): void
}

export interface PlayCanvasHostRuntime {
    start(): Promise<void>
    destroy(): void
}

let canvasSequence = 0
const CAMERA_CONTROL_ACTIONS = new Set(['zoomIn', 'zoomOut', 'rotateLeft', 'rotateRight', 'reset'])

/** Resolve a stable per-widget canvas id, with a fallback for anonymous mounts. */
export const resolvePlayCanvasCanvasApplicationId = (widgetId: string | undefined): string => {
    const sanitizedWidgetId = (widgetId ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    const uniquePart = sanitizedWidgetId.length > 0 ? sanitizedWidgetId : `instance-${++canvasSequence}`
    return `playcanvas-canvas-${uniquePart}`
}

/** Probe WebGL2 support without retaining the probe canvas or context. */
export const isWebGL2Available = (): boolean => {
    try {
        const probeCanvas = document.createElement('canvas')
        probeCanvas.width = 1
        probeCanvas.height = 1
        const context = probeCanvas.getContext('webgl2')
        if (!context) return false
        try {
            context.getExtension('WEBGL_lose_context')?.loseContext()
        } catch {
            // Releasing the optional probe context is best-effort; support remains established.
        }
        return true
    } catch {
        return false
    }
}

/** Publish the frozen three-method script facade before application start callbacks run. */
export const attachPlayCanvasHostBridge = (app: AppBase, bridge: PlayCanvasHostBridge): void => {
    ;(app as AppBase & { __universoHost?: PlayCanvasHostBridge }).__universoHost = Object.freeze({
        sendMessage: bridge.sendMessage.bind(bridge),
        pickAt: bridge.pickAt.bind(bridge),
        getParticipants: bridge.getParticipants.bind(bridge)
    })
}

/** Remove the script facade during failure or cleanup. */
export const detachPlayCanvasHostBridge = (app: AppBase): void => {
    delete (app as AppBase & { __universoHost?: PlayCanvasHostBridge }).__universoHost
}

/**
 * Owns one PlayCanvas application per canvas, script readiness, bounded resize,
 * generic camera input and deterministic cleanup. Product behavior stays in the
 * adapter and is never consulted for engine or DOM lifecycle ownership.
 */
export const createPlayCanvasHostRuntime = (options: PlayCanvasHostRuntimeOptions): PlayCanvasHostRuntime => {
    const { canvas, container, adapter, scripts = [] } = options
    let disposed = false
    let failed = false
    let startPromise: Promise<void> | null = null
    let application: BasicApplicationHandle | null = null
    let mount: PlayCanvasHostAdapterMount | null = null
    let observer: ResizeObserver | null = null
    let updateHandler: ((deltaSeconds: number) => void) | null = null

    const removeInput = (): void => {
        canvas.removeEventListener('playcanvas-camera-control', handleCameraControl)
        canvas.removeEventListener('playcanvas-camera-drag', handleCameraDrag)
        container.removeEventListener('wheel', handleNativeWheel, { capture: true })
        canvas.removeEventListener('webglcontextlost', handleContextLost)
    }

    const disposeAdapter = (): void => {
        try {
            mount?.dispose?.()
        } catch {
            // Product cleanup is best-effort; it must never prevent engine destruction.
        } finally {
            mount = null
            options.onWidgetController?.(null)
        }
    }

    const destroyApplication = (): void => {
        const current = application
        application = null
        if (current) {
            detachPlayCanvasHostBridge(current.app)
            current.destroy()
        }
    }

    const removeUpdateHandler = (): void => {
        if (updateHandler && application) {
            application.app.off?.('update', updateHandler)
        }
        updateHandler = null
    }

    const fail = (error: unknown, phase: PlayCanvasHostFailurePhase): void => {
        if (disposed || failed) {
            return
        }
        failed = true
        if (phase === 'script') {
            options.onScriptsLoaded?.('failed')
        }
        observer?.disconnect()
        observer = null
        removeInput()
        removeUpdateHandler()
        disposeAdapter()
        destroyApplication()
        if (!disposed) {
            options.onError?.(error, phase)
        }
    }

    const handleCameraControl = (event: Event): void => {
        if (disposed) {
            return
        }
        const detail: unknown = (event as CustomEvent<unknown>).detail
        if (typeof detail === 'string' && CAMERA_CONTROL_ACTIONS.has(detail)) {
            mount?.onCameraControl?.(detail)
        }
    }
    const handleCameraDrag = (event: Event): void => {
        if (disposed) {
            return
        }
        const detail: unknown = (event as CustomEvent<unknown>).detail
        if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) {
            return
        }
        const { deltaX, deltaY } = detail as { deltaX?: unknown; deltaY?: unknown }
        if (typeof deltaX !== 'number' || typeof deltaY !== 'number' || !Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
            return
        }
        mount?.onCameraDrag?.(deltaX, deltaY)
    }
    const handleNativeWheel = (event: WheelEvent): void => {
        if (disposed) {
            return
        }
        const scrollX = window.scrollX
        const scrollY = window.scrollY
        event.preventDefault()
        event.stopPropagation()
        canvas.focus({ preventScroll: true })
        mount?.onWheelZoom?.(event.deltaY < 0 ? 'in' : 'out')
        if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
            window.scrollTo(scrollX, scrollY)
        }
    }
    const handleContextLost = (): void => {
        fail(new Error('PlayCanvas WebGL context lost'), 'contextLost')
    }

    const start = (): Promise<void> => {
        if (startPromise) {
            return startPromise
        }
        if (disposed || failed) {
            return Promise.resolve()
        }

        startPromise = (async () => {
            if (adapter.contractVersion !== PLAYCANVAS_HOST_CONTRACT_VERSION) {
                fail(new PlayCanvasHostAdapterVersionError(PLAYCANVAS_HOST_CONTRACT_VERSION, adapter.contractVersion), 'scene')
                return
            }

            if (!(options.webgl2Available ?? isWebGL2Available())) {
                fail(new Error('WebGL2 is unavailable'), 'webglUnavailable')
                return
            }

            try {
                application = createBasicApplication({
                    canvas,
                    applicationId: options.applicationId ?? resolvePlayCanvasCanvasApplicationId(undefined)
                })
                const current = application
                mount = adapter.mount({ app: current.app, canvas, container, engine: playCanvasEngine })
                options.onWidgetController?.(mount.widgetController ?? null)
                updateHandler = mount.onUpdate ?? null
                if (updateHandler) {
                    current.app.on('update', updateHandler)
                }

                canvas.addEventListener('playcanvas-camera-control', handleCameraControl)
                canvas.addEventListener('playcanvas-camera-drag', handleCameraDrag)
                container.addEventListener('wheel', handleNativeWheel, { passive: false, capture: true })
                canvas.addEventListener('webglcontextlost', handleContextLost)
                observer = new ResizeObserver(([entry]) => {
                    if (disposed || failed || !application || !entry) {
                        return
                    }
                    const size = { width: entry.contentRect.width, height: entry.contentRect.height }
                    resizeApplicationCanvas(application.app, size.width, size.height)
                    mount?.onResize?.(size)
                })
                observer.observe(container)

                if (scripts.length > 0) {
                    await loadManifestScripts(current.app, scripts)
                    if (disposed || failed) {
                        return
                    }
                    attachManifestScripts(mount.entities, scripts)
                    options.onScriptsLoaded?.('true')
                } else {
                    options.onScriptsLoaded?.('none')
                }

                await mount.ready
                if (disposed || failed) {
                    return
                }

                if (mount.hostBridge) {
                    // Publish the stable facade before script initialize callbacks run.
                    attachPlayCanvasHostBridge(current.app, mount.hostBridge)
                }
                current.app.start()
                canvas.dataset.runtimeModuleExecuted = options.diagnostics?.runtimeModuleExecuted ?? 'not_required'
                if (options.diagnostics?.runtimeModuleCodename) {
                    canvas.dataset.runtimeModuleCodename = options.diagnostics.runtimeModuleCodename
                } else {
                    delete canvas.dataset.runtimeModuleCodename
                }
                mount.onStarted?.()
                options.onReady?.()
            } catch (error) {
                if (error instanceof ManifestScriptAssetError) {
                    fail(error, 'script')
                } else {
                    fail(error, 'scene')
                }
            }
        })()
        return startPromise
    }

    const destroy = (): void => {
        if (disposed) {
            return
        }
        disposed = true
        observer?.disconnect()
        observer = null
        removeInput()
        removeUpdateHandler()
        disposeAdapter()
        destroyApplication()
        delete canvas.dataset.scriptsLoaded
    }

    return { start, destroy }
}
