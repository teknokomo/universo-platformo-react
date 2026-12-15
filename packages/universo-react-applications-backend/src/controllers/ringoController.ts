import { z } from 'zod'
import type { Request, Response } from 'express'
import { qSchemaTable } from '@universo-react/database'
import { uuidV7Schema, type DbExecutor } from '@universo-react/utils'
import { RINGO_PROVIDER_POLICY_BOUNDS } from '../persistence/ringoPolicyStore'
import { findApplicationSchemaInfo, listApplicationMembers } from '../persistence/applicationsStore'
import {
    hasActiveRingoApplicationMembership,
    listRingoProviderCandidateApplications,
    listActiveRingoConsumerWorkspaceScopesForParticipant,
    RINGO_CONVERSATION_CAPABILITY,
    RINGO_CONTRACT_VERSION
} from '../persistence/ringoStore'
import { ensureApplicationAccess, type ApplicationRole } from '../routes/guards'
import { resolveLocalizedContent, resolveRuntimeSchema } from '../shared/runtimeHelpers'
import { resolveRuntimeWorkspaceAccess } from '../services/applicationWorkspaces'
import { escapeLikeWildcards } from '../utils'
import { containsAsciiControlCharacters, replaceAsciiControlCharacters } from '../utils/asciiControlCharacters'
import {
    RingoAccessDeniedError,
    RingoIdempotencyConflictError,
    RingoInvalidInputError,
    RingoMessageExpiredError,
    RingoNotFoundError,
    RingoPolicyLimitError,
    RingoService
} from '../services/ringoService'
import {
    MAX_RINGO_ATTACHMENT_BYTES,
    RINGO_ATTACHMENT_MEDIA_TYPES,
    RingoMultipartRequestError,
    parseRingoMultipartMessage
} from '../services/ringoMultipart'

const workspaceIdSchema = uuidV7Schema.optional()
const userIdSchema = z.string().uuid()
const localeSchema = z.enum(['en', 'ru']).optional()
type RingoLocale = 'en' | 'ru'
const cursorSchema = z
    .string()
    .min(1)
    .max(512)
    .refine((value) => value === value.trim() && !containsAsciiControlCharacters(value))
const sequenceSchema = z
    .string()
    .regex(/^(?:0|[1-9]\d{0,18})$/u)
    .refine((value) => value.length < 19 || value <= '9223372036854775807')

const ringoProviderDtoSchema = z
    .object({
        id: uuidV7Schema,
        providerApplicationId: uuidV7Schema,
        capability: z.literal(RINGO_CONVERSATION_CAPABILITY),
        contractVersion: z.literal(RINGO_CONTRACT_VERSION),
        providerName: z.string().min(1).max(512)
    })
    .strict()

const ringoConversationDtoSchema = z
    .object({
        id: uuidV7Schema,
        providerApplicationId: uuidV7Schema,
        providerName: z.string().min(1).max(512),
        workspaceName: z.string().max(512).nullable(),
        lastSequence: sequenceSchema,
        unreadCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        isSystemEventStream: z.boolean(),
        createdAt: z.string().datetime({ offset: true })
    })
    .strict()

const ringoAttachmentDtoSchema = z
    .object({
        id: uuidV7Schema,
        fileName: z.string().trim().min(1).max(180),
        mediaType: z.enum(RINGO_ATTACHMENT_MEDIA_TYPES),
        byteSize: z.number().int().min(1).max(MAX_RINGO_ATTACHMENT_BYTES),
        sha256: z.string().regex(/^[a-f0-9]{64}$/u)
    })
    .strict()

const localizedEventTextSchema = z.object({ en: z.string().trim().min(1).max(180), ru: z.string().trim().min(1).max(180) }).strict()
const ringoSystemEventDtoSchema = z.discriminatedUnion('type', [
    z
        .object({
            type: z.literal('mission_completed'),
            missionName: localizedEventTextSchema,
            rewardLabel: localizedEventTextSchema.optional()
        })
        .strict(),
    z
        .object({
            type: z.literal('organization_member_joined'),
            organizationName: localizedEventTextSchema,
            memberName: localizedEventTextSchema
        })
        .strict()
])

const ringoUserMessageDtoSchema = z
    .object({
        id: uuidV7Schema,
        conversationId: uuidV7Schema,
        sequence: sequenceSchema,
        messageType: z.literal('user'),
        sender: z.enum(['self', 'other']),
        content: z
            .string()
            .min(1)
            .max(20000)
            .refine((value) => value.trim().length > 0),
        createdAt: z.string().datetime({ offset: true }),
        systemEvent: z.null(),
        attachments: z.array(ringoAttachmentDtoSchema).max(1)
    })
    .strict()

const ringoSystemMessageDtoSchema = z
    .object({
        id: uuidV7Schema,
        conversationId: uuidV7Schema,
        sequence: sequenceSchema,
        messageType: z.literal('system'),
        sender: z.literal('system'),
        content: z.literal(''),
        createdAt: z.string().datetime({ offset: true }),
        systemEvent: ringoSystemEventDtoSchema,
        attachments: z.array(ringoAttachmentDtoSchema).max(0)
    })
    .strict()

const ringoMessageDtoSchema = z.discriminatedUnion('messageType', [ringoUserMessageDtoSchema, ringoSystemMessageDtoSchema])

const ringoParticipantDtoSchema = z
    .object({
        userId: userIdSchema,
        displayName: z.string().min(1).max(512),
        joinedAt: z.string().datetime({ offset: true })
    })
    .strict()

const createPageDtoSchema = <T extends z.ZodTypeAny>(itemSchema: T) =>
    z.object({ items: z.array(itemSchema).max(100), nextCursor: cursorSchema.nullable() }).strict()

const ringoConversationPageDtoSchema = createPageDtoSchema(ringoConversationDtoSchema)
const ringoMessagePageDtoSchema = createPageDtoSchema(ringoMessageDtoSchema)
const ringoParticipantPageDtoSchema = createPageDtoSchema(ringoParticipantDtoSchema)
const ringoEligibleParticipantDtoSchema = z.object({ userId: userIdSchema, displayName: z.string().min(1).max(512) }).strict()
const ringoEligibleParticipantsDtoSchema = z.array(ringoEligibleParticipantDtoSchema).max(50)
const ringoSendMessageResultDtoSchema = z.discriminatedUnion('messageType', [
    ringoUserMessageDtoSchema.extend({ idempotentReplay: z.boolean() }).strict(),
    ringoSystemMessageDtoSchema.extend({ idempotentReplay: z.boolean() }).strict()
])
const positiveSequenceSchema = sequenceSchema.refine((value) => value !== '0')
const ringoReadStateDtoSchema = z
    .object({
        lastReadSequence: positiveSequenceSchema,
        unreadCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
    })
    .strict()
const ringoProvidersDtoSchema = z.array(ringoProviderDtoSchema).max(100)
const ringoProviderWorkspaceDtoSchema = z.object({ workspaceId: uuidV7Schema, workspaceName: z.string().min(1).max(512) }).strict()
const ringoAvailableProviderDtoSchema = z
    .object({
        providerApplicationId: uuidV7Schema,
        providerName: z.string().min(1).max(512),
        providerWorkspaces: z.array(ringoProviderWorkspaceDtoSchema).max(50)
    })
    .strict()
const ringoAvailableProvidersDtoSchema = z.array(ringoAvailableProviderDtoSchema).max(50)
const MAX_RINGO_PROVIDER_WORKSPACES = 50

export const ringoProviderLinkRequestSchema = z
    .object({
        providerApplicationId: uuidV7Schema,
        providerWorkspaceId: uuidV7Schema.nullable().optional()
    })
    .strict()

const conversationListQuerySchema = z
    .object({
        workspaceId: workspaceIdSchema,
        locale: localeSchema,
        cursor: cursorSchema.optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50)
    })
    .strict()

const messagesListQuerySchema = conversationListQuerySchema
const participantsListQuerySchema = conversationListQuerySchema
const eligibleParticipantsQuerySchema = z
    .object({
        workspaceId: workspaceIdSchema,
        locale: localeSchema,
        search: z.string().trim().min(2).max(120),
        limit: z.coerce.number().int().min(1).max(50).default(50)
    })
    .strict()

const workspaceQuerySchema = z
    .object({
        workspaceId: workspaceIdSchema,
        locale: localeSchema
    })
    .strict()

const availableProvidersQuerySchema = z
    .object({
        workspaceId: workspaceIdSchema,
        locale: localeSchema,
        search: z
            .string()
            .trim()
            .max(120)
            .refine((value) => !containsAsciiControlCharacters(value))
            .default(''),
        limit: z.coerce.number().int().min(1).max(50).default(20)
    })
    .strict()

export const ringoSendMessageRequestSchema = z
    .object({
        content: z
            .string()
            .min(1)
            .max(20000)
            .refine((value) => value.trim().length > 0)
    })
    .strict()

export const ringoMarkConversationReadRequestSchema = z.object({ sequence: positiveSequenceSchema }).strict()
const ringoProviderPolicyDtoSchema = z
    .object({
        retentionDays: z
            .number()
            .int()
            .min(RINGO_PROVIDER_POLICY_BOUNDS.retentionDays.min)
            .max(RINGO_PROVIDER_POLICY_BOUNDS.retentionDays.max),
        maxMessagesPerMinute: z
            .number()
            .int()
            .min(RINGO_PROVIDER_POLICY_BOUNDS.maxMessagesPerMinute.min)
            .max(RINGO_PROVIDER_POLICY_BOUNDS.maxMessagesPerMinute.max),
        maxMessagesPerDay: z
            .number()
            .int()
            .min(RINGO_PROVIDER_POLICY_BOUNDS.maxMessagesPerDay.min)
            .max(RINGO_PROVIDER_POLICY_BOUNDS.maxMessagesPerDay.max),
        maxMessagesPerConversation: z
            .number()
            .int()
            .min(RINGO_PROVIDER_POLICY_BOUNDS.maxMessagesPerConversation.min)
            .max(RINGO_PROVIDER_POLICY_BOUNDS.maxMessagesPerConversation.max),
        maxMessageCharacters: z
            .number()
            .int()
            .min(RINGO_PROVIDER_POLICY_BOUNDS.maxMessageCharacters.min)
            .max(RINGO_PROVIDER_POLICY_BOUNDS.maxMessageCharacters.max),
        maxReadsPerMinute: z
            .number()
            .int()
            .min(RINGO_PROVIDER_POLICY_BOUNDS.maxReadsPerMinute.min)
            .max(RINGO_PROVIDER_POLICY_BOUNDS.maxReadsPerMinute.max)
    })
    .strict()
export const ringoProviderPolicyUpdateRequestSchema = ringoProviderPolicyDtoSchema

const MANAGER_ROLES: readonly ApplicationRole[] = ['owner', 'admin']
const UUID_DISPLAY_LABEL_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

type RequestExecutorFactory = (req: Request) => DbExecutor

const resolveLocale = (req: Request, requestedLocale?: RingoLocale): RingoLocale => {
    if (requestedLocale) return requestedLocale
    return req.get('accept-language')?.toLowerCase().startsWith('ru') ? 'ru' : 'en'
}

const safeDisplayLabel = (value: unknown, fallback: string, opaqueId?: string): string => {
    const label = typeof value === 'string' ? replaceAsciiControlCharacters(value, ' ').trim() : ''
    const isOpaqueId = Boolean(opaqueId && label.toLowerCase() === opaqueId.toLowerCase()) || UUID_DISPLAY_LABEL_PATTERN.test(label)
    return Array.from(label && !isOpaqueId ? label : fallback)
        .slice(0, 512)
        .join('')
}

const toIsoTimestamp = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString()

const resolveProviderWorkspaceName = async (
    executor: DbExecutor,
    providerApplicationId: string,
    providerWorkspaceId: string | null,
    locale: RingoLocale
): Promise<string | null> => {
    if (!providerWorkspaceId) return null
    const provider = await findApplicationSchemaInfo(executor, providerApplicationId)
    if (!provider?.schemaName || !provider.workspacesEnabled) throw new RingoNotFoundError()
    const rows = await executor.query<{ name: unknown }>(
        `
        SELECT name
        FROM ${qSchemaTable(provider.schemaName, '_app_workspaces')}
        WHERE id = $1
          AND COALESCE(status, 'active') = 'active'
          AND _upl_deleted = false
          AND _app_deleted = false
        LIMIT 1
        `,
        [providerWorkspaceId]
    )
    if (!rows[0]) throw new RingoNotFoundError()
    const fallback = locale === 'ru' ? 'Рабочая область' : 'Workspace'
    const localizedName = resolveLocalizedContent(rows[0].name, locale, fallback).trim()
    return safeDisplayLabel(localizedName, fallback, providerWorkspaceId)
}

const listAccessibleProviderWorkspaces = async (
    executor: DbExecutor,
    schemaName: string,
    actorId: string,
    locale: RingoLocale
): Promise<Array<{ workspaceId: string; workspaceName: string }>> => {
    const access = await resolveRuntimeWorkspaceAccess(executor, {
        schemaName,
        workspacesEnabled: true,
        userId: actorId,
        ensurePersonalWorkspace: false,
        allowUnassigned: false
    })
    const allowedWorkspaceIds = access.allowedWorkspaceIds.slice(0, MAX_RINGO_PROVIDER_WORKSPACES)
    if (allowedWorkspaceIds.length === 0) return []

    const rows = await executor.query<{ id: string; name: unknown }>(
        `
        SELECT id, name
        FROM ${qSchemaTable(schemaName, '_app_workspaces')}
        WHERE id = ANY($1::uuid[])
          AND COALESCE(status, 'active') = 'active'
          AND _upl_deleted = false
          AND _app_deleted = false
        ORDER BY _upl_created_at ASC, id ASC
        LIMIT $2
        `,
        [allowedWorkspaceIds, MAX_RINGO_PROVIDER_WORKSPACES]
    )
    const fallback = locale === 'ru' ? 'Рабочая область' : 'Workspace'
    return rows.map(({ id, name }) => ({
        workspaceId: id,
        workspaceName: safeDisplayLabel(resolveLocalizedContent(name, locale, fallback), fallback, id)
    }))
}

const targetHasWorkspaceAccess = async (
    executor: DbExecutor,
    schemaName: string,
    targetUserId: string,
    workspaceId: string | null
): Promise<boolean> => {
    if (!workspaceId) return true
    const access = await resolveRuntimeWorkspaceAccess(executor, {
        schemaName,
        workspacesEnabled: true,
        userId: targetUserId,
        ensurePersonalWorkspace: false,
        allowUnassigned: false
    })
    return access.allowedWorkspaceIds.includes(workspaceId)
}

const listAllParticipantIds = async (ringo: RingoService, input: Parameters<RingoService['listParticipants']>[0]): Promise<Set<string>> => {
    const participantIds = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | null = null

    for (;;) {
        const page = await ringo.listParticipants({ ...input, cursor, limit: 100 })
        for (const participant of page.items) participantIds.add(participant.userId.toLowerCase())
        if (page.nextCursor === null) return participantIds
        if (seenCursors.has(page.nextCursor)) throw new Error('Ringo participant pagination did not advance')
        seenCursors.add(page.nextCursor)
        cursor = page.nextCursor
    }
}

const parseId = (req: Request, res: Response, parameter: string): string | null => {
    const parsed = uuidV7Schema.safeParse(req.params[parameter])
    if (!parsed.success) {
        res.status(400).json({ error: `Invalid ${parameter}`, code: 'RINGO_INVALID_REQUEST' })
        return null
    }
    return parsed.data
}

const parseUserId = (req: Request, res: Response, parameter: string): string | null => {
    const parsed = userIdSchema.safeParse(req.params[parameter])
    if (!parsed.success) {
        res.status(400).json({ error: `Invalid ${parameter}`, code: 'RINGO_INVALID_REQUEST' })
        return null
    }
    return parsed.data
}

const sendMappedError = (res: Response, error: unknown): boolean => {
    if (error instanceof RingoMultipartRequestError) {
        const status = error.code === 'RINGO_ATTACHMENT_TOO_LARGE' ? 413 : 400
        res.status(status).json({ error: error.message, code: error.code })
        return true
    }
    if (error instanceof RingoInvalidInputError) {
        res.status(400).json({ error: error.message, code: 'RINGO_INVALID_REQUEST' })
        return true
    }
    if (error instanceof RingoAccessDeniedError) {
        res.status(403).json({ error: 'Provider access is not available', code: 'RINGO_PROVIDER_ACCESS_DENIED' })
        return true
    }
    if (error instanceof RingoNotFoundError) {
        res.status(404).json({ error: 'Ringo resource not found', code: 'RINGO_NOT_FOUND' })
        return true
    }
    if (error instanceof RingoIdempotencyConflictError) {
        res.status(409).json({ error: 'Idempotency key was used for a different message', code: 'RINGO_IDEMPOTENCY_CONFLICT' })
        return true
    }
    if (error instanceof RingoMessageExpiredError) {
        res.status(410).json({ error: 'The message has expired under the provider retention policy', code: 'RINGO_MESSAGE_EXPIRED' })
        return true
    }
    if (error instanceof RingoPolicyLimitError) {
        const status = error.code === 'RINGO_MESSAGE_TOO_LONG' ? 413 : 429
        if (error.code === 'RINGO_RATE_LIMITED' || error.code === 'RINGO_READ_RATE_LIMITED') res.setHeader('Retry-After', '60')
        res.status(status).json({ error: 'Ringo provider policy limit reached', code: error.code })
        return true
    }
    return false
}

export function createRingoController(getRequestDbExecutor: RequestExecutorFactory) {
    const queryForRequest = <TRow = unknown>(req: Request, sql: string, parameters: unknown[] = []): Promise<TRow[]> =>
        getRequestDbExecutor(req).query<TRow>(sql, parameters)

    const resolveContext = async (
        req: Request,
        res: Response,
        workspaceId: string | undefined
    ): Promise<{
        executor: DbExecutor
        applicationId: string
        actorId: string
        workspaceId: string | null
        schemaName: string
        workspacesEnabled: boolean
    } | null> => {
        const applicationId = parseId(req, res, 'applicationId')
        if (!applicationId) return null
        const executor = getRequestDbExecutor(req)
        const context = await resolveRuntimeSchema(() => executor, queryForRequest, req, res, applicationId, workspaceId)
        if (!context) return null
        if (context.workspacesEnabled && !context.currentWorkspaceId) {
            res.status(403).json({ error: 'Select an accessible workspace', code: 'RINGO_WORKSPACE_REQUIRED' })
            return null
        }
        return {
            executor: context.manager,
            applicationId,
            actorId: context.userId,
            workspaceId: context.currentWorkspaceId,
            schemaName: context.schemaName,
            workspacesEnabled: context.workspacesEnabled
        }
    }

    const parseQuery = <T extends z.ZodTypeAny>(schema: T, req: Request, res: Response): z.infer<T> | null => {
        const parsed = schema.safeParse(req.query)
        if (!parsed.success) {
            res.status(400).json({ error: 'Invalid query', code: 'RINGO_INVALID_REQUEST', details: parsed.error.flatten() })
            return null
        }
        return parsed.data
    }

    return {
        getProviderPolicy: async (req: Request, res: Response) => {
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const policy = await context.executor.transaction(async (tx) => {
                    await ensureApplicationAccess(tx, context.actorId, context.applicationId, [...MANAGER_ROLES])
                    return new RingoService(tx).getProviderPolicy({
                        applicationId: context.applicationId,
                        actorId: context.actorId,
                        workspaceId: context.workspaceId,
                        locale: resolveLocale(req, query.locale)
                    })
                })
                return res.json(ringoProviderPolicyDtoSchema.parse(policy))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        updateProviderPolicy: async (req: Request, res: Response) => {
            const body = ringoProviderPolicyUpdateRequestSchema.safeParse(req.body)
            if (!body.success) {
                return res.status(400).json({ error: 'Invalid Ringo policy', code: 'RINGO_INVALID_REQUEST', details: body.error.flatten() })
            }
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const policy = await context.executor.transaction(async (tx) => {
                    await ensureApplicationAccess(tx, context.actorId, context.applicationId, [...MANAGER_ROLES])
                    return new RingoService(tx).updateProviderPolicy({
                        applicationId: context.applicationId,
                        actorId: context.actorId,
                        workspaceId: context.workspaceId,
                        locale: resolveLocale(req, query.locale),
                        ...body.data
                    })
                })
                return res.json(ringoProviderPolicyDtoSchema.parse(policy))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        listProviders: async (req: Request, res: Response) => {
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            const service = new RingoService(context.executor)
            const locale = resolveLocale(req, query.locale)
            const providers = await service.listProviders({
                applicationId: context.applicationId,
                actorId: context.actorId,
                workspaceId: context.workspaceId,
                locale
            })
            const fallback = locale === 'ru' ? 'Приложение' : 'Application'
            return res.json(
                ringoProvidersDtoSchema.parse(
                    providers.map((provider) =>
                        ringoProviderDtoSchema.parse({
                            id: provider.id,
                            providerApplicationId: provider.providerApplicationId,
                            capability: provider.capability,
                            contractVersion: provider.contractVersion,
                            providerName: safeDisplayLabel(provider.providerName, fallback, provider.providerApplicationId)
                        })
                    )
                )
            )
        },

        listAvailableProviders: async (req: Request, res: Response) => {
            const query = parseQuery(availableProvidersQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return

            const locale = resolveLocale(req, query.locale)
            const fallback = locale === 'ru' ? 'Приложение' : 'Application'
            const candidates = await context.executor.transaction(async (tx) => {
                const consumerAccess = await ensureApplicationAccess(tx, context.actorId, context.applicationId, [...MANAGER_ROLES])
                const providerApplications = await listRingoProviderCandidateApplications(tx, {
                    applicationId: context.applicationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale,
                    search: query.search,
                    limit: query.limit,
                    includeAllApplications: consumerAccess.isSynthetic === true
                })
                const result: z.infer<typeof ringoAvailableProvidersDtoSchema> = []
                for (const provider of providerApplications) {
                    const providerName = safeDisplayLabel(
                        resolveLocalizedContent(provider.providerNameContent, locale, fallback),
                        fallback,
                        provider.providerApplicationId
                    )
                    const providerWorkspaces =
                        provider.workspacesEnabled && provider.schemaName
                            ? await listAccessibleProviderWorkspaces(tx, provider.schemaName, context.actorId, locale)
                            : []
                    result.push({
                        providerApplicationId: provider.providerApplicationId,
                        providerName,
                        providerWorkspaces
                    })
                }
                return ringoAvailableProvidersDtoSchema.parse(result)
            })
            return res.json(candidates)
        },

        activateProvider: async (req: Request, res: Response) => {
            const body = ringoProviderLinkRequestSchema.safeParse(req.body)
            if (!body.success) {
                return res
                    .status(400)
                    .json({ error: 'Invalid provider link', code: 'RINGO_INVALID_REQUEST', details: body.error.flatten() })
            }
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const link = await context.executor.transaction(async (tx) => {
                    await ensureApplicationAccess(tx, context.actorId, context.applicationId, [...MANAGER_ROLES])
                    await ensureApplicationAccess(tx, context.actorId, body.data.providerApplicationId, [...MANAGER_ROLES])
                    const providerApplication = await findApplicationSchemaInfo(tx, body.data.providerApplicationId)
                    if (!providerApplication) throw new RingoNotFoundError()
                    let providerWorkspaceId: string | null = null
                    if (providerApplication.workspacesEnabled) {
                        if (!body.data.providerWorkspaceId || !providerApplication.schemaName) {
                            throw new RingoInvalidInputError('Select a provider workspace')
                        }
                        const providerWorkspaceAccess = await resolveRuntimeWorkspaceAccess(tx, {
                            schemaName: providerApplication.schemaName,
                            workspacesEnabled: true,
                            userId: context.actorId,
                            ensurePersonalWorkspace: false,
                            allowUnassigned: false
                        })
                        if (!providerWorkspaceAccess.allowedWorkspaceIds.includes(body.data.providerWorkspaceId)) {
                            throw new RingoAccessDeniedError()
                        }
                        providerWorkspaceId = body.data.providerWorkspaceId
                    } else if (body.data.providerWorkspaceId) {
                        throw new RingoInvalidInputError('This provider does not use workspaces')
                    }
                    return new RingoService(tx).activateProviderLink({
                        applicationId: context.applicationId,
                        providerApplicationId: body.data.providerApplicationId,
                        providerWorkspaceId,
                        actorId: context.actorId,
                        workspaceId: context.workspaceId,
                        locale: resolveLocale(req, query.locale)
                    })
                })
                const locale = resolveLocale(req, query.locale)
                const fallback = locale === 'ru' ? 'Приложение' : 'Application'
                return res.status(201).json(
                    ringoProviderDtoSchema.parse({
                        id: link.id,
                        providerApplicationId: link.providerApplicationId,
                        capability: link.capability,
                        contractVersion: link.contractVersion,
                        providerName: safeDisplayLabel(link.providerName, fallback, link.providerApplicationId)
                    })
                )
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        revokeProvider: async (req: Request, res: Response) => {
            const providerApplicationId = parseId(req, res, 'providerApplicationId')
            if (!providerApplicationId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                await context.executor.transaction(async (tx) => {
                    await ensureApplicationAccess(tx, context.actorId, context.applicationId, [...MANAGER_ROLES])
                    await ensureApplicationAccess(tx, context.actorId, providerApplicationId, [...MANAGER_ROLES])
                    await new RingoService(tx).revokeProviderLink({
                        applicationId: context.applicationId,
                        providerApplicationId,
                        actorId: context.actorId,
                        workspaceId: context.workspaceId,
                        locale: resolveLocale(req, query.locale)
                    })
                })
                return res.status(204).end()
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        listConversations: async (req: Request, res: Response) => {
            const query = parseQuery(conversationListQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            const service = new RingoService(context.executor)
            try {
                const locale = resolveLocale(req, query.locale)
                const page = await service.listConversations({
                    applicationId: context.applicationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale,
                    cursor: query.cursor,
                    limit: query.limit
                })
                const fallback = locale === 'ru' ? 'Приложение' : 'Application'
                const items = await Promise.all(
                    page.items.map(async (conversation) =>
                        ringoConversationDtoSchema.parse({
                            id: conversation.id,
                            providerApplicationId: conversation.providerApplicationId,
                            providerName: safeDisplayLabel(conversation.providerName, fallback, conversation.providerApplicationId),
                            workspaceName: await resolveProviderWorkspaceName(
                                context.executor,
                                conversation.providerApplicationId,
                                conversation.workspaceId,
                                locale
                            ),
                            lastSequence: conversation.lastSequence,
                            unreadCount: conversation.unreadCount,
                            isSystemEventStream: conversation.isSystemEventStream,
                            createdAt: toIsoTimestamp(conversation.createdAt)
                        })
                    )
                )
                return res.json(ringoConversationPageDtoSchema.parse({ items, nextCursor: page.nextCursor }))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        createConversation: async (req: Request, res: Response) => {
            const providerApplicationId = parseId(req, res, 'providerApplicationId')
            if (!providerApplicationId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const conversation = await new RingoService(context.executor).createConversation({
                    applicationId: context.applicationId,
                    providerApplicationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale)
                })
                const locale = resolveLocale(req, query.locale)
                const fallback = locale === 'ru' ? 'Приложение' : 'Application'
                const response = ringoConversationDtoSchema.parse({
                    id: conversation.id,
                    providerApplicationId: conversation.providerApplicationId,
                    providerName: safeDisplayLabel(conversation.providerName, fallback, conversation.providerApplicationId),
                    workspaceName: await resolveProviderWorkspaceName(
                        context.executor,
                        conversation.providerApplicationId,
                        conversation.workspaceId,
                        locale
                    ),
                    lastSequence: conversation.lastSequence,
                    unreadCount: conversation.unreadCount,
                    isSystemEventStream: conversation.isSystemEventStream,
                    createdAt: toIsoTimestamp(conversation.createdAt)
                })
                return res.status(201).json(response)
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        listMessages: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const query = parseQuery(messagesListQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const page = await new RingoService(context.executor).listMessages({
                    applicationId: context.applicationId,
                    conversationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale),
                    cursor: query.cursor,
                    limit: query.limit
                })
                return res.json(ringoMessagePageDtoSchema.parse(page))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        markConversationRead: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const body = ringoMarkConversationReadRequestSchema.safeParse(req.body)
            if (!body.success) {
                return res
                    .status(400)
                    .json({ error: 'Invalid read sequence', code: 'RINGO_INVALID_REQUEST', details: body.error.flatten() })
            }
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const readState = await new RingoService(context.executor).markConversationRead({
                    applicationId: context.applicationId,
                    conversationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale),
                    sequence: body.data.sequence
                })
                return res.json(ringoReadStateDtoSchema.parse(readState))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        listParticipants: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const query = parseQuery(participantsListQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const page = await new RingoService(context.executor).listParticipants({
                    applicationId: context.applicationId,
                    conversationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale),
                    cursor: query.cursor,
                    limit: query.limit
                })
                const locale = resolveLocale(req, query.locale)
                const fallback = locale === 'ru' ? 'Участник' : 'Participant'
                return res.json(
                    ringoParticipantPageDtoSchema.parse({
                        items: page.items.map((participant) => ({
                            userId: participant.userId,
                            displayName: safeDisplayLabel(participant.displayName, fallback, participant.userId),
                            joinedAt: toIsoTimestamp(participant.joinedAt)
                        })),
                        nextCursor: page.nextCursor
                    })
                )
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        listEligibleParticipants: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const query = parseQuery(eligibleParticipantsQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const ringo = new RingoService(context.executor)
                const currentParticipantIds = await listAllParticipantIds(ringo, {
                    applicationId: context.applicationId,
                    conversationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale),
                    cursor: null,
                    limit: 100
                })
                if (!currentParticipantIds.has(context.actorId.toLowerCase())) {
                    throw new RingoNotFoundError()
                }

                const members = await listApplicationMembers(context.executor, {
                    applicationId: context.applicationId,
                    limit: query.limit,
                    offset: 0,
                    sortBy: 'created',
                    sortOrder: 'asc',
                    search: escapeLikeWildcards(query.search.toLowerCase())
                })
                const fallback = resolveLocale(req, query.locale) === 'ru' ? 'Участник' : 'Participant'
                const eligible: Array<{ userId: string; displayName: string }> = []
                for (const member of members.items) {
                    if (
                        member.userId.toLowerCase() === context.actorId.toLowerCase() ||
                        currentParticipantIds.has(member.userId.toLowerCase())
                    ) {
                        continue
                    }
                    if (
                        context.workspacesEnabled &&
                        (!context.workspaceId ||
                            !(await targetHasWorkspaceAccess(context.executor, context.schemaName, member.userId, context.workspaceId)))
                    ) {
                        continue
                    }
                    eligible.push({
                        userId: member.userId,
                        displayName: safeDisplayLabel(member.nickname, fallback, member.userId)
                    })
                }
                return res.json(ringoEligibleParticipantsDtoSchema.parse(eligible))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        addParticipant: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const participantUserId = parseUserId(req, res, 'participantUserId')
            if (!participantUserId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const participant = await new RingoService(context.executor).addParticipant(
                    {
                        applicationId: context.applicationId,
                        conversationId,
                        participantUserId,
                        actorId: context.actorId,
                        workspaceId: context.workspaceId,
                        locale: resolveLocale(req, query.locale)
                    },
                    async (tx, conversation) => {
                        const currentApplicationMembership = await hasActiveRingoApplicationMembership(
                            tx,
                            context.applicationId,
                            participantUserId
                        )
                        if (
                            currentApplicationMembership &&
                            (!context.workspacesEnabled ||
                                Boolean(
                                    context.workspaceId &&
                                        (await targetHasWorkspaceAccess(tx, context.schemaName, participantUserId, context.workspaceId))
                                ))
                        ) {
                            return true
                        }

                        const providerMembership = await hasActiveRingoApplicationMembership(
                            tx,
                            conversation.providerApplicationId,
                            participantUserId
                        )
                        if (providerMembership) {
                            const providerApplication = await findApplicationSchemaInfo(tx, conversation.providerApplicationId)
                            if (!providerApplication) return false
                            if (!providerApplication.workspacesEnabled && conversation.workspaceId === null) return true
                            if (
                                providerApplication.workspacesEnabled &&
                                providerApplication.schemaName &&
                                conversation.workspaceId &&
                                (await targetHasWorkspaceAccess(
                                    tx,
                                    providerApplication.schemaName,
                                    participantUserId,
                                    conversation.workspaceId
                                ))
                            ) {
                                return true
                            }
                        }

                        const consumerScopes = await listActiveRingoConsumerWorkspaceScopesForParticipant(
                            tx,
                            conversation.providerApplicationId,
                            conversation.workspaceId,
                            participantUserId
                        )
                        for (const consumerScope of consumerScopes) {
                            const consumerApplication = await findApplicationSchemaInfo(tx, consumerScope.applicationId)
                            if (!consumerApplication) continue
                            if (!consumerApplication.workspacesEnabled) {
                                if (consumerScope.workspaceId === null) return true
                                continue
                            }
                            if (!consumerApplication.schemaName) continue
                            if (consumerScope.workspaceId) {
                                if (
                                    await targetHasWorkspaceAccess(
                                        tx,
                                        consumerApplication.schemaName,
                                        participantUserId,
                                        consumerScope.workspaceId
                                    )
                                ) {
                                    return true
                                }
                                continue
                            }
                            const consumerWorkspaceAccess = await resolveRuntimeWorkspaceAccess(tx, {
                                schemaName: consumerApplication.schemaName,
                                workspacesEnabled: true,
                                userId: participantUserId,
                                ensurePersonalWorkspace: false,
                                allowUnassigned: false
                            })
                            if (consumerWorkspaceAccess.allowedWorkspaceIds.length > 0) return true
                        }
                        return false
                    }
                )
                const locale = resolveLocale(req, query.locale)
                const fallback = locale === 'ru' ? 'Участник' : 'Participant'
                return res.json(
                    ringoParticipantDtoSchema.parse({
                        userId: participant.userId,
                        displayName: safeDisplayLabel(participant.displayName, fallback, participant.userId),
                        joinedAt: toIsoTimestamp(participant.joinedAt)
                    })
                )
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        revokeParticipant: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const participantUserId = parseUserId(req, res, 'participantUserId')
            if (!participantUserId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                await new RingoService(context.executor).revokeParticipant({
                    applicationId: context.applicationId,
                    conversationId,
                    participantUserId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale)
                })
                return res.status(204).end()
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        sendMessage: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const idempotencyKey = uuidV7Schema.safeParse(req.get('Idempotency-Key'))
            if (!idempotencyKey.success) {
                return res.status(400).json({ error: 'A UUID v7 Idempotency-Key header is required', code: 'RINGO_INVALID_REQUEST' })
            }
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                let requestBody: { content: string; attachment?: Awaited<ReturnType<typeof parseRingoMultipartMessage>>['attachment'] }
                if (req.is('multipart/form-data')) {
                    requestBody = await parseRingoMultipartMessage(req)
                } else {
                    const body = ringoSendMessageRequestSchema.safeParse(req.body)
                    if (!body.success) {
                        return res
                            .status(400)
                            .json({ error: 'Invalid message', code: 'RINGO_INVALID_REQUEST', details: body.error.flatten() })
                    }
                    requestBody = body.data
                }
                const result = await new RingoService(context.executor).sendMessage({
                    applicationId: context.applicationId,
                    conversationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    locale: resolveLocale(req, query.locale),
                    idempotencyKey: idempotencyKey.data,
                    content: requestBody.content,
                    attachment: requestBody.attachment
                })
                return res.status(result.idempotentReplay ? 200 : 201).json(ringoSendMessageResultDtoSchema.parse(result))
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        },

        downloadAttachment: async (req: Request, res: Response) => {
            const conversationId = parseId(req, res, 'conversationId')
            if (!conversationId) return
            const attachmentId = parseId(req, res, 'attachmentId')
            if (!attachmentId) return
            const query = parseQuery(workspaceQuerySchema, req, res)
            if (!query) return
            const context = await resolveContext(req, res, query.workspaceId)
            if (!context) return
            try {
                const attachment = await new RingoService(context.executor).getAttachment({
                    applicationId: context.applicationId,
                    actorId: context.actorId,
                    workspaceId: context.workspaceId,
                    conversationId,
                    attachmentId,
                    locale: resolveLocale(req, query.locale)
                })
                const encodedFileName = encodeURIComponent(attachment.fileName).replace(
                    /[!'()*]/gu,
                    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
                )
                res.setHeader('Content-Type', attachment.mediaType)
                res.setHeader('Content-Length', String(attachment.contentBytes.byteLength))
                res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedFileName}`)
                res.setHeader('X-Content-Type-Options', 'nosniff')
                res.setHeader('Cache-Control', 'private, no-store')
                return res.status(200).send(attachment.contentBytes)
            } catch (error) {
                if (sendMappedError(res, error)) return
                throw error
            }
        }
    }
}
