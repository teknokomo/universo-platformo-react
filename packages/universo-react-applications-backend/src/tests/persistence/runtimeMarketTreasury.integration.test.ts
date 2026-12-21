import type { Knex } from 'knex'
import { createKnexExecutor, qColumn, qSchema, qSchemaTable } from '@universo-react/database'
import { generateUuidV7 } from '@universo-react/utils'
import {
    appendRuntimeOrganizationTreasuryMovement,
    getRuntimeOrganizationTreasuryBalance
} from '../../persistence/runtimeOrganizationTreasuryStore'
import {
    appendRuntimeMmoommOrganizationMarketMovement,
    readRuntimeMmoommOrganizationMarketInventory
} from '../../services/runtimeMmoommInventoryLedger'
import { appendRuntimeMmoommWalletMovement, readRuntimeMmoommWalletBalanceUnits } from '../../services/runtimeMmoommWalletLedger'
import { createMmoommDomainStore } from '../../persistence/runtimeMmoommDomainStore'
import { executeMmoommMarketOrderCommand } from '../../services/runtimeMmoommMarketOrderCommandService'
import { executeOrganizationTreasuryCommand } from '../../services/runtimeMmoommOrganizationTreasuryCommands'
import type { MmoommCommandPolicy } from '../../services/runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, ParsedMmoommRuntimeCommand } from '../../services/runtimeMmoommCommandTypes'
import {
    marketPolicyCommandFingerprint,
    sameMarketPolicyValue,
    type MarketPolicyAccountScope,
    type MarketPolicyCommand,
    type MarketPolicyState
} from '../../services/runtimeMmoommMarketOrderBookValidation'
import {
    createIntegrationKnex,
    describeIntegration,
    insertCommittedApplication,
    waitForLockWait
} from './applicationBotBindings.integrationSupport'

const schemaName = `app_${generateUuidV7().replaceAll('-', '')}`
let applicationId = generateUuidV7()
const sellerOrganizationId = generateUuidV7()
const buyerOrganizationId = generateUuidV7()
const sellerActorId = generateUuidV7()
const buyerActorId = generateUuidV7()
const depositOperationId = generateUuidV7()
const buyerOrderOperationId = generateUuidV7()
const sellerOrderOperationId = generateUuidV7()
const buyerSeedOperationId = generateUuidV7()

const CURRENCY_CODE = 'CREDITS'
const MARKET_CODE = 'SOL'
const ITEM_CODE = 'ORE'
const PRICE_UNITS = 1_000
const TRADE_QUANTITY = 2
const DEPOSIT_MINOR_UNITS = 1_500
const BUYER_OPENING_MINOR_UNITS = 10_000
const SELLER_OPENING_WALLET_MINOR_UNITS = 5_000
const SELLER_OPENING_ITEM_QUANTITY = 5
const TEST_NOW_MS = 1_800_000_000_000

const SYSTEM_COLUMNS = `
    _upl_created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    _upl_created_by UUID NULL,
    _upl_updated_at TIMESTAMPTZ NULL DEFAULT now(),
    _upl_updated_by UUID NULL,
    _upl_version INTEGER NOT NULL DEFAULT 1,
    _upl_locked BOOLEAN NOT NULL DEFAULT false,
    _upl_archived BOOLEAN NOT NULL DEFAULT false,
    _upl_deleted BOOLEAN NOT NULL DEFAULT false,
    _app_archived BOOLEAN NOT NULL DEFAULT false,
    _app_deleted BOOLEAN NOT NULL DEFAULT false,
    _app_deleted_at TIMESTAMPTZ NULL,
    _app_deleted_by UUID NULL,
    workspace_id UUID NULL
`

type FixtureField = readonly [codename: string, columnName: string, dataType: 'DATE' | 'NUMBER' | 'REF' | 'STRING']
type DomainObjectFixture = Readonly<{ codename: string; tableName: string; fields: readonly FixtureField[] }>

const domainObjects: readonly DomainObjectFixture[] = [
    {
        codename: 'MmoommOrganization',
        tableName: 'obj_mmoomm_organization',
        fields: [
            ['Name', 'name', 'STRING'],
            ['Description', 'description', 'STRING'],
            ['OwnerUserId', 'owner_user_id', 'STRING'],
            ['Revision', 'revision', 'NUMBER'],
            ['StorageCapacityUnits', 'storage_capacity_units', 'NUMBER'],
            ['MaximumMembers', 'maximum_members', 'NUMBER'],
            ['MaximumPendingInvitations', 'maximum_pending_invitations', 'NUMBER'],
            ['InvitationLifetimeMs', 'invitation_lifetime_ms', 'NUMBER'],
            ['CreatedAtMs', 'created_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'MmoommOrganizationMember',
        tableName: 'obj_mmoomm_organization_member',
        fields: [
            ['OrganizationId', 'organization_id', 'REF'],
            ['UserId', 'user_id', 'STRING'],
            ['Role', 'role', 'STRING'],
            ['Status', 'status', 'STRING'],
            ['JoinedAtMs', 'joined_at_ms', 'NUMBER'],
            ['RemovedAtMs', 'removed_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'MmoommOrganizationInvitation',
        tableName: 'obj_mmoomm_organization_invitation',
        fields: [
            ['OrganizationId', 'organization_id', 'REF'],
            ['InvitedUserId', 'invited_user_id', 'STRING'],
            ['InvitedByUserId', 'invited_by_user_id', 'STRING'],
            ['Role', 'role', 'STRING'],
            ['Status', 'status', 'STRING'],
            ['CreatedAtMs', 'created_at_ms', 'NUMBER'],
            ['ExpiresAtMs', 'expires_at_ms', 'NUMBER'],
            ['AcceptedAtMs', 'accepted_at_ms', 'NUMBER'],
            ['RevokedAtMs', 'revoked_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'MmoommOrganizationStorageItem',
        tableName: 'obj_mmoomm_organization_storage_item',
        fields: [
            ['OrganizationId', 'organization_id', 'REF'],
            ['ItemDefinitionId', 'item_definition_id', 'REF'],
            ['ResourceCode', 'resource_code', 'STRING'],
            ['UnitCode', 'unit_code', 'STRING'],
            ['Quantity', 'quantity', 'NUMBER'],
            ['Revision', 'revision', 'NUMBER'],
            ['UpdatedAtMs', 'updated_at_ms', 'NUMBER']
        ]
    },
    {
        codename: 'MmoommItemDefinition',
        tableName: 'obj_mmoomm_item_definition',
        fields: [
            ['Code', 'code', 'STRING'],
            ['NameEn', 'name_en', 'STRING'],
            ['NameRu', 'name_ru', 'STRING'],
            ['UnitCode', 'unit_code', 'STRING']
        ]
    }
]

const codenameEnvelope = (content: string): string => JSON.stringify({ _primary: 'en', locales: { en: { content } } })

const ledgerCapabilities = {
    capabilities: { dataSchema: { enabled: true }, physicalTable: { enabled: true }, ledgerSchema: { enabled: true } }
}

const walletLedgerConfig = {
    ...ledgerCapabilities,
    ledger: {
        sourcePolicy: 'registrar',
        registrarKinds: ['object'],
        mutationPolicy: 'appendOnly',
        fieldRoles: [
            { fieldCodename: 'WalletKey', role: 'dimension' },
            { fieldCodename: 'Currency', role: 'dimension' },
            { fieldCodename: 'OccurredAt', role: 'dimension' },
            { fieldCodename: 'SourceObjectId', role: 'dimension' },
            { fieldCodename: 'SourceRowId', role: 'dimension' },
            { fieldCodename: 'SourceLineId', role: 'dimension' },
            { fieldCodename: 'Amount', role: 'resource', aggregate: 'sum', required: true }
        ],
        projections: [{ codename: 'walletBalance', kind: 'balance', dimensions: ['WalletKey', 'Currency'], resources: ['Amount'] }],
        idempotency: { keyFields: ['SourceObjectId', 'SourceRowId', 'SourceLineId'] }
    }
}

const inventoryLedgerConfig = {
    ...ledgerCapabilities,
    ledger: {
        sourcePolicy: 'registrar',
        registrarKinds: ['object'],
        mutationPolicy: 'appendOnly',
        fieldRoles: [
            { fieldCodename: 'OwnerKey', role: 'dimension' },
            { fieldCodename: 'StationCode', role: 'dimension' },
            { fieldCodename: 'NomenclatureCode', role: 'dimension' },
            { fieldCodename: 'OccurredAt', role: 'dimension' },
            { fieldCodename: 'SourceObjectId', role: 'dimension' },
            { fieldCodename: 'SourceRowId', role: 'dimension' },
            { fieldCodename: 'SourceLineId', role: 'dimension' },
            { fieldCodename: 'Quantity', role: 'resource', aggregate: 'sum', required: true },
            { fieldCodename: 'Cost', role: 'resource', aggregate: 'sum' }
        ],
        projections: [
            { codename: 'stockBalance', kind: 'balance', dimensions: ['OwnerKey', 'NomenclatureCode'], resources: ['Quantity', 'Cost'] },
            {
                codename: 'stockByStation',
                kind: 'balance',
                dimensions: ['OwnerKey', 'StationCode', 'NomenclatureCode'],
                resources: ['Quantity', 'Cost']
            }
        ],
        idempotency: { keyFields: ['SourceObjectId', 'SourceRowId', 'SourceLineId'] }
    }
}

const sqlTypeFor = (dataType: FixtureField[2]): string => {
    if (dataType === 'DATE') return 'TIMESTAMPTZ'
    if (dataType === 'NUMBER') return 'NUMERIC'
    if (dataType === 'REF') return 'UUID'
    return 'TEXT'
}

const insertObjectMetadata = async (
    db: Knex,
    input: { codename: string; kind: string; tableName: string | null; config?: Record<string, unknown> }
): Promise<string> => {
    const objectId = generateUuidV7()
    await db.raw(
        `INSERT INTO ${qSchemaTable(schemaName, '_app_objects')} (id, kind, codename, table_name, config)
         VALUES (?, ?, ?::jsonb, ?, ?::jsonb)`,
        [objectId, input.kind, codenameEnvelope(input.codename), input.tableName, JSON.stringify(input.config ?? {})]
    )
    return objectId
}

const insertComponentMetadata = async (db: Knex, objectId: string, fields: readonly FixtureField[]): Promise<void> => {
    for (const [codename, columnName, dataType] of fields) {
        await db.raw(
            `INSERT INTO ${qSchemaTable(schemaName, '_app_components')} (id, object_id, codename, column_name, data_type)
             VALUES (?, ?, ?::jsonb, ?, ?)`,
            [generateUuidV7(), objectId, codenameEnvelope(codename), columnName, dataType]
        )
    }
}

const createFixtureSchema = async (db: Knex): Promise<void> => {
    await db.raw(`CREATE SCHEMA ${qSchema(schemaName)}`)
    await db.raw(`
        CREATE TABLE ${qSchemaTable(schemaName, '_app_objects')} (
            id UUID PRIMARY KEY,
            kind VARCHAR(40) NOT NULL,
            codename JSONB NOT NULL,
            table_name VARCHAR(255) NULL,
            presentation JSONB NOT NULL DEFAULT '{}'::jsonb,
            config JSONB NOT NULL DEFAULT '{}'::jsonb,
            ${SYSTEM_COLUMNS}
        )
    `)
    await db.raw(`
        CREATE TABLE ${qSchemaTable(schemaName, '_app_components')} (
            id UUID PRIMARY KEY,
            object_id UUID NOT NULL,
            parent_component_id UUID NULL,
            codename JSONB NOT NULL,
            column_name VARCHAR(255) NOT NULL,
            data_type VARCHAR(40) NOT NULL,
            is_required BOOLEAN NOT NULL DEFAULT false,
            validation_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
            target_object_id UUID NULL,
            target_object_kind VARCHAR(40) NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            ${SYSTEM_COLUMNS}
        )
    `)
    await db.raw(`
        CREATE TABLE ${qSchemaTable(schemaName, '_app_constants')} (
            id UUID PRIMARY KEY,
            group_id UUID NOT NULL,
            codename JSONB NOT NULL,
            data_type VARCHAR(40) NOT NULL,
            value_json JSONB NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            ${SYSTEM_COLUMNS}
        )
    `)

    for (const object of domainObjects) {
        const businessColumns = object.fields
            .map(([, columnName, dataType]) => `${qColumn(columnName)} ${sqlTypeFor(dataType)} NULL`)
            .join(',\n')
        await db.raw(`
            CREATE TABLE ${qSchemaTable(schemaName, object.tableName)} (
                id UUID PRIMARY KEY,
                ${businessColumns},
                ${SYSTEM_COLUMNS}
            )
        `)
    }

    await db.raw(`
        CREATE TABLE ${qSchemaTable(schemaName, 'led_wallet')} (
            id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
            wallet_key TEXT NOT NULL,
            currency TEXT NOT NULL,
            amount NUMERIC NOT NULL,
            occurred_at TIMESTAMPTZ NULL,
            source_object_id TEXT NULL,
            source_row_id TEXT NULL,
            source_line_id TEXT NULL,
            _app_reversal_of_fact_id UUID NULL,
            ${SYSTEM_COLUMNS}
        )
    `)
    await db.raw(`
        CREATE TABLE ${qSchemaTable(schemaName, 'led_inventory')} (
            id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
            owner_key TEXT NOT NULL,
            station_code TEXT NOT NULL,
            nomenclature_code TEXT NOT NULL,
            quantity NUMERIC NOT NULL,
            cost NUMERIC NULL,
            occurred_at TIMESTAMPTZ NULL,
            source_object_id TEXT NULL,
            source_row_id TEXT NULL,
            source_line_id TEXT NULL,
            _app_reversal_of_fact_id UUID NULL,
            ${SYSTEM_COLUMNS}
        )
    `)

    for (const object of domainObjects) {
        const objectId = await insertObjectMetadata(db, { codename: object.codename, kind: 'object', tableName: object.tableName })
        await insertComponentMetadata(db, objectId, object.fields)
    }
    const constantsSetId = await insertObjectMetadata(db, { codename: 'EconomyConstants', kind: 'set', tableName: null })
    await db.raw(
        `INSERT INTO ${qSchemaTable(schemaName, '_app_constants')} (id, group_id, codename, data_type, value_json)
         VALUES (?, ?, ?::jsonb, 'string', ?::jsonb)`,
        [generateUuidV7(), constantsSetId, codenameEnvelope('CurrencyCode'), JSON.stringify(CURRENCY_CODE)]
    )

    const walletFields: readonly FixtureField[] = [
        ['WalletKey', 'wallet_key', 'STRING'],
        ['Currency', 'currency', 'STRING'],
        ['Amount', 'amount', 'NUMBER'],
        ['OccurredAt', 'occurred_at', 'DATE'],
        ['SourceObjectId', 'source_object_id', 'STRING'],
        ['SourceRowId', 'source_row_id', 'STRING'],
        ['SourceLineId', 'source_line_id', 'STRING']
    ]
    const inventoryFields: readonly FixtureField[] = [
        ['OwnerKey', 'owner_key', 'STRING'],
        ['StationCode', 'station_code', 'STRING'],
        ['NomenclatureCode', 'nomenclature_code', 'STRING'],
        ['Quantity', 'quantity', 'NUMBER'],
        ['Cost', 'cost', 'NUMBER'],
        ['OccurredAt', 'occurred_at', 'DATE'],
        ['SourceObjectId', 'source_object_id', 'STRING'],
        ['SourceRowId', 'source_row_id', 'STRING'],
        ['SourceLineId', 'source_line_id', 'STRING']
    ]
    const walletLedgerId = await insertObjectMetadata(db, {
        codename: 'WalletLedger',
        kind: 'ledger',
        tableName: 'led_wallet',
        config: walletLedgerConfig
    })
    const inventoryLedgerId = await insertObjectMetadata(db, {
        codename: 'InventoryLedger',
        kind: 'ledger',
        tableName: 'led_inventory',
        config: inventoryLedgerConfig
    })
    await insertComponentMetadata(db, walletLedgerId, walletFields)
    await insertComponentMetadata(db, inventoryLedgerId, inventoryFields)
}

const insertOrganizationFixture = async (db: Knex, organizationId: string, actorId: string, name: string): Promise<void> => {
    await db.raw(
        `INSERT INTO ${qSchemaTable(schemaName, 'obj_mmoomm_organization')} (
            id, name, description, owner_user_id, revision, storage_capacity_units, maximum_members,
            maximum_pending_invitations, invitation_lifetime_ms, created_at_ms, _upl_created_by
         ) VALUES (?, ?, '', ?, 1, 100000, 100, 50, 86400000, ?, ?)`,
        [organizationId, name, actorId, TEST_NOW_MS, actorId]
    )
    await db.raw(
        `INSERT INTO ${qSchemaTable(schemaName, 'obj_mmoomm_organization_member')} (
            id, organization_id, user_id, role, status, joined_at_ms, _upl_created_by
         ) VALUES (?, ?, ?, 'owner', 'active', ?, ?)`,
        [generateUuidV7(), organizationId, actorId, TEST_NOW_MS, actorId]
    )
}

const createContext = (actorId: string): MmoommRuntimeCommandContext => ({
    applicationId,
    schemaName,
    actorId,
    workspaceId: null,
    workspacesEnabled: false,
    runtimeScopeId: 'runtime-market-treasury-integration'
})

const sellerContext = () => createContext(sellerActorId)
const buyerContext = () => createContext(buyerActorId)

const organizationScope = (organizationId: string) => ({
    applicationId,
    workspaceId: null,
    organizationId,
    currencyCode: CURRENCY_CODE
})

type TestPolicyInput = Readonly<{
    state: MarketPolicyState
    command: MarketPolicyCommand
    trusted: Readonly<{
        accountScope: MarketPolicyAccountScope
        nowMs: number
        newOrderId?: string
        availableMoneyUnits?: number
        availableItemQuantity?: number
    }>
}>

type TestPolicyOperation = Readonly<{
    operationId: string
    accountScope: MarketPolicyAccountScope
    fingerprint: string
    result: Record<string, unknown>
    occurredAtMs: number
    revision: number
}>

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Supplies one fixed adapter transition so this test covers host SQL effects, not product matching policy. */
const testMarketPolicy = {
    createEmptyMmoommOrderBookState: (bookScopeKey: string): MarketPolicyState => ({
        bookScopeKey,
        revision: 0,
        nextSequence: 1,
        lastTransitionAtMs: null,
        orders: [],
        operations: []
    }),
    transitionMmoommOrderBook: (rawInput: unknown): unknown => {
        if (!isRecord(rawInput) || !isRecord(rawInput.trusted)) return { ok: false, code: 'UNSUPPORTED_TEST_CASE' }
        const input = rawInput as unknown as TestPolicyInput
        const { state, command, trusted } = input
        const fingerprint = marketPolicyCommandFingerprint(command)
        const previous = state.operations.find(
            (operation): operation is TestPolicyOperation => isRecord(operation) && operation.operationId === command.operationId
        )
        if (previous) {
            if (previous.fingerprint !== fingerprint || !sameMarketPolicyValue(previous.accountScope, trusted.accountScope)) {
                return { ok: false, code: 'OPERATION_ID_CONFLICT' }
            }
            return { ok: true, state, result: previous.result, changed: false, replayed: true, hostCommands: [] }
        }
        if (command.type !== 'place' || !trusted.newOrderId) return { ok: false, code: 'UNSUPPORTED_TEST_CASE' }

        const orderId = trusted.newOrderId
        const reserveEffect =
            command.side === 'buy'
                ? {
                      type: 'reserve_buy_money',
                      orderId,
                      accountScope: trusted.accountScope,
                      amountUnits: command.quantity * command.limitPriceUnits
                  }
                : {
                      type: 'reserve_sell_items',
                      orderId,
                      accountScope: trusted.accountScope,
                      itemCode: command.itemCode,
                      quantity: command.quantity
                  }

        let result: Record<string, unknown>
        let orders: MarketPolicyState['orders']
        let effects: Array<Record<string, unknown>> = [reserveEffect]

        if (command.side === 'buy' && state.orders.length === 0) {
            if ((trusted.availableMoneyUnits ?? 0) < command.quantity * command.limitPriceUnits) {
                return { ok: false, code: 'INSUFFICIENT_FUNDS' }
            }
            result = {
                type: 'place',
                operationId: command.operationId,
                orderId,
                status: 'open',
                filledQuantity: 0,
                remainingQuantity: command.quantity,
                fills: [],
                releasedMoneyUnits: 0
            }
            orders = [
                {
                    orderId,
                    accountScope: trusted.accountScope,
                    side: 'buy',
                    itemCode: command.itemCode,
                    originalQuantity: command.quantity,
                    remainingQuantity: command.quantity,
                    limitPriceUnits: command.limitPriceUnits,
                    createdAtMs: trusted.nowMs,
                    sequence: state.nextSequence
                }
            ]
        } else if (command.side === 'buy' && state.orders.length === 1) {
            const maker = state.orders[0]
            if (
                maker.side !== 'sell' ||
                maker.itemCode !== command.itemCode ||
                maker.limitPriceUnits > command.limitPriceUnits ||
                maker.remainingQuantity !== command.quantity ||
                sameMarketPolicyValue(maker.accountScope, trusted.accountScope) ||
                (trusted.availableMoneyUnits ?? 0) < command.quantity * command.limitPriceUnits
            ) {
                return { ok: false, code: 'UNSUPPORTED_TEST_CASE' }
            }
            const totalPriceUnits = command.quantity * maker.limitPriceUnits
            const fill = {
                restingOrderId: maker.orderId,
                quantity: command.quantity,
                priceUnits: maker.limitPriceUnits,
                totalPriceUnits
            }
            const settlement = {
                type: 'settle_fill',
                makerOrderId: maker.orderId,
                takerOrderId: orderId,
                buyerAccountScope: trusted.accountScope,
                sellerAccountScope: maker.accountScope,
                itemCode: command.itemCode,
                quantity: command.quantity,
                priceUnits: maker.limitPriceUnits,
                totalPriceUnits,
                buyerEscrowDebitUnits: totalPriceUnits,
                buyerRefundUnits: command.quantity * command.limitPriceUnits - totalPriceUnits
            }
            result = {
                type: 'place',
                operationId: command.operationId,
                orderId,
                status: 'filled',
                filledQuantity: command.quantity,
                remainingQuantity: 0,
                fills: [fill],
                releasedMoneyUnits: command.quantity * command.limitPriceUnits - totalPriceUnits
            }
            orders = []
            effects = [reserveEffect, settlement]
        } else if (command.side === 'sell' && state.orders.length === 0) {
            if ((trusted.availableItemQuantity ?? 0) < command.quantity) {
                return { ok: false, code: 'INSUFFICIENT_ITEMS' }
            }
            result = {
                type: 'place',
                operationId: command.operationId,
                orderId,
                status: 'open',
                filledQuantity: 0,
                remainingQuantity: command.quantity,
                fills: [],
                releasedMoneyUnits: 0
            }
            orders = [
                {
                    orderId,
                    accountScope: trusted.accountScope,
                    side: 'sell',
                    itemCode: command.itemCode,
                    originalQuantity: command.quantity,
                    remainingQuantity: command.quantity,
                    limitPriceUnits: command.limitPriceUnits,
                    createdAtMs: trusted.nowMs,
                    sequence: state.nextSequence
                }
            ]
        } else if (command.side === 'sell' && state.orders.length === 1) {
            const maker = state.orders[0]
            if (
                maker.side !== 'buy' ||
                maker.itemCode !== command.itemCode ||
                maker.limitPriceUnits < command.limitPriceUnits ||
                maker.remainingQuantity !== command.quantity ||
                sameMarketPolicyValue(maker.accountScope, trusted.accountScope) ||
                (trusted.availableItemQuantity ?? 0) < command.quantity
            ) {
                return { ok: false, code: 'UNSUPPORTED_TEST_CASE' }
            }
            const totalPriceUnits = command.quantity * maker.limitPriceUnits
            const fill = {
                restingOrderId: maker.orderId,
                quantity: command.quantity,
                priceUnits: maker.limitPriceUnits,
                totalPriceUnits
            }
            const settlement = {
                type: 'settle_fill',
                makerOrderId: maker.orderId,
                takerOrderId: orderId,
                buyerAccountScope: maker.accountScope,
                sellerAccountScope: trusted.accountScope,
                itemCode: command.itemCode,
                quantity: command.quantity,
                priceUnits: maker.limitPriceUnits,
                totalPriceUnits,
                buyerEscrowDebitUnits: totalPriceUnits,
                buyerRefundUnits: 0
            }
            result = {
                type: 'place',
                operationId: command.operationId,
                orderId,
                status: 'filled',
                filledQuantity: command.quantity,
                remainingQuantity: 0,
                fills: [fill],
                releasedMoneyUnits: 0
            }
            orders = []
            effects = [reserveEffect, settlement]
        } else {
            return { ok: false, code: 'UNSUPPORTED_TEST_CASE' }
        }

        const revision = state.revision + 1
        const nextState: MarketPolicyState = {
            bookScopeKey: state.bookScopeKey,
            revision,
            nextSequence: state.nextSequence + 1,
            lastTransitionAtMs: trusted.nowMs,
            orders: [...orders].sort((left, right) => left.orderId.localeCompare(right.orderId)),
            operations: [
                ...state.operations,
                {
                    operationId: command.operationId,
                    accountScope: trusted.accountScope,
                    fingerprint,
                    result,
                    occurredAtMs: trusted.nowMs,
                    revision
                }
            ]
        }
        return {
            ok: true,
            state: nextState,
            result,
            changed: true,
            replayed: false,
            hostCommands: [{ type: 'compare_and_set_order_book', expectedRevision: state.revision, nextState, effects }]
        }
    }
} as unknown as MmoommCommandPolicy

const makeMarketCommand = (operationId: string, payload: Record<string, unknown>): ParsedMmoommRuntimeCommand => ({
    contractVersion: 1,
    operationId,
    scope: 'runtime',
    commandName: 'mmoomm.market.order.place',
    payload
})

const executeMarketPlacement = (
    executor: ReturnType<typeof createKnexExecutor>,
    context: MmoommRuntimeCommandContext,
    operationId: string,
    payload: Record<string, unknown>,
    nowMs: number
) =>
    executeMmoommMarketOrderCommand({
        executor,
        context,
        policy: testMarketPolicy,
        command: makeMarketCommand(operationId, payload),
        payload,
        nowMs
    })

const executeTreasuryMutation = (
    executor: ReturnType<typeof createKnexExecutor>,
    context: MmoommRuntimeCommandContext,
    operationId: string,
    organizationId: string,
    movement: 'deposit' | 'withdraw',
    amountMinorUnits: number,
    nowMs: number
) => {
    const commandName = movement === 'deposit' ? 'mmoomm.organization.treasury.deposit' : 'mmoomm.organization.treasury.withdraw'
    return executeOrganizationTreasuryCommand({
        executor,
        store: createMmoommDomainStore({
            executor,
            schemaName,
            workspaceId: null,
            workspacesEnabled: false,
            actorId: context.actorId
        }),
        context,
        operationId,
        commandName,
        payload: { organizationId, amountMinorUnits },
        nowMs
    })
}

const executeTreasuryDeposit = (
    executor: ReturnType<typeof createKnexExecutor>,
    context: MmoommRuntimeCommandContext,
    operationId: string,
    organizationId: string,
    nowMs: number
) => executeTreasuryMutation(executor, context, operationId, organizationId, 'deposit', DEPOSIT_MINOR_UNITS, nowMs)

const runCommittedTransaction = async <T>(db: Knex, work: (executor: ReturnType<typeof createKnexExecutor>) => Promise<T>): Promise<T> => {
    return createKnexExecutor(db).transaction(work)
}

const createDeferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } => {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise
        reject = rejectPromise
    })
    return { promise, resolve, reject }
}

const readScopedWalletBalance = (executor: ReturnType<typeof createKnexExecutor>, actorId: string) =>
    readRuntimeMmoommWalletBalanceUnits({ executor, applicationId, schemaName, actorId, workspaceId: null }, CURRENCY_CODE)

const readScopedMarketItems = (executor: ReturnType<typeof createKnexExecutor>, actorId: string, organizationId: string) =>
    readRuntimeMmoommOrganizationMarketInventory(
        { executor, applicationId, schemaName, actorId, workspaceId: null },
        organizationId,
        MARKET_CODE
    )

const cleanupFixture = async (db: Knex): Promise<void> => {
    await db.transaction(async (trx) => {
        // Treasury movements are intentionally immutable; this transaction-local setting only bypasses triggers while deleting this test's scoped rows.
        await trx.raw(`SET LOCAL session_replication_role = 'replica'`)
        await trx.raw(`DELETE FROM ${qSchemaTable('applications', 'obj_runtime_market_fills')} WHERE application_id = ?`, [applicationId])
        await trx.raw(`DELETE FROM ${qSchemaTable('applications', 'obj_runtime_market_order_events')} WHERE application_id = ?`, [
            applicationId
        ])
        await trx.raw(`DELETE FROM ${qSchemaTable('applications', 'obj_runtime_market_orders')} WHERE application_id = ?`, [applicationId])
        await trx.raw(`DELETE FROM ${qSchemaTable('applications', 'obj_runtime_market_book_states')} WHERE application_id = ?`, [
            applicationId
        ])
        await trx.raw(
            `DELETE FROM ${qSchemaTable('applications', 'obj_runtime_organization_treasury_movements')} WHERE application_id = ?`,
            [applicationId]
        )
        await trx.raw(
            `DELETE FROM ${qSchemaTable('applications', 'obj_runtime_organization_treasury_accounts')} WHERE application_id = ?`,
            [applicationId]
        )
        await trx.raw(`DELETE FROM ${qSchemaTable('applications', 'obj_applications')} WHERE id = ?`, [applicationId])
        await trx.raw(`DROP SCHEMA IF EXISTS ${qSchema(schemaName)} CASCADE`)
    })
}

describeIntegration('runtime market and organization treasury PostgreSQL integration', () => {
    jest.setTimeout(30_000)
    let knex: Knex | undefined

    beforeAll(async () => {
        knex = await createIntegrationKnex()
        applicationId = await insertCommittedApplication(knex)
        await createFixtureSchema(knex)
        await insertOrganizationFixture(knex, sellerOrganizationId, sellerActorId, 'Seller organization')
        await insertOrganizationFixture(knex, buyerOrganizationId, buyerActorId, 'Buyer organization')
        await knex.raw(
            `INSERT INTO ${qSchemaTable(schemaName, 'obj_mmoomm_item_definition')} (id, code, name_en, name_ru, unit_code)
             VALUES (?, ?, ?, ?, ?)`,
            [generateUuidV7(), ITEM_CODE, 'Ore', 'Руда', 'unit']
        )
    })

    afterAll(async () => {
        if (!knex) return
        try {
            await cleanupFixture(knex)
        } finally {
            await knex.destroy()
        }
    })

    it('settles a market order across a real treasury deposit lock wait without duplicate scoped effects', async () => {
        if (!knex) throw new Error('PostgreSQL integration connection was not initialized')
        const executor = createKnexExecutor(knex)
        const sellerWalletContext = {
            executor,
            applicationId,
            schemaName,
            actorId: sellerActorId,
            workspaceId: null
        }
        await appendRuntimeMmoommWalletMovement(sellerWalletContext, {
            walletUserId: sellerActorId,
            currencyCode: CURRENCY_CODE,
            amountUnits: SELLER_OPENING_WALLET_MINOR_UNITS,
            sourceObjectId: 'integration-fixture',
            sourceRowId: 'seller-opening-wallet',
            sourceLineId: 'opening-balance',
            occurredAtMs: TEST_NOW_MS - 1_000
        })
        await appendRuntimeMmoommOrganizationMarketMovement(sellerWalletContext, sellerOrganizationId, MARKET_CODE, {
            itemCode: ITEM_CODE,
            quantityDelta: SELLER_OPENING_ITEM_QUANTITY,
            sourceObjectId: 'integration-fixture',
            sourceRowId: 'seller-opening-inventory',
            sourceLineId: 'opening-stock',
            occurredAtMs: TEST_NOW_MS - 1_000
        })
        await appendRuntimeOrganizationTreasuryMovement(executor, {
            scope: organizationScope(buyerOrganizationId),
            operationId: buyerSeedOperationId,
            actorUserId: buyerActorId,
            kind: 'credit',
            amountMinorUnits: String(BUYER_OPENING_MINOR_UNITS)
        })

        const buyerPayload = {
            accountType: 'organization',
            organizationId: buyerOrganizationId,
            side: 'buy',
            itemCode: ITEM_CODE,
            quantity: TRADE_QUANTITY,
            limitPriceUnits: PRICE_UNITS
        }
        const buyerPlacement = await runCommittedTransaction(knex, (txExecutor) =>
            executeMarketPlacement(txExecutor, buyerContext(), buyerOrderOperationId, buyerPayload, TEST_NOW_MS)
        )
        expect(buyerPlacement.response).toMatchObject({ status: 'open', filledQuantity: 0, remainingQuantity: TRADE_QUANTITY })
        const buyerOrderId = (buyerPlacement.response as { orderId: string }).orderId
        expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(buyerOrganizationId))).toBe('8000')

        const depositReady = createDeferred<{
            pid: number
            result: Awaited<ReturnType<typeof executeTreasuryDeposit>>
        }>()
        const releaseDeposit = createDeferred<boolean>()
        let depositOutcomePromise: Promise<{ value: Awaited<ReturnType<typeof executeTreasuryDeposit>> } | { error: unknown }> | undefined
        let marketOutcomePromise: Promise<{ value: Awaited<ReturnType<typeof executeMarketPlacement>> } | { error: unknown }> | undefined
        let marketSettled = false
        let sellerOrderId: string | undefined

        try {
            depositOutcomePromise = executor
                .transaction(async (depositExecutor) => {
                    const pidRows = await depositExecutor.query<{ pid: number | string }>(`SELECT pg_backend_pid() AS pid`)
                    const depositPid = Number(pidRows[0]?.pid)
                    try {
                        const result = await executeTreasuryDeposit(
                            depositExecutor,
                            sellerContext(),
                            depositOperationId,
                            sellerOrganizationId,
                            TEST_NOW_MS + 1
                        )
                        expect(result?.response).toMatchObject({ movement: 'deposit', balanceMinorUnits: String(DEPOSIT_MINOR_UNITS) })
                        depositReady.resolve({ pid: depositPid, result })
                        if (!(await releaseDeposit.promise)) throw new Error('Treasury deposit concurrency gate was cancelled')
                        return result
                    } catch (error) {
                        depositReady.reject(error)
                        throw error
                    }
                })
                .then(
                    (value) => ({ value }),
                    (error: unknown) => ({ error })
                )

            const deposit = await depositReady.promise
            const depositPid = deposit.pid
            const treasuryLockKey = JSON.stringify([
                'runtime-organization-treasury',
                applicationId,
                'global',
                sellerOrganizationId,
                CURRENCY_CODE
            ])
            const depositLockProbe = await knex.raw(`SELECT pg_try_advisory_xact_lock(hashtextextended(?::text, 0)) AS acquired`, [
                treasuryLockKey
            ])
            expect(depositLockProbe.rows[0]?.acquired).toBe(false)

            const marketPidReady = createDeferred<number>()
            const sellerPayload = {
                accountType: 'organization',
                organizationId: sellerOrganizationId,
                side: 'sell',
                itemCode: ITEM_CODE,
                quantity: TRADE_QUANTITY,
                limitPriceUnits: PRICE_UNITS
            }
            marketOutcomePromise = executor
                .transaction(async (marketExecutor) => {
                    await marketExecutor.query(`SET LOCAL lock_timeout = '10s'`)
                    const pidRows = await marketExecutor.query<{ pid: number | string }>(`SELECT pg_backend_pid() AS pid`)
                    marketPidReady.resolve(Number(pidRows[0]?.pid))
                    return executeMarketPlacement(marketExecutor, sellerContext(), sellerOrderOperationId, sellerPayload, TEST_NOW_MS + 2)
                })
                .then(
                    (value) => {
                        marketSettled = true
                        return { value }
                    },
                    (error: unknown) => {
                        marketSettled = true
                        marketPidReady.reject(error)
                        return { error }
                    }
                )

            const marketPid = await marketPidReady.promise
            if (!(await waitForLockWait(knex, marketPid))) {
                const activityResult = await knex.raw(
                    `SELECT state, wait_event_type, wait_event, backend_xid::text AS backend_xid
                       FROM pg_stat_activity
                      WHERE pid = ?`,
                    [marketPid]
                )
                const activity = activityResult.rows[0]
                if (marketSettled && marketOutcomePromise) {
                    const settled = await marketOutcomePromise
                    if ('error' in settled) {
                        const message = settled.error instanceof Error ? settled.error.message : String(settled.error)
                        throw new Error(`Market command failed before waiting on treasury lock: ${message}`)
                    }
                    throw new Error(`Market command completed before waiting on treasury lock: ${JSON.stringify(settled.value.response)}`)
                }
                throw new Error(
                    `Market command did not wait on the held treasury lock: pid=${marketPid}, activity=${JSON.stringify(activity ?? null)}`
                )
            }
            const blockingResult = await knex.raw(`SELECT ?::integer = ANY(pg_blocking_pids(?::integer)) AS blocked_by_deposit`, [
                depositPid,
                marketPid
            ])
            expect(blockingResult.rows[0]?.blocked_by_deposit).toBe(true)
            releaseDeposit.resolve(true)

            const depositOutcome = await depositOutcomePromise
            if ('error' in depositOutcome) throw depositOutcome.error

            const marketOutcome = await marketOutcomePromise
            if ('error' in marketOutcome) throw marketOutcome.error
            expect(marketOutcome.value.response).toMatchObject({
                status: 'filled',
                filledQuantity: TRADE_QUANTITY,
                remainingQuantity: 0,
                fills: [{ restingOrderId: buyerOrderId, quantity: TRADE_QUANTITY, priceUnits: PRICE_UNITS }]
            })
            sellerOrderId = (marketOutcome.value.response as { orderId: string }).orderId
        } finally {
            releaseDeposit.resolve(false)
            if (depositOutcomePromise) await Promise.allSettled([depositOutcomePromise])
            if (marketOutcomePromise) await Promise.allSettled([marketOutcomePromise])
        }

        if (!sellerOrderId) throw new Error('Market settlement did not create its taker order')

        const replayedDeposit = await runCommittedTransaction(knex, (txExecutor) =>
            executeTreasuryDeposit(txExecutor, sellerContext(), depositOperationId, sellerOrganizationId, TEST_NOW_MS + 3)
        )
        expect(replayedDeposit?.response).toMatchObject({ movement: 'deposit' })

        const sellerPayload = {
            accountType: 'organization',
            organizationId: sellerOrganizationId,
            side: 'sell',
            itemCode: ITEM_CODE,
            quantity: TRADE_QUANTITY,
            limitPriceUnits: PRICE_UNITS
        }
        const replayedSellerOrder = await runCommittedTransaction(knex, (txExecutor) =>
            executeMarketPlacement(txExecutor, sellerContext(), sellerOrderOperationId, sellerPayload, TEST_NOW_MS + 4)
        )
        expect(replayedSellerOrder.response).toMatchObject({ replayed: true, orderId: sellerOrderId })

        const replayedBuyerOrder = await runCommittedTransaction(knex, (txExecutor) =>
            executeMarketPlacement(txExecutor, buyerContext(), buyerOrderOperationId, buyerPayload, TEST_NOW_MS + 5)
        )
        expect(replayedBuyerOrder.response).toMatchObject({ replayed: true, orderId: buyerOrderId })

        expect(await readScopedWalletBalance(executor, sellerActorId)).toBe(3_500)
        expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(sellerOrganizationId))).toBe('3500')
        expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(buyerOrganizationId))).toBe('8000')
        expect(await readScopedMarketItems(executor, sellerActorId, sellerOrganizationId)).toMatchObject({ [ITEM_CODE]: 3 })
        expect(await readScopedMarketItems(executor, sellerActorId, buyerOrganizationId)).toMatchObject({ [ITEM_CODE]: TRADE_QUANTITY })

        const treasuryRows = await knex.raw(
            `SELECT operation_id::text AS "operationId", organization_id::text AS "organizationId", kind, amount_minor_units::text AS "amountMinorUnits"
               FROM ${qSchemaTable('applications', 'obj_runtime_organization_treasury_movements')}
              WHERE application_id = ?
              ORDER BY organization_id, operation_id`,
            [applicationId]
        )
        expect(treasuryRows.rows).toHaveLength(4)
        expect(new Set(treasuryRows.rows.map((row: { operationId: string }) => row.operationId)).size).toBe(4)
        expect(
            treasuryRows.rows.filter(
                (row: { operationId: string; organizationId: string; kind: string; amountMinorUnits: string }) =>
                    row.operationId === depositOperationId &&
                    row.organizationId === sellerOrganizationId &&
                    row.kind === 'credit' &&
                    row.amountMinorUnits === String(DEPOSIT_MINOR_UNITS)
            )
        ).toHaveLength(1)

        const walletDepositFacts = await knex.raw(
            `SELECT id
               FROM ${qSchemaTable(schemaName, 'led_wallet')}
              WHERE wallet_key = ?
                AND currency = ?
                AND source_object_id = 'mmoomm:organization-treasury'
                AND source_row_id = ?
                AND source_line_id = 'treasury:member-deposit'
                AND _upl_deleted = false
                AND _app_deleted = false`,
            [sellerActorId, CURRENCY_CODE, depositOperationId]
        )
        expect(walletDepositFacts.rows).toHaveLength(1)

        const marketInventoryFacts = await knex.raw(
            `SELECT source_line_id AS "sourceLineId", quantity::text AS quantity
               FROM ${qSchemaTable(schemaName, 'led_inventory')}
              WHERE source_object_id = 'MMOOMMMarketOrderBook'
                AND source_row_id = ?
                AND _upl_deleted = false
                AND _app_deleted = false
              ORDER BY source_line_id`,
            [sellerOrderOperationId]
        )
        expect(marketInventoryFacts.rows).toHaveLength(2)
        expect(new Set(marketInventoryFacts.rows.map((row: { sourceLineId: string }) => row.sourceLineId)).size).toBe(2)

        const orders = await knex.raw(
            `SELECT id::text AS id, status, remaining_quantity::text AS "remainingQuantity"
               FROM ${qSchemaTable('applications', 'obj_runtime_market_orders')}
              WHERE application_id = ?
              ORDER BY id`,
            [applicationId]
        )
        expect(orders.rows).toHaveLength(2)
        expect(orders.rows).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ id: buyerOrderId, status: 'filled', remainingQuantity: '0' }),
                expect.objectContaining({ id: sellerOrderId, status: 'filled', remainingQuantity: '0' })
            ])
        )

        const fills = await knex.raw(
            `SELECT maker_order_id::text AS "makerOrderId", taker_order_id::text AS "takerOrderId",
                    price_minor_units::text AS price, quantity::text AS quantity
               FROM ${qSchemaTable('applications', 'obj_runtime_market_fills')}
              WHERE application_id = ?`,
            [applicationId]
        )
        expect(fills.rows).toEqual([
            { makerOrderId: buyerOrderId, takerOrderId: sellerOrderId, price: String(PRICE_UNITS), quantity: String(TRADE_QUANTITY) }
        ])

        const orderEvents = await knex.raw(
            `SELECT id
               FROM ${qSchemaTable('applications', 'obj_runtime_market_order_events')}
              WHERE application_id = ?`,
            [applicationId]
        )
        expect(orderEvents.rows).toHaveLength(3)

        const bookState = await knex.raw(
            `SELECT revision::text AS revision, state
               FROM ${qSchemaTable('applications', 'obj_runtime_market_book_states')}
              WHERE application_id = ? AND market_code = ? AND asset_code = 'ALL' AND currency_code = ?`,
            [applicationId, MARKET_CODE, CURRENCY_CODE]
        )
        expect(bookState.rows).toHaveLength(1)
        expect(bookState.rows[0].revision).toBe('2')
        expect(bookState.rows[0].state.orders).toEqual([])

        const withdrawalOperationId = generateUuidV7()
        const withdrawal = await runCommittedTransaction(knex, (txExecutor) =>
            executeTreasuryMutation(
                txExecutor,
                sellerContext(),
                withdrawalOperationId,
                sellerOrganizationId,
                'withdraw',
                500,
                TEST_NOW_MS + 6
            )
        )
        expect(withdrawal?.response).toMatchObject({
            movement: 'withdrawal',
            amountMinorUnits: '500',
            balanceMinorUnits: '3000',
            playerWalletBalanceMinorUnits: '4000',
            operationId: withdrawalOperationId
        })

        const rollbackOperationId = generateUuidV7()
        await expect(
            runCommittedTransaction(knex, async (txExecutor) => {
                const rolledBackWithdrawal = await executeTreasuryMutation(
                    txExecutor,
                    sellerContext(),
                    rollbackOperationId,
                    sellerOrganizationId,
                    'withdraw',
                    250,
                    TEST_NOW_MS + 7
                )
                expect(rolledBackWithdrawal?.response).toMatchObject({ movement: 'withdrawal', balanceMinorUnits: '2750' })
                throw new Error('force outer runtime transaction rollback')
            })
        ).rejects.toThrow('force outer runtime transaction rollback')
        expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(sellerOrganizationId))).toBe('3000')
        expect(await readScopedWalletBalance(executor, sellerActorId)).toBe(4_000)

        const insufficientWithdrawalOperationId = generateUuidV7()
        await expect(
            runCommittedTransaction(knex, (txExecutor) =>
                executeTreasuryMutation(
                    txExecutor,
                    sellerContext(),
                    insufficientWithdrawalOperationId,
                    sellerOrganizationId,
                    'withdraw',
                    3_001,
                    TEST_NOW_MS + 8
                )
            )
        ).rejects.toMatchObject({ statusCode: 409 })
        expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(sellerOrganizationId))).toBe('3000')
        expect(await readScopedWalletBalance(executor, sellerActorId)).toBe(4_000)

        const concurrentWithdrawalOperationId = generateUuidV7()
        const concurrentDepositOperationId = generateUuidV7()
        const withdrawalReady = createDeferred<{
            pid: number
            result: Awaited<ReturnType<typeof executeTreasuryMutation>>
        }>()
        const releaseWithdrawal = createDeferred<boolean>()
        let withdrawalOutcomePromise:
            | Promise<{ value: Awaited<ReturnType<typeof executeTreasuryMutation>> } | { error: unknown }>
            | undefined
        let concurrentDepositOutcomePromise:
            | Promise<{ value: Awaited<ReturnType<typeof executeTreasuryMutation>> } | { error: unknown }>
            | undefined

        try {
            withdrawalOutcomePromise = executor
                .transaction(async (txExecutor) => {
                    const pidRows = await txExecutor.query<{ pid: number | string }>(`SELECT pg_backend_pid() AS pid`)
                    const pid = Number(pidRows[0]?.pid)
                    try {
                        const result = await executeTreasuryMutation(
                            txExecutor,
                            sellerContext(),
                            concurrentWithdrawalOperationId,
                            sellerOrganizationId,
                            'withdraw',
                            400,
                            TEST_NOW_MS + 9
                        )
                        withdrawalReady.resolve({ pid, result })
                        if (!(await releaseWithdrawal.promise)) throw new Error('Treasury withdrawal concurrency gate was cancelled')
                        return result
                    } catch (error) {
                        withdrawalReady.reject(error)
                        throw error
                    }
                })
                .then(
                    (value) => ({ value }),
                    (error: unknown) => ({ error })
                )

            const withdrawalLock = await withdrawalReady.promise
            const depositPidReady = createDeferred<number>()
            concurrentDepositOutcomePromise = executor
                .transaction(async (txExecutor) => {
                    await txExecutor.query(`SET LOCAL lock_timeout = '10s'`)
                    const pidRows = await txExecutor.query<{ pid: number | string }>(`SELECT pg_backend_pid() AS pid`)
                    const pid = Number(pidRows[0]?.pid)
                    depositPidReady.resolve(pid)
                    return executeTreasuryMutation(
                        txExecutor,
                        sellerContext(),
                        concurrentDepositOperationId,
                        sellerOrganizationId,
                        'deposit',
                        100,
                        TEST_NOW_MS + 10
                    )
                })
                .then(
                    (value) => ({ value }),
                    (error: unknown) => ({ error })
                )

            const depositPid = await depositPidReady.promise
            if (!(await waitForLockWait(knex, depositPid))) {
                throw new Error(`Concurrent treasury deposit did not wait for withdrawal locks (pid=${depositPid})`)
            }
            const blockingResult = await knex.raw(`SELECT ?::integer = ANY(pg_blocking_pids(?::integer)) AS blocked_by_withdrawal`, [
                withdrawalLock.pid,
                depositPid
            ])
            expect(blockingResult.rows[0]?.blocked_by_withdrawal).toBe(true)
            releaseWithdrawal.resolve(true)

            const [withdrawalOutcome, depositOutcome] = await Promise.all([withdrawalOutcomePromise, concurrentDepositOutcomePromise])
            if ('error' in withdrawalOutcome) throw withdrawalOutcome.error
            if ('error' in depositOutcome) throw depositOutcome.error
            expect(withdrawalOutcome.value?.response).toMatchObject({ movement: 'withdrawal', balanceMinorUnits: '2600' })
            expect(depositOutcome.value?.response).toMatchObject({ movement: 'deposit', balanceMinorUnits: '2700' })
        } finally {
            releaseWithdrawal.resolve(false)
            if (withdrawalOutcomePromise) await Promise.allSettled([withdrawalOutcomePromise])
            if (concurrentDepositOutcomePromise) await Promise.allSettled([concurrentDepositOutcomePromise])
        }

        expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(sellerOrganizationId))).toBe('2700')
        expect(await readScopedWalletBalance(executor, sellerActorId)).toBe(4_300)

        const withdrawalMovements = await knex.raw(
            `SELECT operation_id::text AS "operationId", kind, amount_minor_units::text AS "amountMinorUnits"
               FROM ${qSchemaTable('applications', 'obj_runtime_organization_treasury_movements')}
              WHERE application_id = ? AND organization_id = ? AND operation_id = ANY(?::uuid[])
              ORDER BY operation_id`,
            [applicationId, sellerOrganizationId, [withdrawalOperationId, concurrentWithdrawalOperationId, concurrentDepositOperationId]]
        )
        expect(withdrawalMovements.rows).toEqual(
            expect.arrayContaining([
                { operationId: withdrawalOperationId, kind: 'debit', amountMinorUnits: '500' },
                { operationId: concurrentWithdrawalOperationId, kind: 'debit', amountMinorUnits: '400' },
                { operationId: concurrentDepositOperationId, kind: 'credit', amountMinorUnits: '100' }
            ])
        )
        expect(withdrawalMovements.rows).toHaveLength(3)

        const rollbackTreasuryRows = await knex.raw(
            `SELECT id
               FROM ${qSchemaTable('applications', 'obj_runtime_organization_treasury_movements')}
              WHERE application_id = ? AND organization_id = ? AND operation_id = ?`,
            [applicationId, sellerOrganizationId, rollbackOperationId]
        )
        const rollbackWalletRows = await knex.raw(
            `SELECT id
               FROM ${qSchemaTable(schemaName, 'led_wallet')}
              WHERE wallet_key = ? AND currency = ? AND source_object_id = 'mmoomm:organization-treasury'
                AND source_row_id = ? AND source_line_id = 'treasury:member-withdrawal'
                AND _upl_deleted = false AND _app_deleted = false`,
            [sellerActorId, CURRENCY_CODE, rollbackOperationId]
        )
        expect(rollbackTreasuryRows.rows).toHaveLength(0)
        expect(rollbackWalletRows.rows).toHaveLength(0)

        const persistedWithdrawalWalletRows = await knex.raw(
            `SELECT amount::text AS amount
               FROM ${qSchemaTable(schemaName, 'led_wallet')}
              WHERE wallet_key = ? AND currency = ? AND source_object_id = 'mmoomm:organization-treasury'
                AND source_row_id = ? AND source_line_id = 'treasury:member-withdrawal'
                AND _upl_deleted = false AND _app_deleted = false`,
            [sellerActorId, CURRENCY_CODE, withdrawalOperationId]
        )
        expect(persistedWithdrawalWalletRows.rows).toEqual([{ amount: '0.5' }])

        const restingAskOperationId = generateUuidV7()
        const restingAsk = await runCommittedTransaction(knex, (txExecutor) =>
            executeMarketPlacement(
                txExecutor,
                sellerContext(),
                restingAskOperationId,
                {
                    accountType: 'organization',
                    organizationId: sellerOrganizationId,
                    side: 'sell',
                    itemCode: ITEM_CODE,
                    quantity: 1,
                    limitPriceUnits: PRICE_UNITS
                },
                TEST_NOW_MS + 11
            )
        )
        expect(restingAsk.response).toMatchObject({ status: 'open', filledQuantity: 0, remainingQuantity: 1 })
        const restingAskOrderId = (restingAsk.response as { orderId: string }).orderId
        expect(restingAskOrderId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu)

        const concurrentBuyerOperationIds = [generateUuidV7(), generateUuidV7()] as const
        const concurrentBuyerPayload = {
            accountType: 'organization',
            organizationId: buyerOrganizationId,
            side: 'buy',
            itemCode: ITEM_CODE,
            quantity: 1,
            limitPriceUnits: PRICE_UNITS
        }
        const marketBookLockKey = JSON.stringify(['runtime-market-book', applicationId, null, MARKET_CODE, 'ALL', CURRENCY_CODE])
        const marketLockReady = createDeferred<number>()
        const releaseMarketLock = createDeferred<boolean>()
        let marketLockOutcomePromise: Promise<{ value: unknown } | { error: unknown }> | undefined
        const concurrentBuyerAttempts: Array<{
            pidReady: ReturnType<typeof createDeferred<number>>
            outcomePromise: Promise<{ value: Awaited<ReturnType<typeof executeMarketPlacement>> } | { error: unknown }>
        }> = []
        const marketObserverKnex = await createIntegrationKnex()

        try {
            marketLockOutcomePromise = executor
                .transaction(async (lockExecutor) => {
                    const pidRows = await lockExecutor.query<{ pid: number | string }>(`SELECT pg_backend_pid() AS pid`)
                    const lockOwnerPid = Number(pidRows[0]?.pid)
                    try {
                        await lockExecutor.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [marketBookLockKey])
                        marketLockReady.resolve(lockOwnerPid)
                        if (!(await releaseMarketLock.promise)) throw new Error('Market concurrency lock gate was cancelled')
                    } catch (error) {
                        marketLockReady.reject(error)
                        throw error
                    }
                })
                .then(
                    (value) => ({ value }),
                    (error: unknown) => ({ error })
                )

            const marketLockOwnerPid = await marketLockReady.promise
            for (const operationId of concurrentBuyerOperationIds) {
                const pidReady = createDeferred<number>()
                const outcomePromise = executor
                    .transaction(async (txExecutor) => {
                        await txExecutor.query(`SET LOCAL lock_timeout = '10s'`)
                        const pidRows = await txExecutor.query<{ pid: number | string }>(`SELECT pg_backend_pid() AS pid`)
                        const pid = Number(pidRows[0]?.pid)
                        pidReady.resolve(pid)
                        return executeMarketPlacement(txExecutor, buyerContext(), operationId, concurrentBuyerPayload, TEST_NOW_MS + 12)
                    })
                    .then(
                        (value) => ({ value }),
                        (error: unknown) => {
                            pidReady.reject(error)
                            return { error }
                        }
                    )
                concurrentBuyerAttempts.push({ pidReady, outcomePromise })
            }

            const competingPids = await Promise.all(concurrentBuyerAttempts.map((attempt) => attempt.pidReady.promise))
            expect(new Set(competingPids).size).toBe(2)
            for (const pid of competingPids) {
                expect(await waitForLockWait(marketObserverKnex, pid)).toBe(true)
                const blockingResult = await marketObserverKnex.raw(
                    `SELECT ?::integer = ANY(pg_blocking_pids(?::integer)) AS blocked_by_market_lock`,
                    [marketLockOwnerPid, pid]
                )
                expect(blockingResult.rows[0]?.blocked_by_market_lock).toBe(true)
            }
            releaseMarketLock.resolve(true)

            const outcomes = await Promise.all(concurrentBuyerAttempts.map((attempt) => attempt.outcomePromise))
            for (const outcome of outcomes) if ('error' in outcome) throw outcome.error
            const buyerResults = outcomes.map((outcome) => (outcome as { value: Awaited<ReturnType<typeof executeMarketPlacement>> }).value)
            const buyerResponses = buyerResults.map((result) => result.response as Record<string, unknown>)
            expect(new Set(buyerResponses.map((result) => result.operationId)).size).toBe(2)
            const filledBuyerResponse = buyerResponses.find((result) => result.status === 'filled')
            const openBuyerResponse = buyerResponses.find((result) => result.status === 'open')
            expect(filledBuyerResponse).toMatchObject({
                status: 'filled',
                filledQuantity: 1,
                remainingQuantity: 0,
                fills: [{ restingOrderId: restingAskOrderId, quantity: 1, priceUnits: PRICE_UNITS, totalPriceUnits: PRICE_UNITS }]
            })
            expect(openBuyerResponse).toMatchObject({ status: 'open', filledQuantity: 0, remainingQuantity: 1, fills: [] })
            expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(buyerOrganizationId))).toBe('6000')
            expect(await getRuntimeOrganizationTreasuryBalance(executor, organizationScope(sellerOrganizationId))).toBe('3700')
            expect(await readScopedMarketItems(executor, sellerActorId, sellerOrganizationId)).toMatchObject({ [ITEM_CODE]: 2 })
            expect(await readScopedMarketItems(executor, sellerActorId, buyerOrganizationId)).toMatchObject({ [ITEM_CODE]: 3 })

            const buyerOrderIds = buyerResponses.map((result) => result.orderId as string)
            const concurrentOrderRows = await knex.raw(
                `SELECT id::text AS id, status, remaining_quantity::text AS "remainingQuantity"
                   FROM ${qSchemaTable('applications', 'obj_runtime_market_orders')}
                  WHERE application_id = ? AND id = ANY(?::uuid[])
                  ORDER BY id`,
                [applicationId, [restingAskOrderId, ...buyerOrderIds]]
            )
            expect(concurrentOrderRows.rows).toHaveLength(3)
            expect(concurrentOrderRows.rows).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ id: restingAskOrderId, status: 'filled', remainingQuantity: '0' }),
                    expect.objectContaining({
                        id: filledBuyerResponse?.orderId,
                        status: 'filled',
                        remainingQuantity: '0'
                    }),
                    expect.objectContaining({
                        id: openBuyerResponse?.orderId,
                        status: 'open',
                        remainingQuantity: '1'
                    })
                ])
            )
            const concurrentFillRows = await knex.raw(
                `SELECT maker_order_id::text AS "makerOrderId", taker_order_id::text AS "takerOrderId",
                        quantity::text AS quantity, price_minor_units::text AS price
                   FROM ${qSchemaTable('applications', 'obj_runtime_market_fills')}
                  WHERE application_id = ? AND maker_order_id = ?`,
                [applicationId, restingAskOrderId]
            )
            expect(concurrentFillRows.rows).toEqual([
                {
                    makerOrderId: restingAskOrderId,
                    takerOrderId: filledBuyerResponse?.orderId,
                    quantity: '1',
                    price: String(PRICE_UNITS)
                }
            ])

            for (let index = 0; index < concurrentBuyerOperationIds.length; index += 1) {
                const replay = await runCommittedTransaction(knex, (txExecutor) =>
                    executeMarketPlacement(
                        txExecutor,
                        buyerContext(),
                        concurrentBuyerOperationIds[index],
                        concurrentBuyerPayload,
                        TEST_NOW_MS + 13
                    )
                )
                expect(replay.response).toMatchObject({ replayed: true, operationId: concurrentBuyerOperationIds[index] })
                const replayResponse = replay.response as Record<string, unknown>
                const { replayed, ...replayComparable } = replayResponse
                expect(replayed).toBe(true)
                expect(replayComparable).toEqual(buyerResponses[index])
            }
            const fillsAfterReplay = await knex.raw(
                `SELECT id
                   FROM ${qSchemaTable('applications', 'obj_runtime_market_fills')}
                  WHERE application_id = ? AND maker_order_id = ?`,
                [applicationId, restingAskOrderId]
            )
            expect(fillsAfterReplay.rows).toHaveLength(1)
        } finally {
            releaseMarketLock.resolve(true)
            const pendingOutcomes: Promise<unknown>[] = concurrentBuyerAttempts.map((attempt) => attempt.outcomePromise)
            if (marketLockOutcomePromise) pendingOutcomes.push(marketLockOutcomePromise)
            await Promise.allSettled(pendingOutcomes)
            await marketObserverKnex.destroy()
        }
    })
})
