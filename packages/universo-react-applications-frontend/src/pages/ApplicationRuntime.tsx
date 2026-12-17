import { lazy, Suspense, useEffect, type ComponentProps } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Alert from '@mui/material/Alert'
import { useQuery } from '@tanstack/react-query'
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@universo-react/auth-frontend'
import {
    AppMainLayout,
    DashboardWidgetSelectionProvider,
    getRuntimeLayoutErrorCode,
    MarketingRuntimeContent,
    RuntimeWorkspacesPage
} from '@universo-react/apps-template-mui'
import { readLocalizedTextValue, type ThemeAppearance } from '@universo-react/types'
import { getApplication, getApplicationEffectiveLayout } from '../api/applications'
import { applicationsQueryKeys } from '../api/queryKeys'
import { buildCanonicalApplicationRuntimePath, isPublicApplicationUnavailableError } from '../api/publicApplicationRuntime'
import type { ApplicationRuntimeTargetKind, ApplicationRuntimeThemeVariant } from '../types'
import { DashboardApplicationRuntime } from './application-runtime/DashboardApplicationRuntime'
import { normalizeRuntimeLocale, UUID_PATH_SEGMENT_REGEX } from './application-runtime/runtimeLayout'
import { usePublicApplicationRuntimeQuery } from './application-runtime/usePublicApplicationRuntimeQuery'
import { PublicDashboardApplicationRuntime } from './application-runtime/PublicDashboardApplicationRuntime'
import { PublicMessengerApplicationRuntime } from './application-runtime/PublicMessengerApplicationRuntime'
import type { PlayCanvasApplicationHostProps } from './application-runtime/PlayCanvasApplicationHost'

const PlayCanvasApplicationHost = lazy(() =>
    import('./application-runtime/PlayCanvasApplicationHost').then(({ PlayCanvasApplicationHost: component }) => ({
        default: component
    }))
)

const RingoApplicationRuntime = lazy(() =>
    import('./application-runtime/RingoApplicationRuntime').then(({ RingoApplicationRuntime: component }) => ({
        default: component
    }))
)

type MarketingRuntimeContentProps = ComponentProps<typeof MarketingRuntimeContent>

const assertNeverTemplate = (templateKey: never): void => {
    void templateKey
}

const publicRuntimeRemainingPath = (pathname: string, applicationRef: string, wildcardPath?: string): string => {
    const encodedPrefix = `/a/${encodeURIComponent(applicationRef)}`
    const plainPrefix = `/a/${applicationRef}`
    const prefix = pathname.startsWith(encodedPrefix) ? encodedPrefix : pathname.startsWith(plainPrefix) ? plainPrefix : null
    if (prefix) return pathname.slice(prefix.length).replace(/^\/+|\/+$/g, '')
    return (wildcardPath ?? '').replace(/^\/+|\/+$/g, '')
}

export const PublicApplicationRuntime = () => {
    const routeParams = useParams<{ applicationRef?: string; applicationId?: string; '*': string }>()
    const applicationRef = routeParams.applicationRef ?? routeParams.applicationId ?? ''
    const location = useLocation()
    const navigate = useNavigate()
    const { t } = useTranslation('applications')
    // The route entry performs the first anonymous bootstrap fetch; this page
    // reuses that shared result instead of re-requesting the same payload.
    const { requestedLocale, requestedTarget, publicRuntimeQuery } = usePublicApplicationRuntimeQuery(applicationRef, {
        refetchOnMount: false
    })
    const remainingPath = publicRuntimeRemainingPath(location.pathname, applicationRef, routeParams['*'])

    if (!applicationRef) {
        return (
            <Box component='main'>
                <Alert severity='error'>{t('app.errors.missingApplicationId', 'Application ID is missing in URL')}</Alert>
            </Box>
        )
    }

    if (publicRuntimeQuery.isLoading) {
        return (
            <Box component='main' sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 240 }}>
                <CircularProgress aria-label={t('app.runtime.loading', 'Loading application')} />
            </Box>
        )
    }

    if (publicRuntimeQuery.isError || !publicRuntimeQuery.data) {
        const unavailable = isPublicApplicationUnavailableError(publicRuntimeQuery.error)
        return (
            <Box component='main'>
                <Alert
                    severity='error'
                    action={
                        <Button color='inherit' size='small' onClick={() => void publicRuntimeQuery.refetch()}>
                            {t('common.retry', 'Retry')}
                        </Button>
                    }
                >
                    {t(unavailable ? 'app.errors.applicationUnavailable' : 'app.errors.loadFailed', 'Failed to load runtime data')}
                </Alert>
            </Box>
        )
    }

    const publicRuntime = publicRuntimeQuery.data
    const canonicalPath = buildCanonicalApplicationRuntimePath({
        applicationRef,
        canonicalAlias: publicRuntime.route.canonicalAlias,
        remainingPath,
        search: location.search,
        hash: location.hash
    })
    if (canonicalPath) return <Navigate to={canonicalPath} replace />

    switch (publicRuntime.templateKey) {
        case 'messenger-app':
            return (
                <PublicMessengerApplicationRuntime
                    applicationRef={applicationRef}
                    messengerApp={publicRuntime.messengerApp}
                    onNavigate={navigate}
                />
            )
        case 'dashboard':
            return (
                <PublicDashboardApplicationRuntime
                    applicationRef={applicationRef}
                    locale={requestedLocale}
                    target={requestedTarget}
                    dashboard={publicRuntime.dashboard}
                    onNavigate={navigate}
                />
            )
        case 'marketing-page': {
            const runtimePayload = {
                templateKey: publicRuntime.templateKey,
                marketingPage: publicRuntime.marketingPage
            } as const

            // The public bootstrap carries the renderer-safe header placements directly.
            const effectiveLayoutWidgets = publicRuntime.marketingPage
                .headerWidgets as unknown as MarketingRuntimeContentProps['effectiveLayoutWidgets']

            return (
                <MarketingRuntimeContent
                    applicationId={applicationRef}
                    locale={requestedLocale}
                    apiBaseUrl='/api/v1'
                    effectiveLayoutWidgets={effectiveLayoutWidgets}
                    effectiveLayoutConfig={{
                        templateKey: 'marketing-page',
                        zoneSettings: {
                            'marketing-header': {
                                position: publicRuntime.marketingPage.headerPosition
                            }
                        }
                    }}
                    loadingLabel={t('app.runtime.loading', 'Loading application')}
                    errorLabel={t('app.errors.loadFailed', 'Failed to load runtime data')}
                    retryLabel={t('common.retry', 'Retry')}
                    // The shared public contract types atomic header records more broadly.
                    // MarketingRuntimeContent revalidates injected data with its strict renderer schema.
                    runtimePayload={runtimePayload as MarketingRuntimeContentProps['runtimePayload']}
                    onAction={(action) => {
                        if (action.actionKind === 'internal') navigate(action.href)
                    }}
                />
            )
        }
        default:
            assertNeverTemplate(publicRuntime.templateKey)
            return (
                <Box component='main'>
                    <Alert severity='error'>{t('app.errors.unsupportedTemplate', 'This application template is not supported.')}</Alert>
                </Box>
            )
    }
}

export interface ApplicationRuntimeProps {
    /** Trusted application id resolved from a human-readable runtime reference. */
    applicationIdOverride?: string
}

const ApplicationRuntime = ({ applicationIdOverride }: ApplicationRuntimeProps = {}) => {
    const routeParams = useParams<{ applicationId: string; '*': string }>()
    const applicationId = applicationIdOverride ?? routeParams.applicationId
    const navigate = useNavigate()
    const { user } = useAuth()
    const [runtimeSearchParams] = useSearchParams()
    const { t, i18n } = useTranslation('applications')
    const requestedWorkspaceId = runtimeSearchParams.get('workspaceId')?.trim() || null
    const targetKindParam = runtimeSearchParams.get('targetKind')?.trim().toLowerCase() ?? null
    const requestedTargetKind: ApplicationRuntimeTargetKind | null =
        targetKindParam === 'page' ? 'page' : targetKindParam === 'object' ? 'object' : null
    const requestedEntityTypeId = runtimeSearchParams.get('entityTypeId')?.trim() || null
    const requestedEntityTypeCodename = runtimeSearchParams.get('entityTypeCodename')?.trim() || null
    const requestedLocale = normalizeRuntimeLocale(runtimeSearchParams.get('locale') || i18n.resolvedLanguage || i18n.language)
    const themeVariantParam = runtimeSearchParams.get('themeVariant')?.trim().toLowerCase()
    const requestedThemeVariant: ApplicationRuntimeThemeVariant | null =
        themeVariantParam === 'light' ? 'light' : themeVariantParam === 'dark' ? 'dark' : themeVariantParam === 'system' ? 'system' : null
    const requestedMarketingTarget = {
        targetKind: requestedTargetKind,
        entityTypeId: requestedEntityTypeId,
        entityTypeCodename: requestedEntityTypeCodename,
        recordKey: runtimeSearchParams.get('recordKey')?.trim() || null
    }
    const runtimeRouteSegments = (routeParams['*'] ?? '').split('/').filter(Boolean)
    const isWorkspacesRoute = runtimeRouteSegments[0] === 'workspaces'
    const routeWorkspaceId =
        isWorkspacesRoute && UUID_PATH_SEGMENT_REGEX.test(runtimeRouteSegments[1] ?? '') ? runtimeRouteSegments[1] : null
    const workspaceRouteSection =
        isWorkspacesRoute && runtimeRouteSegments[2] === 'access'
            ? 'access'
            : isWorkspacesRoute && runtimeRouteSegments[2] === 'settings'
            ? 'settings'
            : 'dashboard'
    const hasInvalidTargetKind = targetKindParam !== null && requestedTargetKind === null
    const hasBothEntitySelectors = Boolean(requestedEntityTypeId && requestedEntityTypeCodename)
    const hasEntitySelectorWithoutKind = Boolean(!requestedTargetKind && (requestedEntityTypeId || requestedEntityTypeCodename))
    const hasEntityTargetWithoutSelector = Boolean(requestedTargetKind && !requestedEntityTypeId && !requestedEntityTypeCodename)
    const hasInvalidRuntimeTarget =
        hasInvalidTargetKind || hasBothEntitySelectors || hasEntitySelectorWithoutKind || hasEntityTargetWithoutSelector
    const runtimeLayoutTarget = {
        targetKind: requestedTargetKind,
        entityTypeId: requestedTargetKind && !hasBothEntitySelectors ? requestedEntityTypeId : null,
        entityTypeCodename: requestedTargetKind && !hasBothEntitySelectors ? requestedEntityTypeCodename : null,
        workspaceId: requestedWorkspaceId,
        locale: requestedLocale,
        themeVariant: requestedThemeVariant
    }
    const hasMarketingTarget = Boolean(
        (requestedTargetKind && (requestedEntityTypeId || requestedEntityTypeCodename)) || requestedMarketingTarget.recordKey
    )
    const effectiveLayoutQuery = useQuery({
        queryKey: applicationsQueryKeys.runtimeEffectiveLayout(applicationId ?? '', runtimeLayoutTarget),
        queryFn: () => getApplicationEffectiveLayout(applicationId as string, runtimeLayoutTarget),
        enabled: Boolean(applicationId) && !hasInvalidRuntimeTarget,
        staleTime: 60_000
    })
    const applicationDetailsQuery = useQuery({
        queryKey: applicationsQueryKeys.detail(applicationId ?? ''),
        queryFn: async () => (await getApplication(applicationId as string)).data,
        enabled: Boolean(applicationId) && ['dashboard', 'playcanvas'].includes(effectiveLayoutQuery.data?.layout.templateKey ?? ''),
        staleTime: 5 * 60_000
    })
    const dashboardSiteName = readLocalizedTextValue(applicationDetailsQuery.data?.name, requestedLocale)?.trim()
    const runtimeLayoutErrorCode = getRuntimeLayoutErrorCode(effectiveLayoutQuery.error)
    const runtimeLoadErrorMessage = runtimeLayoutErrorCode
        ? t(`app.errors.layout.${runtimeLayoutErrorCode}`, { defaultValue: t('app.errors.loadFailed', 'Failed to load runtime data') })
        : t('app.errors.loadFailed', 'Failed to load runtime data')

    useEffect(() => {
        const activeLocale = normalizeRuntimeLocale(i18n.resolvedLanguage || i18n.language)
        if (activeLocale !== requestedLocale && typeof i18n.changeLanguage === 'function') {
            void i18n.changeLanguage(requestedLocale)
        }
    }, [i18n, requestedLocale])

    if (!applicationId) return <Alert severity='error'>{t('app.errors.missingApplicationId', 'Application ID is missing in URL')}</Alert>
    if (hasInvalidRuntimeTarget) {
        return <Alert severity='error'>{t('app.errors.invalidRuntimeTarget', 'The runtime target in this URL is invalid')}</Alert>
    }
    if (effectiveLayoutQuery.isLoading) {
        return (
            <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 240 }}>
                <CircularProgress aria-label={t('app.runtime.loading', 'Loading application')} />
            </Box>
        )
    }
    if (effectiveLayoutQuery.isError || !effectiveLayoutQuery.data)
        return (
            <Alert
                severity='error'
                action={
                    <Button color='inherit' size='small' onClick={() => void effectiveLayoutQuery.refetch()}>
                        {t('common.retry', 'Retry')}
                    </Button>
                }
            >
                {runtimeLoadErrorMessage}
            </Alert>
        )
    const effectiveLayout = effectiveLayoutQuery.data
    switch (effectiveLayout.layout.templateKey) {
        case 'playcanvas': {
            if (applicationDetailsQuery.isLoading) {
                return (
                    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 240 }}>
                        <CircularProgress aria-label={t('app.runtime.loading', 'Loading application')} />
                    </Box>
                )
            }
            if (applicationDetailsQuery.isError || !applicationDetailsQuery.data) {
                return (
                    <Alert
                        severity='error'
                        action={
                            <Button color='inherit' size='small' onClick={() => void applicationDetailsQuery.refetch()}>
                                {t('common.retry', 'Retry')}
                            </Button>
                        }
                    >
                        {t('app.errors.loadFailed', 'Failed to load runtime data')}
                    </Alert>
                )
            }

            const rendererConfig = effectiveLayout.layout.config as {
                appearance?: ThemeAppearance
                runtimeManifest?: PlayCanvasApplicationHostProps['runtimeManifest']
            }
            const runtimeManifest = rendererConfig.runtimeManifest
            if (!runtimeManifest || runtimeManifest.failClosed !== true) {
                return (
                    <Alert severity='error'>{t('app.errors.playCanvasManifestMissing', 'The published 3D scene is not configured.')}</Alert>
                )
            }

            return (
                <Suspense
                    fallback={
                        <Box
                            component='main'
                            role='status'
                            aria-live='polite'
                            sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100dvh', minHeight: 0 }}
                        >
                            <CircularProgress aria-label={t('app.runtime.loading', 'Loading application')} />
                        </Box>
                    }
                >
                    <PlayCanvasApplicationHost
                        applicationId={applicationId}
                        runtimeManifest={runtimeManifest}
                        locale={requestedLocale}
                        appearance={rendererConfig.appearance ?? null}
                        themeVariant={requestedThemeVariant}
                        currentWorkspaceId={effectiveLayout.target.workspaceId ?? null}
                        canControlScene={applicationDetailsQuery.data.permissions?.editContent === true}
                        onApplySettings={({ locale, theme }) => {
                            if (requestedLocale === locale && requestedThemeVariant === theme) return
                            const nextParams = new URLSearchParams(runtimeSearchParams)
                            nextParams.set('locale', locale)
                            nextParams.set('themeVariant', theme)
                            navigate({ search: `?${nextParams.toString()}` }, { replace: true })
                        }}
                        onReturn={() => navigate('/applications')}
                    />
                </Suspense>
            )
        }
        case 'marketing-page':
            if (isWorkspacesRoute) {
                return (
                    <AppMainLayout>
                        <RuntimeWorkspacesPage
                            applicationId={applicationId}
                            apiBaseUrl='/api/v1'
                            locale={requestedLocale}
                            routeWorkspaceId={routeWorkspaceId}
                            routeSection={workspaceRouteSection}
                            currentUserId={user?.id ?? null}
                            onNavigate={navigate}
                        />
                    </AppMainLayout>
                )
            }

            return (
                <MarketingRuntimeContent
                    applicationId={applicationId}
                    locale={requestedLocale}
                    apiBaseUrl='/api/v1'
                    workspaceId={requestedWorkspaceId}
                    themeVariant={requestedThemeVariant}
                    target={hasMarketingTarget ? requestedMarketingTarget : null}
                    layoutIdentity={
                        effectiveLayout.effectiveHash
                            ? {
                                  layoutVersion: effectiveLayout.layout.version ?? 1,
                                  layoutHash: effectiveLayout.effectiveHash
                              }
                            : undefined
                    }
                    effectiveLayoutWidgets={effectiveLayout.widgets}
                    effectiveLayoutConfig={effectiveLayout.layout}
                    onLayoutStale={() => void effectiveLayoutQuery.refetch()}
                    loadingLabel={t('app.runtime.loading', 'Loading application')}
                    errorLabel={runtimeLoadErrorMessage}
                    retryLabel={t('common.retry', 'Retry')}
                    onAction={(action) => {
                        if (action.actionKind === 'internal') navigate(action.href)
                    }}
                />
            )
        case 'messenger-app': {
            const messengerConfig = effectiveLayout.layout.config as { appearance?: ThemeAppearance }
            return (
                <Suspense
                    fallback={
                        <Box role='status' aria-live='polite' sx={{ display: 'flex', justifyContent: 'center', minHeight: 240, pt: 4 }}>
                            <CircularProgress aria-label={t('app.runtime.loading', 'Loading application')} />
                        </Box>
                    }
                >
                    <RingoApplicationRuntime
                        key={JSON.stringify([applicationId, effectiveLayout.target.workspaceId ?? null, requestedLocale])}
                        applicationId={applicationId}
                        workspaceId={effectiveLayout.target.workspaceId ?? null}
                        locale={requestedLocale === 'ru' ? 'ru' : 'en'}
                        appearance={messengerConfig.appearance ?? null}
                    />
                </Suspense>
            )
        }
        case 'dashboard':
            return (
                <DashboardWidgetSelectionProvider>
                    <DashboardApplicationRuntime
                        applicationIdOverride={applicationId}
                        effectiveLayout={effectiveLayout}
                        locale={requestedLocale}
                        footerMetadata={dashboardSiteName ? { siteName: dashboardSiteName } : undefined}
                        onRuntimeDataChanged={effectiveLayoutQuery.refetch}
                    />
                </DashboardWidgetSelectionProvider>
            )
        default:
            assertNeverTemplate(effectiveLayout.layout.templateKey)
            return <Alert severity='error'>{t('app.errors.unsupportedTemplate', 'This application template is not supported.')}</Alert>
    }
}

export default ApplicationRuntime
