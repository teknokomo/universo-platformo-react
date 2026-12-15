import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserActivityClient } from '../activityClient'

const applicationId = '019b0000-0000-7000-8000-000000000001'
const widgetId = '019b0000-0000-7000-8000-000000000002'
const operationId = '019b0000-0000-7000-8000-000000000003'
const workspaceId = '019b0000-0000-7000-8000-000000000004'

afterEach(() => requestMock.mockReset())

describe('MMOOMM activity host client', () => {
    it('requests a bounded filter page for the selected workspace without sending actor identity', async () => {
        requestMock.mockResolvedValueOnce({
            items: [{ type: 'missionAccepted', occurredAtMs: 1_796_487_600_123, navigationHint: 'missions' }],
            nextCursor: null
        })
        const client = createMmoommBrowserActivityClient({ applicationId, workspaceId, widgetId })

        await expect(client.listPage({ filter: 'missions' })).resolves.toEqual({
            items: [{ type: 'missionAccepted', occurredAtMs: 1_796_487_600_123, navigationHint: 'missions' }],
            nextCursor: null
        })
        expect(requestMock).toHaveBeenCalledWith(
            '/api/v1',
            applicationId,
            {
                method: 'GET',
                path: '/mmoomm/activity',
                query: { widgetId, workspaceId, filter: 'missions' }
            },
            expect.any(AbortSignal)
        )
        const serializedRequest = JSON.stringify(requestMock.mock.calls[0]?.[2])
        expect(serializedRequest).not.toContain('actorId')
        expect(serializedRequest).not.toContain(operationId)
        client.dispose()
    })

    it('rejects unknown event types, extra identity fields and malformed cursors', async () => {
        const client = createMmoommBrowserActivityClient({ applicationId, workspaceId: null, widgetId })
        requestMock.mockResolvedValueOnce({
            items: [{ type: 'mmoomm.private-event', occurredAtMs: 1_796_487_600_123, navigationHint: 'missions' }],
            nextCursor: null
        })
        await expect(client.listPage({ filter: 'all' })).rejects.toThrow()

        await expect(client.listPage({ filter: 'missions', cursor: 'contains spaces' })).rejects.toThrow()
        await expect(client.listPage({ filter: 'missions', cursor: '' })).rejects.toThrow()
        expect(requestMock).toHaveBeenCalledTimes(1)
        client.dispose()
    })

    it('aborts in-flight reads and rejects future reads after disposal', async () => {
        let signal: AbortSignal | undefined
        requestMock.mockImplementationOnce((_baseUrl, _applicationId, _request, requestSignal) => {
            signal = requestSignal
            return new Promise(() => undefined)
        })
        const client = createMmoommBrowserActivityClient({ applicationId, workspaceId: null, widgetId })
        void client.listPage({ filter: 'all' })
        client.dispose()

        expect(signal?.aborted).toBe(true)
        await expect(client.listPage({ filter: 'all' })).rejects.toThrow('MMOOMM_ACTIVITY_CLIENT_DISPOSED')
    })
})
