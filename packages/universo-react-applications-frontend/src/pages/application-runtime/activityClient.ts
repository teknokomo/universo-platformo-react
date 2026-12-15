import { uuidV7Schema } from '@universo-react/types'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

export const MMOOMM_ACTIVITY_FILTERS = [
    'all',
    'missions',
    'navigation',
    'exploration',
    'logistics',
    'production',
    'remoteFactories',
    'onboarding',
    'organizations',
    'pilotSkills',
    'structures',
    'shipIntegrity',
    'shipOperations'
] as const

export const MMOOMM_ACTIVITY_EVENT_TYPES = [
    'shipControlAcquired',
    'shipControlReleased',
    'gateTravelStarted',
    'gateTransferRecovered',
    'gateTransferCancelled',
    'productionInitialized',
    'productionResourcesReserved',
    'productionStarted',
    'productionCompleted',
    'productionCancelled',
    'productionRecovered',
    'remoteFactoryConfigured',
    'remoteFactoryOperated',
    'onboardingUpdated',
    'missionAccepted',
    'missionProgressRefreshed',
    'missionRewardClaimed',
    'explorationScanned',
    'gateArrival',
    'logisticsUpdated',
    'pilotTrainingStarted',
    'pilotTrainingCompleted',
    'pilotTrainingCancelled',
    'structurePlaced',
    'shipHazardTriggered',
    'shipRepaired',
    'organizationCreated',
    'organizationMembershipChanged',
    'organizationStorageChanged',
    'shipInventoryTransferred',
    'shipFittingApplied',
    'shipFittingPresetSaved',
    'shipFittingPresetApplied'
] as const

export const MMOOMM_ACTIVITY_NAVIGATION_HINTS = [
    'missions',
    'navigation',
    'exploration',
    'logistics',
    'production',
    'remoteFactories',
    'onboarding',
    'organization',
    'pilotSkills',
    'structures',
    'shipIntegrity',
    'shipOperations'
] as const

export type MmoommBrowserActivityFilter = (typeof MMOOMM_ACTIVITY_FILTERS)[number]
export type MmoommBrowserActivityEventType = (typeof MMOOMM_ACTIVITY_EVENT_TYPES)[number]
export type MmoommBrowserActivityNavigationHint = (typeof MMOOMM_ACTIVITY_NAVIGATION_HINTS)[number]

export interface MmoommBrowserActivityItem {
    type: MmoommBrowserActivityEventType
    occurredAtMs: number
    navigationHint: MmoommBrowserActivityNavigationHint
}

export interface MmoommBrowserActivityPage {
    items: readonly MmoommBrowserActivityItem[]
    nextCursor: string | null
}

export interface MmoommBrowserActivityClient {
    listPage(input: { filter: MmoommBrowserActivityFilter; cursor?: string; signal?: AbortSignal }): Promise<MmoommBrowserActivityPage>
    dispose(): void
}

const cursorSchema = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/u)
const pageSchema = z
    .object({
        items: z
            .array(
                z
                    .object({
                        type: z.enum(MMOOMM_ACTIVITY_EVENT_TYPES),
                        occurredAtMs: z.number().int().min(0).max(8_640_000_000_000_000),
                        navigationHint: z.enum(MMOOMM_ACTIVITY_NAVIGATION_HINTS)
                    })
                    .strict()
            )
            .max(25),
        nextCursor: cursorSchema.nullable()
    })
    .strict()

const requestSchema = z
    .object({
        filter: z.enum(MMOOMM_ACTIVITY_FILTERS),
        cursor: cursorSchema.optional()
    })
    .strict()

export const createMmoommBrowserActivityClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserActivityClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const workspaceId = options.workspaceId === null ? null : uuidV7Schema.parse(options.workspaceId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    const requests = new Set<AbortController>()
    let disposed = false

    return {
        async listPage(input) {
            if (disposed) throw new Error('MMOOMM_ACTIVITY_CLIENT_DISPOSED')
            const request = requestSchema.parse({ filter: input.filter, ...(input.cursor !== undefined ? { cursor: input.cursor } : {}) })
            const controller = new AbortController()
            requests.add(controller)
            const abortFromCaller = () => controller.abort()
            if (input.signal?.aborted) controller.abort()
            else input.signal?.addEventListener('abort', abortFromCaller, { once: true })

            try {
                const response = await requestPlayCanvasWidgetApi(
                    '/api/v1',
                    applicationId,
                    {
                        method: 'GET',
                        path: '/mmoomm/activity',
                        query: {
                            widgetId,
                            ...(workspaceId ? { workspaceId } : {}),
                            filter: request.filter,
                            ...(request.cursor !== undefined ? { cursor: request.cursor } : {})
                        }
                    },
                    controller.signal
                )
                if (disposed) throw new Error('MMOOMM_ACTIVITY_CLIENT_DISPOSED')
                return pageSchema.parse(response)
            } finally {
                input.signal?.removeEventListener('abort', abortFromCaller)
                requests.delete(controller)
            }
        },
        dispose() {
            if (disposed) return
            disposed = true
            for (const request of requests) request.abort()
            requests.clear()
        }
    }
}
