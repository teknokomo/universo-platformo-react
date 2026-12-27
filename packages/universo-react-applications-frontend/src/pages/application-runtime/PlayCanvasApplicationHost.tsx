import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@universo-react/auth-frontend'
import { useTheme } from '@mui/material/styles'
import '@universo-react/apps-template-playcanvas/styles.css'
import { Client } from '@universo-react/colyseus-client'
import type { ThemeAppearance } from '@universo-react/types'
import {
    createPlayCanvasHostRuntime,
    isWebGL2Available,
    loadPlayCanvasBrowserProductAdapter,
    ManifestScriptAssetError,
    resolvePlayCanvasCanvasApplicationId,
    type PlayCanvasBrowserAdapterOptions,
    type PlayCanvasWidgetController,
    type PlayCanvasWidgetHostCapabilities
} from '@universo-react/playcanvas-host'
import { generateUuidV7 } from '@universo-react/utils'
import type { PlayCanvasApplicationSlots, PlayCanvasRuntimeLabels } from '@universo-react/apps-template-playcanvas'
import { PlayCanvasApplicationRuntime as PlayCanvasApplicationSurface } from '@universo-react/apps-template-playcanvas'
import type { PlayCanvasBrowserAdapterDescriptor } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { loadMmoommBrowserUiModule, type MmoommBrowserUiModule } from './mmoommBrowserUiArtifact'
import { createMmoommBrowserRingoClient, type MmoommBrowserRingoClient } from './ringoClient'
import { createMmoommBrowserExplorationClient, type MmoommBrowserExplorationClient } from './explorationClient'
import { createMmoommBrowserNavigationClient, type MmoommBrowserNavigationClient } from './navigationClient'
import { createMmoommBrowserShipOperationsClient, type MmoommBrowserShipOperationsClient } from './shipOperationsClient'
import { createMmoommBrowserRemoteFactoryClient, type MmoommBrowserRemoteFactoryClient } from './remoteFactoryClient'
import { createMmoommBrowserMissionClient, type MmoommBrowserMissionClient } from './missionClient'
import { createMmoommBrowserActivityClient, type MmoommBrowserActivityClient } from './activityClient'
import { createMmoommBrowserOnboardingClient, type MmoommBrowserOnboardingClient } from './onboardingClient'
import { createMmoommBrowserOrganizationClient, type MmoommBrowserOrganizationClient } from './organizationClient'
import { createMmoommBrowserMarketClient, type MmoommBrowserMarketClient } from './marketClient'
import { createMmoommBrowserLogisticsClient, type MmoommBrowserLogisticsClient } from './logisticsClient'
import {
    createMmoommBrowserShipIntegrityClient,
    createMmoommBrowserPilotSkillsClient,
    createMmoommBrowserStructurePlacementClient,
    type MmoommBrowserPilotSkillsClient,
    type MmoommBrowserShipIntegrityClient,
    type MmoommBrowserStructurePlacementClient
} from './supportingSystemsClient'
import {
    fetchRuntimePlayCanvasBrowserUi,
    fetchRuntimePlayCanvasBrowserAdapter,
    fetchRuntimePlayCanvasManifests,
    requestPlayCanvasWidgetApi,
    type RuntimePlayCanvasManifestResponse
} from '@universo-react/apps-template-mui/api/playcanvas-runtime'

export interface PlayCanvasApplicationManifestBinding {
    source: 'publishedManifest'
    projectId: string
    sceneId?: string | null
    checksum: string
    widgetId: string
    failClosed: true
}

const manifestBindingMatches = (
    manifest: RuntimePlayCanvasManifestResponse['manifests'][number],
    binding: PlayCanvasApplicationManifestBinding
): boolean =>
    manifest.projectId === binding.projectId &&
    (manifest.sceneId ?? null) === (binding.sceneId ?? null) &&
    manifest.checksum === binding.checksum

const attachCanvasInteractions = (
    canvas: HTMLCanvasElement,
    getController: () => PlayCanvasWidgetController | null,
    getCameraSensitivity: () => number
): (() => void) => {
    let previousPoint: { x: number; y: number } | null = null
    let dragged = false
    let capturedPointerId: number | null = null

    const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0) return
        try {
            canvas.setPointerCapture(event.pointerId)
            capturedPointerId = event.pointerId
        } catch {
            capturedPointerId = null
        }
        previousPoint = { x: event.clientX, y: event.clientY }
        dragged = false
    }

    const onPointerMove = (event: PointerEvent) => {
        const controller = getController()
        if (!controller) return
        if (capturedPointerId === null || event.buttons !== 1 || !previousPoint) {
            if (event.buttons === 0)
                controller.dispatch({ type: 'canvas', gesture: 'hover', clientX: event.clientX, clientY: event.clientY })
            return
        }
        const deltaX = event.clientX - previousPoint.x
        const deltaY = event.clientY - previousPoint.y
        if (Math.abs(deltaX) + Math.abs(deltaY) > 5) dragged = true
        previousPoint = { x: event.clientX, y: event.clientY }
        const sensitivity = getCameraSensitivity()
        const scale = Number.isFinite(sensitivity) ? Math.min(200, Math.max(25, sensitivity)) / 100 : 1
        controller.dispatch({ type: 'camera-drag', deltaX: deltaX * scale, deltaY: deltaY * scale })
    }

    const releasePointer = (event: PointerEvent) => {
        if (capturedPointerId !== null && canvas.hasPointerCapture(capturedPointerId)) {
            canvas.releasePointerCapture(capturedPointerId)
        }
        capturedPointerId = null
        previousPoint = null
        event.currentTarget instanceof HTMLCanvasElement && (event.currentTarget.dataset.pointerCaptured = 'false')
    }

    const onClick = (event: MouseEvent) => {
        if (!dragged) getController()?.dispatch({ type: 'canvas', gesture: 'click', clientX: event.clientX, clientY: event.clientY })
    }

    const onDoubleClick = (event: MouseEvent) => {
        if (!dragged) getController()?.dispatch({ type: 'canvas', gesture: 'double-click', clientX: event.clientX, clientY: event.clientY })
    }

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.target !== canvas) return
        if (['Enter', 'Escape', 'f', 'F', '+', '=', '-', '_', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault()
        }
        if (event.key === 'Escape') {
            if (capturedPointerId !== null && canvas.hasPointerCapture(capturedPointerId)) {
                canvas.releasePointerCapture(capturedPointerId)
            }
            capturedPointerId = null
            previousPoint = null
        }
        getController()?.dispatch({ type: 'keyboard', key: event.key })
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', releasePointer)
    canvas.addEventListener('pointercancel', releasePointer)
    canvas.addEventListener('pointerleave', releasePointer)
    canvas.addEventListener('click', onClick)
    canvas.addEventListener('dblclick', onDoubleClick)
    canvas.addEventListener('keydown', onKeyDown)

    return () => {
        canvas.removeEventListener('pointerdown', onPointerDown)
        canvas.removeEventListener('pointermove', onPointerMove)
        canvas.removeEventListener('pointerup', releasePointer)
        canvas.removeEventListener('pointercancel', releasePointer)
        canvas.removeEventListener('pointerleave', releasePointer)
        canvas.removeEventListener('click', onClick)
        canvas.removeEventListener('dblclick', onDoubleClick)
        canvas.removeEventListener('keydown', onKeyDown)
        if (capturedPointerId !== null && canvas.hasPointerCapture(capturedPointerId)) {
            canvas.releasePointerCapture(capturedPointerId)
        }
    }
}

export interface PlayCanvasApplicationHostProps {
    applicationId: string
    runtimeManifest: PlayCanvasApplicationManifestBinding
    locale: string
    appearance?: ThemeAppearance | null
    themeVariant?: 'light' | 'dark' | 'system' | null
    currentWorkspaceId: string | null
    canControlScene: boolean
    onApplySettings(settings: Readonly<{ locale: 'en' | 'ru'; theme: 'system' | 'light' | 'dark' }>): void
    onReturn(): void
}

export function PlayCanvasApplicationHost({
    applicationId,
    runtimeManifest,
    locale,
    appearance,
    themeVariant,
    currentWorkspaceId,
    canControlScene,
    onApplySettings,
    onReturn
}: PlayCanvasApplicationHostProps) {
    const { user } = useAuth()
    const { t, i18n } = useTranslation('apps')
    const theme = useTheme()
    const queryClient = useQueryClient()
    const slotsRef = useRef<PlayCanvasApplicationSlots | null>(null)
    const controllerRef = useRef<PlayCanvasWidgetController | null>(null)
    const returnButtonRef = useRef<HTMLButtonElement | null>(null)
    const onReturnRef = useRef(onReturn)
    const onApplySettingsRef = useRef(onApplySettings)
    const cameraSensitivityRef = useRef(100)
    const translationRef = useRef(t)
    const [slotsReady, setSlotsReady] = useState(false)
    const [controller, setController] = useState<PlayCanvasWidgetController | null>(null)
    const [runtimeError, setRuntimeError] = useState<string | null>(null)

    onReturnRef.current = onReturn
    onApplySettingsRef.current = onApplySettings
    translationRef.current = t
    controllerRef.current = controller

    const labels = useMemo<PlayCanvasRuntimeLabels>(
        () => ({
            toolbar: t('playcanvasApplication.toolbar', { defaultValue: 'Application toolbar' }),
            navigation: t('playcanvasApplication.navigation', { defaultValue: 'Application navigation' }),
            panel: t('playcanvasApplication.panel', { defaultValue: 'Application panel' }),
            overlay: t('playcanvasApplication.overlay', { defaultValue: 'Application overlay' }),
            status: t('playcanvasApplication.status', { defaultValue: 'Application status' }),
            viewport: t('playcanvasApplication.viewport', { defaultValue: '3D scene' }),
            canvas: t('playcanvasApplication.canvas', { defaultValue: 'Interactive 3D scene' }),
            fullscreen: t('playcanvasApplication.fullscreen', { defaultValue: 'Toggle fullscreen' })
        }),
        [t]
    )

    const manifestQuery = useQuery({
        queryKey: [
            applicationId,
            'playcanvas-application-manifests',
            runtimeManifest.projectId,
            runtimeManifest.sceneId ?? null,
            runtimeManifest.checksum
        ],
        queryFn: ({ signal }) =>
            fetchRuntimePlayCanvasManifests({ apiBaseUrl: '/api/v1', applicationId, runtimeAccessMode: 'member', signal }),
        staleTime: 60_000
    })
    const manifest = manifestQuery.data?.manifests.find((candidate) => manifestBindingMatches(candidate, runtimeManifest))
    const adapterDescriptor = manifest?.browserAdapter
    const browserUiDescriptor = manifest?.browserUi
    const manifestProductId =
        manifest?.metadata && typeof manifest.metadata === 'object' && !Array.isArray(manifest.metadata)
            ? (manifest.metadata as Record<string, unknown>).productId
            : undefined
    const requiresMmoommUi = manifestProductId === 'universo-mmoomm'
    // MMOOMM gameplay is authorized per actor, owned ship, and control lease on the host.
    // Requiring editContent here incorrectly makes ordinary application members view-only.
    const runtimeCanControlScene = canControlScene || requiresMmoommUi

    const productAdapterQuery = useQuery({
        queryKey: [
            applicationId,
            'playcanvas-application-browser-adapter',
            runtimeManifest.projectId,
            runtimeManifest.sceneId ?? null,
            runtimeManifest.checksum,
            adapterDescriptor?.productId,
            adapterDescriptor?.productVersion,
            adapterDescriptor?.protocolVersion,
            adapterDescriptor?.schemaFingerprint,
            adapterDescriptor?.adapterAbiVersion,
            adapterDescriptor?.artifactHash
        ],
        enabled: Boolean(adapterDescriptor && !manifestQuery.isLoading && !manifestQuery.isError),
        queryFn: async ({ signal }) => {
            if (!adapterDescriptor) throw new Error('PLAYCANVAS_PRODUCT_ADAPTER_UNAVAILABLE')
            const bytes = await fetchRuntimePlayCanvasBrowserAdapter({
                apiBaseUrl: '/api/v1',
                applicationId,
                descriptor: adapterDescriptor as PlayCanvasBrowserAdapterDescriptor,
                runtimeAccessMode: 'member',
                signal
            })
            signal.throwIfAborted()
            return loadPlayCanvasBrowserProductAdapter({ descriptor: adapterDescriptor, bytes, capabilities: { Client } })
        },
        staleTime: Infinity,
        gcTime: 30 * 60_000
    })

    const browserUiQuery = useQuery({
        queryKey: [
            applicationId,
            'playcanvas-application-browser-ui',
            browserUiDescriptor?.artifactType,
            browserUiDescriptor?.browserUiAbiVersion,
            browserUiDescriptor?.productId,
            browserUiDescriptor?.productVersion,
            browserUiDescriptor?.hostContractVersion,
            browserUiDescriptor?.moduleFormat,
            browserUiDescriptor?.artifactHash
        ],
        enabled: Boolean(browserUiDescriptor && !manifestQuery.isLoading && !manifestQuery.isError),
        queryFn: async ({ signal }) => {
            if (!browserUiDescriptor) throw new Error('PLAYCANVAS_PRODUCT_UI_UNAVAILABLE')
            const bytes = await fetchRuntimePlayCanvasBrowserUi({
                apiBaseUrl: '/api/v1',
                applicationId,
                descriptor: browserUiDescriptor,
                signal
            })
            signal.throwIfAborted()
            return loadMmoommBrowserUiModule({ descriptor: browserUiDescriptor, bytes })
        },
        staleTime: Infinity,
        gcTime: 30 * 60_000
    })

    const projection = useMemo(() => {
        if (!manifest || !productAdapterQuery.data) return null
        try {
            return productAdapterQuery.data.projectRuntimeConfiguration({ source: 'manifest', value: manifest.metadata })
        } catch {
            return null
        }
    }, [manifest, productAdapterQuery.data])

    const capabilities = useMemo<PlayCanvasWidgetHostCapabilities>(
        () => ({
            createUuidV7: generateUuidV7,
            data: {
                request: (request, signal) => requestPlayCanvasWidgetApi('/api/v1', applicationId, request, signal),
                invalidateQueryFamily: async (key) => {
                    await queryClient.invalidateQueries({ queryKey: [...['applications', applicationId, 'runtime'], ...key] })
                }
            }
        }),
        [applicationId, queryClient]
    )

    const onMount = useCallback((slots: PlayCanvasApplicationSlots) => {
        slotsRef.current = slots
        setSlotsReady(true)
        const returnButton = slots.root.ownerDocument.createElement('button')
        returnButton.type = 'button'
        returnButton.className = 'playcanvasApplicationRuntime__return'
        returnButton.setAttribute('data-playcanvas-return', '')
        const initialReturnLabel = translationRef.current('playcanvasApplication.returnToPlatform', {
            defaultValue: 'Return to Platformo'
        })
        returnButton.setAttribute('aria-label', initialReturnLabel)
        returnButton.setAttribute('title', initialReturnLabel)
        returnButton.setAttribute('data-tooltip', initialReturnLabel)
        const returnIcon = slots.root.ownerDocument.createElement('span')
        returnIcon.setAttribute('aria-hidden', 'true')
        returnIcon.textContent = '↩'
        returnButton.appendChild(returnIcon)
        const handleReturn = () => onReturnRef.current()
        returnButton.addEventListener('click', handleReturn)
        const utilities = slots.navigation.querySelector<HTMLElement>('[data-playcanvas-runtime-utilities]') ?? slots.navigation
        utilities.prepend(returnButton)
        returnButtonRef.current = returnButton

        return () => {
            returnButton.removeEventListener('click', handleReturn)
            returnButton.remove()
            if (returnButtonRef.current === returnButton) returnButtonRef.current = null
            if (slotsRef.current === slots) slotsRef.current = null
            controllerRef.current = null
            setController(null)
            setSlotsReady(false)
        }
    }, [])

    useEffect(() => {
        if (returnButtonRef.current) {
            const label = t('playcanvasApplication.returnToPlatform', { defaultValue: 'Return to Platformo' })
            returnButtonRef.current.setAttribute('aria-label', label)
            returnButtonRef.current.setAttribute('title', label)
            returnButtonRef.current.setAttribute('data-tooltip', label)
        }
        if (slotsRef.current) {
            const requestedMode = themeVariant === 'light' || themeVariant === 'dark' ? themeVariant : null
            const configuredMode = appearance?.mode === 'light' || appearance?.mode === 'dark' ? appearance.mode : null
            slotsRef.current.root.dataset.theme = requestedMode ?? configuredMode ?? theme.palette.mode
        }
    }, [appearance?.mode, i18n.resolvedLanguage, t, theme.palette.mode, themeVariant])

    useEffect(() => {
        const slots = slotsRef.current
        const activeController = controller
        const browserUiModule = browserUiQuery.data as MmoommBrowserUiModule | undefined
        if (!slotsReady || !slots || !activeController || !browserUiModule) return undefined

        const mountPoint = slots.overlay.ownerDocument.createElement('div')
        mountPoint.className = 'playcanvasApplicationRuntime__productUi'
        mountPoint.dataset.productUi = 'mmoomm'
        slots.overlay.appendChild(mountPoint)

        let handle: ReturnType<MmoommBrowserUiModule['createMmoommBrowserUi']> | null = null
        let ringoClient: MmoommBrowserRingoClient | null = null
        let explorationClient: MmoommBrowserExplorationClient | null = null
        let navigationClient: MmoommBrowserNavigationClient | null = null
        let shipOperationsClient: MmoommBrowserShipOperationsClient | null = null
        let remoteFactoryClient: MmoommBrowserRemoteFactoryClient | null = null
        let missionClient: MmoommBrowserMissionClient | null = null
        let onboardingClient: MmoommBrowserOnboardingClient | null = null
        let organizationClient: MmoommBrowserOrganizationClient | null = null
        let marketClient: MmoommBrowserMarketClient | null = null
        let logisticsClient: MmoommBrowserLogisticsClient | null = null
        let pilotSkillsClient: MmoommBrowserPilotSkillsClient | null = null
        let shipIntegrityClient: MmoommBrowserShipIntegrityClient | null = null
        let structurePlacementClient: MmoommBrowserStructurePlacementClient | null = null
        let activityClient: MmoommBrowserActivityClient | null = null
        try {
            ringoClient = createMmoommBrowserRingoClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                locale: locale.toLowerCase().startsWith('ru') ? 'ru' : 'en'
            })
        } catch {
            ringoClient = null
        }
        try {
            explorationClient = createMmoommBrowserExplorationClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            explorationClient = null
        }
        try {
            navigationClient = createMmoommBrowserNavigationClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            navigationClient = null
        }
        try {
            shipOperationsClient = createMmoommBrowserShipOperationsClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            shipOperationsClient = null
        }
        try {
            remoteFactoryClient = createMmoommBrowserRemoteFactoryClient({
                data: capabilities.data,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            remoteFactoryClient = null
        }
        try {
            missionClient = createMmoommBrowserMissionClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            missionClient = null
        }
        try {
            onboardingClient = createMmoommBrowserOnboardingClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            onboardingClient = null
        }
        try {
            organizationClient = createMmoommBrowserOrganizationClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            organizationClient = null
        }
        try {
            marketClient = createMmoommBrowserMarketClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId,
                actorUserId: user?.id ?? null
            })
        } catch {
            marketClient = null
        }
        try {
            logisticsClient = createMmoommBrowserLogisticsClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            logisticsClient = null
        }
        try {
            pilotSkillsClient = createMmoommBrowserPilotSkillsClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            pilotSkillsClient = null
        }
        try {
            structurePlacementClient = createMmoommBrowserStructurePlacementClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            structurePlacementClient = null
        }
        try {
            shipIntegrityClient = createMmoommBrowserShipIntegrityClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            shipIntegrityClient = null
        }
        try {
            activityClient = createMmoommBrowserActivityClient({
                applicationId,
                workspaceId: currentWorkspaceId,
                widgetId: runtimeManifest.widgetId
            })
        } catch {
            activityClient = null
        }
        try {
            handle = browserUiModule.createMmoommBrowserUi({
                container: mountPoint,
                controller: activeController,
                locale: locale.toLowerCase().startsWith('ru') ? 'ru' : 'en',
                ...(ringoClient ? { ringoClient } : {}),
                ...(explorationClient ? { explorationClient } : {}),
                ...(navigationClient ? { navigationClient } : {}),
                ...(shipOperationsClient ? { shipOperationsClient } : {}),
                ...(remoteFactoryClient ? { remoteFactoryClient } : {}),
                ...(missionClient ? { missionClient } : {}),
                ...(onboardingClient ? { onboardingClient } : {}),
                ...(onboardingClient
                    ? {
                          onSettingsApplied: (settings: {
                              locale: 'en' | 'ru'
                              theme: 'system' | 'light' | 'dark'
                              cameraSensitivity: number
                          }) => {
                              cameraSensitivityRef.current = settings.cameraSensitivity
                              onApplySettingsRef.current({ locale: settings.locale, theme: settings.theme })
                          }
                      }
                    : {}),
                ...(organizationClient ? { organizationClient } : {}),
                ...(marketClient ? { marketClient } : {}),
                ...(logisticsClient ? { logisticsClient } : {}),
                ...(pilotSkillsClient ? { pilotSkillsClient } : {}),
                ...(shipIntegrityClient ? { shipIntegrityClient } : {}),
                ...(structurePlacementClient ? { structurePlacementClient } : {}),
                ...(activityClient ? { activityClient } : {})
            })
        } catch {
            ringoClient?.dispose()
            explorationClient?.dispose()
            navigationClient?.dispose()
            shipOperationsClient?.dispose()
            remoteFactoryClient?.dispose()
            missionClient?.dispose()
            onboardingClient?.dispose()
            organizationClient?.dispose()
            marketClient?.dispose()
            logisticsClient?.dispose()
            pilotSkillsClient?.dispose()
            shipIntegrityClient?.dispose()
            structurePlacementClient?.dispose()
            activityClient?.dispose()
            setRuntimeError(
                translationRef.current('playcanvasApplication.interfaceUnavailable', {
                    defaultValue: 'The trusted MMOOMM interface could not be started.'
                })
            )
        }

        return () => {
            try {
                handle?.dispose()
            } finally {
                ringoClient?.dispose()
                explorationClient?.dispose()
                navigationClient?.dispose()
                shipOperationsClient?.dispose()
                remoteFactoryClient?.dispose()
                missionClient?.dispose()
                onboardingClient?.dispose()
                organizationClient?.dispose()
                marketClient?.dispose()
                logisticsClient?.dispose()
                pilotSkillsClient?.dispose()
                shipIntegrityClient?.dispose()
                structurePlacementClient?.dispose()
                activityClient?.dispose()
                mountPoint.remove()
            }
        }
    }, [
        applicationId,
        browserUiQuery.data,
        capabilities.data,
        controller,
        currentWorkspaceId,
        locale,
        runtimeManifest.widgetId,
        slotsReady,
        user?.id
    ])

    useEffect(() => {
        const slots = slotsRef.current
        const selectedManifest = manifest
        const productAdapter = productAdapterQuery.data
        const sceneProjection = projection
        if (
            !slotsReady ||
            !slots ||
            !selectedManifest ||
            !productAdapter ||
            !sceneProjection ||
            !sceneProjection.sceneAvailable ||
            (requiresMmoommUi && !browserUiQuery.data)
        ) {
            setController(null)
            if (requiresMmoommUi && !selectedManifest?.browserUi && !manifestQuery.isLoading) {
                setRuntimeError(
                    translationRef.current('playcanvasApplication.interfaceUnavailable', {
                        defaultValue: 'The trusted MMOOMM interface could not be loaded.'
                    })
                )
            }
            return undefined
        }

        if (!isWebGL2Available()) {
            setRuntimeError(
                translationRef.current('playcanvasApplication.webglUnavailable', {
                    defaultValue: '3D rendering is unavailable in this browser.'
                })
            )
            return undefined
        }

        let disposed = false
        let host: ReturnType<typeof createPlayCanvasHostRuntime> | null = null
        const sceneObjects = [...sceneProjection.sceneObjects]
        const controlledObjectId =
            sceneProjection.controlledObjectId && sceneObjects.some((object) => object.id === sceneProjection.controlledObjectId)
                ? sceneProjection.controlledObjectId
                : sceneObjects[0]?.id ?? ''

        const adapterOptions: PlayCanvasBrowserAdapterOptions = {
            applicationId,
            apiBaseUrl: '/api/v1',
            canControlScene: runtimeCanControlScene,
            currentWorkspaceId,
            moduleCodename: null,
            runtimeAccessMode: 'member',
            widgetId: runtimeManifest.widgetId,
            sceneObjects,
            controlledObjectId,
            ...(sceneProjection.targetObjectId ? { targetObjectId: sceneProjection.targetObjectId } : {}),
            ...(sceneProjection.sceneConfig ? { sceneConfig: sceneProjection.sceneConfig } : {}),
            productConfiguration: sceneProjection.productConfiguration,
            attachManifestScripts: sceneProjection.attachManifestScripts,
            realtimeEnabled: sceneProjection.realtimeEnabled,
            requiresRuntimeModule: sceneProjection.requiresRuntimeModule ?? false,
            widgetCapabilities: capabilities
        }

        try {
            host = createPlayCanvasHostRuntime({
                canvas: slots.canvas,
                container: slots.viewport as HTMLDivElement,
                applicationId: resolvePlayCanvasCanvasApplicationId('playcanvas-application'),
                webgl2Available: true,
                adapter: productAdapter.createHostAdapter(adapterOptions),
                scripts: sceneProjection.attachManifestScripts ? selectedManifest.scripts : [],
                diagnostics: { runtimeModuleExecuted: 'not_required', runtimeModuleCodename: null },
                onReady: () => {
                    if (!disposed) {
                        setRuntimeError(null)
                    }
                },
                onWidgetController: (nextController) => {
                    if (disposed) return
                    controllerRef.current = nextController
                    setController(nextController)
                },
                onScriptsLoaded: (status) => {
                    if (!disposed) slots.canvas.dataset.scriptsLoaded = status
                },
                onError: (error, phase) => {
                    if (disposed) return
                    const message =
                        phase === 'script' && error instanceof ManifestScriptAssetError
                            ? translationRef.current('playcanvasApplication.scriptLoadFailed', {
                                  defaultValue: 'A published scene script could not be loaded.'
                              })
                            : phase === 'contextLost' || phase === 'webglUnavailable'
                            ? translationRef.current('playcanvasApplication.webglUnavailable', {
                                  defaultValue: '3D rendering is unavailable in this browser.'
                              })
                            : translationRef.current('playcanvasApplication.loadFailed', {
                                  defaultValue: 'The 3D application could not be loaded.'
                              })
                    setRuntimeError(message)
                    if (phase === 'contextLost' || phase === 'webglUnavailable') setController(null)
                }
            })
            void host.start()
        } catch {
            setRuntimeError(
                translationRef.current('playcanvasApplication.loadFailed', { defaultValue: 'The 3D application could not be loaded.' })
            )
            return undefined
        }

        const detachInteractions = attachCanvasInteractions(
            slots.canvas,
            () => controllerRef.current,
            () => cameraSensitivityRef.current
        )
        return () => {
            disposed = true
            detachInteractions()
            controllerRef.current = null
            setController(null)
            host?.destroy()
        }
    }, [
        applicationId,
        browserUiQuery.data,
        runtimeCanControlScene,
        capabilities,
        currentWorkspaceId,
        manifest,
        manifestQuery.isLoading,
        productAdapterQuery.data,
        projection,
        requiresMmoommUi,
        runtimeManifest.widgetId,
        slotsReady
    ])

    useEffect(() => {
        if (manifestQuery.isError || productAdapterQuery.isError) {
            setRuntimeError(t('playcanvasApplication.runtimeUnavailable', { defaultValue: 'The trusted 3D runtime is unavailable.' }))
        }
    }, [manifestQuery.isError, productAdapterQuery.isError, t])

    useEffect(() => {
        if (browserUiQuery.isError) {
            setRuntimeError(
                t('playcanvasApplication.interfaceUnavailable', { defaultValue: 'The trusted MMOOMM interface could not be loaded.' })
            )
        }
    }, [browserUiQuery.isError, t])

    useEffect(() => {
        if (manifestQuery.isSuccess && !manifest) {
            setRuntimeError(
                t('playcanvasApplication.manifestUnavailable', { defaultValue: 'The selected published 3D scene is unavailable.' })
            )
        }
    }, [manifest, manifestQuery.isSuccess, t])

    useEffect(() => {
        if (manifestQuery.isSuccess && manifest && !manifest.browserAdapter) {
            setRuntimeError(t('playcanvasApplication.runtimeUnavailable', { defaultValue: 'The trusted 3D runtime is unavailable.' }))
        }
    }, [manifest, manifestQuery.isSuccess, t])

    useEffect(() => {
        const slots = slotsRef.current
        if (!slots) return
        slots.canvas.setAttribute('aria-label', labels.canvas)
    }, [labels.canvas, slotsReady])

    useEffect(() => {
        if (!controller) return
        controllerRef.current = controller
    }, [controller])

    const runtimeErrorToast = runtimeError ? (
        <div className='playcanvasApplicationRuntime__toast' role='alert' data-playcanvas-runtime-error>
            <span>{runtimeError}</span>
            <button
                type='button'
                aria-label={t('playcanvasApplication.dismissRuntimeMessage')}
                title={t('playcanvasApplication.dismissRuntimeMessage')}
                onClick={() => setRuntimeError(null)}
            >
                <span aria-hidden='true'>×</span>
            </button>
        </div>
    ) : null

    return (
        <>
            <PlayCanvasApplicationSurface labels={labels} onMount={onMount} />
            {runtimeErrorToast && slotsReady && slotsRef.current
                ? createPortal(runtimeErrorToast, slotsRef.current.root)
                : runtimeErrorToast}
        </>
    )
}
