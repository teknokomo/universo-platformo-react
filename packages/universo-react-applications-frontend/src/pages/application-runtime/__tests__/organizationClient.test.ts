import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@universo-react/apps-template-mui/api/playcanvas-runtime', () => ({
    requestPlayCanvasWidgetApi: requestMock
}))

import { createMmoommBrowserOrganizationClient, type MmoommBrowserOrganizationCommand } from '../organizationClient'

const applicationId = '018f0000-0000-7000-8000-000000000301'
const workspaceId = '018f0000-0000-7000-8000-000000000302'
const widgetId = '018f0000-0000-7000-8000-000000000303'
const operationId = '018f0000-0000-7000-8000-000000000304'

const response = (id: string) => ({
    contractVersion: 1,
    operationId: id,
    status: 'completed',
    result: { organizations: [] }
})

afterEach(() => requestMock.mockReset())

describe('MMOOMM organization host capability', () => {
    it('sends organization commands through the authenticated, workspace-scoped route', async () => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId, widgetId })
        const command: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.directory.search',
            payload: { organizationId: '018f0000-0000-7000-8000-000000000305', search: 'pilot', locale: 'en' }
        }
        requestMock.mockResolvedValueOnce(response(operationId))

        await expect(client.execute(command)).resolves.toEqual(response(operationId))
        const inviteCommand: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.invite',
            payload: {
                organizationId: '018f0000-0000-7000-8000-000000000305',
                expectedRevision: 0,
                invitedUserId: '550e8400-e29b-41d4-a716-446655440017',
                role: 'member'
            }
        }
        requestMock.mockResolvedValueOnce(response(operationId))
        await expect(client.execute(inviteCommand)).resolves.toEqual(response(operationId))
        const treasuryCommand: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.treasury.deposit',
            payload: { organizationId: '018f0000-0000-7000-8000-000000000305', amountMinorUnits: 1_250 }
        }
        requestMock.mockResolvedValueOnce(response(operationId))
        await expect(client.execute(treasuryCommand)).resolves.toEqual(response(operationId))
        const marketInventoryCommand: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.market-inventory.deposit',
            payload: {
                organizationId: '018f0000-0000-7000-8000-000000000305',
                expectedRevision: 2,
                resourceCode: 'ORE',
                quantity: 3
            }
        }
        requestMock.mockResolvedValueOnce(response(operationId))
        await expect(client.execute(marketInventoryCommand)).resolves.toEqual(response(operationId))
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

    it('normalizes the raw organization treasury snapshot into the completed host response contract', async () => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.treasury.snapshot',
            payload: { organizationId: '018f0000-0000-7000-8000-000000000305' }
        }
        const snapshot = {
            organizationId: '018f0000-0000-7000-8000-000000000305',
            currencyCode: 'ISK',
            balanceMinorUnits: '0',
            canDeposit: true,
            canWithdraw: false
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

    it('does not normalize a mismatched treasury snapshot envelope as a raw snapshot', async () => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.treasury.snapshot',
            payload: { organizationId: '018f0000-0000-7000-8000-000000000305' }
        }
        requestMock.mockResolvedValueOnce(response('018f0000-0000-7000-8000-000000000399'))

        await expect(client.execute(command)).rejects.toThrow('ORGANIZATION_RESPONSE_INVALID')
        client.dispose()
    })

    it.each([
        ['mmoomm.organization.treasury.deposit', 'deposit'],
        ['mmoomm.organization.treasury.withdraw', 'withdrawal']
    ] as const)('normalizes a raw %s result only when its operation identity matches', async (commandName, movement) => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId: null, widgetId })
        const organizationId = '018f0000-0000-7000-8000-000000000305'
        const command: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName,
            payload: { organizationId, amountMinorUnits: 2 }
        }
        const result = {
            organizationId,
            currencyCode: 'CR',
            movement,
            amountMinorUnits: '2',
            balanceMinorUnits: '2',
            playerWalletBalanceMinorUnits: '1009998',
            operationId
        }
        requestMock.mockResolvedValueOnce(result)

        await expect(client.execute(command)).resolves.toEqual({
            contractVersion: 1,
            operationId,
            status: 'completed',
            result
        })
        client.dispose()
    })

    it('rejects a raw treasury mutation result with another operation identity', async () => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.treasury.deposit',
            payload: { organizationId: '018f0000-0000-7000-8000-000000000305', amountMinorUnits: 2 }
        }
        requestMock.mockResolvedValueOnce({
            organizationId: '018f0000-0000-7000-8000-000000000305',
            currencyCode: 'CR',
            movement: 'deposit',
            amountMinorUnits: '2',
            balanceMinorUnits: '2',
            playerWalletBalanceMinorUnits: '1009998',
            operationId: '018f0000-0000-7000-8000-000000000399'
        })

        await expect(client.execute(command)).rejects.toThrow('ORGANIZATION_RESPONSE_INVALID')
        client.dispose()
    })

    it('rejects privileged fields, invalid roles, malformed revisions and unknown commands before transport', async () => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId: null, widgetId })
        const invalidCommands = [
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.organization.invite',
                payload: {
                    organizationId: '018f0000-0000-7000-8000-000000000305',
                    expectedRevision: 0,
                    invitedUserId: '018f0000-0000-7000-8000-000000000306',
                    role: 'owner',
                    ownerUserId: '018f0000-0000-7000-8000-000000000307'
                }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.organization.member.remove',
                payload: {
                    organizationId: '018f0000-0000-7000-8000-000000000305',
                    expectedRevision: -1,
                    targetUserId: '018f0000-0000-7000-8000-000000000306'
                }
            },
            {
                contractVersion: 1,
                operationId,
                scope: 'runtime',
                commandName: 'mmoomm.admin.delete-user',
                payload: {}
            }
        ]

        for (const command of invalidCommands) await expect(client.execute(command as never)).rejects.toThrow()
        expect(requestMock).not.toHaveBeenCalled()
        client.dispose()
    })

    it('rejects mismatched responses and aborts pending requests during disposal', async () => {
        const client = createMmoommBrowserOrganizationClient({ applicationId, workspaceId: null, widgetId })
        const command: MmoommBrowserOrganizationCommand = {
            contractVersion: 1,
            operationId,
            scope: 'runtime',
            commandName: 'mmoomm.organization.list',
            payload: {}
        }
        requestMock.mockResolvedValueOnce(response('018f0000-0000-7000-8000-000000000399'))
        await expect(client.execute(command)).rejects.toThrow('ORGANIZATION_RESPONSE_INVALID')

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
        await expect(request).rejects.toThrow('ORGANIZATION_CLIENT_DISPOSED')
        await expect(client.execute(command)).rejects.toThrow('ORGANIZATION_CLIENT_DISPOSED')
    })
})
