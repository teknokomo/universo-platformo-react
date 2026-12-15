import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

export type MmoommBrowserOnboardingCommandName = 'mmoomm.onboarding.snapshot' | 'mmoomm.onboarding.update'

export type MmoommBrowserOnboardingCommand = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime'
    commandName: MmoommBrowserOnboardingCommandName
    payload: Record<string, unknown>
}>

export interface MmoommBrowserOnboardingClient {
    execute(command: MmoommBrowserOnboardingCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)
const settingsSchema = z
    .object({
        locale: z.enum(['en', 'ru']),
        theme: z.enum(['system', 'light', 'dark']),
        cameraSensitivity: z.number().int().min(25).max(200)
    })
    .strict()

const changeSchema = z.discriminatedUnion('type', [
    z
        .object({
            type: z.literal('select-start'),
            avatarCode: codeSchema,
            shipModelCode: codeSchema,
            worldCode: codeSchema
        })
        .strict(),
    z.object({ type: z.literal('training-resume') }).strict(),
    z.object({ type: z.literal('training-skip') }).strict(),
    z.object({ type: z.literal('training-replay') }).strict(),
    z.object({ type: z.literal('training-complete-step'), stepId: codeSchema }).strict(),
    z.object({ type: z.literal('settings-update'), settings: settingsSchema }).strict()
])

const commandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.onboarding.snapshot'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.onboarding.update'),
            payload: z
                .object({
                    expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
                    change: changeSchema
                })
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

export const createMmoommBrowserOnboardingClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserOnboardingClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)

    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('ONBOARDING_CLIENT_DISPOSED')
            const command = commandSchema.parse(input)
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
                if (disposed) throw new Error('ONBOARDING_CLIENT_DISPOSED')
                const parsed = commandResponseSchema.safeParse(response)
                if (!parsed.success || parsed.data.operationId !== command.operationId) {
                    throw new Error('ONBOARDING_RESPONSE_INVALID')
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
