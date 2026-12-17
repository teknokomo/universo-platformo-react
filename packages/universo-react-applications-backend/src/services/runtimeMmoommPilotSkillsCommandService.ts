import { isValidUuid, isUuidV7, type DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { ensureMmoommPlayerProfile } from './runtimeMmoommPlayerProfileStore'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import {
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readFieldString,
    requireField,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import type {
    MmoommRuntimeCommandContext,
    MmoommRuntimeCommandExecution,
    MmoommRuntimeCommandName,
    ParsedMmoommRuntimeCommand
} from './runtimeMmoommCommandTypes'
import { containsAsciiControlCharacters } from '../utils/asciiControlCharacters'

const MAX_CATALOG_BYTES = 32 * 1024
const MAX_STATE_BYTES = 512 * 1024
const MAX_SKILLS = 64
const MAX_PREREQUISITES = 16
const MAX_OPERATIONS = 1_024
const SAFE_INTEGER = Number.MAX_SAFE_INTEGER
const SKILL_CODE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const UUID_V7_FRAGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu
const skillCodeSchema = z.string().min(1).max(48).regex(SKILL_CODE_PATTERN)
const timestampSchema = z.number().int().min(0).max(SAFE_INTEGER)
const levelSchema = z.number().int().min(0).max(5)
const positiveLevelSchema = z.number().int().min(1).max(5)
const boundedBonusSchema = z.number().int().min(0).max(2_000)
const localizedTextSchema = z
    .object({ en: z.string().trim().min(1).max(120), ru: z.string().trim().min(1).max(120) })
    .strict()
    .refine(
        (value) =>
            !UUID_V7_FRAGMENT.test(value.en) &&
            !UUID_V7_FRAGMENT.test(value.ru) &&
            !containsAsciiControlCharacters(value.en) &&
            !containsAsciiControlCharacters(value.ru)
    )

type PilotSkillsCommandName = Extract<MmoommRuntimeCommandName, `mmoomm.pilot-skills.${string}`>
type PilotSkillsPolicy = MmoommCommandPolicy & {
    createMmoommPilotSkillsState: (input: { pilotId: string; catalog: unknown; nowMs: number }) => unknown
    transitionMmoommPilotSkills: (input: { state: unknown; catalog: unknown; operation: unknown }) => unknown
    calculateMmoommPilotSkillEffects: (input: { state: unknown; catalog: unknown }) => unknown
}
type PilotSkillCatalog = z.infer<typeof pilotSkillCatalogSchema>
type PilotSkillsState = z.infer<typeof pilotSkillsStateSchema>
type RuntimeDomainStore = ReturnType<typeof createMmoommDomainStore>

const skillDefinitionSchema = z
    .object({
        skillCode: skillCodeSchema,
        name: localizedTextSchema,
        description: localizedTextSchema,
        trainingMsByLevel: z.array(z.number().int().min(1).max(604_800_000)).length(5),
        prerequisites: z.array(z.object({ skillCode: skillCodeSchema, level: positiveLevelSchema }).strict()).max(MAX_PREREQUISITES),
        miningYieldBonusBpsPerLevel: boundedBonusSchema,
        productionSpeedBonusBpsPerLevel: boundedBonusSchema
    })
    .strict()
const pilotSkillCatalogSchema = z
    .object({ catalogVersion: z.number().int().min(1).max(2_147_483_647), skills: z.array(skillDefinitionSchema).min(1).max(MAX_SKILLS) })
    .strict()
const pilotSkillsStateSchema = z
    .object({
        pilotId: z.string().uuid().refine(isUuidV7),
        catalogVersion: z.number().int().min(1).max(2_147_483_647),
        revision: timestampSchema,
        updatedAtMs: timestampSchema,
        skills: z
            .array(z.object({ skillCode: skillCodeSchema, level: levelSchema }).strict())
            .min(1)
            .max(MAX_SKILLS),
        training: z
            .object({
                skillCode: skillCodeSchema,
                targetLevel: positiveLevelSchema,
                startedAtMs: timestampSchema,
                completesAtMs: timestampSchema
            })
            .strict()
            .nullable(),
        operations: z
            .array(
                z
                    .object({
                        operationId: z.string().uuid().refine(isUuidV7),
                        requestFingerprint: z.string().min(1).max(160),
                        revision: timestampSchema.min(1)
                    })
                    .strict()
            )
            .max(MAX_OPERATIONS)
    })
    .strict()
const pilotSkillsSnapshotSchema = z
    .object({
        catalogVersion: z.number().int().min(1).max(2_147_483_647),
        revision: timestampSchema,
        serverNowMs: timestampSchema,
        skills: z
            .array(
                z
                    .object({
                        skillCode: skillCodeSchema,
                        name: localizedTextSchema,
                        description: localizedTextSchema,
                        level: levelSchema,
                        maxLevel: z.literal(5),
                        prerequisites: z
                            .array(
                                z
                                    .object({
                                        skillCode: skillCodeSchema,
                                        name: localizedTextSchema,
                                        requiredLevel: positiveLevelSchema,
                                        currentLevel: levelSchema,
                                        met: z.boolean()
                                    })
                                    .strict()
                            )
                            .max(MAX_PREREQUISITES),
                        miningYieldBonusBpsPerLevel: boundedBonusSchema,
                        productionSpeedBonusBpsPerLevel: boundedBonusSchema
                    })
                    .strict()
            )
            .min(1)
            .max(MAX_SKILLS),
        training: z
            .object({
                skillCode: skillCodeSchema,
                skillName: localizedTextSchema,
                targetLevel: positiveLevelSchema,
                startedAtMs: timestampSchema,
                completesAtMs: timestampSchema
            })
            .strict()
            .nullable(),
        effects: z
            .object({
                miningYieldBonusBps: z.number().int().min(0).max(10_000),
                productionSpeedBonusBps: z.number().int().min(0).max(10_000)
            })
            .strict()
    })
    .strict()

export const pilotSkillsPayloadSchemas = {
    'mmoomm.pilot-skills.snapshot': z.object({}).strict(),
    'mmoomm.pilot-skills.training.start': z.object({ skillCode: skillCodeSchema }).strict(),
    'mmoomm.pilot-skills.training.complete': z.object({}).strict(),
    'mmoomm.pilot-skills.training.cancel': z.object({}).strict()
}

const pilotSkillPolicyFailureCodeSchema = z.enum([
    'INVALID_CATALOG',
    'INVALID_STATE',
    'INVALID_OPERATION',
    'CATALOG_VERSION_MISMATCH',
    'REVISION_CONFLICT',
    'REVISION_EXHAUSTED',
    'OPERATION_ID_CONFLICT',
    'OPERATION_LOG_FULL',
    'SKILL_NOT_FOUND',
    'SKILL_MAX_LEVEL',
    'PREREQUISITE_NOT_MET',
    'TRAINING_ALREADY_ACTIVE',
    'TRAINING_NOT_ACTIVE',
    'TRAINING_NOT_READY',
    'TIMESTAMP_OUT_OF_ORDER',
    'TIMESTAMP_OVERFLOW'
])

const mapStoreError = (error: unknown): never => {
    if (!(error instanceof MmoommDomainStoreError)) throw error
    if (error.code === 'ROW_NOT_FOUND' || error.code === 'OBJECT_UNAVAILABLE') {
        throw new UpdateFailure(404, { error: 'Runtime object or row was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
    }
    if (error.code === 'ROW_CONFLICT') {
        throw new UpdateFailure(409, {
            error: 'Pilot skills changed before the update could be saved',
            code: 'REVISION_CONFLICT'
        })
    }
    if (error.code === 'ROW_AMBIGUOUS') return commandUnavailable()
    return commandUnavailable()
}

const requirePolicy = (policy: MmoommCommandPolicy): PilotSkillsPolicy => {
    const candidate = policy as PilotSkillsPolicy
    if (
        typeof candidate.createMmoommPilotSkillsState !== 'function' ||
        typeof candidate.transitionMmoommPilotSkills !== 'function' ||
        typeof candidate.calculateMmoommPilotSkillEffects !== 'function'
    ) {
        return commandUnavailable()
    }
    return candidate
}

const parseBoundedJson = (value: unknown, maximumBytes: number): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maximumBytes) return commandUnavailable()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
}

const readCatalog = async (store: RuntimeDomainStore): Promise<PilotSkillCatalog> => {
    const object = await store.resolveObject(OBJECTS.pilotSkillCatalog)
    for (const [codename, dataType] of [
        ['Code', 'STRING'],
        ['CatalogVersion', 'NUMBER'],
        ['SkillsJson', 'STRING']
    ] as const) {
        if (object.fields.get(codename)?.dataType !== dataType) return commandUnavailable()
    }
    const row = await store.findByField(OBJECTS.pilotSkillCatalog, 'Code', 'starter', false)
    if (!row) return commandUnavailable()
    const parsed = pilotSkillCatalogSchema.safeParse(parseBoundedJson(requireField(row, 'SkillsJson'), MAX_CATALOG_BYTES))
    if (
        !parsed.success ||
        parsed.data.catalogVersion !== readFieldNumber(row, 'CatalogVersion') ||
        new Set(parsed.data.skills.map(({ skillCode }) => skillCode)).size !== parsed.data.skills.length
    ) {
        return commandUnavailable()
    }
    return parsed.data
}

const parseState = (value: unknown): PilotSkillsState => {
    const parsed = pilotSkillsStateSchema.safeParse(value)
    if (!parsed.success || new Set(parsed.data.skills.map(({ skillCode }) => skillCode)).size !== parsed.data.skills.length) {
        return commandUnavailable()
    }
    const operationIds = new Set<string>()
    let lastOperationRevision = 0
    for (const operation of parsed.data.operations) {
        if (
            operationIds.has(operation.operationId) ||
            operation.revision <= lastOperationRevision ||
            operation.revision > parsed.data.revision
        ) {
            return commandUnavailable()
        }
        operationIds.add(operation.operationId)
        lastOperationRevision = operation.revision
    }
    return parsed.data
}

const createInitialState = (policy: PilotSkillsPolicy, profileId: string, catalog: PilotSkillCatalog, nowMs: number): PilotSkillsState => {
    let candidate: unknown
    try {
        candidate = policy.createMmoommPilotSkillsState({ pilotId: profileId, catalog, nowMs })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(candidate) || candidate.ok !== true) return commandUnavailable()
    const state = parseState(candidate.value)
    if (state.pilotId !== profileId || state.catalogVersion !== catalog.catalogVersion || state.revision !== 0) return commandUnavailable()
    return state
}

const loadRuntime = async (input: {
    store: RuntimeDomainStore
    policy: PilotSkillsPolicy
    context: MmoommRuntimeCommandContext
    nowMs: number
}): Promise<{ profile: MmoommDomainRow; catalog: PilotSkillCatalog; stateRow: MmoommDomainRow | null; state: PilotSkillsState }> => {
    const actorId = input.context.actorId.toLowerCase()
    const profile = await ensureMmoommPlayerProfile(input)
    await input.store.lockAdvisory(`mmoomm-pilot-skills:${input.context.applicationId}:${input.context.workspaceId ?? 'global'}:${actorId}`)
    const catalog = await readCatalog(input.store)
    const stateObject = await input.store.resolveObject(OBJECTS.pilotSkillsState)
    for (const [codename, dataType] of [
        ['PlayerProfileId', 'REF'],
        ['OwnerUserId', 'STRING'],
        ['Revision', 'NUMBER'],
        ['StateJson', 'STRING'],
        ['UpdatedAtMs', 'NUMBER']
    ] as const) {
        if (stateObject.fields.get(codename)?.dataType !== dataType) return commandUnavailable()
    }
    const stateRow = await input.store.findByField(OBJECTS.pilotSkillsState, 'PlayerProfileId', profile.id, true)
    if (!stateRow) {
        return { profile, catalog, stateRow: null, state: createInitialState(input.policy, profile.id, catalog, input.nowMs) }
    }
    if (
        readFieldString(stateRow, 'PlayerProfileId').toLowerCase() !== profile.id.toLowerCase() ||
        readFieldString(stateRow, 'OwnerUserId').toLowerCase() !== actorId
    ) {
        return commandUnavailable()
    }
    const state = parseState(parseBoundedJson(requireField(stateRow, 'StateJson'), MAX_STATE_BYTES))
    if (
        state.pilotId.toLowerCase() !== profile.id.toLowerCase() ||
        state.catalogVersion !== catalog.catalogVersion ||
        state.revision !== readFieldNumber(stateRow, 'Revision') ||
        state.updatedAtMs !== readFieldNumber(stateRow, 'UpdatedAtMs')
    ) {
        return commandUnavailable()
    }
    return { profile, catalog, stateRow, state }
}

const localized = (value: unknown): z.infer<typeof localizedTextSchema> => {
    const parsed = localizedTextSchema.safeParse(value)
    if (!parsed.success) return commandUnavailable()
    return parsed.data
}

const buildSnapshot = (policy: PilotSkillsPolicy, runtime: Awaited<ReturnType<typeof loadRuntime>>, nowMs: number): PlainRecord => {
    let rawEffects: unknown
    try {
        rawEffects = policy.calculateMmoommPilotSkillEffects({ state: runtime.state, catalog: runtime.catalog })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(rawEffects) || rawEffects.ok !== true || !isPlainRecord(rawEffects.value)) return commandUnavailable()
    const effects = rawEffects.value
    if (
        effects.catalogVersion !== runtime.catalog.catalogVersion ||
        effects.stateRevision !== runtime.state.revision ||
        typeof effects.miningYieldBonusBps !== 'number' ||
        typeof effects.productionSpeedBonusBps !== 'number'
    ) {
        return commandUnavailable()
    }
    const levels = new Map(runtime.state.skills.map(({ skillCode, level }) => [skillCode, level]))
    const definitionByCode = new Map(runtime.catalog.skills.map((skill) => [skill.skillCode, skill]))
    const skills = runtime.catalog.skills.map((skill) => {
        const level = levels.get(skill.skillCode)
        if (level === undefined) return commandUnavailable()
        return {
            skillCode: skill.skillCode,
            name: localized(skill.name),
            description: localized(skill.description),
            level,
            maxLevel: 5,
            prerequisites: skill.prerequisites.map((prerequisite) => {
                const definition = definitionByCode.get(prerequisite.skillCode)
                const currentLevel = levels.get(prerequisite.skillCode)
                if (!definition || currentLevel === undefined) return commandUnavailable()
                return {
                    skillCode: prerequisite.skillCode,
                    name: localized(definition.name),
                    requiredLevel: prerequisite.level,
                    currentLevel,
                    met: currentLevel >= prerequisite.level
                }
            }),
            miningYieldBonusBpsPerLevel: skill.miningYieldBonusBpsPerLevel,
            productionSpeedBonusBpsPerLevel: skill.productionSpeedBonusBpsPerLevel
        }
    })
    const training = runtime.state.training
        ? {
              skillCode: runtime.state.training.skillCode,
              skillName: localized(definitionByCode.get(runtime.state.training.skillCode)?.name),
              targetLevel: runtime.state.training.targetLevel,
              startedAtMs: runtime.state.training.startedAtMs,
              completesAtMs: runtime.state.training.completesAtMs
          }
        : null
    const parsed = pilotSkillsSnapshotSchema.safeParse({
        catalogVersion: runtime.catalog.catalogVersion,
        revision: runtime.state.revision,
        serverNowMs: nowMs,
        skills,
        training,
        effects: {
            miningYieldBonusBps: effects.miningYieldBonusBps,
            productionSpeedBonusBps: effects.productionSpeedBonusBps
        }
    })
    if (!parsed.success) return commandUnavailable()
    return parsed.data as unknown as PlainRecord
}

const serializeState = (state: PilotSkillsState): string => {
    let serialized: string | undefined
    try {
        serialized = JSON.stringify(state)
    } catch {
        return commandUnavailable()
    }
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) return commandUnavailable()
    return serialized
}

const persistState = async (input: {
    store: RuntimeDomainStore
    stateRow: MmoommDomainRow | null
    profileId: string
    actorId: string
    state: PilotSkillsState
}): Promise<MmoommDomainRow> => {
    const values = {
        PlayerProfileId: input.profileId,
        OwnerUserId: input.actorId,
        Revision: input.state.revision,
        StateJson: serializeState(input.state),
        UpdatedAtMs: input.state.updatedAtMs
    }
    const row = input.stateRow
        ? await input.store.update({
              codename: OBJECTS.pilotSkillsState,
              rowId: input.stateRow.id,
              expectedVersion: input.stateRow.version,
              values
          })
        : await input.store.insert({ codename: OBJECTS.pilotSkillsState, values })
    if (
        !isUuidV7(row.id) ||
        readFieldString(row, 'PlayerProfileId').toLowerCase() !== input.profileId.toLowerCase() ||
        readFieldString(row, 'OwnerUserId').toLowerCase() !== input.actorId ||
        readFieldNumber(row, 'Revision') !== input.state.revision ||
        readFieldNumber(row, 'UpdatedAtMs') !== input.state.updatedAtMs ||
        readFieldString(row, 'StateJson') !== values.StateJson
    ) {
        return commandUnavailable()
    }
    return row
}

const failureForPolicy = (value: unknown): never => {
    const parsed = pilotSkillPolicyFailureCodeSchema.safeParse(isPlainRecord(value) ? value.code : undefined)
    throw new UpdateFailure(409, {
        error: 'The pilot-skills command conflicts with the current state',
        code: parsed.success ? parsed.data : 'INVALID_STATE'
    })
}

const executeMutation = async (input: {
    store: RuntimeDomainStore
    policy: PilotSkillsPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const runtime = await loadRuntime(input)
    const commandName = input.command.commandName as PilotSkillsCommandName
    const priorOperation = runtime.state.operations.find(({ operationId }) => operationId === input.command.operationId)
    const operation = {
        operationId: input.command.operationId,
        expectedRevision: priorOperation ? priorOperation.revision - 1 : runtime.state.revision,
        nowMs: input.nowMs,
        ...(commandName === 'mmoomm.pilot-skills.training.start'
            ? { type: 'start', skillCode: input.payload.skillCode }
            : { type: commandName.endsWith('.complete') ? 'complete' : 'cancel' })
    }
    let transition: unknown
    try {
        transition = input.policy.transitionMmoommPilotSkills({ state: runtime.state, catalog: runtime.catalog, operation })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(transition)) return commandUnavailable()
    if (transition.ok !== true) return failureForPolicy(transition)
    const state = parseState(transition.state)
    if (
        typeof transition.changed !== 'boolean' ||
        typeof transition.replayed !== 'boolean' ||
        !Array.isArray(transition.hostCommands) ||
        state.pilotId.toLowerCase() !== runtime.profile.id.toLowerCase() ||
        state.catalogVersion !== runtime.catalog.catalogVersion
    ) {
        return commandUnavailable()
    }
    if (transition.changed === true) {
        if (transition.replayed !== false || state.revision !== runtime.state.revision + 1 || transition.hostCommands.length !== 1) {
            return commandUnavailable()
        }
        const hostCommand = transition.hostCommands[0]
        if (
            !isPlainRecord(hostCommand) ||
            hostCommand.type !== 'compare_and_set_pilot_skills_state' ||
            hostCommand.expectedRevision !== runtime.state.revision ||
            !isPlainRecord(hostCommand.nextState) ||
            JSON.stringify(parseState(hostCommand.nextState)) !== JSON.stringify(state) ||
            state.operations.at(-1)?.operationId !== input.command.operationId ||
            state.operations.at(-1)?.revision !== state.revision
        ) {
            return commandUnavailable()
        }
        await persistState({
            store: input.store,
            stateRow: runtime.stateRow,
            profileId: runtime.profile.id,
            actorId: input.context.actorId.toLowerCase(),
            state
        })
    } else if (
        transition.replayed !== true ||
        transition.hostCommands.length !== 0 ||
        state.revision !== runtime.state.revision ||
        !state.operations.some(({ operationId }) => operationId === input.command.operationId)
    ) {
        return commandUnavailable()
    }
    const kind =
        commandName === 'mmoomm.pilot-skills.training.start'
            ? 'training-started'
            : commandName === 'mmoomm.pilot-skills.training.complete'
            ? 'training-completed'
            : 'training-cancelled'
    return {
        response: commandResponse(input.command.operationId, { kind, revision: state.revision, replayed: transition.replayed })
    }
}

/**
 * Execute an authenticated pilot-skills command inside the request transaction.
 * The actor and profile are resolved from server context; neither is accepted from the payload.
 */
export const executeMmoommPilotSkillsCommand = async (input: {
    executor: DbExecutor
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    if (
        !isPlainRecord(input.command) ||
        input.command.contractVersion !== 1 ||
        input.command.scope !== 'runtime' ||
        typeof input.command.commandName !== 'string' ||
        !input.command.commandName.startsWith('mmoomm.pilot-skills.')
    ) {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    const commandName = input.command.commandName as PilotSkillsCommandName
    if (
        !isUuidV7(input.command.operationId) ||
        !isUuidV7(input.context.applicationId) ||
        !isValidUuid(input.context.actorId) ||
        (input.context.workspaceId !== null && !isUuidV7(input.context.workspaceId)) ||
        (input.context.workspacesEnabled && !input.context.workspaceId) ||
        typeof input.context.runtimeScopeId !== 'string' ||
        input.context.runtimeScopeId.length < 1 ||
        input.context.runtimeScopeId.length > 256 ||
        !Number.isSafeInteger(input.nowMs) ||
        input.nowMs < 0
    ) {
        throw new UpdateFailure(403, { error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }
    if (!Object.prototype.hasOwnProperty.call(pilotSkillsPayloadSchemas, commandName)) {
        throw new UpdateFailure(400, { error: 'Runtime command is invalid', code: 'RUNTIME_COMMAND_INVALID' })
    }
    const schema = pilotSkillsPayloadSchemas[commandName]
    const parsedPayload = schema.safeParse(input.payload)
    if (!parsedPayload.success)
        throw new UpdateFailure(400, { error: 'Runtime command payload is invalid', code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' })
    const policy = requirePolicy(input.policy)
    try {
        const store = createMmoommDomainStore({
            executor: input.executor,
            schemaName: input.context.schemaName,
            workspaceId: input.context.workspaceId,
            workspacesEnabled: input.context.workspacesEnabled,
            actorId: input.context.actorId.toLowerCase()
        })
        if (commandName === 'mmoomm.pilot-skills.snapshot') {
            const runtime = await loadRuntime({
                store,
                policy,
                context: input.context,
                nowMs: input.nowMs
            })
            const snapshot = buildSnapshot(policy, runtime, input.nowMs)
            if (!runtime.stateRow) {
                await persistState({
                    store,
                    stateRow: null,
                    profileId: runtime.profile.id,
                    actorId: input.context.actorId.toLowerCase(),
                    state: runtime.state
                })
            }
            return { response: commandResponse(input.command.operationId, snapshot) }
        }
        return await executeMutation({
            store,
            policy,
            context: input.context,
            command: input.command,
            payload: parsedPayload.data as PlainRecord,
            nowMs: input.nowMs
        })
    } catch (error) {
        return mapStoreError(error)
    }
}
