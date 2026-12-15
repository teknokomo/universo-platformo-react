import { generateUuidV7 } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

const uuidV7Schema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
const localizedNameSchema = z.object({ en: z.string().trim().min(1).max(256), ru: z.string().trim().min(1).max(256) }).strict()
const worldSchema = z
    .object({
        id: uuidV7Schema,
        code: z.string().trim().min(1).max(64),
        name: localizedNameSchema,
        isCurrent: z.boolean()
    })
    .strict()
const transferSchema = z
    .object({
        id: uuidV7Schema,
        sourceGateId: uuidV7Schema,
        destinationGateId: uuidV7Schema,
        status: z.enum(['reserved', 'committed', 'recovering'])
    })
    .strict()
const gateSchema = z
    .object({
        id: uuidV7Schema,
        name: localizedNameSchema,
        routeCode: z.string().trim().min(1).max(64),
        destinationGateId: uuidV7Schema,
        destinationWorldId: uuidV7Schema,
        destinationWorldName: localizedNameSchema,
        distance: z.number().finite().min(0).max(300_000),
        interactionRange: z.number().finite().positive().max(300_000),
        inRange: z.boolean()
    })
    .strict()
const navigationBaseSchema = {
    shipName: localizedNameSchema,
    currentWorld: worldSchema,
    worlds: z.array(worldSchema).min(1).max(64),
    activeTransfer: transferSchema.nullable(),
    hasPilotControl: z.boolean()
}
const navigationResultSchema = z.discriminatedUnion('status', [
    z.object({ status: z.literal('ship_required'), worlds: z.array(worldSchema).min(1).max(64), gates: z.tuple([]) }).strict(),
    z.object({ ...navigationBaseSchema, status: z.literal('session_unavailable'), gates: z.tuple([]) }).strict(),
    z.object({ ...navigationBaseSchema, status: z.literal('ready'), gates: z.array(gateSchema).max(256) }).strict()
])
const navigationResponseSchema = z
    .object({ contractVersion: z.literal(1), operationId: uuidV7Schema, status: z.literal('completed'), result: navigationResultSchema })
    .strict()
const transferResultSchema = z
    .object({
        transferId: uuidV7Schema,
        shipId: uuidV7Schema,
        status: z.enum(['reserved', 'committed', 'recovering', 'arrived', 'cancelled']),
        sourceWorldId: uuidV7Schema.optional(),
        sourceGateId: uuidV7Schema.optional(),
        destinationWorldId: uuidV7Schema.optional(),
        destinationGateId: uuidV7Schema.optional()
    })
    .strict()
const transferResponseSchema = z
    .object({ contractVersion: z.literal(1), operationId: uuidV7Schema, status: z.literal('completed'), result: transferResultSchema })
    .strict()

export type MmoommBrowserNavigationResult = z.infer<typeof navigationResultSchema>
export type MmoommBrowserGateTransferResult = z.infer<typeof transferResultSchema>

export interface MmoommBrowserNavigationClient {
    snapshot(operationId: string): Promise<MmoommBrowserNavigationResult>
    reserve(input: { operationId: string; sourceGateId: string; destinationGateId: string }): Promise<MmoommBrowserGateTransferResult>
    commit(input: { operationId: string; transferId: string }): Promise<MmoommBrowserGateTransferResult>
    recover(input: { operationId: string; transferId: string }): Promise<MmoommBrowserGateTransferResult>
    arrive(input: { operationId: string; transferId: string }): Promise<MmoommBrowserGateTransferResult>
    cancel(input: { operationId: string; transferId: string }): Promise<MmoommBrowserGateTransferResult>
    createOperationId(): string
    dispose(): void
}

export const createMmoommBrowserNavigationClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserNavigationClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    const execute = async <T extends z.ZodTypeAny>(input: {
        commandName:
            | 'mmoomm.navigation.snapshot'
            | 'mmoomm.gate.reserve'
            | 'mmoomm.gate.commit'
            | 'mmoomm.gate.recover'
            | 'mmoomm.gate.arrive'
            | 'mmoomm.gate.cancel'
        operationId: string
        payload: Record<string, string>
        responseSchema: T
    }): Promise<z.infer<T>> => {
        if (disposed) throw new Error('NAVIGATION_CLIENT_DISPOSED')
        const operationId = uuidV7Schema.parse(input.operationId)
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
                        commandName: input.commandName,
                        payload: input.payload
                    }
                },
                controller.signal
            )
            if (disposed) throw new Error('NAVIGATION_CLIENT_DISPOSED')
            const parsed = input.responseSchema.safeParse(response)
            if (!parsed.success || parsed.data.operationId !== operationId) throw new Error('NAVIGATION_RESPONSE_INVALID')
            return parsed.data.result
        } finally {
            controllers.delete(controller)
        }
    }

    const executeTransfer = (input: {
        commandName: 'mmoomm.gate.reserve' | 'mmoomm.gate.commit' | 'mmoomm.gate.recover' | 'mmoomm.gate.arrive' | 'mmoomm.gate.cancel'
        operationId: string
        payload: Record<string, string>
    }): Promise<MmoommBrowserGateTransferResult> => execute({ ...input, responseSchema: transferResponseSchema })

    return {
        snapshot: (operationId) =>
            execute({
                commandName: 'mmoomm.navigation.snapshot',
                operationId,
                payload: {},
                responseSchema: navigationResponseSchema
            }),
        reserve: ({ operationId, sourceGateId, destinationGateId }) =>
            executeTransfer({
                commandName: 'mmoomm.gate.reserve',
                operationId,
                payload: {
                    sourceGateId: uuidV7Schema.parse(sourceGateId),
                    destinationGateId: uuidV7Schema.parse(destinationGateId)
                }
            }),
        commit: ({ operationId, transferId }) =>
            executeTransfer({ commandName: 'mmoomm.gate.commit', operationId, payload: { transferId: uuidV7Schema.parse(transferId) } }),
        recover: ({ operationId, transferId }) =>
            executeTransfer({ commandName: 'mmoomm.gate.recover', operationId, payload: { transferId: uuidV7Schema.parse(transferId) } }),
        arrive: ({ operationId, transferId }) =>
            executeTransfer({ commandName: 'mmoomm.gate.arrive', operationId, payload: { transferId: uuidV7Schema.parse(transferId) } }),
        cancel: ({ operationId, transferId }) =>
            executeTransfer({ commandName: 'mmoomm.gate.cancel', operationId, payload: { transferId: uuidV7Schema.parse(transferId) } }),
        createOperationId: () => generateUuidV7(),
        dispose: () => {
            if (disposed) return
            disposed = true
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }
}
