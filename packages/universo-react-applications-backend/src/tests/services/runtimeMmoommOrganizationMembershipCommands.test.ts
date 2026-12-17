import type { DbExecutor } from '@universo-react/utils'
import type { MmoommRuntimeCommandContext } from '../../services/runtimeMmoommCommandTypes'
import type { MmoommOrganizationPolicyBridge } from '../../services/runtimeMmoommOrganizationCommandContract'
import type { DomainStore, OrganizationAggregate, OrganizationState } from '../../services/runtimeMmoommOrganizationData'
import { loadOrganizationAggregate } from '../../services/runtimeMmoommOrganizationData'
import { executeOrganizationMembershipCommand } from '../../services/runtimeMmoommOrganizationMembershipCommands'
import { MmoommDomainStoreError, type MmoommDomainRow } from '../../persistence/runtimeMmoommDomainStore'

jest.mock('../../services/runtimeMmoommOrganizationData', () => {
    const actual = jest.requireActual('../../services/runtimeMmoommOrganizationData')
    return { ...actual, loadOrganizationAggregate: jest.fn() }
})

const ids = {
    application: '019c0000-0000-7000-8000-000000000001',
    actor: '019c0000-0000-7000-8000-000000000002',
    organization: '019c0000-0000-7000-8000-000000000003',
    membership: '019c0000-0000-7000-8000-000000000004',
    invitation: '019c0000-0000-7000-8000-000000000005',
    invitee: '019c0000-0000-7000-8000-000000000006',
    operation: '019c0000-0000-7000-8000-000000000007'
} as const

const context: MmoommRuntimeCommandContext = {
    applicationId: ids.application,
    schemaName: 'runtime_app',
    actorId: ids.actor,
    workspaceId: null,
    workspacesEnabled: false,
    runtimeScopeId: 'organization-invite-test'
}

const createEventExecutor = (): DbExecutor => {
    const executor: DbExecutor = {
        query: async <T = unknown>() => [] as T[],
        transaction: async <T>(callback: (transaction: DbExecutor) => Promise<T>) => callback(executor),
        isReleased: () => false
    }
    return executor
}

const row = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, fields, version })

const snapshot: OrganizationState = {
    organizationId: ids.organization,
    ownerUserId: ids.actor,
    name: 'Wayfarers',
    description: '',
    revision: 1,
    storageCapacityUnits: 1000,
    maximumMembers: 20,
    maximumPendingInvitations: 20,
    invitationLifetimeMs: 86_400_000,
    members: [
        {
            membershipId: ids.membership,
            userId: ids.actor,
            role: 'owner',
            status: 'active',
            joinedAtMs: 1_800_000_000_000,
            removedAtMs: null
        }
    ],
    invitations: [],
    storage: []
}

const aggregate: OrganizationAggregate = {
    organizationRow: row(ids.organization, {}, 1),
    memberRows: [
        row(ids.membership, {
            OrganizationId: ids.organization,
            UserId: ids.actor,
            Role: 'owner',
            Status: 'active',
            JoinedAtMs: 1_800_000_000_000,
            RemovedAtMs: null
        })
    ],
    invitationRows: [],
    storageRows: [],
    snapshot
}

describe('MMOOMM organization membership commands', () => {
    beforeEach(() => {
        jest.mocked(loadOrganizationAggregate).mockReset().mockResolvedValue(aggregate)
    })

    it('canonicalizes invite UUIDs before policy comparison, persistence, and idempotency checks', async () => {
        const invitedUserId = ids.invitee.toUpperCase()
        const next: OrganizationState = {
            ...snapshot,
            revision: 2,
            invitations: [
                {
                    invitationId: ids.invitation,
                    invitedUserId,
                    invitedByUserId: ids.actor,
                    role: 'member',
                    status: 'pending',
                    createdAtMs: 1_800_000_000_000,
                    expiresAtMs: 1_800_086_400_000,
                    acceptedAtMs: null,
                    revokedAtMs: null
                }
            ]
        }
        const transition = jest.fn(() => ({
            ok: true as const,
            snapshot: next,
            eventType: 'organization.invitation.created',
            eventData: {}
        }))
        const policy = { transitionMmoommOrganizationState: transition } as unknown as MmoommOrganizationPolicyBridge
        const journalRows = new Map<string, MmoommDomainRow>()
        const inserted: Array<{ codename: string; rowId?: string; values: Readonly<Record<string, unknown>> }> = []
        const store = {
            lockAdvisory: jest.fn(async () => undefined),
            findById: jest.fn(async (_codename: string, rowId: string) => {
                const existing = journalRows.get(rowId)
                if (!existing) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
                return existing
            }),
            update: jest.fn(async (input: { rowId: string; values: Readonly<Record<string, unknown>> }) =>
                row(input.rowId, input.values, 2)
            ),
            insert: jest.fn(async (input: { codename: string; rowId?: string; values: Readonly<Record<string, unknown>> }) => {
                inserted.push(input)
                const saved = row(input.rowId ?? ids.invitation, { ...input.values })
                if (input.codename === 'MmoommOrganizationJournalEntry') journalRows.set(saved.id, saved)
                return saved
            })
        } as unknown as DomainStore

        const runInvite = (userId: string) =>
            executeOrganizationMembershipCommand({
                store,
                executor: createEventExecutor(),
                context,
                policy,
                operationId: ids.operation,
                commandName: 'mmoomm.organization.invite',
                payload: {
                    organizationId: ids.organization,
                    expectedRevision: 1,
                    invitedUserId: userId,
                    role: 'member'
                },
                nowMs: 1_800_000_000_000
            })

        const first = await runInvite(invitedUserId)
        const retry = await runInvite(ids.invitee)

        expect(first).toEqual(retry)
        expect(transition).toHaveBeenCalledTimes(1)
        expect(transition).toHaveBeenCalledWith(
            expect.objectContaining({ command: expect.objectContaining({ invitedUserId: ids.invitee }) })
        )
        expect(inserted).toContainEqual(
            expect.objectContaining({
                codename: 'MmoommOrganizationInvitation',
                values: expect.objectContaining({ InvitedUserId: ids.invitee })
            })
        )
        expect(inserted.filter(({ codename }) => codename === 'MmoommOrganizationInvitation')).toHaveLength(1)
        expect(first).toMatchObject({ response: { result: { invitation: { invitedUserId: ids.invitee } } } })
    })

    it('matches an existing invitation when the stored invited UUID uses different casing', async () => {
        const inviteeContext = { ...context, actorId: ids.invitee }
        const invitation = {
            invitationId: ids.invitation,
            invitedUserId: ids.invitee.toUpperCase(),
            invitedByUserId: ids.actor,
            role: 'member' as const,
            status: 'pending' as const,
            createdAtMs: 1_800_000_000_000,
            expiresAtMs: 1_800_086_400_000,
            acceptedAtMs: null,
            revokedAtMs: null
        }
        const currentAggregate: OrganizationAggregate = {
            ...aggregate,
            invitationRows: [
                row(ids.invitation, {
                    OrganizationId: ids.organization,
                    InvitedUserId: ids.invitee.toUpperCase(),
                    InvitedByUserId: ids.actor,
                    Role: 'member',
                    Status: 'pending',
                    CreatedAtMs: invitation.createdAtMs,
                    ExpiresAtMs: invitation.expiresAtMs,
                    AcceptedAtMs: null,
                    RevokedAtMs: null
                })
            ],
            snapshot: { ...snapshot, invitations: [invitation] }
        }
        jest.mocked(loadOrganizationAggregate).mockResolvedValueOnce(currentAggregate)
        const accepted: OrganizationState = {
            ...currentAggregate.snapshot,
            revision: 2,
            members: [
                ...snapshot.members,
                {
                    membershipId: ids.invitee,
                    userId: ids.invitee,
                    role: 'member',
                    status: 'active',
                    joinedAtMs: 1_800_000_000_000,
                    removedAtMs: null
                }
            ],
            invitations: [{ ...invitation, invitedUserId: ids.invitee, status: 'accepted', acceptedAtMs: 1_800_000_000_000 }]
        }
        const transition = jest.fn(() => ({
            ok: true as const,
            snapshot: accepted,
            eventType: 'organization.invitation.accepted',
            eventData: {}
        }))
        const policy = { transitionMmoommOrganizationState: transition } as unknown as MmoommOrganizationPolicyBridge
        const journalRows = new Map<string, MmoommDomainRow>()
        const store = {
            lockAdvisory: jest.fn(async () => undefined),
            findById: jest.fn(async (codename: string, rowId: string) => {
                if (codename === 'MmoommOrganizationInvitation') return currentAggregate.invitationRows[0]!
                const existing = journalRows.get(rowId)
                if (!existing) throw new MmoommDomainStoreError('ROW_NOT_FOUND')
                return existing
            }),
            update: jest.fn(async (input: { rowId: string; values: Readonly<Record<string, unknown>> }) =>
                row(input.rowId, input.values, 2)
            ),
            insert: jest.fn(async (input: { codename: string; rowId?: string; values: Readonly<Record<string, unknown>> }) => {
                const saved = row(input.rowId ?? ids.invitee, { ...input.values })
                if (input.codename === 'MmoommOrganizationJournalEntry') journalRows.set(saved.id, saved)
                return saved
            })
        } as unknown as DomainStore

        const result = await executeOrganizationMembershipCommand({
            store,
            executor: createEventExecutor(),
            context: inviteeContext,
            policy,
            operationId: ids.operation,
            commandName: 'mmoomm.organization.invitation.accept',
            payload: { organizationId: ids.organization, invitationId: ids.invitation, expectedRevision: 1 },
            nowMs: 1_800_000_000_000
        })

        expect(result).not.toBeNull()
        expect(transition).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({ actorUserId: ids.invitee }) }))
    })
})
