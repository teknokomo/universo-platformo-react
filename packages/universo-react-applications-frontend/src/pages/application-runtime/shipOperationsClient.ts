import { generateUuidV7 } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

const uuidV7Schema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)

export type MmoommBrowserShipOperationsCommandName =
    | 'mmoomm.ship.operations.snapshot'
    | 'mmoomm.ship.inventory.transfer'
    | 'mmoomm.ship.fitting.preview'
    | 'mmoomm.ship.fitting.apply'
    | 'mmoomm.ship.fitting.preset.save'
    | 'mmoomm.ship.fitting.preset.apply'

const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u)
const fittingAssignmentsSchema = z
    .array(z.object({ slotCode: codeSchema, itemCode: codeSchema.nullable() }).strict())
    .min(1)
    .max(16)
    .refine((assignments) => new Set(assignments.map(({ slotCode }) => slotCode)).size === assignments.length)

const payloadSchemas = {
    'mmoomm.ship.operations.snapshot': z.object({ shipId: uuidV7Schema.optional() }).strict(),
    'mmoomm.ship.inventory.transfer': z
        .object({
            shipId: uuidV7Schema.optional(),
            stationId: uuidV7Schema,
            direction: z.enum(['to_ship', 'to_station']),
            itemCode: codeSchema,
            quantity: z.number().int().min(1).max(1_000_000)
        })
        .strict(),
    'mmoomm.ship.fitting.preview': z.object({ shipId: uuidV7Schema.optional(), assignments: fittingAssignmentsSchema }).strict(),
    'mmoomm.ship.fitting.apply': z.object({ shipId: uuidV7Schema.optional(), assignments: fittingAssignmentsSchema }).strict(),
    'mmoomm.ship.fitting.preset.save': z
        .object({ shipId: uuidV7Schema.optional(), name: z.string().trim().min(1).max(80), assignments: fittingAssignmentsSchema })
        .strict(),
    'mmoomm.ship.fitting.preset.apply': z.object({ shipId: uuidV7Schema.optional(), presetId: uuidV7Schema }).strict()
} satisfies Record<MmoommBrowserShipOperationsCommandName, z.ZodType<Record<string, unknown>>>

const commandBaseSchema = {
    contractVersion: z.literal(1),
    operationId: uuidV7Schema,
    scope: z.literal('runtime')
} as const

const commandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            ...commandBaseSchema,
            commandName: z.literal('mmoomm.ship.operations.snapshot'),
            payload: payloadSchemas['mmoomm.ship.operations.snapshot']
        })
        .strict(),
    z
        .object({
            ...commandBaseSchema,
            commandName: z.literal('mmoomm.ship.inventory.transfer'),
            payload: payloadSchemas['mmoomm.ship.inventory.transfer']
        })
        .strict(),
    z
        .object({
            ...commandBaseSchema,
            commandName: z.literal('mmoomm.ship.fitting.preview'),
            payload: payloadSchemas['mmoomm.ship.fitting.preview']
        })
        .strict(),
    z
        .object({
            ...commandBaseSchema,
            commandName: z.literal('mmoomm.ship.fitting.apply'),
            payload: payloadSchemas['mmoomm.ship.fitting.apply']
        })
        .strict(),
    z
        .object({
            ...commandBaseSchema,
            commandName: z.literal('mmoomm.ship.fitting.preset.save'),
            payload: payloadSchemas['mmoomm.ship.fitting.preset.save']
        })
        .strict(),
    z
        .object({
            ...commandBaseSchema,
            commandName: z.literal('mmoomm.ship.fitting.preset.apply'),
            payload: payloadSchemas['mmoomm.ship.fitting.preset.apply']
        })
        .strict()
])

export type MmoommBrowserShipOperationsCommand = z.infer<typeof commandSchema>

export interface MmoommBrowserShipOperationsClient {
    execute(command: MmoommBrowserShipOperationsCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

export const createMmoommBrowserShipOperationsClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserShipOperationsClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('SHIP_OPERATIONS_CLIENT_DISPOSED')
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
                if (disposed) throw new Error('SHIP_OPERATIONS_CLIENT_DISPOSED')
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
