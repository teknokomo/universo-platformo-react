import { z } from 'zod'
import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'

const localizedNameSchema = z.object({ en: z.string().trim().min(1).max(256), ru: z.string().trim().min(1).max(256) }).strict()
const scanResultSchema = z.discriminatedUnion('status', [
    z
        .object({ status: z.literal('discovered'), name: localizedNameSchema, rewardExperience: z.number().int().min(0).max(1_000_000) })
        .strict(),
    z.object({ status: z.literal('already_discovered') }).strict(),
    z.object({ status: z.literal('no_signal') }).strict(),
    z.object({ status: z.literal('control_required') }).strict(),
    z.object({ status: z.literal('cooldown'), retryAfterMs: z.number().int().min(0).max(3_000) }).strict()
])
const journalResponseSchema = z
    .object({
        journal: z
            .array(
                z
                    .object({
                        name: localizedNameSchema,
                        rewardExperience: z.number().int().min(0).max(1_000_000),
                        occurredAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
                    })
                    .strict()
            )
            .max(100)
    })
    .strict()
const commandResponseSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        status: z.literal('completed'),
        result: z.union([scanResultSchema, journalResponseSchema])
    })
    .strict()

export type MmoommBrowserExplorationClient = {
    scan(operationId: string): Promise<z.infer<typeof scanResultSchema>>
    loadJournal(operationId: string, limit: number): Promise<z.infer<typeof journalResponseSchema>['journal']>
    createOperationId(): string
    dispose(): void
}

export const createMmoommBrowserExplorationClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserExplorationClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    const execute = async <T extends z.ZodTypeAny>(params: {
        commandName: 'mmoomm.exploration.scan' | 'mmoomm.exploration.journal'
        operationId: string
        payload: Record<string, unknown>
        resultSchema: T
    }): Promise<z.infer<T>> => {
        if (disposed) throw new Error('EXPLORATION_CLIENT_DISPOSED')
        const operationId = uuidV7Schema.parse(params.operationId)
        const controller = new AbortController()
        controllers.add(controller)
        try {
            const response = await requestPlayCanvasWidgetApi(
                '/api/v1',
                applicationId,
                {
                    method: 'POST',
                    path: '/mmoomm/commands',
                    query: { widgetId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) },
                    idempotencyKey: operationId,
                    body: {
                        contractVersion: 1,
                        operationId,
                        scope: 'runtime',
                        commandName: params.commandName,
                        payload: params.payload
                    }
                },
                controller.signal
            )
            if (disposed) throw new Error('EXPLORATION_CLIENT_DISPOSED')
            const parsed = commandResponseSchema.safeParse(response)
            if (!parsed.success || parsed.data.operationId !== operationId) throw new Error('EXPLORATION_RESPONSE_INVALID')
            const result = params.resultSchema.safeParse(parsed.data.result)
            if (!result.success) throw new Error('EXPLORATION_RESPONSE_INVALID')
            return result.data
        } finally {
            controllers.delete(controller)
        }
    }

    return {
        scan: (operationId) =>
            execute({
                commandName: 'mmoomm.exploration.scan',
                operationId,
                payload: {},
                resultSchema: scanResultSchema
            }),
        loadJournal: async (operationId, limit) => {
            const safeLimit = z.number().int().min(1).max(100).parse(limit)
            const result = await execute({
                commandName: 'mmoomm.exploration.journal',
                operationId,
                payload: { limit: safeLimit },
                resultSchema: journalResponseSchema
            })
            return result.journal
        },
        createOperationId: () => generateUuidV7(),
        dispose: () => {
            if (disposed) return
            disposed = true
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }
}
