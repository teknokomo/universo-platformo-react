import { qSchema } from '@universo-react/database'
import { generateUuidV7, isUuidV7, type DbExecutor } from '@universo-react/utils'
import {
    appendRuntimeMarketOrderEvent,
    createRuntimeMarketFill,
    createRuntimeMarketOrder,
    lockRuntimeMarketBook,
    lockRuntimeMarketOrder,
    updateRuntimeMarketOrderState,
    type RuntimeMarketBookScope,
    type RuntimeMarketOrder
} from '../persistence/runtimeMarketOrderStore'
import {
    compareAndSetRuntimeMarketBookState,
    loadRuntimeMarketBookState,
    type RuntimeMarketBookStateScope
} from '../persistence/runtimeMarketBookStateStore'
import {
    appendRuntimeMmoommInventoryMovement,
    appendRuntimeMmoommInventoryMovementForUser,
    appendRuntimeMmoommOrganizationMarketMovement,
    lockRuntimeMmoommInventory,
    lockRuntimeMmoommOrganizationMarketInventory,
    readRuntimeMmoommInventory,
    readRuntimeMmoommOrganizationMarketInventory,
    type RuntimeMmoommInventoryContext
} from './runtimeMmoommInventoryLedger'
import {
    appendRuntimeMmoommWalletMovements,
    lockRuntimeMmoommWallet,
    readRuntimeMmoommWalletBalanceUnits,
    type RuntimeMmoommWalletContext,
    type RuntimeMmoommWalletMovement
} from './runtimeMmoommWalletLedger'
import {
    appendRuntimeOrganizationTreasuryMovement,
    getRuntimeOrganizationTreasuryBalance,
    lockRuntimeOrganizationTreasury,
    type RuntimeOrganizationTreasuryScope
} from '../persistence/runtimeOrganizationTreasuryStore'
import { createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { UpdateFailure } from '../shared/runtimeHelpers'
import { readStringConstant, resolveEconomyConstants } from './runtimeEconomySupport'
import { assertActiveMember, organizationFailure } from './runtimeMmoommOrganizationCommandSupport'
import { canonicalizeOrganizationUserId, loadOrganizationAggregate, readItemCatalog } from './runtimeMmoommOrganizationData'
import {
    MMOOMM_MARKET_CODE,
    MMOOMM_MARKET_PRICE_UNITS_PER_CURRENCY_UNIT,
    marketOrderPayloadSchemas
} from './runtimeMmoommMarketOrderCommandContract'
import type { MmoommCommandPolicy } from './runtimeMmoommCommandPolicySelection'
import type { MmoommRuntimeCommandContext, MmoommRuntimeCommandExecution, ParsedMmoommRuntimeCommand } from './runtimeMmoommCommandTypes'
import { commandUnavailable } from './runtimeMmoommCommandSupport'
import {
    isValidMarketPolicyState,
    marketPolicyCommandFingerprint,
    sameMarketPolicyValue,
    validateMarketPolicyTransition,
    type MarketPolicyCommand,
    type MarketPolicyState
} from './runtimeMmoommMarketOrderBookValidation'

const BOOK_ASSET_CODE = 'ALL'
const MAX_ACTIVE_ORDERS = 256
const MARKET_STATION_CODE = `MARKET:${MMOOMM_MARKET_CODE}`
const MARKET_SOURCE_OBJECT = 'MMOOMMMarketOrderBook'

type AccountScope = Readonly<{ kind: 'player' | 'organization'; key: string }>
type MarketOrderSide = 'buy' | 'sell'
type PolicyOrder = MarketPolicyState['orders'][number]
type PolicyState = MarketPolicyState
type PolicyEffect = Readonly<Record<string, unknown>>
type PolicyTransition = Readonly<{
    ok: boolean
    code?: string
    state?: unknown
    result?: unknown
    changed?: boolean
    replayed?: boolean
    hostCommands?: readonly Readonly<Record<string, unknown>>[]
}>
type PolicyOrderBook = Readonly<{
    createEmptyMmoommOrderBookState: (bookScopeKey: string) => unknown
    transitionMmoommOrderBook: (input: unknown) => unknown
}>

type AccountIdentity = Readonly<{
    accountType: 'player' | 'organization'
    accountId: string
    accountScope: AccountScope
}>

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const marketFailure = (code: string, en: string, ru: string, status = 409): never => {
    throw new UpdateFailure(status, { error: en, code, localizedMessage: { en, ru } })
}

const policyError = (code: unknown): never => {
    switch (code) {
        case 'INSUFFICIENT_FUNDS':
            return marketFailure(
                'MMOOMM_MARKET_INSUFFICIENT_FUNDS',
                'The selected account does not have enough funds.',
                'На выбранном счёте недостаточно средств.'
            )
        case 'INSUFFICIENT_ITEMS':
            return marketFailure(
                'MMOOMM_MARKET_INSUFFICIENT_ITEMS',
                'The selected account does not have enough items.',
                'На выбранном счёте недостаточно предметов.'
            )
        case 'SELF_TRADE':
            return marketFailure(
                'MMOOMM_MARKET_SELF_TRADE',
                'An account cannot trade against its own order.',
                'Счёт не может заключить сделку со своей заявкой.'
            )
        case 'ORDER_NOT_FOUND':
        case 'ACCOUNT_SCOPE_MISMATCH':
            return marketFailure(
                'MMOOMM_MARKET_ORDER_NOT_FOUND',
                'The order is not available to this account.',
                'Заявка недоступна этому счёту.',
                404
            )
        case 'ORDER_NOT_OPEN':
            return marketFailure('MMOOMM_MARKET_ORDER_NOT_OPEN', 'The order can no longer be cancelled.', 'Заявку больше нельзя отменить.')
        case 'ORDER_LIMIT_REACHED':
            return marketFailure(
                'MMOOMM_MARKET_ORDER_LIMIT',
                'The market has reached its open-order limit.',
                'Достигнут лимит открытых заявок.'
            )
        case 'OPERATION_ID_CONFLICT':
            return marketFailure(
                'MMOOMM_MARKET_OPERATION_CONFLICT',
                'This operation identifier was already used for a different request.',
                'Этот идентификатор операции уже использован для другого запроса.'
            )
        default:
            return marketFailure(
                'MMOOMM_MARKET_UNAVAILABLE',
                'The market could not complete this request.',
                'Рынок не смог выполнить запрос.',
                503
            )
    }
}

const requirePolicy = (policy: MmoommCommandPolicy): PolicyOrderBook => {
    const candidate = policy as MmoommCommandPolicy & Record<string, unknown>
    if (typeof candidate.createEmptyMmoommOrderBookState !== 'function' || typeof candidate.transitionMmoommOrderBook !== 'function') {
        return commandUnavailable()
    }
    return candidate as unknown as PolicyOrderBook
}

const resolveCurrencyCode = async (executor: DbExecutor, schemaName: string): Promise<string> => {
    const constants = await resolveEconomyConstants(executor, { schemaName, schemaIdent: qSchema(schemaName) })
    return readStringConstant(constants, 'CurrencyCode')
}

const createBookScope = (context: MmoommRuntimeCommandContext, currencyCode: string): RuntimeMarketBookScope => ({
    applicationId: context.applicationId,
    workspaceId: context.workspaceId,
    marketCode: MMOOMM_MARKET_CODE,
    assetCode: BOOK_ASSET_CODE,
    currencyCode
})

const createBookStateScope = (context: MmoommRuntimeCommandContext, currencyCode: string): RuntimeMarketBookStateScope =>
    createBookScope(context, currencyCode)

const createBookScopeKey = (currencyCode: string): string => `market:${MMOOMM_MARKET_CODE.toLowerCase()}:${currencyCode}`

const parseAccountIdentity = (scopeValue: unknown): AccountIdentity => {
    if (
        !isRecord(scopeValue) ||
        (scopeValue.kind !== 'player' && scopeValue.kind !== 'organization') ||
        typeof scopeValue.key !== 'string'
    ) {
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    }
    const prefix = scopeValue.kind === 'player' ? 'player:' : 'organization:'
    if (!scopeValue.key.startsWith(prefix)) {
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    }
    const accountId = scopeValue.key.slice(prefix.length)
    if (!isUuidV7(accountId) && scopeValue.kind === 'organization') {
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    }
    if (scopeValue.kind === 'player' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(accountId)) {
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    }
    return {
        accountType: scopeValue.kind,
        accountId: accountId.toLowerCase(),
        accountScope: { kind: scopeValue.kind, key: `${prefix}${accountId.toLowerCase()}` }
    }
}

const parsePolicyOrder = (value: unknown): PolicyOrder => {
    if (!isRecord(value))
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    const identity = parseAccountIdentity(value.accountScope)
    if (
        typeof value.orderId !== 'string' ||
        !isUuidV7(value.orderId) ||
        (value.side !== 'buy' && value.side !== 'sell') ||
        typeof value.itemCode !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u.test(value.itemCode) ||
        !Number.isSafeInteger(value.originalQuantity) ||
        (value.originalQuantity as number) < 1 ||
        !Number.isSafeInteger(value.remainingQuantity) ||
        (value.remainingQuantity as number) < 1 ||
        (value.remainingQuantity as number) > (value.originalQuantity as number) ||
        !Number.isSafeInteger(value.limitPriceUnits) ||
        (value.limitPriceUnits as number) < 1 ||
        !Number.isSafeInteger(value.createdAtMs) ||
        !Number.isSafeInteger(value.sequence)
    ) {
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    }
    return {
        orderId: value.orderId,
        accountScope: identity.accountScope,
        side: value.side,
        itemCode: value.itemCode,
        originalQuantity: value.originalQuantity as number,
        remainingQuantity: value.remainingQuantity as number,
        limitPriceUnits: value.limitPriceUnits as number,
        createdAtMs: value.createdAtMs as number,
        sequence: value.sequence as number
    }
}

const parsePolicyState = (value: unknown, bookScopeKey: string, databaseRevision: number): PolicyState => {
    if (
        !isValidMarketPolicyState(value, bookScopeKey, databaseRevision) ||
        !isRecord(value) ||
        value.bookScopeKey !== bookScopeKey ||
        !Number.isSafeInteger(value.revision) ||
        value.revision !== databaseRevision ||
        !Number.isSafeInteger(value.nextSequence) ||
        (value.nextSequence as number) < 1 ||
        !(
            value.lastTransitionAtMs === null ||
            (Number.isSafeInteger(value.lastTransitionAtMs) && (value.lastTransitionAtMs as number) >= 0)
        ) ||
        !Array.isArray(value.orders) ||
        !Array.isArray(value.operations) ||
        value.orders.length > MAX_ACTIVE_ORDERS
    ) {
        return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
    }
    return {
        ...value,
        bookScopeKey,
        revision: value.revision as number,
        nextSequence: value.nextSequence as number,
        lastTransitionAtMs: value.lastTransitionAtMs as number | null,
        orders: value.orders.map(parsePolicyOrder),
        operations: value.operations
    }
}

const currentAccount = (context: MmoommRuntimeCommandContext, payload: Record<string, unknown>): AccountIdentity => {
    const actorId = canonicalizeOrganizationUserId(context.actorId)
    if (payload.accountType === 'player') {
        if (payload.organizationId !== undefined)
            return marketFailure('MMOOMM_MARKET_ACCOUNT_INVALID', 'The market account is invalid.', 'Счёт рынка указан неверно.', 400)
        return { accountType: 'player', accountId: actorId, accountScope: { kind: 'player', key: `player:${actorId}` } }
    }
    const organizationId = typeof payload.organizationId === 'string' ? payload.organizationId.toLowerCase() : ''
    if (payload.accountType !== 'organization' || !isUuidV7(organizationId)) {
        return marketFailure('MMOOMM_MARKET_ACCOUNT_INVALID', 'The market account is invalid.', 'Счёт рынка указан неверно.', 400)
    }
    return {
        accountType: 'organization',
        accountId: organizationId,
        accountScope: { kind: 'organization', key: `organization:${organizationId}` }
    }
}

const isAccountScopeEqual = (left: AccountScope, right: AccountScope): boolean => left.kind === right.kind && left.key === right.key

const walletContextFor = (context: MmoommRuntimeCommandContext, executor: DbExecutor, userId: string): RuntimeMmoommWalletContext => ({
    executor,
    applicationId: context.applicationId,
    schemaName: context.schemaName,
    actorId: userId,
    workspaceId: context.workspaceId
})

const inventoryContextFor = (
    context: MmoommRuntimeCommandContext,
    executor: DbExecutor,
    userId = context.actorId
): RuntimeMmoommInventoryContext => ({
    executor,
    applicationId: context.applicationId,
    schemaName: context.schemaName,
    actorId: userId,
    workspaceId: context.workspaceId
})

const treasuryScopeFor = (
    context: MmoommRuntimeCommandContext,
    organizationId: string,
    currencyCode: string
): RuntimeOrganizationTreasuryScope => ({
    applicationId: context.applicationId,
    workspaceId: context.workspaceId,
    organizationId,
    currencyCode
})

const resolveOrganizationPermissions = async (
    context: MmoommRuntimeCommandContext,
    store: ReturnType<typeof createMmoommDomainStore>,
    organizationId: string
): Promise<void> => {
    await store.lockAdvisory(`mmoomm-organization:${context.applicationId}:${context.workspaceId ?? 'global'}:${organizationId}`)
    const aggregate = await loadOrganizationAggregate(store, organizationId, true)
    const member = assertActiveMember(aggregate.snapshot, canonicalizeOrganizationUserId(context.actorId))
    if (member.role !== 'owner' && member.role !== 'manager') {
        organizationFailure('permission_denied', 403, 'MARKET_ORDER_PERMISSION_DENIED')
    }
}

const transitionResult = (value: unknown): PolicyTransition => {
    if (!isRecord(value) || typeof value.ok !== 'boolean') {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response is invalid.',
            'Ответ рыночной политики некорректен.',
            503
        )
    }
    if (!value.ok) policyError(value.code)
    if (!Array.isArray(value.hostCommands) || typeof value.changed !== 'boolean' || typeof value.replayed !== 'boolean') {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response is invalid.',
            'Ответ рыночной политики некорректен.',
            503
        )
    }
    return value as unknown as PolicyTransition
}

const readHostCommand = (
    transition: PolicyTransition
): { expectedRevision: number; nextState: Record<string, unknown>; effects: PolicyEffect[] } => {
    const hostCommand = transition.hostCommands?.[0]
    if (
        transition.hostCommands?.length !== 1 ||
        !hostCommand ||
        hostCommand.type !== 'compare_and_set_order_book' ||
        !Number.isSafeInteger(hostCommand.expectedRevision) ||
        !isRecord(hostCommand.nextState) ||
        !Array.isArray(hostCommand.effects) ||
        !hostCommand.effects.every(isRecord) ||
        hostCommand.effects.length > 600
    ) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response is invalid.',
            'Ответ рыночной политики некорректен.',
            503
        )
    }
    return {
        expectedRevision: hostCommand.expectedRevision as number,
        nextState: hostCommand.nextState,
        effects: hostCommand.effects as PolicyEffect[]
    }
}

const resolveEffectScopes = (effects: readonly PolicyEffect[], initial: AccountIdentity): AccountIdentity[] => {
    const identities = new Map<string, AccountIdentity>([[initial.accountScope.key, initial]])
    for (const effect of effects) {
        const scopes = [effect.accountScope, effect.buyerAccountScope, effect.sellerAccountScope].filter((value) => value !== undefined)
        for (const scope of scopes) {
            const identity = parseAccountIdentity(scope)
            identities.set(identity.accountScope.key, identity)
        }
    }
    return [...identities.values()].sort((left, right) => left.accountScope.key.localeCompare(right.accountScope.key))
}

const lockMarketAccounts = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    currencyCode: string
    identities: readonly AccountIdentity[]
}): Promise<void> => {
    const { context, executor, currencyCode, identities } = params
    for (const identity of identities) {
        if (identity.accountType === 'player') {
            await lockRuntimeMmoommInventory(inventoryContextFor(context, executor, identity.accountId))
        } else {
            await lockRuntimeMmoommOrganizationMarketInventory(
                inventoryContextFor(context, executor),
                identity.accountId,
                MMOOMM_MARKET_CODE
            )
        }
    }
    for (const identity of identities.filter((candidate) => candidate.accountType === 'player')) {
        await lockRuntimeMmoommWallet(walletContextFor(context, executor, identity.accountId), currencyCode)
    }
    for (const identity of identities.filter((candidate) => candidate.accountType === 'organization')) {
        await lockRuntimeOrganizationTreasury(executor, treasuryScopeFor(context, identity.accountId, currencyCode))
    }
}

const walletBalanceFor = async (
    context: MmoommRuntimeCommandContext,
    executor: DbExecutor,
    currencyCode: string,
    identity: AccountIdentity
): Promise<number> => {
    if (identity.accountType === 'player') {
        return readRuntimeMmoommWalletBalanceUnits(walletContextFor(context, executor, identity.accountId), currencyCode)
    }
    const balance = await getRuntimeOrganizationTreasuryBalance(executor, treasuryScopeFor(context, identity.accountId, currencyCode))
    const parsed = Number(balance ?? '0')
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
        return marketFailure(
            'MMOOMM_MARKET_ACCOUNT_INVALID',
            'The market account balance is unavailable.',
            'Баланс рыночного счёта недоступен.',
            503
        )
    }
    return parsed
}

const itemQuantityFor = async (
    context: MmoommRuntimeCommandContext,
    executor: DbExecutor,
    identity: AccountIdentity,
    itemCode: string
): Promise<number> => {
    const stock =
        identity.accountType === 'player'
            ? await readRuntimeMmoommInventory(inventoryContextFor(context, executor, identity.accountId))
            : await readRuntimeMmoommOrganizationMarketInventory(
                  inventoryContextFor(context, executor),
                  identity.accountId,
                  MMOOMM_MARKET_CODE
              )
    const quantity = stock[itemCode] ?? 0
    const scaledQuantity = Math.round(quantity * 1_000)
    if (
        !Number.isFinite(quantity) ||
        quantity < 0 ||
        quantity > 1_000_000 ||
        !Number.isSafeInteger(scaledQuantity) ||
        Math.abs(quantity - scaledQuantity / 1_000) > 1e-9
    ) {
        return marketFailure(
            'MMOOMM_MARKET_ACCOUNT_INVALID',
            'The market account inventory is unavailable.',
            'Запасы рыночного счёта недоступны.',
            503
        )
    }
    return Math.floor(quantity)
}

const makePolicyCommand = (command: ParsedMmoommRuntimeCommand, payload: Record<string, unknown>): Record<string, unknown> => {
    if (command.commandName === 'mmoomm.market.order.place') {
        return {
            type: 'place',
            operationId: command.operationId,
            side: payload.side,
            itemCode: payload.itemCode,
            quantity: payload.quantity,
            limitPriceUnits: payload.limitPriceUnits
        }
    }
    return { type: 'cancel', operationId: command.operationId, orderId: payload.orderId }
}

const assertMarketItem = async (store: ReturnType<typeof createMmoommDomainStore>, itemCode: string): Promise<void> => {
    const catalog = await readItemCatalog(store)
    if (!catalog.some((item) => item.code === itemCode)) {
        marketFailure(
            'MMOOMM_MARKET_ITEM_NOT_FOUND',
            'This item is not available in the market catalog.',
            'Предмет отсутствует в каталоге рынка.',
            404
        )
    }
}

const readStateAndRevision = async (params: {
    executor: DbExecutor
    scope: RuntimeMarketBookStateScope
    policy: PolicyOrderBook
    bookScopeKey: string
}): Promise<{ state: PolicyState; databaseRevision: number }> => {
    const persisted = await loadRuntimeMarketBookState(params.executor, params.scope)
    if (!persisted) {
        let empty: unknown
        try {
            empty = params.policy.createEmptyMmoommOrderBookState(params.bookScopeKey)
        } catch {
            return marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market could not initialize its order book.',
                'Не удалось создать книгу заявок.',
                503
            )
        }
        const state = parsePolicyState(empty, params.bookScopeKey, 0)
        return { state, databaseRevision: 0 }
    }
    return {
        state: parsePolicyState(persisted.state, params.bookScopeKey, persisted.revision),
        databaseRevision: persisted.revision
    }
}

const snapshotResponse = async (params: {
    state: PolicyState
    context: MmoommRuntimeCommandContext
    executor: DbExecutor
    account: AccountIdentity
    requestedItemCode?: string
    currencyCode: string
}): Promise<MmoommRuntimeCommandExecution> => {
    const store = createMmoommDomainStore({
        executor: params.executor,
        schemaName: params.context.schemaName,
        workspaceId: params.context.workspaceId,
        workspacesEnabled: params.context.workspacesEnabled,
        actorId: params.context.actorId
    })
    const catalog = await readItemCatalog(store)
    if (catalog.length === 0) {
        return marketFailure(
            'MMOOMM_MARKET_CATALOG_EMPTY',
            'The market catalog is not configured yet.',
            'Каталог рынка пока не настроен.',
            503
        )
    }
    const selectedItem = params.requestedItemCode ? catalog.find((item) => item.code === params.requestedItemCode) : catalog[0]
    if (!selectedItem) {
        return marketFailure(
            'MMOOMM_MARKET_ITEM_NOT_FOUND',
            'This item is not available in the market catalog.',
            'Предмет отсутствует в каталоге рынка.',
            404
        )
    }
    if (params.account.accountType === 'organization') {
        await store.lockAdvisory(
            `mmoomm-organization:${params.context.applicationId}:${params.context.workspaceId ?? 'global'}:${params.account.accountId}`
        )
        const aggregate = await loadOrganizationAggregate(store, params.account.accountId, true)
        const member = assertActiveMember(aggregate.snapshot, canonicalizeOrganizationUserId(params.context.actorId))
        if (member.role !== 'owner' && member.role !== 'manager') {
            organizationFailure('permission_denied', 403, 'MARKET_ORDER_PERMISSION_DENIED')
        }
    }

    const balanceMinorUnits = await walletBalanceFor(params.context, params.executor, params.currencyCode, params.account)
    const itemQuantity = await itemQuantityFor(params.context, params.executor, params.account, selectedItem.code)
    if (!Number.isSafeInteger(itemQuantity) || itemQuantity < 0) {
        return marketFailure(
            'MMOOMM_MARKET_ACCOUNT_INVALID',
            'The market account inventory is unavailable.',
            'Запасы рыночного счёта недоступны.',
            503
        )
    }

    const itemOrders = params.state.orders.filter((order) => order.itemCode === selectedItem.code)
    const ownOrganizationScopes = new Map<string, boolean>()
    for (const order of itemOrders.filter((candidate) => candidate.accountScope.kind === 'organization')) {
        const identity = parseAccountIdentity(order.accountScope)
        if (ownOrganizationScopes.has(identity.accountId)) continue
        try {
            const aggregate = await loadOrganizationAggregate(store, identity.accountId, false)
            const member = aggregate.snapshot.members.find(
                (candidate) => candidate.userId === canonicalizeOrganizationUserId(params.context.actorId) && candidate.status === 'active'
            )
            ownOrganizationScopes.set(identity.accountId, Boolean(member && (member.role === 'owner' || member.role === 'manager')))
        } catch {
            ownOrganizationScopes.set(identity.accountId, false)
        }
    }
    const canControl = (order: PolicyOrder): boolean => {
        if (order.accountScope.kind === 'player') {
            return parseAccountIdentity(order.accountScope).accountId === canonicalizeOrganizationUserId(params.context.actorId)
        }
        return ownOrganizationScopes.get(parseAccountIdentity(order.accountScope).accountId) === true
    }
    const aggregateDepth = (side: MarketOrderSide) => {
        const byPrice = new Map<number, { quantity: number; orderCount: number; ownOrderIds: string[] }>()
        for (const order of itemOrders.filter((candidate) => candidate.side === side)) {
            const entry = byPrice.get(order.limitPriceUnits) ?? { quantity: 0, orderCount: 0, ownOrderIds: [] }
            const quantity = entry.quantity + order.remainingQuantity
            if (!Number.isSafeInteger(quantity)) {
                return marketFailure('MMOOMM_MARKET_STATE_INVALID', 'The market state is unavailable.', 'Данные рынка недоступны.', 503)
            }
            entry.quantity = quantity
            entry.orderCount += 1
            if (canControl(order)) entry.ownOrderIds.push(order.orderId)
            byPrice.set(order.limitPriceUnits, entry)
        }
        return [...byPrice.entries()]
            .sort(([leftPrice], [rightPrice]) => (side === 'buy' ? rightPrice - leftPrice : leftPrice - rightPrice))
            .map(([priceUnits, value]) => ({ priceUnits, quantity: value.quantity, orderCount: value.orderCount }))
    }
    const ownOrders = itemOrders
        .filter((order) => canControl(order) && isAccountScopeEqual(order.accountScope, params.account.accountScope))
        .map((order) => ({
            orderId: order.orderId,
            side: order.side,
            quantity: order.originalQuantity,
            remainingQuantity: order.remainingQuantity,
            limitPriceUnits: order.limitPriceUnits
        }))
    return {
        response: {
            marketCode: MMOOMM_MARKET_CODE,
            currencyCode: params.currencyCode,
            itemCode: selectedItem.code,
            priceUnitsPerCurrencyUnit: MMOOMM_MARKET_PRICE_UNITS_PER_CURRENCY_UNIT,
            catalog: catalog.map((item) => ({
                code: item.code,
                unitCode: item.unitCode,
                name: { en: item.nameEn, ru: item.nameRu }
            })),
            account: {
                type: params.account.accountType,
                balanceMinorUnits: String(balanceMinorUnits),
                itemQuantity
            },
            bids: aggregateDepth('buy'),
            asks: aggregateDepth('sell'),
            ownOrders
        }
    }
}

const validateNormalizedOrderMatchesPolicy = (row: RuntimeMarketOrder, order: PolicyOrder, scope: RuntimeMarketBookScope): void => {
    const identity = parseAccountIdentity(order.accountScope)
    if (
        row.applicationId !== scope.applicationId ||
        row.workspaceId !== scope.workspaceId ||
        row.marketCode !== scope.marketCode ||
        row.assetCode !== order.itemCode ||
        row.currencyCode !== scope.currencyCode ||
        row.accountType !== identity.accountType ||
        row.accountId.toLowerCase() !== identity.accountId ||
        row.side !== order.side ||
        row.limitPriceMinorUnits !== String(order.limitPriceUnits) ||
        row.originalQuantity !== String(order.originalQuantity)
    ) {
        marketFailure(
            'MMOOMM_MARKET_ORDER_DATA_INVALID',
            'The market order history is inconsistent.',
            'История рыночных заявок повреждена.',
            503
        )
    }
}

const persistOrderRows = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    scope: RuntimeMarketBookScope
    before: PolicyState
    after: PolicyState
    account: AccountIdentity | null
    result: Record<string, unknown>
}): Promise<void> => {
    const beforeById = new Map(params.before.orders.map((order) => [order.orderId, order]))
    const afterById = new Map(params.after.orders.map((order) => [order.orderId, order]))
    const changedMakers: Array<{ before: PolicyOrder; after?: PolicyOrder }> = []
    for (const previous of params.before.orders) {
        const current = afterById.get(previous.orderId)
        if (current && current.remainingQuantity === previous.remainingQuantity) continue
        changedMakers.push({ before: previous, ...(current ? { after: current } : {}) })
    }

    for (const changed of changedMakers) {
        const row = await lockRuntimeMarketOrder(params.executor, params.context.applicationId, changed.before.orderId)
        validateNormalizedOrderMatchesPolicy(row, changed.before, params.scope)
        const cancelled = params.result.type === 'cancel' && params.result.orderId === changed.before.orderId
        const remainingQuantity = changed.after?.remainingQuantity ?? 0
        const status = changed.after
            ? remainingQuantity === changed.after.originalQuantity
                ? 'open'
                : 'partially_filled'
            : cancelled
            ? 'cancelled'
            : 'filled'
        await updateRuntimeMarketOrderState(params.executor, {
            applicationId: params.context.applicationId,
            orderId: changed.before.orderId,
            expectedVersion: row.version,
            remainingQuantity: String(remainingQuantity),
            status
        })
        await appendRuntimeMarketOrderEvent(params.executor, {
            applicationId: params.context.applicationId,
            orderId: changed.before.orderId,
            actorUserId: params.context.actorId,
            eventType: cancelled ? 'order.cancelled' : status === 'filled' ? 'order.filled' : 'order.partially_filled',
            eventPayload: {
                operationId: params.command.operationId,
                remainingQuantity,
                status
            }
        })
    }

    if (params.result.type !== 'place' || typeof params.result.orderId !== 'string' || !isUuidV7(params.result.orderId)) return
    const newOrderId = params.result.orderId
    if (beforeById.has(newOrderId)) {
        marketFailure(
            'MMOOMM_MARKET_ORDER_DATA_INVALID',
            'The market order identifier is already in use.',
            'Идентификатор рыночной заявки уже используется.',
            503
        )
    }
    if (!params.account)
        return marketFailure('MMOOMM_MARKET_POLICY_INVALID', 'The market account is invalid.', 'Рыночный счёт указан неверно.', 503)
    const identity = params.account
    const sideValue = params.command.payload.side
    const itemCodeValue = params.command.payload.itemCode
    const quantityValue = params.command.payload.quantity
    const limitPriceValue = params.command.payload.limitPriceUnits
    if (
        (sideValue !== 'buy' && sideValue !== 'sell') ||
        typeof itemCodeValue !== 'string' ||
        !Number.isSafeInteger(quantityValue) ||
        !Number.isSafeInteger(limitPriceValue)
    ) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response is invalid.',
            'Ответ рыночной политики некорректен.',
            503
        )
    }
    const side: MarketOrderSide = sideValue
    const itemCode = itemCodeValue
    const quantity = quantityValue as number
    const limitPriceUnits = limitPriceValue as number
    const inserted = await createRuntimeMarketOrder(params.executor, {
        id: newOrderId,
        ...params.scope,
        assetCode: itemCode,
        accountType: identity.accountType,
        accountId: identity.accountId,
        actorUserId: params.context.actorId,
        side,
        limitPriceMinorUnits: String(limitPriceUnits),
        quantity: String(quantity)
    })
    const resultRemaining = typeof params.result.remainingQuantity === 'number' ? params.result.remainingQuantity : NaN
    const resultStatus = params.result.status
    if (
        !Number.isSafeInteger(resultRemaining) ||
        resultRemaining < 0 ||
        !['open', 'partially_filled', 'filled'].includes(String(resultStatus))
    ) {
        marketFailure('MMOOMM_MARKET_POLICY_INVALID', 'The market policy response is invalid.', 'Ответ рыночной политики некорректен.', 503)
    }
    if (resultRemaining !== quantity || resultStatus !== 'open') {
        await updateRuntimeMarketOrderState(params.executor, {
            applicationId: params.context.applicationId,
            orderId: inserted.id,
            expectedVersion: inserted.version,
            remainingQuantity: String(resultRemaining),
            status: String(resultStatus) as 'open' | 'partially_filled' | 'filled'
        })
    }
    await appendRuntimeMarketOrderEvent(params.executor, {
        applicationId: params.context.applicationId,
        orderId: inserted.id,
        actorUserId: params.context.actorId,
        eventType: 'order.placed',
        eventPayload: {
            operationId: params.command.operationId,
            itemCode,
            side,
            quantity,
            remainingQuantity: resultRemaining,
            limitPriceUnits,
            status: resultStatus
        }
    })
}

const applyEffects = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    operationId: string
    nowMs: number
    currencyCode: string
    effects: readonly PolicyEffect[]
}): Promise<void> => {
    const walletMovements: RuntimeMmoommWalletMovement[] = []
    const treasuryMovements: Array<{
        scope: RuntimeOrganizationTreasuryScope
        actorUserId: string
        kind: 'credit' | 'debit'
        amountMinorUnits: string
        movementKey: string
    }> = []
    const inventoryMovements: Array<{ identity: AccountIdentity; itemCode: string; quantityDelta: number; lineId: string }> = []
    const actorUserId = canonicalizeOrganizationUserId(params.context.actorId)

    const addMoney = (identity: AccountIdentity, amountMinorUnits: number, lineId: string): void => {
        if (!Number.isSafeInteger(amountMinorUnits) || amountMinorUnits === 0) {
            marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market policy returned an invalid settlement amount.',
                'Рыночная политика вернула некорректную сумму.',
                503
            )
        }
        if (identity.accountType === 'player') {
            walletMovements.push({
                walletUserId: identity.accountId,
                currencyCode: params.currencyCode,
                amountUnits: amountMinorUnits,
                sourceObjectId: MARKET_SOURCE_OBJECT,
                sourceRowId: params.operationId,
                sourceLineId: lineId,
                occurredAtMs: params.nowMs
            })
        } else {
            const kind = amountMinorUnits > 0 ? 'credit' : 'debit'
            treasuryMovements.push({
                scope: treasuryScopeFor(params.context, identity.accountId, params.currencyCode),
                actorUserId,
                kind,
                amountMinorUnits: String(Math.abs(amountMinorUnits)),
                movementKey: lineId
            })
        }
    }
    const addItems = (identity: AccountIdentity, itemCode: string, quantityDelta: number, lineId: string): void => {
        if (!Number.isSafeInteger(quantityDelta) || quantityDelta === 0) {
            marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market policy returned an invalid item settlement.',
                'Рыночная политика вернула некорректное движение предметов.',
                503
            )
        }
        inventoryMovements.push({ identity, itemCode, quantityDelta, lineId })
    }

    for (const [effectIndex, effect] of params.effects.entries()) {
        const lineBase = `market:${params.operationId}:${effectIndex}`
        switch (effect.type) {
            case 'reserve_buy_money': {
                const account = parseAccountIdentity(effect.accountScope)
                if (!Number.isSafeInteger(effect.amountUnits) || (effect.amountUnits as number) < 1 || typeof effect.orderId !== 'string') {
                    marketFailure(
                        'MMOOMM_MARKET_POLICY_INVALID',
                        'The market policy returned an invalid escrow instruction.',
                        'Рыночная политика вернула некорректное условие блокировки средств.',
                        503
                    )
                }
                addMoney(account, -(effect.amountUnits as number), `${lineBase}:reserve-buy:${effect.orderId}`)
                break
            }
            case 'release_buy_money': {
                const account = parseAccountIdentity(effect.accountScope)
                if (!Number.isSafeInteger(effect.amountUnits) || (effect.amountUnits as number) < 0 || typeof effect.orderId !== 'string') {
                    marketFailure(
                        'MMOOMM_MARKET_POLICY_INVALID',
                        'The market policy returned an invalid escrow instruction.',
                        'Рыночная политика вернула некорректное условие возврата средств.',
                        503
                    )
                }
                if (effect.amountUnits) addMoney(account, effect.amountUnits as number, `${lineBase}:release-buy:${effect.orderId}`)
                break
            }
            case 'reserve_sell_items':
            case 'release_sell_items': {
                const account = parseAccountIdentity(effect.accountScope)
                const quantity = effect.quantity
                if (
                    typeof effect.orderId !== 'string' ||
                    typeof effect.itemCode !== 'string' ||
                    !Number.isSafeInteger(quantity) ||
                    (quantity as number) < 1
                ) {
                    return marketFailure(
                        'MMOOMM_MARKET_POLICY_INVALID',
                        'The market policy returned an invalid item escrow instruction.',
                        'Рыночная политика вернула некорректное условие блокировки предметов.',
                        503
                    )
                }
                const itemCode = effect.itemCode
                const delta = effect.type === 'reserve_sell_items' ? -(quantity as number) : (quantity as number)
                addItems(account, itemCode, delta, `${lineBase}:${effect.type}:${effect.orderId}`)
                break
            }
            case 'settle_fill': {
                const buyer = parseAccountIdentity(effect.buyerAccountScope)
                const seller = parseAccountIdentity(effect.sellerAccountScope)
                const quantity = effect.quantity
                const totalPriceUnits = effect.totalPriceUnits
                const buyerRefundUnits = effect.buyerRefundUnits
                if (
                    typeof effect.makerOrderId !== 'string' ||
                    typeof effect.takerOrderId !== 'string' ||
                    typeof effect.itemCode !== 'string' ||
                    !Number.isSafeInteger(quantity) ||
                    (quantity as number) < 1 ||
                    !Number.isSafeInteger(totalPriceUnits) ||
                    (totalPriceUnits as number) < 1 ||
                    !Number.isSafeInteger(buyerRefundUnits) ||
                    (buyerRefundUnits as number) < 0
                ) {
                    return marketFailure(
                        'MMOOMM_MARKET_POLICY_INVALID',
                        'The market policy returned an invalid fill settlement.',
                        'Рыночная политика вернула некорректный расчёт сделки.',
                        503
                    )
                }
                addMoney(seller, totalPriceUnits as number, `${lineBase}:seller-credit`)
                if (buyerRefundUnits) addMoney(buyer, buyerRefundUnits as number, `${lineBase}:buyer-refund`)
                const itemCode = effect.itemCode
                addItems(buyer, itemCode, quantity as number, `${lineBase}:buyer-items`)
                break
            }
            default:
                marketFailure(
                    'MMOOMM_MARKET_POLICY_INVALID',
                    'The market policy returned an unsupported settlement instruction.',
                    'Рыночная политика вернула неподдерживаемое условие расчёта.',
                    503
                )
        }
    }

    const playerWalletIds = [...new Set(walletMovements.map((movement) => movement.walletUserId))].sort()
    for (const userId of playerWalletIds) {
        await lockRuntimeMmoommWallet(walletContextFor(params.context, params.executor, userId), params.currencyCode)
    }
    const organizationIds = [...new Set(treasuryMovements.map((movement) => movement.scope.organizationId))].sort()
    for (const organizationId of organizationIds) {
        await lockRuntimeOrganizationTreasury(params.executor, treasuryScopeFor(params.context, organizationId, params.currencyCode))
    }

    for (const [index, movement] of inventoryMovements.entries()) {
        if (movement.identity.accountType === 'player') {
            const inventoryContext = inventoryContextFor(params.context, params.executor)
            if (movement.identity.accountId === actorUserId) {
                await appendRuntimeMmoommInventoryMovement(inventoryContext, {
                    itemCode: movement.itemCode,
                    quantityDelta: movement.quantityDelta,
                    stationCode: MARKET_STATION_CODE,
                    sourceObjectId: MARKET_SOURCE_OBJECT,
                    sourceRowId: params.operationId,
                    sourceLineId: movement.lineId,
                    occurredAtMs: params.nowMs
                })
            } else {
                await appendRuntimeMmoommInventoryMovementForUser(inventoryContext, movement.identity.accountId, {
                    itemCode: movement.itemCode,
                    quantityDelta: movement.quantityDelta,
                    stationCode: MARKET_STATION_CODE,
                    sourceObjectId: MARKET_SOURCE_OBJECT,
                    sourceRowId: params.operationId,
                    sourceLineId: movement.lineId,
                    occurredAtMs: params.nowMs
                })
            }
        } else {
            await appendRuntimeMmoommOrganizationMarketMovement(
                inventoryContextFor(params.context, params.executor),
                movement.identity.accountId,
                MMOOMM_MARKET_CODE,
                {
                    itemCode: movement.itemCode,
                    quantityDelta: movement.quantityDelta,
                    sourceObjectId: MARKET_SOURCE_OBJECT,
                    sourceRowId: params.operationId,
                    sourceLineId: movement.lineId,
                    occurredAtMs: params.nowMs
                }
            )
        }
        if (index >= 600) {
            marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market policy returned too many settlement effects.',
                'Рыночная политика вернула слишком много операций расчёта.',
                503
            )
        }
    }

    const walletChunks: RuntimeMmoommWalletMovement[][] = []
    for (let index = 0; index < walletMovements.length; index += 100) walletChunks.push(walletMovements.slice(index, index + 100))
    for (const chunk of walletChunks) {
        await appendRuntimeMmoommWalletMovements(walletContextFor(params.context, params.executor, actorUserId), chunk)
    }

    for (const movement of treasuryMovements) {
        const childOperationId = generateUuidV7()
        if (!isUuidV7(childOperationId)) {
            marketFailure(
                'MMOOMM_MARKET_UNAVAILABLE',
                'The market could not create a settlement record.',
                'Не удалось создать запись расчёта рынка.',
                503
            )
        }
        await appendRuntimeOrganizationTreasuryMovement(params.executor, {
            scope: movement.scope,
            operationId: childOperationId,
            actorUserId,
            kind: movement.kind,
            amountMinorUnits: movement.amountMinorUnits
        })
    }
}

const persistFills = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    scope: RuntimeMarketBookScope
    result: Record<string, unknown>
    before: PolicyState
    expectedItemCode: string
    expectedSide: MarketOrderSide
    expectedAccount: AccountIdentity
}): Promise<void> => {
    if (params.result.type !== 'place' || !Array.isArray(params.result.fills)) return
    const orderById = new Map(params.before.orders.map((order) => [order.orderId, order]))
    const takerOrderId = typeof params.result.orderId === 'string' ? params.result.orderId : ''
    if (!isUuidV7(takerOrderId))
        marketFailure('MMOOMM_MARKET_POLICY_INVALID', 'The market policy response is invalid.', 'Ответ рыночной политики некорректен.', 503)
    for (const fill of params.result.fills) {
        if (
            !isRecord(fill) ||
            typeof fill.restingOrderId !== 'string' ||
            !isUuidV7(fill.restingOrderId) ||
            !Number.isSafeInteger(fill.quantity) ||
            !Number.isSafeInteger(fill.priceUnits) ||
            !Number.isSafeInteger(fill.totalPriceUnits)
        ) {
            marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market policy returned an invalid fill.',
                'Рыночная политика вернула некорректную сделку.',
                503
            )
        }
        const maker = orderById.get(fill.restingOrderId)
        if (!maker)
            return marketFailure(
                'MMOOMM_MARKET_STATE_INVALID',
                'The market state is inconsistent with the fill.',
                'Данные рынка не соответствуют сделке.',
                503
            )
        const totalPriceUnits = (fill.quantity as number) * (fill.priceUnits as number)
        if (
            maker.itemCode !== params.expectedItemCode ||
            maker.side === params.expectedSide ||
            isAccountScopeEqual(maker.accountScope, params.expectedAccount.accountScope) ||
            (fill.quantity as number) > maker.remainingQuantity ||
            (fill.priceUnits as number) !== maker.limitPriceUnits ||
            !Number.isSafeInteger(totalPriceUnits) ||
            (fill.totalPriceUnits as number) !== totalPriceUnits
        ) {
            return marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market policy returned an invalid fill.',
                'Рыночная политика вернула некорректную сделку.',
                503
            )
        }
        const settlementKey = generateUuidV7()
        if (!isUuidV7(settlementKey))
            marketFailure(
                'MMOOMM_MARKET_UNAVAILABLE',
                'The market could not create a fill record.',
                'Не удалось создать запись сделки.',
                503
            )
        await createRuntimeMarketFill(params.executor, {
            ...params.scope,
            assetCode: maker.itemCode,
            settlementKey,
            makerOrderId: maker.orderId,
            takerOrderId,
            priceMinorUnits: String(fill.priceUnits),
            quantity: String(fill.quantity)
        })
    }
}

const persistTransition = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    command: ParsedMmoommRuntimeCommand
    scope: RuntimeMarketBookScope
    stateScope: RuntimeMarketBookStateScope
    bookScopeKey: string
    databaseRevision: number
    before: PolicyState
    account: AccountIdentity | null
    newOrderId?: string
    nowMs: number
    transition: PolicyTransition
}): Promise<Record<string, unknown>> => {
    if (!isRecord(params.transition.result) || !isRecord(params.transition.state)) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response is invalid.',
            'Ответ рыночной политики некорректен.',
            503
        )
    }
    const result = params.transition.result
    const expectedResultType = params.command.commandName === 'mmoomm.market.order.place' ? 'place' : 'cancel'
    if (result.type !== expectedResultType || result.operationId !== params.command.operationId) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response does not match this request.',
            'Ответ рыночной политики не соответствует запросу.',
            503
        )
    }
    if (!params.transition.changed || params.transition.replayed || (expectedResultType === 'place' && !params.account)) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy response is inconsistent.',
            'Ответ рыночной политики содержит противоречивые данные.',
            503
        )
    }
    const nextState = parsePolicyState(params.transition.state, params.bookScopeKey, params.databaseRevision + 1)
    const host = readHostCommand(params.transition)
    if (
        host.expectedRevision !== params.databaseRevision ||
        host.nextState.revision !== nextState.revision ||
        !sameMarketPolicyValue(host.nextState, params.transition.state)
    ) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy revision is invalid.',
            'Версия рыночной политики некорректна.',
            503
        )
    }
    const command = makePolicyCommand(params.command, params.command.payload) as MarketPolicyCommand
    const accountScope =
        params.account?.accountScope ??
        (command.type === 'cancel' ? params.before.orders.find((order) => order.orderId === command.orderId)?.accountScope : undefined)
    if (
        !accountScope ||
        !validateMarketPolicyTransition({
            before: params.before,
            after: nextState,
            result,
            effects: host.effects,
            command,
            accountScope,
            ...(params.newOrderId ? { newOrderId: params.newOrderId } : {}),
            nowMs: params.nowMs
        })
    ) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy returned an inconsistent transition.',
            'Рыночная политика вернула несогласованный переход.',
            503
        )
    }
    await applyEffects({
        executor: params.executor,
        context: params.context,
        operationId: params.command.operationId,
        nowMs: params.nowMs,
        currencyCode: params.scope.currencyCode,
        effects: host.effects
    })
    await persistOrderRows({
        executor: params.executor,
        context: params.context,
        command: params.command,
        scope: params.scope,
        before: params.before,
        after: nextState,
        account: params.account,
        result
    })
    if (expectedResultType === 'place') {
        await persistFills({
            executor: params.executor,
            context: params.context,
            scope: params.scope,
            result,
            before: params.before,
            expectedItemCode: params.command.payload.itemCode as string,
            expectedSide: params.command.payload.side as MarketOrderSide,
            expectedAccount: params.account as AccountIdentity
        })
    }
    const saved = await compareAndSetRuntimeMarketBookState(params.executor, {
        scope: params.stateScope,
        expectedRevision: params.databaseRevision,
        nextState: params.transition.state as Readonly<Record<string, unknown>>
    })
    if (!saved || saved.revision !== nextState.revision) {
        marketFailure(
            'MMOOMM_MARKET_WRITE_CONFLICT',
            'The order book changed while the request was being applied.',
            'Книга заявок изменилась во время выполнения запроса.'
        )
    }
    return result
}

const executeOrderMutation = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: Record<string, unknown>
    nowMs: number
    currencyCode: string
    store: ReturnType<typeof createMmoommDomainStore>
    bookScope: RuntimeMarketBookScope
    stateScope: RuntimeMarketBookStateScope
    bookScopeKey: string
    before: PolicyState
    databaseRevision: number
}): Promise<MmoommRuntimeCommandExecution> => {
    const policy = requirePolicy(params.policy)
    const place = params.command.commandName === 'mmoomm.market.order.place'
    const account = place ? currentAccount(params.context, params.payload) : null
    const targetOrderId = !place && typeof params.payload.orderId === 'string' ? params.payload.orderId : null
    const previousOperation = params.before.operations.find(
        (operation) => isRecord(operation) && operation.operationId === params.command.operationId
    )
    let orderToCancel: PolicyOrder | undefined
    let replayIdentity: AccountIdentity | undefined
    if (targetOrderId) {
        const existingOrder = params.before.orders.find((order) => order.orderId === targetOrderId)
        if (!existingOrder && isRecord(previousOperation)) {
            replayIdentity = parseAccountIdentity(previousOperation.accountScope)
        }
        if (!existingOrder && !replayIdentity)
            return marketFailure(
                'MMOOMM_MARKET_ORDER_NOT_FOUND',
                'The order is not available to this account.',
                'Заявка недоступна этому счёту.',
                404
            )
        orderToCancel = existingOrder
        const identity = existingOrder ? parseAccountIdentity(existingOrder.accountScope) : replayIdentity
        if (!identity) return commandUnavailable()
        if (identity.accountType === 'player' && identity.accountId !== canonicalizeOrganizationUserId(params.context.actorId)) {
            marketFailure(
                'MMOOMM_MARKET_ORDER_NOT_FOUND',
                'The order is not available to this account.',
                'Заявка недоступна этому счёту.',
                404
            )
        }
    }

    if (place) {
        const itemCode = typeof params.payload.itemCode === 'string' ? params.payload.itemCode : ''
        await assertMarketItem(params.store, itemCode)
    }

    const primaryAccount = account ?? (orderToCancel ? parseAccountIdentity(orderToCancel.accountScope) : replayIdentity ?? null)
    if (!primaryAccount)
        return marketFailure(
            'MMOOMM_MARKET_ORDER_NOT_FOUND',
            'The order is not available to this account.',
            'Заявка недоступна этому счёту.',
            404
        )
    const identities = resolveEffectScopes(
        params.before.orders.map((order) => ({ accountScope: order.accountScope })),
        primaryAccount
    )
    await lockMarketAccounts({ executor: params.executor, context: params.context, currencyCode: params.currencyCode, identities })

    if (account?.accountType === 'organization') await resolveOrganizationPermissions(params.context, params.store, account.accountId)
    const cancelIdentity = orderToCancel ? parseAccountIdentity(orderToCancel.accountScope) : replayIdentity
    if (cancelIdentity?.accountType === 'organization') {
        await resolveOrganizationPermissions(params.context, params.store, cancelIdentity.accountId)
    }

    const availableMoneyUnits =
        account && place && params.payload.side === 'buy'
            ? await walletBalanceFor(params.context, params.executor, params.currencyCode, account)
            : undefined
    const itemCode = typeof params.payload.itemCode === 'string' ? params.payload.itemCode : orderToCancel?.itemCode ?? ''
    const availableItemQuantity =
        account && place && params.payload.side === 'sell'
            ? await itemQuantityFor(params.context, params.executor, account, itemCode)
            : undefined
    const newOrderId = place ? generateUuidV7() : undefined
    if (newOrderId && !isUuidV7(newOrderId))
        marketFailure('MMOOMM_MARKET_UNAVAILABLE', 'The market could not create an order.', 'Не удалось создать заявку рынка.', 503)
    const trusted = {
        bookScopeKey: params.bookScopeKey,
        accountScope: primaryAccount.accountScope,
        nowMs: params.nowMs,
        ...(newOrderId ? { newOrderId } : {}),
        ...(availableMoneyUnits === undefined ? {} : { availableMoneyUnits }),
        ...(availableItemQuantity === undefined ? {} : { availableItemQuantity })
    }
    let rawTransition: unknown
    try {
        rawTransition = policy.transitionMmoommOrderBook({
            state: params.before,
            command: makePolicyCommand(params.command, params.payload),
            trusted
        })
    } catch {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_UNAVAILABLE',
            'The market policy could not complete this request.',
            'Рыночная политика не смогла выполнить запрос.',
            503
        )
    }
    const transition = transitionResult(rawTransition)
    if (transition.replayed === true) {
        const replayCommand = makePolicyCommand(params.command, params.payload) as MarketPolicyCommand
        const previous = params.before.operations.find(
            (operation) => isRecord(operation) && operation.operationId === params.command.operationId
        )
        if (
            transition.changed !== false ||
            transition.hostCommands?.length !== 0 ||
            !isRecord(transition.result) ||
            !isRecord(previous) ||
            previous.fingerprint !== marketPolicyCommandFingerprint(replayCommand) ||
            !sameMarketPolicyValue(previous.result, transition.result) ||
            !sameMarketPolicyValue(previous.accountScope, primaryAccount.accountScope)
        )
            return marketFailure(
                'MMOOMM_MARKET_POLICY_INVALID',
                'The market policy response is invalid.',
                'Ответ рыночной политики некорректен.',
                503
            )
        return {
            response: {
                marketCode: MMOOMM_MARKET_CODE,
                currencyCode: params.currencyCode,
                operationId: params.command.operationId,
                ...transition.result,
                replayed: true
            }
        }
    }
    if (
        place &&
        (!isRecord(transition.result) ||
            transition.result.orderId !== newOrderId ||
            transition.result.operationId !== params.command.operationId)
    ) {
        return marketFailure(
            'MMOOMM_MARKET_POLICY_INVALID',
            'The market policy returned an invalid order.',
            'Рыночная политика вернула некорректную заявку.',
            503
        )
    }
    const result = await persistTransition({
        executor: params.executor,
        context: params.context,
        command: params.command,
        scope: params.bookScope,
        stateScope: params.stateScope,
        bookScopeKey: params.bookScopeKey,
        databaseRevision: params.databaseRevision,
        before: params.before,
        account,
        ...(newOrderId ? { newOrderId } : {}),
        nowMs: params.nowMs,
        transition
    })
    return {
        response: { marketCode: MMOOMM_MARKET_CODE, currencyCode: params.currencyCode, operationId: params.command.operationId, ...result }
    }
}

/** Execute order-book reads and mutations in the caller's authenticated runtime command transaction. */
export const executeMmoommMarketOrderCommand = async (params: {
    executor: DbExecutor
    context: MmoommRuntimeCommandContext
    policy: MmoommCommandPolicy
    command: ParsedMmoommRuntimeCommand
    payload: Record<string, unknown>
    nowMs: number
}): Promise<MmoommRuntimeCommandExecution> => {
    if (!params.command.commandName.startsWith('mmoomm.market.')) return commandUnavailable()
    const parsed = marketOrderPayloadSchemas[params.command.commandName as keyof typeof marketOrderPayloadSchemas].safeParse(params.payload)
    if (!parsed.success) {
        throw new UpdateFailure(400, {
            error: 'Market command payload is invalid',
            code: 'MMOOMM_MARKET_PAYLOAD_INVALID',
            localizedMessage: { en: 'The market request is invalid.', ru: 'Запрос рынка заполнен неверно.' }
        })
    }
    const payload = parsed.data as Record<string, unknown>
    const currencyCode = await resolveCurrencyCode(params.executor, params.context.schemaName)
    const bookScope = createBookScope(params.context, currencyCode)
    const stateScope = createBookStateScope(params.context, currencyCode)
    const bookScopeKey = createBookScopeKey(currencyCode)
    const policy = requirePolicy(params.policy)
    if (params.command.commandName === 'mmoomm.market.orderbook.snapshot') {
        const { state } = await readStateAndRevision({
            executor: params.executor,
            scope: stateScope,
            policy,
            bookScopeKey
        })
        return snapshotResponse({
            state,
            context: params.context,
            executor: params.executor,
            account: currentAccount(params.context, payload),
            ...(typeof payload.itemCode === 'string' ? { requestedItemCode: payload.itemCode } : {}),
            currencyCode
        })
    }

    await lockRuntimeMarketBook(params.executor, bookScope)
    const { state, databaseRevision } = await readStateAndRevision({
        executor: params.executor,
        scope: stateScope,
        policy,
        bookScopeKey
    })
    const store = createMmoommDomainStore({
        executor: params.executor,
        schemaName: params.context.schemaName,
        workspaceId: params.context.workspaceId,
        workspacesEnabled: params.context.workspacesEnabled,
        actorId: params.context.actorId
    })
    return executeOrderMutation({
        executor: params.executor,
        context: params.context,
        policy: params.policy,
        command: params.command,
        payload,
        nowMs: params.nowMs,
        currencyCode,
        store,
        bookScope,
        stateScope,
        bookScopeKey,
        before: state,
        databaseRevision
    })
}
