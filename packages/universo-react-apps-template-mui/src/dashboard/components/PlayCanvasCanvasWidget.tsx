import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import type { PlayCanvasWidgetActionModel } from '@universo-react/playcanvas-host'
import PlayCanvasCanvasSurface from './PlayCanvasCanvasSurface'
import PlayCanvasWidgetChoicePanel from './PlayCanvasWidgetChoicePanel'
import PlayCanvasWidgetAlerts from './PlayCanvasWidgetAlerts'
import PlayCanvasWidgetDialog from './PlayCanvasWidgetDialog'
import PlayCanvasWidgetToolbar from './PlayCanvasWidgetToolbar'
import { usePlayCanvasCanvasHeight } from './usePlayCanvasCanvasHeight'
import { usePlayCanvasCanvasInteractions } from './usePlayCanvasCanvasInteractions'
import { usePlayCanvasCanvasWidgetModel } from './usePlayCanvasCanvasWidgetModel'
import { usePlayCanvasCanvasRuntime } from './playcanvasCanvasWidgetRuntime'

interface PlayCanvasCanvasWidgetProps {
    widgetId?: string
    config?: Record<string, unknown>
}

const CAMERA_CONTROL_BY_ACTION: Record<string, string> = {
    'camera-reset': 'reset',
    'camera-zoom-in': 'zoomIn',
    'camera-zoom-out': 'zoomOut',
    'camera-rotate-left': 'rotateLeft',
    'camera-rotate-right': 'rotateRight'
}

export default function PlayCanvasCanvasWidget({ widgetId, config }: PlayCanvasCanvasWidgetProps) {
    const { t, i18n } = useTranslation('apps')
    const model = usePlayCanvasCanvasWidgetModel({ widgetId, config })
    const widgetRef = useRef<HTMLDivElement | null>(null)
    const containerRef = useRef<HTMLDivElement | null>(null)
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [ready, setReady] = useState(false)
    const [activeDialogId, setActiveDialogId] = useState<string | null>(null)

    const interactions = usePlayCanvasCanvasInteractions({ controller: model.widgetController })
    const canvasHeight = usePlayCanvasCanvasHeight({
        widgetRef,
        containerRef,
        heightMode: model.heightMode,
        minHeight: model.minHeight,
        sceneReady: model.sceneReady,
        error,
        ready,
        viewModel: model.viewModel,
        language: i18n.language
    })

    usePlayCanvasCanvasRuntime({
        sceneReady: model.sceneReady,
        canvasRef,
        containerRef,
        applicationId: model.applicationId,
        apiBaseUrl: model.apiBaseUrl,
        canControlScene: model.canControlScene,
        currentWorkspaceId: model.currentWorkspaceId,
        objectCollectionId: model.objectCollectionId,
        moduleCodename: model.moduleCodename,
        runtimeAccessMode: model.runtimeAccessMode,
        widgetId,
        sceneObjects: model.sceneObjects,
        controlledObjectId: model.controlledObjectId,
        targetObjectId: model.targetObjectId,
        sceneConfig: model.sceneConfig,
        productConfiguration: model.runtimeProjection.productConfiguration,
        attachManifestScripts: model.runtimeProjection.attachManifestScripts,
        realtimeEnabled: model.runtimeProjection.realtimeEnabled,
        requiresRuntimeModule: model.requiresRuntimeModule,
        widgetCapabilities: model.widgetCapabilities,
        productAdapter: model.productAdapter,
        publishedManifestScripts: model.publishedManifestScripts,
        selectedModuleCodename: model.selectedModuleCodename,
        loadFailedMessageRef: model.loadFailedMessageRef,
        scriptLoadFailedMessageRef: model.scriptLoadFailedMessageRef,
        webglUnavailableMessageRef: model.webglUnavailableMessageRef,
        setError,
        setReady,
        onWidgetController: model.setWidgetController
    })

    useEffect(() => {
        if (activeDialogId && !model.viewModel.dialogs.some((dialog) => dialog.id === activeDialogId)) {
            setActiveDialogId(null)
        }
    }, [activeDialogId, model.viewModel.dialogs])

    const runtimeModuleAlert = useMemo(() => {
        if (model.runtimeModuleLoading) {
            return { severity: 'info' as const, message: t('playcanvasCanvas.moduleLoading', 'Loading 3D runtime module...') }
        }
        if (model.runtimeModuleError) {
            return {
                severity: 'error' as const,
                message: t('playcanvasCanvas.moduleLoadFailed', 'The 3D runtime module could not be loaded.')
            }
        }
        if (model.runtimeModuleMissing) {
            return {
                severity: 'warning' as const,
                message: t('playcanvasCanvas.moduleUnavailable', 'The 3D runtime module is unavailable.')
            }
        }
        return null
    }, [model.runtimeModuleError, model.runtimeModuleLoading, model.runtimeModuleMissing, t])

    const manifestBindingAlert = useMemo(() => {
        if (model.manifestBindingLoading) {
            return { severity: 'info' as const, message: t('playcanvasCanvas.manifestLoading', 'Loading published 3D scene...') }
        }
        if (model.manifestBindingError) {
            return {
                severity: 'error' as const,
                message:
                    model.productAdapterRequired && model.productAdapterError
                        ? t(
                              'playcanvasCanvas.productAdapterUnavailable',
                              'The published 3D product runtime is unavailable or incompatible.'
                          )
                        : t('playcanvasCanvas.manifestLoadFailed', 'The published 3D scene could not be loaded.')
            }
        }
        if (model.manifestBindingMissing) {
            return {
                severity: 'warning' as const,
                message: model.productAdapterMissing
                    ? t('playcanvasCanvas.productAdapterUnavailable', 'The published 3D product runtime is unavailable or incompatible.')
                    : t('playcanvasCanvas.manifestUnavailable', 'The published 3D scene is unavailable.')
            }
        }
        if (model.manifestBindingSceneMissing) {
            return {
                severity: 'warning' as const,
                message: t('playcanvasCanvas.manifestSceneUnavailable', 'The published 3D scene does not contain a runtime scene.')
            }
        }
        return null
    }, [
        model.manifestBindingError,
        model.manifestBindingLoading,
        model.manifestBindingMissing,
        model.manifestBindingSceneMissing,
        model.productAdapterError,
        model.productAdapterMissing,
        model.productAdapterRequired,
        t
    ])

    const dispatchAction = (actionId: string): void => {
        const action = model.viewModel.actions.find((candidate) => candidate.id === actionId)
        if (action?.dialogId) setActiveDialogId(action.dialogId)
        if (model.widgetController) {
            model.widgetController.dispatch({ type: 'activate', actionId })
            return
        }
        const cameraControl = CAMERA_CONTROL_BY_ACTION[actionId]
        if (cameraControl) {
            canvasRef.current?.dispatchEvent(new CustomEvent('playcanvas-camera-control', { detail: cameraControl }))
        }
    }

    if (!model.parsed.success) {
        return <Alert severity='warning'>{t('playcanvasCanvas.invalidConfig', 'The 3D scene configuration is invalid.')}</Alert>
    }

    const activeDialog = model.viewModel.dialogs.find((dialog) => dialog.id === activeDialogId) ?? null

    return (
        <Box ref={widgetRef} data-testid='playcanvas-canvas-widget' sx={{ width: '100%', minWidth: 0 }}>
            <PlayCanvasWidgetToolbar
                title={model.title}
                viewModel={model.viewModel}
                canControlScene={model.canControlScene}
                onAction={(action: PlayCanvasWidgetActionModel) => dispatchAction(action.id)}
            />
            {model.viewModel.panels.map((panel) => (
                <PlayCanvasWidgetChoicePanel
                    key={panel.id}
                    panel={panel}
                    onSelect={(panelId, value) => {
                        model.widgetController?.dispatch({ type: 'select', panelId, value })
                        canvasRef.current?.focus({ preventScroll: true })
                    }}
                />
            ))}
            <PlayCanvasWidgetAlerts
                runtimeModuleAlert={runtimeModuleAlert}
                manifestBindingAlert={manifestBindingAlert}
                error={error}
                ready={ready}
                alerts={model.viewModel.alerts}
                onDismiss={(alertId) => model.widgetController?.dispatch({ type: 'dismiss-alert', alertId })}
                onAction={dispatchAction}
            />
            <PlayCanvasWidgetDialog
                dialog={activeDialog}
                open={Boolean(activeDialog)}
                onClose={() => setActiveDialogId(null)}
                onFieldChange={(fieldId, value) => model.widgetController?.dispatch({ type: 'change-field', fieldId, value })}
                onAction={dispatchAction}
            />
            {model.sceneReady ? (
                <PlayCanvasCanvasSurface
                    canvasRef={canvasRef}
                    containerRef={containerRef}
                    canvasHeight={canvasHeight}
                    ready={ready}
                    viewModel={model.viewModel}
                    onClick={interactions.handleCanvasClick}
                    onDoubleClick={interactions.handleCanvasDoubleClick}
                    onKeyDown={interactions.handleCanvasKeyDown}
                    onPointerDown={interactions.handlePointerDown}
                    onPointerMove={interactions.handlePointerMove}
                    onPointerUp={interactions.handlePointerUp}
                    onPointerCancel={interactions.handlePointerCancel}
                />
            ) : null}
        </Box>
    )
}
