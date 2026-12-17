import { z } from 'zod'
import {
    playCanvasBrowserAdapterDescriptorSchema,
    type PlayCanvasBrowserAdapterDescriptor
} from '@teknokomo/platformo-react-contracts/playcanvas/host'
import type { RecordsUnionDatasource, ReportFilter, RuntimeDatasourceFilter, RuntimeDatasourceSort } from '@universo-react/types'
import {
    objectRecordBehaviorSchema,
    objectCollectionRuntimeViewConfigSchema,
    effectiveLayoutResultSchema as canonicalEffectiveLayoutResultSchema,
    playCanvasRuntimeManifestSchema,
    runtimePageBlockSchema,
    reportDefinitionSchema,
    workflowActionSchema,
    readLocalizedTextValue,
    uuidV7Schema
} from '@universo-react/types'
import type { PlayCanvasWidgetApiRequest } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import { runtimePlacementGraphSchema, runtimePlacementSchema, runtimeWidgetDataSchema } from '../dashboard/runtime/widgetPlacementGraph'
import type { RuntimePlacement } from '../dashboard/runtime/widgetPlacementGraph'
import { isValidMessengerShortId } from '../messenger/launchHints'
import type { AuthenticatedRuntimePlacementScopes } from './runtimePlacementScopes'
import {
    buildPublicRuntimeApiUrl,
    buildRuntimeApiUrl,
    createRuntimeFetcher,
    extractErrorMessage,
    fetchWithCsrf,
    normalizeRuntimeLayoutTarget,
    parseRuntimeResponse,
    throwAppsApiError
} from './client'
import { authenticatedMarketingPageRuntimePayloadSchema } from '../marketing-page/runtimeDto'
import type { AuthenticatedMarketingPageRuntimePayload } from '../marketing-page/runtimeDto'
export { effectiveLayoutResultSchema } from '@universo-react/types'
export {
    buildAppsApiUrl,
    buildPublicRuntimeApiUrl,
    buildRuntimeApiUrl,
    buildRuntimeLayoutQueryKey,
    createRuntimeFetcher,
    extractErrorMessage,
    fetchWithCsrf,
    getRuntimeLayoutErrorCode,
    normalizeRuntimeLayoutTarget,
    parseRuntimeResponse
} from './client'
export type { NormalizedRuntimeLayoutTarget, RuntimeLayoutTarget, RuntimeTargetKind } from './client'
export * from './runtimeRows'

export type { DashboardLayoutConfig } from '@universo-react/types'

const buildAppApiUrl = buildRuntimeApiUrl

/** Authenticated, same-application request bridge for trusted product widget controllers. */
export async function requestPlayCanvasWidgetApi(
    apiBaseUrl: string,
    applicationId: string,
    request: PlayCanvasWidgetApiRequest,
    signal?: AbortSignal
): Promise<unknown> {
    const requestPath = request.path
    if (!/^\/(?:[a-z0-9-]+\/?)*$/i.test(requestPath) || requestPath.startsWith('//') || requestPath.includes('..')) {
        throw new Error('Runtime widget API path is invalid.')
    }
    // The runtime base is part of buildRuntimeApiUrl; accept callers that include it once.
    const path = requestPath.replace(/^\/runtime(?=\/)/i, '')
    const url = new URL(buildAppApiUrl(apiBaseUrl, applicationId, path))
    for (const [key, value] of Object.entries(request.query ?? {})) {
        url.searchParams.set(key, String(value))
    }

    const init: RequestInit = {
        method: request.method,
        credentials: 'include',
        ...(signal ? { signal } : {})
    }
    let response: Response
    if (request.method === 'POST') {
        const headers = new Headers({ 'Content-Type': 'application/json' })
        if (request.idempotencyKey) headers.set('Idempotency-Key', request.idempotencyKey)
        response = await fetchWithCsrf(apiBaseUrl, url.toString(), {
            ...init,
            headers,
            ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {})
        })
    } else {
        response = await fetch(url.toString(), init)
    }
    if (!response.ok) return throwAppsApiError(response, 'Runtime widget API request failed')
    try {
        return await response.json()
    } catch {
        throw new Error('Runtime widget API response is invalid.')
    }
}

export const runtimePermissionsSchema = z
    .object({
        manageMembers: z.boolean().optional().default(false),
        manageApplication: z.boolean().optional().default(false),
        createContent: z.boolean().optional().default(false),
        editContent: z.boolean().optional().default(false),
        deleteContent: z.boolean().optional().default(false),
        readReports: z.boolean().optional().default(false)
    })
    .prefault({})

const runtimeObjectCollectionSchema = z.object({
    id: z.string(),
    kind: z.string().optional(),
    codename: z.string(),
    tableName: z.string().nullable(),
    name: z.string(),
    runtimeConfig: objectCollectionRuntimeViewConfigSchema.optional(),
    recordBehavior: objectRecordBehaviorSchema.optional(),
    pageBlocks: z.array(runtimePageBlockSchema).optional(),
    workflowActions: z.array(workflowActionSchema).optional()
})

const runtimeOptionCodenameSchema = z.preprocess(
    (value) => (typeof value === 'string' ? value : readLocalizedTextValue(value)),
    z.string().optional()
)

const runtimeRefOptionSchema = z.object({
    id: z.string(),
    label: z.string(),
    codename: runtimeOptionCodenameSchema,
    isDefault: z.boolean().optional(),
    sortOrder: z.number().optional()
})

const runtimeColumnChildSchema = z.object({
    id: z.string(),
    codename: z.string(),
    field: z.string(),
    dataType: z.string(),
    headerName: z.string(),
    isRequired: z.boolean().optional().default(false),
    isDisplayComponent: z.boolean().optional(),
    validationRules: z.record(z.string(), z.unknown()).optional().default({}),
    uiConfig: z.record(z.string(), z.unknown()).optional().default({}),
    refTargetEntityId: z.string().nullable().optional(),
    refTargetEntityKind: z.string().nullable().optional(),
    refTargetConstantId: z.string().nullable().optional(),
    refOptions: z.array(runtimeRefOptionSchema).optional(),
    enumOptions: z.array(runtimeRefOptionSchema).optional()
})

const runtimeColumnSchema = runtimeColumnChildSchema.extend({
    dataType: z.enum(['BOOLEAN', 'STRING', 'NUMBER', 'DATE', 'REF', 'JSON', 'TABLE']),
    childColumns: z.array(runtimeColumnChildSchema).optional()
})

const runtimeZoneWidgetSchema = runtimePlacementSchema

export const runtimeZoneWidgetsSchema = z
    .object({
        left: z.array(runtimeZoneWidgetSchema).default([]),
        top: z.array(runtimeZoneWidgetSchema).optional(),
        right: z.array(runtimeZoneWidgetSchema).default([]),
        bottom: z.array(runtimeZoneWidgetSchema).optional(),
        center: z.array(runtimeZoneWidgetSchema).default([])
    })
    .strict()
    .superRefine((zones, context) => {
        const parsed = runtimePlacementGraphSchema.safeParse(Object.values(zones).flatMap((widgets) => widgets ?? []))
        if (!parsed.success) {
            context.addIssue({ code: z.ZodIssueCode.custom, path: [], message: 'Dashboard placement graph is invalid.' })
        }
    })

export const appDataResponseSchema = z.object({
    section: runtimeObjectCollectionSchema.optional(),
    objectCollection: runtimeObjectCollectionSchema,
    sections: z.array(runtimeObjectCollectionSchema).optional().default([]),
    objectCollections: z.array(runtimeObjectCollectionSchema).optional().default([]),
    activeSectionId: z.string().optional(),
    activeObjectCollectionId: z.string().nullable().optional(),
    columns: z.array(
        runtimeColumnSchema.extend({
            dataType: z.enum(['BOOLEAN', 'STRING', 'NUMBER', 'DATE', 'REF', 'JSON', 'TABLE'])
        })
    ),
    rows: z.array(z.record(z.string(), z.unknown()).and(z.object({ id: z.string() }))),
    pagination: z.object({
        total: z.number(),
        limit: z.number(),
        offset: z.number()
    }),
    workspaceLimit: z
        .object({
            maxRows: z.number().int().positive().nullable(),
            currentRows: z.number().int().nonnegative(),
            canCreate: z.boolean()
        })
        .optional(),
    settings: z.record(z.string(), z.unknown()).optional().default({}),
    workspacesEnabled: z.boolean().optional().default(false),
    currentWorkspaceId: z.string().nullable().optional(),
    permissions: runtimePermissionsSchema,
    workflowCapabilities: z.record(z.string(), z.boolean()).optional()
})

export type AppDataResponse = z.infer<typeof appDataResponseSchema>

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

type CanonicalRuntimeEffectiveLayoutResponse = z.infer<typeof canonicalEffectiveLayoutResultSchema>
type CanonicalRuntimeEffectiveLayoutSuccess = Extract<CanonicalRuntimeEffectiveLayoutResponse, { status: 'ok' }>

export type RuntimeEffectiveLayoutSuccess = Omit<CanonicalRuntimeEffectiveLayoutSuccess, 'widgets'> & {
    widgets: Array<CanonicalRuntimeEffectiveLayoutSuccess['widgets'][number] & { runtimeData?: z.infer<typeof runtimeWidgetDataSchema> }>
}
export type RuntimeEffectiveLayoutResponse =
    | RuntimeEffectiveLayoutSuccess
    | Exclude<CanonicalRuntimeEffectiveLayoutResponse, { status: 'ok' }>

/** Resolve the server-selected Page/Object that owns the active dashboard layout. */
export const resolveDashboardRuntimeLayoutTarget = (
    requestedTargetKind: RuntimeEffectiveLayoutSuccess['target']['targetKind'] | undefined,
    entityTypeId: RuntimeEffectiveLayoutSuccess['resolvedEntityTypeId'] | undefined
): { targetKind: 'page' | 'object'; entityTypeId: string } | undefined => {
    if (!entityTypeId) return undefined

    if (requestedTargetKind === 'page' || requestedTargetKind === 'object') {
        return { targetKind: requestedTargetKind, entityTypeId }
    }
    if (requestedTargetKind === null) {
        return { targetKind: 'page', entityTypeId }
    }
    return undefined
}

/** Strict package-local adapter for the published Dashboard runtime DTO extension. */
export const dashboardEffectiveLayoutResultSchema = z.unknown().transform((input, context): RuntimeEffectiveLayoutResponse => {
    const isDashboardSuccess =
        isRecord(input) &&
        input.status === 'ok' &&
        isRecord(input.layout) &&
        input.layout.templateKey === 'dashboard' &&
        Array.isArray(input.widgets)

    if (!isDashboardSuccess) {
        const parsed = canonicalEffectiveLayoutResultSchema.safeParse(input)
        if (!parsed.success) {
            context.addIssue({ code: z.ZodIssueCode.custom, message: 'Effective layout response is invalid.' })
            return z.NEVER
        }
        return parsed.data
    }

    const widgets = input.widgets as unknown[]
    const runtimeDataByIndex = widgets.map((widget) => ({
        present: isRecord(widget) && Object.prototype.hasOwnProperty.call(widget, 'runtimeData'),
        value: isRecord(widget) ? widget.runtimeData : undefined
    }))
    const canonicalInput = {
        ...input,
        widgets: widgets.map((widget) => {
            if (!isRecord(widget)) return widget
            const { runtimeData: _runtimeData, ...canonicalWidget } = widget
            return canonicalWidget
        })
    }
    const parsed = canonicalEffectiveLayoutResultSchema.safeParse(canonicalInput)
    if (!parsed.success || parsed.data.status !== 'ok') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Effective Dashboard layout response is invalid.' })
        return z.NEVER
    }

    return {
        ...parsed.data,
        widgets: parsed.data.widgets.map((widget, index) => {
            const runtimeDataInput = runtimeDataByIndex[index]
            if (!runtimeDataInput?.present) return widget
            const runtimeData = runtimeWidgetDataSchema.safeParse(runtimeDataInput.value)
            return runtimeData.success
                ? { ...widget, runtimeData: runtimeData.data }
                : { ...widget, runtimeData: { status: 'malformed-config' as const } }
        })
    }
})

export type MarketingPageRuntimeResponse = AuthenticatedMarketingPageRuntimePayload

/** @deprecated Use AppDataResponse instead */
export type ApplicationRuntimeResponse = AppDataResponse

const runtimeLedgerMetadataSchema = z.object({
    id: z.string(),
    codename: z.string(),
    presentation: z.unknown().optional(),
    fields: z
        .array(
            z.object({
                codename: z.string(),
                dataType: z.string().optional(),
                role: z.string().nullable().optional()
            })
        )
        .optional()
        .default([])
})

const runtimeLedgerListResponseSchema = z.object({
    ledgers: z.array(runtimeLedgerMetadataSchema).optional().default([])
})

const runtimeLedgerFactsResponseSchema = z.object({
    rows: z
        .array(
            z.object({
                id: z.string(),
                createdAt: z.unknown().optional(),
                data: z.record(z.string(), z.unknown()).optional().default({})
            })
        )
        .optional()
        .default([]),
    limit: z.number().optional().default(100),
    offset: z.number().optional().default(0)
})

const runtimeLedgerProjectionResponseSchema = z.object({
    projection: z.record(z.string(), z.unknown()).optional().default({}),
    rows: z.array(z.record(z.string(), z.unknown())).optional().default([]),
    limit: z.number().optional().default(100),
    offset: z.number().optional().default(0)
})

const runtimeReportRunResponseSchema = z.object({
    rows: z.array(z.record(z.string(), z.unknown())).optional().default([]),
    total: z.number().optional().default(0),
    aggregations: z.record(z.string(), z.unknown()).optional().default({}),
    definition: reportDefinitionSchema
})

const runtimePlayCanvasBrowserUiDescriptorSchema = z
    .object({
        artifactType: z.literal('mmoomm-browser-ui'),
        browserUiAbiVersion: z.number().int().positive().safe(),
        productId: z.string().trim().min(1).max(128),
        productVersion: z.string().trim().min(1).max(80),
        hostContractVersion: z.number().int().positive().safe(),
        moduleFormat: z.literal('esm'),
        artifactHash: z.string().regex(/^[a-f0-9]{64}$/u)
    })
    .strict()

export type RuntimePlayCanvasBrowserUiDescriptor = z.infer<typeof runtimePlayCanvasBrowserUiDescriptorSchema>

const runtimePlayCanvasSourceWidgetSchema = z
    .object({
        widgetId: uuidV7Schema,
        scopeEntityId: uuidV7Schema.nullable(),
        title: z
            .union([z.string().trim().min(1).max(160), z.record(z.string().trim().min(2).max(16), z.string().trim().min(1).max(160))])
            .optional()
    })
    .strict()

const runtimePlayCanvasManifestsResponseSchema = z.object({
    manifests: z
        .array(
            playCanvasRuntimeManifestSchema.extend({
                browserAdapter: playCanvasBrowserAdapterDescriptorSchema.optional(),
                browserUi: runtimePlayCanvasBrowserUiDescriptorSchema.optional(),
                sourceWidgets: z.array(runtimePlayCanvasSourceWidgetSchema).default([])
            })
        )
        .default([])
})

export type RuntimeLedgerMetadataResponse = z.infer<typeof runtimeLedgerMetadataSchema>
export type RuntimeLedgerFactsResponse = z.infer<typeof runtimeLedgerFactsResponseSchema>
export type RuntimeLedgerProjectionResponse = z.infer<typeof runtimeLedgerProjectionResponseSchema>
export type RuntimeReportRunResponse = z.infer<typeof runtimeReportRunResponseSchema>
export type RuntimePlayCanvasManifestResponse = z.infer<typeof runtimePlayCanvasManifestsResponseSchema>

export async function fetchRuntimeEffectiveLayout(options: {
    apiBaseUrl: string
    applicationId: string
    target?: import('./client').RuntimeLayoutTarget | null
}): Promise<RuntimeEffectiveLayoutResponse> {
    const fetchRuntime = createRuntimeFetcher({
        apiBaseUrl: options.apiBaseUrl,
        applicationId: options.applicationId,
        target: options.target
    })
    return fetchRuntime('/effective-layout', dashboardEffectiveLayoutResultSchema, 'Effective layout API request failed')
}

const DASHBOARD_ZONES = ['left', 'top', 'right', 'bottom', 'center'] as const
type DashboardZone = (typeof DASHBOARD_ZONES)[number]
type DashboardZoneWidget = z.infer<typeof runtimeZoneWidgetsSchema>['left'][number]

const isDashboardZone = (value: string): value is DashboardZone => DASHBOARD_ZONES.includes(value as DashboardZone)

export const toDashboardZoneWidgets = (result: RuntimeEffectiveLayoutSuccess): z.infer<typeof runtimeZoneWidgetsSchema> => {
    if (result.layout.templateKey !== 'dashboard') {
        throw new Error('Effective layout is not a Dashboard layout')
    }

    const grouped: Record<DashboardZone, DashboardZoneWidget[]> = {
        left: [],
        top: [],
        right: [],
        bottom: [],
        center: []
    }

    for (const widget of result.widgets) {
        if (!isDashboardZone(widget.zone)) {
            throw new Error(`Effective layout contains an unsupported Dashboard zone: ${widget.zone}`)
        }

        grouped[widget.zone].push({
            widgetKey: widget.widgetKey,
            sortOrder: widget.sortOrder,
            config: widget.config,
            isActive: widget.isActive,
            instanceKey: widget.instanceKey,
            zone: widget.zone,
            parentInstanceKey: widget.parentInstanceKey,
            slotKey: widget.slotKey,
            ...(widget.runtimeData === undefined ? {} : { runtimeData: widget.runtimeData })
        })
    }

    for (const zone of DASHBOARD_ZONES) {
        grouped[zone].sort((left, right) => left.sortOrder - right.sortOrder || left.instanceKey.localeCompare(right.instanceKey))
    }

    return runtimeZoneWidgetsSchema.parse(grouped)
}

export type MessengerZoneWidgets = {
    top: RuntimePlacement[]
    center: RuntimePlacement[]
    bottom: RuntimePlacement[]
}

const publicMessengerAttributionResponseSchema = z
    .object({
        platform: z.enum(['telegram', 'max']).nullable()
    })
    .strict()

export type PublicMessengerAttributionPlatform = NonNullable<z.infer<typeof publicMessengerAttributionResponseSchema>['platform']>

/** Resolve a launch hint through the same-origin anonymous public Application endpoint. */
export const resolvePublicMessengerAttribution = async (
    applicationRef: string,
    shortId: string,
    signal?: AbortSignal
): Promise<PublicMessengerAttributionPlatform | null> => {
    const normalizedRef = applicationRef.trim()
    if (!normalizedRef || !isValidMessengerShortId(shortId)) return null

    const response = await fetch(
        `/api/v1/public/applications/${encodeURIComponent(normalizedRef)}/attribution/${encodeURIComponent(shortId)}`,
        {
            method: 'GET',
            credentials: 'omit',
            cache: 'no-store',
            headers: { Accept: 'application/json' },
            ...(signal ? { signal } : {})
        }
    )

    if (!response.ok) throw new Error('Public Messenger attribution request failed')

    let payload: unknown
    try {
        payload = await response.json()
    } catch {
        throw new Error('Public Messenger attribution response validation failed')
    }

    const parsed = publicMessengerAttributionResponseSchema.safeParse(payload)
    if (!parsed.success) throw new Error('Public Messenger attribution response validation failed')
    return parsed.data.platform
}

/** Adapt the canonical Messenger effective layout to its physical shell zones. */
export const toMessengerZoneWidgets = (result: RuntimeEffectiveLayoutSuccess): MessengerZoneWidgets => {
    if (result.layout.templateKey !== 'messenger-app') {
        throw new Error('Effective layout is not a Messenger App layout')
    }

    const grouped: MessengerZoneWidgets = { top: [], center: [], bottom: [] }
    for (const widget of result.widgets) {
        if (widget.zone !== 'top' && widget.zone !== 'center' && widget.zone !== 'bottom') {
            throw new Error(`Effective layout contains an unsupported Messenger App zone: ${widget.zone}`)
        }

        grouped[widget.zone].push(
            runtimePlacementSchema.parse({
                widgetKey: widget.widgetKey,
                sortOrder: widget.sortOrder,
                config: widget.config,
                isActive: widget.isActive,
                instanceKey: widget.instanceKey,
                zone: widget.zone,
                parentInstanceKey: widget.parentInstanceKey,
                slotKey: widget.slotKey,
                ...(widget.runtimeData === undefined ? {} : { runtimeData: widget.runtimeData })
            })
        )
    }

    const placements = [...grouped.top, ...grouped.center, ...grouped.bottom]
    runtimePlacementGraphSchema.parse(placements)
    for (const zone of ['top', 'center', 'bottom'] as const) {
        grouped[zone].sort((left, right) => left.sortOrder - right.sortOrder || left.instanceKey.localeCompare(right.instanceKey))
    }
    return grouped
}

export const toAuthenticatedRuntimePlacementScopes = (
    result: RuntimeEffectiveLayoutSuccess | undefined
): AuthenticatedRuntimePlacementScopes | undefined => {
    if (!result || (result.layout.templateKey !== 'dashboard' && result.layout.templateKey !== 'messenger-app')) return undefined
    return Object.fromEntries(
        result.widgets.map((widget) => [widget.instanceKey, { widgetId: widget.id, layoutId: widget.layoutId ?? result.layout.id }])
    )
}

export async function fetchMarketingPageRuntime(options: {
    apiBaseUrl: string
    applicationId: string
    locale: string
    workspaceId?: string | null
    target?: MarketingRuntimeTarget | null
    expectedLayoutHash?: string | null
    themeVariant?: import('./client').RuntimeLayoutTarget['themeVariant']
}): Promise<MarketingPageRuntimeResponse> {
    const url = new URL(buildRuntimeApiUrl(options.apiBaseUrl, options.applicationId, '/marketing-page'))
    url.searchParams.set('locale', options.locale)
    if (options.workspaceId?.trim()) url.searchParams.set('workspaceId', options.workspaceId.trim())
    const target =
        options.target || options.themeVariant
            ? normalizeRuntimeLayoutTarget({
                  targetKind: options.target?.targetKind,
                  entityTypeId: options.target?.entityTypeId,
                  entityTypeCodename: options.target?.entityTypeCodename,
                  themeVariant: options.themeVariant
              })
            : null
    if (target?.targetKind) url.searchParams.set('targetKind', target.targetKind)
    if (target?.entityTypeId) url.searchParams.set('entityTypeId', target.entityTypeId)
    if (target?.entityTypeCodename) url.searchParams.set('entityTypeCodename', target.entityTypeCodename)
    if (target?.themeVariant) url.searchParams.set('themeVariant', target.themeVariant)
    if (options.target?.recordKey?.trim()) url.searchParams.set('recordKey', options.target.recordKey.trim())
    if (options.expectedLayoutHash?.trim()) url.searchParams.set('expectedLayoutHash', options.expectedLayoutHash.trim())
    const res = await fetch(url.toString(), { credentials: 'include' })
    return parseRuntimeResponse(res, authenticatedMarketingPageRuntimePayloadSchema, 'Marketing page runtime API request failed')
}

export type MarketingRuntimeTarget = {
    targetKind?: import('./client').RuntimeTargetKind | null
    entityTypeId?: string | null
    entityTypeCodename?: string | null
    recordKey?: string | null
}

export async function fetchAppData(options: {
    apiBaseUrl: string
    applicationId: string
    limit: number
    offset: number
    locale: string
    objectCollectionId?: string
    objectCollectionCodename?: string | null
    sectionId?: string
    sectionCodename?: string | null
    workspaceId?: string | null
    search?: string
    sort?: RuntimeDatasourceSort[]
    filters?: RuntimeDatasourceFilter[]
    lifecycleState?: 'active' | 'deleted'
    libraryView?: 'all' | 'recent' | 'starred' | 'shared'
}): Promise<AppDataResponse> {
    const {
        apiBaseUrl,
        applicationId,
        limit,
        offset,
        locale,
        objectCollectionId,
        objectCollectionCodename,
        sectionId,
        sectionCodename,
        workspaceId,
        search,
        sort,
        filters,
        lifecycleState,
        libraryView
    } = options
    const url = new URL(buildRuntimeApiUrl(apiBaseUrl, applicationId))
    url.searchParams.set('limit', String(limit))
    url.searchParams.set('offset', String(offset))
    url.searchParams.set('locale', locale)
    if (sectionId) {
        url.searchParams.set('sectionId', sectionId)
        if (objectCollectionId) {
            url.searchParams.set('objectCollectionId', objectCollectionId)
        }
    } else if (objectCollectionId) {
        url.searchParams.set('objectCollectionId', objectCollectionId)
    } else {
        const resolvedCodename = sectionCodename?.trim() || objectCollectionCodename?.trim()
        if (resolvedCodename) {
            url.searchParams.set('objectCollectionCodename', resolvedCodename)
        }
    }
    if (workspaceId?.trim()) {
        url.searchParams.set('workspaceId', workspaceId.trim())
    }
    if (search?.trim()) {
        url.searchParams.set('search', search.trim())
    }
    if (sort?.length) {
        url.searchParams.set('sort', JSON.stringify(sort))
    }
    if (filters?.length) {
        url.searchParams.set('filters', JSON.stringify(filters))
    }
    if (lifecycleState === 'deleted') {
        url.searchParams.set('lifecycleState', lifecycleState)
    }
    if (libraryView && libraryView !== 'all') {
        url.searchParams.set('libraryView', libraryView)
    }

    const res = await fetch(url.toString(), { credentials: 'include' })
    return parseRuntimeResponse(res, appDataResponseSchema, 'App data API request failed')
}

export async function fetchRuntimeRecordsUnion(options: {
    apiBaseUrl: string
    applicationId: string
    datasource: RecordsUnionDatasource
    limit: number
    offset: number
    locale: string
    workspaceId?: string | null
}): Promise<AppDataResponse> {
    const { apiBaseUrl, applicationId, datasource, limit, offset, locale, workspaceId } = options
    const url = new URL(buildAppApiUrl(apiBaseUrl, applicationId, '/datasources/records/union'))
    if (workspaceId?.trim()) {
        url.searchParams.set('workspaceId', workspaceId.trim())
    }

    const res = await fetchWithCsrf(apiBaseUrl, url.toString(), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            datasource,
            limit,
            offset,
            locale
        })
    })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Runtime records union API request failed'))
    }

    return parseRuntimeResponse(res, appDataResponseSchema, 'Runtime records union API request failed')
}

export async function fetchRuntimePlayCanvasManifests(options: {
    apiBaseUrl: string
    applicationId: string
    runtimeAccessMode?: 'member' | 'public'
    signal?: AbortSignal
}): Promise<RuntimePlayCanvasManifestResponse> {
    const { apiBaseUrl, applicationId, runtimeAccessMode = 'member', signal } = options
    const isPublicRuntime = runtimeAccessMode === 'public'
    const url = isPublicRuntime
        ? buildPublicRuntimeApiUrl(apiBaseUrl, applicationId, '/playcanvas-manifests')
        : buildAppApiUrl(apiBaseUrl, applicationId, '/playcanvas-manifests')
    const res = await fetch(url, {
        credentials: isPublicRuntime ? 'omit' : 'include',
        cache: 'no-store',
        ...(signal ? { signal } : {})
    })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Runtime PlayCanvas manifest API request failed'))
    }

    const parsed = runtimePlayCanvasManifestsResponseSchema.safeParse(await res.json())
    if (!parsed.success) {
        throw new Error('Runtime PlayCanvas manifest API response validation failed')
    }
    return parsed.data
}

const MAX_RUNTIME_BROWSER_ADAPTER_BYTES = 16 * 1024 * 1024
const MAX_RUNTIME_BROWSER_UI_BYTES = 16 * 1024 * 1024

const readResponseBytesBounded = async (response: Response, maximumBytes: number): Promise<ArrayBuffer> => {
    const declaredLength = response.headers.get('content-length')
    if (declaredLength && Number(declaredLength) > maximumBytes) {
        throw new Error('Runtime PlayCanvas adapter artifact exceeds the supported size.')
    }
    if (!response.body) throw new Error('Runtime PlayCanvas adapter artifact response is empty.')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
        let next = await reader.read()
        while (!next.done) {
            totalBytes += next.value.byteLength
            if (totalBytes > maximumBytes) {
                await reader.cancel()
                throw new Error('Runtime PlayCanvas adapter artifact exceeds the supported size.')
            }
            chunks.push(next.value)
            next = await reader.read()
        }
    } finally {
        reader.releaseLock()
    }
    const output = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
        output.set(chunk, offset)
        offset += chunk.byteLength
    }
    return output.buffer
}

export async function fetchRuntimePlayCanvasBrowserAdapter(options: {
    apiBaseUrl: string
    applicationId: string
    descriptor: PlayCanvasBrowserAdapterDescriptor
    runtimeAccessMode?: 'member' | 'public'
    signal?: AbortSignal
}): Promise<ArrayBuffer> {
    const { apiBaseUrl, applicationId, descriptor, runtimeAccessMode = 'member', signal } = options
    const parsedDescriptor = playCanvasBrowserAdapterDescriptorSchema.safeParse(descriptor)
    if (!parsedDescriptor.success) throw new Error('Runtime PlayCanvas adapter descriptor is invalid.')

    const isPublicRuntime = runtimeAccessMode === 'public'
    const url = new URL(
        isPublicRuntime
            ? buildPublicRuntimeApiUrl(apiBaseUrl, applicationId, '/playcanvas-browser-adapter')
            : buildAppApiUrl(apiBaseUrl, applicationId, '/playcanvas-browser-adapter')
    )
    for (const [key, value] of Object.entries(parsedDescriptor.data)) {
        url.searchParams.set(key, String(value))
    }
    const response = await fetch(url.toString(), {
        credentials: isPublicRuntime ? 'omit' : 'include',
        cache: 'no-store',
        ...(signal ? { signal } : {})
    })
    if (!response.ok) {
        await throwAppsApiError(response, 'Runtime PlayCanvas adapter request failed')
    }
    if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/javascript')) {
        throw new Error('Runtime PlayCanvas adapter response has an unsupported content type.')
    }
    return readResponseBytesBounded(response, MAX_RUNTIME_BROWSER_ADAPTER_BYTES)
}

/** Fetches the immutable MMOOMM UI artifact only through the authenticated application runtime. */
export async function fetchRuntimePlayCanvasBrowserUi(options: {
    apiBaseUrl: string
    applicationId: string
    descriptor: RuntimePlayCanvasBrowserUiDescriptor
    signal?: AbortSignal
}): Promise<ArrayBuffer> {
    const { apiBaseUrl, applicationId, descriptor, signal } = options
    const parsedDescriptor = runtimePlayCanvasBrowserUiDescriptorSchema.safeParse(descriptor)
    if (!parsedDescriptor.success) throw new Error('Runtime PlayCanvas UI descriptor is invalid.')

    const url = new URL(buildAppApiUrl(apiBaseUrl, applicationId, '/playcanvas-browser-ui'))
    for (const [key, value] of Object.entries(parsedDescriptor.data)) {
        url.searchParams.set(key, String(value))
    }
    const response = await fetch(url.toString(), {
        credentials: 'include',
        cache: 'no-store',
        ...(signal ? { signal } : {})
    })
    if (!response.ok) {
        await throwAppsApiError(response, 'Runtime PlayCanvas UI request failed')
    }
    if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/javascript')) {
        throw new Error('Runtime PlayCanvas UI response has an unsupported content type.')
    }
    return readResponseBytesBounded(response, MAX_RUNTIME_BROWSER_UI_BYTES)
}

const runtimeLibraryRelationResponseSchema = z.object({
    relationKey: z.enum(['recent', 'starred', 'shared']),
    active: z.boolean(),
    changed: z.boolean()
})

type RuntimeLibraryRelationKey = z.infer<typeof runtimeLibraryRelationResponseSchema>['relationKey']

export async function setRuntimeLibraryRelation(options: {
    apiBaseUrl: string
    applicationId: string
    rowId: string
    objectCollectionId: string
    relationKey: RuntimeLibraryRelationKey
    active: boolean
    principalType?: 'workspaceMember' | 'user'
    principalId?: string
}): Promise<{ relationKey: RuntimeLibraryRelationKey; active: boolean; changed: boolean }> {
    const { apiBaseUrl, applicationId, rowId, objectCollectionId, relationKey, active, principalType, principalId } = options
    const res = await fetchWithCsrf(apiBaseUrl, buildAppApiUrl(apiBaseUrl, applicationId, `/rows/${rowId}/library/${relationKey}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            objectCollectionId,
            active,
            ...(principalType && principalId ? { principalType, principalId } : {})
        })
    })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Runtime library action failed'))
    }

    const parsed = runtimeLibraryRelationResponseSchema.safeParse(await res.json())
    if (!parsed.success) {
        throw new Error('Runtime library action response validation failed')
    }
    return parsed.data
}

export async function fetchRuntimeLedgers(options: {
    apiBaseUrl: string
    applicationId: string
}): Promise<RuntimeLedgerMetadataResponse[]> {
    const { apiBaseUrl, applicationId } = options
    const url = buildAppApiUrl(apiBaseUrl, applicationId, '/ledgers')

    const res = await fetch(url, { credentials: 'include' })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Ledger metadata API request failed'))
    }

    const parsed = runtimeLedgerListResponseSchema.safeParse(await res.json())
    if (!parsed.success) {
        throw new Error('Ledger metadata API response validation failed')
    }
    return parsed.data.ledgers
}

async function resolveRuntimeLedgerId(options: {
    apiBaseUrl: string
    applicationId: string
    ledgerId?: string | null
    ledgerCodename?: string | null
}): Promise<string> {
    if (options.ledgerId?.trim()) {
        return options.ledgerId.trim()
    }

    const ledgerCodename = options.ledgerCodename?.trim()
    if (!ledgerCodename) {
        throw new Error('Ledger datasource requires ledgerId or ledgerCodename')
    }

    const ledgers = await fetchRuntimeLedgers(options)
    const ledger = ledgers.find((item) => item.codename === ledgerCodename)
    if (!ledger) {
        throw new Error(`Ledger datasource target was not found: ${ledgerCodename}`)
    }
    return ledger.id
}

export async function fetchRuntimeLedgerFacts(options: {
    apiBaseUrl: string
    applicationId: string
    ledgerId?: string | null
    ledgerCodename?: string | null
    limit: number
    offset: number
}): Promise<RuntimeLedgerFactsResponse> {
    const { apiBaseUrl, applicationId, limit, offset } = options
    const ledgerId = await resolveRuntimeLedgerId(options)
    const url = new URL(buildAppApiUrl(apiBaseUrl, applicationId, `/ledgers/${ledgerId}/facts`))
    url.searchParams.set('limit', String(limit))
    url.searchParams.set('offset', String(offset))

    const res = await fetch(url.toString(), { credentials: 'include' })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Ledger facts API request failed'))
    }

    const parsed = runtimeLedgerFactsResponseSchema.safeParse(await res.json())
    if (!parsed.success) {
        throw new Error('Ledger facts API response validation failed')
    }
    return parsed.data
}

export async function fetchRuntimeLedgerProjection(options: {
    apiBaseUrl: string
    applicationId: string
    ledgerId?: string | null
    ledgerCodename?: string | null
    projectionCodename: string
    filters?: Record<string, unknown>
    limit: number
    offset: number
}): Promise<RuntimeLedgerProjectionResponse> {
    const { apiBaseUrl, applicationId, projectionCodename, filters, limit, offset } = options
    const ledgerId = await resolveRuntimeLedgerId(options)
    const url = buildAppApiUrl(apiBaseUrl, applicationId, `/ledgers/${ledgerId}/query`)

    const res = await fetchWithCsrf(apiBaseUrl, url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectionCodename, filters, limit, offset })
    })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Ledger projection API request failed'))
    }

    const parsed = runtimeLedgerProjectionResponseSchema.safeParse(await res.json())
    if (!parsed.success) {
        throw new Error('Ledger projection API response validation failed')
    }
    return parsed.data
}

export async function runRuntimeReport(options: {
    apiBaseUrl: string
    applicationId: string
    reportId?: string
    reportCodename?: string
    filters?: ReportFilter[]
    sort?: RuntimeDatasourceSort[]
    limit?: number
    offset?: number
    locale?: string
    workspaceId?: string | null
}): Promise<RuntimeReportRunResponse> {
    const { apiBaseUrl, applicationId, reportId, reportCodename, filters, sort, limit, offset, locale, workspaceId } = options
    const url = new URL(buildAppApiUrl(apiBaseUrl, applicationId, '/reports/run'))
    if (workspaceId?.trim()) {
        url.searchParams.set('workspaceId', workspaceId.trim())
    }

    const res = await fetchWithCsrf(apiBaseUrl, url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            reportId,
            reportCodename,
            ...(filters?.length ? { filters } : {}),
            ...(sort !== undefined ? { sort } : {}),
            limit,
            offset,
            locale
        })
    })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Runtime report API request failed'))
    }

    const parsed = runtimeReportRunResponseSchema.safeParse(await res.json())
    if (!parsed.success) {
        throw new Error('Runtime report API response validation failed')
    }
    return parsed.data
}

export async function exportRuntimeReportCsv(options: {
    apiBaseUrl: string
    applicationId: string
    reportId?: string
    reportCodename?: string
    filters?: ReportFilter[]
    sort?: RuntimeDatasourceSort[]
    limit?: number
    offset?: number
    locale?: string
    workspaceId?: string | null
}): Promise<Blob> {
    const { apiBaseUrl, applicationId, reportId, reportCodename, filters, sort, limit, offset, locale, workspaceId } = options
    const url = new URL(buildAppApiUrl(apiBaseUrl, applicationId, '/reports/export'))
    if (workspaceId?.trim()) {
        url.searchParams.set('workspaceId', workspaceId.trim())
    }

    const res = await fetchWithCsrf(apiBaseUrl, url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            reportId,
            reportCodename,
            ...(filters?.length ? { filters } : {}),
            ...(sort !== undefined ? { sort } : {}),
            limit,
            offset,
            locale
        })
    })
    if (!res.ok) {
        throw new Error(await extractErrorMessage(res, 'Runtime report export failed'))
    }

    return res.blob()
}
