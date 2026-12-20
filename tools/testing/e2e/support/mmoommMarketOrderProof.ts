import { expect, type Locator, type Page } from '@playwright/test'
import { generateUuidV7 } from '@universo-react/utils'
import { withE2eDatabaseClient } from './backend/e2eDatabase.mjs'
import { executeMmoommRuntimeCommand, type MmoommRuntimeCommandApiSession } from './mmoommRuntimeCommandProof'

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
    if (!isRecord(value)) throw new Error(`${label} must be a record`)
    return value
}

const requireString = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is unavailable`)
    return value
}

const requireSafeInteger = (value: unknown, label: string): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
        throw new Error(`${label} must be a nonnegative safe integer`)
    return value
}

const requireMinorUnits = (value: unknown, label: string): bigint => {
    const text = requireString(value, label)
    if (!/^(0|[1-9][0-9]{0,18})$/u.test(text)) throw new Error(`${label} must be a nonnegative integer string`)
    return BigInt(text)
}

const readCommandResult = (
    command: Awaited<ReturnType<typeof executeMmoommRuntimeCommand>>,
    label: string,
    allowUnwrappedSnapshot = false
): Record<string, unknown> => {
    expect(command.status, `${label} must succeed`).toBe(200)
    const response = requireRecord(command.payload, `${label} response`)
    if (response.contractVersion === 1) {
        expect(response).toMatchObject({ contractVersion: 1, operationId: command.operationId, status: 'completed' })
        return requireRecord(response.result, `${label} result`)
    }
    if (typeof response.operationId === 'string') {
        expect(response.operationId, `${label} operation id`).toBe(command.operationId)
        return response
    }
    if (allowUnwrappedSnapshot) return response
    throw new Error(`${label} response does not match its operation id`)
}

const waitForRuntimeCommandResponse = (page: Page, commandName: string) =>
    page.waitForResponse(
        (response) => {
            const request = response.request()
            if (request.method() !== 'POST' || !request.url().includes('/runtime/mmoomm/commands')) return false
            try {
                const command = request.postDataJSON() as unknown
                return isRecord(command) && command.commandName === commandName
            } catch {
                return false
            }
        },
        { timeout: 60_000 }
    )

const readCapturedCommand = async (response: Awaited<ReturnType<typeof waitForRuntimeCommandResponse>>, label: string) => {
    expect(response.status(), `${label} response status`).toBe(200)
    const requestCommand = requireRecord(response.request().postDataJSON(), `${label} request command`)
    const operationId = requireString(requestCommand.operationId, `${label} operation id`)
    expect(operationId, `${label} operation id`).toMatch(UUID_V7_PATTERN)
    const result = readCommandResult(
        {
            operationId,
            status: response.status(),
            payload: (await response.json()) as Record<string, unknown>
        },
        label
    )
    return { operationId, payload: requireRecord(requestCommand.payload, `${label} request payload`), result }
}

const selectVisibleOption = async (select: Locator, textPattern: RegExp): Promise<void> => {
    const options = select.locator('option')
    for (let index = 0; index < (await options.count()); index += 1) {
        const option = options.nth(index)
        const label = (await option.textContent())?.trim() ?? ''
        if (textPattern.test(label)) {
            await select.selectOption({ label })
            return
        }
    }
    throw new Error(`No visible select option matched ${String(textPattern)}`)
}

export const runMmoommMarketOrderAcceptance = async (input: {
    page: Page
    gameUi: Locator
    api: MmoommRuntimeCommandApiSession
    applicationId: string
    widgetId: string
    organizationId: string
    organizationName: string
    label: string
    captureOpenOrder: () => Promise<void>
}): Promise<Record<string, unknown>> => {
    const { page, gameUi, api, applicationId, widgetId, organizationId, organizationName, label, captureOpenOrder } = input
    const execute = async (commandName: string, payload: Record<string, unknown>, operationId?: string) =>
        executeMmoommRuntimeCommand(api, { applicationId, widgetId, commandName, payload, operationId })
    const runRequired = async (commandName: string, payload: Record<string, unknown>, operationId?: string) =>
        readCommandResult(
            await execute(commandName, payload, operationId),
            `${label}: ${commandName}`,
            commandName === 'mmoomm.market.orderbook.snapshot' || commandName === 'mmoomm.organization.treasury.snapshot'
        )

    const playerSnapshotBefore = await runRequired('mmoomm.market.orderbook.snapshot', {
        accountType: 'player',
        itemCode: 'ORE'
    })
    const playerAccountBefore = requireRecord(playerSnapshotBefore.account, `${label}: initial player market account`)
    const playerBalanceBefore = requireMinorUnits(playerAccountBefore.balanceMinorUnits, `${label}: initial player balance`)
    const playerItemsBefore = requireSafeInteger(playerAccountBefore.itemQuantity, `${label}: initial player ORE quantity`)
    expect(playerBalanceBefore, `${label}: player wallet must fund the small treasury and market actions`).toBeGreaterThanOrEqual(4n)
    expect(playerItemsBefore, `${label}: player must have one ORE to move into organization storage`).toBeGreaterThanOrEqual(1)

    const treasuryBefore = await runRequired('mmoomm.organization.treasury.snapshot', { organizationId })
    const initialTreasury = requireMinorUnits(treasuryBefore.balanceMinorUnits, `${label}: initial organization treasury`)
    expect(initialTreasury, `${label}: new organization treasury starts empty`).toBe(0n)

    const organizationWindow = gameUi.locator('[data-mmoomm-window="organization"]')
    const organizationToggle = gameUi.locator('[data-mmoomm-window-toggle="organization"]')
    await expect(organizationToggle, `${label}: organization window control`).toBeVisible()
    if ((await organizationToggle.getAttribute('aria-pressed')) !== 'true') await organizationToggle.click()
    await expect(organizationWindow, `${label}: organization window`).toBeVisible()
    const organizationPanel = organizationWindow.locator('[data-mmoomm-organization]')
    await expect(organizationPanel, `${label}: organization panel`).toBeVisible()
    const organizationSelect = organizationPanel.getByRole('combobox', { name: 'Organization', exact: true })
    const refreshOrganizations = organizationPanel.getByRole('button', { name: 'Refresh organizations', exact: true })
    await refreshOrganizations.click()
    await expect(organizationSelect, `${label}: refreshed organization list`).toBeEnabled({ timeout: 60_000 })
    await expect(
        organizationSelect.locator('option').filter({ hasText: organizationName }),
        `${label}: refreshed organization list contains the created organization`
    ).toHaveCount(1, { timeout: 60_000 })
    await organizationSelect.selectOption({ label: organizationName })
    await expect(organizationPanel.getByRole('status').first()).toHaveText('Organization data is up to date.', { timeout: 60_000 })

    const storageSection = organizationPanel.getByRole('heading', { name: 'Shared storage', exact: true }).locator('xpath=..')
    await storageSection.getByRole('textbox', { name: 'Resource code', exact: true }).fill('ORE')
    await storageSection.getByRole('spinbutton', { name: 'Quantity', exact: true }).first().fill('1')
    const storageDepositResponse = waitForRuntimeCommandResponse(page, 'mmoomm.organization.storage.deposit')
    await storageSection.getByRole('button', { name: 'Deposit cargo', exact: true }).click()
    await readCapturedCommand(await storageDepositResponse, `${label}: deposit ORE into organization storage`)
    await expect(organizationPanel.getByRole('status').first()).toHaveText('Organization data is up to date.', { timeout: 60_000 })
    const playerAfterStorageDeposit = await runRequired('mmoomm.market.orderbook.snapshot', {
        accountType: 'player',
        itemCode: 'ORE'
    })
    const playerItemsAfterStorageDeposit = requireSafeInteger(
        requireRecord(playerAfterStorageDeposit.account, `${label}: player after storage deposit`).itemQuantity,
        `${label}: player ORE after storage deposit`
    )
    expect(playerItemsAfterStorageDeposit).toBe(playerItemsBefore - 1)

    const marketInventorySelect = organizationPanel.getByRole('combobox', { name: 'Stored item', exact: true })
    await selectVisibleOption(marketInventorySelect, /ore/iu)
    const marketInventoryResponse = waitForRuntimeCommandResponse(page, 'mmoomm.organization.market-inventory.deposit')
    await organizationPanel.getByRole('button', { name: 'Transfer to market inventory', exact: true }).click()
    await readCapturedCommand(await marketInventoryResponse, `${label}: transfer ORE to organization market inventory`)
    await expect(organizationPanel.getByRole('status').first()).toHaveText('Organization data is up to date.', { timeout: 60_000 })

    const treasuryDepositResponse = waitForRuntimeCommandResponse(page, 'mmoomm.organization.treasury.deposit')
    await organizationPanel.getByRole('textbox', { name: 'Amount', exact: true }).fill('0.002')
    await organizationPanel.getByRole('button', { name: 'Deposit from personal wallet', exact: true }).click()
    const treasuryDeposit = await readCapturedCommand(await treasuryDepositResponse, `${label}: fund organization treasury`)
    expect(treasuryDeposit.result).toMatchObject({ movement: 'deposit', amountMinorUnits: '2', balanceMinorUnits: '2' })
    await expect(organizationPanel.getByRole('status').first()).toHaveText('Organization data is up to date.', { timeout: 60_000 })

    const marketToggle = gameUi.locator('[data-mmoomm-window-toggle="market"]')
    await expect(marketToggle, `${label}: market window control`).toBeVisible()
    if ((await marketToggle.getAttribute('aria-pressed')) !== 'true') await marketToggle.click()
    const marketPanel = gameUi.locator('[data-mmoomm-market]')
    await expect(marketPanel, `${label}: market panel`).toBeVisible()
    await expect(marketPanel.getByRole('status').first()).toHaveText('Market data is up to date.', { timeout: 60_000 })

    const item = requireRecordArray(playerSnapshotBefore.catalog, `${label}: market catalog`).find((candidate) => candidate.code === 'ORE')
    if (!item || !isRecord(item.name)) throw new Error(`${label}: ORE is missing from the localized market catalog`)
    const itemNameEn = requireString(item.name.en, `${label}: ORE name`)
    const itemLabel = `${itemNameEn} · ${requireString(item.unitCode, `${label}: ORE unit`)}`
    const accountSelect = marketPanel.getByRole('combobox', { name: 'Account', exact: true })
    const itemSelect = marketPanel.getByRole('combobox', { name: 'Item', exact: true })
    const sideSelect = marketPanel.getByRole('combobox', { name: 'Order side', exact: true })
    const quantityInput = marketPanel.getByRole('textbox', { name: 'Quantity', exact: true })
    const priceInput = marketPanel.getByRole('textbox', { name: 'Limit price per item', exact: true })
    const orderEntry = marketPanel.locator('section.mmoomm-browser-ui__panel').filter({ hasText: 'Place order' })
    await expect(orderEntry, `${label}: order form panel`).toHaveCount(1)
    const orderValidation = orderEntry.locator('.mmoomm-browser-ui__panel-summary')
    await itemSelect.selectOption({ label: itemLabel })
    await accountSelect.selectOption({ label: `${organizationName} · Owner` })
    await sideSelect.selectOption('buy')
    await quantityInput.fill('0')
    await priceInput.fill('0.001')
    await expect(orderValidation, `${label}: invalid quantity is explained in English`).toHaveText(
        'Enter a whole quantity from 1 to 1,000,000.'
    )
    const placeOrderButton = marketPanel.getByRole('button', { name: 'Place order', exact: true })
    await expect(placeOrderButton, `${label}: invalid quantity disables order placement`).toBeDisabled()
    await quantityInput.fill('2')
    await expect(placeOrderButton).toBeEnabled()
    await placeOrderButton.focus()
    await expect(placeOrderButton).toBeFocused()

    const concurrentTreasuryOperationId = generateUuidV7()
    expect(concurrentTreasuryOperationId).toMatch(UUID_V7_PATTERN)
    const organizationBuyResponse = waitForRuntimeCommandResponse(page, 'mmoomm.market.order.place')
    const organizationBuyClick = placeOrderButton.press('Enter')
    const concurrentDeposit = execute(
        'mmoomm.organization.treasury.deposit',
        { organizationId, amountMinorUnits: 1 },
        concurrentTreasuryOperationId
    )
    const [organizationBuyResponseValue, concurrentDepositCommand] = await Promise.all([
        organizationBuyResponse,
        concurrentDeposit,
        organizationBuyClick
    ] as const)
    const organizationBuy = await readCapturedCommand(organizationBuyResponseValue, `${label}: organization buy order`)
    const concurrentDepositResult = readCommandResult(concurrentDepositCommand, `${label}: concurrent treasury deposit`)
    expect(concurrentDepositResult).toMatchObject({ movement: 'deposit', amountMinorUnits: '1' })
    expect(organizationBuy.payload).toMatchObject({
        accountType: 'organization',
        organizationId,
        side: 'buy',
        itemCode: 'ORE',
        quantity: 2,
        limitPriceUnits: 1
    })
    expect(organizationBuy.result).toMatchObject({ type: 'place', status: 'open', filledQuantity: 0, remainingQuantity: 2 })
    const organizationBuyOrderId = requireString(organizationBuy.result.orderId, `${label}: organization buy order id`)
    expect(organizationBuyOrderId).toMatch(UUID_V7_PATTERN)
    await expect(marketPanel.getByRole('button', { name: 'Cancel order', exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(marketPanel.getByRole('status').first()).toHaveText('Market data is up to date.', { timeout: 60_000 })

    const organizationCancelResponse = waitForRuntimeCommandResponse(page, 'mmoomm.market.order.cancel')
    await marketPanel.getByRole('button', { name: 'Cancel order', exact: true }).click()
    const organizationCancel = await readCapturedCommand(await organizationCancelResponse, `${label}: cancel organization buy order`)
    expect(organizationCancel.result).toMatchObject({
        type: 'cancel',
        orderId: organizationBuyOrderId,
        side: 'buy',
        cancelledQuantity: 2,
        releasedMoneyUnits: 2,
        releasedItemQuantity: 0
    })
    await expect(marketPanel.getByText('You have no open orders for this item and account.', { exact: true })).toBeVisible({
        timeout: 60_000
    })

    await sideSelect.selectOption('sell')
    await quantityInput.fill('1')
    await priceInput.fill('0.001')
    const organizationSellResponse = waitForRuntimeCommandResponse(page, 'mmoomm.market.order.place')
    await marketPanel.getByRole('button', { name: 'Place order', exact: true }).click()
    const organizationSell = await readCapturedCommand(await organizationSellResponse, `${label}: organization sell order`)
    expect(organizationSell.payload).toMatchObject({
        accountType: 'organization',
        organizationId,
        side: 'sell',
        itemCode: 'ORE',
        quantity: 1,
        limitPriceUnits: 1
    })
    expect(organizationSell.result).toMatchObject({ type: 'place', status: 'open', filledQuantity: 0, remainingQuantity: 1 })
    const organizationSellOrderId = requireString(organizationSell.result.orderId, `${label}: organization sell order id`)
    expect(organizationSellOrderId).toMatch(UUID_V7_PATTERN)
    await expect(marketPanel.getByRole('status').first()).toHaveText('Market data is up to date.', { timeout: 60_000 })

    await accountSelect.selectOption({ label: 'Personal wallet and market inventory' })
    await expect(marketPanel.getByRole('status').first()).toHaveText('Market data is up to date.', { timeout: 60_000 })
    await sideSelect.selectOption('buy')
    await quantityInput.fill('3')
    await priceInput.fill('0.001')
    const playerBuyOperationId = generateUuidV7()
    const playerBuyPayload = {
        accountType: 'player',
        side: 'buy',
        itemCode: 'ORE',
        quantity: 3,
        limitPriceUnits: 1
    }
    const concurrentFirstPlacementCommands = await Promise.all([
        execute('mmoomm.market.order.place', playerBuyPayload, playerBuyOperationId),
        execute('mmoomm.market.order.place', playerBuyPayload, playerBuyOperationId)
    ])
    const playerBuy = {
        operationId: playerBuyOperationId,
        payload: playerBuyPayload,
        result: readCommandResult(concurrentFirstPlacementCommands[0], `${label}: first player buy order request`)
    }
    const concurrentFirstPlacementReplay = readCommandResult(
        concurrentFirstPlacementCommands[1],
        `${label}: concurrent first player buy order request`
    )
    expect(concurrentFirstPlacementReplay, `${label}: simultaneous first requests share one settlement result`).toEqual(playerBuy.result)
    expect(playerBuy.result).toMatchObject({
        type: 'place',
        status: 'partially_filled',
        filledQuantity: 1,
        remainingQuantity: 2,
        fills: [{ restingOrderId: organizationSellOrderId, quantity: 1, priceUnits: 1, totalPriceUnits: 1 }]
    })
    const playerBuyOrderId = requireString(playerBuy.result.orderId, `${label}: player buy order id`)
    expect(playerBuyOrderId).toMatch(UUID_V7_PATTERN)
    await marketPanel.locator('[data-market-action="refresh"]').click()
    await expect(marketPanel.getByRole('button', { name: 'Cancel order', exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(marketPanel.getByRole('status').first()).toHaveText('Market data is up to date.', { timeout: 60_000 })
    const openOrderCard = marketPanel.locator('.mmoomm-browser-ui__market-order').first()
    await expect(openOrderCard, `${label}: partial-fill order is visible without a technical identifier`).toContainText(itemNameEn)
    await expect(openOrderCard, `${label}: visible order shows remaining and original quantity`).toContainText('2 / 3')
    await expect(openOrderCard, `${label}: visible order shows its localized unit price`).toContainText('0.001')
    await expect(openOrderCard.getByRole('button', { name: 'Cancel order', exact: true })).toBeEnabled()
    await captureOpenOrder()

    const playerCancelResponse = waitForRuntimeCommandResponse(page, 'mmoomm.market.order.cancel')
    await marketPanel.getByRole('button', { name: 'Cancel order', exact: true }).click()
    const playerCancel = await readCapturedCommand(await playerCancelResponse, `${label}: cancel remaining player buy quantity`)
    expect(playerCancel.result).toMatchObject({
        type: 'cancel',
        orderId: playerBuyOrderId,
        side: 'buy',
        cancelledQuantity: 2,
        releasedMoneyUnits: 2,
        releasedItemQuantity: 0
    })
    await expect(marketPanel.getByText('You have no open orders for this item and account.', { exact: true })).toBeVisible({
        timeout: 60_000
    })

    const replayCommands = await Promise.all([
        execute('mmoomm.market.order.place', playerBuy.payload, playerBuy.operationId),
        execute('mmoomm.market.order.place', playerBuy.payload, playerBuy.operationId)
    ])
    const replayResults = replayCommands.map((command) => readCommandResult(command, `${label}: concurrent replay of player buy order`))
    for (const replayResult of replayResults) {
        expect(replayResult).toMatchObject({
            type: 'place',
            orderId: playerBuyOrderId,
            status: 'partially_filled',
            filledQuantity: 1,
            remainingQuantity: 2
        })
    }
    expect(replayResults[0]).toEqual(replayResults[1])

    const [playerSnapshotAfter, organizationSnapshotAfter, treasuryAfter] = await Promise.all([
        runRequired('mmoomm.market.orderbook.snapshot', { accountType: 'player', itemCode: 'ORE' }),
        runRequired('mmoomm.market.orderbook.snapshot', { accountType: 'organization', organizationId, itemCode: 'ORE' }),
        runRequired('mmoomm.organization.treasury.snapshot', { organizationId })
    ])
    const playerAccountAfter = requireRecord(playerSnapshotAfter.account, `${label}: final player market account`)
    const organizationAccountAfter = requireRecord(organizationSnapshotAfter.account, `${label}: final organization market account`)
    const playerBalanceAfter = requireMinorUnits(playerAccountAfter.balanceMinorUnits, `${label}: final player balance`)
    const organizationBalanceAfter = requireMinorUnits(treasuryAfter.balanceMinorUnits, `${label}: final organization treasury`)
    expect(playerBalanceAfter).toBe(playerBalanceBefore - 4n)
    expect(organizationBalanceAfter).toBe(4n)
    expect(requireSafeInteger(playerAccountAfter.itemQuantity, `${label}: final player ORE quantity`)).toBe(playerItemsBefore)
    expect(requireSafeInteger(organizationAccountAfter.itemQuantity, `${label}: final organization ORE quantity`)).toBe(0)
    expect(organizationSnapshotAfter.ownOrders).toEqual([])
    expect(playerSnapshotAfter.ownOrders).toEqual([])

    const orderIds = [organizationBuyOrderId, organizationSellOrderId, playerBuyOrderId]
    const databaseProof = await withE2eDatabaseClient(async (client) => {
        const orders = await client.query<{ id: string; status: string; remainingQuantity: string }>(
            `SELECT id::text AS "id", status, remaining_quantity::text AS "remainingQuantity"
         FROM applications.obj_runtime_market_orders
        WHERE application_id = $1::uuid AND id = ANY($2::uuid[])
        ORDER BY id`,
            [applicationId, orderIds]
        )
        const fills = await client.query<{
            settlementKey: string
            makerOrderId: string
            takerOrderId: string
            quantity: string
            price: string
        }>(
            `SELECT settlement_key::text AS "settlementKey",
              maker_order_id::text AS "makerOrderId",
              taker_order_id::text AS "takerOrderId",
              quantity::text AS "quantity",
              price_minor_units::text AS "price"
         FROM applications.obj_runtime_market_fills
        WHERE application_id = $1::uuid AND maker_order_id = $2::uuid AND taker_order_id = $3::uuid`,
            [applicationId, organizationSellOrderId, playerBuyOrderId]
        )
        const events = await client.query<{ eventType: string; eventCount: number }>(
            `SELECT event_type AS "eventType", COUNT(*)::int AS "eventCount"
         FROM applications.obj_runtime_market_order_events
        WHERE application_id = $1::uuid AND order_id = ANY($2::uuid[])
        GROUP BY event_type ORDER BY event_type`,
            [applicationId, orderIds]
        )
        const treasuryAccount = await client.query<{ accountId: string; workspaceScope: string; currencyCode: string }>(
            `SELECT account.id::text AS "accountId",
              account.workspace_scope AS "workspaceScope",
              account.currency_code AS "currencyCode"
         FROM applications.obj_runtime_organization_treasury_movements AS movement
         JOIN applications.obj_runtime_organization_treasury_accounts AS account
           ON account.id = movement.account_id
        WHERE movement.application_id = $1::uuid
          AND movement.organization_id = $2::uuid
          AND movement.operation_id = $3::uuid
          AND movement.kind = 'credit'
          AND account.application_id = $1::uuid
          AND account.organization_id = $2::uuid
          AND account.currency_code = $4`,
            [
                applicationId,
                organizationId,
                treasuryDeposit.operationId,
                requireString(treasuryBefore.currencyCode, `${label}: treasury currency`)
            ]
        )
        expect(treasuryAccount.rows, `${label}: funding operation must resolve to one scoped treasury account`).toHaveLength(1)
        const treasuryScope = treasuryAccount.rows[0]
        expect(treasuryScope.workspaceScope).toMatch(/^(?:global|[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/iu)

        const marketAccountScope = await client.query<{ workspaceId: string | null; currencyCode: string }>(
            `SELECT workspace_id::text AS "workspaceId", currency_code AS "currencyCode"
         FROM applications.obj_runtime_market_orders
        WHERE application_id = $1::uuid AND id = $2::uuid`,
            [applicationId, organizationBuyOrderId]
        )
        expect(marketAccountScope.rows, `${label}: market order must resolve to one runtime workspace scope`).toHaveLength(1)
        expect(treasuryScope.workspaceScope).toBe(marketAccountScope.rows[0].workspaceId ?? 'global')
        expect(treasuryScope.currencyCode).toBe(marketAccountScope.rows[0].currencyCode)

        const treasuryMovements = await client.query<{ movementCount: number; netBalanceMinorUnits: string }>(
            `SELECT COUNT(*)::int AS "movementCount",
              COALESCE(SUM(CASE WHEN kind = 'credit' THEN amount_minor_units ELSE -amount_minor_units END), 0)::text AS "netBalanceMinorUnits"
         FROM applications.obj_runtime_organization_treasury_movements
        WHERE account_id = $1::uuid`,
            [treasuryScope.accountId]
        )
        return {
            orders: orders.rows,
            fills: fills.rows,
            events: events.rows,
            treasury: {
                ...(treasuryMovements.rows[0] ?? { movementCount: 0, netBalanceMinorUnits: '0' }),
                accountId: treasuryScope.accountId,
                workspaceScope: treasuryScope.workspaceScope,
                currencyCode: treasuryScope.currencyCode
            }
        }
    })
    expect(databaseProof.orders).toEqual(
        [
            { id: organizationBuyOrderId, status: 'cancelled', remainingQuantity: '0' },
            { id: organizationSellOrderId, status: 'filled', remainingQuantity: '0' },
            { id: playerBuyOrderId, status: 'cancelled', remainingQuantity: '0' }
        ].sort((left, right) => left.id.localeCompare(right.id))
    )
    expect(databaseProof.fills).toHaveLength(1)
    expect(databaseProof.fills[0]).toMatchObject({
        makerOrderId: organizationSellOrderId,
        takerOrderId: playerBuyOrderId,
        quantity: '1',
        price: '1'
    })
    const eventCounts = Object.fromEntries(databaseProof.events.map((row) => [row.eventType, row.eventCount]))
    expect(eventCounts).toEqual({ 'order.cancelled': 2, 'order.filled': 1, 'order.placed': 3 })
    expect(databaseProof.treasury).toMatchObject({ movementCount: 5, netBalanceMinorUnits: '4' })

    return {
        itemCode: 'ORE',
        currencyCode: requireString(playerSnapshotAfter.currencyCode, `${label}: market currency`),
        operations: {
            organizationBuy: organizationBuy.operationId,
            organizationCancel: organizationCancel.operationId,
            organizationSell: organizationSell.operationId,
            playerBuy: playerBuy.operationId,
            playerCancel: playerCancel.operationId,
            concurrentTreasuryDeposit: concurrentTreasuryOperationId,
            concurrentFirstPlacementRequests: concurrentFirstPlacementCommands.length,
            concurrentPlayerBuyReplays: 2
        },
        orders: {
            organizationBuy: organizationBuyOrderId,
            organizationSell: organizationSellOrderId,
            playerBuy: playerBuyOrderId
        },
        balances: {
            playerBefore: playerBalanceBefore.toString(),
            playerAfter: playerBalanceAfter.toString(),
            organizationTreasuryAfter: organizationBalanceAfter.toString()
        },
        inventory: {
            playerBefore: playerItemsBefore,
            playerAfterStorageDeposit: playerItemsAfterStorageDeposit,
            playerAfterMarketPurchase: requireSafeInteger(playerAccountAfter.itemQuantity, `${label}: final player ORE quantity`)
        },
        quantities: {
            playerOreBefore: playerItemsBefore,
            playerOreAfter: requireSafeInteger(playerAccountAfter.itemQuantity, `${label}: final player ORE quantity`),
            organizationOreAfter: requireSafeInteger(organizationAccountAfter.itemQuantity, `${label}: final organization ORE quantity`)
        },
        database: {
            orderCount: databaseProof.orders.length,
            fillCount: databaseProof.fills.length,
            fillQuantity: 1,
            orderEventCounts: eventCounts,
            organizationTreasuryMovementCount: databaseProof.treasury?.movementCount ?? 0,
            organizationTreasuryNetMinorUnits: databaseProof.treasury?.netBalanceMinorUnits ?? '0',
            organizationTreasuryWorkspaceAligned: true,
            organizationTreasuryCurrencyCode: databaseProof.treasury?.currencyCode ?? null
        }
    }
}

const requireRecordArray = (value: unknown, label: string): Record<string, unknown>[] => {
    if (!Array.isArray(value) || !value.every(isRecord)) throw new Error(`${label} must be an array of records`)
    return value
}
