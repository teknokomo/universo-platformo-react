import { describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserNavigationClient } from '../navigationClient'

const applicationId = '018f0000-0000-7000-8000-000000000101'
const workspaceId = '018f0000-0000-7000-8000-000000000102'
const widgetId = '018f0000-0000-7000-8000-000000000103'
const operationId = '018f0000-0000-7000-8000-000000000104'
const worldId = '018f0000-0000-7000-8000-000000000105'

describe('MMOOMM navigation host capability', () => {
    it('sends an authenticated, scoped snapshot command and validates its response', async () => {
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: {
                status: 'ready',
                shipName: { en: 'Scout', ru: 'Разведчик' },
                currentWorld: { id: worldId, code: 'SOL', name: { en: 'Sol', ru: 'Солнце' }, isCurrent: true },
                worlds: [{ id: worldId, code: 'SOL', name: { en: 'Sol', ru: 'Солнце' }, isCurrent: true }],
                gates: [],
                activeTransfer: null,
                hasPilotControl: true
            }
        })
        const client = createMmoommBrowserNavigationClient({ applicationId, workspaceId, widgetId })

        await expect(client.snapshot(operationId)).resolves.toMatchObject({ status: 'ready', hasPilotControl: true })
        expect(requestMock).toHaveBeenCalledWith(
            '/api/v1',
            applicationId,
            expect.objectContaining({
                method: 'POST',
                path: '/mmoomm/commands',
                query: { widgetId, workspaceId },
                idempotencyKey: operationId,
                body: {
                    contractVersion: 1,
                    operationId,
                    scope: 'runtime',
                    commandName: 'mmoomm.navigation.snapshot',
                    payload: {}
                }
            }),
            expect.any(AbortSignal)
        )
        client.dispose()
    })

    it('rejects a response for another operation or malformed travel state', async () => {
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId: '018f0000-0000-7000-8000-000000000199',
            status: 'completed',
            result: { status: 'ship_required', worlds: [], gates: [] }
        })
        const client = createMmoommBrowserNavigationClient({ applicationId, workspaceId: null, widgetId })

        await expect(client.snapshot(operationId)).rejects.toThrow('NAVIGATION_RESPONSE_INVALID')
        client.dispose()
    })
})
