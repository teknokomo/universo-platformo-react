import { z } from 'zod'
import { createMmoommDomainStore, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { readFieldNumber, readFieldString } from './runtimeMmoommCommandSupport'
import { normalizeShipOperationsCargoQuantity } from './runtimeMmoommShipOperationsData'
import { organizationFailure, storeFailure } from './runtimeMmoommOrganizationCommandSupport'
import { organizationPolicyOutcomeSchema, organizationStateSchema } from './runtimeMmoommOrganizationCommandContract'

export const MMOOMM_ORGANIZATION_OBJECTS = Object.freeze({
    organization: 'MmoommOrganization',
    member: 'MmoommOrganizationMember',
    invitation: 'MmoommOrganizationInvitation',
    storageItem: 'MmoommOrganizationStorageItem',
    journal: 'MmoommOrganizationJournalEntry',
    rules: 'MmoommOrganizationRules',
    item: 'MmoommItemDefinition'
})

export const MAX_ORGANIZATIONS_PER_ACTOR = 100
export const MAX_MEMBERS = 100
export const MAX_INVITATIONS = 500
export const MAX_STORAGE_ITEMS = 256
export const MAX_ITEM_DEFINITIONS = 500

const uuidV7Schema = z.uuidv7()
const itemCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_-]{0,63}$/u)
const itemUnitSchema = z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/u)
export const organizationRoleSchema = z.enum(['owner', 'manager', 'member'])
export const invitationRoleSchema = z.enum(['manager', 'member'])
export const invitationStatusSchema = z.enum(['pending', 'accepted', 'revoked', 'expired'])
export const memberStatusSchema = z.enum(['active', 'removed'])

export const organizationRulesSchema = z
    .object({
        defaultStorageCapacityUnits: z.number().int().min(1).max(1_000_000_000),
        maximumStorageCapacityUnits: z.number().int().min(1).max(1_000_000_000),
        maximumMembers: z.number().int().min(1).max(MAX_MEMBERS),
        maximumPendingInvitations: z.number().int().min(1).max(MAX_INVITATIONS),
        invitationLifetimeMs: z
            .number()
            .int()
            .min(1)
            .max(14 * 24 * 60 * 60 * 1000)
    })
    .strict()

const itemDefinitionSchema = z
    .object({
        id: uuidV7Schema,
        code: itemCodeSchema,
        unitCode: itemUnitSchema,
        nameEn: z.string().min(1).max(256),
        nameRu: z.string().min(1).max(256)
    })
    .strict()
export const shipCargoSchema = z.record(
    z
        .string()
        .min(1)
        .max(64)
        .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u),
    z
        .number()
        .finite()
        .gt(0)
        .max(1_000_000)
        .refine((quantity) => normalizeShipOperationsCargoQuantity(quantity) !== null)
        .transform((quantity) => normalizeShipOperationsCargoQuantity(quantity) as number)
)

export type DomainStore = ReturnType<typeof createMmoommDomainStore>
export type OrganizationState = z.infer<typeof organizationStateSchema>
export type OrganizationPolicyOutcome = z.infer<typeof organizationPolicyOutcomeSchema>
export type ItemDefinition = z.infer<typeof itemDefinitionSchema>

export const canonicalizeOrganizationUserId = (userId: string): string => userId.toLowerCase()

export type OrganizationAggregate = Readonly<{
    organizationRow: MmoommDomainRow
    memberRows: readonly MmoommDomainRow[]
    invitationRows: readonly MmoommDomainRow[]
    storageRows: readonly MmoommDomainRow[]
    snapshot: OrganizationState
}>

export const parseRequiredNumber = (row: MmoommDomainRow, field: string): number => {
    const value = readFieldNumber(row, field)
    if (!Number.isSafeInteger(value) || value < 0) organizationFailure('unavailable', 503, 'DATA_INVALID')
    return value
}

const parseNullableNumber = (row: MmoommDomainRow, field: string): number | null => {
    const value = row.fields[field]
    if (value === null || value === undefined) return null
    const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
    if (!Number.isSafeInteger(parsed) || parsed < 0) organizationFailure('unavailable', 503, 'DATA_INVALID')
    return parsed
}

export const parseOrganizationRules = async (store: DomainStore) => {
    const row = await store.findByField(MMOOMM_ORGANIZATION_OBJECTS.rules, 'Code', 'baseline', false)
    if (!row) return organizationFailure('unavailable', 503, 'RULES_UNAVAILABLE')
    const parsed = organizationRulesSchema.safeParse({
        defaultStorageCapacityUnits: readFieldNumber(row, 'DefaultStorageCapacityUnits'),
        maximumStorageCapacityUnits: readFieldNumber(row, 'MaximumStorageCapacityUnits'),
        maximumMembers: readFieldNumber(row, 'MaximumMembers'),
        maximumPendingInvitations: readFieldNumber(row, 'MaximumPendingInvitations'),
        invitationLifetimeMs: readFieldNumber(row, 'InvitationLifetimeMs')
    })
    if (!parsed.success) return organizationFailure('unavailable', 503, 'RULES_INVALID')
    if (parsed.data.defaultStorageCapacityUnits > parsed.data.maximumStorageCapacityUnits) {
        return organizationFailure('unavailable', 503, 'RULES_INVALID')
    }
    return parsed.data
}

const parseMemberRow = (row: MmoommDomainRow) => ({
    membershipId: row.id,
    userId: readFieldString(row, 'UserId'),
    role: organizationRoleSchema.parse(row.fields.Role),
    status: memberStatusSchema.parse(row.fields.Status),
    joinedAtMs: parseRequiredNumber(row, 'JoinedAtMs'),
    removedAtMs: parseNullableNumber(row, 'RemovedAtMs')
})

export const parseInvitationRow = (row: MmoommDomainRow) => ({
    invitationId: row.id,
    invitedUserId: canonicalizeOrganizationUserId(readFieldString(row, 'InvitedUserId')),
    invitedByUserId: readFieldString(row, 'InvitedByUserId'),
    role: invitationRoleSchema.parse(row.fields.Role),
    status: invitationStatusSchema.parse(row.fields.Status),
    createdAtMs: parseRequiredNumber(row, 'CreatedAtMs'),
    expiresAtMs: parseRequiredNumber(row, 'ExpiresAtMs'),
    acceptedAtMs: parseNullableNumber(row, 'AcceptedAtMs'),
    revokedAtMs: parseNullableNumber(row, 'RevokedAtMs')
})

const parseStorageRow = (row: MmoommDomainRow) => ({
    storageEntryId: row.id,
    itemDefinitionId: readFieldString(row, 'ItemDefinitionId'),
    resourceCode: itemCodeSchema.parse(readFieldString(row, 'ResourceCode')),
    unitCode: itemUnitSchema.parse(readFieldString(row, 'UnitCode')),
    quantity: parseRequiredNumber(row, 'Quantity'),
    revision: parseRequiredNumber(row, 'Revision')
})

export const loadOrganizationAggregate = async (
    store: DomainStore,
    organizationId: string,
    lock = true
): Promise<OrganizationAggregate> => {
    let organizationRow: MmoommDomainRow
    try {
        organizationRow = await store.findById(MMOOMM_ORGANIZATION_OBJECTS.organization, organizationId, lock)
    } catch (error) {
        return storeFailure(error)
    }
    if (readFieldString(organizationRow, 'OwnerUserId').length === 0) organizationFailure('unavailable', 503, 'DATA_INVALID')
    const [memberRows, invitationRows, storageRows] = await Promise.all([
        store.listByField({
            codename: MMOOMM_ORGANIZATION_OBJECTS.member,
            fieldCodename: 'OrganizationId',
            fieldValue: organizationId,
            limit: MAX_MEMBERS + 1
        }),
        store.listByField({
            codename: MMOOMM_ORGANIZATION_OBJECTS.invitation,
            fieldCodename: 'OrganizationId',
            fieldValue: organizationId,
            limit: MAX_INVITATIONS
        }),
        store.listByField({
            codename: MMOOMM_ORGANIZATION_OBJECTS.storageItem,
            fieldCodename: 'OrganizationId',
            fieldValue: organizationId,
            limit: MAX_STORAGE_ITEMS + 1
        })
    ])
    if (memberRows.length > MAX_MEMBERS || invitationRows.length > MAX_INVITATIONS || storageRows.length > MAX_STORAGE_ITEMS) {
        organizationFailure('unavailable', 503, 'DATA_LIMIT_EXCEEDED')
    }
    const members = memberRows.map(parseMemberRow)
    const invitations = invitationRows.map(parseInvitationRow)
    const storage = storageRows.map(parseStorageRow)
    if ([...memberRows, ...invitationRows, ...storageRows].some((row) => row.fields.OrganizationId !== organizationId)) {
        organizationFailure('unavailable', 503, 'DATA_INVALID')
    }
    const parsed = organizationStateSchema.safeParse({
        organizationId: organizationRow.id,
        ownerUserId: readFieldString(organizationRow, 'OwnerUserId'),
        name: readFieldString(organizationRow, 'Name'),
        description: typeof organizationRow.fields.Description === 'string' ? organizationRow.fields.Description : '',
        revision: parseRequiredNumber(organizationRow, 'Revision'),
        storageCapacityUnits: parseRequiredNumber(organizationRow, 'StorageCapacityUnits'),
        maximumMembers: parseRequiredNumber(organizationRow, 'MaximumMembers'),
        maximumPendingInvitations: parseRequiredNumber(organizationRow, 'MaximumPendingInvitations'),
        invitationLifetimeMs: parseRequiredNumber(organizationRow, 'InvitationLifetimeMs'),
        members,
        invitations,
        storage
    })
    if (!parsed.success) return organizationFailure('unavailable', 503, 'DATA_INVALID')
    return { organizationRow, memberRows, invitationRows, storageRows, snapshot: parsed.data }
}

export const readItemCatalog = async (store: DomainStore): Promise<ItemDefinition[]> => {
    const rows = await store.list({ codename: MMOOMM_ORGANIZATION_OBJECTS.item, limit: MAX_ITEM_DEFINITIONS, orderBy: 'Code' })
    if (rows.length >= MAX_ITEM_DEFINITIONS) organizationFailure('unavailable', 503, 'ITEM_CATALOG_LIMIT')
    const items = rows.map((row) => {
        const parsed = itemDefinitionSchema.safeParse({
            id: row.id,
            code: readFieldString(row, 'Code'),
            unitCode: readFieldString(row, 'UnitCode'),
            nameEn: readFieldString(row, 'NameEn'),
            nameRu: readFieldString(row, 'NameRu')
        })
        if (!parsed.success) return organizationFailure('unavailable', 503, 'ITEM_CATALOG_INVALID')
        return parsed.data
    })
    if (new Set(items.map((item) => item.code)).size !== items.length) organizationFailure('unavailable', 503, 'ITEM_CATALOG_AMBIGUOUS')
    return items
}
