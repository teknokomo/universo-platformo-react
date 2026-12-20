import { uuidV7Schema } from '@universo-react/types'
import { generateUuidV7 } from '@universo-react/utils'
import { requestPlayCanvasWidgetApi } from '@universo-react/apps-template-mui/api/playcanvas-runtime'
import { z } from 'zod'

export type MmoommBrowserOrganizationCommandName =
    | 'mmoomm.organization.list'
    | 'mmoomm.organization.invitations.list'
    | 'mmoomm.organization.directory.search'
    | 'mmoomm.organization.create'
    | 'mmoomm.organization.snapshot'
    | 'mmoomm.organization.invite'
    | 'mmoomm.organization.invitation.accept'
    | 'mmoomm.organization.member.role.update'
    | 'mmoomm.organization.member.remove'
    | 'mmoomm.organization.storage.deposit'
    | 'mmoomm.organization.storage.withdraw'
    | 'mmoomm.organization.treasury.snapshot'
    | 'mmoomm.organization.treasury.deposit'
    | 'mmoomm.organization.treasury.withdraw'
    | 'mmoomm.organization.market-inventory.deposit'

export type MmoommBrowserOrganizationCommand = Readonly<{
    contractVersion: 1
    operationId: string
    scope: 'runtime'
    commandName: MmoommBrowserOrganizationCommandName
    payload: Record<string, unknown>
}>

export interface MmoommBrowserOrganizationClient {
    execute(command: MmoommBrowserOrganizationCommand): Promise<unknown>
    createOperationId(): string
    dispose(): void
}

const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const userIdSchema = z.string().uuid()
const resourceCodeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_-]{0,63}$/u)
const containsControlCharacter = (value: string): boolean =>
    [...value].some((character) => {
        const codePoint = character.codePointAt(0)
        return codePoint !== undefined && (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f))
    })
const organizationCommandSchemas = {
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
                .refine((value) => !containsControlCharacter(value)),
            locale: z.enum(['en', 'ru'])
        })
        .strict(),
    'mmoomm.organization.create': z
        .object({ name: z.string().trim().min(2).max(64), description: z.string().trim().max(500).optional() })
        .strict(),
    'mmoomm.organization.snapshot': z.object({ organizationId: uuidV7Schema, locale: z.enum(['en', 'ru']).optional() }).strict(),
    'mmoomm.organization.invite': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            invitedUserId: userIdSchema,
            role: z.enum(['manager', 'member'])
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
            role: z.enum(['manager', 'member'])
        })
        .strict(),
    'mmoomm.organization.member.remove': z
        .object({ organizationId: uuidV7Schema, expectedRevision: revisionSchema, targetUserId: userIdSchema })
        .strict(),
    'mmoomm.organization.storage.deposit': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            resourceCode: resourceCodeSchema,
            quantity: z.number().int().min(1).max(1_000_000)
        })
        .strict(),
    'mmoomm.organization.storage.withdraw': z
        .object({
            organizationId: uuidV7Schema,
            expectedRevision: revisionSchema,
            resourceCode: resourceCodeSchema,
            quantity: z.number().int().min(1).max(1_000_000)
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
            quantity: z.number().int().min(1).max(1_000_000)
        })
        .strict()
} satisfies Record<MmoommBrowserOrganizationCommandName, z.ZodType>

const commandSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        scope: z.literal('runtime'),
        commandName: z.enum([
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
        ]),
        payload: z.record(z.string().min(1).max(64), z.unknown())
    })
    .strict()

const commandResponseSchema = z
    .object({
        contractVersion: z.literal(1),
        operationId: uuidV7Schema,
        status: z.literal('completed'),
        result: z.record(z.string().min(1).max(64), z.unknown())
    })
    .strict()

const treasuryCurrencyCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/u)
const treasuryMinorUnitsSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/u)
const rawTreasurySnapshotSchema = z
    .object({
        organizationId: uuidV7Schema,
        currencyCode: treasuryCurrencyCodeSchema,
        balanceMinorUnits: treasuryMinorUnitsSchema,
        canDeposit: z.boolean(),
        canWithdraw: z.boolean()
    })
    .strict()
const rawTreasuryMutationSchema = z
    .object({
        organizationId: uuidV7Schema,
        currencyCode: treasuryCurrencyCodeSchema,
        movement: z.enum(['deposit', 'withdrawal']),
        amountMinorUnits: treasuryMinorUnitsSchema,
        balanceMinorUnits: treasuryMinorUnitsSchema,
        playerWalletBalanceMinorUnits: treasuryMinorUnitsSchema,
        operationId: uuidV7Schema
    })
    .strict()

const toCompletedCommandResponse = (operationId: string, result: Record<string, unknown>) => ({
    contractVersion: 1 as const,
    operationId,
    status: 'completed' as const,
    result
})

export const createMmoommBrowserOrganizationClient = (options: {
    applicationId: string
    workspaceId: string | null
    widgetId: string
}): MmoommBrowserOrganizationClient => {
    const applicationId = uuidV7Schema.parse(options.applicationId)
    const widgetId = uuidV7Schema.parse(options.widgetId)
    if (options.workspaceId !== null) uuidV7Schema.parse(options.workspaceId)
    const controllers = new Set<AbortController>()
    let disposed = false

    return {
        async execute(input) {
            if (disposed) throw new Error('ORGANIZATION_CLIENT_DISPOSED')
            const command = commandSchema.parse(input)
            const payload = organizationCommandSchemas[command.commandName].safeParse(command.payload)
            if (!payload.success) throw new Error('ORGANIZATION_COMMAND_INVALID')
            const controller = new AbortController()
            controllers.add(controller)
            try {
                const response = await requestPlayCanvasWidgetApi(
                    '/api/v1',
                    applicationId,
                    {
                        method: 'POST',
                        path: '/mmoomm/commands',
                        query: { widgetId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) },
                        idempotencyKey: command.operationId,
                        body: command
                    },
                    controller.signal
                )
                if (disposed) throw new Error('ORGANIZATION_CLIENT_DISPOSED')
                const parsed = commandResponseSchema.safeParse(response)
                if (parsed.success && parsed.data.operationId === command.operationId) return parsed.data
                const rawRecord = z.record(z.string().min(1).max(64), z.unknown()).safeParse(response)
                const envelopeKeys = ['contractVersion', 'status', 'result']
                if (rawRecord.success && !envelopeKeys.some((key) => Object.prototype.hasOwnProperty.call(rawRecord.data, key))) {
                    if (command.commandName === 'mmoomm.organization.treasury.snapshot') {
                        const snapshot = rawTreasurySnapshotSchema.safeParse(rawRecord.data)
                        if (snapshot.success && snapshot.data.organizationId === command.payload.organizationId) {
                            return toCompletedCommandResponse(command.operationId, snapshot.data)
                        }
                    }
                    if (
                        command.commandName === 'mmoomm.organization.treasury.deposit' ||
                        command.commandName === 'mmoomm.organization.treasury.withdraw'
                    ) {
                        const mutation = rawTreasuryMutationSchema.safeParse(rawRecord.data)
                        const expectedMovement = command.commandName === 'mmoomm.organization.treasury.deposit' ? 'deposit' : 'withdrawal'
                        if (
                            mutation.success &&
                            mutation.data.operationId === command.operationId &&
                            mutation.data.organizationId === command.payload.organizationId &&
                            mutation.data.movement === expectedMovement &&
                            mutation.data.amountMinorUnits === String(command.payload.amountMinorUnits)
                        ) {
                            return toCompletedCommandResponse(command.operationId, mutation.data)
                        }
                    }
                }
                throw new Error('ORGANIZATION_RESPONSE_INVALID')
            } finally {
                controllers.delete(controller)
            }
        },
        createOperationId: () => generateUuidV7(),
        dispose: () => {
            if (disposed) return
            disposed = true
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }
}
