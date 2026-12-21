import type { DbExecutor } from '@universo-react/utils'
import {
    appendRuntimeOrganizationTreasuryMovement,
    getRuntimeOrganizationTreasuryBalance,
    lockRuntimeOrganizationTreasury
} from '../../persistence/runtimeOrganizationTreasuryStore'
import {
    appendRuntimeMmoommWalletMovement,
    lockRuntimeMmoommWallet,
    readRuntimeMmoommWalletBalanceUnits
} from '../../services/runtimeMmoommWalletLedger'
import { resolveEconomyConstants } from '../../services/runtimeEconomySupport'
import type { DomainStore } from '../../services/runtimeMmoommOrganizationData'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'
import { executeOrganizationTreasuryCommand } from '../../services/runtimeMmoommOrganizationTreasuryCommands'

jest.mock('../../persistence/runtimeOrganizationTreasuryStore', () => {
    const actual = jest.requireActual('../../persistence/runtimeOrganizationTreasuryStore')
    return {
        ...actual,
        appendRuntimeOrganizationTreasuryMovement: jest.fn(),
        getRuntimeOrganizationTreasuryBalance: jest.fn(),
        lockRuntimeOrganizationTreasury: jest.fn()
    }
})

jest.mock('../../services/runtimeMmoommWalletLedger', () => ({
    appendRuntimeMmoommWalletMovement: jest.fn(),
    lockRuntimeMmoommWallet: jest.fn(),
    readRuntimeMmoommWalletBalanceUnits: jest.fn()
}))

jest.mock('../../services/runtimeEconomySupport', () => ({
    readStringConstant: (constants: Record<string, unknown>, key: string) => constants[key],
    resolveEconomyConstants: jest.fn()
}))

const ids = {
    application: '019c2000-0000-7000-8000-000000000001',
    actor: '019c2000-0000-7000-8000-000000000002',
    organization: '019c2000-0000-7000-8000-000000000003',
    membership: '019c2000-0000-7000-8000-000000000004',
    workspace: '019c2000-0000-7000-8000-000000000005',
    operation: '019c2000-0000-7000-8000-000000000006',
    walletFact: '019c2000-0000-7000-8000-000000000007'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'app_019c2000000070008000000000000001',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'organization-treasury-test'
}

const executor = {} as DbExecutor
const events: string[] = []

type Membership = { role: 'owner' | 'manager' | 'member'; status: 'active' | 'removed' }

const createStore = (membership: Membership): DomainStore => {
    const organizationRow = {
        id: ids.organization,
        version: 1,
        fields: {
            OwnerUserId: ids.actor,
            Name: 'Wayfarers',
            Description: '',
            Revision: 1,
            StorageCapacityUnits: 1_000,
            MaximumMembers: 20,
            MaximumPendingInvitations: 20,
            InvitationLifetimeMs: 86_400_000
        }
    }
    const findById = jest.fn(async (_codename: string, _rowId: string, lock = true) => {
        events.push(lock ? 'lock:organization-row' : 'read:organization-row')
        return organizationRow
    })
    const listByField = jest.fn(async ({ codename }: { codename: string }) => {
        if (codename === 'MmoommOrganizationMember') {
            events.push('read:organization-members')
            return [
                {
                    id: ids.membership,
                    version: 1,
                    fields: {
                        OrganizationId: ids.organization,
                        UserId: ids.actor,
                        Role: membership.role,
                        Status: membership.status,
                        JoinedAtMs: 1_800_000_000_000,
                        RemovedAtMs: membership.status === 'removed' ? 1_800_000_000_100 : null
                    }
                }
            ]
        }
        if (codename === 'MmoommOrganizationInvitation') events.push('read:organization-invitations')
        if (codename === 'MmoommOrganizationStorageItem') events.push('read:organization-storage')
        return []
    })
    const lockAdvisory = jest.fn(async (_key: string) => {
        events.push('lock:organization-advisory')
    })

    return { findById, listByField, lockAdvisory } as unknown as DomainStore
}

const executeTreasuryCommand = (
    store: DomainStore,
    commandName: 'mmoomm.organization.treasury.deposit' | 'mmoomm.organization.treasury.withdraw'
) =>
    executeOrganizationTreasuryCommand({
        executor,
        store,
        context,
        operationId: ids.operation,
        commandName,
        payload: { organizationId: ids.organization, amountMinorUnits: 250 },
        nowMs: 1_800_000_000_500
    })

describe('MMOOMM organization treasury mutation locking', () => {
    beforeEach(() => {
        events.length = 0
        jest.mocked(resolveEconomyConstants).mockReset()
        jest.mocked(resolveEconomyConstants).mockImplementation(async () => {
            events.push('resolve:currency')
            return { CurrencyCode: 'CREDITS' } as never
        })

        jest.mocked(lockRuntimeMmoommWallet)
            .mockReset()
            .mockImplementation(async () => {
                events.push('lock:player-wallet')
            })
        jest.mocked(lockRuntimeOrganizationTreasury)
            .mockReset()
            .mockImplementation(async () => {
                events.push('lock:organization-treasury')
            })
        jest.mocked(getRuntimeOrganizationTreasuryBalance)
            .mockReset()
            .mockImplementation(async () => {
                events.push('read:organization-treasury-balance')
                return '1000'
            })
        jest.mocked(appendRuntimeOrganizationTreasuryMovement)
            .mockReset()
            .mockImplementation(async () => {
                events.push('append:organization-treasury')
                return { balanceAfterMinorUnits: '750' } as never
            })
        jest.mocked(appendRuntimeMmoommWalletMovement)
            .mockReset()
            .mockImplementation(async () => {
                events.push('append:player-wallet')
                return { factId: ids.walletFact, idempotent: false }
            })
        jest.mocked(readRuntimeMmoommWalletBalanceUnits)
            .mockReset()
            .mockImplementation(async () => {
                events.push('read:player-wallet-balance')
                return 8_250
            })
    })

    it('locks wallet, treasury, and organization rows before reading the current balance and appending', async () => {
        const store = createStore({ role: 'manager', status: 'active' })

        const result = await executeTreasuryCommand(store, 'mmoomm.organization.treasury.withdraw')

        expect(events).toEqual([
            'resolve:currency',
            'lock:player-wallet',
            'lock:organization-treasury',
            'lock:organization-advisory',
            'lock:organization-row',
            'read:organization-members',
            'read:organization-invitations',
            'read:organization-storage',
            'read:organization-treasury-balance',
            'append:organization-treasury',
            'append:player-wallet',
            'read:player-wallet-balance'
        ])
        expect(result?.response).toMatchObject({
            movement: 'withdrawal',
            amountMinorUnits: '250',
            balanceMinorUnits: '750',
            playerWalletBalanceMinorUnits: '8250'
        })
    })

    it('revalidates a removed membership under locks before any ledger append', async () => {
        const store = createStore({ role: 'manager', status: 'removed' })

        await expect(executeTreasuryCommand(store, 'mmoomm.organization.treasury.deposit')).rejects.toMatchObject({
            statusCode: 403
        })

        expect(events).toEqual([
            'resolve:currency',
            'lock:player-wallet',
            'lock:organization-treasury',
            'lock:organization-advisory',
            'lock:organization-row',
            'read:organization-members',
            'read:organization-invitations',
            'read:organization-storage'
        ])
        expect(appendRuntimeOrganizationTreasuryMovement).not.toHaveBeenCalled()
        expect(appendRuntimeMmoommWalletMovement).not.toHaveBeenCalled()
    })

    it('revalidates a downgraded member role under locks before any ledger append', async () => {
        const store = createStore({ role: 'member', status: 'active' })

        await expect(executeTreasuryCommand(store, 'mmoomm.organization.treasury.withdraw')).rejects.toMatchObject({
            statusCode: 403
        })

        expect(events).toEqual([
            'resolve:currency',
            'lock:player-wallet',
            'lock:organization-treasury',
            'lock:organization-advisory',
            'lock:organization-row',
            'read:organization-members',
            'read:organization-invitations',
            'read:organization-storage'
        ])
        expect(appendRuntimeOrganizationTreasuryMovement).not.toHaveBeenCalled()
        expect(appendRuntimeMmoommWalletMovement).not.toHaveBeenCalled()
    })
})
