import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserMissionClient, type MmoommBrowserMissionCommand } from '../missionClient'

const applicationId = '018f0000-0000-7000-8000-000000000101'
const workspaceId = '018f0000-0000-7000-8000-000000000102'
const widgetId = '018f0000-0000-7000-8000-000000000103'
const operationId = '018f0000-0000-7000-8000-000000000104'

const response = (id: string) => ({
    contractVersion: 1,
    operationId: id,
    status: 'completed',
    result: { accepted: true }
})

afterEach(() => requestMock.mockReset())

describe('MMOOMM mission host capability', () => {
    it('sends all six strict mission commands through the authenticated workspace and widget scope', async () => {
        const commands: MmoommBrowserMissionCommand[] = [
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.list',
                payload: {}
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000105',
                scope: 'runtime',
                commandName: 'mmoomm.mission.accept',
                payload: { missionCode: 'survey-frontier' }
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000106',
                scope: 'runtime',
                commandName: 'mmoomm.mission.decline',
                payload: { missionCode: 'survey-frontier', expectedRevision: 0 }
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000107',
                scope: 'runtime',
                commandName: 'mmoomm.mission.refresh',
                payload: { missionCode: 'survey-frontier' }
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000108',
                scope: 'runtime',
                commandName: 'mmoomm.mission.claim',
                payload: { missionCode: 'survey-frontier' }
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000109',
                scope: 'runtime',
                commandName: 'mmoomm.mission.abandon',
                payload: { missionCode: 'survey-frontier', expectedRevision: 3 }
            }
        ]
        const client = createMmoommBrowserMissionClient({ applicationId, workspaceId, widgetId })

        for (const command of commands) {
            requestMock.mockResolvedValueOnce(response(command.operationId))
            await expect(client.execute(command)).resolves.toEqual(response(command.operationId))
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

    it('omits a null workspace and rejects extra or malformed command payload fields before requesting', async () => {
        const client = createMmoommBrowserMissionClient({ applicationId, workspaceId: null, widgetId })
        const invalidCommands = [
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.admin',
                payload: {}
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.list',
                payload: {},
                debug: true
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.list',
                payload: { actorId: '018f0000-0000-7000-8000-000000000199' }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.accept',
                payload: { missionCode: 'survey-frontier', rewardCredits: 1_000_000 }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.refresh',
                payload: { missionCode: 'Survey-Frontier' }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.claim',
                payload: {}
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.decline',
                payload: { missionCode: 'survey-frontier' }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.abandon',
                payload: { missionCode: 'survey-frontier', expectedRevision: 1.5 }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.decline',
                payload: { missionCode: 'survey-frontier', expectedRevision: 0, ownerUserId: 'attacker' }
            }
        ]

        for (const command of invalidCommands) {
            await expect(client.execute(command as never)).rejects.toThrow()
        }
        expect(requestMock).not.toHaveBeenCalled()

        requestMock.mockResolvedValueOnce(response(operationId))
        await client.execute({
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.mission.list',
            payload: {}
        })
        expect(requestMock).toHaveBeenLastCalledWith(
            '/api/v1',
            applicationId,
            expect.objectContaining({ query: { widgetId } }),
            expect.any(AbortSignal)
        )
        client.dispose()
    })

    it('fails closed when the response envelope does not match the operation', async () => {
        requestMock.mockResolvedValueOnce(response('018f0000-0000-7000-8000-000000000199'))
        const client = createMmoommBrowserMissionClient({ applicationId, workspaceId, widgetId })

        await expect(
            client.execute({
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.list',
                payload: {}
            })
        ).rejects.toThrow('MISSION_RESPONSE_INVALID')
        client.dispose()
    })

    it('aborts in-flight requests on dispose and rejects later results', async () => {
        const requestState: {
            resolve: (value: unknown) => void
            signal?: AbortSignal
        } = { resolve: () => undefined }
        requestMock.mockImplementationOnce((_baseUrl, _id, _request, signal) => {
            requestState.signal = signal
            return new Promise((resolve) => {
                requestState.resolve = resolve
            })
        })
        const client = createMmoommBrowserMissionClient({ applicationId, workspaceId, widgetId })
        const pending = client.execute({
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.mission.list',
            payload: {}
        })

        client.dispose()
        expect(requestState.signal?.aborted).toBe(true)
        requestState.resolve(response(operationId))
        await expect(pending).rejects.toThrow('MISSION_CLIENT_DISPOSED')
        await expect(
            client.execute({
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.mission.list',
                payload: {}
            })
        ).rejects.toThrow('MISSION_CLIENT_DISPOSED')
    })
})
