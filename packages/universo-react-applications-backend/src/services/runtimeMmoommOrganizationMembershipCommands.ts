import { generateUuidV7 } from '@universo-react/utils'
import type { DbExecutor } from '@universo-react/utils'
import { recordRingoSystemEvent } from './ringoSystemEventService'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution } from './runtimeMmoommCommandTypes'
import type { PlainRecord } from './runtimeMmoommCommandSupport'
import type { DomainStore, OrganizationState } from './runtimeMmoommOrganizationData'
import {
    parseOrganizationRules,
    loadOrganizationAggregate,
    canonicalizeOrganizationUserId,
    MMOOMM_ORGANIZATION_OBJECTS,
    invitationRoleSchema,
    MAX_ORGANIZATIONS_PER_ACTOR
} from './runtimeMmoommOrganizationData'
import { persistCreatedOrganization, persistSnapshot } from './runtimeMmoommOrganizationPersistence'
import type { MmoommOrganizationCommandName, MmoommOrganizationPolicyBridge } from './runtimeMmoommOrganizationCommandContract'
import { MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { executeMutation } from './runtimeMmoommOrganizationJournal'
import { organizationFailure, policyCall } from './runtimeMmoommOrganizationCommandSupport'

export const executeCreate = async (params: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    return executeMutation({
        ...params,
        work: async () => {
            await params.store.lockAdvisory(
                `mmoomm-organization-owner-cap:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${
                    params.context.actorId
                }`
            )
            const ownedOrganizations = await params.store.listByField({
                codename: MMOOMM_ORGANIZATION_OBJECTS.organization,
                fieldCodename: 'OwnerUserId',
                fieldValue: params.context.actorId,
                limit: MAX_ORGANIZATIONS_PER_ACTOR + 1
            })
            if (ownedOrganizations.length >= MAX_ORGANIZATIONS_PER_ACTOR) {
                organizationFailure('conflict', 409, 'ORGANIZATION_LIMIT')
            }
            const rules = await parseOrganizationRules(params.store)
            const organizationId = generateUuidV7()
            const ownerMembershipId = generateUuidV7()
            const result = policyCall(() =>
                params.policy.createMmoommOrganizationState({
                    organizationId,
                    ownerUserId: params.context.actorId,
                    ownerMembershipId,
                    name: params.payload.name,
                    description: params.payload.description ?? '',
                    nowMs: params.nowMs,
                    storageCapacityUnits: rules.defaultStorageCapacityUnits,
                    maximumStorageCapacityUnits: rules.maximumStorageCapacityUnits,
                    maximumMembers: rules.maximumMembers,
                    maximumPendingInvitations: rules.maximumPendingInvitations,
                    invitationLifetimeMs: rules.invitationLifetimeMs
                })
            )
            if (result.ok === false) return organizationFailure('unavailable', 503, 'POLICY_CREATE_FAILED')
            await persistCreatedOrganization(params.store, result.snapshot, params.nowMs)
            return {
                organizationId,
                eventType: result.eventType,
                occurredAtMs: params.nowMs,
                result: {
                    organizationId,
                    name: result.snapshot.name,
                    description: result.snapshot.description,
                    role: 'owner',
                    revision: result.snapshot.revision,
                    memberCount: 1,
                    storageCapacityUnits: result.snapshot.storageCapacityUnits,
                    storageUsedUnits: 0
                },
                eventData: result.eventData
            }
        }
    })
}

export const executeOrgMutation = async (params: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    organizationId: string
    nowMs: number
    buildCommand: (snapshot: OrganizationState) => Record<string, unknown>
    extraResult?: (next: OrganizationState, eventData: Readonly<Record<string, string | number>>) => PlainRecord
    afterPersist?: (next: OrganizationState, eventData: Readonly<Record<string, string | number>>) => Promise<void>
}): Promise<MmoommRuntimeCommandExecution> =>
    executeMutation({
        ...params,
        work: async () => {
            await params.store.lockAdvisory(
                `mmoomm-organization:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${params.organizationId}`
            )
            const aggregate = await loadOrganizationAggregate(params.store, params.organizationId, true)
            const command = params.buildCommand(aggregate.snapshot)
            const result = policyCall(() => params.policy.transitionMmoommOrganizationState({ snapshot: aggregate.snapshot, command }))
            if (result.ok === false) return organizationFailure('unavailable', 503, 'POLICY_TRANSITION_FAILED')
            await persistSnapshot(params.store, aggregate, result.snapshot, params.nowMs)
            await params.afterPersist?.(result.snapshot, result.eventData)
            return {
                organizationId: params.organizationId,
                eventType: result.eventType,
                occurredAtMs: params.nowMs,
                result: {
                    organizationId: params.organizationId,
                    revision: result.snapshot.revision,
                    eventType: result.eventType,
                    ...(params.extraResult ? params.extraResult(result.snapshot, result.eventData) : {})
                },
                eventData: result.eventData
            }
        }
    })

export const executeOrganizationMembershipCommand = async (params: {
    store: DomainStore
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommOrganizationPolicyBridge
    operationId: string
    commandName: MmoommOrganizationCommandName
    payload: Record<string, unknown>
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution | null> => {
    if (params.commandName === 'mmoomm.organization.create') return executeCreate(params)
    if (
        params.commandName !== 'mmoomm.organization.invite' &&
        params.commandName !== 'mmoomm.organization.invitation.accept' &&
        params.commandName !== 'mmoomm.organization.member.role.update' &&
        params.commandName !== 'mmoomm.organization.member.remove'
    ) {
        return null
    }

    const organizationId = params.payload.organizationId
    const expectedRevision = params.payload.expectedRevision
    if (typeof organizationId !== 'string' || typeof expectedRevision !== 'number') {
        return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
    }
    if (params.commandName === 'mmoomm.organization.invitation.accept') {
        const invitationId = params.payload.invitationId
        if (typeof invitationId !== 'string') return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        let invitation: MmoommDomainRow
        try {
            invitation = await params.store.findById(MMOOMM_ORGANIZATION_OBJECTS.invitation, invitationId, false)
        } catch (error) {
            if (error instanceof MmoommDomainStoreError && error.code === 'ROW_NOT_FOUND') {
                return organizationFailure('invitation_not_found', 404, 'NOT_FOUND')
            }
            throw error
        }
        if (
            invitation.fields.OrganizationId !== organizationId ||
            typeof invitation.fields.InvitedUserId !== 'string' ||
            canonicalizeOrganizationUserId(invitation.fields.InvitedUserId) !== canonicalizeOrganizationUserId(params.context.actorId)
        ) {
            organizationFailure('invitation_not_found', 404, 'NOT_FOUND')
        }
    }

    const commandPayload =
        params.commandName === 'mmoomm.organization.invite' && typeof params.payload.invitedUserId === 'string'
            ? { ...params.payload, invitedUserId: canonicalizeOrganizationUserId(params.payload.invitedUserId) }
            : params.payload

    const common = {
        store: params.store,
        context: params.context,
        policy: params.policy,
        operationId: params.operationId,
        commandName: params.commandName,
        payload: commandPayload,
        organizationId,
        nowMs: params.nowMs
    }
    if (params.commandName === 'mmoomm.organization.invite') {
        const invitedUserId = commandPayload.invitedUserId
        if (typeof invitedUserId !== 'string') return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        const role = invitationRoleSchema.parse(params.payload.role)
        return executeOrgMutation({
            ...common,
            buildCommand: (snapshot) => {
                const expiresAtMs = params.nowMs + snapshot.invitationLifetimeMs
                if (!Number.isSafeInteger(expiresAtMs)) organizationFailure('invalid_input', 400, 'INVITATION_EXPIRY_INVALID')
                return {
                    type: 'invite',
                    actorUserId: params.context.actorId,
                    expectedRevision,
                    invitationId: generateUuidV7(),
                    invitedUserId,
                    role,
                    nowMs: params.nowMs,
                    expiresAtMs
                }
            },
            extraResult: (next) => {
                const invitation = next.invitations.find(
                    (entry) => canonicalizeOrganizationUserId(entry.invitedUserId) === invitedUserId && entry.status === 'pending'
                )
                if (!invitation) return organizationFailure('unavailable', 503, 'POLICY_OUTPUT_INVALID')
                return {
                    invitation: {
                        invitationId: invitation.invitationId,
                        invitedUserId,
                        role,
                        expiresAtMs: invitation.expiresAtMs
                    }
                }
            }
        })
    }
    if (params.commandName === 'mmoomm.organization.invitation.accept') {
        const invitationId = params.payload.invitationId
        if (typeof invitationId !== 'string') return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        return executeOrgMutation({
            ...common,
            buildCommand: () => ({
                type: 'accept-invitation',
                actorUserId: params.context.actorId,
                expectedRevision,
                invitationId,
                membershipId: generateUuidV7(),
                nowMs: params.nowMs
            }),
            extraResult: (next) => ({
                role:
                    next.members.find((member) => member.userId === params.context.actorId && member.status === 'active')?.role ?? 'member'
            }),
            afterPersist: async (next) => {
                const acceptedInvitation = next.invitations.some(
                    (entry) => entry.invitationId === invitationId && entry.status === 'accepted'
                )
                const activeMember = next.members.some(
                    (entry) =>
                        canonicalizeOrganizationUserId(entry.userId) === canonicalizeOrganizationUserId(params.context.actorId) &&
                        entry.status === 'active'
                )
                if (!acceptedInvitation || !activeMember) organizationFailure('unavailable', 503, 'POLICY_OUTPUT_INVALID')
                const organizationName = next.name.trim()
                await recordRingoSystemEvent(params.executor, {
                    applicationId: params.context.applicationId,
                    workspaceId: params.context.workspaceId,
                    recipientUserId: params.context.actorId,
                    eventKey: `organization-member-joined:${organizationId}:${invitationId}`,
                    event: {
                        type: 'organization_member_joined',
                        organizationName: { en: organizationName, ru: organizationName },
                        memberName: { en: 'You', ru: 'Вы' }
                    }
                })
            }
        })
    }
    if (params.commandName === 'mmoomm.organization.member.role.update') {
        const targetUserId = params.payload.targetUserId
        if (typeof targetUserId !== 'string') return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        const role = invitationRoleSchema.parse(params.payload.role)
        return executeOrgMutation({
            ...common,
            buildCommand: () => ({
                type: 'update-role',
                actorUserId: params.context.actorId,
                expectedRevision,
                targetUserId,
                role
            }),
            extraResult: (_next, eventData) => ({ targetUserId: eventData.targetUserId, role: eventData.role })
        })
    }
    const targetUserId = params.payload.targetUserId
    if (typeof targetUserId !== 'string') return organizationFailure('invalid_input', 400, 'INVALID_INPUT')
    return executeOrgMutation({
        ...common,
        buildCommand: () => ({
            type: 'remove-member',
            actorUserId: params.context.actorId,
            expectedRevision,
            targetUserId,
            nowMs: params.nowMs
        }),
        extraResult: (_next, eventData) => ({ targetUserId: eventData.targetUserId })
    })
}
