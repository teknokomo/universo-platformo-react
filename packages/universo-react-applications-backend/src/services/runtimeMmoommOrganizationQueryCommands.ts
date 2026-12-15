import { commandResponse, readFieldString, type PlainRecord } from './runtimeMmoommCommandSupport'
import type { DbExecutor } from '@universo-react/utils'
import type { MmoommRuntimeCommandContext } from './runtimeMmoommCommandTypes'
import { listApplicationMemberDisplayRecords, listApplicationMembers } from '../persistence/applicationsStore'
import { resolveRuntimeWorkspaceAccess } from './applicationWorkspaces'
import { escapeLikeWildcards } from '../utils'
import type { DomainStore } from './runtimeMmoommOrganizationData'
import {
    loadOrganizationAggregate,
    readItemCatalog,
    canonicalizeOrganizationUserId,
    MMOOMM_ORGANIZATION_OBJECTS,
    MAX_ORGANIZATIONS_PER_ACTOR,
    parseRequiredNumber,
    parseInvitationRow,
    organizationRoleSchema,
    memberStatusSchema
} from './runtimeMmoommOrganizationData'
import { assertActiveMember, organizationFailure, viewOrganization } from './runtimeMmoommOrganizationCommandSupport'
import type { MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import type { MmoommOrganizationCommandName } from './runtimeMmoommOrganizationCommandContract'
import { replaceAsciiControlCharacters } from '../utils/asciiControlCharacters'

const safeMemberDisplayName = (nickname: string | null, locale: 'en' | 'ru'): string => {
    const rawValue = nickname?.trim() || ''
    const displayName = replaceAsciiControlCharacters(rawValue, ' ').replace(/\s+/gu, ' ').trim().slice(0, 128)
    return displayName || (locale === 'ru' ? 'Участник' : 'Member')
}

const readInvitationInbox = async (store: DomainStore, actorId: string, nowMs: number): Promise<Array<Record<string, unknown>>> => {
    const canonicalUserId = canonicalizeOrganizationUserId(actorId)
    const userIdVariants = [...new Set([actorId, canonicalUserId, canonicalUserId.toUpperCase()])]
    const rowGroups = await Promise.all(
        userIdVariants.map((fieldValue) =>
            store.listByField({
                codename: MMOOMM_ORGANIZATION_OBJECTS.invitation,
                fieldCodename: 'InvitedUserId',
                fieldValue,
                limit: 101,
                orderBy: 'CreatedAtMs',
                direction: 'desc'
            })
        )
    )
    const rowsById = new Map(rowGroups.flat().map((row) => [row.id, row] as const))
    const rows = [...rowsById.values()].sort((left, right) => {
        const timeDifference = parseRequiredNumber(right, 'CreatedAtMs') - parseRequiredNumber(left, 'CreatedAtMs')
        if (timeDifference !== 0) return timeDifference
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    })
    if (rows.length > 100) organizationFailure('unavailable', 503, 'INVITATION_LIST_LIMIT')
    const pending = rows
        .map((row) => ({ row, invitation: parseInvitationRow(row) }))
        .filter(({ invitation }) => invitation.status === 'pending' && invitation.expiresAtMs > nowMs)
    const results: Array<Record<string, unknown>> = []
    for (const { row, invitation } of pending) {
        const organizationId = readFieldString(row, 'OrganizationId')
        const organization = await store.findById(MMOOMM_ORGANIZATION_OBJECTS.organization, organizationId, false)
        results.push({
            organizationId,
            organizationName: readFieldString(organization, 'Name'),
            expectedRevision: parseRequiredNumber(organization, 'Revision'),
            invitationId: invitation.invitationId,
            role: invitation.role,
            expiresAtMs: invitation.expiresAtMs
        })
    }
    return results
}
const executeOrganizationList = async (store: DomainStore, actorId: string): Promise<PlainRecord> => {
    const memberships = await store.listByField({
        codename: MMOOMM_ORGANIZATION_OBJECTS.member,
        fieldCodename: 'UserId',
        fieldValue: actorId,
        limit: MAX_ORGANIZATIONS_PER_ACTOR + 1
    })
    if (memberships.length > MAX_ORGANIZATIONS_PER_ACTOR) organizationFailure('unavailable', 503, 'ORGANIZATION_LIST_LIMIT')
    const parsedMemberships = memberships.map((row) => {
        const parsed = memberStatusSchema.safeParse(row.fields.Status)
        if (!parsed.success) organizationFailure('unavailable', 503, 'DATA_INVALID')
        return { row, status: parsed.data }
    })
    const activeMemberships = parsedMemberships.filter(({ status }) => status === 'active').map(({ row }) => row)
    const organizations: Array<Record<string, unknown>> = []
    for (const membership of activeMemberships) {
        const organizationId = readFieldString(membership, 'OrganizationId')
        const organization = await store.findById(MMOOMM_ORGANIZATION_OBJECTS.organization, organizationId, false)
        organizations.push({
            organizationId,
            name: readFieldString(organization, 'Name'),
            role: organizationRoleSchema.parse(membership.fields.Role),
            revision: parseRequiredNumber(organization, 'Revision')
        })
    }
    return { organizations }
}

const executeOrganizationSnapshot = async (
    store: DomainStore,
    executor: DbExecutor,
    context: MmoommRuntimeCommandContext,
    actorId: string,
    organizationId: string,
    nowMs: number,
    locale: 'en' | 'ru'
): Promise<PlainRecord> => {
    const aggregate = await loadOrganizationAggregate(store, organizationId, false)
    assertActiveMember(aggregate.snapshot, actorId)
    const catalog = await readItemCatalog(store)
    const itemNames = new Map(catalog.map((item) => [item.id, item]))
    const view = viewOrganization(aggregate.snapshot, actorId, nowMs, itemNames)
    const userIds = new Set([
        ...view.members.map((member) => canonicalizeOrganizationUserId(member.userId)),
        ...view.invitations.map((invitation) => canonicalizeOrganizationUserId(invitation.invitedUserId))
    ])
    const memberRecords = await listApplicationMemberDisplayRecords(executor, {
        applicationId: context.applicationId,
        userIds: [...userIds]
    })
    const displayNames = new Map(
        memberRecords.map(({ userId, nickname }) => [canonicalizeOrganizationUserId(userId), safeMemberDisplayName(nickname, locale)])
    )
    const fallbackName = safeMemberDisplayName(null, locale)
    return {
        organization: {
            ...view,
            members: view.members.map((member) => ({
                ...member,
                displayName: displayNames.get(canonicalizeOrganizationUserId(member.userId)) ?? fallbackName
            })),
            invitations: view.invitations.map((invitation) => ({
                ...invitation,
                displayName: displayNames.get(canonicalizeOrganizationUserId(invitation.invitedUserId)) ?? fallbackName
            }))
        }
    }
}

const executeOrganizationDirectorySearch = async (params: {
    store: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    actorId: string
    organizationId: string
    search: string
    nowMs: number
    locale: 'en' | 'ru'
}): Promise<PlainRecord> => {
    const aggregate = await loadOrganizationAggregate(params.store, params.organizationId, false)
    const actor = assertActiveMember(aggregate.snapshot, params.actorId)
    if (actor.role !== 'owner' && actor.role !== 'manager') organizationFailure('permission_denied', 403, 'PERMISSION_DENIED')

    const existingMemberIds = new Set(
        aggregate.snapshot.members.filter((member) => member.status === 'active').map((member) => member.userId.toLowerCase())
    )
    const pendingInvitationIds = new Set(
        aggregate.snapshot.invitations
            .filter((invitation) => invitation.status === 'pending' && invitation.expiresAtMs > params.nowMs)
            .map((invitation) => invitation.invitedUserId.toLowerCase())
    )
    const candidates = await listApplicationMembers(params.executor, {
        applicationId: params.context.applicationId,
        limit: 50,
        offset: 0,
        sortBy: 'created',
        sortOrder: 'asc',
        search: escapeLikeWildcards(params.search.trim().toLowerCase())
    })
    const eligible: Array<{ userId: string; displayName: string }> = []
    for (const candidate of candidates.items) {
        const userId = candidate.userId.toLowerCase()
        if (userId === params.actorId.toLowerCase() || existingMemberIds.has(userId) || pendingInvitationIds.has(userId)) continue
        if (params.context.workspacesEnabled) {
            const access = await resolveRuntimeWorkspaceAccess(params.executor, {
                schemaName: params.context.schemaName,
                workspacesEnabled: true,
                userId: candidate.userId,
                ensurePersonalWorkspace: false,
                allowUnassigned: false
            })
            if (!params.context.workspaceId || !access.allowedWorkspaceIds.includes(params.context.workspaceId)) continue
        }
        eligible.push({
            userId: candidate.userId,
            displayName: safeMemberDisplayName(candidate.nickname, params.locale)
        })
    }
    return { users: eligible }
}

export const executeOrganizationQueryCommand = async (params: {
    store: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    actorId: string
    commandName: MmoommOrganizationCommandName
    operationId: string
    payload: Record<string, unknown>
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution | null> => {
    if (params.commandName === 'mmoomm.organization.list') {
        return {
            response: commandResponse(params.operationId, await executeOrganizationList(params.store, params.actorId))
        }
    }
    if (params.commandName === 'mmoomm.organization.invitations.list') {
        return {
            response: commandResponse(params.operationId, {
                invitations: await readInvitationInbox(params.store, params.actorId, params.nowMs)
            })
        }
    }
    if (params.commandName === 'mmoomm.organization.snapshot') {
        const organizationId = params.payload.organizationId
        const locale = params.payload.locale === 'ru' ? 'ru' : 'en'
        if (typeof organizationId !== 'string') return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        return {
            response: commandResponse(
                params.operationId,
                await executeOrganizationSnapshot(
                    params.store,
                    params.executor,
                    params.context,
                    params.actorId,
                    organizationId,
                    params.nowMs,
                    locale
                )
            )
        }
    }
    if (params.commandName === 'mmoomm.organization.directory.search') {
        const organizationId = params.payload.organizationId
        const search = params.payload.search
        if (typeof organizationId !== 'string' || typeof search !== 'string') {
            return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        }
        return {
            response: commandResponse(
                params.operationId,
                await executeOrganizationDirectorySearch({
                    executor: params.executor,
                    context: params.context,
                    actorId: params.actorId,
                    organizationId,
                    search,
                    nowMs: params.nowMs,
                    locale: params.payload.locale === 'ru' ? 'ru' : 'en',
                    store: params.store
                })
            )
        }
    }
    return null
}
