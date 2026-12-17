import type { DomainStore, OrganizationAggregate, OrganizationState } from './runtimeMmoommOrganizationData'
import { canonicalizeOrganizationUserId, MMOOMM_ORGANIZATION_OBJECTS } from './runtimeMmoommOrganizationData'
import { organizationFailure } from './runtimeMmoommOrganizationCommandSupport'

export const assertOrganizationSchema = async (store: DomainStore): Promise<void> => {
    const objects = await Promise.all(Object.values(MMOOMM_ORGANIZATION_OBJECTS).map((codename) => store.resolveObject(codename)))
    const [organization, member, invitation, storageItem, journal, rules, item] = objects
    const expected: Array<{ object: NonNullable<typeof organization>; fields: ReadonlyArray<readonly [string, string]> }> = [
        {
            object: organization!,
            fields: [
                ['Name', 'STRING'],
                ['Description', 'STRING'],
                ['OwnerUserId', 'STRING'],
                ['Revision', 'NUMBER'],
                ['StorageCapacityUnits', 'NUMBER'],
                ['MaximumMembers', 'NUMBER'],
                ['MaximumPendingInvitations', 'NUMBER'],
                ['InvitationLifetimeMs', 'NUMBER'],
                ['CreatedAtMs', 'NUMBER']
            ]
        },
        {
            object: member!,
            fields: [
                ['OrganizationId', 'REF'],
                ['UserId', 'STRING'],
                ['Role', 'STRING'],
                ['Status', 'STRING'],
                ['JoinedAtMs', 'NUMBER'],
                ['RemovedAtMs', 'NUMBER']
            ]
        },
        {
            object: invitation!,
            fields: [
                ['OrganizationId', 'REF'],
                ['InvitedUserId', 'STRING'],
                ['InvitedByUserId', 'STRING'],
                ['Role', 'STRING'],
                ['Status', 'STRING'],
                ['CreatedAtMs', 'NUMBER'],
                ['ExpiresAtMs', 'NUMBER'],
                ['AcceptedAtMs', 'NUMBER'],
                ['RevokedAtMs', 'NUMBER']
            ]
        },
        {
            object: storageItem!,
            fields: [
                ['OrganizationId', 'REF'],
                ['ItemDefinitionId', 'REF'],
                ['ResourceCode', 'STRING'],
                ['UnitCode', 'STRING'],
                ['Quantity', 'NUMBER'],
                ['Revision', 'NUMBER'],
                ['UpdatedAtMs', 'NUMBER']
            ]
        },
        {
            object: journal!,
            fields: [
                ['OrganizationId', 'REF'],
                ['ActorUserId', 'STRING'],
                ['OperationId', 'STRING'],
                ['RequestFingerprint', 'STRING'],
                ['EventType', 'STRING'],
                ['TargetUserId', 'STRING'],
                ['ItemDefinitionId', 'REF'],
                ['ResourceCode', 'STRING'],
                ['UnitCode', 'STRING'],
                ['Quantity', 'NUMBER'],
                ['ResultJson', 'STRING'],
                ['OccurredAtMs', 'NUMBER']
            ]
        },
        {
            object: rules!,
            fields: [
                ['Code', 'STRING'],
                ['DefaultStorageCapacityUnits', 'NUMBER'],
                ['MaximumStorageCapacityUnits', 'NUMBER'],
                ['MaximumMembers', 'NUMBER'],
                ['MaximumPendingInvitations', 'NUMBER'],
                ['InvitationLifetimeMs', 'NUMBER']
            ]
        },
        {
            object: item!,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['UnitCode', 'STRING']
            ]
        }
    ]
    for (const item of expected) {
        for (const [field, dataType] of item.fields) {
            if (item.object.fields.get(field)?.dataType !== dataType) organizationFailure('unavailable', 503, 'SCHEMA_UNAVAILABLE')
        }
    }
}
export const persistSnapshot = async (
    store: DomainStore,
    aggregate: OrganizationAggregate,
    next: OrganizationState,
    nowMs: number
): Promise<void> => {
    if (next.organizationId !== aggregate.snapshot.organizationId || next.revision !== aggregate.snapshot.revision + 1) {
        organizationFailure('conflict', 409, 'CONFLICT')
    }
    await store.update({
        codename: MMOOMM_ORGANIZATION_OBJECTS.organization,
        rowId: aggregate.organizationRow.id,
        expectedVersion: aggregate.organizationRow.version,
        values: {
            Name: next.name,
            Description: next.description,
            Revision: next.revision,
            StorageCapacityUnits: next.storageCapacityUnits,
            MaximumMembers: next.maximumMembers,
            MaximumPendingInvitations: next.maximumPendingInvitations,
            InvitationLifetimeMs: next.invitationLifetimeMs
        }
    })

    const previousMembers = new Map(aggregate.memberRows.map((row) => [row.id, row]))
    for (const member of next.members) {
        const row = previousMembers.get(member.membershipId)
        const values = {
            OrganizationId: next.organizationId,
            UserId: member.userId,
            Role: member.role,
            Status: member.status,
            JoinedAtMs: member.joinedAtMs,
            RemovedAtMs: member.removedAtMs
        }
        if (row) {
            const changed = Object.entries(values).some(([field, value]) => row.fields[field] !== value)
            if (changed) {
                await store.update({
                    codename: MMOOMM_ORGANIZATION_OBJECTS.member,
                    rowId: row.id,
                    expectedVersion: row.version,
                    values
                })
            }
        } else {
            await store.insert({ codename: MMOOMM_ORGANIZATION_OBJECTS.member, rowId: member.membershipId, values })
        }
    }

    const previousInvitations = new Map(aggregate.invitationRows.map((row) => [row.id, row]))
    for (const invitation of next.invitations) {
        const row = previousInvitations.get(invitation.invitationId)
        const values = {
            OrganizationId: next.organizationId,
            InvitedUserId: canonicalizeOrganizationUserId(invitation.invitedUserId),
            InvitedByUserId: invitation.invitedByUserId,
            Role: invitation.role,
            Status: invitation.status,
            CreatedAtMs: invitation.createdAtMs,
            ExpiresAtMs: invitation.expiresAtMs,
            AcceptedAtMs: invitation.acceptedAtMs,
            RevokedAtMs: invitation.revokedAtMs
        }
        if (row) {
            const changed = Object.entries(values).some(([field, value]) => row.fields[field] !== value)
            if (changed) {
                await store.update({
                    codename: MMOOMM_ORGANIZATION_OBJECTS.invitation,
                    rowId: row.id,
                    expectedVersion: row.version,
                    values
                })
            }
        } else {
            await store.insert({ codename: MMOOMM_ORGANIZATION_OBJECTS.invitation, rowId: invitation.invitationId, values })
        }
    }

    const previousStorage = new Map(aggregate.storageRows.map((row) => [row.id, row]))
    for (const storage of next.storage) {
        const row = previousStorage.get(storage.storageEntryId)
        const values = {
            OrganizationId: next.organizationId,
            ItemDefinitionId: storage.itemDefinitionId,
            ResourceCode: storage.resourceCode,
            UnitCode: storage.unitCode,
            Quantity: storage.quantity,
            Revision: storage.revision,
            UpdatedAtMs: nowMs
        }
        if (row) {
            const changed = Object.entries(values).some(([field, value]) => row.fields[field] !== value)
            if (changed) {
                await store.update({
                    codename: MMOOMM_ORGANIZATION_OBJECTS.storageItem,
                    rowId: row.id,
                    expectedVersion: row.version,
                    values
                })
            }
        } else {
            await store.insert({ codename: MMOOMM_ORGANIZATION_OBJECTS.storageItem, rowId: storage.storageEntryId, values })
        }
    }

    const nextStorageIds = new Set(next.storage.map((storage) => storage.storageEntryId))
    for (const row of aggregate.storageRows) {
        if (nextStorageIds.has(row.id) || Number(row.fields.Quantity) === 0) continue
        const currentRevision = Number(row.fields.Revision)
        if (!Number.isSafeInteger(currentRevision) || currentRevision < 0 || currentRevision >= Number.MAX_SAFE_INTEGER) {
            organizationFailure('unavailable', 503, 'DATA_INVALID')
        }
        await store.update({
            codename: MMOOMM_ORGANIZATION_OBJECTS.storageItem,
            rowId: row.id,
            expectedVersion: row.version,
            values: {
                Quantity: 0,
                Revision: currentRevision + 1,
                UpdatedAtMs: nowMs
            }
        })
    }
}

export const persistCreatedOrganization = async (store: DomainStore, snapshot: OrganizationState, nowMs: number): Promise<void> => {
    const owner = snapshot.members[0]
    if (!owner || owner.userId !== snapshot.ownerUserId || owner.role !== 'owner')
        organizationFailure('unavailable', 503, 'POLICY_OUTPUT_INVALID')
    await store.insert({
        codename: MMOOMM_ORGANIZATION_OBJECTS.organization,
        rowId: snapshot.organizationId,
        values: {
            Name: snapshot.name,
            Description: snapshot.description,
            OwnerUserId: snapshot.ownerUserId,
            Revision: snapshot.revision,
            StorageCapacityUnits: snapshot.storageCapacityUnits,
            MaximumMembers: snapshot.maximumMembers,
            MaximumPendingInvitations: snapshot.maximumPendingInvitations,
            InvitationLifetimeMs: snapshot.invitationLifetimeMs,
            CreatedAtMs: nowMs
        }
    })
    await store.insert({
        codename: MMOOMM_ORGANIZATION_OBJECTS.member,
        rowId: owner.membershipId,
        values: {
            OrganizationId: snapshot.organizationId,
            UserId: owner.userId,
            Role: owner.role,
            Status: owner.status,
            JoinedAtMs: owner.joinedAtMs,
            RemovedAtMs: owner.removedAtMs
        }
    })
}
