import type { DbExecutor } from '@universo-react/utils'
import { compareAndSetRuntimeMarketBookState, loadRuntimeMarketBookState } from '../../persistence/runtimeMarketBookStateStore'
import { createRuntimeMarketOrder } from '../../persistence/runtimeMarketOrderStore'
import { createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import {
    appendRuntimeMmoommInventoryMovement,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory
} from '../../services/runtimeMmoommInventoryLedger'
import {
    appendRuntimeMmoommWalletMovements,
    lockRuntimeMmoommWallet,
    readRuntimeMmoommWalletBalanceUnits
} from '../../services/runtimeMmoommWalletLedger'
import { loadOrganizationAggregate, readItemCatalog } from '../../services/runtimeMmoommOrganizationData'
import { resolveEconomyConstants } from '../../services/runtimeEconomySupport'
import { executeMmoommMarketOrderCommand } from '../../services/runtimeMmoommMarketOrderCommandService'
import { marketPolicyCommandFingerprint } from '../../services/runtimeMmoommMarketOrderBookValidation'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'

jest.mock('../../persistence/runtimeMarketBookStateStore', () => ({
    compareAndSetRuntimeMarketBookState: jest.fn(),
    loadRuntimeMarketBookState: jest.fn()
}))

jest.mock('../../persistence/runtimeMarketOrderStore', () => ({
    appendRuntimeMarketOrderEvent: jest.fn(),
    createRuntimeMarketFill: jest.fn(),
    createRuntimeMarketOrder: jest.fn(),
    lockRuntimeMarketBook: jest.fn(),
    lockRuntimeMarketOrder: jest.fn(),
    updateRuntimeMarketOrderState: jest.fn()
}))

jest.mock('../../persistence/runtimeMmoommDomainStore', () => ({ createMmoommDomainStore: jest.fn() }))

jest.mock('../../services/runtimeMmoommInventoryLedger', () => ({
    appendRuntimeMmoommInventoryMovement: jest.fn(),
    appendRuntimeMmoommInventoryMovementForUser: jest.fn(),
    appendRuntimeMmoommOrganizationMarketMovement: jest.fn(),
    lockRuntimeMmoommInventory: jest.fn(),
    lockRuntimeMmoommOrganizationMarketInventory: jest.fn(),
    readRuntimeMmoommInventory: jest.fn(),
    readRuntimeMmoommOrganizationMarketInventory: jest.fn()
}))

jest.mock('../../services/runtimeMmoommWalletLedger', () => ({
    appendRuntimeMmoommWalletMovements: jest.fn(),
    lockRuntimeMmoommWallet: jest.fn(),
    readRuntimeMmoommWalletBalanceUnits: jest.fn()
}))

jest.mock('../../persistence/runtimeOrganizationTreasuryStore', () => ({
    appendRuntimeOrganizationTreasuryMovement: jest.fn(),
    getRuntimeOrganizationTreasuryBalance: jest.fn(),
    lockRuntimeOrganizationTreasury: jest.fn()
}))

jest.mock('../../services/runtimeMmoommOrganizationData', () => {
    const actual = jest.requireActual('../../services/runtimeMmoommOrganizationData')
    return { ...actual, loadOrganizationAggregate: jest.fn(), readItemCatalog: jest.fn() }
})

jest.mock('../../services/runtimeEconomySupport', () => ({
    readStringConstant: (constants: Record<string, unknown>, key: string) => constants[key],
    resolveEconomyConstants: jest.fn()
}))

const ids = {
    application: '019c1000-0000-7000-8000-000000000001',
    actor: '019c1000-0000-7000-8000-000000000002',
    otherActor: '019c1000-0000-7000-8000-000000000003',
    organization: '019c1000-0000-7000-8000-000000000004',
    ownOrder: '019c1000-0000-7000-8000-000000000005',
    otherOrder: '019c1000-0000-7000-8000-000000000006',
    workspace: '019c1000-0000-7000-8000-000000000007',
    operation: '019c1000-0000-7000-8000-000000000008'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_019c1000000070008000000000000001',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'mmoomm-market-test'
}

const executor = {} as DbExecutor
const policy = {
    createEmptyMmoommOrderBookState: (bookScopeKey: string) => ({
        bookScopeKey,
        revision: 0,
        nextSequence: 1,
        lastTransitionAtMs: null,
        orders: [],
        operations: []
    }),
    transitionMmoommOrderBook: jest.fn()
} as unknown as MmoommCommandPolicy

const playerSnapshotCommand = (payload: Record<string, unknown>): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId: ids.operation,
    scope: 'runtime',
    commandName: 'mmoomm.market.orderbook.snapshot',
    payload
})

const playerPlaceCommand = (payload: Record<string, unknown>): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId: ids.operation,
    scope: 'runtime',
    commandName: 'mmoomm.market.order.place',
    payload
})

const playerCancelCommand = (orderId: string): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId: ids.operation,
    scope: 'runtime',
    commandName: 'mmoomm.market.order.cancel',
    payload: { orderId }
})

const order = (params: { orderId: string; accountId: string; side: 'buy' | 'sell'; quantity: number; price: number }) => ({
    orderId: params.orderId,
    accountScope: { kind: 'player', key: `player:${params.accountId}` },
    side: params.side,
    itemCode: 'ORE',
    originalQuantity: params.quantity,
    remainingQuantity: params.quantity,
    limitPriceUnits: params.price,
    createdAtMs: 1_800_000_000_000,
    sequence: params.orderId === ids.ownOrder ? 1 : 2
})

describe('MMOOMM market order-book runtime commands', () => {
    beforeEach(() => {
        jest.mocked(resolveEconomyConstants).mockReset()
        jest.mocked(resolveEconomyConstants).mockResolvedValue({ CurrencyCode: 'CREDITS' } as never)
        jest.mocked(readItemCatalog).mockReset()
        jest.mocked(readItemCatalog).mockResolvedValue([
            { id: ids.ownOrder, code: 'ORE', unitCode: 'unit', nameEn: 'Ore', nameRu: 'Руда' }
        ] as never)
        jest.mocked(readRuntimeMmoommWalletBalanceUnits).mockReset()
        jest.mocked(readRuntimeMmoommWalletBalanceUnits).mockResolvedValue(12_500)
        jest.mocked(readRuntimeMmoommInventory).mockReset()
        jest.mocked(readRuntimeMmoommInventory).mockResolvedValue({ ORE: 7 })
        jest.mocked(lockRuntimeMmoommInventory).mockReset()
        jest.mocked(lockRuntimeMmoommWallet).mockReset()
        jest.mocked(appendRuntimeMmoommInventoryMovement).mockReset()
        jest.mocked(appendRuntimeMmoommWalletMovements).mockReset()
        jest.mocked(createRuntimeMarketOrder).mockReset()
        jest.mocked(compareAndSetRuntimeMarketBookState).mockReset()
        jest.mocked(policy.transitionMmoommOrderBook as jest.Mock).mockReset()
        jest.mocked(loadOrganizationAggregate).mockReset()
        jest.mocked(loadRuntimeMarketBookState).mockReset()
        jest.mocked(loadRuntimeMarketBookState).mockResolvedValue(null)
        jest.mocked(createMmoommDomainStore).mockReset()
        jest.mocked(createMmoommDomainStore).mockReturnValue({ lockAdvisory: jest.fn() } as never)
    })

    it('returns localized catalog data, selected-account funds and inventory without exposing account IDs', async () => {
        jest.mocked(loadRuntimeMarketBookState).mockResolvedValueOnce({
            revision: 4,
            state: {
                bookScopeKey: 'market:sol:CREDITS',
                revision: 4,
                nextSequence: 3,
                lastTransitionAtMs: 1_800_000_000_000,
                operations: [],
                orders: [
                    order({ orderId: ids.ownOrder, accountId: ids.actor, side: 'buy', quantity: 3, price: 2_500 }),
                    order({ orderId: ids.otherOrder, accountId: ids.otherActor, side: 'buy', quantity: 5, price: 2_500 })
                ]
            }
        } as never)

        const result = await executeMmoommMarketOrderCommand({
            executor,
            context,
            policy,
            command: playerSnapshotCommand({ accountType: 'player' }),
            payload: { accountType: 'player' },
            nowMs: 1_800_000_000_500
        })

        expect(result.response).toMatchObject({
            marketCode: 'SOL',
            currencyCode: 'CREDITS',
            itemCode: 'ORE',
            priceUnitsPerCurrencyUnit: 1_000,
            catalog: [{ code: 'ORE', name: { en: 'Ore', ru: 'Руда' } }],
            account: { type: 'player', balanceMinorUnits: '12500', itemQuantity: 7 },
            bids: [{ priceUnits: 2_500, quantity: 8, orderCount: 2 }],
            ownOrders: [{ orderId: ids.ownOrder, side: 'buy', quantity: 3, remainingQuantity: 3, limitPriceUnits: 2_500 }]
        })
        expect(JSON.stringify(result.response)).not.toContain(ids.actor)
        expect(JSON.stringify(result.response)).not.toContain(ids.otherActor)
        expect(loadOrganizationAggregate).not.toHaveBeenCalled()
    })

    it('denies market snapshots for organization accounts to ordinary members', async () => {
        const store = { lockAdvisory: jest.fn() }
        jest.mocked(createMmoommDomainStore).mockReturnValue(store as never)
        jest.mocked(loadOrganizationAggregate).mockResolvedValueOnce({
            snapshot: { members: [{ userId: ids.actor, role: 'member', status: 'active' }] }
        } as never)

        await expect(
            executeMmoommMarketOrderCommand({
                executor,
                context,
                policy,
                command: playerSnapshotCommand({ accountType: 'organization', organizationId: ids.organization }),
                payload: { accountType: 'organization', organizationId: ids.organization },
                nowMs: 1_800_000_000_500
            })
        ).rejects.toMatchObject({ statusCode: 403 })
        expect(readRuntimeMmoommWalletBalanceUnits).not.toHaveBeenCalled()
        expect(readRuntimeMmoommInventory).not.toHaveBeenCalled()
    })

    it('floors valid fractional inventory to marketable whole units', async () => {
        jest.mocked(readRuntimeMmoommInventory).mockResolvedValueOnce({ ORE: 1.5 })

        const result = await executeMmoommMarketOrderCommand({
            executor,
            context,
            policy,
            command: playerSnapshotCommand({ accountType: 'player' }),
            payload: { accountType: 'player' },
            nowMs: 1_800_000_000_500
        })

        expect(result.response).toMatchObject({ account: { itemQuantity: 1 } })
    })

    it('rejects malformed fractional inventory precision', async () => {
        jest.mocked(readRuntimeMmoommInventory).mockResolvedValueOnce({ ORE: 1.0001 })

        await expect(
            executeMmoommMarketOrderCommand({
                executor,
                context,
                policy,
                command: playerSnapshotCommand({ accountType: 'player' }),
                payload: { accountType: 'player' },
                nowMs: 1_800_000_000_500
            })
        ).rejects.toMatchObject({ statusCode: 503 })
    })

    it('replays a completed cancellation after its order has left the active book', async () => {
        const nowMs = 1_800_000_000_500
        const accountScope = { kind: 'player' as const, key: `player:${ids.actor}` }
        const result = {
            type: 'cancel',
            operationId: ids.operation,
            orderId: ids.ownOrder,
            side: 'buy',
            cancelledQuantity: 3,
            releasedMoneyUnits: 7_500,
            releasedItemQuantity: 0
        }
        const operation = {
            operationId: ids.operation,
            accountScope,
            fingerprint: marketPolicyCommandFingerprint({ type: 'cancel', operationId: ids.operation, orderId: ids.ownOrder }),
            result,
            occurredAtMs: nowMs,
            revision: 1
        }
        const state = {
            bookScopeKey: 'market:sol:CREDITS',
            revision: 1,
            nextSequence: 2,
            lastTransitionAtMs: nowMs,
            orders: [],
            operations: [operation]
        }
        jest.mocked(loadRuntimeMarketBookState).mockResolvedValueOnce({ revision: 1, state } as never)
        jest.mocked(policy.transitionMmoommOrderBook as jest.Mock).mockReturnValueOnce({
            ok: true,
            state,
            result,
            changed: false,
            replayed: true,
            hostCommands: []
        })

        const response = await executeMmoommMarketOrderCommand({
            executor,
            context,
            policy,
            command: playerCancelCommand(ids.ownOrder),
            payload: { orderId: ids.ownOrder },
            nowMs
        })

        expect(response.response).toMatchObject({ operationId: ids.operation, ...result, replayed: true })
        expect(policy.transitionMmoommOrderBook).toHaveBeenCalledTimes(1)
        expect(compareAndSetRuntimeMarketBookState).not.toHaveBeenCalled()
    })

    it('does not disclose or replay another player cancellation', async () => {
        const nowMs = 1_800_000_000_500
        const accountScope = { kind: 'player' as const, key: `player:${ids.actor}` }
        const result = {
            type: 'cancel',
            operationId: ids.operation,
            orderId: ids.ownOrder,
            side: 'buy',
            cancelledQuantity: 3,
            releasedMoneyUnits: 7_500,
            releasedItemQuantity: 0
        }
        const state = {
            bookScopeKey: 'market:sol:CREDITS',
            revision: 1,
            nextSequence: 2,
            lastTransitionAtMs: nowMs,
            orders: [],
            operations: [
                {
                    operationId: ids.operation,
                    accountScope,
                    fingerprint: marketPolicyCommandFingerprint({
                        type: 'cancel',
                        operationId: ids.operation,
                        orderId: ids.ownOrder
                    }),
                    result,
                    occurredAtMs: nowMs,
                    revision: 1
                }
            ]
        }
        jest.mocked(loadRuntimeMarketBookState).mockResolvedValueOnce({ revision: 1, state } as never)

        await expect(
            executeMmoommMarketOrderCommand({
                executor,
                context: { ...context, actorId: ids.otherActor },
                policy,
                command: playerCancelCommand(ids.ownOrder),
                payload: { orderId: ids.ownOrder },
                nowMs
            })
        ).rejects.toMatchObject({ statusCode: 404 })
        expect(policy.transitionMmoommOrderBook).not.toHaveBeenCalled()
    })

    it('passes only whole marketable units to policy and rejects a two-unit order against 1.5 stock', async () => {
        jest.mocked(readRuntimeMmoommInventory).mockResolvedValueOnce({ ORE: 1.5 })
        jest.mocked(policy.transitionMmoommOrderBook as jest.Mock).mockImplementation((input: unknown) => {
            expect((input as { trusted: { availableItemQuantity: number } }).trusted.availableItemQuantity).toBe(1)
            return { ok: false, code: 'INSUFFICIENT_ITEMS' }
        })
        const payload = { accountType: 'player', side: 'sell', itemCode: 'ORE', quantity: 2, limitPriceUnits: 100 }

        await expect(
            executeMmoommMarketOrderCommand({
                executor,
                context,
                policy,
                command: playerPlaceCommand(payload),
                payload,
                nowMs: 1_800_000_000_500
            })
        ).rejects.toMatchObject({ statusCode: 409 })
        expect(appendRuntimeMmoommInventoryMovement).not.toHaveBeenCalled()
        expect(createRuntimeMarketOrder).not.toHaveBeenCalled()
        expect(compareAndSetRuntimeMarketBookState).not.toHaveBeenCalled()
    })

    it('rejects policy effects with an unauthorized account scope before any ledger or order write', async () => {
        const nowMs = 1_800_000_000_500
        const payload = { accountType: 'player', side: 'buy', itemCode: 'ORE', quantity: 2, limitPriceUnits: 100 }
        jest.mocked(policy.transitionMmoommOrderBook as jest.Mock).mockImplementation((input: unknown) => {
            const trusted = (input as { trusted: { accountScope: { kind: string; key: string }; newOrderId: string } }).trusted
            const newOrderId = trusted.newOrderId
            const result = {
                type: 'place',
                operationId: ids.operation,
                orderId: newOrderId,
                status: 'open',
                filledQuantity: 0,
                remainingQuantity: 2,
                fills: [],
                releasedMoneyUnits: 0
            }
            const state = {
                bookScopeKey: 'market:sol:CREDITS',
                revision: 1,
                nextSequence: 2,
                lastTransitionAtMs: nowMs,
                orders: [
                    {
                        orderId: newOrderId,
                        accountScope: trusted.accountScope,
                        side: 'buy',
                        itemCode: 'ORE',
                        originalQuantity: 2,
                        remainingQuantity: 2,
                        limitPriceUnits: 100,
                        createdAtMs: nowMs,
                        sequence: 1
                    }
                ],
                operations: [
                    {
                        operationId: ids.operation,
                        accountScope: trusted.accountScope,
                        fingerprint: JSON.stringify(['place', 'buy', 'ORE', 2, 100]),
                        result,
                        occurredAtMs: nowMs,
                        revision: 1
                    }
                ]
            }
            return {
                ok: true,
                state,
                result,
                changed: true,
                replayed: false,
                hostCommands: [
                    {
                        type: 'compare_and_set_order_book',
                        expectedRevision: 0,
                        nextState: state,
                        effects: [
                            {
                                type: 'reserve_buy_money',
                                orderId: newOrderId,
                                accountScope: { kind: 'organization', key: `organization:${ids.organization}` },
                                amountUnits: 200
                            }
                        ]
                    }
                ]
            }
        })

        await expect(
            executeMmoommMarketOrderCommand({
                executor,
                context,
                policy,
                command: playerPlaceCommand(payload),
                payload,
                nowMs
            })
        ).rejects.toMatchObject({ statusCode: 503 })

        expect(appendRuntimeMmoommWalletMovements).not.toHaveBeenCalled()
        expect(appendRuntimeMmoommInventoryMovement).not.toHaveBeenCalled()
        expect(createRuntimeMarketOrder).not.toHaveBeenCalled()
        expect(compareAndSetRuntimeMarketBookState).not.toHaveBeenCalled()
    })
})
