import type { MmoommDomainRow } from '../../persistence/runtimeMmoommDomainStore'
import type { DomainStore, OrganizationAggregate, OrganizationState } from '../../services/runtimeMmoommOrganizationData'
import { persistSnapshot } from '../../services/runtimeMmoommOrganizationPersistence'

const ids = {
    organization: '019c0000-0000-7000-8000-000000000001',
    owner: '019c0000-0000-7000-8000-000000000002',
    storage: '019c0000-0000-7000-8000-000000000003',
    item: '019c0000-0000-7000-8000-000000000004',
    invitation: '019c0000-0000-7000-8000-000000000005',
    invitee: '019c0000-0000-7000-8000-000000000006'
} as const

const snapshot = (overrides: Partial<OrganizationState> = {}): OrganizationState => ({
    organizationId: ids.organization,
    ownerUserId: ids.owner,
    name: 'Wayfarers',
    description: '',
    revision: 1,
    storageCapacityUnits: 1000,
    maximumMembers: 20,
    maximumPendingInvitations: 20,
    invitationLifetimeMs: 86_400_000,
    members: [],
    invitations: [],
    storage: [],
    ...overrides
})

const row = (id: string, fields: Record<string, unknown>, version = 1): MmoommDomainRow => ({ id, fields, version })

const aggregate = (storageRows: readonly MmoommDomainRow[] = []): OrganizationAggregate => ({
    organizationRow: row(ids.organization, {}, 1),
    memberRows: [],
    invitationRows: [],
    storageRows,
    snapshot: snapshot({
        storage: storageRows.map((entry) => ({
            storageEntryId: entry.id,
            itemDefinitionId: ids.item,
            resourceCode: 'ORE',
            unitCode: 'unit',
            quantity: Number(entry.fields.Quantity),
            revision: Number(entry.fields.Revision)
        }))
    })
})

describe('MMOOMM organization persistence', () => {
    it('zeros persisted storage rows omitted from the next product snapshot', async () => {
        const previousStorage = row(ids.storage, { Quantity: 9, Revision: 4 }, 7)
        const current = aggregate([previousStorage])
        const store = { update: jest.fn(), insert: jest.fn() } as unknown as DomainStore

        await persistSnapshot(store, current, snapshot({ revision: 2, storage: [] }), 1_800_000_000_123)

        expect(store.update).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommOrganizationStorageItem',
                rowId: ids.storage,
                expectedVersion: 7,
                values: { Quantity: 0, Revision: 5, UpdatedAtMs: 1_800_000_000_123 }
            })
        )
        expect(store.insert).not.toHaveBeenCalled()
    })

    it('canonicalizes invited user UUIDs before writing snapshot rows', async () => {
        const current = aggregate()
        const store = { update: jest.fn(), insert: jest.fn() } as unknown as DomainStore
        const invitedUserId = ids.invitee.toUpperCase()

        await persistSnapshot(
            store,
            current,
            snapshot({
                revision: 2,
                invitations: [
                    {
                        invitationId: ids.invitation,
                        invitedUserId,
                        invitedByUserId: ids.owner,
                        role: 'member',
                        status: 'pending',
                        createdAtMs: 1_800_000_000_000,
                        expiresAtMs: 1_800_086_400_000,
                        acceptedAtMs: null,
                        revokedAtMs: null
                    }
                ]
            }),
            1_800_000_000_123
        )

        expect(store.insert).toHaveBeenCalledWith(
            expect.objectContaining({
                codename: 'MmoommOrganizationInvitation',
                rowId: ids.invitation,
                values: expect.objectContaining({ InvitedUserId: ids.invitee })
            })
        )
    })
})
