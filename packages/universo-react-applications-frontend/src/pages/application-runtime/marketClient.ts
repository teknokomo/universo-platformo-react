import { uuidV7Schema } from '@universo-react/types'
import { generateUuidV7 } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

export type MmoommBrowserMarketCommandName = 'mmoomm.market.orderbook.snapshot' | 'mmoomm.market.order.place' | 'mmoomm.market.order.cancel'

export type MmoommBrowserMarketCommand = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime'
    commandName: MmoommBrowserMarketCommandName
    payload: Record<string, unknown>
}>

export interface MmoommBrowserMarketClient {
    execute(command: MmoommBrowserMarketCommand): Promise<unknown>
    createOperationId(): string
    loadPendingMutation(): unknown
    persistPendingMutation(command: MmoommBrowserMarketCommand): void
    clearPendingMutation(): void
    dispose(): void
}

const itemCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u)
const positiveSafeIntegerSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger)
const nonnegativeSafeIntegerSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger)
const marketCurrencyCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/u)

const marketCommandSchemas = {
    'mmoomm.market.orderbook.snapshot': z
        .object({
            itemCode: itemCodeSchema.optional(),
            accountType: z.enum(['player', 'organization']),
            organizationId: uuidV7Schema.optional()
        })
        .strict()
        .refine((value) => (value.accountType === 'organization') === Boolean(value.organizationId)),
    'mmoomm.market.order.place': z
        .object({
            accountType: z.enum(['player', 'organization']),
            organizationId: uuidV7Schema.optional(),
            side: z.enum(['buy', 'sell']),
            itemCode: itemCodeSchema,
            quantity: z.number().int().min(1).max(1_000_000).refine(Number.isSafeInteger),
            limitPriceUnits: positiveSafeIntegerSchema
        })
        .strict()
        .refine((value) => (value.accountType === 'organization') === Boolean(value.organizationId)),
    'mmoomm.market.order.cancel': z.object({ orderId: uuidV7Schema }).strict()
} satisfies Record<MmoommBrowserMarketCommandName, z.ZodType>

const commandSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        scope: z.literal('runtime'),
        commandName: z.enum(['mmoomm.market.orderbook.snapshot', 'mmoomm.market.order.place', 'mmoomm.market.order.cancel']),
        payload: z.record(z.string().min(1).max(64), z.unknown())
    })
    .strict()

const parsePendingMutation = (value: unknown): MmoommBrowserMarketCommand => {
    const parsed = commandSchema.safeParse(value)
    if (!parsed.success || parsed.data.commandName === 'mmoomm.market.orderbook.snapshot') {
        throw new TypeError('Invalid pending market mutation.')
    }
    const payload = marketCommandSchemas[parsed.data.commandName].safeParse(parsed.data.payload)
    if (!payload.success) throw new TypeError('Invalid pending market mutation payload.')
    return parsed.data
}

const requirePendingStorage = (actorUserId: string | null): Storage => {
    if (!actorUserId || typeof window === 'undefined') throw new Error('MARKET_PENDING_STORAGE_UNAVAILABLE')
    return window.localStorage
}

const commandResponseSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        status: z.literal('completed'),
        result: z.record(z.string().min(1).max(64), z.unknown())
    })
    .strict()

const marketOrderFillResponseSchema = z
    .object({
        restingOrderId: uuidV7Schema,
        quantity: positiveSafeIntegerSchema,
        priceUnits: positiveSafeIntegerSchema,
        totalPriceUnits: positiveSafeIntegerSchema
    })
    .strict()
    .superRefine((fill, context) => {
        if (!Number.isSafeInteger(fill.quantity * fill.priceUnits) || fill.quantity * fill.priceUnits !== fill.totalPriceUnits) {
            context.addIssue({ code: 'custom', path: ['totalPriceUnits'], message: 'Fill total must equal price times quantity' })
        }
    })

const rawMarketPlaceResponseSchema = z
    .object({
        marketCode: z.literal('SOL'),
        currencyCode: marketCurrencyCodeSchema,
        type: z.literal('place'),
        operationId: uuidV7Schema,
        orderId: uuidV7Schema,
        status: z.enum(['open', 'partially_filled', 'filled']),
        filledQuantity: nonnegativeSafeIntegerSchema,
        remainingQuantity: nonnegativeSafeIntegerSchema,
        fills: z.array(marketOrderFillResponseSchema).max(256),
        releasedMoneyUnits: nonnegativeSafeIntegerSchema
    })
    .strict()
    .superRefine((result, context) => {
        const fillQuantity = result.fills.reduce((total, fill) => total + fill.quantity, 0)
        if (!Number.isSafeInteger(fillQuantity) || fillQuantity !== result.filledQuantity) {
            context.addIssue({ code: 'custom', path: ['filledQuantity'], message: 'Filled quantity must equal fill quantities' })
        }
        if (
            (result.status === 'filled' && result.remainingQuantity !== 0) ||
            (result.status === 'open' && (result.filledQuantity !== 0 || result.remainingQuantity === 0)) ||
            (result.status === 'partially_filled' && (result.filledQuantity === 0 || result.remainingQuantity === 0))
        ) {
            context.addIssue({ code: 'custom', path: ['status'], message: 'Placement status does not match its quantities' })
        }
    })

const rawMarketCancelResponseSchema = z
    .object({
        marketCode: z.literal('SOL'),
        currencyCode: marketCurrencyCodeSchema,
        type: z.literal('cancel'),
        operationId: uuidV7Schema,
        orderId: uuidV7Schema,
        side: z.enum(['buy', 'sell']),
        cancelledQuantity: positiveSafeIntegerSchema,
        releasedMoneyUnits: nonnegativeSafeIntegerSchema,
        releasedItemQuantity: nonnegativeSafeIntegerSchema
    })
    .strict()
    .superRefine((result, context) => {
        if (
            (result.side === 'buy' && (result.releasedItemQuantity !== 0 || result.releasedMoneyUnits === 0)) ||
            (result.side === 'sell' && (result.releasedMoneyUnits !== 0 || result.releasedItemQuantity !== result.cancelledQuantity))
        ) {
            context.addIssue({ code: 'custom', path: ['side'], message: 'Released escrow does not match order side' })
        }
    })

export const createMmoommBrowserMarketClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
    actorUserId?: string | null
}): MmoommBrowserMarketClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const actorUserId = options.actorUserId ?? null
    const pendingMutationKey = [
        'universo',
        'mmoomm',
        'market-pending',
        'v1',
        applicationId,
        options.workspaceId ?? 'global',
        widgetId,
        actorUserId ?? 'unauthenticated'
    ].join(':')
    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('MARKET_CLIENT_DISPOSED')
            const command = commandSchema.parse(input)
            const payload = marketCommandSchemas[command.commandName].safeParse(command.payload)
            if (!payload.success) throw new Error('MARKET_COMMAND_INVALID')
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
                if (disposed) throw new Error('MARKET_CLIENT_DISPOSED')
                const parsed = commandResponseSchema.safeParse(response)
                if (parsed.success && parsed.data.operationId === command.operationId) {
                    if (command.commandName === 'mmoomm.market.orderbook.snapshot') return parsed.data
                    if (command.commandName === 'mmoomm.market.order.place') {
                        const result = rawMarketPlaceResponseSchema.safeParse(parsed.data.result)
                        if (
                            result.success &&
                            result.data.operationId === command.operationId &&
                            result.data.filledQuantity + result.data.remainingQuantity === command.payload.quantity
                        ) {
                            return parsed.data
                        }
                    } else if (command.commandName === 'mmoomm.market.order.cancel') {
                        const result = rawMarketCancelResponseSchema.safeParse(parsed.data.result)
                        if (
                            result.success &&
                            result.data.operationId === command.operationId &&
                            result.data.orderId === command.payload.orderId
                        ) {
                            return parsed.data
                        }
                    }
                }
                if (command.commandName === 'mmoomm.market.orderbook.snapshot') {
                    const snapshot = z.record(z.string().min(1).max(64), z.unknown()).safeParse(response)
                    const envelopeKeys = ['contractVersion', 'operationId', 'status', 'result']
                    if (snapshot.success && !envelopeKeys.some((key) => Object.prototype.hasOwnProperty.call(snapshot.data, key))) {
                        return {
                            contractVersion: 1,
                            operationId: command.operationId,
                            status: 'completed',
                            result: snapshot.data
                        }
                    }
                } else if (command.commandName === 'mmoomm.market.order.place') {
                    const result = rawMarketPlaceResponseSchema.safeParse(response)
                    if (
                        result.success &&
                        result.data.operationId === command.operationId &&
                        result.data.filledQuantity + result.data.remainingQuantity === command.payload.quantity
                    ) {
                        return {
                            contractVersion: 1,
                            operationId: command.operationId,
                            status: 'completed',
                            result: result.data
                        }
                    }
                } else if (command.commandName === 'mmoomm.market.order.cancel') {
                    const result = rawMarketCancelResponseSchema.safeParse(response)
                    if (
                        result.success &&
                        result.data.operationId === command.operationId &&
                        result.data.orderId === command.payload.orderId
                    ) {
                        return {
                            contractVersion: 1,
                            operationId: command.operationId,
                            status: 'completed',
                            result: result.data
                        }
                    }
                }
                throw new Error('MARKET_RESPONSE_INVALID')
            } finally {
                controllers.delete(controller)
            }
        },
        createOperationId: () => generateUuidV7(),
        loadPendingMutation: () => {
            const serialized = requirePendingStorage(actorUserId).getItem(pendingMutationKey)
            if (serialized === null) return null
            let value: unknown
            try {
                value = JSON.parse(serialized)
            } catch {
                throw new TypeError('Invalid serialized pending market mutation.')
            }
            return parsePendingMutation(value)
        },
        persistPendingMutation: (input) => {
            const command = parsePendingMutation(input)
            requirePendingStorage(actorUserId).setItem(pendingMutationKey, JSON.stringify(command))
        },
        clearPendingMutation: () => {
            requirePendingStorage(actorUserId).removeItem(pendingMutationKey)
        },
        dispose: () => {
            if (disposed) return
            disposed = true
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }
}
