import { generateUuidV7, uuidV7Schema } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

export type MmoommBrowserLogisticsCommand =
    | Readonly<{
          contractVersion: 1
          operationId: string
          scope: 'runtime'
          commandName: 'mmoomm.logistics.snapshot'
          payload: Readonly<Record<never, never>>
      }>
    | Readonly<{
          contractVersion: 1
          operationId: string
          scope: 'runtime'
          commandName: 'mmoomm.logistics.update'
          payload: Readonly<{
              expectedRevision: number
              change: Readonly<
                  | {
                        type: 'reserve'
                        destinationLocationId: string
                        cargo: readonly Readonly<{ itemId: string; unitId: string; quantity: number }>[]
                    }
                  | { type: 'dispatch' | 'deliver' | 'cancel'; shipmentId: string }
              >
          }>
      }>

export interface MmoommBrowserLogisticsClient {
    execute(command: MmoommBrowserLogisticsCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const UUID_V7_FRAGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu
const containsControlCharacter = (value: string): boolean =>
    [...value].some((character) => {
        const codePoint = character.codePointAt(0)
        return codePoint !== undefined && (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f))
    })
const codeSchema = z.string().min(1).max(128).regex(CODE_PATTERN)
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const positiveQuantitySchema = z.number().int().min(1).max(1_000_000_000)
const displayNameSchema = z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((value) => !UUID_V7_FRAGMENT.test(value) && !containsControlCharacter(value))
const localizedNameSchema = z.object({ en: displayNameSchema, ru: displayNameSchema }).strict()
const logisticsChangeSchema = z.discriminatedUnion('type', [
    z
        .object({
            type: z.literal('reserve'),
            destinationLocationId: uuidV7Schema,
            cargo: z
                .array(z.object({ itemId: codeSchema, unitId: codeSchema, quantity: positiveQuantitySchema }).strict())
                .min(1)
                .max(64)
        })
        .strict(),
    z.object({ type: z.literal('dispatch'), shipmentId: uuidV7Schema }).strict(),
    z.object({ type: z.literal('deliver'), shipmentId: uuidV7Schema }).strict(),
    z.object({ type: z.literal('cancel'), shipmentId: uuidV7Schema }).strict()
])
const logisticsCommandSchema = z.discriminatedUnion('commandName', [
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.logistics.snapshot'),
            payload: z.object({}).strict()
        })
        .strict(),
    z
        .object({
            contractVersion: z.literal(1),
            operationId: uuidV7Schema,
            scope: z.literal('runtime'),
            commandName: z.literal('mmoomm.logistics.update'),
            payload: z.object({ expectedRevision: revisionSchema, change: logisticsChangeSchema }).strict()
        })
        .strict()
])

const logisticsSnapshotSchema = z
    .object({
        kind: z.literal('snapshot'),
        revision: revisionSchema,
        reconnectRequired: z.boolean(),
        carrier: z.object({ name: localizedNameSchema, capacityUnits: positiveQuantitySchema }).strict(),
        source: z.object({ name: localizedNameSchema }).strict(),
        destinations: z.array(z.object({ locationId: uuidV7Schema, code: codeSchema, name: localizedNameSchema }).strict()).max(256),
        inventory: z
            .array(
                z
                    .object({
                        itemId: codeSchema,
                        unitId: codeSchema,
                        name: localizedNameSchema,
                        unitName: localizedNameSchema,
                        quantity: z.number().int().min(0).max(1_000_000_000),
                        capacityUnitsPerUnit: positiveQuantitySchema
                    })
                    .strict()
            )
            .max(512),
        shipments: z
            .array(
                z
                    .object({
                        shipmentId: uuidV7Schema,
                        status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
                        sourceName: localizedNameSchema,
                        destinationName: localizedNameSchema,
                        cargo: z
                            .array(
                                z
                                    .object({
                                        itemId: codeSchema,
                                        unitId: codeSchema,
                                        name: localizedNameSchema,
                                        unitName: localizedNameSchema,
                                        quantity: positiveQuantitySchema
                                    })
                                    .strict()
                            )
                            .min(1)
                            .max(64),
                        capacityUnits: positiveQuantitySchema
                    })
                    .strict()
            )
            .max(512)
    })
    .strict()
const logisticsUpdateResultSchema = z.union([
    z
        .object({
            kind: z.literal('updated'),
            shipmentId: uuidV7Schema,
            status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
            revision: revisionSchema.min(1),
            changed: z.literal(true),
            replayed: z.literal(false)
        })
        .strict(),
    z
        .object({
            kind: z.literal('updated'),
            shipmentId: uuidV7Schema,
            status: z.enum(['reserved', 'in_transit', 'delivered', 'cancelled']),
            revision: revisionSchema.min(1),
            changed: z.literal(false),
            replayed: z.literal(true)
        })
        .strict()
])
const commandResponseSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        status: z.literal('completed'),
        result: z.unknown()
    })
    .strict()

export const createMmoommBrowserLogisticsClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserLogisticsClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('LOGISTICS_CLIENT_DISPOSED')
            const command = logisticsCommandSchema.parse(input)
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
                if (disposed) throw new Error('LOGISTICS_CLIENT_DISPOSED')
                const parsed = commandResponseSchema.safeParse(response)
                if (!parsed.success || parsed.data.operationId !== command.operationId) {
                    throw new Error('LOGISTICS_RESPONSE_INVALID')
                }
                const resultSchema =
                    command.commandName === 'mmoomm.logistics.snapshot' ? logisticsSnapshotSchema : logisticsUpdateResultSchema
                if (!resultSchema.safeParse(parsed.data.result).success) throw new Error('LOGISTICS_RESPONSE_INVALID')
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
