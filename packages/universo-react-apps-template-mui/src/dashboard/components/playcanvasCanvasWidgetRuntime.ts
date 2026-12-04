import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import {
    createBasicPlayCanvasSceneAdapter,
    createPlayCanvasHostRuntime,
    isFinitePlayCanvasVector3 as isFiniteVector3,
    isPlayCanvasMovementEnabled as isRealtimeMovementEnabled,
    isWebGL2Available,
    ManifestScriptAssetError,
    resolvePlayCanvasCanvasApplicationId
} from '@universo-react/playcanvas-host'
import type {
    PlayCanvasBrowserAdapterOptions,
    PlayCanvasBrowserProductAdapter,
    PlayCanvasWidgetController,
    PlayCanvasWidgetRealtimeStatus,
    PlayCanvasSceneObjectConfig as SceneObjectConfig
} from '@universo-react/playcanvas-host'
import type { PlayCanvasRuntimeScriptManifest } from '@universo-react/types'

export { isFiniteVector3, isRealtimeMovementEnabled }
export { resolvePlayCanvasCanvasApplicationId as resolveWidgetCanvasApplicationId } from '@universo-react/playcanvas-host'
export type { SceneObjectConfig }

export type RealtimeStatus = PlayCanvasWidgetRealtimeStatus
export type PlayCanvasBrowserRuntimeOptions = Pick<
    PlayCanvasBrowserAdapterOptions,
    | 'applicationId'
    | 'apiBaseUrl'
    | 'canControlScene'
    | 'currentWorkspaceId'
    | 'moduleCodename'
    | 'objectCollectionId'
    | 'runtimeAccessMode'
    | 'widgetId'
    | 'sceneObjects'
    | 'controlledObjectId'
    | 'targetObjectId'
    | 'sceneConfig'
    | 'productConfiguration'
    | 'attachManifestScripts'
    | 'realtimeEnabled'
    | 'requiresRuntimeModule'
    | 'widgetCapabilities'
>

export interface UsePlayCanvasCanvasRuntimeOptions extends PlayCanvasBrowserRuntimeOptions {
    sceneReady: boolean
    canvasRef: MutableRefObject<HTMLCanvasElement | null>
    containerRef: MutableRefObject<HTMLDivElement | null>
    productAdapter?: PlayCanvasBrowserProductAdapter
    publishedManifestScripts: PlayCanvasRuntimeScriptManifest[]
    selectedModuleCodename?: string | null
    loadFailedMessageRef: MutableRefObject<string>
    scriptLoadFailedMessageRef: MutableRefObject<string>
    webglUnavailableMessageRef: MutableRefObject<string>
    setError: Dispatch<SetStateAction<string | null>>
    setReady: Dispatch<SetStateAction<boolean>>
    onWidgetController(controller: PlayCanvasWidgetController | null): void
}

/** React owns presentation state; the generic host owns the canvas lifecycle. */
export const usePlayCanvasCanvasRuntime = (options: UsePlayCanvasCanvasRuntimeOptions): void => {
    const {
        sceneReady,
        canvasRef,
        containerRef,
        applicationId,
        apiBaseUrl,
        canControlScene,
        controlledObjectId,
        currentWorkspaceId,
        moduleCodename,
        objectCollectionId,
        runtimeAccessMode,
        sceneObjects,
        targetObjectId,
        sceneConfig,
        widgetId,
        productConfiguration,
        attachManifestScripts,
        realtimeEnabled,
        widgetCapabilities,
        requiresRuntimeModule,
        productAdapter,
        publishedManifestScripts,
        selectedModuleCodename,
        loadFailedMessageRef,
        scriptLoadFailedMessageRef,
        webglUnavailableMessageRef,
        setError,
        setReady,
        onWidgetController
    } = options
    const sceneConfigRef = useRef(sceneConfig)
    sceneConfigRef.current = sceneConfig

    useEffect(() => {
        if (!sceneReady) {
            setError(null)
            setReady(false)
            onWidgetController(null)
            return undefined
        }

        onWidgetController(null)
        setError(null)
        setReady(false)
        const canvas = canvasRef.current
        const container = containerRef.current
        if (!canvas || !container) {
            return undefined
        }
        const webgl2Available = isWebGL2Available()
        if (!webgl2Available) {
            setError(webglUnavailableMessageRef.current)
            return undefined
        }

        let disposed = false
        let host: ReturnType<typeof createPlayCanvasHostRuntime> | null = null

        try {
            const productOptions: PlayCanvasBrowserRuntimeOptions = {
                applicationId,
                apiBaseUrl,
                canControlScene,
                currentWorkspaceId,
                objectCollectionId,
                moduleCodename,
                runtimeAccessMode,
                widgetId,
                sceneObjects,
                controlledObjectId,
                targetObjectId,
                sceneConfig: sceneConfigRef.current,
                productConfiguration,
                attachManifestScripts,
                realtimeEnabled,
                requiresRuntimeModule,
                widgetCapabilities
            }
            const adapter = productAdapter
                ? productAdapter.createHostAdapter(productOptions)
                : createBasicPlayCanvasSceneAdapter(sceneObjects)
            host = createPlayCanvasHostRuntime({
                canvas,
                container,
                applicationId: resolvePlayCanvasCanvasApplicationId(widgetId),
                webgl2Available,
                adapter,
                scripts: attachManifestScripts ? publishedManifestScripts : [],
                diagnostics: {
                    runtimeModuleExecuted: requiresRuntimeModule ? 'true' : 'not_required',
                    runtimeModuleCodename: selectedModuleCodename ?? null
                },
                onReady: () => {
                    if (!disposed) setReady(true)
                },
                onWidgetController,
                onScriptsLoaded: (status) => {
                    canvas.dataset.scriptsLoaded = status
                },
                onError: (error, phase) => {
                    if (disposed) return
                    if (phase === 'script') {
                        const scriptName = error instanceof ManifestScriptAssetError ? ` (${error.scriptName})` : ''
                        setError(`${scriptLoadFailedMessageRef.current}${scriptName}`)
                    } else {
                        const webglFailure = phase === 'contextLost' || phase === 'webglUnavailable'
                        setError(webglFailure ? webglUnavailableMessageRef.current : loadFailedMessageRef.current)
                        setReady(false)
                        if (webglFailure) onWidgetController(null)
                    }
                }
            })
            void host.start()
        } catch {
            setError(loadFailedMessageRef.current)
            setReady(false)
            onWidgetController(null)
        }

        return () => {
            disposed = true
            setReady(false)
            onWidgetController(null)
            host?.destroy()
        }
    }, [
        apiBaseUrl,
        applicationId,
        canControlScene,
        canvasRef,
        containerRef,
        controlledObjectId,
        currentWorkspaceId,
        loadFailedMessageRef,
        moduleCodename,
        objectCollectionId,
        onWidgetController,
        productAdapter,
        publishedManifestScripts,
        requiresRuntimeModule,
        runtimeAccessMode,
        sceneReady,
        sceneObjects,
        selectedModuleCodename,
        scriptLoadFailedMessageRef,
        setError,
        setReady,
        targetObjectId,
        widgetId,
        productConfiguration,
        attachManifestScripts,
        realtimeEnabled,
        widgetCapabilities,
        webglUnavailableMessageRef
    ])
}
