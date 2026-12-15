import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

export type MmoommBrowserMissionCommandName =
    | 'mmoomm.mission.list'
    | 'mmoomm.mission.accept'
    | 'mmoomm.mission.decline'
    | 'mmoomm.mission.refresh'
    | 'mmoomm.mission.claim'
    | 'mmoomm.mission.abandon'

export type MmoommBrowserMissionCommand = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime'
    commandName: MmoommBrowserMissionCommandName
    payload: Record<string, unknown>
}>

export interface MmoommBrowserMissionClient {
    execute(command: MmoommBrowserMissionCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

const missionCodeSchema = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9._-]*$/u)

const missionCommandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.mission.list'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.mission.accept'),
            payload: z.object({ missionCode: missionCodeSchema }).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.mission.decline'),
            payload: z
                .object({ missionCode: missionCodeSchema, expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })
                .strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.mission.refresh'),
            payload: z.object({ missionCode: missionCodeSchema }).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.mission.claim'),
            payload: z.object({ missionCode: missionCodeSchema }).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.mission.abandon'),
            payload: z
                .object({ missionCode: missionCodeSchema, expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })
                .strict()
        })
        .strict()
])

const commandResponseSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        status: z.literal('completed'),
        result: z.record(z.string().min(1).max(64), z.unknown())
    })
    .strict()

export const createMmoommBrowserMissionClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserMissionClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)

    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('MISSION_CLIENT_DISPOSED')
            const command = missionCommandSchema.parse(input)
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
                        idempotencyKey: command.operationId,
                        body: command
                    },
                    controller.signal
                )
                if (disposed) throw new Error('MISSION_CLIENT_DISPOSED')
                const parsed = commandResponseSchema.safeParse(response)
                if (!parsed.success || parsed.data.operationId !== command.operationId) {
                    throw new Error('MISSION_RESPONSE_INVALID')
                }
                return parsed.data
            } finally {
                controllers.delete(controller)
            }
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
