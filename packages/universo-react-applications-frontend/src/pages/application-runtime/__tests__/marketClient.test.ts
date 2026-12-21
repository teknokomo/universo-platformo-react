import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserMarketClient, type MmoommBrowserMarketCommand } from '../marketClient'

const applicationId = '018f0000-0000-7000-8000-000000000501'
const workspaceId = '018f0000-0000-7000-8000-000000000502'
const widgetId = '018f0000-0000-7000-8000-000000000503'
const operationId = '018f0000-0000-7000-8000-000000000504'
const actorUserId = '018f0000-0000-7000-8000-000000000505'
const otherActorUserId = '018f0000-0000-7000-8000-000000000506'

const response = (id: string) => ({
    contractVersion: 1,
    operationId: id,
    status: 'completed',
    result: { marketCode: 'SOL' }
})

afterEach(() => requestMock.mockReset())

describe('MMOOMM market host capability', () => {
    it('persists pending market mutations within the authenticated application and widget scope', () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId, widgetId, actorUserId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.place',
            payload: { accountType: 'player', side: 'buy', itemCode: 'ORE', quantity: 2, limitPriceUnits: 1000 }
        }
        client.persistPendingMutation(command)

        expect(client.loadPendingMutation()).toEqual(command)
        expect(
            createMmoommBrowserMarketClient({ applicationId, workspaceId, widgetId, actorUserId: otherActorUserId }).loadPendingMutation()
        ).toBeNull()
        expect(
            createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId, actorUserId }).loadPendingMutation()
        ).toBeNull()

        client.clearPendingMutation()
        expect(client.loadPendingMutation()).toBeNull()
        client.dispose()
    })

    it('rejects pending mutation storage without an authenticated actor', () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.cancel',
            payload: { orderId: actorUserId }
        }

        expect(() => client.persistPendingMutation(command)).toThrow('MARKET_PENDING_STORAGE_UNAVAILABLE')
        client.dispose()
    })

    it('sends a validated market command through the authenticated runtime route', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId, widgetId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.orderbook.snapshot',
            payload: { accountType: 'player' }
        }
        requestMock.mockResolvedValueOnce(response(operationId))

        await expect(client.execute(command)).resolves.toEqual(response(operationId))
        expect(requestMock).toHaveBeenCalledWith(
            '/api/v1',
            applicationId,
            {
                method: 'POST',
                path: '/mmoomm/commands',
                query: { widgetId, workspaceId },
                idempotencyKey: operationId,
                body: command
            },
            expect.any(AbortSignal)
        )
        expect(client.createOperationId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
        client.dispose()
    })

    it('normalizes the raw market order book snapshot into the completed host response contract', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.orderbook.snapshot',
            payload: { accountType: 'player', itemCode: 'ORE' }
        }
        const snapshot = {
            marketCode: 'SOL',
            currencyCode: 'ISK',
            itemCode: 'ORE',
            priceUnitsPerCurrencyUnit: 1000,
            catalog: [],
            account: {},
            bids: [],
            asks: [],
            ownOrders: []
        }
        requestMock.mockResolvedValueOnce(snapshot)

        await expect(client.execute(command)).resolves.toEqual({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: snapshot
        })
        client.dispose()
    })

    it('normalizes contract-valid raw market mutation results into completed host responses', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const placeCommand: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.place',
            payload: { accountType: 'player', side: 'buy', itemCode: 'ORE', quantity: 2, limitPriceUnits: 1 }
        }
        const placeResult = {
            marketCode: 'SOL',
            currencyCode: 'CR',
            type: 'place',
            operationId,
            orderId: '018f0000-0000-7000-8000-000000000505',
            status: 'open',
            filledQuantity: 0,
            remainingQuantity: 2,
            fills: [],
            releasedMoneyUnits: 0
        }
        requestMock.mockResolvedValueOnce(placeResult)
        await expect(client.execute(placeCommand)).resolves.toEqual({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: placeResult
        })

        const cancelOperationId = '018f0000-0000-7000-8000-000000000507'
        const cancelCommand: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId: cancelOperationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.cancel',
            payload: { orderId: placeResult.orderId }
        }
        const cancelResult = {
            marketCode: 'SOL',
            currencyCode: 'CR',
            type: 'cancel',
            operationId: cancelOperationId,
            orderId: placeResult.orderId,
            side: 'buy',
            cancelledQuantity: 2,
            releasedMoneyUnits: 2,
            releasedItemQuantity: 0
        }
        requestMock.mockResolvedValueOnce(cancelResult)
        await expect(client.execute(cancelCommand)).resolves.toEqual({
            contractVersion: 1,
            operationId: cancelOperationId,
            status: 'completed',
            result: cancelResult
        })
        client.dispose()
    })

    it('rejects raw market mutation results that do not match the operation', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.place',
            payload: { accountType: 'player', side: 'buy', itemCode: 'ORE', quantity: 2, limitPriceUnits: 1 }
        }
        requestMock.mockResolvedValueOnce({
            marketCode: 'SOL',
            currencyCode: 'CR',
            type: 'place',
            operationId: '018f0000-0000-7000-8000-000000000599',
            orderId: '018f0000-0000-7000-8000-000000000505',
            status: 'open',
            filledQuantity: 0,
            remainingQuantity: 2,
            fills: [],
            releasedMoneyUnits: 0
        })

        await expect(client.execute(command)).rejects.toThrow('MARKET_RESPONSE_INVALID')
        client.dispose()
    })

    it('validates completed mutation envelopes and cancellation escrow before accepting them', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const placeCommand: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.place',
            payload: { accountType: 'player', side: 'buy', itemCode: 'ORE', quantity: 2, limitPriceUnits: 1 }
        }
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: {
                marketCode: 'SOL',
                currencyCode: 'CR',
                type: 'place',
                operationId,
                orderId: '018f0000-0000-7000-8000-000000000505',
                status: 'open',
                filledQuantity: 0,
                remainingQuantity: 3,
                fills: [],
                releasedMoneyUnits: 0
            }
        })
        await expect(client.execute(placeCommand)).rejects.toThrow('MARKET_RESPONSE_INVALID')

        const buyCancelOperationId = '018f0000-0000-7000-8000-000000000507'
        const buyCancelCommand: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId: buyCancelOperationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.cancel',
            payload: { orderId: '018f0000-0000-7000-8000-000000000505' }
        }
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId: buyCancelOperationId,
            status: 'completed',
            result: {
                marketCode: 'SOL',
                currencyCode: 'CR',
                type: 'cancel',
                operationId: buyCancelOperationId,
                orderId: buyCancelCommand.payload.orderId,
                side: 'buy',
                cancelledQuantity: 2,
                releasedMoneyUnits: 0,
                releasedItemQuantity: 0
            }
        })
        await expect(client.execute(buyCancelCommand)).rejects.toThrow('MARKET_RESPONSE_INVALID')

        const sellCancelOperationId = '018f0000-0000-7000-8000-000000000508'
        const sellCancelCommand: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId: sellCancelOperationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.cancel',
            payload: { orderId: '018f0000-0000-7000-8000-000000000509' }
        }
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId: sellCancelOperationId,
            status: 'completed',
            result: {
                marketCode: 'SOL',
                currencyCode: 'CR',
                type: 'cancel',
                operationId: sellCancelOperationId,
                orderId: sellCancelCommand.payload.orderId,
                side: 'sell',
                cancelledQuantity: 2,
                releasedMoneyUnits: 0,
                releasedItemQuantity: 1
            }
        })
        await expect(client.execute(sellCancelCommand)).rejects.toThrow('MARKET_RESPONSE_INVALID')
        client.dispose()
    })

    it('does not normalize a mismatched market snapshot envelope as a raw snapshot', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.orderbook.snapshot',
            payload: { accountType: 'player', itemCode: 'ORE' }
        }
        requestMock.mockResolvedValueOnce(response('018f0000-0000-7000-8000-000000000599'))

        await expect(client.execute(command)).rejects.toThrow('MARKET_RESPONSE_INVALID')
        client.dispose()
    })

    it('rejects invalid account scopes, extra fields, and mismatched responses before exposing them', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const invalidCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.orderbook.snapshot',
            payload: { accountType: 'player', organizationId: '018f0000-0000-7000-8000-000000000505' }
        }
        await expect(client.execute(invalidCommand as never)).rejects.toThrow('MARKET_COMMAND_INVALID')
        expect(requestMock).not.toHaveBeenCalled()

        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.order.cancel',
            payload: { orderId: '018f0000-0000-7000-8000-000000000506' }
        }
        requestMock.mockResolvedValueOnce(response('018f0000-0000-7000-8000-000000000599'))
        await expect(client.execute(command)).rejects.toThrow('MARKET_RESPONSE_INVALID')
        client.dispose()
    })

    it('aborts pending requests when disposed and rejects later calls', async () => {
        const client = createMmoommBrowserMarketClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserMarketCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.market.orderbook.snapshot',
            payload: { accountType: 'player' }
        }
        const pending: { resolve: (value: unknown) => void; signal?: AbortSignal } = { resolve: () => undefined }
        requestMock.mockImplementationOnce((_baseUrl, _id, _request, signal) => {
            pending.signal = signal
            return new Promise((resolve) => {
                pending.resolve = resolve
            })
        })
        const request = client.execute(command)
        client.dispose()
        expect(pending.signal?.aborted).toBe(true)
        pending.resolve(response(operationId))
        await expect(request).rejects.toThrow('MARKET_CLIENT_DISPOSED')
        await expect(client.execute(command)).rejects.toThrow('MARKET_CLIENT_DISPOSED')
    })
})
