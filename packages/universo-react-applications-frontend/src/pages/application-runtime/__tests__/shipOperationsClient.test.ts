import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserShipOperationsClient, type MmoommBrowserShipOperationsCommand } from '../shipOperationsClient'

const applicationId = '018f0000-0000-7000-8000-000000000101'
const workspaceId = '018f0000-0000-7000-8000-000000000102'
const widgetId = '018f0000-0000-7000-8000-000000000103'
const operationId = '018f0000-0000-7000-8000-000000000104'

afterEach(() => requestMock.mockReset())

describe('MMOOMM ship operations host capability', () => {
    it('sends scoped commands through the authenticated runtime API with idempotency', async () => {
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: { kind: 'snapshot', snapshot: { shipId: '018f0000-0000-7000-8000-000000000105' } }
        })
        const client = createMmoommBrowserShipOperationsClient({ applicationId, workspaceId, widgetId })
        const command = {
            contractVersion: 1 as const,
            operationId,
            scope: 'runtime' as const,
            commandName: 'mmoomm.ship.operations.snapshot' as const,
            payload: {}
        }

        await expect(client.execute(command)).resolves.toMatchObject({ operationId, status: 'completed' })
        expect(requestMock).toHaveBeenCalledWith(
            '/api/v1',
            applicationId,
            expect.objectContaining({
                method: 'POST',
                path: '/mmoomm/commands',
                query: { widgetId, workspaceId },
                idempotencyKey: operationId,
                body: command
            }),
            expect.any(AbortSignal)
        )
        client.dispose()
    })

    it('rejects unsupported command names before making a request', async () => {
        const client = createMmoommBrowserShipOperationsClient({ applicationId, workspaceId: null, widgetId })
        const command = {
            contractVersion: 1 as const,
            operationId,
            scope: 'runtime' as const,
            commandName: 'mmoomm.admin.delete-user' as never,
            payload: {}
        }

        await expect(client.execute(command)).rejects.toThrow()
        expect(requestMock).not.toHaveBeenCalled()
        client.dispose()
    })

    it.each([
        ['mmoomm.ship.operations.snapshot', { ownerUserId: workspaceId }],
        [
            'mmoomm.ship.inventory.transfer',
            { stationId: workspaceId, direction: 'to_ship', itemCode: 'ore', quantity: 1, authorization: 'secret' }
        ],
        ['mmoomm.ship.fitting.preview', { assignments: [{ slotCode: 'high-1', itemCode: null }], ownerUserId: workspaceId }],
        ['mmoomm.ship.fitting.apply', { assignments: [{ slotCode: 'high-1', itemCode: 'laser' }], ownerUserId: workspaceId }],
        [
            'mmoomm.ship.fitting.preset.save',
            { name: 'Scout fit', assignments: [{ slotCode: 'high-1', itemCode: 'laser' }], ownerUserId: workspaceId }
        ],
        ['mmoomm.ship.fitting.preset.apply', { presetId: workspaceId, ownerUserId: workspaceId }]
    ] as const)('rejects unsupported payload fields for %s before making a request', async (commandName, payload) => {
        const client = createMmoommBrowserShipOperationsClient({ applicationId, workspaceId, widgetId })
        const command = {
            contractVersion: 1 as const,
            operationId,
            scope: 'runtime' as const,
            commandName,
            payload
        } as unknown as MmoommBrowserShipOperationsCommand

        await expect(client.execute(command)).rejects.toThrow()
        expect(requestMock).not.toHaveBeenCalled()
        client.dispose()
    })
})
