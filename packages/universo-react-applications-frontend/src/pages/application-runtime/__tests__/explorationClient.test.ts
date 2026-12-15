import { describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserExplorationClient } from '../explorationClient'

const applicationId = '018f0000-0000-7000-8000-000000000101'
const workspaceId = '018f0000-0000-7000-8000-000000000102'
const widgetId = '018f0000-0000-7000-8000-000000000103'
const operationId = '018f0000-0000-7000-8000-000000000104'

describe('MMOOMM exploration host capability', () => {
    it('sends only the empty scan payload with host-scoped workspace and widget context', async () => {
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result: {
                status: 'discovered',
                name: { en: 'Silent Relay', ru: 'Тихий ретранслятор' },
                rewardExperience: 12
            }
        })
        const client = createMmoommBrowserExplorationClient({ applicationId, workspaceId, widgetId })

        await expect(client.scan(operationId)).resolves.toEqual({
            status: 'discovered',
            name: { en: 'Silent Relay', ru: 'Тихий ретранслятор' },
            rewardExperience: 12
        })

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
                    commandName: 'mmoomm.exploration.scan',
                    payload: {}
                }
            }),
            expect.any(AbortSignal)
        )
        client.dispose()
    })

    it('fails closed when the command response is bound to another operation', async () => {
        requestMock.mockResolvedValueOnce({
            contractVersion: 1,
            operationId: '018f0000-0000-7000-8000-000000000199',
            status: 'completed',
            result: { status: 'no_signal' }
        })
        const client = createMmoommBrowserExplorationClient({ applicationId, workspaceId: null, widgetId })

        await expect(client.scan(operationId)).rejects.toThrow('EXPLORATION_RESPONSE_INVALID')
        client.dispose()
    })
})
