import type { DbExecutor } from '@universo-react/utils'
import { ApplicationMembershipState } from '@universo-react/types'
import { listApplicationMemberDisplayRecords, listApplicationMembers } from '../../persistence/applicationsStore'
import { resolveRuntimeWorkspaceAccess } from '../../services/applicationWorkspaces'
import { loadOrganizationAggregate } from '../../services/runtimeMmoommOrganizationData'
import { executeOrganizationQueryCommand } from '../../services/runtimeMmoommOrganizationQueryCommands'

jest.mock('../../persistence/applicationsStore', () => ({
    listApplicationMembers: jest.fn(),
    listApplicationMemberDisplayRecords: jest.fn()
}))

jest.mock('../../services/applicationWorkspaces', () => ({ resolveRuntimeWorkspaceAccess: jest.fn() }))

jest.mock('../../services/runtimeMmoommOrganizationData', () => {
    const actual = jest.requireActual('../../services/runtimeMmoommOrganizationData')
    return { ...actual, loadOrganizationAggregate: jest.fn(), readItemCatalog: jest.fn().mockResolvedValue([]) }
})

const ids = {
    application: '019c0000-0000-7000-8000-000000000001',
    actor: '019c0000-0000-7000-8000-000000000002',
    organization: '019c0000-0000-7000-8000-000000000003',
    existingMember: '019c0000-0000-7000-8000-000000000004',
    pendingInvite: '019c0000-0000-7000-8000-000000000005',
    eligibleMember: '019c0000-0000-7000-8000-000000000006',
    otherWorkspaceMember: '019c0000-0000-7000-8000-000000000007',
    workspace: '019c0000-0000-7000-8000-000000000008',
    operation: '019c0000-0000-7000-8000-000000000009'
} as const

const executor = { query: jest.fn() } as unknown as DbExecutor
const context = {
    applicationId: ids.application,
    schemaName: 'app_019c0000000000000000000000000001',
    actorId: ids.actor,
    workspaceId: ids.workspace,
    workspacesEnabled: true,
    runtimeScopeId: 'organization-query-test'
}

const executeDirectorySearch = () =>
    executeOrganizationQueryCommand({
        store: {} as never,
        executor,
        context,
        actorId: ids.actor,
        commandName: 'mmoomm.organization.directory.search',
        operationId: ids.operation,
        payload: { organizationId: ids.organization, search: 'pilot', locale: 'en' },
        nowMs: 1_800_000_000_000
    })

describe('MMOOMM organization query commands', () => {
    beforeEach(() => {
        jest.mocked(listApplicationMemberDisplayRecords).mockReset()
        jest.mocked(listApplicationMembers).mockReset()
        jest.mocked(resolveRuntimeWorkspaceAccess).mockReset()
        jest.mocked(loadOrganizationAggregate).mockReset()
        jest.mocked(loadOrganizationAggregate).mockResolvedValue({
            snapshot: {
                members: [
                    { userId: ids.actor, role: 'manager', status: 'active' },
                    { userId: ids.existingMember, role: 'member', status: 'active' }
                ],
                invitations: [{ invitedUserId: ids.pendingInvite, status: 'pending', expiresAtMs: 1_900_000_000_000 }]
            }
        } as never)
        jest.mocked(listApplicationMembers).mockResolvedValue({
            items: [
                { userId: ids.actor, nickname: 'Pilot', email: 'pilot@example.test' },
                { userId: ids.existingMember, nickname: 'Member', email: 'member@example.test' },
                { userId: ids.pendingInvite, nickname: 'Invited', email: 'invited@example.test' },
                { userId: ids.eligibleMember, nickname: 'New Pilot', email: 'new-pilot@example.test' },
                { userId: ids.otherWorkspaceMember, nickname: 'Other Pilot', email: 'other@example.test' }
            ],
            total: 5
        } as never)
        jest.mocked(resolveRuntimeWorkspaceAccess).mockImplementation(async (_executor, input) => ({
            membershipState: ApplicationMembershipState.JOINED,
            defaultWorkspaceId: ids.workspace,
            allowedWorkspaceIds: input.userId === ids.eligibleMember ? [ids.workspace] : []
        }))
    })

    it('limits invite search to eligible application and workspace members and omits already linked users', async () => {
        const result = await executeDirectorySearch()

        expect(listApplicationMembers).toHaveBeenCalledWith(executor, {
            applicationId: ids.application,
            limit: 50,
            offset: 0,
            sortBy: 'created',
            sortOrder: 'asc',
            search: 'pilot'
        })
        expect(result?.response).toMatchObject({
            result: {
                users: [{ userId: ids.eligibleMember, displayName: 'New Pilot' }]
            }
        })
    })

    it('denies directory search to ordinary organization members before querying application users', async () => {
        jest.mocked(loadOrganizationAggregate).mockResolvedValueOnce({
            snapshot: { members: [{ userId: ids.actor, role: 'member', status: 'active' }], invitations: [] }
        } as never)

        await expect(executeDirectorySearch()).rejects.toMatchObject({ statusCode: 403 })
        expect(listApplicationMembers).not.toHaveBeenCalled()
    })

    it('uses a localized generic display name instead of exposing an auth email', async () => {
        jest.mocked(loadOrganizationAggregate).mockResolvedValueOnce({
            snapshot: {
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
                        membershipId: ids.actor,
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
        } as never)
        jest.mocked(listApplicationMemberDisplayRecords).mockResolvedValueOnce([
            { userId: ids.actor, nickname: null, email: 'private@example.test' }
        ])

        const result = await executeOrganizationQueryCommand({
            store: {} as never,
            executor,
            context,
            actorId: ids.actor,
            commandName: 'mmoomm.organization.snapshot',
            operationId: ids.operation,
            payload: { organizationId: ids.organization, locale: 'en' },
            nowMs: 1_800_000_000_000
        })

        expect(result?.response).toMatchObject({
            result: { organization: { members: [{ userId: ids.actor, displayName: 'Member' }] } }
        })
        expect(JSON.stringify(result)).not.toContain('private@example.test')
    })

    it('finds invitations stored with uppercase UUIDs', async () => {
        const invitation = {
            id: '019c0000-0000-7000-8000-000000000010',
            version: 1,
            fields: {
                OrganizationId: ids.organization,
                InvitedUserId: ids.actor.toUpperCase(),
                InvitedByUserId: ids.eligibleMember,
                Role: 'member',
                Status: 'pending',
                CreatedAtMs: 1_800_000_000_000,
                ExpiresAtMs: 1_900_000_000_000,
                AcceptedAtMs: null,
                RevokedAtMs: null
            }
        }
        const listByField = jest.fn(async (params: { fieldValue: unknown }) =>
            params.fieldValue === ids.actor.toUpperCase() ? [invitation] : []
        )
        const store = {
            listByField,
            findById: jest.fn(async () => ({ id: ids.organization, version: 1, fields: { Name: 'Wayfarers', Revision: 3 } }))
        } as never

        const result = await executeOrganizationQueryCommand({
            store,
            executor,
            context,
            actorId: ids.actor,
            commandName: 'mmoomm.organization.invitations.list',
            operationId: ids.operation,
            payload: {},
            nowMs: 1_800_000_000_000
        })

        expect(listByField).toHaveBeenCalledTimes(2)
        expect(listByField.mock.calls.map(([params]) => params.fieldValue)).toEqual([ids.actor, ids.actor.toUpperCase()])
        expect(result?.response).toMatchObject({
            result: {
                invitations: [
                    {
                        organizationId: ids.organization,
                        organizationName: 'Wayfarers',
                        invitationId: invitation.id,
                        role: 'member',
                        expiresAtMs: 1_900_000_000_000
                    }
                ]
            }
        })
    })
})
