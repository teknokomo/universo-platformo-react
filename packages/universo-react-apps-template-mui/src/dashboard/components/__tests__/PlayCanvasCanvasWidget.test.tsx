import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PlayCanvasCanvasWidget from '../PlayCanvasCanvasWidget'
import { BROWSER_ADAPTER_ABI_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import {
    computeScriptArtifactDigest,
    PLAYCANVAS_HOST_CONTRACT_VERSION,
    type PlayCanvasHostAdapter,
    type PlayCanvasWidgetController,
    type PlayCanvasWidgetViewModel
} from '@universo-react/playcanvas-host'
import { DashboardDetailsProvider } from '../../DashboardDetailsContext'

interface I18nTestInstance {
    language: string
    changeLanguage: (language: string) => Promise<unknown>
}

const runtimeMocks = vi.hoisted(() => ({
    createBasicSceneAdapter: vi.fn(),
    loadBrowserProductAdapter: vi.fn()
}))

const engineMocks = vi.hoisted(() => ({
    createBasicApplication: vi.fn(),
    resizeApplicationCanvas: vi.fn()
}))

const moduleRuntimeMocks = vi.hoisted(() => ({
    executeClientModuleMethod: vi.fn()
}))

const i18nMocks = vi.hoisted(() => ({
    instance: null as I18nTestInstance | null
}))

const apiMocks = vi.hoisted(() => ({
    fetchRuntimePlayCanvasManifests: vi.fn(),
    fetchRuntimePlayCanvasBrowserAdapter: vi.fn()
}))

vi.mock('react-i18next', async () => {
    const React = await import('react')
    const { createInstance } = await import('i18next')
    const [enModule, ruModule] = await Promise.all([
        import('../../../i18n/locales/en/apps.json'),
        import('../../../i18n/locales/ru/apps.json')
    ])
    const instance = createInstance()
    await instance.init({
        lng: 'en',
        fallbackLng: 'en',
        resources: { en: { apps: enModule.default }, ru: { apps: ruModule.default } },
        interpolation: { escapeValue: false },
        returnNull: false,
        returnEmptyString: false
    })
    i18nMocks.instance = instance as unknown as I18nTestInstance

    const fixedT = instance.getFixedT(null, 'apps')
    const t = (key: string, maybeDefault?: unknown, maybeOptions?: unknown) => {
        if (typeof maybeDefault === 'string' && maybeOptions !== undefined && typeof maybeOptions === 'object') {
            return fixedT(key, { ...(maybeOptions as Record<string, unknown>), defaultValue: maybeDefault })
        }
        if (typeof maybeDefault === 'string') {
            return fixedT(key, { defaultValue: maybeDefault })
        }
        if (maybeDefault !== undefined && maybeDefault !== null && typeof maybeDefault === 'object') {
            return fixedT(key, maybeDefault as Record<string, unknown>)
        }
        return fixedT(key)
    }
    const subscribe = (onLanguageChanged: () => void) => {
        instance.on('languageChanged', onLanguageChanged)
        return () => instance.off('languageChanged', onLanguageChanged)
    }
    const getLanguage = () => instance.language

    return {
        useTranslation: () => {
            React.useSyncExternalStore(subscribe, getLanguage, getLanguage)
            return { t, i18n: instance }
        }
    }
})

vi.mock('../../runtime/browserModuleRuntime', () => ({
    executeClientModuleMethod: moduleRuntimeMocks.executeClientModuleMethod
}))

vi.mock('@universo-react/playcanvas-host', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@universo-react/playcanvas-host')>()
    return {
        ...actual,
        createBasicPlayCanvasSceneAdapter: runtimeMocks.createBasicSceneAdapter,
        loadPlayCanvasBrowserProductAdapter: runtimeMocks.loadBrowserProductAdapter
    }
})

vi.mock('@universo-react/playcanvas-engine', () => ({
    Script: class Script {},
    createBasicApplication: engineMocks.createBasicApplication,
    resizeApplicationCanvas: engineMocks.resizeApplicationCanvas
}))

vi.mock('../../../api/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api/api')>()
    return {
        ...actual,
        fetchRuntimePlayCanvasManifests: apiMocks.fetchRuntimePlayCanvasManifests,
        fetchRuntimePlayCanvasBrowserAdapter: apiMocks.fetchRuntimePlayCanvasBrowserAdapter
    }
})

interface AdapterMountRecord {
    canvas: HTMLCanvasElement
    container: HTMLDivElement
    dispose: ReturnType<typeof vi.fn>
}

interface EngineHandleRecord {
    canvas: HTMLCanvasElement
    app: {
        start: ReturnType<typeof vi.fn>
        on: ReturnType<typeof vi.fn>
        off: ReturnType<typeof vi.fn>
        scripts: {
            add: ReturnType<typeof vi.fn>
            addSchema: ReturnType<typeof vi.fn>
        }
    }
    destroy: ReturnType<typeof vi.fn>
}

interface ResizeObserverRecord {
    targets: Element[]
    callback: ResizeObserverCallback
    disconnect: ReturnType<typeof vi.fn>
}

const adapterMounts: AdapterMountRecord[] = []
const engineHandles: EngineHandleRecord[] = []
const resizeObservers: ResizeObserverRecord[] = []

const fakeWidgetViewModel: PlayCanvasWidgetViewModel = {
    status: {
        id: 'static',
        message: { key: 'playcanvasCanvas.staticMode', defaultValue: 'Static scene' },
        tone: 'default'
    },
    participants: { total: 0, remote: 0 },
    showViewOnly: false,
    actions: [
        {
            id: 'camera-reset',
            label: { key: 'playcanvasCanvas.resetCamera', defaultValue: 'Reset camera' },
            icon: 'reset-view',
            disabled: false
        },
        { id: 'camera-zoom-in', label: { key: 'playcanvasCanvas.zoomIn', defaultValue: 'Zoom in' }, icon: 'zoom-in', disabled: false },
        { id: 'camera-zoom-out', label: { key: 'playcanvasCanvas.zoomOut', defaultValue: 'Zoom out' }, icon: 'zoom-out', disabled: false },
        {
            id: 'camera-rotate-left',
            label: { key: 'playcanvasCanvas.rotateLeft', defaultValue: 'Rotate left' },
            icon: 'rotate-left',
            disabled: false
        },
        {
            id: 'camera-rotate-right',
            label: { key: 'playcanvasCanvas.rotateRight', defaultValue: 'Rotate right' },
            icon: 'rotate-right',
            disabled: false
        }
    ],
    hud: { visible: false, items: [] },
    panels: [],
    dialogs: [],
    alerts: []
}

const createFakeWidgetController = (): PlayCanvasWidgetController => ({
    getSnapshot: () => fakeWidgetViewModel,
    subscribe: () => () => undefined,
    dispatch: vi.fn()
})

const createFakeProductAdapter = (): PlayCanvasHostAdapter => {
    const adapter = {
        contractVersion: PLAYCANVAS_HOST_CONTRACT_VERSION,
        mount: vi.fn(({ canvas, container }: { canvas: HTMLCanvasElement; container: HTMLDivElement }) => {
            const dispose = vi.fn()
            adapterMounts.push({ canvas, container, dispose })
            return {
                entities: new Map(),
                widgetController: createFakeWidgetController(),
                ready: new Promise<void>(() => undefined),
                dispose
            }
        })
    }
    return adapter as unknown as PlayCanvasHostAdapter
}

const createQueryClient = () =>
    new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false }
        }
    })

const renderWidget = (
    config: Record<string, unknown> = {},
    detailsOverrides: Record<string, unknown> = {},
    componentProps: { widgetId?: string } = {},
    queryClient: QueryClient = createQueryClient()
) =>
    render(
        <QueryClientProvider client={queryClient}>
            <DashboardDetailsProvider
                value={
                    {
                        title: 'Flight',
                        applicationId: undefined,
                        apiBaseUrl: '/api/v1',
                        locale: 'en',
                        runtimeAccessMode: 'member',
                        permissions: { editContent: true },
                        ...detailsOverrides
                    } as never
                }
            >
                <PlayCanvasCanvasWidget config={{ attachedToKind: 'metahub', ...config }} {...componentProps} />
            </DashboardDetailsProvider>
        </QueryClientProvider>
    )

const stubEmptyRuntimeModules = () =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
            const url = String(input)
            if (url.includes('/runtime/modules')) {
                return { ok: true, json: async () => ({ items: [] }) } as Response
            }
            throw new Error('Unexpected fetch request: ' + url)
        })
    )

const changeLanguage = async (language: string) => {
    const instance = i18nMocks.instance
    if (!instance) throw new Error('The test i18n instance was not initialized.')
    await act(async () => {
        await instance.changeLanguage(language)
    })
}

const manifestBinding = {
    source: 'publishedManifest' as const,
    projectId: '018f8a78-7b8f-7c1d-8111-2222333344e0',
    sceneId: '018f8a78-7b8f-7c1d-8111-2222333344e1',
    checksum: 'a'.repeat(64)
}

beforeEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
    adapterMounts.length = 0
    engineHandles.length = 0
    resizeObservers.length = 0

    runtimeMocks.createBasicSceneAdapter.mockImplementation(() => createFakeProductAdapter())
    runtimeMocks.loadBrowserProductAdapter.mockResolvedValue({
        descriptor: {
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 2,
            schemaFingerprint: 'mmoomm:schema-v1'
        },
        projectRuntimeConfiguration: () => ({
            sceneObjects: [],
            sceneAvailable: false,
            productConfiguration: null,
            attachManifestScripts: false,
            realtimeEnabled: false
        }),
        createHostAdapter: vi.fn(() => createFakeProductAdapter())
    })

    engineMocks.createBasicApplication.mockImplementation(
        ({ canvas, applicationId }: { canvas: HTMLCanvasElement; applicationId?: string }) => {
            if (applicationId) canvas.id = applicationId
            const app = {
                start: vi.fn(),
                on: vi.fn(),
                off: vi.fn(),
                scripts: {
                    add: vi.fn(() => true),
                    addSchema: vi.fn()
                }
            }
            const destroy = vi.fn(() => {
                canvas.id = ''
            })
            engineHandles.push({ canvas, app, destroy })
            return { app, destroy }
        }
    )
    engineMocks.resizeApplicationCanvas.mockImplementation(() => undefined)
    moduleRuntimeMocks.executeClientModuleMethod.mockResolvedValue({ scene: null })
    apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValue({ manifests: [] })
    apiMocks.fetchRuntimePlayCanvasBrowserAdapter.mockResolvedValue(new ArrayBuffer(4))

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (type: string) {
        return type === 'webgl2'
            ? ({ getExtension: vi.fn().mockReturnValue({ loseContext: vi.fn() }) } as unknown as RenderingContext)
            : null
    })
    vi.stubGlobal(
        'ResizeObserver',
        class {
            private record: ResizeObserverRecord
            disconnect: ReturnType<typeof vi.fn>

            constructor(callback: ResizeObserverCallback) {
                this.record = { targets: [], callback, disconnect: vi.fn() }
                resizeObservers.push(this.record)
                this.disconnect = this.record.disconnect
            }

            observe = vi.fn((target: Element) => {
                this.record.targets.push(target)
            })
        }
    )
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
            const url = String(input)
            if (url.includes('/runtime/modules')) {
                return { ok: true, json: async () => ({ items: [] }) } as Response
            }
            throw new Error('Unexpected fetch request: ' + url)
        })
    )
})

afterEach(async () => {
    cleanup()
    if (i18nMocks.instance) await i18nMocks.instance.changeLanguage('en')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
})

describe('PlayCanvasCanvasWidget', () => {
    it('renders the widget controls and updates their labels when the language changes', async () => {
        renderWidget()

        expect(screen.getByTestId('playcanvas-widget-title')).toHaveTextContent('3D scene')
        expect(screen.getByTestId('playcanvas-canvas')).toHaveAttribute('aria-label', 'Interactive 3D scene')
        expect(screen.getByRole('button', { name: 'Reset camera' })).toBeInTheDocument()
        expect(await screen.findByTestId('playcanvas-canvas')).toBeInTheDocument()

        await changeLanguage('ru')

        expect(screen.getByRole('button', { name: 'Сбросить камеру' })).toBeInTheDocument()
        expect(screen.getByTestId('playcanvas-canvas')).toHaveAttribute('aria-label', 'Интерактивная 3D-сцена')
    })

    it('uses the generic scene label when the widget title duplicates its application title', () => {
        renderWidget({ title: 'Flight' })

        expect(screen.getByTestId('playcanvas-widget-title')).toHaveTextContent('3D scene')
    })

    it('shows localized validation for an invalid widget configuration without mounting a host', () => {
        renderWidget({ moduleCodename: 42 })

        expect(screen.getByText('The 3D scene configuration is invalid.')).toBeInTheDocument()
        expect(screen.queryByTestId('playcanvas-canvas')).not.toBeInTheDocument()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
        expect(runtimeMocks.createBasicSceneAdapter).not.toHaveBeenCalled()
    })

    it('fails closed when the configured runtime module is unavailable', async () => {
        stubEmptyRuntimeModules()
        renderWidget({ moduleCodename: 'missing-flight-module' }, { applicationId: 'app-1' })

        expect(await screen.findByText('The 3D runtime module is unavailable.')).toBeInTheDocument()
        expect(screen.queryByTestId('playcanvas-canvas')).not.toBeInTheDocument()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
        expect(runtimeMocks.createBasicSceneAdapter).not.toHaveBeenCalled()
    })

    it('fails closed when a required published manifest binding has no matching manifest', async () => {
        stubEmptyRuntimeModules()
        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' })

        expect(await screen.findByText('The published 3D scene is unavailable.')).toBeInTheDocument()
        expect(apiMocks.fetchRuntimePlayCanvasManifests).toHaveBeenCalledWith({
            apiBaseUrl: '/api/v1',
            applicationId: 'app-1',
            runtimeAccessMode: 'public'
        })
        expect(screen.queryByTestId('playcanvas-canvas')).not.toBeInTheDocument()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
    })

    it('never discovers or executes application modules in public mode, even if private module fields reach the widget', async () => {
        const moduleRequest = vi.fn()
        vi.stubGlobal('fetch', moduleRequest)
        renderWidget(
            {
                moduleCodename: 'private-client-module',
                serverModuleCodename: 'private-server-module',
                runtimeManifest: manifestBinding
            },
            { applicationId: 'app-1', runtimeAccessMode: 'public' }
        )

        expect(await screen.findByText('The published 3D scene is unavailable.')).toBeInTheDocument()
        expect(moduleRequest).not.toHaveBeenCalled()
        expect(moduleRuntimeMocks.executeClientModuleMethod).not.toHaveBeenCalled()
    })

    it('fails closed when product metadata is present but no trusted browser adapter is advertised', async () => {
        stubEmptyRuntimeModules()
        apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValue({
            manifests: [
                {
                    schemaVersion: '1',
                    projectId: manifestBinding.projectId,
                    sceneId: manifestBinding.sceneId,
                    checksum: manifestBinding.checksum,
                    metadata: { mmoomm: { scene: { objects: [{ id: 'ship' }] } } },
                    assets: [],
                    scripts: []
                }
            ]
        })

        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' })

        expect(await screen.findByText('The published 3D product runtime is unavailable or incompatible.')).toBeInTheDocument()
        expect(runtimeMocks.loadBrowserProductAdapter).not.toHaveBeenCalled()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
    })

    it('loads a descriptor-pinned product adapter before mounting an MMOOMM scene', async () => {
        stubEmptyRuntimeModules()
        const descriptor = {
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 2,
            schemaFingerprint: 'mmoomm:schema-v1',
            artifactHash: 'a'.repeat(64)
        }
        const productAdapter = {
            descriptor: {
                adapterAbiVersion: descriptor.adapterAbiVersion,
                productId: descriptor.productId,
                productVersion: descriptor.productVersion,
                protocolVersion: descriptor.protocolVersion,
                schemaFingerprint: descriptor.schemaFingerprint
            },
            projectRuntimeConfiguration: vi.fn(() => ({
                sceneObjects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }],
                sceneAvailable: true,
                productConfiguration: null,
                attachManifestScripts: false,
                realtimeEnabled: true
            })),
            createHostAdapter: vi.fn(() => createFakeProductAdapter())
        }
        const bytes = new ArrayBuffer(8)
        runtimeMocks.loadBrowserProductAdapter.mockResolvedValue(productAdapter)
        apiMocks.fetchRuntimePlayCanvasBrowserAdapter.mockResolvedValue(bytes)
        apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValue({
            manifests: [
                {
                    schemaVersion: '1',
                    projectId: manifestBinding.projectId,
                    sceneId: manifestBinding.sceneId,
                    checksum: manifestBinding.checksum,
                    metadata: {
                        mmoomm: { scene: { objects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }] } }
                    },
                    browserAdapter: descriptor,
                    assets: [],
                    scripts: []
                }
            ]
        })

        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' })

        await waitFor(() => expect(productAdapter.createHostAdapter).toHaveBeenCalledOnce())
        expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).toHaveBeenCalledWith(
            expect.objectContaining({
                apiBaseUrl: '/api/v1',
                applicationId: 'app-1',
                descriptor,
                runtimeAccessMode: 'public',
                signal: expect.any(AbortSignal)
            })
        )
        expect(runtimeMocks.loadBrowserProductAdapter).toHaveBeenCalledWith({
            descriptor,
            bytes,
            capabilities: expect.objectContaining({ Client: expect.any(Function) })
        })
        expect(productAdapter.projectRuntimeConfiguration).toHaveBeenCalledWith({
            source: 'manifest',
            value: { mmoomm: { scene: { objects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }] } } }
        })
        expect(screen.queryByText('The published 3D product runtime is unavailable or incompatible.')).not.toBeInTheDocument()
    })

    it('preserves the widget controlled object when the product projection omits one', async () => {
        const descriptor = {
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 2,
            schemaFingerprint: 'mmoomm:schema-v1',
            artifactHash: 'a'.repeat(64)
        }
        const productAdapter = {
            descriptor: {
                adapterAbiVersion: descriptor.adapterAbiVersion,
                productId: descriptor.productId,
                productVersion: descriptor.productVersion,
                protocolVersion: descriptor.protocolVersion,
                schemaFingerprint: descriptor.schemaFingerprint
            },
            projectRuntimeConfiguration: vi.fn(() => ({
                sceneObjects: [
                    { id: 'station', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
                    { id: 'ship', position: { x: 1, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }
                ],
                sceneAvailable: true,
                productConfiguration: null,
                attachManifestScripts: false,
                realtimeEnabled: false
            })),
            createHostAdapter: vi.fn(() => createFakeProductAdapter())
        }
        const bytes = new ArrayBuffer(8)
        runtimeMocks.loadBrowserProductAdapter.mockResolvedValue(productAdapter)
        apiMocks.fetchRuntimePlayCanvasBrowserAdapter.mockResolvedValue(bytes)
        apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValue({
            manifests: [
                {
                    schemaVersion: '1',
                    projectId: manifestBinding.projectId,
                    sceneId: manifestBinding.sceneId,
                    checksum: manifestBinding.checksum,
                    metadata: { mmoomm: { scene: { objects: [{ id: 'station' }, { id: 'ship' }] } } },
                    browserAdapter: descriptor,
                    assets: [],
                    scripts: []
                }
            ]
        })

        renderWidget(
            { runtimeManifest: manifestBinding, scene: { controlledObjectId: 'ship' } },
            { applicationId: 'app-1', runtimeAccessMode: 'public' }
        )

        await waitFor(() => expect(productAdapter.createHostAdapter).toHaveBeenCalledOnce())
        expect(productAdapter.createHostAdapter).toHaveBeenCalledWith(expect.objectContaining({ controlledObjectId: 'ship' }))
    })

    it('waits for a stale cached manifest to refresh before requesting its product adapter', async () => {
        stubEmptyRuntimeModules()
        const cachedDescriptor = {
            adapterAbiVersion: 2,
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 1,
            schemaFingerprint: 'mmoomm:previous-schema-v1',
            artifactHash: 'b'.repeat(64)
        }
        const refreshedDescriptor = {
            ...cachedDescriptor,
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            schemaFingerprint: 'mmoomm:schema-v1',
            artifactHash: 'a'.repeat(64)
        }
        const cachedManifest = {
            schemaVersion: '1',
            projectId: manifestBinding.projectId,
            sceneId: manifestBinding.sceneId,
            checksum: manifestBinding.checksum,
            metadata: { mmoomm: { scene: { objects: [{ id: 'ship' }] } } },
            browserAdapter: cachedDescriptor,
            assets: [],
            scripts: []
        }
        const refreshedManifest = { ...cachedManifest, browserAdapter: refreshedDescriptor }
        let resolveManifestRefresh: ((response: { manifests: Array<typeof refreshedManifest> }) => void) | undefined
        const manifestRefresh = new Promise<{ manifests: Array<typeof refreshedManifest> }>((resolve) => {
            resolveManifestRefresh = resolve
        })
        apiMocks.fetchRuntimePlayCanvasManifests.mockReturnValue(manifestRefresh)

        const queryClient = createQueryClient()
        queryClient.setQueryData(
            [
                'runtime',
                'playcanvas-runtime-manifests',
                '/api/v1',
                'public',
                'app-1',
                manifestBinding.projectId,
                manifestBinding.sceneId,
                manifestBinding.checksum
            ],
            cachedManifest
        )

        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' }, {}, queryClient)

        await waitFor(() => expect(apiMocks.fetchRuntimePlayCanvasManifests).toHaveBeenCalledOnce())
        expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).not.toHaveBeenCalled()
        expect(screen.getByText('Loading published 3D scene...')).toBeInTheDocument()

        await act(async () => {
            if (!resolveManifestRefresh) throw new Error('Manifest refresh did not start.')
            resolveManifestRefresh({ manifests: [refreshedManifest] })
        })

        await waitFor(() =>
            expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).toHaveBeenCalledWith(
                expect.objectContaining({
                    apiBaseUrl: '/api/v1',
                    applicationId: 'app-1',
                    descriptor: refreshedDescriptor,
                    runtimeAccessMode: 'public',
                    signal: expect.any(AbortSignal)
                })
            )
        )
        expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).not.toHaveBeenCalledWith(
            expect.objectContaining({ descriptor: cachedDescriptor })
        )
        queryClient.clear()
    })

    it('fails closed when refreshing cached manifest data fails', async () => {
        stubEmptyRuntimeModules()
        const cachedManifest = {
            schemaVersion: '1',
            projectId: manifestBinding.projectId,
            sceneId: manifestBinding.sceneId,
            checksum: manifestBinding.checksum,
            metadata: {
                mmoomm: { scene: { objects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }] } }
            },
            browserAdapter: {
                adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
                productId: 'universo-mmoomm',
                productVersion: '0.1.0',
                protocolVersion: 1,
                schemaFingerprint: 'mmoomm:previous-schema-v1',
                artifactHash: 'b'.repeat(64)
            },
            assets: [],
            scripts: []
        }
        const queryClient = createQueryClient()
        queryClient.setQueryData(
            [
                'runtime',
                'playcanvas-runtime-manifests',
                '/api/v1',
                'public',
                'app-1',
                manifestBinding.projectId,
                manifestBinding.sceneId,
                manifestBinding.checksum
            ],
            cachedManifest
        )
        apiMocks.fetchRuntimePlayCanvasManifests.mockRejectedValue(new Error('Manifest refresh failed.'))

        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' }, {}, queryClient)

        expect(await screen.findByText('The published 3D scene could not be loaded.')).toBeInTheDocument()
        expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).not.toHaveBeenCalled()
        expect(screen.queryByTestId('playcanvas-canvas')).not.toBeInTheDocument()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
        queryClient.clear()
    })

    it('aborts an in-flight stale adapter when the manifest refreshes and waits for the new adapter', async () => {
        stubEmptyRuntimeModules()
        const staleDescriptor = {
            adapterAbiVersion: 2,
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 1,
            schemaFingerprint: 'mmoomm:previous-schema-v1',
            artifactHash: 'b'.repeat(64)
        }
        const refreshedDescriptor = {
            ...staleDescriptor,
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            schemaFingerprint: 'mmoomm:schema-v1',
            artifactHash: 'a'.repeat(64)
        }
        const staleManifest = {
            schemaVersion: '1',
            projectId: manifestBinding.projectId,
            sceneId: manifestBinding.sceneId,
            checksum: manifestBinding.checksum,
            metadata: {
                mmoomm: { scene: { objects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }] } }
            },
            browserAdapter: staleDescriptor,
            assets: [],
            scripts: []
        }
        const refreshedManifest = { ...staleManifest, browserAdapter: refreshedDescriptor }
        runtimeMocks.loadBrowserProductAdapter.mockResolvedValue({
            descriptor: {
                adapterAbiVersion: refreshedDescriptor.adapterAbiVersion,
                productId: refreshedDescriptor.productId,
                productVersion: refreshedDescriptor.productVersion,
                protocolVersion: refreshedDescriptor.protocolVersion,
                schemaFingerprint: refreshedDescriptor.schemaFingerprint
            },
            projectRuntimeConfiguration: () => ({
                sceneObjects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }],
                controlledObjectId: 'ship',
                sceneAvailable: true,
                productConfiguration: {},
                attachManifestScripts: true,
                realtimeEnabled: true
            }),
            createHostAdapter: () => createFakeProductAdapter()
        })
        let resolveManifestRefresh: ((response: { manifests: Array<typeof refreshedManifest> }) => void) | undefined
        const manifestRefresh = new Promise<{ manifests: Array<typeof refreshedManifest> }>((resolve) => {
            resolveManifestRefresh = resolve
        })
        let resolveStaleAdapter: ((bytes: ArrayBuffer) => void) | undefined
        const staleAdapterRequest = new Promise<ArrayBuffer>((resolve) => {
            resolveStaleAdapter = resolve
        })
        let resolveRefreshedAdapter: ((bytes: ArrayBuffer) => void) | undefined
        const refreshedAdapterRequest = new Promise<ArrayBuffer>((resolve) => {
            resolveRefreshedAdapter = resolve
        })
        const neighboringDescriptor = { ...staleDescriptor, artifactHash: 'c'.repeat(64) }
        let resolveNeighboringAdapter: ((bytes: ArrayBuffer) => void) | undefined
        let neighboringAdapterSignal: AbortSignal | undefined
        const neighboringAdapterRequest = new Promise<ArrayBuffer>((resolve) => {
            resolveNeighboringAdapter = resolve
        })
        let staleAdapterSignal: AbortSignal | undefined
        apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValueOnce({ manifests: [staleManifest] }).mockReturnValueOnce(manifestRefresh)
        apiMocks.fetchRuntimePlayCanvasBrowserAdapter.mockImplementation(({ descriptor, signal }) => {
            if (descriptor.artifactHash === staleDescriptor.artifactHash) {
                staleAdapterSignal = signal
                return staleAdapterRequest
            }
            return refreshedAdapterRequest
        })

        const queryClient = createQueryClient()
        const neighboringAdapterResult = queryClient.fetchQuery<ArrayBuffer>({
            queryKey: [
                'runtime',
                'playcanvas-product-browser-adapter',
                '/api/v1',
                'public',
                'app-1',
                'neighbor-project',
                'neighbor-scene',
                'd'.repeat(64),
                neighboringDescriptor.productId,
                neighboringDescriptor.productVersion,
                neighboringDescriptor.protocolVersion,
                neighboringDescriptor.schemaFingerprint,
                neighboringDescriptor.adapterAbiVersion,
                neighboringDescriptor.artifactHash
            ],
            queryFn: ({ signal }) => {
                neighboringAdapterSignal = signal
                return neighboringAdapterRequest
            }
        })
        await waitFor(() => expect(neighboringAdapterSignal).toBeDefined())
        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' }, {}, queryClient)

        await waitFor(() => expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).toHaveBeenCalledOnce())
        expect(screen.queryByTestId('playcanvas-canvas')).not.toBeInTheDocument()
        const manifestQueryKey = [
            'runtime',
            'playcanvas-runtime-manifests',
            '/api/v1',
            'public',
            'app-1',
            manifestBinding.projectId,
            manifestBinding.sceneId,
            manifestBinding.checksum
        ]
        act(() => {
            void queryClient.invalidateQueries({ queryKey: manifestQueryKey })
        })
        await waitFor(() => expect(apiMocks.fetchRuntimePlayCanvasManifests).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(staleAdapterSignal?.aborted).toBe(true))
        expect(neighboringAdapterSignal?.aborted).toBe(false)

        await act(async () => {
            if (!resolveManifestRefresh) throw new Error('Manifest refresh did not start.')
            resolveManifestRefresh({ manifests: [refreshedManifest] })
        })
        await waitFor(() => expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).toHaveBeenCalledTimes(2))
        expect(apiMocks.fetchRuntimePlayCanvasBrowserAdapter).toHaveBeenLastCalledWith(
            expect.objectContaining({ descriptor: refreshedDescriptor })
        )
        expect(screen.queryByTestId('playcanvas-canvas')).not.toBeInTheDocument()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()

        await act(async () => {
            if (!resolveRefreshedAdapter) throw new Error('Refreshed adapter request did not start.')
            resolveRefreshedAdapter(new ArrayBuffer(8))
        })
        expect(await screen.findByTestId('playcanvas-canvas')).toBeInTheDocument()
        await act(async () => {
            resolveStaleAdapter?.(new ArrayBuffer(4))
            await Promise.resolve()
        })
        expect(runtimeMocks.loadBrowserProductAdapter).toHaveBeenCalledOnce()
        expect(runtimeMocks.loadBrowserProductAdapter).toHaveBeenCalledWith(expect.objectContaining({ descriptor: refreshedDescriptor }))
        resolveNeighboringAdapter?.(new ArrayBuffer(4))
        await expect(neighboringAdapterResult).resolves.toBeInstanceOf(ArrayBuffer)
        queryClient.clear()
    })

    it('binds the widget canvas to one host and releases its identity and adapter on unmount', async () => {
        const first = renderWidget({}, {}, { widgetId: 'Alpha One' })
        expect(engineMocks.createBasicApplication).toHaveBeenCalledTimes(1)

        const alphaCanvas = first.container.querySelector('canvas[data-testid="playcanvas-canvas"]') as HTMLCanvasElement
        expect(alphaCanvas.id).toBe('playcanvas-canvas-alpha-one')
        expect(adapterMounts).toHaveLength(1)
        expect(adapterMounts[0]?.canvas).toBe(alphaCanvas)
        expect(adapterMounts[0]?.container).toBe(alphaCanvas.parentElement)

        first.unmount()
        expect(alphaCanvas.id).toBe('')
        expect(adapterMounts[0]?.dispose).toHaveBeenCalledTimes(1)
        expect(engineHandles[0]?.destroy).toHaveBeenCalledTimes(1)

        const second = renderWidget({}, {}, { widgetId: 'beta' })
        expect(engineMocks.createBasicApplication).toHaveBeenCalledTimes(2)
        const betaCanvas = second.container.querySelector('canvas[data-testid="playcanvas-canvas"]') as HTMLCanvasElement
        expect(betaCanvas.id).toBe('playcanvas-canvas-beta')
        expect(adapterMounts).toHaveLength(2)
        expect(adapterMounts[1]?.canvas).toBe(betaCanvas)
        expect(adapterMounts[1]?.container).toBe(betaCanvas.parentElement)

        second.unmount()
        expect(betaCanvas.id).toBe('')
        expect(adapterMounts[1]?.dispose).toHaveBeenCalledTimes(1)
        expect(engineHandles[1]?.destroy).toHaveBeenCalledTimes(1)
    })

    it('localizes WebGL failure and preflights before creating the product host adapter', async () => {
        stubEmptyRuntimeModules()
        const descriptor = {
            adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
            productId: 'universo-mmoomm',
            productVersion: '0.1.0',
            protocolVersion: 2,
            schemaFingerprint: 'mmoomm:schema-v1',
            artifactHash: 'a'.repeat(64)
        }
        const productAdapter = {
            descriptor: {
                adapterAbiVersion: descriptor.adapterAbiVersion,
                productId: descriptor.productId,
                productVersion: descriptor.productVersion,
                protocolVersion: descriptor.protocolVersion,
                schemaFingerprint: descriptor.schemaFingerprint
            },
            projectRuntimeConfiguration: vi.fn(() => ({
                sceneObjects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }],
                sceneAvailable: true,
                productConfiguration: null,
                attachManifestScripts: false,
                realtimeEnabled: true
            })),
            createHostAdapter: vi.fn(() => createFakeProductAdapter())
        }
        runtimeMocks.loadBrowserProductAdapter.mockResolvedValue(productAdapter)
        apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValue({
            manifests: [
                {
                    schemaVersion: '1',
                    projectId: manifestBinding.projectId,
                    sceneId: manifestBinding.sceneId,
                    checksum: manifestBinding.checksum,
                    metadata: {
                        mmoomm: { scene: { objects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }] } }
                    },
                    browserAdapter: descriptor,
                    assets: [],
                    scripts: []
                }
            ]
        })
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
        renderWidget({ runtimeManifest: manifestBinding }, { applicationId: 'app-1', runtimeAccessMode: 'public' })

        expect(await screen.findByText('3D rendering is not available on this device or browser.')).toBeInTheDocument()
        await waitFor(() => expect(runtimeMocks.loadBrowserProductAdapter).toHaveBeenCalledOnce())
        expect(productAdapter.createHostAdapter).not.toHaveBeenCalled()
        expect(engineMocks.createBasicApplication).not.toHaveBeenCalled()
    })

    it('surfaces a published script hash failure through the host and prevents app startup', async () => {
        const artifactUrl = 'data:text/javascript;base64,AA=='
        const artifactBytes = new TextEncoder().encode('export const stale = true')
        const artifactBuffer = artifactBytes.buffer.slice(artifactBytes.byteOffset, artifactBytes.byteOffset + artifactBytes.byteLength)
        const validDigest = await computeScriptArtifactDigest(artifactBuffer)
        const invalidDigest = (validDigest[0] === '0' ? '1' : '0') + validDigest.slice(1)
        const manifest = {
            schemaVersion: '1',
            projectId: manifestBinding.projectId,
            sceneId: manifestBinding.sceneId,
            checksum: manifestBinding.checksum,
            assets: [],
            scripts: [
                {
                    id: 'script-1',
                    scriptName: 'FlightControl',
                    scriptKind: 'esm',
                    artifactUrl,
                    artifactHash: invalidDigest,
                    attributes: {}
                }
            ]
        }
        apiMocks.fetchRuntimePlayCanvasManifests.mockResolvedValue({ manifests: [manifest] })
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: string | URL) => {
                const url = String(input)
                if (url.includes('/runtime/modules')) {
                    return { ok: true, json: async () => ({ items: [] }) } as Response
                }
                if (url === artifactUrl) {
                    return { ok: true, arrayBuffer: async () => artifactBuffer } as Response
                }
                throw new Error('Unexpected fetch request: ' + url)
            })
        )

        renderWidget(
            {
                runtimeManifest: { ...manifestBinding, failClosed: false },
                scene: {
                    objects: [{ id: 'ship', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }]
                }
            },
            { applicationId: 'app-1' }
        )

        expect(await screen.findByText('Published script assets failed to load (FlightControl)')).toBeInTheDocument()
        expect(screen.getByTestId('playcanvas-canvas')).toHaveAttribute('data-scripts-loaded', 'failed')
        expect(engineHandles[0]?.app.start).not.toHaveBeenCalled()
        expect(engineHandles[0]?.destroy).toHaveBeenCalledTimes(1)
        expect(adapterMounts[0]?.dispose).toHaveBeenCalledTimes(1)
    })

    it('remeasures fitViewport when translated toolbar layout changes through the widget root observer', async () => {
        vi.stubGlobal('innerHeight', 900)
        vi.stubGlobal('innerWidth', 1280)
        let containerTop = 100
        renderWidget()

        const widgetRoot = screen.getByTestId('playcanvas-canvas-widget')
        const canvas = await screen.findByTestId('playcanvas-canvas')
        const canvasContainer = canvas.parentElement as HTMLDivElement
        vi.spyOn(canvasContainer, 'getBoundingClientRect').mockImplementation(
            () =>
                ({
                    x: 0,
                    y: containerTop,
                    top: containerTop,
                    left: 0,
                    right: 800,
                    bottom: containerTop + 500,
                    width: 800,
                    height: 500,
                    toJSON: () => ({})
                } as DOMRect)
        )

        const findWidgetObserver = () => [...resizeObservers].reverse().find((observer) => observer.targets.includes(widgetRoot))
        expect(findWidgetObserver()).toBeDefined()

        const notifyRootResize = (observer: ResizeObserverRecord) => {
            observer.callback(
                [{ target: widgetRoot, contentRect: { width: 800, height: 160 } } as ResizeObserverEntry],
                {} as ResizeObserver
            )
        }
        const readCanvasHeight = () => Number.parseFloat(getComputedStyle(canvasContainer).height)

        const firstObserver = findWidgetObserver()
        if (!firstObserver) throw new Error('The widget root was not observed.')
        act(() => notifyRootResize(firstObserver))
        expect(readCanvasHeight()).toBeGreaterThan(1)
        const heightBeforeTranslation = readCanvasHeight()

        containerTop = 160
        await changeLanguage('ru')
        expect(screen.getByRole('button', { name: 'Сбросить камеру' })).toBeInTheDocument()
        expect(readCanvasHeight()).toBe(heightBeforeTranslation - 60)

        const translatedObserver = findWidgetObserver()
        if (!translatedObserver) throw new Error('The translated widget root was not observed.')
        containerTop = 180
        act(() => notifyRootResize(translatedObserver))
        expect(readCanvasHeight()).toBe(heightBeforeTranslation - 80)
    })
})
