import type { Request, Response } from 'express'
import { uuidV7Schema } from '@universo-react/types'
import type { DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { createRuntimeMmoommActivityStore } from '../persistence/runtimeMmoommActivityStore'
import { authorizeAndBuildRoomOptions } from '../realtime/realtimeRoomOptions'
import type { ProductRuntimeAdapterRegistry } from '../realtime/productRuntimeAdapterRegistry'
import { MMOOMM_ACTIVITY_FILTERS, decodeMmoommActivityCursor, mmoommActivityEventForCommand } from '../services/runtimeMmoommActivity'
import { resolveRuntimeMmoommCommandPolicy } from '../services/runtimeMmoommCommandPolicySelection'
import { createQueryHelper, resolveRuntimeSchema } from '../shared/runtimeHelpers'

type RequestExecutorFactory = (req: Request) => DbExecutor

const querySchema = z
    .object({
        widgetId: uuidV7Schema,
        workspaceId: uuidV7Schema.optional(),
        filter: z.enum(MMOOMM_ACTIVITY_FILTERS).optional().default('all'),
        cursor: z.string().min(1).max(256).optional()
    })
    .strict()

const failure = (res: Response, status: number, code: string, message: string) => res.status(status).json({ error: message, code })

export const createRuntimeMmoommActivityController = (getDbExecutor: () => DbExecutor, getRequestDbExecutor?: RequestExecutorFactory) => {
    const query = createQueryHelper(getDbExecutor)

    const list = async (req: Request, res: Response) => {
        const applicationIdInput = req.params.applicationId
        if (!uuidV7Schema.safeParse(applicationIdInput).success) {
            return failure(res, 400, 'MMOOMM_ACTIVITY_INVALID', 'The activity request is invalid.')
        }

        const parsedQuery = querySchema.safeParse(req.query)
        if (!parsedQuery.success) return failure(res, 400, 'MMOOMM_ACTIVITY_INVALID', 'The activity request is invalid.')

        const applicationId = applicationIdInput.toLowerCase()
        const context = await resolveRuntimeSchema(getDbExecutor, query, req, res, applicationId, parsedQuery.data.workspaceId)
        if (!context) return
        if (!context.userId) return failure(res, 401, 'MMOOMM_ACTIVITY_UNAUTHORIZED', 'Sign in to view activity.')

        const cursor = parsedQuery.data.cursor
            ? (() => {
                  try {
                      return decodeMmoommActivityCursor(parsedQuery.data.cursor!, parsedQuery.data.filter)
                  } catch {
                      return undefined
                  }
              })()
            : null
        if (cursor === undefined) return failure(res, 400, 'MMOOMM_ACTIVITY_INVALID', 'The activity request is invalid.')

        try {
            const registry = req.app.locals.productRuntimeAdapterRegistry as ProductRuntimeAdapterRegistry | undefined
            await resolveRuntimeMmoommCommandPolicy(context.manager, context.schemaName, registry)
            const roomOptions = await authorizeAndBuildRoomOptions(
                null,
                {
                    applicationId,
                    accessMode: 'member',
                    widgetId: parsedQuery.data.widgetId,
                    workspaceId: context.currentWorkspaceId ?? undefined
                },
                req,
                registry
            )
            if (
                roomOptions.accessMode !== 'member' ||
                roomOptions.applicationId !== applicationId ||
                roomOptions.workspaceId !== context.currentWorkspaceId ||
                typeof roomOptions.scopeId !== 'string' ||
                roomOptions.scopeId.length === 0
            ) {
                return failure(res, 403, 'MMOOMM_ACTIVITY_SCOPE_DENIED', 'Activity is unavailable for this application context.')
            }

            if (!getRequestDbExecutor) {
                return failure(res, 503, 'MMOOMM_ACTIVITY_UNAVAILABLE', 'Activity is temporarily unavailable.')
            }

            const page = await createRuntimeMmoommActivityStore(getRequestDbExecutor(req)).listPage({
                scope: {
                    applicationId,
                    actorId: context.userId,
                    workspaceId: context.currentWorkspaceId
                },
                filter: parsedQuery.data.filter,
                cursor
            })
            const items = page.items.map((item) => {
                const event = mmoommActivityEventForCommand(item.commandName)
                if (!event) throw new Error('MMOOMM_ACTIVITY_EVENT_UNSUPPORTED')
                return { type: event.type, occurredAtMs: item.occurredAtMs, navigationHint: event.navigationHint }
            })
            return res.status(200).json({ items, nextCursor: page.nextCursor })
        } catch (error) {
            const sqlState =
                error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/u.test(error.code)
                    ? error.code
                    : undefined
            console.error('[runtimeMmoommActivity] request failed', {
                name: error instanceof Error ? error.name : 'UnknownError',
                ...(sqlState ? { sqlState } : {})
            })
            return failure(res, 503, 'MMOOMM_ACTIVITY_UNAVAILABLE', 'Activity is temporarily unavailable.')
        }
    }

    return { list }
}
