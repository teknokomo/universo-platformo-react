import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserOnboardingClient, type MmoommBrowserOnboardingCommand } from '../onboardingClient'

const applicationId = '018f0000-0000-7000-8000-000000000201'
const workspaceId = '018f0000-0000-7000-8000-000000000202'
const widgetId = '018f0000-0000-7000-8000-000000000203'
const operationId = '018f0000-0000-7000-8000-000000000204'

const response = (id: string) => ({
    contractVersion: 1,
    operationId: id,
    status: 'completed',
    result: { kind: 'snapshot', revision: 1 }
})

afterEach(() => requestMock.mockReset())

describe('MMOOMM onboarding host capability', () => {
    it('sends strict snapshot and selection commands through the authenticated widget/workspace route', async () => {
        const client = createMmoommBrowserOnboardingClient({ applicationId, workspaceId, widgetId })
        const commands: MmoommBrowserOnboardingCommand[] = [
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.snapshot',
                payload: {}
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000205',
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.update',
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'scout', worldCode: 'SOL' }
                }
            },
            {
                contractVersion: 1,
                operationId: '018f0000-0000-7000-8000-000000000206',
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.update',
                payload: {
                    expectedRevision: 1,
                    change: { type: 'settings-update', settings: { locale: 'ru', theme: 'dark', cameraSensitivity: 120 } }
                }
            }
        ]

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

    it('rejects extra client identity fields, malformed values and unsupported commands before transport', async () => {
        const client = createMmoommBrowserOnboardingClient({ applicationId, workspaceId: null, widgetId })
        const invalidCommands = [
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.snapshot',
                payload: { actorId: '018f0000-0000-7000-8000-000000000299' }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.update',
                payload: { expectedRevision: 0, ownerUserId: '018f0000-0000-7000-8000-000000000299', change: { type: 'training-skip' } }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.update',
                payload: {
                    expectedRevision: 0,
                    change: { type: 'select-start', avatarCode: 'robot-amber', shipModelCode: 'scout', worldCode: 'SOL', credits: 999 }
                }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.onboarding.update',
                payload: { expectedRevision: -1, change: { type: 'training-resume' } }
            }
        ]

        for (const command of invalidCommands) {
            await expect(client.execute(command as never)).rejects.toThrow()
        }
        expect(requestMock).not.toHaveBeenCalled()
        client.dispose()
    })

    it('rejects a mismatched response and aborts pending work on dispose', async () => {
        requestMock.mockResolvedValueOnce(response('018f0000-0000-7000-8000-000000000299'))
        const client = createMmoommBrowserOnboardingClient({ applicationId, workspaceId, widgetId })
        const command: MmoommBrowserOnboardingCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.onboarding.snapshot',
            payload: {}
        }
        await expect(client.execute(command)).rejects.toThrow('ONBOARDING_RESPONSE_INVALID')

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
        await expect(request).rejects.toThrow('ONBOARDING_CLIENT_DISPOSED')
        await expect(client.execute(command)).rejects.toThrow('ONBOARDING_CLIENT_DISPOSED')
    })
})
