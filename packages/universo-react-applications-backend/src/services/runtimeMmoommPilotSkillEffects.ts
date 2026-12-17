import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import { z } from 'zod'
import { MmoommDomainStoreError, type MmoommDomainRow, type createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { OBJECTS, isPlainRecord } from './runtimeMmoommCommandSupport'
import { containsAsciiControlCharacters } from '../utils/asciiControlCharacters'

const MAX_CATALOG_BYTES = 32 * 1024
const MAX_STATE_BYTES = 512 * 1024
const MAX_SKILLS = 64
const MAX_PREREQUISITES = 16
const MAX_OPERATIONS = 1_024
const MAX_SKILL_BONUS_BPS = 10_000
const SAFE_INTEGER = Number.MAX_SAFE_INTEGER
const UUID_V7_FRAGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu

const skillCodeSchema = z
    .string()
    .min(1)
    .max(48)
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
const timestampSchema = z.number().int().min(0).max(SAFE_INTEGER)
const levelSchema = z.number().int().min(0).max(5)
const positiveLevelSchema = z.number().int().min(1).max(5)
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
const skillDefinitionSchema = z
    .object({
        skillCode: skillCodeSchema,
        name: localizedTextSchema,
        description: localizedTextSchema,
        trainingMsByLevel: z.array(z.number().int().min(1).max(604_800_000)).length(5),
        prerequisites: z.array(z.object({ skillCode: skillCodeSchema, level: positiveLevelSchema }).strict()).max(MAX_PREREQUISITES),
        miningYieldBonusBpsPerLevel: z.number().int().min(0).max(2_000),
        productionSpeedBonusBpsPerLevel: z.number().int().min(0).max(2_000)
    })
    .strict()
const pilotSkillCatalogSchema = z
    .object({
        catalogVersion: z.number().int().min(1).max(2_147_483_647),
        skills: z.array(skillDefinitionSchema).min(1).max(MAX_SKILLS)
    })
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
const pilotSkillEffectsSchema = z
    .object({
        catalogVersion: z.number().int().min(1).max(2_147_483_647),
        stateRevision: timestampSchema,
        miningYieldBonusBps: z.number().int().min(0).max(MAX_SKILL_BONUS_BPS),
        productionSpeedBonusBps: z.number().int().min(0).max(MAX_SKILL_BONUS_BPS)
    })
    .strict()

type RuntimeDomainStore = ReturnType<typeof createMmoommDomainStore>
type SkillEffects = Readonly<{
    hasState: boolean
    miningYieldBonusBps: number
    productionSpeedBonusBps: number
}>
type SkillEffectPolicy = {
    calculateMmoommPilotSkillEffects?: unknown
}

const NO_SKILL_EFFECTS: SkillEffects = Object.freeze({ hasState: false, miningYieldBonusBps: 0, productionSpeedBonusBps: 0 })

const assertFields = (
    row: Awaited<ReturnType<RuntimeDomainStore['resolveObject']>>,
    fields: readonly (readonly [string, string])[],
    onInvalid: () => never
): void => {
    for (const [codename, dataType] of fields) {
        if (row.fields.get(codename)?.dataType !== dataType) onInvalid()
    }
}

const readStringField = (row: MmoommDomainRow, codename: string, onInvalid: () => never): string => {
    const value = row.fields[codename]
    if (typeof value !== 'string' || value.length === 0) return onInvalid()
    return value
}

const readIntegerField = (row: MmoommDomainRow, codename: string, onInvalid: () => never): number => {
    const raw = row.fields[codename]
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
    if (!Number.isSafeInteger(value) || value < 0) return onInvalid()
    return value
}

const parseBoundedJson = (value: unknown, maximumBytes: number, onInvalid: () => never): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maximumBytes) return onInvalid()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return onInvalid()
    }
}

const loadEffects = async (input: {
    store: RuntimeDomainStore
    applicationId: string
    actorId: string
    workspaceId: string | null
    policy: unknown
    onInvalid: () => never
}): Promise<SkillEffects> => {
    const { store, applicationId, actorId, workspaceId, onInvalid } = input
    const normalizedApplicationId = applicationId.toLowerCase()
    const normalizedActorId = actorId.toLowerCase()
    const normalizedWorkspaceId = workspaceId?.toLowerCase() ?? null
    if (
        !isUuidV7(normalizedApplicationId) ||
        !isValidUuid(normalizedActorId) ||
        (normalizedWorkspaceId !== null && !isUuidV7(normalizedWorkspaceId))
    ) {
        return onInvalid()
    }

    await store.lockAdvisory(`mmoomm-pilot-skills:${normalizedApplicationId}:${normalizedWorkspaceId ?? 'global'}:${normalizedActorId}`)

    let profileObject: Awaited<ReturnType<RuntimeDomainStore['resolveObject']>>
    try {
        profileObject = await store.resolveObject(OBJECTS.playerProfile)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'OBJECT_UNAVAILABLE') return NO_SKILL_EFFECTS
        throw error
    }
    assertFields(
        profileObject,
        [
            ['OwnerUserId', 'STRING'],
            ['Revision', 'NUMBER'],
            ['StateJson', 'STRING']
        ],
        onInvalid
    )
    const profile = await store.findByField(OBJECTS.playerProfile, 'OwnerUserId', normalizedActorId, false)
    if (!profile) return NO_SKILL_EFFECTS
    if (!isUuidV7(profile.id) || readStringField(profile, 'OwnerUserId', onInvalid).toLowerCase() !== normalizedActorId) {
        return onInvalid()
    }

    let stateObject: Awaited<ReturnType<RuntimeDomainStore['resolveObject']>>
    try {
        stateObject = await store.resolveObject(OBJECTS.pilotSkillsState)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'OBJECT_UNAVAILABLE') return NO_SKILL_EFFECTS
        throw error
    }
    assertFields(
        stateObject,
        [
            ['PlayerProfileId', 'REF'],
            ['OwnerUserId', 'STRING'],
            ['Revision', 'NUMBER'],
            ['StateJson', 'STRING'],
            ['UpdatedAtMs', 'NUMBER']
        ],
        onInvalid
    )
    const stateRow = await store.findByField(OBJECTS.pilotSkillsState, 'PlayerProfileId', profile.id, true)
    if (!stateRow) return NO_SKILL_EFFECTS
    if (
        readStringField(stateRow, 'PlayerProfileId', onInvalid).toLowerCase() !== profile.id.toLowerCase() ||
        readStringField(stateRow, 'OwnerUserId', onInvalid).toLowerCase() !== normalizedActorId
    ) {
        return onInvalid()
    }

    const catalogObject = await store.resolveObject(OBJECTS.pilotSkillCatalog)
    assertFields(
        catalogObject,
        [
            ['Code', 'STRING'],
            ['CatalogVersion', 'NUMBER'],
            ['SkillsJson', 'STRING']
        ],
        onInvalid
    )
    const catalogRow = await store.findByField(OBJECTS.pilotSkillCatalog, 'Code', 'starter', false)
    if (!catalogRow) return onInvalid()
    const parsedCatalog = pilotSkillCatalogSchema.safeParse(parseBoundedJson(catalogRow.fields.SkillsJson, MAX_CATALOG_BYTES, onInvalid))
    const catalogVersion = readIntegerField(catalogRow, 'CatalogVersion', onInvalid)
    if (
        !parsedCatalog.success ||
        parsedCatalog.data.catalogVersion !== catalogVersion ||
        new Set(parsedCatalog.data.skills.map(({ skillCode }) => skillCode)).size !== parsedCatalog.data.skills.length
    ) {
        return onInvalid()
    }

    const parsedState = pilotSkillsStateSchema.safeParse(parseBoundedJson(stateRow.fields.StateJson, MAX_STATE_BYTES, onInvalid))
    if (!parsedState.success) return onInvalid()
    const state = parsedState.data
    const rowRevision = readIntegerField(stateRow, 'Revision', onInvalid)
    const rowUpdatedAtMs = readIntegerField(stateRow, 'UpdatedAtMs', onInvalid)
    if (
        state.pilotId.toLowerCase() !== profile.id.toLowerCase() ||
        state.catalogVersion !== catalogVersion ||
        state.revision !== rowRevision ||
        state.updatedAtMs !== rowUpdatedAtMs ||
        new Set(state.skills.map(({ skillCode }) => skillCode)).size !== state.skills.length
    ) {
        return onInvalid()
    }

    const operationIds = new Set<string>()
    let lastOperationRevision = 0
    for (const operation of state.operations) {
        if (operationIds.has(operation.operationId) || operation.revision <= lastOperationRevision || operation.revision > state.revision) {
            return onInvalid()
        }
        operationIds.add(operation.operationId)
        lastOperationRevision = operation.revision
    }

    const calculate = (input.policy as SkillEffectPolicy | null)?.calculateMmoommPilotSkillEffects
    if (typeof calculate !== 'function') return onInvalid()
    let rawEffects: unknown
    try {
        rawEffects = calculate.call(input.policy, { state, catalog: parsedCatalog.data })
    } catch {
        return onInvalid()
    }
    if (!isPlainRecord(rawEffects) || rawEffects.ok !== true || !isPlainRecord(rawEffects.value)) return onInvalid()
    const effects = pilotSkillEffectsSchema.safeParse(rawEffects.value)
    if (!effects.success || effects.data.catalogVersion !== catalogVersion || effects.data.stateRevision !== state.revision) {
        return onInvalid()
    }

    return {
        hasState: true,
        miningYieldBonusBps: effects.data.miningYieldBonusBps,
        productionSpeedBonusBps: effects.data.productionSpeedBonusBps
    }
}

export const loadRuntimeMmoommPilotSkillEffects = async (input: {
    store: RuntimeDomainStore
    applicationId: string
    actorId: string
    workspaceId: string | null
    policy: unknown
    onInvalid: () => never
}): Promise<SkillEffects> => {
    try {
        return await loadEffects(input)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError) return input.onInvalid()
        throw error
    }
}
