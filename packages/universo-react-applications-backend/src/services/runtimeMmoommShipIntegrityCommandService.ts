import { isValidUuid, isUuidV7, type DbExecutor } from '@universo-react/utils'
import { z } from 'zod'
import { createMmoommDomainStore, MmoommDomainStoreError, type MmoommDomainRow } from '../persistence/runtimeMmoommDomainStore'
import type { RuntimeCommandOutboxPayload } from '../realtime/runtimeCommandOutboxStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import {
    commandResponse,
    commandUnavailable,
    isPlainRecord,
    readFieldNumber,
    readFieldString,
    readOptionalNumber,
    readString,
    requireField,
    type PlainRecord
} from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import { describeFlightContextForRuntimeScope } from './runtimeFlightRoomBridge'
import { ensureMmoommStarterShip } from './runtimeMmoommStarterShip'
import { normalizeShipOperationsCargoQuantity } from './runtimeMmoommShipOperationsData'
import {
    appendRuntimeMmoommInventoryMovement,
    lockRuntimeMmoommInventory,
    readRuntimeMmoommInventory,
    type RuntimeMmoommInventoryContext
} from './runtimeMmoommInventoryLedger'
import {
    MMOOMM_SHIP_INTEGRITY_COMMAND_NAMES,
    shipIntegrityPayloadSchemas,
    type MmoommShipIntegrityCommandName
} from './runtimeMmoommShipIntegrityContract'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'

const SHIP_INTEGRITY_POLICY = 'MmoommShipIntegrityPolicy'
const SHIP_INTEGRITY_STATE = 'MmoommShipIntegrityState'
const SHIP_REPAIR_SERVICE = 'MmoommShipRepairService'
const ITEM_DEFINITION = 'MmoommItemDefinition'
const SHIP = 'FlightShip'
const STATION = 'MmoommOperationsStation'
const STARTER_POLICY_CODE = 'standard'
const MAX_POLICY_JSON_BYTES = 4_096
const MAX_STATE_JSON_BYTES = 65_536
// Keep aligned with the product policy's MAX_MMOOMM_SHIP_INTEGRITY_HISTORY.
const MAX_INTEGRITY_HISTORY = 128
const MAX_RESOURCE_TYPES = 16
const MAX_CARGO_ENTRIES = 500
const MAX_RESOURCE_QUANTITY = 1_000_000_000
const MAX_INVENTORY_QUANTITY = 1_000_000

const codeSchema = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9._:-]{0,63}$/u)
const timestampSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const localizedTextSchema = z.object({ en: z.string().trim().min(1).max(120), ru: z.string().trim().min(1).max(120) }).strict()
const testHazardSchema = z
    .object({
        hazardId: z.string().uuid().refine(isUuidV7),
        damagePerActivation: z.number().int().min(1).max(10_000),
        cooldownMs: z
            .number()
            .int()
            .min(1)
            .max(24 * 60 * 60 * 1_000)
    })
    .strict()
const repairPolicySchema = z
    .object({
        resourceCostPerIntegrity: z.record(codeSchema, z.number().int().min(1).max(MAX_RESOURCE_QUANTITY)).refine((value) => {
            const keys = Object.keys(value)
            return keys.length > 0 && keys.length <= MAX_RESOURCE_TYPES
        })
    })
    .strict()
const cargoSchema = z
    .record(
        codeSchema,
        z
            .number()
            .gt(0)
            .max(MAX_INVENTORY_QUANTITY)
            .refine((quantity) => normalizeShipOperationsCargoQuantity(quantity) !== null)
            .transform((quantity) => normalizeShipOperationsCargoQuantity(quantity) as number)
    )
    .refine((value) => Object.keys(value).length <= MAX_CARGO_ENTRIES)
const nextCargoSchema = z
    .record(
        codeSchema,
        z
            .number()
            .min(0)
            .max(MAX_INVENTORY_QUANTITY)
            .refine((quantity) => quantity === 0 || normalizeShipOperationsCargoQuantity(quantity) !== null)
            .transform((quantity) => (quantity === 0 ? 0 : (normalizeShipOperationsCargoQuantity(quantity) as number)))
    )
    .refine((value) => Object.keys(value).length <= MAX_CARGO_ENTRIES)
    .transform((value) => Object.fromEntries(Object.entries(value).filter(([, quantity]) => quantity > 0)))

type IntegrityPolicy = MmoommCommandPolicy & Record<string, unknown>
type LocalizedText = z.infer<typeof localizedTextSchema>
type TestHazard = z.infer<typeof testHazardSchema>
type RepairPolicy = z.infer<typeof repairPolicySchema>
type ShipView = Readonly<{
    row: MmoommDomainRow
    worldId: string
    displayName: LocalizedText
}>
type IntegrityConfig = Readonly<{
    name: LocalizedText
    hazardName: LocalizedText
    hazardDescription: LocalizedText
    repairName: LocalizedText
    repairDescription: LocalizedText
    maxIntegrity: number
    initialIntegrity: number
    defenseRating: number
    testHazard: TestHazard
    repairPolicy: RepairPolicy
}>
type RepairServiceView = Readonly<{
    stationId: string
    stationCode: string
    name: LocalizedText
    distanceMeters: number
    dockingRangeMeters: number
}>
type IntegrityState = Record<string, unknown> & {
    shipId: string
    ownerUserId: string
    revision: number
    integrity: number
    maxIntegrity: number
    defenseRating: number
    testHazard: TestHazard
    repairPolicy: RepairPolicy
    events: unknown[]
    operations: unknown[]
}

const fail = (code: string, statusCode = 409): never => {
    throw new UpdateFailure(statusCode, {
        error: 'Ship maintenance cannot be completed for the current state',
        code: `RUNTIME_SHIP_INTEGRITY_${code}`
    })
}

const parseJson = <T>(value: unknown, schema: z.ZodType<T>, maxBytes: number): T => {
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > maxBytes) return commandUnavailable()
    let parsed: unknown
    try {
        parsed = JSON.parse(value)
    } catch {
        return commandUnavailable()
    }
    const result = schema.safeParse(parsed)
    if (!result.success) return commandUnavailable()
    return result.data
}

const invokePolicy = (policy: IntegrityPolicy, method: string, ...args: unknown[]): unknown => {
    const candidate = policy[method]
    if (typeof candidate !== 'function') return commandUnavailable()
    return Reflect.apply(candidate, policy, args) as unknown
}

const assertPolicyMethods = (policy: MmoommCommandPolicy): IntegrityPolicy => {
    const record = policy as unknown as IntegrityPolicy
    for (const method of ['createMmoommShipIntegrityState', 'parseMmoommShipIntegrityState', 'transitionMmoommShipIntegrity']) {
        if (typeof record[method] !== 'function') return commandUnavailable()
    }
    return record
}

const assertDomainSchema = async (domain: ReturnType<typeof createMmoommDomainStore>): Promise<void> => {
    const expected: ReadonlyArray<Readonly<{ object: string; fields: ReadonlyArray<readonly [string, string]> }>> = [
        {
            object: SHIP,
            fields: [
                ['OwnerUserId', 'STRING'],
                ['WorldId', 'REF'],
                ['PositionX', 'NUMBER'],
                ['PositionY', 'NUMBER'],
                ['PositionZ', 'NUMBER'],
                ['ActiveTransferId', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING']
            ]
        },
        {
            object: SHIP_INTEGRITY_POLICY,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['MaxIntegrity', 'NUMBER'],
                ['InitialIntegrity', 'NUMBER'],
                ['DefenseRating', 'NUMBER'],
                ['HazardNameEn', 'STRING'],
                ['HazardNameRu', 'STRING'],
                ['HazardDescriptionEn', 'STRING'],
                ['HazardDescriptionRu', 'STRING'],
                ['TestHazardJson', 'STRING'],
                ['RepairNameEn', 'STRING'],
                ['RepairNameRu', 'STRING'],
                ['RepairDescriptionEn', 'STRING'],
                ['RepairDescriptionRu', 'STRING'],
                ['RepairPolicyJson', 'STRING']
            ]
        },
        {
            object: SHIP_INTEGRITY_STATE,
            fields: [
                ['ShipId', 'REF'],
                ['OwnerUserId', 'STRING'],
                ['Revision', 'NUMBER'],
                ['StateJson', 'STRING']
            ]
        },
        {
            object: SHIP_REPAIR_SERVICE,
            fields: [
                ['Code', 'STRING'],
                ['StationId', 'REF'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['IsEnabled', 'BOOLEAN']
            ]
        },
        {
            object: STATION,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING'],
                ['WorldId', 'REF'],
                ['PositionX', 'NUMBER'],
                ['PositionY', 'NUMBER'],
                ['PositionZ', 'NUMBER'],
                ['DockingRangeMeters', 'NUMBER'],
                ['IsPublic', 'BOOLEAN']
            ]
        },
        {
            object: ITEM_DEFINITION,
            fields: [
                ['Code', 'STRING'],
                ['NameEn', 'STRING'],
                ['NameRu', 'STRING']
            ]
        }
    ]
    for (const definition of expected) {
        const object = await domain.resolveObject(definition.object)
        for (const [field, dataType] of definition.fields) {
            if (object.fields.get(field)?.dataType !== dataType) return commandUnavailable()
        }
    }
}

const loadConfig = async (domain: ReturnType<typeof createMmoommDomainStore>): Promise<IntegrityConfig> => {
    const row = await domain.findByField(SHIP_INTEGRITY_POLICY, 'Code', STARTER_POLICY_CODE, true)
    if (!row || readFieldString(row, 'Code') !== STARTER_POLICY_CODE) return commandUnavailable()
    const name = localizedTextSchema.safeParse({ en: readFieldString(row, 'NameEn'), ru: readFieldString(row, 'NameRu') })
    const hazardName = localizedTextSchema.safeParse({ en: readFieldString(row, 'HazardNameEn'), ru: readFieldString(row, 'HazardNameRu') })
    const hazardDescription = localizedTextSchema.safeParse({
        en: readFieldString(row, 'HazardDescriptionEn'),
        ru: readFieldString(row, 'HazardDescriptionRu')
    })
    const repairName = localizedTextSchema.safeParse({ en: readFieldString(row, 'RepairNameEn'), ru: readFieldString(row, 'RepairNameRu') })
    const repairDescription = localizedTextSchema.safeParse({
        en: readFieldString(row, 'RepairDescriptionEn'),
        ru: readFieldString(row, 'RepairDescriptionRu')
    })
    const maxIntegrity = readFieldNumber(row, 'MaxIntegrity')
    const initialIntegrity = readFieldNumber(row, 'InitialIntegrity')
    const defenseRating = readFieldNumber(row, 'DefenseRating')
    const testHazard = parseJson(row.fields.TestHazardJson, testHazardSchema, MAX_POLICY_JSON_BYTES)
    const repairPolicy = parseJson(row.fields.RepairPolicyJson, repairPolicySchema, MAX_POLICY_JSON_BYTES)
    if (
        !name.success ||
        !hazardName.success ||
        !hazardDescription.success ||
        !repairName.success ||
        !repairDescription.success ||
        !Number.isSafeInteger(maxIntegrity) ||
        maxIntegrity < 1 ||
        maxIntegrity > 100_000 ||
        !Number.isSafeInteger(initialIntegrity) ||
        initialIntegrity < 0 ||
        initialIntegrity > maxIntegrity ||
        !Number.isSafeInteger(defenseRating) ||
        defenseRating < 0 ||
        defenseRating > 10_000
    ) {
        return commandUnavailable()
    }
    return {
        name: name.data,
        hazardName: hazardName.data,
        hazardDescription: hazardDescription.data,
        repairName: repairName.data,
        repairDescription: repairDescription.data,
        maxIntegrity,
        initialIntegrity,
        defenseRating,
        testHazard,
        repairPolicy
    }
}

const readShip = async (domain: ReturnType<typeof createMmoommDomainStore>, context: MmoommRuntimeCommandContext): Promise<ShipView> => {
    let row: MmoommDomainRow
    try {
        row = await ensureMmoommStarterShip(domain, context)
    } catch (error) {
        if (error instanceof MmoommDomainStoreError && error.code === 'ROW_NOT_FOUND') return fail('SHIP_NOT_FOUND', 404)
        throw error
    }
    const ownerUserId = readFieldString(row, 'OwnerUserId').toLowerCase()
    const worldId = readFieldString(row, 'WorldId').toLowerCase()
    const activeTransferId = requireField(row, 'ActiveTransferId')
    const displayName = localizedTextSchema.safeParse({ en: readFieldString(row, 'NameEn'), ru: readFieldString(row, 'NameRu') })
    if (ownerUserId !== context.actorId.toLowerCase()) return fail('SHIP_NOT_OWNED', 403)
    if (
        !isUuidV7(worldId) ||
        !displayName.success ||
        (activeTransferId !== null && activeTransferId !== undefined && activeTransferId !== '')
    ) {
        return fail('SHIP_STATE_CONFLICT')
    }
    return {
        row,
        worldId,
        displayName: displayName.data
    }
}

const readIntegrityState = (value: unknown): IntegrityState | null => {
    if (!isPlainRecord(value)) return null
    const state = value as IntegrityState
    let serializedBytes: number
    try {
        serializedBytes = Buffer.byteLength(JSON.stringify(state), 'utf8')
    } catch {
        return null
    }
    if (
        !isUuidV7(state.shipId) ||
        !isValidUuid(state.ownerUserId) ||
        !Number.isSafeInteger(state.revision) ||
        state.revision < 0 ||
        state.revision > MAX_INTEGRITY_HISTORY ||
        !Number.isSafeInteger(state.integrity) ||
        !Number.isSafeInteger(state.maxIntegrity) ||
        state.integrity < 0 ||
        state.maxIntegrity < 1 ||
        state.integrity > state.maxIntegrity ||
        !Number.isSafeInteger(state.defenseRating) ||
        !Array.isArray(state.events) ||
        state.events.length > MAX_INTEGRITY_HISTORY ||
        !Array.isArray(state.operations) ||
        state.operations.length > MAX_INTEGRITY_HISTORY ||
        state.events.length !== state.revision ||
        state.operations.length !== state.revision ||
        serializedBytes > MAX_STATE_JSON_BYTES
    ) {
        return null
    }
    return state
}

const createOrLoadState = async (input: {
    domain: ReturnType<typeof createMmoommDomainStore>
    policy: IntegrityPolicy
    ship: Pick<ShipView, 'row'>
    config: IntegrityConfig
    actorId: string
    nowMs: number
}): Promise<{ row: MmoommDomainRow; state: IntegrityState }> => {
    const stateRow = await input.domain.findByField(SHIP_INTEGRITY_STATE, 'ShipId', input.ship.row.id, true)
    if (stateRow) {
        if (readFieldString(stateRow, 'OwnerUserId').toLowerCase() !== input.actorId.toLowerCase()) return fail('SHIP_NOT_OWNED', 403)
        const state = readIntegrityState(parseJson(stateRow.fields.StateJson, z.unknown(), MAX_STATE_JSON_BYTES))
        const parsed = invokePolicy(input.policy, 'parseMmoommShipIntegrityState', state)
        const validState = readIntegrityState(parsed)
        if (
            !validState ||
            validState.shipId.toLowerCase() !== input.ship.row.id.toLowerCase() ||
            validState.ownerUserId.toLowerCase() !== input.actorId.toLowerCase() ||
            readFieldString(stateRow, 'ShipId').toLowerCase() !== input.ship.row.id.toLowerCase() ||
            validState.revision !== readFieldNumber(stateRow, 'Revision')
        ) {
            return commandUnavailable()
        }
        return { row: stateRow, state: validState }
    }
    const created = invokePolicy(input.policy, 'createMmoommShipIntegrityState', {
        shipId: input.ship.row.id.toLowerCase(),
        ownerUserId: input.actorId.toLowerCase(),
        maxIntegrity: input.config.maxIntegrity,
        initialIntegrity: input.config.initialIntegrity,
        defenseRating: input.config.defenseRating,
        testHazard: input.config.testHazard,
        repairPolicy: input.config.repairPolicy
    })
    if (!isPlainRecord(created) || created.ok !== true) return commandUnavailable()
    const state = readIntegrityState(invokePolicy(input.policy, 'parseMmoommShipIntegrityState', created.state))
    if (
        !state ||
        state.shipId.toLowerCase() !== input.ship.row.id.toLowerCase() ||
        state.ownerUserId.toLowerCase() !== input.actorId.toLowerCase()
    ) {
        return commandUnavailable()
    }
    const inserted = await input.domain.insert({
        codename: SHIP_INTEGRITY_STATE,
        values: {
            ShipId: input.ship.row.id,
            OwnerUserId: input.actorId,
            Revision: state.revision,
            StateJson: JSON.stringify(state)
        }
    })
    return { row: inserted, state }
}

export const loadMmoommShipIntegrityRuntimeSnapshot = async (input: {
    domain: ReturnType<typeof createMmoommDomainStore>
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    shipRow: MmoommDomainRow
    expectedShipId: string
    nowMs: number
}): Promise<{ revision: number; integrity: number; maxIntegrity: number; disabled: boolean }> => {
    if (
        !isUuidV7(input.expectedShipId) ||
        input.shipRow.id !== input.expectedShipId ||
        !isValidUuid(input.context.actorId) ||
        !Number.isSafeInteger(input.nowMs) ||
        input.nowMs < 0
    ) {
        return commandUnavailable()
    }

    const ownerUserId = readFieldString(input.shipRow, 'OwnerUserId')
    if (ownerUserId.toLowerCase() !== input.context.actorId.toLowerCase()) return fail('SHIP_NOT_OWNED', 403)
    await input.domain.lockAdvisory(
        `mmoomm-ship-integrity:${input.context.applicationId}:${input.context.workspaceId ?? 'global'}:${input.shipRow.id.toLowerCase()}`
    )
    const config = await loadConfig(input.domain)
    const { state } = await createOrLoadState({
        domain: input.domain,
        policy: assertPolicyMethods(input.policy),
        ship: { row: input.shipRow },
        config,
        actorId: input.context.actorId,
        nowMs: input.nowMs
    })
    return {
        revision: state.revision,
        integrity: state.integrity,
        maxIntegrity: state.maxIntegrity,
        disabled: state.integrity === 0
    }
}

const distanceMeters = (
    left: Readonly<{ x: number; y: number; z: number }>,
    right: Readonly<{ x: number; y: number; z: number }>
): number => Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)

const resolveRepairService = async (
    domain: ReturnType<typeof createMmoommDomainStore>,
    ship: ShipView,
    authoritativePosition: Readonly<{ x: number; y: number; z: number }>
): Promise<RepairServiceView | null> => {
    const services = await domain.list({ codename: SHIP_REPAIR_SERVICE, limit: 100, orderBy: 'Code' })
    if (services.length >= 100) return commandUnavailable()
    const candidates: RepairServiceView[] = []
    for (const service of services) {
        if (requireField(service, 'IsEnabled') !== true) continue
        const stationId = readFieldString(service, 'StationId').toLowerCase()
        if (!isUuidV7(stationId)) return commandUnavailable()
        const station = await domain.findById(STATION, stationId, true)
        if (requireField(station, 'IsPublic') !== true || readFieldString(station, 'WorldId').toLowerCase() !== ship.worldId) continue
        const stationCode = codeSchema.safeParse(readFieldString(station, 'Code'))
        if (!stationCode.success) return commandUnavailable()
        const dockingRangeMeters = readFieldNumber(station, 'DockingRangeMeters')
        if (!Number.isFinite(dockingRangeMeters) || dockingRangeMeters < 0 || dockingRangeMeters > 100_000) return commandUnavailable()
        const position = {
            x: readFieldNumber(station, 'PositionX'),
            y: readFieldNumber(station, 'PositionY'),
            z: readFieldNumber(station, 'PositionZ')
        }
        const distance = distanceMeters(authoritativePosition, position)
        if (distance > dockingRangeMeters) continue
        const name = localizedTextSchema.safeParse({ en: readFieldString(service, 'NameEn'), ru: readFieldString(service, 'NameRu') })
        if (!name.success) return commandUnavailable()
        candidates.push({ stationId, stationCode: stationCode.data, name: name.data, distanceMeters: distance, dockingRangeMeters })
    }
    candidates.sort((left, right) => left.distanceMeters - right.distanceMeters || left.stationId.localeCompare(right.stationId))
    return candidates[0] ?? null
}

const stableRecord = (value: Readonly<Record<string, number>>): string =>
    JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))))

const loadMaterialNames = async (
    domain: ReturnType<typeof createMmoommDomainStore>,
    costs: Readonly<Record<string, number>>
): Promise<Readonly<Record<string, LocalizedText>>> => {
    const entries = await Promise.all(
        Object.keys(costs).map(async (code) => {
            const item = await domain.findByField(ITEM_DEFINITION, 'Code', code, false)
            if (!item) return commandUnavailable()
            const name = localizedTextSchema.safeParse({ en: readFieldString(item, 'NameEn'), ru: readFieldString(item, 'NameRu') })
            if (!name.success) return commandUnavailable()
            return [code, name.data] as const
        })
    )
    return Object.fromEntries(entries)
}

const responseSnapshot = (input: {
    state: IntegrityState
    config: IntegrityConfig
    ship: ShipView
    repairService: RepairServiceView | null
    cargo: Readonly<Record<string, number>>
    materialNames: Readonly<Record<string, LocalizedText>>
    nowMs: number
}): PlainRecord => {
    const costs = input.state.repairPolicy.resourceCostPerIntegrity
    const missing = input.state.maxIntegrity - input.state.integrity
    const maxByMaterials = Object.entries(costs).reduce((maximum, [code, cost]) => {
        const available = input.cargo[code] ?? 0
        return Math.min(maximum, Math.floor(available / cost))
    }, missing)
    return {
        shipName: input.ship.displayName,
        systemName: input.config.name,
        revision: input.state.revision,
        serverNowMs: input.nowMs,
        integrity: input.state.integrity,
        maxIntegrity: input.state.maxIntegrity,
        defenseRating: input.state.defenseRating,
        disabled: input.state.integrity === 0,
        assetRetained: true,
        hazard: {
            name: input.config.hazardName,
            description: input.config.hazardDescription,
            damagePerActivation: input.state.testHazard.damagePerActivation,
            cooldownMs: input.state.testHazard.cooldownMs,
            lastActivatedAtMs: typeof input.state.lastHazardAtMs === 'number' ? input.state.lastHazardAtMs : null
        },
        repair: {
            available: input.repairService !== null && maxByMaterials > 0,
            name: input.config.repairName,
            description: input.config.repairDescription,
            stationName: input.repairService?.name ?? null,
            maximumRestorableIntegrity: Math.max(0, maxByMaterials),
            materials: Object.entries(costs).map(([code, costPerIntegrity]) => ({
                name: input.materialNames[code] ?? commandUnavailable(),
                costPerIntegrity,
                availableQuantity: input.cargo[code] ?? 0
            }))
        },
        history: input.state.events.map((entry) => {
            if (
                !isPlainRecord(entry) ||
                !timestampSchema.safeParse(entry.occurredAtMs).success ||
                (entry.type !== 'test_hazard_damage' && entry.type !== 'station_repair')
            ) {
                return commandUnavailable()
            }
            const materials =
                entry.type === 'station_repair' && isPlainRecord(entry.resourceCosts)
                    ? Object.entries(entry.resourceCosts).map(([code, quantity]) => ({
                          name: input.materialNames[code] ?? commandUnavailable(),
                          quantity
                      }))
                    : []
            return {
                kind: entry.type === 'test_hazard_damage' ? 'damage' : 'repair',
                occurredAtMs: entry.occurredAtMs,
                integrityBefore: entry.integrityBefore,
                integrityAfter: entry.integrityAfter,
                ...(entry.type === 'test_hazard_damage' ? { damageApplied: entry.damageApplied } : { materials })
            }
        })
    }
}

export const executeMmoommShipIntegrityCommand = async (input: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: unknown
    nowMs?: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const commandName = input.command.commandName as MmoommShipIntegrityCommandName
    if (
        !MMOOMM_SHIP_INTEGRITY_COMMAND_NAMES.includes(commandName) ||
        !isUuidV7(input.command.operationId) ||
        !isValidUuid(input.context.actorId)
    ) {
        return fail('INVALID_COMMAND', 400)
    }
    const parsedPayload = shipIntegrityPayloadSchemas[commandName].safeParse(input.payload)
    if (!parsedPayload.success) return fail('INVALID_COMMAND', 400)
    const nowMs = input.nowMs ?? Date.now()
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) return commandUnavailable()
    const policy = assertPolicyMethods(input.policy)
    const domain = createMmoommDomainStore({
        executor: input.executor,
        schemaName: input.context.schemaName,
        workspaceId: input.context.workspaceId,
        workspacesEnabled: input.context.workspacesEnabled,
        actorId: input.context.actorId
    })
    const inventoryContext: RuntimeMmoommInventoryContext = {
        executor: input.executor,
        applicationId: input.context.applicationId,
        schemaName: input.context.schemaName,
        actorId: input.context.actorId,
        workspaceId: input.context.workspaceId
    }
    try {
        await assertDomainSchema(domain)
        let ship = await readShip(domain, input.context)
        const isRepair = commandName === 'mmoomm.ship-integrity.repair'
        if (isRepair) await lockRuntimeMmoommInventory(inventoryContext)
        await domain.lockAdvisory(
            `mmoomm-ship-integrity:${input.context.applicationId}:${input.context.workspaceId ?? 'global'}:${ship.row.id.toLowerCase()}`
        )
        const refreshedShip = await readShip(domain, input.context)
        if (refreshedShip.row.id.toLowerCase() !== ship.row.id.toLowerCase()) return commandUnavailable()
        ship = refreshedShip
        const config = await loadConfig(domain)
        const { row: integrityRow, state } = await createOrLoadState({
            domain,
            policy,
            ship,
            config,
            actorId: input.context.actorId,
            nowMs
        })
        const flightContext = await describeFlightContextForRuntimeScope(
            input.context.applicationId,
            input.context.actorId,
            input.context.workspaceId,
            input.context.runtimeScopeId
        )
        const repairService = flightContext ? await resolveRepairService(domain, ship, flightContext.position) : null
        const cargo = await readRuntimeMmoommInventory(inventoryContext)
        const materialNames = await loadMaterialNames(domain, state.repairPolicy.resourceCostPerIntegrity)

        if (commandName === 'mmoomm.ship-integrity.snapshot') {
            return {
                response: commandResponse(input.command.operationId, {
                    kind: 'snapshot',
                    snapshot: responseSnapshot({ state, config, ship, repairService, cargo, materialNames, nowMs })
                })
            }
        }

        const payload = parsedPayload.data as Record<string, unknown>
        const isHazard = commandName === 'mmoomm.ship-integrity.trigger-hazard'
        const stationId = repairService?.stationId
        if (!isHazard && !stationId) return fail('REPAIR_SERVICE_UNAVAILABLE')
        const authorization = {
            actorUserId: input.context.actorId.toLowerCase(),
            shipId: ship.row.id.toLowerCase(),
            shipOwnerUserId: readFieldString(ship.row, 'OwnerUserId').toLowerCase()
        }
        const policyCommand = isHazard
            ? { type: 'trigger_test_hazard', operationId: input.command.operationId, expectedRevision: payload.expectedRevision, nowMs }
            : {
                  type: 'repair_at_station',
                  operationId: input.command.operationId,
                  expectedRevision: payload.expectedRevision,
                  nowMs,
                  stationId,
                  integrityPoints: payload.integrityPoints
              }
        const repairContext = isHazard
            ? undefined
            : {
                  stationId,
                  dockedShipId: ship.row.id.toLowerCase(),
                  repairServiceEnabled: repairService !== null,
                  actorAuthorized: authorization.actorUserId === authorization.shipOwnerUserId,
                  payerBalances: cargo
              }
        const transition = invokePolicy(policy, 'transitionMmoommShipIntegrity', state, policyCommand, authorization, repairContext)
        if (!isPlainRecord(transition) || transition.ok !== true) {
            const policyCode = isPlainRecord(transition) && typeof transition.code === 'string' ? transition.code : 'POLICY_UNAVAILABLE'
            return fail(policyCode)
        }
        if (!Array.isArray(transition.hostCommands)) return commandUnavailable()
        if (transition.replayed === true && transition.changed === false && transition.hostCommands.length === 0) {
            const replayState = readIntegrityState(invokePolicy(policy, 'parseMmoommShipIntegrityState', transition.state))
            if (!replayState || replayState.revision !== state.revision || replayState.shipId.toLowerCase() !== ship.row.id.toLowerCase()) {
                return commandUnavailable()
            }
            return {
                response: commandResponse(input.command.operationId, {
                    kind: isHazard ? 'hazard-triggered' : 'repaired',
                    snapshot: responseSnapshot({ state: replayState, config, ship, repairService, cargo, materialNames, nowMs })
                })
            }
        }
        if (transition.changed !== true || transition.replayed !== false || transition.hostCommands.length !== 1) {
            return commandUnavailable()
        }
        const hostCommand = transition.hostCommands[0]
        const nextState = readIntegrityState(invokePolicy(policy, 'parseMmoommShipIntegrityState', transition.state))
        let responseCargo = cargo
        if (
            !isPlainRecord(hostCommand) ||
            !nextState ||
            hostCommand.expectedRevision !== state.revision ||
            JSON.stringify(hostCommand.nextState) !== JSON.stringify(nextState) ||
            nextState.revision !== state.revision + 1 ||
            nextState.shipId.toLowerCase() !== ship.row.id.toLowerCase() ||
            nextState.ownerUserId.toLowerCase() !== input.context.actorId.toLowerCase()
        ) {
            return commandUnavailable()
        }
        if (isHazard) {
            if (hostCommand.type !== 'compare_and_set_ship_integrity') return commandUnavailable()
        } else {
            if (
                hostCommand.type !== 'compare_and_set_ship_integrity_and_repair_resources' ||
                hostCommand.actorUserId !== input.context.actorId.toLowerCase() ||
                hostCommand.stationId !== stationId ||
                !isPlainRecord(hostCommand.expectedPayerBalances) ||
                !isPlainRecord(hostCommand.nextPayerBalances)
            ) {
                return commandUnavailable()
            }
            const expectedBalances = cargoSchema.safeParse(hostCommand.expectedPayerBalances)
            if (!expectedBalances.success || stableRecord(expectedBalances.data) !== stableRecord(cargo))
                return fail('CARGO_STATE_CONFLICT')
            const parsedNextCargo = nextCargoSchema.safeParse(hostCommand.nextPayerBalances)
            if (!parsedNextCargo.success) return fail('CARGO_STATE_CONFLICT')
            responseCargo = parsedNextCargo.data
            const itemCodes = new Set([...Object.keys(cargo), ...Object.keys(parsedNextCargo.data)])
            const consumed = [...itemCodes]
                .map((itemCode) => ({ itemCode, quantity: (cargo[itemCode] ?? 0) - (parsedNextCargo.data[itemCode] ?? 0) }))
                .filter((entry) => entry.quantity > 0)
            if (
                [...itemCodes].some((itemCode) => (parsedNextCargo.data[itemCode] ?? 0) > (cargo[itemCode] ?? 0)) ||
                consumed.some((entry) => Math.abs(entry.quantity - Math.round(entry.quantity)) > 1e-9)
            ) {
                return fail('CARGO_STATE_CONFLICT')
            }
            if (consumed.length > 0) {
                const integrityJournal = await domain.resolveObject(SHIP_INTEGRITY_STATE)
                const stationCode = repairService?.stationCode ?? commandUnavailable()
                for (const entry of consumed) {
                    await appendRuntimeMmoommInventoryMovement(inventoryContext, {
                        itemCode: entry.itemCode,
                        quantityDelta: -Math.round(entry.quantity),
                        stationCode,
                        sourceObjectId: integrityJournal.id,
                        sourceRowId: input.command.operationId,
                        sourceLineId: `ship-integrity-repair:${input.command.operationId}:${entry.itemCode}`,
                        occurredAtMs: nowMs
                    })
                }
            }
        }
        await domain.update({
            codename: SHIP_INTEGRITY_STATE,
            rowId: integrityRow.id,
            expectedVersion: integrityRow.version,
            values: { Revision: nextState.revision, StateJson: JSON.stringify(nextState) }
        })

        const controllerId = readString(ship.row.fields.ControllerId)
        const controllerExpiresAtMs = readOptionalNumber(ship.row.fields.ControllerExpiresAtMs)
        const fencingToken = readFieldNumber(ship.row, 'ControllerFencingToken', 0)
        if ((controllerId === null) !== (controllerExpiresAtMs === undefined) || !Number.isSafeInteger(fencingToken) || fencingToken < 0) {
            return commandUnavailable()
        }

        const outboxEvent = {
            operationId: input.command.operationId,
            applicationId: input.context.applicationId,
            workspaceId: input.context.workspaceId,
            aggregateType: 'flight_ship',
            aggregateId: ship.row.id,
            eventType: 'mmoomm.ship-integrity.updated',
            payload: {
                shipId: ship.row.id,
                revision: nextState.revision,
                integrity: nextState.integrity,
                maxIntegrity: nextState.maxIntegrity,
                disabled: nextState.integrity === 0,
                shipStateVersion: ship.row.version,
                controllerId,
                fencingToken,
                expiresAtMs: controllerExpiresAtMs ?? null,
                position: flightContext?.position ?? {
                    x: readFieldNumber(ship.row, 'PositionX'),
                    y: readFieldNumber(ship.row, 'PositionY'),
                    z: readFieldNumber(ship.row, 'PositionZ')
                },
                runtimeScopeId: input.context.runtimeScopeId
            } as RuntimeCommandOutboxPayload
        }
        return {
            response: commandResponse(input.command.operationId, {
                kind: isHazard ? 'hazard-triggered' : 'repaired',
                snapshot: responseSnapshot({
                    state: nextState,
                    config,
                    ship,
                    repairService,
                    cargo: responseCargo,
                    materialNames,
                    nowMs
                })
            }),
            outboxEvent
        }
    } catch (error) {
        if (error instanceof MmoommDomainStoreError) {
            if (error.code === 'ROW_NOT_FOUND') return fail('NOT_FOUND', 404)
            if (error.code === 'ROW_CONFLICT' || error.code === 'ROW_AMBIGUOUS') return fail('STATE_CONFLICT')
            return commandUnavailable()
        }
        throw error
    }
}
