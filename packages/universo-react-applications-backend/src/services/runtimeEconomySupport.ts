import { z } from 'zod'
import type { DbExecutor } from '@universo-react/utils'
import { acquireAdvisoryXactLock } from '@universo-react/utils/database'
import { resolveApplicationLifecycleContractFromConfig } from '@universo-react/utils'
import {
    economyAsteroidStateSchema,
    economyTradeKindSchema,
    type EconomyAsteroidState,
    type EconomyCargoEntry,
    type EconomySummary
} from '@universo-react/types'
import { loadApplicationRuntimeConstants } from './applicationRuntimeConstants'
import { unwrapProductRuntimeEconomyPolicyResult } from '../realtime/productRuntimeAdapterTypes'
import {
    buildRuntimeActiveRowCondition,
    IDENTIFIER_REGEX,
    pgNumericToNumber,
    quoteIdentifier,
    resolveLocalizedContent,
    resolveRuntimeCodenameText,
    runtimeCodenameTextSql,
    UUID_REGEX,
    UpdateFailure,
    type RuntimeSchemaContext
} from '../shared/runtimeHelpers'
import type { RuntimeObjectCollectionAttr } from './runtimeRowSupport/contracts'
import { findRuntimeAttrByFieldKey, loadRuntimeObjectAttrs } from './runtimeRowSupport/objectMetadata'
import { buildRuntimeRecordAccessClause } from './runtimeRowSupport/access'
import type { RuntimeLedgerService } from './runtimeLedgersService'
import { describeFlightContext } from './runtimeFlightRoomBridge'
import type { RuntimeResolvedObjectCollection } from '../controllers/runtimeRowCommandHandlers/types'
import type { ProductRuntimeEconomyPolicy } from '../realtime/productRuntimeAdapterTypes'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { hasNearbyMmoommOperationsStationInWorld } from './runtimeEconomyMmoommStationScope'

/**
 * Pure resolution/reading helpers for the runtime economy service
 * (MMOOMM plan B4/B4a/B5, decisions D2/D3/D8/D9), extended with the mining
 * belt machinery (mining plan B2, TZ DOC-2026-006 §7/§9).
 *
 * All SQL is schema-qualified and parameterized over per-component physical
 * columns (`attr.column_name` resolved from `_app_components`); entity tables
 * are `obj_<entityId>` resolved by entity codename — no `data` jsonb reads and
 * no hardcoded table names. Balance facts are read exclusively through the
 * generic ledger projection machinery (`RuntimeLedgerService.queryProjection`)
 * with the requester's scope injected via `readScope` (Phase H) and remaining
 * filters keyed by ledger FIELD CODENAMES — never client-supplied (D8).
 * Everything fails closed with the stable D9/mining codes.
 */

export const ECONOMY_CONSTANTS_SET_CODE = 'EconomyConstants'
export const MINING_CONSTANTS_SET_CODE = 'MiningConstants'
export const NOMENCLATURE_ENTITY_CODE = 'Nomenclature'
export const WALLET_ENTITY_CODE = 'Wallet'
export const OPERATION_ENTITY_CODE = 'Operation'
export const STATION_ENTITY_CODE = 'FlightStation'
export const ASTEROID_ENTITY_CODE = 'Asteroid'
export const WALLET_LEDGER_CODE = 'WalletLedger'
export const INVENTORY_LEDGER_CODE = 'InventoryLedger'
export const WALLET_BALANCE_PROJECTION = 'walletBalance'
export const STOCK_BALANCE_PROJECTION = 'stockBalance'

const RECENT_OPERATIONS_LIMIT = 5

export type EconomyTradeKind = z.infer<typeof economyTradeKindSchema>

export const REQUIRED_CONSTANT_CODES = [
    'CurrencyCode',
    'StartingBalance',
    'StartingOreKg',
    'OrePricePerKg',
    'FuelPricePerLiter',
    'MaxCargoMassKg',
    'MarketRadiusMeters'
] as const

export type EconomyCollection = RuntimeResolvedObjectCollection & { attrs: RuntimeObjectCollectionAttr[] }

export type EconomyResolvedConfig = {
    currencyCode: string
    startingBalance: number
    startingOreKg: number
    marketRadiusMeters: number
    maxCargoMassKg: number
    priceByConstant: Map<string, number>
    nomenclature: EconomyCollection
    wallet: EconomyCollection
    operation: EconomyCollection
    station: EconomyCollection
    walletLedgerId: string
    inventoryLedgerId: string
}

export type NomenclatureRow = { id: string; code: string; name: string; unit: string | null; massPerUnit: number }

export type EconomyCargo = { entries: EconomyCargoEntry[]; usedKg: number; quantityByCode: Map<string, number> }

export type StationProximity = { atStation: boolean; stationName: string | null; stationId: string | null; marketEnabled: boolean | null }

// ---------------------------------------------------------------------------
// Stable economy error mapping (D9 / TZ §8.4)
// ---------------------------------------------------------------------------

const ECONOMY_ERROR_STATUS_BY_CODE = {
    ECONOMY_NOT_AT_STATION: 409,
    ECONOMY_UNKNOWN_NOMENCLATURE: 404,
    ECONOMY_INVALID_QUANTITY: 422,
    ECONOMY_INSUFFICIENT_CARGO: 409,
    ECONOMY_INSUFFICIENT_FUNDS: 409,
    ECONOMY_CAPACITY_EXCEEDED: 409,
    ECONOMY_MARKET_DISABLED: 409,
    ECONOMY_IDEMPOTENCY_CONFLICT: 409,
    // Drift fix (mining plan B2): the types whitelist carries this code, the
    // backend map historically did not.
    ECONOMY_IDEMPOTENCY_KEY_INVALID: 400,
    ECONOMY_POSTING_FAILED: 500,
    // Mining TZ DOC-2026-006 §8.2 (401/403 stay on the shared runtime guard).
    MINING_INVALID_TARGET: 400,
    MINING_TARGET_NOT_FOUND: 404,
    MINING_NO_FLIGHT_SESSION: 409,
    MINING_OUT_OF_RANGE: 409,
    MINING_DEPLETED: 409,
    MINING_COOLDOWN: 409,
    MINING_INVALID_PAYLOAD: 422,
    MINING_POSTING_FAILED: 500
} as const

export type EconomyErrorCode = keyof typeof ECONOMY_ERROR_STATUS_BY_CODE

// A `function` declaration (not an arrow const) so the `never` return type
// drives control-flow narrowing at every call site.
export function throwEconomyFailure(code: EconomyErrorCode, error: string): never {
    throw new UpdateFailure(ECONOMY_ERROR_STATUS_BY_CODE[code], { error, code })
}

export const throwEconomyPolicyFailure = (code: string, error = 'Economy policy rejected the request'): never => {
    if (!Object.prototype.hasOwnProperty.call(ECONOMY_ERROR_STATUS_BY_CODE, code)) {
        throwEconomyFailure('ECONOMY_POSTING_FAILED', 'Economy policy returned an invalid error code')
    }
    throwEconomyFailure(code as EconomyErrorCode, error)
}

type EconomyEventFields = Readonly<{
    applicationId?: string
    operationId?: string
    kind?: string
    asteroidCode?: string
}>

const ECONOMY_EVENT_FIELD_ALLOWLIST = new Set<keyof EconomyEventFields>(['applicationId', 'operationId', 'kind', 'asteroidCode'])

/**
 * NFR §12/D9 observability: emit approved non-user economy correlation fields
 * only. Principal/user identifiers, secrets, and arbitrary payloads stay out of logs.
 */
export const logEconomyEvent = (event: string, fields: EconomyEventFields): void => {
    const safeFields = Object.fromEntries(
        Object.entries(fields).filter(
            ([key, value]) => ECONOMY_EVENT_FIELD_ALLOWLIST.has(key as keyof EconomyEventFields) && typeof value === 'string'
        )
    )
    console.info(`[runtimeEconomy] ${event}`, safeFields)
}

// ---------------------------------------------------------------------------
// Pure value helpers
// ---------------------------------------------------------------------------

export const toFiniteNumber = (value: unknown): number | null => {
    const parsed = pgNumericToNumber(value)
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null
}

const resolveRowText = (value: unknown): string => resolveLocalizedContent(value, 'en', '')

// ---------------------------------------------------------------------------
// Metadata resolution helpers (fail closed with D9 codes)
// ---------------------------------------------------------------------------

export const resolveEconomyObjectCollection = async (
    executor: DbExecutor,
    schemaIdent: string,
    entityCodename: string
): Promise<EconomyCollection> => {
    const rows = (await executor.query(
        `
      SELECT id, kind, codename, table_name, config
      FROM ${schemaIdent}._app_objects
      WHERE kind = 'object'
        AND LOWER(${runtimeCodenameTextSql('codename')}) = LOWER($1)
        AND _upl_deleted = false
        AND _app_deleted = false
      LIMIT 1
    `,
        [entityCodename]
    )) as Array<{ id: string; kind: string; codename: unknown; table_name: string | null; config?: Record<string, unknown> | null }>

    const row = rows[0]
    const tableName = typeof row?.table_name === 'string' && IDENTIFIER_REGEX.test(row.table_name) ? row.table_name : null
    if (!row || !tableName) {
        throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Economy entity ${entityCodename} is not available in this application`)
    }

    return {
        id: row.id,
        kind: 'object',
        codename: row.codename,
        table_name: tableName,
        config: row.config,
        lifecycleContract: resolveApplicationLifecycleContractFromConfig(row.config),
        attrs: await loadRuntimeObjectAttrs(executor, schemaIdent, row.id)
    }
}

export const requireAttr = (collection: EconomyCollection, fieldCodename: string): RuntimeObjectCollectionAttr => {
    const attr = findRuntimeAttrByFieldKey(collection.attrs, fieldCodename)
    if (!attr || !IDENTIFIER_REGEX.test(attr.column_name)) {
        throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Economy entity is missing the ${fieldCodename} field`)
    }
    return attr
}

export const resolveEconomyEnumValueId = async (
    executor: DbExecutor,
    schemaIdent: string,
    enumerationObjectId: string,
    valueCodename: string
): Promise<string | null> => {
    const rows = (await executor.query(
        `
      SELECT id
      FROM ${schemaIdent}._app_values
      WHERE object_id = $1
        AND LOWER(${runtimeCodenameTextSql('codename')}) = LOWER($2)
        AND _upl_deleted = false
        AND _app_deleted = false
      LIMIT 1
    `,
        [enumerationObjectId, valueCodename]
    )) as Array<{ id: string }>
    return rows[0]?.id ?? null
}

/** Resolve an enum REF value by codename; STRING fields take the text as-is; otherwise the value is omitted (defaults apply). */
export const resolveAttrValueByCodename = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    attr: RuntimeObjectCollectionAttr,
    valueCodename: string
): Promise<unknown> => {
    if (attr.data_type === 'REF') {
        if (typeof attr.target_object_id !== 'string') return undefined
        return resolveEconomyEnumValueId(executor, ctx.schemaIdent, attr.target_object_id, valueCodename)
    }
    if (attr.data_type === 'STRING') return valueCodename
    return undefined
}

export const resolveOperationTypeValueId = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig,
    typeCodename: string
): Promise<string> => {
    const typeAttr = requireAttr(economy.operation, 'OperationType')
    if (typeof typeAttr.target_object_id !== 'string') {
        throwEconomyFailure('ECONOMY_MARKET_DISABLED', 'OperationType field does not reference an enumeration')
    }
    const valueId = await resolveEconomyEnumValueId(executor, ctx.schemaIdent, typeAttr.target_object_id, typeCodename)
    if (!valueId) throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Operation type ${typeCodename} is not configured`)
    return valueId
}

export const resolveEnumValueLabels = async (
    executor: DbExecutor,
    schemaIdent: string,
    valueIds: string[]
): Promise<Map<string, string>> => {
    const labels = new Map<string, string>()
    if (valueIds.length === 0) return labels
    const rows = (await executor.query(
        `
      SELECT id, codename
      FROM ${schemaIdent}._app_values
      WHERE id = ANY($1::uuid[])
        AND _upl_deleted = false
        AND _app_deleted = false
    `,
        [valueIds]
    )) as Array<{ id: string; codename: unknown }>
    for (const row of rows) {
        const label = resolveRuntimeCodenameText(row.codename)
        if (label) labels.set(row.id, label)
    }
    return labels
}

// ---------------------------------------------------------------------------
// D3 economy constants (materialized `_app_constants`, fail-soft reads)
// ---------------------------------------------------------------------------

export const resolveEconomyConstants = async (
    executor: DbExecutor,
    ctx: Pick<RuntimeSchemaContext, 'schemaName' | 'schemaIdent'>
): Promise<Map<string, unknown>> => {
    const allConstants = await loadApplicationRuntimeConstants(executor, ctx.schemaName)
    const groupRows = (await executor.query(
        `
      SELECT id
      FROM ${ctx.schemaIdent}._app_objects
      WHERE kind = 'set'
        AND ${runtimeCodenameTextSql('codename')} = $1
        AND _upl_deleted = false
        AND _app_deleted = false
      LIMIT 1
    `,
        [ECONOMY_CONSTANTS_SET_CODE]
    )) as Array<{ id: string }>

    const groupId = groupRows[0]?.id
    if (!groupId) throwEconomyFailure('ECONOMY_MARKET_DISABLED', 'Economy constants set is not configured')

    const constants = new Map<string, unknown>()
    for (const constant of allConstants) {
        if (constant.groupId === groupId) constants.set(constant.codenameText, constant.value)
    }
    return constants
}

export const readNumberConstant = (constants: Map<string, unknown>, codename: string): number => {
    const parsed = toFiniteNumber(constants.get(codename))
    if (parsed === null) throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Economy constant ${codename} is missing or invalid`)
    return parsed
}

export const readStringConstant = (constants: Map<string, unknown>, codename: string): string => {
    const text = resolveRowText(constants.get(codename)).trim()
    if (!text) throwEconomyFailure('ECONOMY_MARKET_DISABLED', `Economy constant ${codename} is missing or invalid`)
    return text
}

// ---------------------------------------------------------------------------
// Row loading helpers
// ---------------------------------------------------------------------------

export const buildEconomyActiveCondition = (ctx: Pick<RuntimeSchemaContext, 'currentWorkspaceId'>, collection: EconomyCollection): string =>
    buildRuntimeActiveRowCondition(collection.lifecycleContract, collection.config, undefined, ctx.currentWorkspaceId)

export const loadNomenclatureRowsByCode = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig,
    codes: string[]
): Promise<NomenclatureRow[]> => {
    if (codes.length === 0) return []
    const codeAttr = requireAttr(economy.nomenclature, 'Code')
    const nameAttr = findRuntimeAttrByFieldKey(economy.nomenclature.attrs, 'Name')
    const unitAttr = findRuntimeAttrByFieldKey(economy.nomenclature.attrs, 'Unit')
    const massAttr = requireAttr(economy.nomenclature, 'MassPerUnit')

    const textSelect = (attr: RuntimeObjectCollectionAttr | undefined, alias: string) =>
        attr && IDENTIFIER_REGEX.test(attr.column_name) ? `${quoteIdentifier(attr.column_name)} AS ${alias}` : `NULL AS ${alias}`

    const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(economy.nomenclature.table_name)}`
    const rows = (await executor.query(
        `
      SELECT id,
             ${quoteIdentifier(codeAttr.column_name)} AS code,
             ${textSelect(nameAttr, 'name_value')},
             ${textSelect(unitAttr, 'unit_value')},
             ${quoteIdentifier(massAttr.column_name)} AS mass_per_unit
      FROM ${dataTableIdent}
      WHERE ${buildEconomyActiveCondition(ctx, economy.nomenclature)}
        AND ${quoteIdentifier(codeAttr.column_name)} = ANY($1::text[])
    `,
        [codes]
    )) as Array<{ id: string; code: unknown; name_value: unknown; unit_value: unknown; mass_per_unit: unknown }>

    // REF units store enumeration value ids — batch-resolve them to
    // human-readable labels so summary panels never surface raw ids
    // (runtime UX rule: no raw user-facing ids).
    const refUnitIds =
        unitAttr?.data_type === 'REF'
            ? [
                  ...new Set(
                      rows
                          .map((row) => resolveRowText(row.unit_value))
                          .filter((value): value is string => Boolean(value && UUID_REGEX.test(value)))
                  )
              ]
            : []
    const unitLabels = await resolveEnumValueLabels(executor, ctx.schemaIdent, refUnitIds)
    const resolveUnitLabel = (rawUnit: string | null): string | null => {
        if (rawUnit && UUID_REGEX.test(rawUnit)) return unitLabels.get(rawUnit) ?? null
        return rawUnit || null
    }
    return rows
        .map((row): NomenclatureRow | null => {
            if (typeof row.code !== 'string' || row.code.trim().length === 0) return null
            const code = row.code.trim()
            return {
                id: String(row.id),
                code,
                name: resolveRowText(row.name_value) || code,
                unit: resolveUnitLabel(resolveRowText(row.unit_value)),
                massPerUnit: toFiniteNumber(row.mass_per_unit) ?? 0
            }
        })
        .filter((row): row is NomenclatureRow => row !== null)
}

const loadStationRowByIds = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig,
    stationIds: string[]
): Promise<{ id: string; name: string | null; marketEnabled: boolean | null } | null> => {
    const uuidIds = stationIds.filter((id) => UUID_REGEX.test(id))
    if (uuidIds.length === 0) return null
    const nameAttr = findRuntimeAttrByFieldKey(economy.station.attrs, 'Name')
    const marketAttr = findRuntimeAttrByFieldKey(economy.station.attrs, 'MarketEnabled')
    const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(economy.station.table_name)}`
    const nameSelect =
        nameAttr && IDENTIFIER_REGEX.test(nameAttr.column_name)
            ? `${quoteIdentifier(nameAttr.column_name)} AS name_value`
            : 'NULL AS name_value'
    const marketSelect =
        marketAttr && IDENTIFIER_REGEX.test(marketAttr.column_name)
            ? `${quoteIdentifier(marketAttr.column_name)} AS market_enabled`
            : 'NULL AS market_enabled'
    const rows = (await executor.query(
        `
      SELECT id, ${nameSelect}, ${marketSelect}
      FROM ${dataTableIdent}
      WHERE ${buildEconomyActiveCondition(ctx, economy.station)}
        AND id = ANY($1::uuid[])
      ORDER BY _upl_created_at ASC NULLS LAST, id ASC
    `,
        [uuidIds]
    )) as Array<{ id: string; name_value: unknown; market_enabled: unknown }>

    const row = rows[0]
    if (!row) return null
    return {
        id: String(row.id),
        name: resolveRowText(row.name_value) || null,
        marketEnabled: typeof row.market_enabled === 'boolean' ? row.market_enabled : null
    }
}

export const loadFirstStationRow = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig
): Promise<{ id: string; name: string | null; marketEnabled: boolean | null } | null> => {
    const nameAttr = findRuntimeAttrByFieldKey(economy.station.attrs, 'Name')
    const marketAttr = findRuntimeAttrByFieldKey(economy.station.attrs, 'MarketEnabled')
    const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(economy.station.table_name)}`
    const nameSelect =
        nameAttr && IDENTIFIER_REGEX.test(nameAttr.column_name)
            ? `${quoteIdentifier(nameAttr.column_name)} AS name_value`
            : 'NULL AS name_value'
    const marketSelect =
        marketAttr && IDENTIFIER_REGEX.test(marketAttr.column_name)
            ? `${quoteIdentifier(marketAttr.column_name)} AS market_enabled`
            : 'NULL AS market_enabled'
    const rows = (await executor.query(
        `
        SELECT id, ${nameSelect}, ${marketSelect}
        FROM ${dataTableIdent}
        WHERE ${buildRuntimeActiveRowCondition(
            economy.station.lifecycleContract,
            economy.station.config,
            undefined,
            ctx.currentWorkspaceId
        )}
        ORDER BY id ASC
        LIMIT 2
        `,
        []
    )) as Array<{ id: string; name_value: unknown; market_enabled: unknown }>
    if (rows.length !== 1) return null
    const [row] = rows
    if (!row?.id) return null
    return {
        id: String(row.id),
        // Localized-content resolver — a raw String() would serialize JSONB
        // names ("[object Object]") into the summary.
        name: resolveRowText(row.name_value) || null,
        marketEnabled: row.market_enabled === null || row.market_enabled === undefined ? null : Boolean(row.market_enabled)
    }
}

// ---------------------------------------------------------------------------
// Balance projections (server-injected filters, D8)
// ---------------------------------------------------------------------------

const queryEconomyProjection = (
    ledgerService: RuntimeLedgerService,
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    ledgerId: string,
    projectionCodename: string,
    filters: Record<string, unknown>
) =>
    ledgerService.queryProjection({
        executor,
        schemaName: ctx.schemaName,
        ledgerId,
        currentWorkspaceId: ctx.currentWorkspaceId,
        projectionCodename,
        // Phase H: the owner dimension (WalletKey/OwnerKey) is server-scoped by
        // the ledger read scope — economy filters carry only non-owner
        // dimensions (Currency, NomenclatureCode).
        readScope: { userId: ctx.userId },
        filters
    })

export const computeWalletBalance = async (
    ledgerService: RuntimeLedgerService,
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig
): Promise<number> => {
    const projection = await queryEconomyProjection(ledgerService, executor, ctx, economy.walletLedgerId, WALLET_BALANCE_PROJECTION, {
        Currency: economy.currencyCode
    })
    return toFiniteNumber(projection.rows[0]?.Amount) ?? 0
}

export const computeCargo = async (
    ledgerService: RuntimeLedgerService,
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig,
    policy: ProductRuntimeEconomyPolicy
): Promise<EconomyCargo> => {
    const projection = await queryEconomyProjection(ledgerService, executor, ctx, economy.inventoryLedgerId, STOCK_BALANCE_PROJECTION, {})
    const rawCargo = projection.rows.flatMap((row) => {
        const code = typeof row.NomenclatureCode === 'string' ? row.NomenclatureCode.trim() : ''
        return code ? [{ nomenclatureCode: code, quantity: toFiniteNumber(row.Quantity) ?? 0 }] : []
    })
    const nomenclatureRows = await loadNomenclatureRowsByCode(executor, ctx, economy, [
        ...new Set(rawCargo.map((row) => row.nomenclatureCode))
    ])
    const rowByCode = new Map(nomenclatureRows.map((row) => [row.code, row]))
    for (const code of new Set(rawCargo.map((row) => row.nomenclatureCode))) {
        if (!rowByCode.has(code)) {
            // A cargo fact without a matching Nomenclature row is data corruption — fail closed.
            throwEconomyFailure('ECONOMY_UNKNOWN_NOMENCLATURE', `Nomenclature ${code} referenced by cargo facts is missing`)
        }
    }
    const summary = policy.summarizeCargo(
        rawCargo.map((row) => ({
            ...row,
            massPerUnitKg: rowByCode.get(row.nomenclatureCode)?.massPerUnit ?? 0
        }))
    )
    const entries: EconomyCargoEntry[] = summary.quantities.map((quantity) => {
        const nomenclature = rowByCode.get(quantity.nomenclatureCode)
        if (!nomenclature) {
            throwEconomyFailure(
                'ECONOMY_UNKNOWN_NOMENCLATURE',
                `Nomenclature ${quantity.nomenclatureCode} referenced by cargo facts is missing`
            )
        }
        return {
            nomenclatureCode: nomenclature.code,
            nomenclatureName: nomenclature.name,
            quantity: quantity.quantity,
            unit: policy.resolveNomenclatureUnit(nomenclature.code, nomenclature.unit),
            massKg: quantity.massKg
        }
    })
    return { entries, usedKg: summary.usedKg, quantityByCode: new Map(Object.entries(summary.quantityByCode)) }
}

export const buildMarketEntries = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    economy: EconomyResolvedConfig,
    policy: ProductRuntimeEconomyPolicy
): Promise<EconomySummary['market']> => {
    const rows = await loadNomenclatureRowsByCode(executor, ctx, economy, [...policy.marketNomenclatureCodes])
    const result = policy.buildMarketEntries(
        rows.map(({ code, name, unit }) => ({ code, name, unit })),
        Object.fromEntries(economy.priceByConstant)
    )
    return unwrapProductRuntimeEconomyPolicyResult(result, (code) => throwEconomyPolicyFailure(code, 'The station market is disabled'))
}

// ---------------------------------------------------------------------------
// D2 station proximity via the read-only flight room bridge
// ---------------------------------------------------------------------------

export const resolveStationProximity = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    applicationId: string,
    economy: EconomyResolvedConfig,
    policy: ProductRuntimeEconomyPolicy
): Promise<StationProximity> => {
    const flight = await describeFlightContext(applicationId, ctx.userId, ctx.currentWorkspaceId)
    if (!flight) return { atStation: false, stationName: null, stationId: null, marketEnabled: null }

    const withinRadius = flight.stations
        .filter((station) => policy.isWithinMarketRadius(flight.position, [station.position], economy.marketRadiusMeters))
        .map((station) => station.id)
    if (withinRadius.length === 0) return { atStation: false, stationName: null, stationId: null, marketEnabled: null }

    let stationRow = await loadStationRowByIds(executor, ctx, economy, withinRadius)
    if (!stationRow) {
        const mmoommStore = createMmoommDomainStore({
            executor,
            schemaName: ctx.schemaName,
            workspaceId: ctx.currentWorkspaceId,
            workspacesEnabled: ctx.workspacesEnabled,
            actorId: ctx.userId
        })
        const hasWorldStation = await hasNearbyMmoommOperationsStationInWorld({
            store: mmoommStore,
            actorId: ctx.userId,
            flight,
            marketRadiusMeters: economy.marketRadiusMeters,
            isWithinMarketRadius: policy.isWithinMarketRadius
        })
        if (!hasWorldStation) return { atStation: false, stationName: null, stationId: null, marketEnabled: null }

        // The room bridge reports scene-object ids that do not map to
        // FlightStation rows. Bind the one MVP market row only after verifying
        // a public operations station in the actor's saved world matches the
        // authoritative scene position.
        stationRow = await loadFirstStationRow(executor, ctx, economy)
    }
    if (!stationRow) {
        // No station row seeded: refuse the trade rather than write a dangling REF.
        return { atStation: false, stationName: null, stationId: null, marketEnabled: null }
    }
    return {
        atStation: true,
        stationName: stationRow.name,
        stationId: stationRow.id,
        marketEnabled: stationRow.marketEnabled
    }
}

// ---------------------------------------------------------------------------
// Recent operations (ownerOnly-scoped, last 5)
// ---------------------------------------------------------------------------

export const buildRecentOperations = async (executor: DbExecutor, ctx: RuntimeSchemaContext, economy: EconomyResolvedConfig) => {
    const typeAttr = requireAttr(economy.operation, 'OperationType')
    const quantityAttr = requireAttr(economy.operation, 'Quantity')
    const priceAttr = findRuntimeAttrByFieldKey(economy.operation.attrs, 'UnitPrice')
    const totalPriceAttr = findRuntimeAttrByFieldKey(economy.operation.attrs, 'TotalPrice')
    const occurredAttr = findRuntimeAttrByFieldKey(economy.operation.attrs, 'OccurredAt')
    const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(economy.operation.table_name)}`

    const values: unknown[] = []
    const accessClause = await buildRuntimeRecordAccessClause({
        manager: executor,
        schemaIdent: ctx.schemaIdent,
        currentWorkspaceId: ctx.currentWorkspaceId,
        currentUserId: ctx.userId,
        permissions: ctx.permissions,
        objectCodename: resolveRuntimeCodenameText(economy.operation.codename),
        attrs: economy.operation.attrs,
        config: economy.operation.config,
        outerRowIdSql: `${dataTableIdent}.id`,
        values,
        minimumAccessLevel: 'read'
    })
    // Belt-and-braces user isolation: runtimeRecordAccess ownerOnly is config-driven,
    // so the summary never relies on it alone — the creator column is a platform
    // system column stamped on every insert.
    const ownerClause = `_upl_created_by = $${values.length + 1}`
    values.push(ctx.userId)

    const whereSql = [buildEconomyActiveCondition(ctx, economy.operation), accessClause, ownerClause]
        .filter((clause): clause is string => typeof clause === 'string' && clause.length > 0)
        .join(' AND ')
    const limitParamIndex = values.length + 1
    values.push(RECENT_OPERATIONS_LIMIT)

    const priceSelect =
        priceAttr && IDENTIFIER_REGEX.test(priceAttr.column_name)
            ? `${quoteIdentifier(priceAttr.column_name)} AS unit_price`
            : 'NULL AS unit_price'
    // TotalPrice is the server-stamped monetary magnitude (M4) — the operation
    // feed reports it so the StarterGrant shows its real credited amount
    // instead of a zero-valued price x quantity product.
    const totalPriceSelect =
        totalPriceAttr && IDENTIFIER_REGEX.test(totalPriceAttr.column_name)
            ? `${quoteIdentifier(totalPriceAttr.column_name)} AS total_price`
            : 'NULL AS total_price'
    const occurredSelect =
        occurredAttr && IDENTIFIER_REGEX.test(occurredAttr.column_name)
            ? `${quoteIdentifier(occurredAttr.column_name)} AS occurred_at`
            : 'NULL AS occurred_at'
    const rows = (await executor.query(
        `
      SELECT id,
             ${quoteIdentifier(typeAttr.column_name)} AS operation_type,
             ${quoteIdentifier(quantityAttr.column_name)} AS quantity,
             ${priceSelect},
             ${totalPriceSelect},
             ${occurredSelect},
             _upl_created_at
      FROM ${dataTableIdent}
      WHERE ${whereSql}
      ORDER BY _upl_created_at DESC, id DESC
      LIMIT $${limitParamIndex}
    `,
        values
    )) as Array<{
        id: string
        operation_type: unknown
        quantity: unknown
        unit_price: unknown
        total_price: unknown
        occurred_at: unknown
        _upl_created_at: unknown
    }>

    const typeIds = rows
        .map((row) => (typeof row.operation_type === 'string' ? row.operation_type : null))
        .filter((id): id is string => Boolean(id))
    const typeLabels = await resolveEnumValueLabels(executor, ctx.schemaIdent, typeIds)

    const toIsoTimestamp = (value: unknown): string | null => {
        if (value instanceof Date) return value.toISOString()
        if (typeof value === 'string' && value.trim().length > 0) return value
        return null
    }

    return rows.map((row) => {
        const quantity = toFiniteNumber(row.quantity) ?? 0
        const unitPrice = toFiniteNumber(row.unit_price) ?? 0
        // Prefer the server-stamped monetary magnitude; the price x quantity
        // product is the fallback for schemas authored before TotalPrice.
        const total = toFiniteNumber(row.total_price) ?? quantity * unitPrice
        const occurredAt = toIsoTimestamp(row.occurred_at) ?? toIsoTimestamp(row._upl_created_at) ?? new Date(0).toISOString()
        return {
            id: String(row.id),
            type: (typeof row.operation_type === 'string' ? typeLabels.get(row.operation_type) : undefined) ?? '',
            quantity,
            total,
            occurredAt
        }
    })
}

// ---------------------------------------------------------------------------
// Mining belt machinery (mining plan B2, TZ DOC-2026-006 §7/§9)
// ---------------------------------------------------------------------------

export const REQUIRED_MINING_CONSTANT_CODES = [
    'MiningRadiusMeters',
    'MiningCooldownMs',
    'ChunksPerHitMin',
    'ChunksPerHitMax',
    'ChunkMassMinKg',
    'ChunkMassMaxKg',
    'ChunkMassSkew',
    'ChunkVisualLifetimeMs',
    'MiningStatePollMs'
] as const

export type MiningConstants = {
    miningRadiusMeters: number
    miningCooldownMs: number
    chunksPerHitMin: number
    chunksPerHitMax: number
    chunkMassMinKg: number
    chunkMassMaxKg: number
    chunkMassSkew: number
    chunkVisualLifetimeMs: number
    statePollMs: number
}

export type MiningResolvedConfig = {
    constants: MiningConstants
    asteroid: EconomyCollection
    /** Resolved `_app_values` UUID of the `Depleted` enumeration value — REF columns store value ids, never text. */
    depletedValueId: string
}

export type AsteroidRuntimeRow = {
    rowId: string
    code: string
    name: string
    resourceCode: string
    position: { x: number; y: number; z: number }
    scale: number
    totalQuantityKg: number
    remainingQuantityKg: number
    status: 'Active' | 'Depleted'
    statusValueId: string | null
    visualVariant: number
    chunkMinKg: number | null
    chunkMaxKg: number | null
}

const MINING_STATUS_VALUES = new Set(['Active', 'Depleted'])

const resolveMiningConstants = async (executor: DbExecutor, ctx: RuntimeSchemaContext): Promise<MiningConstants> => {
    const allConstants = await loadApplicationRuntimeConstants(executor, ctx.schemaName)
    const groupRows = (await executor.query(
        `
      SELECT id
      FROM ${ctx.schemaIdent}._app_objects
      WHERE kind = 'set'
        AND ${runtimeCodenameTextSql('codename')} = $1
        AND _upl_deleted = false
        AND _app_deleted = false
      LIMIT 1
    `,
        [MINING_CONSTANTS_SET_CODE]
    )) as Array<{ id: string }>

    const groupId = groupRows[0]?.id
    if (!groupId) throwEconomyFailure('MINING_POSTING_FAILED', 'Mining constants set is not configured')

    const constants = new Map<string, unknown>()
    for (const constant of allConstants) {
        if (constant.groupId === groupId) constants.set(constant.codenameText, constant.value)
    }
    for (const requiredCode of REQUIRED_MINING_CONSTANT_CODES) {
        if (!constants.has(requiredCode)) {
            throwEconomyFailure('MINING_POSTING_FAILED', `Mining constant ${requiredCode} is not configured`)
        }
    }

    const resolved: MiningConstants = {
        miningRadiusMeters: readNumberConstant(constants, 'MiningRadiusMeters'),
        miningCooldownMs: readNumberConstant(constants, 'MiningCooldownMs'),
        chunksPerHitMin: readNumberConstant(constants, 'ChunksPerHitMin'),
        chunksPerHitMax: readNumberConstant(constants, 'ChunksPerHitMax'),
        chunkMassMinKg: readNumberConstant(constants, 'ChunkMassMinKg'),
        chunkMassMaxKg: readNumberConstant(constants, 'ChunkMassMaxKg'),
        chunkMassSkew: readNumberConstant(constants, 'ChunkMassSkew'),
        chunkVisualLifetimeMs: readNumberConstant(constants, 'ChunkVisualLifetimeMs'),
        statePollMs: readNumberConstant(constants, 'MiningStatePollMs')
    }
    return resolved
}

/**
 * Resolves the mining belt config: `MiningConstants` values (fail-closed), the
 * `Asteroid` object collection with its attrs, and the `Depleted` enum REF
 * value id (REF columns store `_app_values` UUIDs — a missing value must fail
 * closed rather than NULL the status on depletion).
 */
export const resolveMiningConfig = async (executor: DbExecutor, ctx: RuntimeSchemaContext): Promise<MiningResolvedConfig> => {
    const [constants, asteroid] = await Promise.all([
        resolveMiningConstants(executor, ctx),
        resolveEconomyObjectCollection(executor, ctx.schemaIdent, ASTEROID_ENTITY_CODE)
    ])

    const statusAttr = requireAttr(asteroid, 'Status')
    if (typeof statusAttr.target_object_id !== 'string') {
        throwEconomyFailure('MINING_POSTING_FAILED', 'Asteroid Status field does not reference an enumeration')
    }
    const depletedValueId = await resolveEconomyEnumValueId(executor, ctx.schemaIdent, statusAttr.target_object_id, 'Depleted')
    if (!depletedValueId) throwEconomyFailure('MINING_POSTING_FAILED', 'AsteroidStatus value Depleted is not configured')

    return { constants, asteroid, depletedValueId }
}

const buildAsteroidRow = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    mining: MiningResolvedConfig,
    policy: ProductRuntimeEconomyPolicy,
    row: Record<string, unknown>
): Promise<AsteroidRuntimeRow | null> => {
    const code = resolveRowText(row.code_value).trim()
    if (!code) return null
    const statusValueId = typeof row.status_value === 'string' ? row.status_value : null
    const labels = statusValueId ? await resolveEnumValueLabels(executor, ctx.schemaIdent, [statusValueId]) : new Map<string, string>()
    const statusLabel = statusValueId ? labels.get(statusValueId) ?? '' : ''
    if (!MINING_STATUS_VALUES.has(statusLabel)) {
        // Corrupt status REF (unknown enumeration value) — fail closed instead
        // of rendering an unknown belt state.
        throwEconomyFailure('MINING_POSTING_FAILED', 'Asteroid status value is not recognized')
    }
    const position = {
        x: toFiniteNumber(row.position_x) ?? 0,
        y: toFiniteNumber(row.position_y) ?? 0,
        z: toFiniteNumber(row.position_z) ?? 0
    }
    return {
        rowId: String(row.id),
        code,
        name: resolveRowText(row.name_value) || code,
        resourceCode: resolveRowText(row.resource_code_value).trim() || policy.defaultMiningResourceCode,
        position,
        scale: toFiniteNumber(row.scale_value) ?? 0,
        totalQuantityKg: toFiniteNumber(row.total_quantity) ?? 0,
        remainingQuantityKg: Math.max(0, toFiniteNumber(row.remaining_quantity) ?? 0),
        status: statusLabel as 'Active' | 'Depleted',
        statusValueId,
        visualVariant: Math.round(toFiniteNumber(row.visual_variant) ?? 0),
        chunkMinKg: toFiniteNumber(row.chunk_min_kg),
        chunkMaxKg: toFiniteNumber(row.chunk_max_kg)
    }
}

const buildAsteroidSelectList = (mining: MiningResolvedConfig): string => {
    const select = (codename: string, alias: string) => `${quoteIdentifier(requireAttr(mining.asteroid, codename).column_name)} AS ${alias}`
    return [
        select('Code', 'code_value'),
        select('Name', 'name_value'),
        select('ResourceCode', 'resource_code_value'),
        select('PositionX', 'position_x'),
        select('PositionY', 'position_y'),
        select('PositionZ', 'position_z'),
        select('Scale', 'scale_value'),
        select('TotalQuantityKg', 'total_quantity'),
        select('RemainingQuantityKg', 'remaining_quantity'),
        select('Status', 'status_value'),
        select('VisualVariant', 'visual_variant'),
        select('ChunkMinKg', 'chunk_min_kg'),
        select('ChunkMaxKg', 'chunk_max_kg')
    ].join(',\n             ')
}

/** Belt snapshot rows for `GET mining/state` — remainders rounded to 0.1 kg (TZ §8.1). */
export const loadAsteroidStateRows = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    mining: MiningResolvedConfig,
    policy: ProductRuntimeEconomyPolicy
): Promise<EconomyAsteroidState[]> => {
    const rows = (await executor.query(
        `
      SELECT id,
             ${buildAsteroidSelectList(mining)}
      FROM ${ctx.schemaIdent}.${quoteIdentifier(mining.asteroid.table_name)}
      WHERE ${buildEconomyActiveCondition(ctx, mining.asteroid)}
    `,
        []
    )) as Array<Record<string, unknown>>

    const asteroids: EconomyAsteroidState[] = []
    for (const row of rows) {
        const asteroidRow = await buildAsteroidRow(executor, ctx, mining, policy, row)
        if (!asteroidRow) continue
        asteroids.push(
            economyAsteroidStateSchema.parse({
                code: asteroidRow.code,
                name: asteroidRow.name,
                resourceCode: asteroidRow.resourceCode,
                position: asteroidRow.position,
                scale: asteroidRow.scale,
                totalQuantityKg: asteroidRow.totalQuantityKg,
                remainingQuantityKg: policy.roundMiningMass(asteroidRow.remainingQuantityKg),
                status: asteroidRow.status,
                visualVariant: asteroidRow.visualVariant
            })
        )
    }
    return asteroids
}

/**
 * Loads ONE asteroid row FOR UPDATE inside the fire transaction (TZ §9.4 step
 * 1). Duplicate `Code` rows are an authoring error — the pick is deterministic
 * (`ORDER BY id LIMIT 1`) and duplicates fail closed at the service boundary.
 */
export const loadAsteroidByCodeForUpdate = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    mining: MiningResolvedConfig,
    code: string,
    policy: ProductRuntimeEconomyPolicy
): Promise<AsteroidRuntimeRow | null> => {
    const codeAttr = requireAttr(mining.asteroid, 'Code')
    const rows = (await executor.query(
        `
      SELECT id,
             ${buildAsteroidSelectList(mining)}
      FROM ${ctx.schemaIdent}.${quoteIdentifier(mining.asteroid.table_name)}
      WHERE ${buildEconomyActiveCondition(ctx, mining.asteroid)}
        AND ${quoteIdentifier(codeAttr.column_name)} = $1
      ORDER BY id
      LIMIT 1
      FOR UPDATE
    `,
        [code]
    )) as Array<Record<string, unknown>>

    const row = rows[0]
    if (!row) return null
    return buildAsteroidRow(executor, ctx, mining, policy, row)
}

/**
 * Per-user cooldown (mining TZ §9.5): the advisory lock serializes the user's
 * own fires, then the latest Mine operation is checked against
 * `MiningCooldownMs`. The query deliberately omits the active-row condition —
 * soft-deleted Mine rows still count, so deleting rows cannot bypass the
 * cooldown (mirrors the StarterGrant once-only rationale).
 */
export const lockAndReadLastMiningTimestamp = async (
    executor: DbExecutor,
    ctx: RuntimeSchemaContext,
    applicationId: string,
    economy: EconomyResolvedConfig,
    policy: ProductRuntimeEconomyPolicy
): Promise<number | null> => {
    await acquireAdvisoryXactLock(executor, `mining:${applicationId}:${ctx.userId}`)
    const kindAttr = requireAttr(economy.operation, 'OperationKind') // STRING component → physical TEXT column
    const occurredAttr = requireAttr(economy.operation, 'OccurredAt') // DATE+'datetime' → physical TIMESTAMPTZ
    const dataTableIdent = `${ctx.schemaIdent}.${quoteIdentifier(economy.operation.table_name)}`
    const rows = (await executor.query(
        `
        SELECT ${quoteIdentifier(occurredAttr.column_name)} AS occurred_at
      FROM ${dataTableIdent}
      WHERE _upl_created_by = $1
        AND ${quoteIdentifier(kindAttr.column_name)} = $2
      ORDER BY ${quoteIdentifier(occurredAttr.column_name)} DESC NULLS LAST
      LIMIT 1
    `,
        [ctx.userId, policy.miningOperationKind]
    )) as Array<{ occurred_at: unknown }>
    const occurredAt = rows[0]?.occurred_at
    if (occurredAt === undefined || occurredAt === null) return null
    const timestampMs = occurredAt instanceof Date ? occurredAt.getTime() : new Date(String(occurredAt)).getTime()
    return Number.isFinite(timestampMs) ? timestampMs : Number.NaN
}
