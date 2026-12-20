import {
    marketPolicyCommandFingerprint,
    validateMarketPolicyTransition,
    type MarketPolicyState
} from '../../services/runtimeMmoommMarketOrderBookValidation'

const ids = {
    actor: '019c1000-0000-7000-8000-000000000001',
    organization: '019c1000-0000-7000-8000-000000000002',
    otherActor: '019c1000-0000-7000-8000-000000000003',
    orderA: '019c1000-0000-7000-8000-000000000010',
    orderB: '019c1000-0000-7000-8000-000000000020',
    operation: '019c1000-0000-7000-8000-000000000030',
    newOrder: '019c1000-0000-7000-8000-000000000040'
} as const

const nowMs = 1_800_000_000_000
const actorScope = { kind: 'player' as const, key: `player:${ids.actor}` }
const organizationScope = { kind: 'organization' as const, key: `organization:${ids.organization}` }

const makePlaceTransition = () => {
    const command = {
        type: 'place' as const,
        operationId: ids.operation,
        side: 'buy' as const,
        itemCode: 'ORE',
        quantity: 5,
        limitPriceUnits: 1_000
    }
    const before: MarketPolicyState = {
        bookScopeKey: 'market:sol:CREDITS',
        revision: 0,
        nextSequence: 3,
        lastTransitionAtMs: nowMs - 1,
        orders: [
            {
                orderId: ids.orderA,
                accountScope: organizationScope,
                side: 'sell',
                itemCode: 'ORE',
                originalQuantity: 3,
                remainingQuantity: 3,
                limitPriceUnits: 900,
                createdAtMs: nowMs - 20,
                sequence: 1
            },
            {
                orderId: ids.orderB,
                accountScope: organizationScope,
                side: 'sell',
                itemCode: 'ORE',
                originalQuantity: 5,
                remainingQuantity: 5,
                limitPriceUnits: 950,
                createdAtMs: nowMs - 10,
                sequence: 2
            }
        ],
        operations: []
    }
    const result = {
        type: 'place',
        operationId: ids.operation,
        orderId: ids.newOrder,
        status: 'filled',
        filledQuantity: 5,
        remainingQuantity: 0,
        fills: [
            { restingOrderId: ids.orderA, quantity: 3, priceUnits: 900, totalPriceUnits: 2_700 },
            { restingOrderId: ids.orderB, quantity: 2, priceUnits: 950, totalPriceUnits: 1_900 }
        ],
        releasedMoneyUnits: 400
    }
    const after: MarketPolicyState = {
        ...before,
        revision: 1,
        nextSequence: 4,
        lastTransitionAtMs: nowMs,
        orders: [{ ...before.orders[1], remainingQuantity: 3 }],
        operations: [
            {
                operationId: ids.operation,
                accountScope: actorScope,
                fingerprint: marketPolicyCommandFingerprint(command),
                result,
                occurredAtMs: nowMs,
                revision: 1
            }
        ]
    }
    const effects = [
        { type: 'reserve_buy_money', orderId: ids.newOrder, accountScope: actorScope, amountUnits: 5_000 },
        {
            type: 'settle_fill',
            makerOrderId: ids.orderA,
            takerOrderId: ids.newOrder,
            buyerAccountScope: actorScope,
            sellerAccountScope: organizationScope,
            itemCode: 'ORE',
            quantity: 3,
            priceUnits: 900,
            totalPriceUnits: 2_700,
            buyerEscrowDebitUnits: 3_000,
            buyerRefundUnits: 300
        },
        {
            type: 'settle_fill',
            makerOrderId: ids.orderB,
            takerOrderId: ids.newOrder,
            buyerAccountScope: actorScope,
            sellerAccountScope: organizationScope,
            itemCode: 'ORE',
            quantity: 2,
            priceUnits: 950,
            totalPriceUnits: 1_900,
            buyerEscrowDebitUnits: 2_000,
            buyerRefundUnits: 100
        }
    ]
    return { before, after, result, effects, command }
}

describe('market policy transition host validation', () => {
    it('accepts a priority-matched partial-fill settlement with exact escrow and account scopes', () => {
        const transition = makePlaceTransition()
        expect(
            validateMarketPolicyTransition({
                ...transition,
                accountScope: actorScope,
                newOrderId: ids.newOrder,
                nowMs
            })
        ).toBe(true)
    })

    it('rejects arbitrary ledger scopes before settlement effects can be applied', () => {
        const transition = makePlaceTransition()
        const effects = structuredClone(transition.effects)
        effects[1]!.sellerAccountScope = { kind: 'player', key: `player:${ids.otherActor}` }
        expect(
            validateMarketPolicyTransition({
                ...transition,
                effects,
                accountScope: actorScope,
                newOrderId: ids.newOrder,
                nowMs
            })
        ).toBe(false)
    })

    it('rejects inconsistent buyer escrow arithmetic before writes', () => {
        const transition = makePlaceTransition()
        const effects = structuredClone(transition.effects)
        effects[1]!.buyerEscrowDebitUnits = 1
        expect(
            validateMarketPolicyTransition({
                ...transition,
                effects,
                accountScope: actorScope,
                newOrderId: ids.newOrder,
                nowMs
            })
        ).toBe(false)
    })

    it('rejects a maker that is overfilled across duplicate fill rows', () => {
        const transition = makePlaceTransition()
        const result = structuredClone(transition.result)
        result.fills = [
            { restingOrderId: ids.orderA, quantity: 3, priceUnits: 900, totalPriceUnits: 2_700 },
            { restingOrderId: ids.orderA, quantity: 2, priceUnits: 900, totalPriceUnits: 1_800 }
        ]
        expect(
            validateMarketPolicyTransition({
                ...transition,
                result,
                accountScope: actorScope,
                newOrderId: ids.newOrder,
                nowMs
            })
        ).toBe(false)
    })

    it('rejects unexpected order-book mutations even when the fills are valid', () => {
        const transition = makePlaceTransition()
        const after = structuredClone(transition.after)
        after.orders.push({ ...transition.before.orders[0]!, remainingQuantity: 2 })
        after.orders.sort((left, right) => left.orderId.localeCompare(right.orderId))
        expect(
            validateMarketPolicyTransition({
                ...transition,
                after,
                accountScope: actorScope,
                newOrderId: ids.newOrder,
                nowMs
            })
        ).toBe(false)
    })
})
