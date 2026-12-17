import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import { createMmoommDomainStore, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { commandUnavailable, isPlainRecord, OBJECTS, readFieldNumber, readFieldString } from './runtimeMmoommCommandSupport'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext } from './runtimeMmoommCommandTypes'

const MAX_PROFILE_STATE_BYTES = 256 * 1024

type RuntimeDomainStore = ReturnType<typeof createMmoommDomainStore>
type PlayerProfilePolicy = MmoommCommandPolicy & {
    createMmoommOnboardingState: (input: { ownerUserId: string }) => unknown
    parseMmoommOnboardingState: (input: unknown) => unknown
}

const parseProfileState = (policy: PlayerProfilePolicy, value: unknown): Readonly<{ ownerUserId: string; revision: number }> => {
    let parsed: unknown
    try {
        parsed = policy.parseMmoommOnboardingState(value)
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(parsed) || parsed.success !== true || !isPlainRecord(parsed.data)) return commandUnavailable()
    const state = parsed.data
    if (
        typeof state.ownerUserId !== 'string' ||
        !isValidUuid(state.ownerUserId) ||
        typeof state.revision !== 'number' ||
        !Number.isSafeInteger(state.revision) ||
        state.revision < 0
    ) {
        return commandUnavailable()
    }
    return { ownerUserId: state.ownerUserId.toLowerCase(), revision: state.revision }
}

const requireProfileSchema = async (store: RuntimeDomainStore): Promise<void> => {
    const profile = await store.resolveObject(OBJECTS.playerProfile)
    for (const [codename, dataType] of [
        ['OwnerUserId', 'STRING'],
        ['Revision', 'NUMBER'],
        ['StateJson', 'STRING']
    ] as const) {
        if (profile.fields.get(codename)?.dataType !== dataType) commandUnavailable()
    }
}

/** Ensures a server-owned profile exists before feature state references its row ID. */
export const ensureMmoommPlayerProfile = async (input: {
    store: RuntimeDomainStore
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
}): Promise<MmoommDomainRow> => {
    const candidate = input.policy as PlayerProfilePolicy
    if (typeof candidate.createMmoommOnboardingState !== 'function' || typeof candidate.parseMmoommOnboardingState !== 'function') {
        return commandUnavailable()
    }
    const actorId = input.context.actorId.toLowerCase()
    if (!isValidUuid(actorId)) return commandUnavailable()

    await input.store.lockAdvisory(`mmoomm-onboarding:${input.context.applicationId}:${input.context.workspaceId ?? 'global'}:${actorId}`)
    await requireProfileSchema(input.store)
    const row = await input.store.findByField(OBJECTS.playerProfile, 'OwnerUserId', actorId, true)
    if (row) {
        if (
            !isUuidV7(row.id) ||
            !isValidUuid(readFieldString(row, 'OwnerUserId')) ||
            readFieldString(row, 'OwnerUserId').toLowerCase() !== actorId
        )
            return commandUnavailable()
        const serializedState = readFieldString(row, 'StateJson')
        if (Buffer.byteLength(serializedState, 'utf8') > MAX_PROFILE_STATE_BYTES) return commandUnavailable()
        let rawState: unknown
        try {
            rawState = JSON.parse(serializedState) as unknown
        } catch {
            return commandUnavailable()
        }
        const state = parseProfileState(candidate, rawState)
        if (state.ownerUserId !== actorId || state.revision !== readFieldNumber(row, 'Revision')) return commandUnavailable()
        return row
    }

    let rawState: unknown
    try {
        rawState = candidate.createMmoommOnboardingState({ ownerUserId: actorId })
    } catch {
        return commandUnavailable()
    }
    const state = parseProfileState(candidate, rawState)
    if (state.ownerUserId !== actorId || state.revision !== 0) return commandUnavailable()
    let serialized: string | undefined
    try {
        serialized = JSON.stringify(rawState)
    } catch {
        return commandUnavailable()
    }
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_PROFILE_STATE_BYTES) {
        return commandUnavailable()
    }
    const inserted = await input.store.insert({
        codename: OBJECTS.playerProfile,
        values: { OwnerUserId: actorId, Revision: state.revision, StateJson: serialized }
    })
    if (
        !isUuidV7(inserted.id) ||
        !isValidUuid(readFieldString(inserted, 'OwnerUserId')) ||
        readFieldString(inserted, 'OwnerUserId').toLowerCase() !== actorId ||
        readFieldNumber(inserted, 'Revision') !== state.revision
    ) {
        return commandUnavailable()
    }
    return inserted
}
