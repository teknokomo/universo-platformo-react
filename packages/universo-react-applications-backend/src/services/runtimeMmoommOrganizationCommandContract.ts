import { uuidV7Schema } from '@universo-react/types'
import { z } from 'zod'
import { UpdateFailure } from '../shared/runtimeHelpers'
import type { MmoommShipOperationsPolicy } from './runtimeMmoommShipOperationsContract'
import { containsAsciiControlCharacters } from '../utils/asciiControlCharacters'

const MAX_QUANTITY = 1_000_000
const userIdSchema = z.string().uuid()
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const resourceCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_-]{0,63}$/u)
const roleSchema = z.enum(['manager', 'member'])

export const organizationPayloadSchemas = {
    'mmoomm.organization.list': z.object({}).strict(),
    'mmoomm.organization.invitations.list': z.object({}).strict(),
    'mmoomm.organization.directory.search': z
        .object({
            organizationId: uuidV7Schema,
            search: z
                .string()
                .trim()
                .min(2)
                .max(80)
                .refine((value) => !containsAsciiControlCharacters(value)),
            locale: z.enum(['en', 'ru'])
        })
        .strict(),
    'mmoomm.organization.create': z
        .object({
            name: z.string().trim().min(2).max(64),
            description: z.string().trim().max(500).optional()
        })
        .strict(),
    'mmoomm.organization.snapshot': z.object({ organizationId: uuidV7Schema, locale: z.enum(['en', 'ru']).optional() }).strict(),
    'mmoomm.organization.invite': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            invitedUserId: userIdSchema,
            role: roleSchema
        })
        .strict(),
    'mmoomm.organization.invitation.accept': z
        .object({ organizationId: uuidV7Schema, invitationId: uuidV7Schema, expectedRevision: revisionSchema })
        .strict(),
    'mmoomm.organization.member.role.update': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            targetUserId: userIdSchema,
            role: roleSchema
        })
        .strict(),
    'mmoomm.organization.member.remove': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            targetUserId: userIdSchema
        })
        .strict(),
    'mmoomm.organization.storage.deposit': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            resourceCode: resourceCodeSchema,
            quantity: z.number().int().min(1).max(MAX_QUANTITY)
        })
        .strict(),
    'mmoomm.organization.storage.withdraw': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            resourceCode: resourceCodeSchema,
            quantity: z.number().int().min(1).max(MAX_QUANTITY)
        })
        .strict(),
    'mmoomm.organization.treasury.snapshot': z.object({ organizationId: uuidV7Schema }).strict(),
    'mmoomm.organization.treasury.deposit': z
        .object({
            organizationId: uuidV7Schema,
            amountMinorUnits: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger)
        })
        .strict(),
    'mmoomm.organization.treasury.withdraw': z
        .object({
            organizationId: uuidV7Schema,
            amountMinorUnits: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger)
        })
        .strict(),
    'mmoomm.organization.market-inventory.deposit': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            resourceCode: resourceCodeSchema,
            quantity: z.number().int().min(1).max(MAX_QUANTITY)
        })
        .strict()
} as const

export type MmoommOrganizationCommandName = keyof typeof organizationPayloadSchemas
export const MMOOMM_ORGANIZATION_COMMAND_NAMES = [
    'mmoomm.organization.list',
    'mmoomm.organization.invitations.list',
    'mmoomm.organization.directory.search',
    'mmoomm.organization.create',
    'mmoomm.organization.snapshot',
    'mmoomm.organization.invite',
    'mmoomm.organization.invitation.accept',
    'mmoomm.organization.member.role.update',
    'mmoomm.organization.member.remove',
    'mmoomm.organization.storage.deposit',
    'mmoomm.organization.storage.withdraw',
    'mmoomm.organization.treasury.snapshot',
    'mmoomm.organization.treasury.deposit',
    'mmoomm.organization.treasury.withdraw',
    'mmoomm.organization.market-inventory.deposit'
] as const satisfies readonly MmoommOrganizationCommandName[]

export type MmoommOrganizationCommandPayload = {
    [Name in MmoommOrganizationCommandName]: z.infer<(typeof organizationPayloadSchemas)[Name]>
}[MmoommOrganizationCommandName]

export const parseMmoommOrganizationCommandPayload = (
    commandName: MmoommOrganizationCommandName,
    input: unknown
): Record<string, unknown> => {
    const parsed = organizationPayloadSchemas[commandName].safeParse(input)
    if (!parsed.success) {
        throw new UpdateFailure(400, {
            error: 'Organization command payload is invalid',
            code: 'RUNTIME_MMOOMM_ORGANIZATION_PAYLOAD_INVALID',
            localizedMessage: {
                en: 'The organization request is invalid.',
                ru: 'Запрос организации заполнен неверно.'
            }
        })
    }
    return parsed.data as Record<string, unknown>
}

const memberStateSchema = z
    .object({
        membershipId: uuidV7Schema,
        userId: userIdSchema,
        role: z.enum(['owner', 'manager', 'member']),
        status: z.enum(['active', 'removed']),
        joinedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        removedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable()
    })
    .strict()

const invitationStateSchema = z
    .object({
        invitationId: uuidV7Schema,
        invitedUserId: userIdSchema,
        invitedByUserId: userIdSchema,
        role: roleSchema,
        status: z.enum(['pending', 'accepted', 'revoked', 'expired']),
        createdAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        expiresAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        acceptedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
        revokedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable()
    })
    .strict()

const storageStateSchema = z
    .object({
        storageEntryId: uuidV7Schema,
        itemDefinitionId: uuidV7Schema,
        resourceCode: resourceCodeSchema,
        unitCode: z.string().min(1).max(32),
        quantity: z.number().int().min(0).max(1_000_000_000),
        revision: revisionSchema
    })
    .strict()

export const organizationStateSchema = z
    .object({
        organizationId: uuidV7Schema,
        ownerUserId: userIdSchema,
        name: z.string().min(2).max(64),
        description: z.string().max(500),
        revision: revisionSchema,
        storageCapacityUnits: z.number().int().min(1).max(1_000_000_000),
        maximumMembers: z.number().int().min(1).max(100),
        maximumPendingInvitations: z.number().int().min(1).max(500),
        invitationLifetimeMs: z
            .number()
            .int()
            .min(1)
            .max(14 * 24 * 60 * 60 * 1000),
        members: z.array(memberStateSchema).max(100),
        invitations: z.array(invitationStateSchema).max(500),
        storage: z.array(storageStateSchema).max(256)
    })
    .strict()

export const organizationPolicyOutcomeSchema = z.discriminatedUnion('ok', [
    z
        .object({
            ok: z.literal(true),
            snapshot: organizationStateSchema,
            eventType: z.string().min(1).max(64),
            eventData: z.record(z.string(), z.union([z.string().max(128), z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)]))
        })
        .strict(),
    z.object({ ok: z.literal(false), code: z.string().min(1).max(64) }).strict()
])

/**
 * Implemented by the exact-hash trusted product adapter; no Platformo code imports MMOOMM source.
 * Organization treasury accounts are hosted separately from WalletLedger; member wallets remain player-owned.
 */
export type MmoommOrganizationPolicyBridge = MmoommShipOperationsPolicy &
    Readonly<{
        createMmoommOrganizationState: (input: unknown) => unknown
        transitionMmoommOrganizationState: (input: unknown) => unknown
    }>

export const organizationErrorMessages = Object.freeze({
    permission_denied: {
        en: 'You do not have permission to perform this organization action.',
        ru: 'Недостаточно прав для этого действия в организации.'
    },
    organization_not_found: { en: 'The organization could not be found.', ru: 'Организация не найдена.' },
    member_not_found: { en: 'The organization member could not be found.', ru: 'Участник организации не найден.' },
    invitation_not_found: { en: 'The invitation could not be found.', ru: 'Приглашение не найдено.' },
    stale_revision: {
        en: 'The organization changed. Refresh it and try again.',
        ru: 'Организация изменилась. Обновите данные и повторите попытку.'
    },
    capacity_exceeded: { en: 'The organization storage does not have enough capacity.', ru: 'В хранилище организации недостаточно места.' },
    insufficient_storage: {
        en: 'The organization does not have enough of this item.',
        ru: 'В хранилище организации недостаточно этого предмета.'
    },
    insufficient_cargo: { en: 'Your ship does not have enough of this item.', ru: 'На корабле недостаточно этого предмета.' },
    ship_cargo_capacity: { en: 'Your ship cargo cannot hold this transfer.', ru: 'Трюм корабля не вмещает этот груз.' },
    invitation_expired: { en: 'This invitation has expired.', ru: 'Срок действия приглашения истёк.' },
    member_limit: { en: 'The organization has reached its member limit.', ru: 'Достигнут лимит участников организации.' },
    invitation_limit: { en: 'The organization has reached its pending invitation limit.', ru: 'Достигнут лимит активных приглашений.' },
    conflict: {
        en: 'The organization changed or this request was already used.',
        ru: 'Организация изменилась или этот запрос уже использован.'
    },
    unavailable: { en: 'Organization storage is temporarily unavailable.', ru: 'Хранилище организаций временно недоступно.' },
    treasury_insufficient_funds: {
        en: 'The available player wallet or organization treasury balance is insufficient.',
        ru: 'Недостаточно средств в личном кошельке или казначействе организации.'
    },
    invalid_input: { en: 'The organization request is invalid.', ru: 'Запрос организации заполнен неверно.' }
} as const)
