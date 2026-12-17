import { generateUuidV7 } from '@universo-react/utils'
import type { PlayCanvasWidgetHostCapabilities } from '@universo-react/playcanvas-host'
import { z } from 'zod'

export type MmoommBrowserRemoteFactoryCommandName =
    | 'mmoomm.remote-factory.snapshot'
    | 'mmoomm.remote-factory.initialize'
    | 'mmoomm.remote-factory.operate'

export type MmoommBrowserRemoteFactoryCommand = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime'
    commandName: MmoommBrowserRemoteFactoryCommandName
    payload: Record<string, unknown>
}>

export interface MmoommBrowserRemoteFactoryClient {
    execute(command: MmoommBrowserRemoteFactoryCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

const uuidV7Schema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
const identifierSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)
const quantitySchema = z.number().int().min(0).max(1_000_000_000)
const positiveQuantitySchema = quantitySchema.min(1)
const operationBase = { factoryId: uuidV7Schema, expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }
const supplySchema = z
    .object({
        resources: z.record(identifierSchema, quantitySchema).optional(),
        powerUnits: quantitySchema.optional(),
        fuelUnits: quantitySchema.optional()
    })
    .strict()
const operatePayloadSchema = z.discriminatedUnion('type', [
    z.object({ ...operationBase, type: z.literal('enqueue'), cycles: positiveQuantitySchema }).strict(),
    z.object({ ...operationBase, type: z.literal('start') }).strict(),
    z.object({ ...operationBase, type: z.literal('pause') }).strict(),
    z.object({ ...operationBase, type: z.literal('resume'), supply: supplySchema.optional() }).strict(),
    z.object({ ...operationBase, type: z.literal('recover'), supply: supplySchema.optional() }).strict(),
    z.object({ ...operationBase, type: z.literal('restart'), supply: supplySchema.optional() }).strict(),
    z.object({ ...operationBase, type: z.literal('collect'), units: positiveQuantitySchema }).strict()
])
const commandSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        scope: z.literal('runtime'),
        commandName: z.enum(['mmoomm.remote-factory.snapshot', 'mmoomm.remote-factory.initialize', 'mmoomm.remote-factory.operate']),
        payload: z.record(z.string().min(1).max(64), z.unknown())
    })
    .strict()

const validatePayload = (command: MmoommBrowserRemoteFactoryCommand): void => {
    if (command.commandName === 'mmoomm.remote-factory.snapshot') z.object({}).strict().parse(command.payload)
    if (command.commandName === 'mmoomm.remote-factory.initialize') {
        z.object({ siteId: uuidV7Schema }).strict().parse(command.payload)
    }
    if (command.commandName === 'mmoomm.remote-factory.operate') operatePayloadSchema.parse(command.payload)
}

export const createMmoommBrowserRemoteFactoryClient = (options: {
    data: PlayCanvasWidgetHostCapabilities['data']
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserRemoteFactoryClient => {
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('REMOTE_FACTORY_CLIENT_DISPOSED')
            const command = commandSchema.parse(input)
            validatePayload(command)
            const controller = new AbortController()
            controllers.add(controller)
            try {
                const response = await options.data.request(
                    {
                        method: 'POST',
                        path: '/mmoomm/commands',
                        query: { widgetId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) },
                        idempotencyKey: command.operationId,
                        body: command
                    },
                    controller.signal
                )
                if (disposed) throw new Error('REMOTE_FACTORY_CLIENT_DISPOSED')
                return response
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
