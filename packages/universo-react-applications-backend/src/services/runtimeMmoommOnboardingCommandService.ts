import { isUuidV7 } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import {
    commandConflict,
    commandResponse,
    commandUnavailable,
    readFieldNumber,
    readFieldString,
    readOptionalNumber,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import { onboardingPayloadSchemas } from './runtimeMmoommOnboardingContract'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import { parseShipOperationsCargoJson, parseShipOperationsModels, parseShipOperationsState } from './runtimeMmoommShipOperationsData'

const PROFILE_OBJECT = 'MmoommPlayerProfile'
const CATALOG_OBJECT = 'MmoommOnboardingCatalog'
const SHIP_MODEL_OBJECT = 'MmoommShipModel'
const STARTER_CATALOG_CODE = 'starter'
const MAX_CATALOG_JSON_BYTES = 4_096
const MAX_PROFILE_JSON_BYTES = 256 * 1_024
const MAX_CHOICES = 64
const MAX_STEPS = 64

const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)
const localizedTextSchema = z.object({ en: z.string().trim().min(1).max(256), ru: z.string().trim().min(1).max(256) }).strict()
const avatarCatalogSchema = z
    .array(
        z
            .object({
                code: codeSchema,
                displayName: localizedTextSchema,
                description: localizedTextSchema,
                accentColor: z.string().regex(/^#[0-9a-f]{6}$/iu)
            })
            .strict()
    )
    .min(1)
    .max(MAX_CHOICES)
const shipCatalogSchema = z
    .array(
        z
            .object({
                modelCode: codeSchema,
                name: localizedTextSchema,
                description: localizedTextSchema
            })
            .strict()
    )
    .min(1)
    .max(MAX_CHOICES)
const trainingCatalogSchema = z
    .array(
        z
            .object({
                sequence: z.number().int().min(1).max(MAX_STEPS),
                code: codeSchema,
                title: localizedTextSchema,
                description: localizedTextSchema
            })
            .strict()
    )
    .max(MAX_STEPS)
const localizedChoiceSchema = z.object({ code: codeSchema, name: localizedTextSchema }).strict()
const receiptSchema = z
    .object({
        operationId: z.string().uuid().refine(isUuidV7),
        requestFingerprint: z.string().min(1).max(2_048),
        revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
    })
    .strict()

const onboardingStateSchema = z
    .object({
        ownerUserId: z.string().uuid(),
        revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        selection: z
            .object({ avatarCode: codeSchema.nullable(), shipModelCode: codeSchema.nullable(), worldCode: codeSchema.nullable() })
            .strict(),
        training: z
            .object({
                status: z.enum(['not_started', 'in_progress', 'skipped', 'completed']),
                currentStepId: codeSchema.nullable(),
                completedStepIds: z.array(codeSchema).max(MAX_STEPS)
            })
            .strict(),
        settingsConfigured: z.boolean(),
        settings: z
            .object({
                locale: z.enum(['en', 'ru']),
                theme: z.enum(['system', 'light', 'dark']),
                cameraSensitivity: z.number().int().min(25).max(200)
            })
            .strict(),
        operations: z.array(receiptSchema).max(256)
    })
    .strict()
    .superRefine((state, context) => {
        if (new Set(state.training.completedStepIds).size !== state.training.completedStepIds.length) {
            context.addIssue({ code: 'custom', path: ['training', 'completedStepIds'], message: 'Completed steps must be unique.' })
        }
        if (new Set(state.operations.map(({ operationId }) => operationId)).size !== state.operations.length) {
            context.addIssue({ code: 'custom', path: ['operations'], message: 'Operation IDs must be unique.' })
        }
        let previousRevision = 0
        for (const operation of state.operations) {
            if (operation.revision <= previousRevision || operation.revision > state.revision) {
                context.addIssue({ code: 'custom', path: ['operations'], message: 'Operation revisions must be ordered.' })
            }
            previousRevision = operation.revision
        }
    })

const transitionResultSchema = z
    .object({
        ok: z.boolean(),
        changed: z.boolean().optional(),
        state: z.unknown().optional(),
        reason: z.string().optional(),
        hostCommands: z.array(z.unknown()).optional()
    })
    .passthrough()
const hostCommandSchema = z
    .object({
        type: z.literal('compare_and_set_onboarding_state'),
        expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        nextState: z.unknown()
    })
    .strict()

type DomainStore = ReturnType<typeof createMmoommDomainStore>
type OnboardingState = z.infer<typeof onboardingStateSchema>
type LocalizedChoice = z.infer<typeof localizedChoiceSchema>
type TrainingStep = Readonly<{
    id: z.infer<typeof codeSchema>
    title: z.infer<typeof localizedTextSchema>
    description: z.infer<typeof localizedTextSchema>
}>

type OnboardingCatalog = Readonly<{
    policy: Readonly<{
        avatarCodes: readonly string[]
        shipModelCodes: readonly string[]
        worldCodes: readonly string[]
        trainingStepIds: readonly string[]
    }>
    avatars: readonly LocalizedChoice[]
    shipModels: readonly LocalizedChoice[]
    worlds: readonly LocalizedChoice[]
    worldIdsByCode: ReadonlyMap<string, string>
    shipSlotCodesByModelCode: ReadonlyMap<string, readonly string[]>
    trainingSteps: readonly TrainingStep[]
}>

type OnboardingPolicy = MmoommCommandPolicy & {
    createMmoommOnboardingState?: (input: { ownerUserId: string }) => unknown
    transitionMmoommOnboarding?: (input: { state: unknown; actorUserId: string; catalog: unknown; operation: unknown }) => unknown
    parseMmoommOnboardingState?: (input: unknown) => unknown
}

const invalidProfile = (): never => commandUnavailable()

const parseBoundedJson = (value: unknown, maxBytes: number): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maxBytes) return commandUnavailable()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
}

const parseTrainingSteps = (value: unknown): TrainingStep[] => {
    const parsed = trainingCatalogSchema.safeParse(parseBoundedJson(value, MAX_CATALOG_JSON_BYTES))
    if (!parsed.success) return commandUnavailable()
    const ordered = [...parsed.data].sort((left, right) => left.sequence - right.sequence)
    if (new Set(ordered.map(({ code }) => code)).size !== ordered.length || ordered.some((step, index) => step.sequence !== index + 1))
        return commandUnavailable()
    return ordered.map(({ code, title, description }) => ({ id: code, title, description }))
}

const requireSchema = async (store: DomainStore): Promise<void> => {
    const profile = await store.resolveObject(PROFILE_OBJECT)
    const catalog = await store.resolveObject(CATALOG_OBJECT)
    const shipModel = await store.resolveObject(SHIP_MODEL_OBJECT)
    const ship = await store.resolveObject('FlightShip')
    const shipOperations = await store.resolveObject('MmoommShipOperationsState')
    const world = await store.resolveObject('GameWorld')
    const expected: Array<{ fields: ReadonlyMap<string, { dataType: string }>; requirements: ReadonlyArray<readonly [string, string]> }> = [
        {
            fields: profile.fields,
            requirements: [
                ['OwnerUserId', 'STRING'],
                ['Revision', 'NUMBER'],
                ['StateJson', 'STRING']
            ]
        },
        {
            fields: catalog.fields,
            requirements: [
                ['Code', 'STRING'],
                ['AvatarCatalogJson', 'STRING'],
                ['ShipModelCatalogJson', 'STRING'],
                ['TrainingStepsJson', 'STRING']
            ]
        },
        {
            fields: shipModel.fields,
            requirements: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['CargoMassCapacityGrams', 'NUMBER'],
                ['CargoVolumeCapacityMilliliters', 'NUMBER'],
                ['PowerCapacity', 'NUMBER'],
                ['SlotsJson', 'STRING']
            ]
        },
        {
            fields: ship.fields,
            requirements: [
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['OwnerUserId', 'STRING'],
                ['WorldId', 'REF'],
                ['PositionX', 'NUMBER'],
                ['PositionY', 'NUMBER'],
                ['PositionZ', 'NUMBER'],
                ['ActiveTransferId', 'STRING'],
                ['ControllerFencingToken', 'NUMBER'],
                ['ControllerExpiresAtMs', 'NUMBER'],
                ['ShipModelCode', 'STRING']
            ]
        },
        {
            fields: shipOperations.fields,
            requirements: [
                ['ShipId', 'REF'],
                ['OwnerUserId', 'STRING'],
                ['ModelCode', 'STRING'],
                ['CargoJson', 'STRING'],
                ['FittingJson', 'STRING'],
                ['PresetsJson', 'STRING'],
                ['UpdatedAtMs', 'NUMBER']
            ]
        },
        {
            fields: world.fields,
            requirements: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING']
            ]
        }
    ]
    for (const object of expected) {
        for (const [field, dataType] of object.requirements) {
            if (object.fields.get(field)?.dataType !== dataType) return commandUnavailable()
        }
    }
}

const loadCatalog = async (store: DomainStore): Promise<OnboardingCatalog> => {
    const catalogRow = await store.findByField(CATALOG_OBJECT, 'Code', STARTER_CATALOG_CODE, false)
    if (!catalogRow || readFieldString(catalogRow, 'Code') !== STARTER_CATALOG_CODE) return commandUnavailable()
    const avatarCatalog = avatarCatalogSchema.safeParse(parseBoundedJson(catalogRow.fields.AvatarCatalogJson, MAX_CATALOG_JSON_BYTES))
    const shipCatalog = shipCatalogSchema.safeParse(parseBoundedJson(catalogRow.fields.ShipModelCatalogJson, MAX_CATALOG_JSON_BYTES))
    if (!avatarCatalog.success || !shipCatalog.success) return commandUnavailable()
    if (
        new Set(avatarCatalog.data.map(({ code }) => code)).size !== avatarCatalog.data.length ||
        new Set(shipCatalog.data.map(({ modelCode }) => modelCode)).size !== shipCatalog.data.length
    )
        return commandUnavailable()
    const avatars = avatarCatalog.data.map(({ code, displayName }) => ({ code, name: displayName }))
    const trainingSteps = parseTrainingSteps(catalogRow.fields.TrainingStepsJson)
    const [shipRows, worldRows] = await Promise.all([
        store.list({ codename: SHIP_MODEL_OBJECT, limit: MAX_CHOICES + 1, orderBy: 'Code' }),
        store.list({ codename: 'GameWorld', limit: MAX_CHOICES + 1, orderBy: 'Code' })
    ])
    if (shipRows.length === 0 || worldRows.length === 0) return commandUnavailable()
    const shipOperationsModels = parseShipOperationsModels(shipRows)
    if (!shipOperationsModels || shipOperationsModels.length !== shipRows.length) return commandUnavailable()
    const shipModels = shipRows.map((row) => ({
        code: readFieldString(row, 'Code'),
        name: { en: readFieldString(row, 'NameEn'), ru: readFieldString(row, 'NameRu') }
    }))
    const worlds = worldRows.map((row) => ({
        code: readFieldString(row, 'Code'),
        name: { en: readFieldString(row, 'NameEn'), ru: readFieldString(row, 'NameRu') }
    }))
    const shipCodes = new Set(shipModels.map(({ code }) => code))
    const worldCodes = new Set(worlds.map(({ code }) => code))
    const authoredShipCodes = new Set(shipCatalog.data.map(({ modelCode }) => modelCode))
    if (
        shipModels.length > MAX_CHOICES ||
        worldRows.length > MAX_CHOICES ||
        shipRows.some((row) => !isUuidV7(row.id)) ||
        worldRows.some((row) => !isUuidV7(row.id)) ||
        new Set(shipModels.map(({ code }) => code)).size !== shipModels.length ||
        new Set(worlds.map(({ code }) => code)).size !== worlds.length ||
        shipModels.some((choice) => !localizedChoiceSchema.safeParse(choice).success) ||
        worlds.some((choice) => !localizedChoiceSchema.safeParse(choice).success) ||
        shipCatalog.data.some(({ modelCode }) => !shipCodes.has(modelCode)) ||
        shipCodes.size !== authoredShipCodes.size
    ) {
        return commandUnavailable()
    }
    const selectedShips = shipModels
    if (!worldCodes.size) return commandUnavailable()
    return {
        policy: {
            avatarCodes: avatars.map(({ code }) => code),
            shipModelCodes: selectedShips.map(({ code }) => code),
            worldCodes: worlds.map(({ code }) => code),
            trainingStepIds: trainingSteps.map(({ id }) => id)
        },
        avatars,
        shipModels: selectedShips,
        worlds,
        worldIdsByCode: new Map(worldRows.map((row) => [readFieldString(row, 'Code'), row.id])),
        shipSlotCodesByModelCode: new Map(shipOperationsModels.map((model) => [model.modelCode, model.slots.map((slot) => slot.code)])),
        trainingSteps
    }
}

const parseProductState = (policy: OnboardingPolicy, value: unknown): OnboardingState => {
    if (typeof policy.parseMmoommOnboardingState !== 'function') return commandUnavailable()
    let candidate: unknown
    try {
        candidate = policy.parseMmoommOnboardingState(value)
    } catch {
        return commandUnavailable()
    }
    const safeParse = z
        .object({ success: z.literal(true), data: z.unknown() })
        .strict()
        .safeParse(candidate)
    if (!safeParse.success) return commandUnavailable()
    const parsed = onboardingStateSchema.safeParse(safeParse.data.data)
    return parsed.success ? parsed.data : commandUnavailable()
}

const parseProfile = (row: MmoommDomainRow, policy: OnboardingPolicy, actorId: string): OnboardingState => {
    if (readFieldString(row, 'OwnerUserId') !== actorId) return invalidProfile()
    const state = parseProductState(policy, parseBoundedJson(row.fields.StateJson, MAX_PROFILE_JSON_BYTES))
    if (state.ownerUserId !== actorId || state.revision !== readFieldNumber(row, 'Revision')) return invalidProfile()
    return state
}

const defaultState = (policy: OnboardingPolicy, actorId: string): OnboardingState => {
    if (typeof policy.createMmoommOnboardingState !== 'function') return commandUnavailable()
    let candidate: unknown
    try {
        candidate = policy.createMmoommOnboardingState({ ownerUserId: actorId })
    } catch {
        return commandUnavailable()
    }
    const state = parseProductState(policy, candidate)
    if (state.ownerUserId !== actorId || state.revision !== 0) return commandUnavailable()
    return state
}

const projectSnapshot = (state: OnboardingState, catalog: OnboardingCatalog, reconnectRequired = false): PlainRecord => ({
    kind: 'snapshot',
    revision: state.revision,
    reconnectRequired,
    selection: state.selection,
    choices: {
        avatars: catalog.avatars,
        shipModels: catalog.shipModels,
        worlds: catalog.worlds
    },
    training: {
        ...state.training,
        steps: catalog.trainingSteps
    },
    settingsConfigured: state.settingsConfigured,
    settings: state.settings
})

const assertProfileCatalogCompatibility = (state: OnboardingState, catalog: OnboardingCatalog): void => {
    const avatarCodes = new Set(catalog.avatars.map(({ code }) => code))
    const shipModelCodes = new Set(catalog.shipModels.map(({ code }) => code))
    const worldCodes = new Set(catalog.worlds.map(({ code }) => code))
    const trainingStepIds = new Set(catalog.trainingSteps.map(({ id }) => id))
    if (
        (state.selection.avatarCode !== null && !avatarCodes.has(state.selection.avatarCode)) ||
        (state.selection.shipModelCode !== null && !shipModelCodes.has(state.selection.shipModelCode)) ||
        (state.selection.worldCode !== null && !worldCodes.has(state.selection.worldCode)) ||
        state.training.completedStepIds.some((stepId) => !trainingStepIds.has(stepId)) ||
        (state.training.currentStepId !== null && !trainingStepIds.has(state.training.currentStepId))
    ) {
        return commandUnavailable()
    }
}

const applyStartSelectionToUnusedShip = async (params: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    state: OnboardingState
    catalog: OnboardingCatalog
    nowMs: number
}): Promise<boolean> => {
    const { store, context, state, catalog, nowMs } = params
    const selection = state.selection
    if (!selection.avatarCode || !selection.shipModelCode || !selection.worldCode) return commandUnavailable()
    const destinationWorldId = catalog.worldIdsByCode.get(selection.worldCode)
    if (!destinationWorldId) return commandUnavailable()
    // The onboarding selection is the first-run creation path too. Reuse the
    // shared starter-ship lock and insertion contract so a concurrent first
    // flight command cannot create a second ship for this actor.
    const ship = await ensureMmoommStarterShip(store, context)
    const activeTransferId = ship.fields.ActiveTransferId
    if (activeTransferId === undefined || (activeTransferId !== null && typeof activeTransferId !== 'string')) return commandUnavailable()
    if (typeof activeTransferId === 'string' && activeTransferId.length > 0) {
        throw new UpdateFailure(409, {
            error: 'Starting choices cannot change during a gate transfer',
            code: 'RUNTIME_ONBOARDING_START_LOCKED'
        })
    }
    const leaseExpiryRaw = ship.fields.ControllerExpiresAtMs
    if (leaseExpiryRaw === undefined) return commandUnavailable()
    const leaseExpiry = leaseExpiryRaw === null ? undefined : readOptionalNumber(leaseExpiryRaw)
    if (leaseExpiryRaw !== null && leaseExpiry === undefined) return commandUnavailable()
    if (leaseExpiry !== undefined && leaseExpiry > nowMs) {
        throw new UpdateFailure(409, {
            error: 'Starting choices cannot change while ship control is active',
            code: 'RUNTIME_ONBOARDING_START_LOCKED'
        })
    }
    const defaultWorld = await store.findByField('GameWorld', 'IsDefault', true, false)
    if (!defaultWorld) return commandUnavailable()
    const currentWorldId = readFieldString(ship, 'WorldId')
    const isUnstarted =
        currentWorldId === defaultWorld.id &&
        readFieldNumber(ship, 'PositionX') === 0 &&
        readFieldNumber(ship, 'PositionY') === 0 &&
        readFieldNumber(ship, 'PositionZ') === 0
    const currentShipModelCode = typeof ship.fields.ShipModelCode === 'string' ? ship.fields.ShipModelCode : ''
    const flightShipChanged = currentWorldId !== destinationWorldId || currentShipModelCode !== selection.shipModelCode
    if (!isUnstarted) {
        throw new UpdateFailure(409, { error: 'Starting choices are locked after flight begins', code: 'RUNTIME_ONBOARDING_START_LOCKED' })
    }
    const shipOperations = await store.findByField('MmoommShipOperationsState', 'ShipId', ship.id, false)
    let shipOperationsUpdateValues: Record<string, unknown> | null = null
    if (shipOperations) {
        const operationsOwnerId = readFieldString(shipOperations, 'OwnerUserId')
        const operationsShipId = readFieldString(shipOperations, 'ShipId')
        const operationsState = parseShipOperationsState(shipOperations)
        if (
            operationsOwnerId?.toLowerCase() !== context.actorId.toLowerCase() ||
            operationsShipId?.toLowerCase() !== ship.id.toLowerCase() ||
            !operationsState
        ) {
            return commandUnavailable()
        }
        const cargo = parseShipOperationsCargoJson(shipOperations.fields.CargoJson)
        if (!cargo) return commandUnavailable()
        if (
            Object.keys(cargo).length > 0 ||
            Object.values(operationsState.fitting).some((itemCode) => itemCode !== null) ||
            operationsState.presets.length > 0
        ) {
            throw new UpdateFailure(409, {
                error: 'Starting choices are locked after ship operations have been configured',
                code: 'RUNTIME_ONBOARDING_START_LOCKED'
            })
        }
        const slotCodes = catalog.shipSlotCodesByModelCode.get(selection.shipModelCode)
        if (!slotCodes?.length) return commandUnavailable()
        const currentSlotCodes = Object.keys(operationsState.fitting)
        const slotConfigurationMatches =
            currentSlotCodes.length === slotCodes.length &&
            slotCodes.every((slotCode) => Object.prototype.hasOwnProperty.call(operationsState.fitting, slotCode))
        if (readFieldString(shipOperations, 'ModelCode') !== selection.shipModelCode || !slotConfigurationMatches) {
            shipOperationsUpdateValues = {
                ModelCode: selection.shipModelCode,
                FittingJson: JSON.stringify(Object.fromEntries(slotCodes.map((slotCode) => [slotCode, null]))),
                UpdatedAtMs: nowMs
            }
        }
    }
    if (shipOperations && shipOperationsUpdateValues) {
        await store.update({
            codename: 'MmoommShipOperationsState',
            rowId: shipOperations.id,
            expectedVersion: shipOperations.version,
            values: shipOperationsUpdateValues
        })
    }
    if (flightShipChanged) {
        await store.update({
            codename: 'FlightShip',
            rowId: ship.id,
            expectedVersion: ship.version,
            values: { WorldId: destinationWorldId, ShipModelCode: selection.shipModelCode }
        })
    }
    return flightShipChanged || shipOperationsUpdateValues !== null
}

const saveProfile = async (params: {
    store: DomainStore
    row: MmoommDomainRow | null
    state: OnboardingState
    actorId: string
}): Promise<void> => {
    const serialized = JSON.stringify(params.state)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PROFILE_JSON_BYTES) return commandUnavailable()
    if (!params.row) {
        await params.store.insert({
            codename: PROFILE_OBJECT,
            values: { OwnerUserId: params.actorId, Revision: params.state.revision, StateJson: serialized }
        })
        return
    }
    await params.store.update({
        codename: PROFILE_OBJECT,
        rowId: params.row.id,
        expectedVersion: params.row.version,
        values: { Revision: params.state.revision, StateJson: serialized }
    })
}

const conflictForPolicy = (reason: string): never => {
    if (reason === 'forbidden') {
        throw new UpdateFailure(403, { error: 'Onboarding profile access is denied', code: 'RUNTIME_ONBOARDING_FORBIDDEN' })
    }
    if (reason === 'invalid_state' || reason === 'invalid_catalog') return commandUnavailable()
    if (reason === 'ledger_full') {
        throw new UpdateFailure(409, { error: 'Onboarding history is full', code: 'RUNTIME_ONBOARDING_HISTORY_FULL' })
    }
    return commandConflict()
}

export const executeMmoommOnboardingCommand = async (input: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const policy = input.policy as OnboardingPolicy
    const parsed = onboardingPayloadSchemas[input.command.commandName as keyof typeof onboardingPayloadSchemas].safeParse(input.payload)
    if (!parsed.success) return commandUnavailable()
    await requireSchema(input.store)
    const catalog = await loadCatalog(input.store)
    const lockKey = `mmoomm-onboarding:${input.context.applicationId}:${input.context.workspaceId ?? 'global'}:${input.context.actorId}`
    await input.store.lockAdvisory(lockKey)
    const row = await input.store.findByField(PROFILE_OBJECT, 'OwnerUserId', input.context.actorId, true)
    const current = row ? parseProfile(row, policy, input.context.actorId) : defaultState(policy, input.context.actorId)
    assertProfileCatalogCompatibility(current, catalog)

    if (input.command.commandName === 'mmoomm.onboarding.snapshot') {
        return { response: commandResponse(input.command.operationId, projectSnapshot(current, catalog)) }
    }

    if (typeof policy.transitionMmoommOnboarding !== 'function') return commandUnavailable()
    const operation = {
        operationId: input.command.operationId,
        expectedRevision: parsed.data.expectedRevision,
        ...parsed.data.change
    }
    const expectedRequestFingerprint = JSON.stringify({
        actorUserId: input.context.actorId,
        expectedRevision: parsed.data.expectedRevision,
        operationId: operation.operationId,
        ...parsed.data.change
    })
    let transitionValue: unknown
    try {
        transitionValue = policy.transitionMmoommOnboarding({
            state: current,
            actorUserId: input.context.actorId,
            catalog: catalog.policy,
            operation
        })
    } catch {
        return commandUnavailable()
    }
    const transition = transitionResultSchema.safeParse(transitionValue)
    if (!transition.success || transition.data.state === undefined) {
        if (transition.success && transition.data.ok === false) return conflictForPolicy(transition.data.reason ?? 'conflict')
        return commandUnavailable()
    }
    const next = parseProductState(policy, transition.data.state)
    assertProfileCatalogCompatibility(next, catalog)
    const receipt = next.operations.find(({ operationId }) => operationId === input.command.operationId)
    const hostCommands = z.array(hostCommandSchema).max(1).safeParse(transition.data.hostCommands)
    if (
        next.ownerUserId !== input.context.actorId ||
        !hostCommands.success ||
        (transition.data.changed === true &&
            (next.revision !== current.revision + 1 ||
                next.operations.at(-1)?.operationId !== input.command.operationId ||
                receipt?.requestFingerprint !== expectedRequestFingerprint ||
                hostCommands.data.length !== 1 ||
                hostCommands.data[0]?.expectedRevision !== current.revision ||
                JSON.stringify(parseProductState(policy, hostCommands.data[0]?.nextState)) !== JSON.stringify(next))) ||
        (transition.data.changed === false &&
            (next.revision !== current.revision ||
                hostCommands.data.length !== 0 ||
                receipt?.requestFingerprint !== expectedRequestFingerprint)) ||
        typeof transition.data.changed !== 'boolean'
    ) {
        return commandUnavailable()
    }
    let reconnectRequired = false
    if (parsed.data.change.type === 'select-start') {
        reconnectRequired =
            transition.data.changed === false
                ? true
                : await applyStartSelectionToUnusedShip({
                      store: input.store,
                      context: input.context,
                      state: next,
                      catalog,
                      nowMs: input.nowMs
                  })
    }
    if (transition.data.changed) await saveProfile({ store: input.store, row, state: next, actorId: input.context.actorId })
    return { response: commandResponse(input.command.operationId, projectSnapshot(next, catalog, reconnectRequired)) }
}
