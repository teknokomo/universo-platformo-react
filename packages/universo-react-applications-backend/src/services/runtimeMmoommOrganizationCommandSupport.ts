import { UpdateFailure } from '../shared/runtimeHelpers'
import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import type { PlainRecord } from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext } from './runtimeMmoommCommandTypes'
import { MmoommDomainStoreError } from '../persistence/runtimeMmoommDomainStore'
import type { ItemDefinition, OrganizationPolicyOutcome, OrganizationState } from './runtimeMmoommOrganizationData'
import { organizationErrorMessages, organizationPolicyOutcomeSchema } from './runtimeMmoommOrganizationCommandContract'

export type MutationOutcome = Readonly<{
    organizationId: string
    eventType: string
    occurredAtMs: number
    result: PlainRecord
    eventData?: Readonly<Record<string, string | number>>
}>

const localizedMessage = (key: keyof typeof organizationErrorMessages) => organizationErrorMessages[key]

export const organizationFailure = (key: keyof typeof organizationErrorMessages, status = 409, code = key.toUpperCase()): never => {
    const message = localizedMessage(key)
    throw new UpdateFailure(status, {
        error: message.en,
        code: `RUNTIME_MMOOMM_ORGANIZATION_${code}`,
        localizedMessage: message
    })
}

export const storeFailure = (error: unknown): never => {
    if (error instanceof UpdateFailure) throw error
    if (error instanceof MmoommDomainStoreError) {
        if (error.code === 'ROW_NOT_FOUND') {
            return organizationFailure('organization_not_found', 404, 'NOT_FOUND')
        }
        if (error.code === 'ROW_AMBIGUOUS' || error.code === 'ROW_CONFLICT') {
            return organizationFailure('conflict', 409, 'CONFLICT')
        }
        return organizationFailure('unavailable', 503, 'STORAGE_UNAVAILABLE')
    }
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code === '23505') return organizationFailure('conflict', 409, 'CONFLICT')
    return organizationFailure('unavailable', 503, 'STORAGE_UNAVAILABLE')
}

export const assertContext = (context: MmoommRuntimeCommandContext, operationId: string, nowMs: number): void => {
    if (
        !isUuidV7(context.applicationId) ||
        !isValidUuid(context.actorId) ||
        !isUuidV7(operationId) ||
        !Number.isSafeInteger(nowMs) ||
        nowMs < 0 ||
        typeof context.schemaName !== 'string' ||
        context.schemaName.length === 0 ||
        context.schemaName.length > 63 ||
        typeof context.runtimeScopeId !== 'string' ||
        context.runtimeScopeId.length === 0 ||
        context.runtimeScopeId.length > 256
    ) {
        throw new UpdateFailure(403, {
            error: 'Organization command scope is unavailable',
            code: 'RUNTIME_MMOOMM_ORGANIZATION_SCOPE_DENIED',
            localizedMessage: { en: 'Organization access is unavailable.', ru: 'Доступ к организациям недоступен.' }
        })
    }
    if (context.workspacesEnabled && !isUuidV7(context.workspaceId)) {
        throw new UpdateFailure(403, {
            error: 'An active workspace is required',
            code: 'RUNTIME_MMOOMM_ORGANIZATION_WORKSPACE_REQUIRED',
            localizedMessage: { en: 'Select an active workspace.', ru: 'Выберите активное рабочее пространство.' }
        })
    }
}
const invokePolicy = (value: unknown): OrganizationPolicyOutcome => {
    const parsed = organizationPolicyOutcomeSchema.safeParse(value)
    if (!parsed.success) return organizationFailure('unavailable', 503, 'POLICY_OUTPUT_INVALID')
    const outcome = parsed.data
    if (outcome.ok === false) {
        const policyCode = outcome.code
        if (policyCode === 'stale_revision') organizationFailure('stale_revision', 409, 'STALE_REVISION')
        if (policyCode === 'permission_denied') organizationFailure('permission_denied', 403, 'PERMISSION_DENIED')
        if (policyCode === 'invitation_not_found' || policyCode === 'member_not_found') {
            organizationFailure(policyCode, 404, 'NOT_FOUND')
        }
        if (policyCode === 'invalid_input') organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        if (policyCode === 'invalid_state' || policyCode === 'revision_exhausted') organizationFailure('unavailable', 503, 'STATE_INVALID')
        if (policyCode === 'capacity_exceeded') organizationFailure('capacity_exceeded', 409, 'CAPACITY_EXCEEDED')
        if (policyCode === 'insufficient_storage') organizationFailure('insufficient_storage', 409, 'INSUFFICIENT_STORAGE')
        if (policyCode === 'invitation_expired') organizationFailure('invitation_expired', 409, 'INVITATION_EXPIRED')
        if (policyCode === 'member_limit') organizationFailure('member_limit', 409, 'MEMBER_LIMIT')
        if (policyCode === 'invitation_limit') organizationFailure('invitation_limit', 409, 'INVITATION_LIMIT')
        if (policyCode === 'already_member' || policyCode === 'invitation_pending' || policyCode === 'history_limit') {
            organizationFailure('conflict', 409, policyCode.toUpperCase())
        }
        if (policyCode === 'invalid_capacity' || policyCode === 'invalid_target' || policyCode === 'invalid_invitation') {
            organizationFailure('invalid_input', 400, 'INVALID_INPUT')
        }
        return organizationFailure('conflict', 409, policyCode.toUpperCase())
    }
    return outcome
}

export const policyCall = (call: () => unknown): OrganizationPolicyOutcome => {
    try {
        return invokePolicy(call())
    } catch (error) {
        if (error instanceof UpdateFailure) throw error
        return organizationFailure('unavailable', 503, 'POLICY_UNAVAILABLE')
    }
}
export const viewOrganization = (
    snapshot: OrganizationState,
    actorId: string,
    nowMs: number,
    itemNames?: ReadonlyMap<string, ItemDefinition>
) => {
    const actor = snapshot.members.find((member) => member.userId === actorId && member.status === 'active')
    if (!actor) return organizationFailure('permission_denied', 403, 'PERMISSION_DENIED')
    const used = snapshot.storage.reduce((total, entry) => total + entry.quantity, 0)
    return {
        organizationId: snapshot.organizationId,
        name: snapshot.name,
        description: snapshot.description,
        role: actor.role,
        revision: snapshot.revision,
        memberCount: snapshot.members.filter((member) => member.status === 'active').length,
        storage: {
            capacityUnits: snapshot.storageCapacityUnits,
            usedUnits: used,
            items: snapshot.storage.map((entry) => {
                const item = itemNames?.get(entry.itemDefinitionId)
                return {
                    resourceCode: entry.resourceCode,
                    unitCode: entry.unitCode,
                    name: item ? { en: item.nameEn, ru: item.nameRu } : { en: entry.resourceCode, ru: entry.resourceCode },
                    quantity: entry.quantity,
                    revision: entry.revision
                }
            })
        },
        members: snapshot.members
            .filter((member) => member.status === 'active')
            .map((member) => ({ userId: member.userId, role: member.role, joinedAtMs: member.joinedAtMs })),
        invitations:
            actor.role === 'owner' || actor.role === 'manager'
                ? snapshot.invitations
                      .filter((invitation) => invitation.status === 'pending')
                      .filter((invitation) => invitation.expiresAtMs > nowMs)
                      .map((invitation) => ({
                          invitationId: invitation.invitationId,
                          invitedUserId: invitation.invitedUserId,
                          role: invitation.role,
                          expiresAtMs: invitation.expiresAtMs
                      }))
                : []
    }
}
export const assertActiveMember = (snapshot: OrganizationState, actorId: string) => {
    const member = snapshot.members.find((entry) => entry.userId === actorId && entry.status === 'active')
    if (!member) return organizationFailure('permission_denied', 403, 'PERMISSION_DENIED')
    return member
}
