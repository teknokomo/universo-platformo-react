import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Client } from '@universo-react/colyseus-client'
import { loadPlayCanvasBrowserProductAdapter } from '@universo-react/playcanvas-host'
import type {
    PlayCanvasBrowserProductAdapter,
    PlayCanvasBrowserRuntimeProjection,
    PlayCanvasWidgetController,
    PlayCanvasWidgetHostCapabilities,
    PlayCanvasWidgetViewModel
} from '@universo-react/playcanvas-host'
import { generateUuidV7 } from '@universo-react/utils'
import { playcanvasCanvasWidgetConfigSchema, readLocalizedTextValue } from '@universo-react/types'
import { fetchRuntimePlayCanvasBrowserAdapter, fetchRuntimePlayCanvasManifests, requestPlayCanvasWidgetApi } from '../../api/api'
import { useDashboardDetails } from '../DashboardDetailsContext'
import { isFiniteVector3, type SceneObjectConfig } from './playcanvasCanvasWidgetRuntime'
import { executeClientModuleMethod } from '../runtime/browserModuleRuntime'
import { createClientModuleContext, isClientModuleMethodTarget, useRuntimeWidgetClientModule } from './runtimeWidgetHelpers'

interface RuntimeModuleMountModel {
    scene?: {
        objects?: SceneObjectConfig[]
        controlledObjectId?: string
        targetObjectId?: string
    }
}

export interface PlayCanvasCanvasWidgetModelOptions {
    widgetId?: string
    config?: Record<string, unknown>
}

const DEFAULT_SCENE_OBJECTS: SceneObjectConfig[] = [
    { id: 'controlled', position: { x: 0, y: 0, z: 0 }, scale: { x: 12, y: 4, z: 4 }, selectable: true },
    { id: 'target', position: { x: 72, y: 0, z: -48 }, scale: { x: 48, y: 16, z: 16 }, selectable: true }
]

const DEFAULT_WIDGET_VIEW_MODEL: PlayCanvasWidgetViewModel = {
    status: {
        id: 'unavailable',
        message: { key: 'playcanvasCanvas.realtime.unavailable', defaultValue: 'Unavailable' },
        tone: 'warning',
        testId: 'playcanvas-widget-status'
    },
    participants: { total: 0, remote: 0 },
    showViewOnly: false,
    actions: [],
    hud: { visible: false, items: [] },
    panels: [],
    dialogs: [],
    alerts: []
}

const subscribeToNoWidgetController = (): (() => void) => () => undefined
const getDefaultWidgetViewModel = (): PlayCanvasWidgetViewModel => DEFAULT_WIDGET_VIEW_MODEL

const normalizeSceneObject = (value: unknown): SceneObjectConfig | null => {
    if (!value || typeof value !== 'object') {
        return null
    }
    const candidate = value as Partial<SceneObjectConfig>
    if (typeof candidate.id !== 'string' || candidate.id.trim().length === 0) {
        return null
    }
    const position = candidate.position
    const scale = candidate.scale
    if (!position || !scale || !isFiniteVector3(position) || !isFiniteVector3(scale)) {
        return null
    }
    return {
        id: candidate.id.trim().slice(0, 128),
        role: candidate.role === 'camera' ? 'camera' : 'mesh',
        position: { x: position.x, y: position.y, z: position.z },
        scale: { x: scale.x, y: scale.y, z: scale.z },
        selectable: candidate.selectable === true
    }
}

const normalizeRuntimeModuleMountModel = (value: unknown): RuntimeModuleMountModel => {
    if (!value || typeof value !== 'object') {
        return {}
    }
    const scene = (value as { scene?: unknown }).scene
    if (!scene || typeof scene !== 'object') {
        return {}
    }
    const sceneRecord = scene as { objects?: unknown; controlledObjectId?: unknown; targetObjectId?: unknown }
    const objects = Array.isArray(sceneRecord.objects)
        ? sceneRecord.objects
              .map(normalizeSceneObject)
              .filter((object): object is SceneObjectConfig => Boolean(object))
              .slice(0, 64)
        : undefined
    return {
        scene: {
            objects: objects?.length ? objects : undefined,
            controlledObjectId:
                typeof sceneRecord.controlledObjectId === 'string' ? sceneRecord.controlledObjectId.slice(0, 128) : undefined,
            targetObjectId: typeof sceneRecord.targetObjectId === 'string' ? sceneRecord.targetObjectId.slice(0, 128) : undefined
        }
    }
}

const toRuntimeProjection = (
    value: unknown,
    source: 'manifest' | 'module',
    productAdapter?: PlayCanvasBrowserProductAdapter
): PlayCanvasBrowserRuntimeProjection => {
    const runtimeValue = source === 'manifest' && value && typeof value === 'object' ? (value as { metadata?: unknown }).metadata : value
    if (productAdapter) return productAdapter.projectRuntimeConfiguration({ source, value: runtimeValue })
    const normalized = normalizeRuntimeModuleMountModel(runtimeValue)
    const sceneObjects = normalized.scene?.objects ?? []
    return {
        sceneObjects,
        controlledObjectId:
            normalized.scene?.controlledObjectId && sceneObjects.some((object) => object.id === normalized.scene?.controlledObjectId)
                ? normalized.scene.controlledObjectId
                : sceneObjects[0]?.id ?? 'controlled',
        ...(normalized.scene?.targetObjectId ? { targetObjectId: normalized.scene.targetObjectId } : {}),
        sceneAvailable: sceneObjects.length > 0,
        productConfiguration: null,
        attachManifestScripts: true,
        realtimeEnabled: false
    }
}

const resolveRuntimeAccessMode = (configuredMode: 'member' | 'public' | undefined): 'member' | 'public' => {
    if (configuredMode) {
        return configuredMode
    }
    if (typeof window !== 'undefined' && /^\/public\/a\//.test(window.location.pathname)) {
        return 'public'
    }
    return 'member'
}

export function usePlayCanvasCanvasWidgetModel({ widgetId, config }: PlayCanvasCanvasWidgetModelOptions) {
    const { t, i18n } = useTranslation('apps')
    const details = useDashboardDetails()
    const queryClient = useQueryClient()
    const [widgetController, setWidgetController] = useState<PlayCanvasWidgetController | null>(null)
    const viewModel = useSyncExternalStore(
        widgetController?.subscribe ?? subscribeToNoWidgetController,
        widgetController?.getSnapshot ?? getDefaultWidgetViewModel,
        getDefaultWidgetViewModel
    )
    const loadFailedMessageRef = useRef(t('playcanvasCanvas.loadFailed', 'The 3D scene could not be loaded.'))
    loadFailedMessageRef.current = t('playcanvasCanvas.loadFailed', 'The 3D scene could not be loaded.')
    const scriptLoadFailedMessageRef = useRef(t('playcanvasCanvas.scriptLoadFailed', 'Published script assets failed to load'))
    scriptLoadFailedMessageRef.current = t('playcanvasCanvas.scriptLoadFailed', 'Published script assets failed to load')
    const webglUnavailableMessageRef = useRef(
        t('playcanvasCanvas.webglUnavailable', '3D rendering is not available on this device or browser.')
    )
    webglUnavailableMessageRef.current = t('playcanvasCanvas.webglUnavailable', '3D rendering is not available on this device or browser.')

    const parsed = useMemo(() => playcanvasCanvasWidgetConfigSchema.safeParse(config ?? {}), [config])
    const widgetConfig = parsed.success ? parsed.data : undefined
    const queryKeyPrefix = Array.isArray(details?.runtimeQueryKeyPrefix) ? details.runtimeQueryKeyPrefix.join(':') : 'runtime'
    const applicationId = details?.applicationId
    const objectCollectionId = details?.objectCollectionId
    const currentWorkspaceId = details?.currentWorkspaceId ?? null
    const runtimeAccessMode = resolveRuntimeAccessMode(details?.runtimeAccessMode)
    const moduleCodename =
        runtimeAccessMode === 'member' && typeof widgetConfig?.moduleCodename === 'string' ? widgetConfig.moduleCodename : null
    const mountMethodName = widgetConfig?.mountMethodName?.trim() || 'mount'
    const canControlScene = runtimeAccessMode === 'member' && details?.permissions?.editContent === true
    const apiBaseUrl = details?.apiBaseUrl ?? '/api/v1'
    const widgetCapabilities = useMemo<PlayCanvasWidgetHostCapabilities>(() => {
        const data =
            runtimeAccessMode === 'member' && applicationId
                ? {
                      request: (
                          request: Parameters<NonNullable<PlayCanvasWidgetHostCapabilities['data']>['request']>[0],
                          signal?: AbortSignal
                      ) => requestPlayCanvasWidgetApi(apiBaseUrl, applicationId, request, signal),
                      invalidateQueryFamily: async (
                          key: Parameters<NonNullable<PlayCanvasWidgetHostCapabilities['data']>['invalidateQueryFamily']>[0]
                      ) => {
                          await queryClient.invalidateQueries({
                              queryKey: [...(details?.runtimeQueryKeyPrefix ?? [queryKeyPrefix]), ...key]
                          })
                      }
                  }
                : undefined
        return { createUuidV7: generateUuidV7, ...(data ? { data } : {}) }
    }, [apiBaseUrl, applicationId, details?.runtimeQueryKeyPrefix, queryClient, queryKeyPrefix, runtimeAccessMode])

    const runtimeClientModule = useRuntimeWidgetClientModule({
        queryKeyPrefix,
        apiBaseUrl,
        // Public placements must never discover or execute application modules through member endpoints.
        applicationId: runtimeAccessMode === 'member' ? applicationId : undefined,
        objectCollectionId,
        moduleCodename,
        attachedToKind: widgetConfig?.attachedToKind ?? 'metahub'
    })

    const selectedModule = runtimeClientModule.selectedModule
    const clientBundle = runtimeClientModule.clientBundle
    const runtimeModuleHasMountMethod = selectedModule
        ? selectedModule.manifest.methods.some(
              (method) => method.name === mountMethodName && isClientModuleMethodTarget(method.target) && !method.eventName
          )
        : !moduleCodename
    const runtimeModuleMountQuery = useQuery({
        queryKey: [queryKeyPrefix, 'playcanvas-module-mount', applicationId, selectedModule?.id, mountMethodName, i18n.language],
        enabled: Boolean(applicationId && selectedModule && clientBundle && runtimeModuleHasMountMethod),
        queryFn: async () => {
            if (!applicationId || !selectedModule || !clientBundle) {
                return null
            }
            return await executeClientModuleMethod({
                bundle: clientBundle,
                methodName: mountMethodName,
                args: [{ locale: i18n.language, scene: widgetConfig?.scene ?? null }],
                context: createClientModuleContext({ apiBaseUrl, applicationId, module: selectedModule })
            })
        }
    })
    const runtimeManifestBinding = widgetConfig?.runtimeManifest
    const runtimeManifestQuery = useQuery({
        queryKey: [
            queryKeyPrefix,
            'playcanvas-runtime-manifests',
            apiBaseUrl,
            runtimeAccessMode,
            applicationId,
            runtimeManifestBinding?.projectId,
            runtimeManifestBinding?.sceneId ?? null,
            runtimeManifestBinding?.checksum
        ],
        enabled: Boolean(applicationId && runtimeManifestBinding),
        queryFn: async () => {
            if (!applicationId) {
                return null
            }
            const response = await fetchRuntimePlayCanvasManifests({ apiBaseUrl, applicationId, runtimeAccessMode })
            return (
                response.manifests.find(
                    (manifest) =>
                        manifest.projectId === runtimeManifestBinding?.projectId &&
                        (manifest.sceneId ?? null) === (runtimeManifestBinding.sceneId ?? null) &&
                        manifest.checksum === runtimeManifestBinding.checksum
                ) ?? null
            )
        }
    })
    const browserAdapterDescriptor = runtimeManifestQuery.data?.browserAdapter
    const productAdapterQueryKey = useMemo(
        () =>
            [
                queryKeyPrefix,
                'playcanvas-product-browser-adapter',
                apiBaseUrl,
                runtimeAccessMode,
                applicationId,
                runtimeManifestBinding?.projectId,
                runtimeManifestBinding?.sceneId ?? null,
                runtimeManifestBinding?.checksum,
                browserAdapterDescriptor?.productId,
                browserAdapterDescriptor?.productVersion,
                browserAdapterDescriptor?.protocolVersion,
                browserAdapterDescriptor?.schemaFingerprint,
                browserAdapterDescriptor?.adapterAbiVersion,
                browserAdapterDescriptor?.artifactHash
            ] as const,
        [
            apiBaseUrl,
            applicationId,
            browserAdapterDescriptor?.adapterAbiVersion,
            browserAdapterDescriptor?.artifactHash,
            browserAdapterDescriptor?.productId,
            browserAdapterDescriptor?.productVersion,
            browserAdapterDescriptor?.protocolVersion,
            browserAdapterDescriptor?.schemaFingerprint,
            queryKeyPrefix,
            runtimeAccessMode,
            runtimeManifestBinding?.checksum,
            runtimeManifestBinding?.projectId,
            runtimeManifestBinding?.sceneId
        ]
    )
    const productAdapterQuery = useQuery({
        queryKey: productAdapterQueryKey,
        enabled: Boolean(applicationId && browserAdapterDescriptor && !runtimeManifestQuery.isFetching && !runtimeManifestQuery.isError),
        queryFn: async ({ signal }) => {
            if (!applicationId || !browserAdapterDescriptor) {
                throw new Error('The published 3D product adapter is unavailable.')
            }
            const bytes = await fetchRuntimePlayCanvasBrowserAdapter({
                apiBaseUrl,
                applicationId,
                descriptor: browserAdapterDescriptor,
                runtimeAccessMode,
                signal
            })
            signal.throwIfAborted()
            return loadPlayCanvasBrowserProductAdapter({
                descriptor: browserAdapterDescriptor,
                bytes,
                capabilities: { Client }
            })
        }
    })
    useEffect(() => {
        if (!applicationId || !runtimeManifestQuery.isFetching) return
        void queryClient.cancelQueries({ queryKey: productAdapterQueryKey, exact: true })
    }, [applicationId, productAdapterQueryKey, queryClient, runtimeManifestQuery.isFetching])
    const runtimeModuleProjection = useMemo(
        () => toRuntimeProjection(runtimeModuleMountQuery.data, 'module', productAdapterQuery.data),
        [productAdapterQuery.data, runtimeModuleMountQuery.data]
    )
    const publishedManifestProjection = useMemo(
        () => toRuntimeProjection(runtimeManifestQuery.data, 'manifest', productAdapterQuery.data),
        [productAdapterQuery.data, runtimeManifestQuery.data]
    )
    const publishedManifestScripts = useMemo(() => runtimeManifestQuery.data?.scripts ?? [], [runtimeManifestQuery.data])
    const runtimeManifestFailClosed = runtimeManifestBinding?.failClosed !== false
    const manifestBindingHasData = Boolean(runtimeManifestQuery.data)
    const runtimeProjection = runtimeManifestBinding && manifestBindingHasData ? publishedManifestProjection : runtimeModuleProjection
    const genericTitle = t('playcanvasCanvas.title', '3D scene')
    const configuredTitle = readLocalizedTextValue(widgetConfig?.title, details?.locale ?? 'en')
    const dashboardTitle = readLocalizedTextValue(details?.title, details?.locale ?? 'en')
    const normalizeTitle = (value: string | undefined): string => (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
    const title =
        normalizeTitle(configuredTitle) && normalizeTitle(configuredTitle) === normalizeTitle(dashboardTitle)
            ? genericTitle
            : configuredTitle ?? genericTitle
    const sceneObjects = useMemo<SceneObjectConfig[]>(() => {
        if (runtimeManifestBinding && !manifestBindingHasData && runtimeManifestFailClosed) return []
        if (runtimeManifestBinding && manifestBindingHasData && publishedManifestProjection.sceneAvailable) {
            return [...publishedManifestProjection.sceneObjects]
        }
        if (runtimeManifestBinding && runtimeManifestFailClosed) return []
        if (runtimeModuleProjection.sceneAvailable) return [...runtimeModuleProjection.sceneObjects]
        if (widgetConfig?.scene?.objects?.length) return widgetConfig.scene.objects as SceneObjectConfig[]
        return DEFAULT_SCENE_OBJECTS
    }, [
        runtimeManifestBinding,
        manifestBindingHasData,
        runtimeManifestFailClosed,
        publishedManifestProjection,
        runtimeModuleProjection,
        widgetConfig?.scene?.objects
    ])
    const configuredControlledObjectId = runtimeProjection.controlledObjectId ?? widgetConfig?.scene?.controlledObjectId
    const controlledObjectId =
        configuredControlledObjectId && sceneObjects.some((item) => item.id === configuredControlledObjectId)
            ? configuredControlledObjectId
            : sceneObjects[0]?.id ?? 'controlled'
    const configuredTargetObjectId = runtimeProjection.targetObjectId ?? widgetConfig?.scene?.targetObjectId
    const targetObjectId =
        configuredTargetObjectId && sceneObjects.some((item) => item.id === configuredTargetObjectId && item.id !== controlledObjectId)
            ? configuredTargetObjectId
            : sceneObjects.find((item) => item.id !== controlledObjectId)?.id
    const productAdapterRequired = Boolean(runtimeManifestBinding && browserAdapterDescriptor)
    const productAdapterMissing = Boolean(
        runtimeManifestBinding && manifestBindingHasData && !browserAdapterDescriptor && !publishedManifestProjection.sceneAvailable
    )
    const productAdapterLoading = Boolean(
        productAdapterRequired && browserAdapterDescriptor && (runtimeManifestQuery.isFetching || productAdapterQuery.isLoading)
    )
    const productAdapterError = Boolean(
        productAdapterRequired && browserAdapterDescriptor && !runtimeManifestQuery.isFetching && productAdapterQuery.isError
    )
    const manifestBindingLoading = Boolean(runtimeManifestBinding && (runtimeManifestQuery.isFetching || productAdapterLoading))
    const manifestBindingError = Boolean(runtimeManifestBinding && (runtimeManifestQuery.isError || productAdapterError))
    const manifestBindingMissing = Boolean(
        runtimeManifestBinding && !manifestBindingLoading && !manifestBindingError && (!manifestBindingHasData || productAdapterMissing)
    )
    const manifestBindingSceneMissing = Boolean(
        runtimeManifestBinding && manifestBindingHasData && !publishedManifestProjection.sceneAvailable && !productAdapterMissing
    )
    const manifestBindingReady =
        !runtimeManifestBinding ||
        (!runtimeManifestFailClosed && !productAdapterRequired) ||
        (!manifestBindingLoading && !manifestBindingError && !manifestBindingMissing && !manifestBindingSceneMissing)
    const minHeight = widgetConfig?.minHeight ?? 560
    const heightMode = widgetConfig?.heightMode ?? 'fitViewport'
    const runtimeModuleDiscoveryPending = Boolean(applicationId && runtimeClientModule.modulesQuery.isLoading)
    const configuredRequiresRuntimeModule = Boolean(applicationId && (moduleCodename || selectedModule || runtimeModuleDiscoveryPending))
    const requiresRuntimeModule = runtimeProjection.requiresRuntimeModule ?? configuredRequiresRuntimeModule
    const runtimeModuleLoading =
        requiresRuntimeModule &&
        (runtimeClientModule.modulesQuery.isLoading ||
            runtimeClientModule.clientBundleQuery.isLoading ||
            (runtimeModuleHasMountMethod && runtimeModuleMountQuery.isLoading))
    const runtimeModuleError =
        requiresRuntimeModule &&
        ((runtimeClientModule.modulesQuery.isError && !runtimeClientModule.modulesQuery.data) ||
            (runtimeClientModule.clientBundleQuery.isError && !runtimeClientModule.clientBundleQuery.data) ||
            (runtimeModuleMountQuery.isError && !runtimeModuleMountQuery.data))
    const runtimeModuleMissing =
        requiresRuntimeModule &&
        !runtimeModuleLoading &&
        !runtimeModuleError &&
        (!selectedModule || !clientBundle || !runtimeModuleHasMountMethod)
    const runtimeModuleReady =
        !requiresRuntimeModule ||
        (!runtimeModuleLoading &&
            !runtimeModuleError &&
            !runtimeModuleMissing &&
            (runtimeModuleMountQuery.isSuccess || runtimeModuleMountQuery.data !== undefined))
    const sceneIdentity = [
        applicationId ?? '',
        apiBaseUrl,
        runtimeAccessMode,
        widgetId,
        moduleCodename ?? '',
        runtimeManifestBinding?.projectId ?? '',
        runtimeManifestBinding?.sceneId ?? '',
        runtimeManifestBinding?.checksum ?? '',
        browserAdapterDescriptor?.productId ?? '',
        browserAdapterDescriptor?.productVersion ?? '',
        browserAdapterDescriptor?.protocolVersion ?? '',
        browserAdapterDescriptor?.schemaFingerprint ?? '',
        browserAdapterDescriptor?.adapterAbiVersion ?? '',
        browserAdapterDescriptor?.artifactHash ?? ''
    ].join(':')
    const computedSceneReady = runtimeModuleReady && manifestBindingReady
    const readySceneIdentityRef = useRef<string | null>(null)
    if (computedSceneReady) {
        readySceneIdentityRef.current = sceneIdentity
    }
    // Keep a live scene mounted during transient refetch/reconnect readiness changes;
    // a different identity still requires a fresh scene-ready computation.
    const sceneReady = !runtimeManifestQuery.isError && (computedSceneReady || readySceneIdentityRef.current === sceneIdentity)

    return {
        parsed,
        widgetConfig,
        details,
        queryKeyPrefix,
        applicationId,
        objectCollectionId,
        currentWorkspaceId,
        runtimeAccessMode,
        canControlScene,
        apiBaseUrl,
        moduleCodename,
        selectedModuleCodename: selectedModule?.codename,
        productAdapter: productAdapterQuery.data,
        widgetController,
        setWidgetController,
        viewModel,
        runtimeProjection,
        widgetCapabilities,
        publishedManifestScripts,
        attachManifestScripts: runtimeProjection.attachManifestScripts,
        realtimeEnabled: runtimeProjection.realtimeEnabled,
        sceneConfig:
            runtimeProjection.sceneConfig ??
            (widgetConfig?.scene
                ? { intentDistance: widgetConfig.scene.intentDistance, cruiseSpeed: widgetConfig.scene.cruiseSpeed }
                : undefined),
        title,
        sceneObjects,
        controlledObjectId,
        targetObjectId,
        runtimeModuleLoading,
        runtimeModuleError,
        runtimeModuleMissing,
        requiresRuntimeModule,
        manifestBindingLoading,
        manifestBindingError,
        manifestBindingMissing,
        manifestBindingSceneMissing,
        productAdapterRequired,
        productAdapterError,
        productAdapterMissing,
        minHeight,
        heightMode,
        sceneReady,
        loadFailedMessageRef,
        scriptLoadFailedMessageRef,
        webglUnavailableMessageRef
    }
}
