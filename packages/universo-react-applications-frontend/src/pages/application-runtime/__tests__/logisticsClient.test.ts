import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserLogisticsClient, type MmoommBrowserLogisticsCommand } from '../logisticsClient'

const applicationId = '018f0000-0000-7000-8000-000000000401'
const workspaceId = '018f0000-0000-7000-8000-000000000402'
const widgetId = '018f0000-0000-7000-8000-000000000403'
const operationId = '018f0000-0000-7000-8000-000000000404'

const snapshot = {
    kind: 'snapshot',
    revision: 0,
    reconnectRequired: false,
    carrier: { name: { en: 'Starter Ship', ru: 'Стартовый корабль' }, capacityUnits: 100_000 },
    source: { name: { en: 'Sol', ru: 'Солнце' } },
    destinations: [
        {
            locationId: '018f0000-0000-7000-8000-000000000405',
            code: 'SOL',
            name: { en: 'Sol', ru: 'Солнце' }
        }
    ],
    inventory: [
        {
            itemId: 'ORE',
            unitId: 'Kg',
            name: { en: 'Ore', ru: 'Руда' },
            unitName: { en: 'Kilogram', ru: 'Килограмм' },
            quantity: 10,
            capacityUnitsPerUnit: 1_000
        }
    ],
    shipments: []
}

const response = (id: string, result: unknown) => ({
    contractVersion: 1,
    operationId: id,
    status: 'completed',
    result
})

afterEach(() => requestMock.mockReset())

describe('MMOOMM logistics host capability', () => {
    it('sends strict logistics commands through the authenticated workspace and widget route', async () => {
        const client = createMmoommBrowserLogisticsClient({ applicationId, workspaceId, widgetId })
        const commands: MmoommBrowserLogisticsCommand[] = [
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.logistics.snapshot',
                payload: {}
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000406',
                scope: 'runtime',
                commandName: 'mmoomm.logistics.update',
                payload: {
                    expectedRevision: 0,
                    change: {
                        type: 'reserve',
                        destinationLocationId: '018f0000-0000-7000-8000-000000000405',
                        cargo: [{ itemId: 'ORE', unitId: 'Kg', quantity: 1 }]
                    }
                }
            }
        ]
        requestMock.mockResolvedValueOnce(response(operationId, snapshot))
        requestMock.mockResolvedValueOnce(
            response(commands[1]!.operationId, {
                kind: 'updated',
                shipmentId: commands[1]!.operationId,
                status: 'reserved',
                revision: 1,
                changed: true,
                replayed: false
            })
        )

        for (const command of commands) {
            await expect(client.execute(command)).resolves.toEqual(
                response(
                    command.operationId,
                    command.commandName.endsWith('snapshot')
                        ? snapshot
                        : {
                              kind: 'updated',
                              shipmentId: command.operationId,
                              status: 'reserved',
                              revision: 1,
                              changed: true,
                              replayed: false
                          }
                )
            )
            expect(requestMock).toHaveBeenLastCalledWith(
                '/api/v1',
                applicationId,
                {
                    method: 'POST',
                    path: '/mmoomm/commands',
                    query: { widgetId, workspaceId },
                    idempotencyKey: command.operationId,
                    body: command
                },
                expect.any(AbortSignal)
            )
        }
        expect(client.createOperationId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)
        client.dispose()
    })

    it('rejects extra mutation fields and unsafe snapshot fields before exposing responses', async () => {
        const client = createMmoommBrowserLogisticsClient({ applicationId, workspaceId: null, widgetId })
        await expect(
            client.execute({
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.logistics.update',
                payload: {
                    expectedRevision: 0,
                    actorId: '018f0000-0000-7000-8000-000000000407',
                    change: { type: 'cancel', shipmentId: '018f0000-0000-7000-8000-000000000408' }
                }
            } as never)
        ).rejects.toThrow()
        expect(requestMock).not.toHaveBeenCalled()

        requestMock.mockResolvedValueOnce(response(operationId, { ...snapshot, ownerUserId: 'private-user-id' }))
        await expect(
            client.execute({
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.logistics.snapshot',
                payload: {}
            })
        ).rejects.toThrow('LOGISTICS_RESPONSE_INVALID')
        client.dispose()
    })

    it('aborts pending requests and rejects results after disposal', async () => {
        const client = createMmoommBrowserLogisticsClient({ applicationId, workspaceId, widgetId })
        const requestState: { resolve: (value: unknown) => void; signal?: AbortSignal } = { resolve: () => undefined }
        requestMock.mockImplementationOnce((_baseUrl, _id, _request, signal) => {
            requestState.signal = signal
            return new Promise((resolve) => {
                requestState.resolve = resolve
            })
        })
        const pending = client.execute({
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.logistics.snapshot',
            payload: {}
        })

        client.dispose()
        expect(requestState.signal?.aborted).toBe(true)
        requestState.resolve(response(operationId, snapshot))
        await expect(pending).rejects.toThrow('LOGISTICS_CLIENT_DISPOSED')
    })
})
