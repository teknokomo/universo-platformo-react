import { uuidV7Schema } from '@universo-react/types'
import { z } from 'zod'

const MAX_ORDER_QUANTITY = 1_000_000
export const MMOOMM_MARKET_PRICE_UNITS_PER_CURRENCY_UNIT = 1_000
export const MMOOMM_MARKET_CODE = 'SOL'
const safeIntegerSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger)
const itemCodeSchema = z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u)

export const marketOrderPayloadSchemas = {
    'mmoomm.market.orderbook.snapshot': z
        .object({
            itemCode: itemCodeSchema.optional(),
            accountType: z.enum(['player', 'organization']),
            organizationId: uuidV7Schema.optional()
        })
        .strict()
        .refine((value) => (value.accountType === 'organization') === Boolean(value.organizationId), {
            message: 'Organization market snapshots require an organization ID; player snapshots must not provide one.'
        }),
    'mmoomm.market.order.place': z
        .object({
            accountType: z.enum(['player', 'organization']),
            organizationId: uuidV7Schema.optional(),
            side: z.enum(['buy', 'sell']),
            itemCode: itemCodeSchema,
            quantity: z.number().int().min(1).max(MAX_ORDER_QUANTITY).refine(Number.isSafeInteger),
            limitPriceUnits: safeIntegerSchema
        })
        .strict()
        .refine((value) => (value.accountType === 'organization') === Boolean(value.organizationId), {
            message: 'Organization orders require an organization ID; player orders must not provide one.'
        }),
    'mmoomm.market.order.cancel': z.object({ orderId: uuidV7Schema }).strict()
} as const

export type MmoommMarketOrderCommandName = keyof typeof marketOrderPayloadSchemas

export const MMOOMM_MARKET_ORDER_COMMAND_NAMES = Object.freeze(Object.keys(marketOrderPayloadSchemas) as MmoommMarketOrderCommandName[])
