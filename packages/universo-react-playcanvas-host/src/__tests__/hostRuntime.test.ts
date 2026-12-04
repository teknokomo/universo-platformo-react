import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Application } from '@universo-react/playcanvas-engine'
import {
    createPlayCanvasHostRuntime,
    PlayCanvasHostAdapterVersionError,
    PLAYCANVAS_HOST_CONTRACT_VERSION,
    type PlayCanvasHostAdapter,
    type PlayCanvasHostBridge,
    type PlayCanvasWidgetController
} from '../index'

const engineMocks = vi.hoisted(() => ({
    createBasicApplication: vi.fn(),
    resizeApplicationCanvas: vi.fn()
}))

vi.mock('@universo-react/playcanvas-engine', () => ({
    Script: class Script {},
    createBasicApplication: engineMocks.createBasicApplication,
    resizeApplicationCanvas: engineMocks.resizeApplicationCanvas
}))

const createApp = () => {
    const listeners = new Map<string, Set<(value: number) => void>>()
    const app = {
        on: vi.fn((event: string, handler: (value: number) => void) => {
            const handlers = listeners.get(event) ?? new Set()
            handlers.add(handler)
            listeners.set(event, handlers)
        }),
        off: vi.fn((event: string, handler: (value: number) => void) => {
            listeners.get(event)?.delete(handler)
        }),
        start: vi.fn(),
        destroy: vi.fn()
    } as unknown as Application
    return { app, listeners }
}

const createHarness = () => {
    const canvas = document.createElement('canvas')
    const container = document.createElement('div')
    document.body.append(canvas, container)
    const { app, listeners } = createApp()
    const destroy = vi.fn(() => canvas.removeAttribute('id'))
    engineMocks.createBasicApplication.mockReturnValue({ app, destroy })
    return { canvas, container, app, listeners, destroy }
}

const createAdapter = (overrides: Partial<PlayCanvasHostAdapter> = {}): PlayCanvasHostAdapter => ({
    contractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
    mount: vi.fn(() => ({
        entities: new Map(),
        hostBridge: {
            sendMessage: vi.fn(() => true),
            pickAt: vi.fn(() => null),
            getParticipants: vi.fn(() => ({ total: 0, remote: 0 }))
        },
        onCameraControl: vi.fn(),
        onCameraDrag: vi.fn(),
        onWheelZoom: vi.fn(),
        onUpdate: vi.fn(),
        onResize: vi.fn(),
        dispose: vi.fn()
    })),
    ...overrides
})

let resizeCallback: ResizeObserverCallback | null = null

beforeEach(() => {
    vi.clearAllMocks()
    resizeCallback = null
    vi.stubGlobal(
        'ResizeObserver',
        class {
            constructor(callback: ResizeObserverCallback) {
                resizeCallback = callback
            }
            observe = vi.fn()
            disconnect = vi.fn()
        }
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        getExtension: vi.fn().mockReturnValue({ loseContext: vi.fn() })
    } as unknown as RenderingContext)
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
})

describe('createPlayCanvasHostRuntime', () => {
    it('owns one application, readiness, facade, resize, input, update and idempotent cleanup', async () => {
        const harness = createHarness()
        let releaseReady: () => void = () => undefined
        const ready = new Promise<void>((resolve) => {
            releaseReady = resolve
        })
        const mount = {
            entities: new Map(),
            widgetController: {
                getSnapshot: vi.fn(),
                subscribe: vi.fn(),
                dispatch: vi.fn()
            } as unknown as PlayCanvasWidgetController,
            hostBridge: {
                sendMessage: vi.fn(() => true),
                pickAt: vi.fn(() => null),
                getParticipants: vi.fn(() => ({ total: 2, remote: 1 }))
            } satisfies PlayCanvasHostBridge,
            ready,
            onResize: vi.fn(),
            onCameraControl: vi.fn(),
            onCameraDrag: vi.fn(),
            onWheelZoom: vi.fn(),
            onUpdate: vi.fn(),
            dispose: vi.fn()
        }
        const adapter = createAdapter({ mount: vi.fn(() => mount) })
        const onReady = vi.fn()
        const onWidgetController = vi.fn()
        const runtime = createPlayCanvasHostRuntime({
            canvas: harness.canvas,
            container: harness.container,
            applicationId: 'canvas-1',
            adapter,
            onReady,
            onWidgetController
        })

        const starting = runtime.start()
        const repeatedStart = runtime.start()
        expect(repeatedStart).toBe(starting)
        await Promise.resolve()
        expect(engineMocks.createBasicApplication).toHaveBeenCalledTimes(1)
        expect(engineMocks.createBasicApplication).toHaveBeenCalledWith({ canvas: harness.canvas, applicationId: 'canvas-1' })
        expect(harness.app.start).not.toHaveBeenCalled()
        expect(onWidgetController).toHaveBeenCalledWith(mount.widgetController)
        expect((harness.app as Application & { __universoHost?: PlayCanvasHostBridge }).__universoHost).toBeUndefined()

        releaseReady()
        await starting
        const bridge = (harness.app as Application & { __universoHost?: PlayCanvasHostBridge }).__universoHost
        expect(Object.isFrozen(bridge)).toBe(true)
        expect(Object.keys(bridge ?? {})).toEqual(['sendMessage', 'pickAt', 'getParticipants'])
        expect(bridge?.getParticipants()).toEqual({ total: 2, remote: 1 })
        expect(harness.app.start).toHaveBeenCalledTimes(1)
        expect(onReady).toHaveBeenCalledTimes(1)

        resizeCallback?.([{ contentRect: { width: 320.8, height: 200.2 } } as ResizeObserverEntry], {} as ResizeObserver)
        expect(engineMocks.resizeApplicationCanvas).toHaveBeenCalledWith(harness.app, 320.8, 200.2)
        expect(mount.onResize).toHaveBeenCalledWith({ width: 320.8, height: 200.2 })

        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-control', { detail: 'zoomIn' }))
        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-drag', { detail: { deltaX: 4, deltaY: -2 } }))
        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-control', { detail: 'runCommand' }))
        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-control', { detail: { action: 'zoomOut' } }))
        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-drag', { detail: { deltaX: Number.NaN, deltaY: 0 } }))
        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-drag', { detail: { deltaX: 0, deltaY: Number.POSITIVE_INFINITY } }))
        harness.canvas.dispatchEvent(new CustomEvent('playcanvas-camera-drag', { detail: { deltaX: '4', deltaY: 0 } }))
        harness.container.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, cancelable: true }))
        expect(mount.onCameraControl).toHaveBeenCalledWith('zoomIn')
        expect(mount.onCameraControl).toHaveBeenCalledOnce()
        expect(mount.onCameraDrag).toHaveBeenCalledWith(4, -2)
        expect(mount.onCameraDrag).toHaveBeenCalledOnce()
        expect(mount.onWheelZoom).toHaveBeenCalledWith('in')
        for (const handler of harness.listeners.get('update') ?? []) handler(0.016)
        expect(mount.onUpdate).toHaveBeenCalledWith(0.016)

        runtime.destroy()
        runtime.destroy()
        expect(onWidgetController).toHaveBeenLastCalledWith(null)
        expect(mount.dispose).toHaveBeenCalledTimes(1)
        expect(harness.destroy).toHaveBeenCalledTimes(1)
        expect(harness.app.off).toHaveBeenCalledWith('update', mount.onUpdate)
        expect((harness.app as Application & { __universoHost?: PlayCanvasHostBridge }).__universoHost).toBeUndefined()
        expect(harness.canvas.id).toBe('')
    })

    it('does not start or expose the facade when destroyed before adapter readiness', async () => {
        const harness = createHarness()
        let releaseReady: () => void = () => undefined
        const adapter = createAdapter({
            mount: vi.fn(() => ({
                entities: new Map(),
                ready: new Promise<void>((resolve) => {
                    releaseReady = resolve
                }),
                dispose: vi.fn()
            }))
        })
        const runtime = createPlayCanvasHostRuntime({ canvas: harness.canvas, container: harness.container, adapter })
        const starting = runtime.start()
        await Promise.resolve()
        runtime.destroy()
        releaseReady()
        await starting

        expect(harness.app.start).not.toHaveBeenCalled()
        expect(harness.destroy).toHaveBeenCalledTimes(1)
    })

    it('fails before creating an application for an incompatible adapter version', async () => {
        const harness = createHarness()
        const onError = vi.fn()
        const adapter = createAdapter({ contractVersion: 1 as never })
        const runtime = createPlayCanvasHostRuntime({ canvas: harness.canvas, container: harness.container, adapter, onError })

        await runtime.start()

        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledWith(expect.any(PlayCanvasHostAdapterVersionError), 'scene')
    })

    it('releases the temporary WebGL2 context after checking support', async () => {
        const harness = createHarness()
        const loseContext = vi.fn()
        const getExtension = vi.fn(() => ({ loseContext }))
        vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ getExtension } as unknown as RenderingContext)
        const runtime = createPlayCanvasHostRuntime({
            canvas: harness.canvas,
            container: harness.container,
            adapter: createAdapter()
        })

        await runtime.start()

        expect(getExtension).toHaveBeenCalledWith('WEBGL_lose_context')
        expect(loseContext).toHaveBeenCalledOnce()
    })

    it('reuses an explicit WebGL2 preflight result without creating another probe context', async () => {
        const harness = createHarness()
        const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext)
        getContext.mockReturnValue(null)
        const runtime = createPlayCanvasHostRuntime({
            canvas: harness.canvas,
            container: harness.container,
            adapter: createAdapter(),
            webgl2Available: true
        })

        await runtime.start()

        expect(getContext).not.toHaveBeenCalled()
        expect(engineMocks.createBasicApplication).toHaveBeenCalledOnce()
    })

    it('fails closed without an engine mount when WebGL2 is unavailable', async () => {
        const harness = createHarness()
        vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
        const onError = vi.fn()
        const runtime = createPlayCanvasHostRuntime({
            canvas: harness.canvas,
            container: harness.container,
            adapter: createAdapter(),
            onError
        })

        await runtime.start()

        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledWith(expect.any(Error), 'webglUnavailable')
    })

    it('still destroys the engine when adapter cleanup throws', async () => {
        const harness = createHarness()
        const adapter = createAdapter({
            mount: vi.fn(() => ({
                entities: new Map(),
                dispose: vi.fn(() => {
                    throw new Error('adapter cleanup failed')
                })
            }))
        })
        const runtime = createPlayCanvasHostRuntime({ canvas: harness.canvas, container: harness.container, adapter })
        await runtime.start()

        expect(() => runtime.destroy()).not.toThrow()
        expect(harness.destroy).toHaveBeenCalledTimes(1)
    })

    it('destroys the application and adapter when the WebGL context is lost', async () => {
        const harness = createHarness()
        const dispose = vi.fn()
        const adapter = createAdapter({ mount: vi.fn(() => ({ entities: new Map(), dispose })) })
        const onError = vi.fn()
        const runtime = createPlayCanvasHostRuntime({ canvas: harness.canvas, container: harness.container, adapter, onError })
        await runtime.start()

        harness.canvas.dispatchEvent(new Event('webglcontextlost'))

        expect(onError).toHaveBeenCalledWith(expect.any(Error), 'contextLost')
        expect(dispose).toHaveBeenCalledTimes(1)
        expect(harness.destroy).toHaveBeenCalledTimes(1)
        expect(harness.app.start).toHaveBeenCalledTimes(1)
    })
})
