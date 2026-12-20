export type MarketPolicyAccountScope = Readonly<{ kind: 'player' | 'organization'; key: string }>
export type MarketPolicySide = 'buy' | 'sell'

export type MarketPolicyOrder = Readonly<{
    orderId: string
    accountScope: MarketPolicyAccountScope
    side: MarketPolicySide
    itemCode: string
    originalQuantity: number
    remainingQuantity: number
    limitPriceUnits: number
    createdAtMs: number
    sequence: number
}>

export type MarketPolicyState = Readonly<{
    bookScopeKey: string
    revision: number
    nextSequence: number
    lastTransitionAtMs: number | null
    orders: readonly MarketPolicyOrder[]
    operations: readonly unknown[]
}>

export type MarketPolicyCommand =
    | Readonly<{
          type: 'place'
          operationId: string
          side: MarketPolicySide
          itemCode: string
          quantity: number
          limitPriceUnits: number
      }>
    | Readonly<{ type: 'cancel'; operationId: string; orderId: string }>

const MAX_ORDERS = 256
const MAX_OPERATIONS = 512
const MAX_FILLS = MAX_ORDERS
const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const ITEM_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const isSafeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
const isNonNegativeSafeInteger = (value: unknown): value is number => isSafeInteger(value) && value >= 0
const isPositiveSafeInteger = (value: unknown): value is number => isSafeInteger(value) && value >= 1
const isUuidV7 = (value: unknown): value is string => typeof value === 'string' && UUID_V7_PATTERN.test(value)

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
    const actual = Object.keys(value).sort()
    const expected = [...keys].sort()
    return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

export const sameMarketPolicyValue = (left: unknown, right: unknown): boolean => {
    if (left === right) return true
    if (Array.isArray(left) || Array.isArray(right)) {
        return (
            Array.isArray(left) &&
            Array.isArray(right) &&
            left.length === right.length &&
            left.every((entry, index) => sameMarketPolicyValue(entry, right[index]))
        )
    }
    if (!isRecord(left) || !isRecord(right)) return false
    const leftKeys = Object.keys(left).sort()
    const rightKeys = Object.keys(right).sort()
    return (
        leftKeys.length === rightKeys.length &&
        leftKeys.every((key, index) => key === rightKeys[index] && sameMarketPolicyValue(left[key], right[key]))
    )
}

const validScope = (value: unknown): value is MarketPolicyAccountScope => {
    if (!isRecord(value) || !hasExactKeys(value, ['kind', 'key']) || typeof value.key !== 'string') return false
    if (value.kind !== 'player' && value.kind !== 'organization') return false
    const prefix = value.kind === 'player' ? 'player:' : 'organization:'
    const id = value.key.slice(prefix.length)
    if (!value.key.startsWith(prefix) || !id) return false
    return value.kind === 'player' ? /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id) : isUuidV7(id)
}

const validFill = (value: unknown): boolean => {
    if (
        !isRecord(value) ||
        !hasExactKeys(value, ['restingOrderId', 'quantity', 'priceUnits', 'totalPriceUnits']) ||
        !isUuidV7(value.restingOrderId) ||
        !isPositiveSafeInteger(value.quantity) ||
        !isPositiveSafeInteger(value.priceUnits) ||
        !isPositiveSafeInteger(value.totalPriceUnits)
    ) {
        return false
    }
    const total = value.quantity * value.priceUnits
    return Number.isSafeInteger(total) && total === value.totalPriceUnits
}

const validResult = (value: unknown): value is Record<string, unknown> => {
    if (!isRecord(value) || !isUuidV7(value.operationId)) return false
    if (value.type === 'place') {
        if (
            !hasExactKeys(value, [
                'type',
                'operationId',
                'orderId',
                'status',
                'filledQuantity',
                'remainingQuantity',
                'fills',
                'releasedMoneyUnits'
            ]) ||
            !isUuidV7(value.orderId) ||
            !['open', 'partially_filled', 'filled'].includes(String(value.status)) ||
            !isNonNegativeSafeInteger(value.filledQuantity) ||
            !isNonNegativeSafeInteger(value.remainingQuantity) ||
            !Array.isArray(value.fills) ||
            value.fills.length > MAX_FILLS ||
            !value.fills.every(validFill) ||
            !isNonNegativeSafeInteger(value.releasedMoneyUnits)
        ) {
            return false
        }
        const filledQuantity = value.fills.reduce((sum, fill) => sum + (fill as { quantity: number }).quantity, 0)
        if (!Number.isSafeInteger(filledQuantity) || filledQuantity !== value.filledQuantity) return false
        return (
            (value.status === 'filled' && value.remainingQuantity === 0) ||
            (value.status === 'open' && value.filledQuantity === 0 && value.remainingQuantity > 0) ||
            (value.status === 'partially_filled' && value.filledQuantity > 0 && value.remainingQuantity > 0)
        )
    }
    if (value.type === 'cancel') {
        return (
            hasExactKeys(value, [
                'type',
                'operationId',
                'orderId',
                'side',
                'cancelledQuantity',
                'releasedMoneyUnits',
                'releasedItemQuantity'
            ]) &&
            isUuidV7(value.orderId) &&
            (value.side === 'buy' || value.side === 'sell') &&
            isPositiveSafeInteger(value.cancelledQuantity) &&
            isNonNegativeSafeInteger(value.releasedMoneyUnits) &&
            isNonNegativeSafeInteger(value.releasedItemQuantity) &&
            (value.side === 'buy' ? value.releasedItemQuantity === 0 : value.releasedMoneyUnits === 0)
        )
    }
    return false
}

const validOrder = (value: unknown, nextSequence: number, lastTransitionAtMs: number | null): value is MarketPolicyOrder => {
    if (
        !isRecord(value) ||
        !hasExactKeys(value, [
            'orderId',
            'accountScope',
            'side',
            'itemCode',
            'originalQuantity',
            'remainingQuantity',
            'limitPriceUnits',
            'createdAtMs',
            'sequence'
        ]) ||
        !isUuidV7(value.orderId) ||
        !validScope(value.accountScope) ||
        (value.side !== 'buy' && value.side !== 'sell') ||
        typeof value.itemCode !== 'string' ||
        !ITEM_CODE_PATTERN.test(value.itemCode) ||
        !isPositiveSafeInteger(value.originalQuantity) ||
        !isPositiveSafeInteger(value.remainingQuantity) ||
        value.remainingQuantity > value.originalQuantity ||
        !isPositiveSafeInteger(value.limitPriceUnits) ||
        !isNonNegativeSafeInteger(value.createdAtMs) ||
        !isPositiveSafeInteger(value.sequence) ||
        value.sequence >= nextSequence ||
        (lastTransitionAtMs !== null && value.createdAtMs > lastTransitionAtMs)
    ) {
        return false
    }
    return Number.isSafeInteger(value.limitPriceUnits * value.remainingQuantity)
}

const validOperation = (value: unknown, revision: number, lastTransitionAtMs: number | null): boolean =>
    isRecord(value) &&
    hasExactKeys(value, ['operationId', 'accountScope', 'fingerprint', 'result', 'occurredAtMs', 'revision']) &&
    isUuidV7(value.operationId) &&
    validScope(value.accountScope) &&
    typeof value.fingerprint === 'string' &&
    value.fingerprint.length >= 1 &&
    value.fingerprint.length <= 512 &&
    validResult(value.result) &&
    (value.result as Record<string, unknown>).operationId === value.operationId &&
    isNonNegativeSafeInteger(value.occurredAtMs) &&
    isPositiveSafeInteger(value.revision) &&
    value.revision <= revision &&
    (lastTransitionAtMs === null || value.occurredAtMs <= lastTransitionAtMs)

export const isValidMarketPolicyState = (value: unknown, bookScopeKey: string, databaseRevision: number): value is MarketPolicyState => {
    if (
        !isRecord(value) ||
        !hasExactKeys(value, ['bookScopeKey', 'revision', 'nextSequence', 'lastTransitionAtMs', 'orders', 'operations']) ||
        value.bookScopeKey !== bookScopeKey ||
        !isNonNegativeSafeInteger(value.revision) ||
        value.revision !== databaseRevision ||
        !isPositiveSafeInteger(value.nextSequence) ||
        !(value.lastTransitionAtMs === null || isNonNegativeSafeInteger(value.lastTransitionAtMs)) ||
        !Array.isArray(value.orders) ||
        value.orders.length > MAX_ORDERS ||
        !Array.isArray(value.operations) ||
        value.operations.length > MAX_OPERATIONS
    ) {
        return false
    }
    const orderIds = new Set<string>()
    const sequences = new Set<number>()
    for (const [index, order] of value.orders.entries()) {
        if (
            !validOrder(order, value.nextSequence, value.lastTransitionAtMs) ||
            orderIds.has(order.orderId) ||
            sequences.has(order.sequence) ||
            (index > 0 && (value.orders[index - 1] as MarketPolicyOrder).orderId >= order.orderId)
        ) {
            return false
        }
        orderIds.add(order.orderId)
        sequences.add(order.sequence)
    }
    const operationIds = new Set<string>()
    const revisions = new Set<number>()
    for (const [index, operation] of value.operations.entries()) {
        if (
            !validOperation(operation, value.revision, value.lastTransitionAtMs) ||
            operationIds.has((operation as Record<string, unknown>).operationId as string) ||
            revisions.has((operation as Record<string, unknown>).revision as number) ||
            (index > 0 &&
                ((value.operations[index - 1] as Record<string, unknown>).revision as number) >=
                    ((operation as Record<string, unknown>).revision as number))
        ) {
            return false
        }
        operationIds.add((operation as Record<string, unknown>).operationId as string)
        revisions.add((operation as Record<string, unknown>).revision as number)
    }
    return true
}

const scopesEqual = (left: MarketPolicyAccountScope, right: MarketPolicyAccountScope): boolean =>
    left.kind === right.kind && left.key === right.key

const ordersEqual = (left: MarketPolicyOrder, right: MarketPolicyOrder): boolean =>
    left.orderId === right.orderId &&
    scopesEqual(left.accountScope, right.accountScope) &&
    left.side === right.side &&
    left.itemCode === right.itemCode &&
    left.originalQuantity === right.originalQuantity &&
    left.remainingQuantity === right.remainingQuantity &&
    left.limitPriceUnits === right.limitPriceUnits &&
    left.createdAtMs === right.createdAtMs &&
    left.sequence === right.sequence

const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

const makerPriority = (incomingSide: MarketPolicySide, left: MarketPolicyOrder, right: MarketPolicyOrder): number => {
    const priceDelta = incomingSide === 'buy' ? left.limitPriceUnits - right.limitPriceUnits : right.limitPriceUnits - left.limitPriceUnits
    return priceDelta || left.createdAtMs - right.createdAtMs || left.sequence - right.sequence || compareText(left.orderId, right.orderId)
}

export const marketPolicyCommandFingerprint = (command: MarketPolicyCommand): string =>
    command.type === 'place'
        ? JSON.stringify(['place', command.side, command.itemCode, command.quantity, command.limitPriceUnits])
        : JSON.stringify(['cancel', command.orderId])

const safeMultiply = (left: number, right: number): number | null => {
    const product = left * right
    return Number.isSafeInteger(product) && product >= 0 ? product : null
}

const validOperationDelta = (input: {
    before: MarketPolicyState
    after: MarketPolicyState
    result: Record<string, unknown>
    command: MarketPolicyCommand
    accountScope: MarketPolicyAccountScope
    nowMs: number
}): boolean => {
    if (input.before.operations.some((operation) => isRecord(operation) && operation.operationId === input.command.operationId))
        return false
    const newOperation = input.after.operations.find(
        (operation) => isRecord(operation) && operation.operationId === input.command.operationId
    )
    if (
        !isRecord(newOperation) ||
        !scopesEqual(newOperation.accountScope as MarketPolicyAccountScope, input.accountScope) ||
        newOperation.fingerprint !== marketPolicyCommandFingerprint(input.command) ||
        newOperation.result === undefined ||
        !sameMarketPolicyValue(newOperation.result, input.result) ||
        newOperation.occurredAtMs !== input.nowMs ||
        newOperation.revision !== input.after.revision
    ) {
        return false
    }
    const prior = input.before.operations.slice(-(MAX_OPERATIONS - 1))
    const expected = [...prior, newOperation]
    return sameMarketPolicyValue(input.after.operations, expected)
}

export const validateMarketPolicyTransition = (input: {
    before: MarketPolicyState
    after: MarketPolicyState
    result: unknown
    effects: readonly unknown[]
    command: MarketPolicyCommand
    accountScope: MarketPolicyAccountScope
    newOrderId?: string
    nowMs: number
}): boolean => {
    try {
        const { before, after, command, accountScope, nowMs } = input
        if (
            !validResult(input.result) ||
            !isNonNegativeSafeInteger(nowMs) ||
            before.bookScopeKey !== after.bookScopeKey ||
            before.revision >= Number.MAX_SAFE_INTEGER ||
            after.revision !== before.revision + 1 ||
            after.lastTransitionAtMs !== nowMs ||
            (before.lastTransitionAtMs !== null && nowMs < before.lastTransitionAtMs) ||
            !validOperationDelta({ before, after, result: input.result, command, accountScope, nowMs })
        ) {
            return false
        }

        const expectedOrders = new Map(before.orders.map((order) => [order.orderId, order]))
        let expectedEffects: Array<Record<string, unknown>>

        if (command.type === 'place') {
            const result = input.result
            const orderId = input.newOrderId
            const requiredMoney = command.side === 'buy' ? safeMultiply(command.quantity, command.limitPriceUnits) : 0
            if (
                result.type !== 'place' ||
                result.operationId !== command.operationId ||
                !isUuidV7(orderId) ||
                result.orderId !== orderId ||
                expectedOrders.has(orderId) ||
                !isPositiveSafeInteger(command.quantity) ||
                !isPositiveSafeInteger(command.limitPriceUnits) ||
                typeof command.itemCode !== 'string' ||
                !ITEM_CODE_PATTERN.test(command.itemCode) ||
                requiredMoney === null
            ) {
                return false
            }
            const fills: Array<Record<string, unknown>> = []
            const settlements: Array<Record<string, unknown>> = []
            const makers = before.orders
                .filter(
                    (order) =>
                        order.itemCode === command.itemCode &&
                        order.side !== command.side &&
                        (command.side === 'buy'
                            ? order.limitPriceUnits <= command.limitPriceUnits
                            : order.limitPriceUnits >= command.limitPriceUnits)
                )
                .sort((left, right) => makerPriority(command.side, left, right))
            let remaining = command.quantity
            let releasedMoneyUnits = 0
            for (const maker of makers) {
                if (remaining === 0) break
                if (scopesEqual(maker.accountScope, accountScope)) return false
                const quantity = Math.min(remaining, maker.remainingQuantity)
                const totalPriceUnits = safeMultiply(quantity, maker.limitPriceUnits)
                const buyerOrder = command.side === 'buy' ? null : maker
                const buyerLimitPriceUnits = buyerOrder?.limitPriceUnits ?? command.limitPriceUnits
                const buyerEscrowDebitUnits = safeMultiply(quantity, buyerLimitPriceUnits)
                if (totalPriceUnits === null || buyerEscrowDebitUnits === null || totalPriceUnits > buyerEscrowDebitUnits) return false
                const buyerRefundUnits = buyerEscrowDebitUnits - totalPriceUnits
                const nextReleased = releasedMoneyUnits + (command.side === 'buy' ? buyerRefundUnits : 0)
                if (!Number.isSafeInteger(nextReleased)) return false
                releasedMoneyUnits = nextReleased
                fills.push({ restingOrderId: maker.orderId, quantity, priceUnits: maker.limitPriceUnits, totalPriceUnits })
                settlements.push({
                    type: 'settle_fill',
                    makerOrderId: maker.orderId,
                    takerOrderId: orderId,
                    buyerAccountScope: command.side === 'buy' ? accountScope : maker.accountScope,
                    sellerAccountScope: command.side === 'sell' ? accountScope : maker.accountScope,
                    itemCode: command.itemCode,
                    quantity,
                    priceUnits: maker.limitPriceUnits,
                    totalPriceUnits,
                    buyerEscrowDebitUnits,
                    buyerRefundUnits
                })
                const makerRemaining = maker.remainingQuantity - quantity
                if (makerRemaining === 0) expectedOrders.delete(maker.orderId)
                else expectedOrders.set(maker.orderId, { ...maker, remainingQuantity: makerRemaining })
                remaining -= quantity
            }
            const filledQuantity = command.quantity - remaining
            const expectedStatus = remaining === 0 ? 'filled' : filledQuantity > 0 ? 'partially_filled' : 'open'
            if (
                result.status !== expectedStatus ||
                result.filledQuantity !== filledQuantity ||
                result.remainingQuantity !== remaining ||
                result.releasedMoneyUnits !== releasedMoneyUnits ||
                !sameMarketPolicyValue(result.fills, fills) ||
                before.nextSequence >= Number.MAX_SAFE_INTEGER ||
                after.nextSequence !== before.nextSequence + 1
            ) {
                return false
            }
            if (remaining > 0) {
                expectedOrders.set(orderId, {
                    orderId,
                    accountScope,
                    side: command.side,
                    itemCode: command.itemCode,
                    originalQuantity: command.quantity,
                    remainingQuantity: remaining,
                    limitPriceUnits: command.limitPriceUnits,
                    createdAtMs: nowMs,
                    sequence: before.nextSequence
                })
            }
            const reserve =
                command.side === 'buy'
                    ? { type: 'reserve_buy_money', orderId, accountScope, amountUnits: requiredMoney }
                    : { type: 'reserve_sell_items', orderId, accountScope, itemCode: command.itemCode, quantity: command.quantity }
            expectedEffects = [reserve, ...settlements]
        } else {
            const result = input.result
            const order = before.orders.find((candidate) => candidate.orderId === command.orderId)
            if (
                result.type !== 'cancel' ||
                result.operationId !== command.operationId ||
                result.orderId !== command.orderId ||
                !order ||
                !scopesEqual(order.accountScope, accountScope)
            ) {
                return false
            }
            const releasedMoneyUnits = order.side === 'buy' ? safeMultiply(order.remainingQuantity, order.limitPriceUnits) : 0
            if (
                releasedMoneyUnits === null ||
                result.side !== order.side ||
                result.cancelledQuantity !== order.remainingQuantity ||
                result.releasedMoneyUnits !== releasedMoneyUnits ||
                result.releasedItemQuantity !== (order.side === 'sell' ? order.remainingQuantity : 0)
            ) {
                return false
            }
            expectedOrders.delete(order.orderId)
            expectedEffects = [
                order.side === 'buy'
                    ? { type: 'release_buy_money', orderId: order.orderId, accountScope, amountUnits: releasedMoneyUnits }
                    : {
                          type: 'release_sell_items',
                          orderId: order.orderId,
                          accountScope,
                          itemCode: order.itemCode,
                          quantity: order.remainingQuantity
                      }
            ]
            if (after.nextSequence !== before.nextSequence) return false
        }

        const expectedOrderList = [...expectedOrders.values()].sort((left, right) => compareText(left.orderId, right.orderId))
        if (
            after.orders.length !== expectedOrderList.length ||
            !after.orders.every((order, index) => ordersEqual(order, expectedOrderList[index])) ||
            !sameMarketPolicyValue(input.effects, expectedEffects)
        ) {
            return false
        }
        return true
    } catch {
        return false
    }
}
