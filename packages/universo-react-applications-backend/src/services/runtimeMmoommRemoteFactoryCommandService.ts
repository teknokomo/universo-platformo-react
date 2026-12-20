import { generateUuidV7, isValidUuid, isUuidV7 } from '@universo-react/utils'
import { uuidV7Schema } from '@universo-react/types'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import {
    applyRemoteFactoryInventoryCommand,
    readRemoteFactoryItemCatalog,
    readRemoteFactoryOwnerInventory
} from './runtimeMmoommRemoteFactoryInventory'
import { remoteFactoryPayloadSchemas, type RemoteFactoryOperationPayload } from './runtimeMmoommRemoteFactoryContract'
import {
    commandConflict,
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    OBJECTS,
    readFieldNumber,
    readFieldString,
    requireField,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import { z } from 'zod'
import type { DbExecutor } from '@universo-react/utils'
import { lockRuntimeMmoommInventory } from './runtimeMmoommInventoryLedger'

const MAX_REMOTE_FACTORY_STATE_JSON_BYTES = 8 * 1024 * 1024
const MAX_FACTORY_SITES = 100
const MAX_ACTOR_FACTORIES = 100
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER
const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u)
const supplySchema = z
    .object({
        resources: z.record(codeSchema, z.number().int().min(0).max(1_000_000_000)).optional(),
        powerUnits: z.number().int().min(0).max(1_000_000_000).optional(),
        fuelUnits: z.number().int().min(0).max(1_000_000_000).optional()
    })
    .strict()
const parsedRemoteFactoryStateSchema = z.object({ success: z.literal(true), data: z.unknown() }).strict()
const userIdSchema = z.string().uuid()
const hostCommandSchema = z.discriminatedUnion('type', [
    z
        .object({
            type: z.literal('compare_and_set_remote_factory_state'),
            expectedRevision: z.number().int().min(0).max(MAX_SAFE_INTEGER),
            nextState: z.unknown()
        })
        .strict(),
    z
        .object({
            type: z.literal('credit_owner_factory_output'),
            operationId: uuidV7Schema,
            factoryId: uuidV7Schema,
            ownerUserId: userIdSchema,
            resourceId: codeSchema,
            units: z.number().int().min(1).max(1_000_000_000)
        })
        .strict(),
    z
        .object({
            type: z.literal('debit_owner_factory_supplies'),
            operationId: uuidV7Schema,
            factoryId: uuidV7Schema,
            ownerUserId: userIdSchema,
            resources: z.record(codeSchema, z.number().int().min(1).max(1_000_000_000)),
            powerUnits: z.number().int().min(0).max(1_000_000_000),
            fuelUnits: z.number().int().min(0).max(1_000_000_000)
        })
        .strict()
])

type DomainStore = ReturnType<typeof createMmoommDomainStore>
type FactorySite = Readonly<{
    id: string
    code: string
    name: Readonly<{ en: string; ru: string }>
    worldId: string
    worldCode: string
    worldName: Readonly<{ en: string; ru: string }>
    config: PlainRecord
    starterSupply: z.infer<typeof supplySchema>
}>
type FactoryState = PlainRecord & {
    factoryId: string
    ownerUserId: string
    revision: number
    status: 'configured' | 'running' | 'paused' | 'exhausted' | 'full'
    location: { worldCode: string; planetCode: string; mode: 'orbital' }
    config: PlainRecord
}
type RemoteFactoryRecipeProjection = Readonly<{
    inputs: readonly Readonly<{ resourceId: string; units: number }>[]
    outputResourceId: string
    outputUnitsPerCycle: number
    productionCyclesPerHour: number
}>

const serializeState = (state: unknown): string => {
    const value = JSON.stringify(state)
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_REMOTE_FACTORY_STATE_JSON_BYTES) {
        return commandUnavailable()
    }
    return value
}

const mapStoreError = (error: unknown): never => {
    if (!(error instanceof MmoommDomainStoreError)) throw error
    if (error.code === 'ROW_NOT_FOUND' || error.code === 'OBJECT_UNAVAILABLE') {
        throw new UpdateFailure(404, { error: 'Runtime object or row was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
    }
    if (error.code === 'ROW_AMBIGUOUS' || error.code === 'ROW_CONFLICT') return commandConflict()
    return commandUnavailable()
}

const parseProductState = (policy: MmoommCommandPolicy, input: unknown): FactoryState => {
    if (typeof policy.parseRemoteFactoryState !== 'function') return commandUnavailable()
    let result: unknown
    try {
        result = policy.parseRemoteFactoryState(input)
    } catch {
        return commandUnavailable()
    }
    const parsed = parsedRemoteFactoryStateSchema.safeParse(result)
    if (!parsed.success || !isPlainRecord(parsed.data.data)) return commandUnavailable()
    const state = parsed.data.data
    if (
        !isUuidV7(state.factoryId) ||
        typeof state.ownerUserId !== 'string' ||
        !isValidUuid(state.ownerUserId) ||
        !Number.isSafeInteger(state.revision) ||
        (state.revision as number) < 0 ||
        !['configured', 'running', 'paused', 'exhausted', 'full'].includes(String(state.status)) ||
        !isPlainRecord(state.location) ||
        typeof state.location.worldCode !== 'string' ||
        typeof state.location.planetCode !== 'string' ||
        state.location.mode !== 'orbital' ||
        !isPlainRecord(state.config)
    ) {
        return commandUnavailable()
    }
    return state as FactoryState
}

const parseProductConfig = (policy: MmoommCommandPolicy, input: unknown): PlainRecord => {
    if (typeof policy.parseRemoteFactoryConfig !== 'function') return commandUnavailable()
    let result: unknown
    try {
        result = policy.parseRemoteFactoryConfig(input)
    } catch {
        return commandUnavailable()
    }
    const parsed = parsedRemoteFactoryStateSchema.safeParse(result)
    if (!parsed.success || !isPlainRecord(parsed.data.data)) return commandUnavailable()
    return parsed.data.data
}

const readRemoteFactoryRecipe = (value: unknown): RemoteFactoryRecipeProjection => {
    if (
        !isPlainRecord(value) ||
        !isPlainRecord(value.inputPerCycle) ||
        typeof value.outputResourceId !== 'string' ||
        typeof value.outputUnitsPerCycle !== 'number' ||
        typeof value.productionCyclesPerHour !== 'number'
    ) {
        return commandUnavailable()
    }

    const inputs: Array<{ resourceId: string; units: number }> = []
    for (const [resourceId, units] of Object.entries(value.inputPerCycle)) {
        if (typeof units !== 'number') return commandUnavailable()
        inputs.push({ resourceId, units })
    }

    return {
        inputs,
        outputResourceId: value.outputResourceId,
        outputUnitsPerCycle: value.outputUnitsPerCycle,
        productionCyclesPerHour: value.productionCyclesPerHour
    }
}

const assertRemoteFactorySchema = async (store: DomainStore): Promise<void> => {
    const world = await store.resolveObject(OBJECTS.world)
    const site = await store.resolveObject(OBJECTS.planetarySite)
    const factory = await store.resolveObject(OBJECTS.remoteFactoryState)
    const expected: Array<{ object: typeof world; fields: ReadonlyArray<readonly [string, string]> }> = [
        {
            object: world,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING']
            ]
        },
        {
            object: site,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['WorldId', 'REF'],
                ['BlueprintJson', 'STRING'],
                ['StarterSupplyJson', 'STRING']
            ]
        },
        {
            object: factory,
            fields: [
                ['OwnerUserId', 'STRING'],
                ['WorldId', 'REF'],
                ['PlanetarySiteId', 'REF'],
                ['Revision', 'NUMBER'],
                ['StateJson', 'STRING']
            ]
        }
    ]
    for (const { object, fields } of expected) {
        for (const [field, dataType] of fields) {
            if (object.fields.get(field)?.dataType !== dataType) commandUnavailable()
        }
    }
}

const parseStoredJson = (value: unknown, maximumBytes: number): unknown => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maximumBytes) return commandUnavailable()
    try {
        return JSON.parse(value) as unknown
    } catch {
        return commandUnavailable()
    }
}

const loadSites = async (store: DomainStore, policy: MmoommCommandPolicy): Promise<FactorySite[]> => {
    const rows = await store.list({ codename: OBJECTS.planetarySite, limit: MAX_FACTORY_SITES, orderBy: 'Code' })
    if (rows.length > MAX_FACTORY_SITES) return commandUnavailable()
    const sites: FactorySite[] = []
    for (const row of rows) {
        const code = readFieldString(row, 'Code')
        const name = { en: readFieldString(row, 'NameEn'), ru: readFieldString(row, 'NameRu') }
        const worldId = readFieldString(row, 'WorldId')
        if (!isUuidV7(row.id) || !isUuidV7(worldId) || !codeSchema.safeParse(code).success) return commandUnavailable()
        const world = await store.findById(OBJECTS.world, worldId, false)
        const worldCode = readFieldString(world, 'Code')
        const worldName = { en: readFieldString(world, 'NameEn'), ru: readFieldString(world, 'NameRu') }
        if (!codeSchema.safeParse(worldCode).success) return commandUnavailable()
        const config = parseProductConfig(policy, parseStoredJson(requireField(row, 'BlueprintJson'), 256 * 1024))
        const starterSupply = supplySchema.safeParse(parseStoredJson(requireField(row, 'StarterSupplyJson'), 64 * 1024))
        if (!starterSupply.success) return commandUnavailable()
        sites.push({ id: row.id, code, name, worldId, worldCode, worldName, config, starterSupply: starterSupply.data })
    }
    return sites
}

const parseFactoryStateRow = (row: MmoommDomainRow, policy: MmoommCommandPolicy, site: FactorySite, actorId: string): FactoryState => {
    if (
        readFieldString(row, 'OwnerUserId') !== actorId ||
        readFieldString(row, 'PlanetarySiteId') !== site.id ||
        readFieldString(row, 'WorldId') !== site.worldId
    ) {
        return commandUnavailable()
    }
    const state = parseProductState(policy, parseStoredJson(requireField(row, 'StateJson'), MAX_REMOTE_FACTORY_STATE_JSON_BYTES))
    if (
        state.factoryId !== row.id ||
        state.ownerUserId !== actorId ||
        state.revision !== readFieldNumber(row, 'Revision') ||
        state.location.worldCode !== site.worldCode ||
        state.location.planetCode !== site.code
    ) {
        return commandUnavailable()
    }
    return state
}

const projectSite = (site: FactorySite, itemNames: ReadonlyMap<string, { en: string; ru: string }>, available: boolean): PlainRecord => {
    const recipe = readRemoteFactoryRecipe(site.config.recipe)
    return {
        siteId: site.id,
        name: site.name,
        worldName: site.worldName,
        available,
        recipe: {
            inputs: recipe.inputs.map(({ resourceId, units }) => {
                const name = itemNames.get(resourceId)
                if (!name) return commandUnavailable()
                return { name, unitsPerCycle: units }
            }),
            output: {
                name: itemNames.get(recipe.outputResourceId) ?? commandUnavailable(),
                unitsPerCycle: recipe.outputUnitsPerCycle
            },
            productionCyclesPerHour: recipe.productionCyclesPerHour
        }
    }
}

const projectFactory = (
    row: MmoommDomainRow,
    state: FactoryState,
    site: FactorySite,
    itemNames: ReadonlyMap<string, { en: string; ru: string }>,
    shipInventory: ReadonlyArray<{ itemCode: string; quantity: number }>
): PlainRecord => {
    const recipe = state.config.recipe as PlainRecord
    const limits = state.config.limits as PlainRecord
    const resources = state.resources as Record<string, number>
    const shipQuantities = new Map(shipInventory.map((item) => [item.itemCode, item.quantity]))
    const currentInputUnits = Object.values(resources).reduce((total, value) => total + value, 0)
    const remainingInputCapacity = Math.max(0, Number(limits.inputBufferCapacityUnits) - currentInputUnits)
    const outputResourceName = itemNames.get(String(recipe.outputResourceId))
    if (!outputResourceName) return commandUnavailable()
    const projectedResources = Object.entries(resources).map(([resourceId, units]) => {
        const name = itemNames.get(resourceId)
        if (!name) return commandUnavailable()
        return {
            resourceId,
            name,
            units,
            maxSupplyUnits: Math.min(remainingInputCapacity, shipQuantities.get(resourceId) ?? 0)
        }
    })
    return {
        factoryId: row.id,
        siteId: site.id,
        siteName: site.name,
        worldName: site.worldName,
        revision: state.revision,
        status: state.status,
        resources: projectedResources,
        powerUnits: state.powerUnits,
        fuelUnits: state.fuelUnits,
        outputBufferUnits: state.outputBufferUnits,
        queuedCycles: state.queuedCycles,
        outputResourceName,
        maxSupplyPowerUnits: Math.min(Number(limits.powerCapacityUnits) - Number(state.powerUnits), shipQuantities.get('POWER_CELL') ?? 0),
        maxSupplyFuelUnits: Math.min(Number(limits.fuelCapacityUnits) - Number(state.fuelUnits), shipQuantities.get('FUEL') ?? 0)
    }
}

const persistFactoryState = async (input: { store: DomainStore; row: MmoommDomainRow; state: FactoryState }): Promise<MmoommDomainRow> => {
    const { store, row, state } = input
    const stateJson = serializeState(state)
    const updated = await store.update({
        codename: OBJECTS.remoteFactoryState,
        rowId: row.id,
        expectedVersion: row.version,
        values: { Revision: state.revision, StateJson: stateJson }
    })
    if (readFieldNumber(updated, 'Revision') !== state.revision) return commandUnavailable()
    return updated
}

const applyAdvance = (policy: MmoommCommandPolicy, state: FactoryState, nowMs: number): FactoryState => {
    if (typeof policy.advanceRemoteFactory !== 'function') return commandUnavailable()
    let result: unknown
    try {
        result = policy.advanceRemoteFactory(state, { expectedRevision: state.revision, nowMs })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(result) || result.ok !== true || !Array.isArray(result.hostCommands)) return commandUnavailable()
    const next = parseProductState(policy, result.state)
    if (next.factoryId !== state.factoryId || next.ownerUserId !== state.ownerUserId) return commandUnavailable()
    if (result.changed === true && next.revision !== state.revision + 1) return commandUnavailable()
    if (result.changed !== true && next.revision !== state.revision) return commandUnavailable()
    return next
}

const readActorFactories = async (input: {
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    sites: readonly FactorySite[]
    nowMs: number
    itemNames: ReadonlyMap<string, { en: string; ru: string }>
    shipInventory: ReadonlyArray<{ itemCode: string; quantity: number }>
}): Promise<PlainRecord[]> => {
    const { store, context, policy, sites, nowMs, itemNames, shipInventory } = input
    const siteById = new Map(sites.map((site) => [site.id, site]))
    const listed = await store.listOwned({
        codename: OBJECTS.remoteFactoryState,
        limit: MAX_ACTOR_FACTORIES,
        orderBy: 'Revision',
        direction: 'desc'
    })
    if (listed.length > MAX_ACTOR_FACTORIES) return commandUnavailable()
    const rows: MmoommDomainRow[] = []
    try {
        for (const listedRow of [...listed].sort((left, right) => left.id.localeCompare(right.id))) {
            rows.push(await store.findById(OBJECTS.remoteFactoryState, listedRow.id, true))
        }
    } catch (error) {
        return mapStoreError(error)
    }

    const projected: PlainRecord[] = []
    for (const row of rows) {
        const site = siteById.get(readFieldString(row, 'PlanetarySiteId'))
        if (!site) return commandUnavailable()
        let state = parseFactoryStateRow(row, policy, site, context.actorId)
        const advancedState = applyAdvance(policy, state, nowMs)
        if (advancedState.revision !== state.revision) {
            await persistFactoryState({ store, row, state: advancedState })
            state = advancedState
        }
        projected.push(projectFactory(row, state, site, itemNames, shipInventory))
    }
    return projected
}

const initializeFactory = async (input: {
    executor: DbExecutor
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    sites: readonly FactorySite[]
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const { executor, store, context, policy, command, payload, sites, nowMs } = input
    const site = sites.find((candidate) => candidate.id === payload.siteId)
    if (!site) throw new UpdateFailure(404, { error: 'Factory site is unavailable', code: 'RUNTIME_REMOTE_FACTORY_SITE_NOT_FOUND' })
    await store.lockAdvisory(
        `mmoomm-remote-factory:${context.applicationId}:${context.workspaceId ?? 'global'}:${context.actorId}:${site.id}`
    )
    const existingRows = await store.listByField({
        codename: OBJECTS.remoteFactoryState,
        fieldCodename: 'OwnerUserId',
        fieldValue: context.actorId,
        limit: MAX_ACTOR_FACTORIES
    })
    const existing = existingRows.find((row) => readFieldString(row, 'PlanetarySiteId') === site.id)
    if (existing) {
        const locked = await store.findById(OBJECTS.remoteFactoryState, existing.id, true)
        const state = parseFactoryStateRow(locked, policy, site, context.actorId)
        const itemNames = new Map((await readRemoteFactoryItemCatalog(store)).map((item) => [item.itemCode, item.name]))
        const shipInventory = await readRemoteFactoryOwnerInventory({ domain: store, executor, context })
        return {
            response: commandResponse(command.operationId, {
                created: false,
                factory: projectFactory(locked, state, site, itemNames, shipInventory)
            })
        }
    }
    if (!isValidUuid(context.actorId) || typeof policy.createRemoteFactoryState !== 'function') return commandUnavailable()
    let created: unknown
    try {
        created = policy.createRemoteFactoryState({
            factoryId: generateUuidV7(),
            ownerUserId: context.actorId,
            location: { worldCode: site.worldCode, planetCode: site.code, mode: 'orbital' },
            config: site.config,
            initialResources: site.starterSupply.resources,
            initialPowerUnits: site.starterSupply.powerUnits,
            initialFuelUnits: site.starterSupply.fuelUnits,
            nowMs
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(created) || created.ok !== true) return commandUnavailable()
    const state = parseProductState(policy, created.state)
    if (
        state.ownerUserId !== context.actorId ||
        state.revision !== 0 ||
        state.location.worldCode !== site.worldCode ||
        state.location.planetCode !== site.code
    ) {
        return commandUnavailable()
    }
    const row = await store.insert({
        codename: OBJECTS.remoteFactoryState,
        rowId: state.factoryId,
        values: {
            OwnerUserId: context.actorId,
            WorldId: site.worldId,
            PlanetarySiteId: site.id,
            Revision: state.revision,
            StateJson: serializeState(state)
        }
    })
    const itemNames = new Map((await readRemoteFactoryItemCatalog(store)).map((item) => [item.itemCode, item.name]))
    const shipInventory = await readRemoteFactoryOwnerInventory({ domain: store, executor, context })
    return {
        response: commandResponse(command.operationId, {
            created: true,
            factory: projectFactory(row, state, site, itemNames, shipInventory)
        })
    }
}

const operationPolicyFailure = (code: string): never => {
    const conflictCodes = new Set([
        'REVISION_CONFLICT',
        'TIMESTAMP_OUT_OF_ORDER',
        'INVALID_TRANSITION',
        'QUEUE_LIMIT_REACHED',
        'OUTPUT_UNAVAILABLE',
        'OUTPUT_BUFFER_FULL',
        'INPUT_BUFFER_FULL',
        'POWER_BUFFER_FULL',
        'FUEL_BUFFER_FULL',
        'INSUFFICIENT_INPUT',
        'INSUFFICIENT_POWER',
        'INSUFFICIENT_FUEL',
        'UNAUTHORIZED',
        'OPERATION_ID_CONFLICT'
    ])
    if (conflictCodes.has(code)) {
        throw new UpdateFailure(409, {
            error: 'Factory operation conflicts with its current state or inventory',
            code: `RUNTIME_REMOTE_FACTORY_${code}`
        })
    }
    return commandUnavailable()
}

const operateFactory = async (input: {
    executor: DbExecutor
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    sites: readonly FactorySite[]
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const { executor, store, context, policy, command, payload, sites, nowMs } = input
    const parsedPayload = remoteFactoryPayloadSchemas['mmoomm.remote-factory.operate'].safeParse(payload)
    if (!parsedPayload.success) return commandUnavailable()
    const operationPayload = parsedPayload.data as RemoteFactoryOperationPayload
    await lockRuntimeMmoommInventory({ executor, ...context })
    let row: MmoommDomainRow
    try {
        row = await store.findById(OBJECTS.remoteFactoryState, operationPayload.factoryId, true)
    } catch (error) {
        return mapStoreError(error)
    }
    const site = sites.find((candidate) => candidate.id === readFieldString(row, 'PlanetarySiteId'))
    if (!site) return commandUnavailable()
    let state = parseFactoryStateRow(row, policy, site, context.actorId)
    if (operationPayload.expectedRevision !== state.revision) return commandConflict()

    state = applyAdvance(policy, state, nowMs)
    if (typeof policy.applyRemoteFactoryOperation !== 'function') return commandUnavailable()
    const operation: PlainRecord = {
        type: operationPayload.type,
        operationId: command.operationId,
        factoryId: state.factoryId,
        expectedRevision: state.revision,
        nowMs,
        ...(operationPayload.type === 'enqueue' ? { cycles: operationPayload.cycles } : {}),
        ...(operationPayload.type === 'collect' ? { units: operationPayload.units } : {}),
        ...('supply' in operationPayload && operationPayload.supply ? { supply: supplySchema.parse(operationPayload.supply) } : {})
    }
    let rawResult: unknown
    try {
        rawResult = policy.applyRemoteFactoryOperation(state, {
            operation,
            authorization: { factoryId: state.factoryId, role: 'owner' }
        })
    } catch {
        return commandUnavailable()
    }
    if (!isPlainRecord(rawResult)) return commandUnavailable()
    if (rawResult.ok !== true) return operationPolicyFailure(typeof rawResult.code === 'string' ? rawResult.code : 'POLICY_FAILED')
    if (typeof rawResult.changed !== 'boolean' || !Array.isArray(rawResult.hostCommands)) return commandUnavailable()
    const parsedHostCommands = z.array(hostCommandSchema).max(3).safeParse(rawResult.hostCommands)
    if (!parsedHostCommands.success) return commandUnavailable()
    const nextState = parseProductState(policy, rawResult.state)
    if (
        nextState.factoryId !== state.factoryId ||
        nextState.ownerUserId !== context.actorId ||
        (rawResult.changed && nextState.revision !== state.revision + 1) ||
        (!rawResult.changed && nextState.revision !== state.revision)
    ) {
        return commandUnavailable()
    }
    const compareAndSet = parsedHostCommands.data.filter((hostCommand) => hostCommand.type === 'compare_and_set_remote_factory_state')
    const inventoryCommands = parsedHostCommands.data.filter((hostCommand) => hostCommand.type !== 'compare_and_set_remote_factory_state')
    if (
        (rawResult.changed && compareAndSet.length !== 1) ||
        (!rawResult.changed && compareAndSet.length !== 0) ||
        inventoryCommands.length > 1
    ) {
        return commandUnavailable()
    }
    if (compareAndSet.length === 1) {
        const commandRecord = compareAndSet[0]!
        const hostNextState = parseProductState(policy, commandRecord.nextState)
        if (commandRecord.expectedRevision !== state.revision || JSON.stringify(hostNextState) !== JSON.stringify(nextState)) {
            return commandUnavailable()
        }
    }
    for (const hostCommand of inventoryCommands) {
        await applyRemoteFactoryInventoryCommand({
            domain: store,
            executor,
            context,
            policy,
            command: hostCommand as unknown as PlainRecord,
            operationId: command.operationId,
            factoryId: state.factoryId,
            siteWorldId: site.worldId,
            siteCode: site.code,
            warehouseLocationCode: site.worldCode,
            nowMs
        })
    }
    let savedRow = row
    if (rawResult.changed) savedRow = await persistFactoryState({ store, row, state: nextState })
    const [itemCatalog, shipInventory] = await Promise.all([
        readRemoteFactoryItemCatalog(store),
        readRemoteFactoryOwnerInventory({ domain: store, executor, context })
    ])
    const itemNames = new Map(itemCatalog.map((item) => [item.itemCode, item.name]))
    return {
        response: commandResponse(command.operationId, {
            replayed: rawResult.replayed === true,
            factory: projectFactory(savedRow, nextState, site, itemNames, shipInventory)
        })
    }
}

export const executeMmoommRemoteFactoryCommand = async (input: {
    executor: DbExecutor
    store: DomainStore
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: PlainRecord
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const { executor, store, context, policy, command, payload, nowMs } = input
    await assertRemoteFactorySchema(store)
    const sites = await loadSites(store, policy)
    if (command.commandName === 'mmoomm.remote-factory.snapshot') {
        const [itemCatalog, shipInventory] = await Promise.all([
            readRemoteFactoryItemCatalog(store),
            readRemoteFactoryOwnerInventory({ domain: store, executor, context })
        ])
        const itemNames = new Map(itemCatalog.map((item) => [item.itemCode, item.name]))
        const factoryRows = await readActorFactories({ store, context, policy, sites, nowMs, itemNames, shipInventory })
        const installedSiteIds = new Set(factoryRows.map((factory) => factory.siteId))
        return {
            response: commandResponse(command.operationId, {
                kind: 'snapshot',
                sites: sites.map((site) => projectSite(site, itemNames, !installedSiteIds.has(site.id))),
                factories: factoryRows,
                shipInventory
            })
        }
    }
    if (command.commandName === 'mmoomm.remote-factory.initialize') {
        return initializeFactory({ executor, store, context, policy, command, payload, sites, nowMs })
    }
    if (command.commandName === 'mmoomm.remote-factory.operate') {
        return operateFactory({ executor, store, context, policy, command, payload, sites, nowMs })
    }
    return commandUnavailable()
}
