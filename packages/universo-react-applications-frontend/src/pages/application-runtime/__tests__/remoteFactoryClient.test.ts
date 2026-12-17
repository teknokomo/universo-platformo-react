import { describe, expect, it, vi } from 'vitest'
import { createMmoommBrowserRemoteFactoryClient } from '../remoteFactoryClient'

const workspaceId = '018f0000-0000-7000-8000-000000000202'
const widgetId = '018f0000-0000-7000-8000-000000000203'
const operationId = '018f0000-0000-7000-8000-000000000204'
const factoryId = '018f0000-0000-7000-8000-000000000205'

describe('MMOOMM remote factory host capability', () => {
    it('sends authenticated runtime operations with the idempotency key and workspace scope', async () => {
        const request = vi.fn().mockResolvedValue({ contractVersion: 1, operationId, status: 'completed', result: { kind: 'snapshot' } })
        const client = createMmoommBrowserRemoteFactoryClient({ data: { request } as never, workspaceId, widgetId })
        const command = {
            contractVersion: 1 as const,
            operationId,
            scope: 'runtime' as const,
            commandName: 'mmoomm.remote-factory.operate' as const,
            payload: { type: 'enqueue', factoryId, expectedRevision: 2, cycles: 3 }
        }

        await expect(client.execute(command)).resolves.toMatchObject({ operationId, status: 'completed' })
        expect(request).toHaveBeenCalledWith(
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

    it('rejects client-supplied owner or authorization fields before making a request', async () => {
        const request = vi.fn()
        const client = createMmoommBrowserRemoteFactoryClient({ data: { request } as never, workspaceId: null, widgetId })
        const command = {
            contractVersion: 1 as const,
            operationId,
            scope: 'runtime' as const,
            commandName: 'mmoomm.remote-factory.operate' as const,
            payload: { type: 'start', factoryId, expectedRevision: 1, ownerUserId: widgetId, authorization: 'owner' }
        }

        await expect(client.execute(command)).rejects.toThrow()
        expect(request).not.toHaveBeenCalled()
        client.dispose()
    })

    it('aborts in-flight requests when disposed', async () => {
        const request = vi.fn().mockImplementation(
            (_request: unknown, signal: AbortSignal) =>
                new Promise((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
                })
        )
        const client = createMmoommBrowserRemoteFactoryClient({ data: { request } as never, workspaceId: null, widgetId })
        const pending = client.execute({
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.remote-factory.snapshot',
            payload: {}
        })
        client.dispose()
        await expect(pending).rejects.toThrow()
    })
})
