import { isValidUuid, isUuidV7 } from '@universo-react/utils'
import { uuidV7Schema } from '@universo-react/types'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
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
import { loadRuntimeMmoommPilotSkillEffects } from './runtimeMmoommPilotSkillEffects'
import { z } from 'zod'

const MAX_IDENTIFIER_LENGTH = 128
const MAX_PRODUCTION_STATE_JSON_BYTES = 8 * 1024 * 1024
// Keep aligned with the product server-policy MAX_PRODUCTION_BATCHES limit.
const MAX_PRODUCTION_BATCHES = 1_000_000
const MAX_PRODUCTION_RECIPES = 256
const MAX_PRODUCTION_INVENTORY_ENTRIES = 4096
const MAX_PRODUCTION_JOBS = 2048
const MAX_PRODUCTION_OPERATIONS = 1024
const MAX_PRODUCTION_STEPS = 128
const MAX_PRODUCTION_OPERATION_FINGERPRINT_BYTES = 65_536

type ProductionJobStatus = 'reserved' | 'running' | 'recovering' | 'completed' | 'cancelled'
type ProductionCommandName = Extract<MmoommRuntimeCommandName, `mmoomm.production.${string}`>

const productionIdentifierSchema = z
    .string()
    .max(MAX_IDENTIFIER_LENGTH)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u)
const productionPlanSchema = z
    .object({
        steps: z
            .array(
                z
                    .object({
                        stepId: productionIdentifierSchema,
                        recipeId: productionIdentifierSchema,
                        batches: z.number().int().min(1).max(MAX_PRODUCTION_BATCHES),
                        dependsOnStepIds: z.array(productionIdentifierSchema).max(MAX_PRODUCTION_STEPS)
                    })
                    .strict()
            )
            .min(1)
            .max(MAX_PRODUCTION_STEPS)
    })
    .strict()
const productionCatalogQuantitySchema = z
    .object({
        itemId: productionIdentifierSchema,
        unitId: productionIdentifierSchema,
        quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
    })
    .strict()
const productionCatalogRecipeSchema = z
    .object({
        recipeId: productionIdentifierSchema,
        durationMsPerBatch: z
            .number()
            .int()
            .min(1)
            .max(7 * 24 * 60 * 60 * 1000),
        inputs: z.array(productionCatalogQuantitySchema).max(64),
        outputs: z.array(productionCatalogQuantitySchema).min(1).max(64)
    })
    .strict()
const productionCommandSchema = z
    .object({
        productionStateId: uuidV7Schema,
        facilityId: uuidV7Schema,
        worldId: uuidV7Schema,
        expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        jobId: uuidV7Schema
    })
    .strict()
const productionSpeedBonusSchema = z.number().int().min(0).max(10_000)

export const productionPayloadSchemas = {
    'mmoomm.production.initialize': z.object({}).strict(),
    'mmoomm.production.reserve': productionCommandSchema.extend({ plan: productionPlanSchema }).strict(),
    'mmoomm.production.start': productionCommandSchema,
    'mmoomm.production.complete': productionCommandSchema,
    'mmoomm.production.cancel': productionCommandSchema,
    'mmoomm.production.recover': productionCommandSchema
} satisfies Record<ProductionCommandName, z.ZodType<PlainRecord>>

const assertProductionDomainSchema = async (store: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    const world = await store.resolveObject(OBJECTS.world)
    const facility = await store.resolveObject(OBJECTS.productionFacility)
    const catalog = await store.resolveObject(OBJECTS.productionCatalog)
    const productionState = await store.resolveObject(OBJECTS.productionState)
    const expected: Array<{
        object: Awaited<ReturnType<typeof store.resolveObject>>
        field: string
        dataType: string
    }> = [
        { object: world, field: 'Code', dataType: 'STRING' },
        { object: facility, field: 'OwnerUserId', dataType: 'STRING' },
        { object: facility, field: 'WorldId', dataType: 'REF' },
        { object: catalog, field: 'Code', dataType: 'STRING' },
        { object: catalog, field: 'RecipeCatalogJson', dataType: 'STRING' },
        { object: catalog, field: 'StarterInventoryJson', dataType: 'STRING' },
        { object: productionState, field: 'OwnerUserId', dataType: 'STRING' },
        { object: productionState, field: 'FacilityId', dataType: 'REF' },
        { object: productionState, field: 'WorldId', dataType: 'REF' },
        { object: productionState, field: 'Revision', dataType: 'NUMBER' },
        { object: productionState, field: 'StateJson', dataType: 'STRING' }
    ]
    for (const item of expected) {
        if (item.object.fields.get(item.field)?.dataType !== item.dataType) commandUnavailable()
    }
}

const parseStoredProductionState = (value: unknown): PlainRecord => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_PRODUCTION_STATE_JSON_BYTES) return commandUnavailable()

    let parsed: unknown
    try {
        parsed = JSON.parse(value)
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(parsed)) return commandUnavailable()

    const expectedKeys = ['ownerUserId', 'facilityId', 'worldId', 'revision', 'recipes', 'inventory', 'jobs', 'operations']
    const keys = Object.keys(parsed)
    if (
        keys.length !== expectedKeys.length ||
        keys.some((key) => !expectedKeys.includes(key)) ||
        typeof parsed.ownerUserId !== 'string' ||
        !isValidUuid(parsed.ownerUserId) ||
        !isUuidV7(parsed.facilityId) ||
        !isUuidV7(parsed.worldId) ||
        !Number.isSafeInteger(parsed.revision) ||
        (parsed.revision as number) < 0 ||
        !Array.isArray(parsed.recipes) ||
        parsed.recipes.length > MAX_PRODUCTION_RECIPES ||
        !Array.isArray(parsed.inventory) ||
        parsed.inventory.length > MAX_PRODUCTION_INVENTORY_ENTRIES ||
        !Array.isArray(parsed.jobs) ||
        parsed.jobs.length > MAX_PRODUCTION_JOBS ||
        !Array.isArray(parsed.operations) ||
        parsed.operations.length > MAX_PRODUCTION_OPERATIONS
    ) {
        return commandUnavailable()
    }
    return parsed
}

const productionPolicyFailure = (value: unknown): never => {
    const code =
        isPlainRecord(value) && typeof value.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(value.code) ? value.code : 'REJECTED'
    throw new UpdateFailure(409, {
        error: 'The production command conflicts with the current production state',
        code: `RUNTIME_PRODUCTION_${code}`
    })
}

const parseProductionCatalogJson = <T>(value: unknown, schema: z.ZodType<T>): T => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 256 * 1024) return commandUnavailable()
    let decoded: unknown
    try {
        decoded = JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
    const parsed = schema.safeParse(decoded)
    if (!parsed.success) return commandUnavailable()
    return parsed.data
}

const validateProductionCatalog = (
    recipes: Array<z.infer<typeof productionCatalogRecipeSchema>>,
    inventory: Array<z.infer<typeof productionCatalogQuantitySchema>>
): void => {
    const recipeIds = new Set<string>()
    const unitByItem = new Map<string, string>()
    const assertUniqueLines = (lines: readonly z.infer<typeof productionCatalogQuantitySchema>[]): void => {
        const keys = new Set<string>()
        for (const line of lines) {
            const key = JSON.stringify([line.itemId, line.unitId])
            if (keys.has(key)) commandUnavailable()
            keys.add(key)
            const previousUnit = unitByItem.get(line.itemId)
            if (previousUnit !== undefined && previousUnit !== line.unitId) commandUnavailable()
            unitByItem.set(line.itemId, line.unitId)
        }
    }

    for (const recipe of recipes) {
        if (recipeIds.has(recipe.recipeId)) commandUnavailable()
        recipeIds.add(recipe.recipeId)
        assertUniqueLines(recipe.inputs)
        assertUniqueLines(recipe.outputs)
    }
    assertUniqueLines(inventory)
}

const readPriorReservePilotSkillEffects = (
    state: unknown,
    operationId: string
): { found: boolean; pilotSkillEffects?: { productionSpeedBonusBps: number } } => {
    if (!isPlainRecord(state) || !Array.isArray(state.operations) || state.operations.length > MAX_PRODUCTION_OPERATIONS) {
        return commandUnavailable()
    }
    const matches = state.operations.filter((operation) => isPlainRecord(operation) && operation.operationId === operationId)
    if (matches.length > 1) return commandUnavailable()
    const priorOperation = matches[0]
    if (!priorOperation) return { found: false }
    if (
        !isPlainRecord(priorOperation) ||
        typeof priorOperation.requestFingerprint !== 'string' ||
        Buffer.byteLength(priorOperation.requestFingerprint, 'utf8') > MAX_PRODUCTION_OPERATION_FINGERPRINT_BYTES
    ) {
        return commandUnavailable()
    }

    let fingerprint: unknown
    try {
        fingerprint = JSON.parse(priorOperation.requestFingerprint) as unknown
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(fingerprint) || fingerprint.operationId !== operationId) return commandUnavailable()
    if (fingerprint.type !== 'reserve' || !Object.prototype.hasOwnProperty.call(fingerprint, 'productionSpeedBonusBps')) {
        return { found: true }
    }
    const parsedBonus = productionSpeedBonusSchema.safeParse(fingerprint.productionSpeedBonusBps)
    if (!parsedBonus.success) return commandUnavailable()
    return { found: true, pilotSkillEffects: { productionSpeedBonusBps: parsedBonus.data } }
}

const executeProductionInitialization = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
}): Promise<MmoommRuntimeCommandExecution> => {
    const { store, policy, context, command } = params
    if (
        !isUuidV7(context.applicationId) ||
        !isValidUuid(context.actorId) ||
        (context.workspaceId !== null && !isUuidV7(context.workspaceId)) ||
        (context.workspacesEnabled && !context.workspaceId)
    ) {
        throw new UpdateFailure(403, { error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }

    await store.lockAdvisory(`mmoomm-production-bootstrap:${context.applicationId}:${context.workspaceId ?? 'global'}:${context.actorId}`)

    const world = await store.findByField(OBJECTS.world, 'IsDefault', true)
    if (!world || !isUuidV7(world.id)) return commandUnavailable()

    let facility = await store.findByField(OBJECTS.productionFacility, 'OwnerUserId', context.actorId)
    if (facility && readFieldString(facility, 'WorldId') !== world.id) return commandUnavailable()
    if (!facility) {
        facility = await store.insert({
            codename: OBJECTS.productionFacility,
            values: {
                Code: `USER-${context.actorId}`,
                NameEn: 'Rookie Factory',
                NameRu: 'Стартовая фабрика',
                OwnerUserId: context.actorId,
                WorldId: world.id
            }
        })
    }

    let productionState = await store.findByField(OBJECTS.productionState, 'FacilityId', facility.id)
    if (productionState) {
        if (
            readFieldString(productionState, 'OwnerUserId') !== context.actorId ||
            readFieldString(productionState, 'WorldId') !== world.id ||
            readFieldNumber(productionState, 'Revision') < 0
        ) {
            return commandUnavailable()
        }
        parseStoredProductionState(requireField(productionState, 'StateJson'))
        return {
            response: commandResponse(command.operationId, {
                facilityId: facility.id,
                productionStateId: productionState.id,
                worldId: world.id,
                revision: readFieldNumber(productionState, 'Revision'),
                created: false
            })
        }
    }

    const catalog = await store.findByField(OBJECTS.productionCatalog, 'Code', 'starter', false)
    if (!catalog) return commandUnavailable()

    const recipes = parseProductionCatalogJson(
        requireField(catalog, 'RecipeCatalogJson'),
        z.array(productionCatalogRecipeSchema).min(1).max(MAX_PRODUCTION_RECIPES)
    ).map((recipe) => ({
        ...recipe,
        ownerUserId: context.actorId,
        facilityId: facility.id,
        worldId: world.id
    }))
    const inventory = parseProductionCatalogJson(
        requireField(catalog, 'StarterInventoryJson'),
        z.array(productionCatalogQuantitySchema).max(MAX_PRODUCTION_INVENTORY_ENTRIES)
    )
    validateProductionCatalog(recipes, inventory)

    if (typeof policy.createMmoommProductionState !== 'function' || typeof policy.transitionMmoommProductionJob !== 'function') {
        return commandUnavailable()
    }
    let stateJson: string
    try {
        const initialState = policy.createMmoommProductionState({
            ownerUserId: context.actorId,
            facilityId: facility.id,
            worldId: world.id,
            revision: 0,
            recipes,
            inventory,
            jobs: [],
            operations: []
        })
        stateJson = JSON.stringify(initialState)
    } catch {
        return commandUnavailable()
    }
    if (typeof stateJson !== 'string' || Buffer.byteLength(stateJson, 'utf8') > MAX_PRODUCTION_STATE_JSON_BYTES) {
        return commandUnavailable()
    }
    parseStoredProductionState(stateJson)

    productionState = await store.insert({
        codename: OBJECTS.productionState,
        values: {
            OwnerUserId: context.actorId,
            FacilityId: facility.id,
            WorldId: world.id,
            Revision: 0,
            StateJson: stateJson
        }
    })

    return {
        response: commandResponse(command.operationId, {
            facilityId: facility.id,
            productionStateId: productionState.id,
            worldId: world.id,
            revision: 0,
            created: true
        })
    }
}

const executeProductionCommand = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const { store, policy, context, command, nowMs } = params
    const payloadSchema = productionPayloadSchemas[command.commandName as ProductionCommandName]
    const parsedPayload = payloadSchema.safeParse(params.payload)
    if (!parsedPayload.success) {
        throw new UpdateFailure(400, { error: 'Runtime command payload is invalid', code: 'RUNTIME_COMMAND_PAYLOAD_INVALID' })
    }
    const payload = parsedPayload.data as PlainRecord
    const productionStateId = payload.productionStateId as string
    const facilityId = payload.facilityId as string
    const worldId = payload.worldId as string
    const jobId = payload.jobId as string
    const expectedRevision = payload.expectedRevision as number

    if (
        !isUuidV7(context.applicationId) ||
        !isValidUuid(context.actorId) ||
        (context.workspaceId !== null && !isUuidV7(context.workspaceId)) ||
        (context.workspacesEnabled && !context.workspaceId)
    ) {
        throw new UpdateFailure(403, { error: 'Runtime command scope is unavailable', code: 'RUNTIME_COMMAND_SCOPE_DENIED' })
    }

    const world = await store.findById(OBJECTS.world, worldId, false)
    const facility = await store.findById(OBJECTS.productionFacility, facilityId)
    const stateRow = await store.findById(OBJECTS.productionState, productionStateId)
    const facilityOwnerId = readFieldString(facility, 'OwnerUserId')
    const facilityWorldId = readFieldString(facility, 'WorldId')
    const stateOwnerId = readFieldString(stateRow, 'OwnerUserId')
    const stateFacilityId = readFieldString(stateRow, 'FacilityId')
    const stateWorldId = readFieldString(stateRow, 'WorldId')
    if (
        world.id !== worldId ||
        facility.id !== facilityId ||
        stateRow.id !== productionStateId ||
        facilityOwnerId !== context.actorId ||
        stateOwnerId !== context.actorId ||
        facilityWorldId !== worldId ||
        stateFacilityId !== facilityId ||
        stateWorldId !== worldId
    ) {
        throw new UpdateFailure(404, { error: 'Production state was not found', code: 'RUNTIME_PRODUCTION_NOT_FOUND' })
    }

    const currentRevision = readFieldNumber(stateRow, 'Revision')
    if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) return commandUnavailable()
    const persistedState = parseStoredProductionState(requireField(stateRow, 'StateJson'))
    if (
        persistedState.ownerUserId !== context.actorId ||
        persistedState.facilityId !== facilityId ||
        persistedState.worldId !== worldId ||
        persistedState.revision !== currentRevision
    ) {
        return commandUnavailable()
    }

    const createProductionState = policy.createMmoommProductionState
    const transitionProductionJob = policy.transitionMmoommProductionJob
    if (typeof createProductionState !== 'function' || typeof transitionProductionJob !== 'function') return commandUnavailable()
    let state: unknown
    try {
        state = createProductionState(persistedState)
    } catch {
        return commandUnavailable()
    }

    let pilotSkillEffects: { productionSpeedBonusBps: number } | undefined
    if (command.commandName === 'mmoomm.production.reserve') {
        const prior = readPriorReservePilotSkillEffects(state, command.operationId)
        if (prior.found) {
            pilotSkillEffects = prior.pilotSkillEffects
        } else {
            const effects = await loadRuntimeMmoommPilotSkillEffects({
                store,
                applicationId: context.applicationId,
                actorId: context.actorId,
                workspaceId: context.workspaceId,
                policy,
                onInvalid: commandUnavailable
            })
            if (effects.hasState) pilotSkillEffects = { productionSpeedBonusBps: effects.productionSpeedBonusBps }
        }
    }

    let result: unknown
    try {
        result = transitionProductionJob(
            state,
            {
                type: command.commandName.slice('mmoomm.production.'.length),
                operationId: command.operationId,
                actorUserId: context.actorId,
                facilityId,
                worldId,
                expectedRevision,
                nowMs,
                jobId,
                ...(command.commandName === 'mmoomm.production.reserve' ? { plan: payload.plan } : {})
            },
            pilotSkillEffects
        )
    } catch {
        return commandUnavailable()
    }

    if (!isPlainRecord(result)) return commandUnavailable()
    if (result.ok !== true) return productionPolicyFailure(result)
    if (
        !isPlainRecord(result.state) ||
        !isPlainRecord(result.job) ||
        result.job.jobId !== jobId ||
        result.job.ownerUserId !== context.actorId ||
        result.job.facilityId !== facilityId ||
        result.job.worldId !== worldId ||
        !['reserved', 'running', 'recovering', 'completed', 'cancelled'].includes(String(result.job.status)) ||
        !Number.isSafeInteger(result.state.revision) ||
        result.state.ownerUserId !== context.actorId ||
        result.state.facilityId !== facilityId ||
        result.state.worldId !== worldId ||
        typeof result.changed !== 'boolean' ||
        typeof result.replayed !== 'boolean' ||
        !Array.isArray(result.hostCommands)
    ) {
        return commandUnavailable()
    }

    const responseResult = {
        productionStateId,
        facilityId,
        worldId,
        jobId,
        status: result.job.status as ProductionJobStatus,
        revision: result.state.revision as number,
        changed: result.changed,
        replayed: result.replayed
    }
    if (!result.changed) {
        if (result.replayed !== true || result.state.revision !== currentRevision || result.hostCommands.length !== 0) {
            return commandUnavailable()
        }
        return { response: commandResponse(command.operationId, responseResult) }
    }

    if (result.replayed || result.hostCommands.length !== 1 || currentRevision === Number.MAX_SAFE_INTEGER) return commandUnavailable()
    const hostCommand = result.hostCommands[0]
    if (
        !isPlainRecord(hostCommand) ||
        hostCommand.type !== 'compare_and_set_production_state' ||
        hostCommand.expectedRevision !== currentRevision ||
        hostCommand.nextState !== result.state ||
        result.state.revision !== currentRevision + 1
    ) {
        return commandUnavailable()
    }

    let nextStateJson: string
    try {
        nextStateJson = JSON.stringify(result.state)
    } catch {
        return commandUnavailable()
    }
    const nextState = parseStoredProductionState(nextStateJson)
    if (
        nextState.ownerUserId !== context.actorId ||
        nextState.facilityId !== facilityId ||
        nextState.worldId !== worldId ||
        nextState.revision !== currentRevision + 1
    ) {
        return commandUnavailable()
    }

    const updatedState = await store.update({
        codename: OBJECTS.productionState,
        rowId: stateRow.id,
        expectedVersion: stateRow.version,
        values: { Revision: nextState.revision, StateJson: nextStateJson }
    })
    if (readFieldNumber(updatedState, 'Revision') !== nextState.revision) return commandUnavailable()

    return {
        response: commandResponse(command.operationId, responseResult),
        outboxEvent: {
            operationId: command.operationId,
            applicationId: context.applicationId,
            workspaceId: context.workspaceId,
            aggregateType: 'production_state',
            aggregateId: productionStateId,
            eventType: 'mmoomm.production.job.updated',
            payload: {
                productionStateId,
                facilityId,
                worldId,
                jobId,
                status: result.job.status as ProductionJobStatus,
                revision: nextState.revision,
                runtimeScopeId: context.runtimeScopeId
            }
        }
    }
}

export const executeMmoommProductionCommand = async (params: {
    store: ReturnType<typeof createMmoommDomainStore>
    policy: MmoommCommandPolicy
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    await assertProductionDomainSchema(params.store)
    if (params.command.commandName === 'mmoomm.production.initialize') {
        return executeProductionInitialization(params)
    }
    return executeProductionCommand(params)
}
