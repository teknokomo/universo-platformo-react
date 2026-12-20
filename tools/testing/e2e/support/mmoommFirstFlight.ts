import type { Page } from '@playwright/test'
import { expect } from '../fixtures/test'

export const completeMmoommFirstFlight = async (page: Page, label: string): Promise<void> => {
    const canvas = page.locator('[data-playcanvas-runtime] canvas')
    const shipAlreadyAssigned = (await canvas.getAttribute('data-local-ship-id-assigned')) === 'true'
    const expectAuthoritativeShip = async (): Promise<void> => {
        await expect(canvas, `${label}: the pilot receives its authoritative ship`).toHaveAttribute('data-local-ship-id-assigned', 'true', {
            timeout: 180_000
        })
        await expect
            .poll(async () => Number(await canvas.getAttribute('data-ship-count')), {
                message: `${label}: the authoritative ship appears in the room state`,
                timeout: 180_000
            })
            .toBeGreaterThan(0)
    }

    const onboarding = page.locator('[data-mmoomm-onboarding]')
    await expect(onboarding, `${label}: first-flight onboarding`).toBeVisible({ timeout: 120_000 })

    const htmlLocale = (await page.locator('html').getAttribute('lang'))?.toLowerCase() ?? ''
    const locale = htmlLocale.startsWith('ru') ? 'ru' : 'en'
    const fieldLabels =
        locale === 'ru' ? ['Аватар робота', 'Стартовый корабль', 'Начальный мир'] : ['Robot avatar', 'Starter ship', 'Starting world']
    const takeControlLabel = locale === 'ru' ? 'Взять управление кораблём' : 'Take ship control'
    const fields = fieldLabels.map((fieldLabel) => onboarding.getByRole('combobox', { name: fieldLabel, exact: true }))
    const overviewWindow = page.locator('[data-mmoomm-window="overview"]')
    const maximizeButton = overviewWindow.locator('[data-mmoomm-window-action="maximize"]')
    const runtimeControls = page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui').first()
    let restoreOverviewWindow = false

    if (!(await fields[0].isVisible())) {
        await expect(maximizeButton, `${label}: maximize the first-flight window`).toBeVisible()
        await maximizeButton.click()
        restoreOverviewWindow = true
    }

    if (!(await fields[0].isVisible())) {
        const refreshLabel = locale === 'ru' ? 'Обновить' : 'Refresh'
        const refreshButton = onboarding.getByRole('button', { name: refreshLabel, exact: true })
        await expect(refreshButton, `${label}: profile recovery action`).toBeEnabled({ timeout: 30_000 })
        const responsePromise = page.waitForResponse(
            (response) => {
                const request = response.request()
                return (
                    request.method() === 'POST' &&
                    new URL(response.url()).pathname.endsWith('/runtime/mmoomm/commands') &&
                    request.postData()?.includes('"commandName":"mmoomm.onboarding.snapshot"') === true
                )
            },
            { timeout: 30_000 }
        )
        let snapshotResponse: Awaited<typeof responsePromise> | null = null
        try {
            await refreshButton.click()
            snapshotResponse = await responsePromise
        } catch {
            snapshotResponse = null
        }

        let responseSummary = 'no onboarding snapshot response within 30 seconds'
        if (snapshotResponse) {
            const payload: unknown = await snapshotResponse.json().catch(() => null)
            const record =
                typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null
            const errorRecord =
                record?.error && typeof record.error === 'object' && !Array.isArray(record.error)
                    ? (record.error as Record<string, unknown>)
                    : null
            const resultRecord =
                record?.result && typeof record.result === 'object' && !Array.isArray(record.result)
                    ? (record.result as Record<string, unknown>)
                    : null
            const code = typeof record?.code === 'string' ? record.code : typeof errorRecord?.code === 'string' ? errorRecord.code : null
            const status = typeof record?.status === 'string' ? record.status : null
            const resultKeys = resultRecord ? Object.keys(resultRecord).sort().join(',') : null
            responseSummary = [
                `HTTP ${snapshotResponse.status()}`,
                status ? `status ${status}` : null,
                code ? `code ${code}` : null,
                resultKeys ? `result keys ${resultKeys}` : null
            ]
                .filter((part): part is string => part !== null)
                .join('; ')
        }
        await expect(fields[0], `${label}: first-flight choices are visible after profile refresh (${responseSummary})`).toBeVisible({
            timeout: 30_000
        })
    }

    await expect(fields[0], `${label}: first-flight choices are visible`).toBeVisible()

    const selectedValues: string[] = []
    for (const [index, select] of fields.entries()) {
        const fieldLabel = fieldLabels[index]
        await expect(select, `${label}: ${fieldLabel}`).toBeVisible()
        await expect(select.locator('option').nth(1), `${label}: ${fieldLabel} has a starting choice`).toBeAttached()
        const firstChoice = await select.locator('option').nth(1).getAttribute('value')
        expect(firstChoice, `${label}: ${fieldLabel} has a non-empty choice value`).toBeTruthy()
        const startingChoice = index === 2 ? 'SOL' : (firstChoice as string)
        if (index === 2) {
            await expect(select.locator('option[value="SOL"]'), `${label}: the authored starting world is available`).toHaveCount(1)
        }
        selectedValues.push(startingChoice)
        if (!shipAlreadyAssigned) await select.selectOption(startingChoice)
    }

    if (shipAlreadyAssigned) {
        for (const [index, select] of fields.entries()) {
            await expect(select, `${label}: saved ${fieldLabels[index]} is selected`).not.toHaveValue('')
        }
        await expectAuthoritativeShip()
        if (restoreOverviewWindow) await maximizeButton.click()
        return
    }

    const saveLabel = locale === 'ru' ? 'Сохранить параметры старта' : 'Save starting choices'
    const saveResponsePromise = page.waitForResponse((response) => {
        const request = response.request()
        const postData = request.postData()
        return (
            request.method() === 'POST' &&
            new URL(response.url()).pathname.endsWith('/runtime/mmoomm/commands') &&
            postData?.includes('"commandName":"mmoomm.onboarding.update"') === true
        )
    })
    await onboarding.getByRole('button', { name: saveLabel, exact: true }).click()
    const saveResponse = await saveResponsePromise
    const savePayload: unknown = await saveResponse.json().catch(() => null)
    const saveRecord =
        typeof savePayload === 'object' && savePayload !== null && !Array.isArray(savePayload)
            ? (savePayload as Record<string, unknown>)
            : null
    const saveError = typeof saveRecord?.error === 'string' ? saveRecord.error : null
    const saveCode = typeof saveRecord?.code === 'string' ? saveRecord.code : null
    const saveDetails = [saveCode, saveError].filter((value): value is string => value !== null).join(': ')
    expect(
        saveResponse.ok(),
        `${label}: starting choices API response (HTTP ${saveResponse.status()}${saveDetails ? `, ${saveDetails}` : ''})`
    ).toBe(true)

    const reconnectLabel = locale === 'ru' ? 'Переподключиться и применить начало игры' : 'Reconnect to apply starting choices'
    const reconnect = onboarding.getByRole('button', { name: reconnectLabel, exact: true })
    await expect(reconnect, `${label}: saved starting choices require a reconnect`).toBeVisible({ timeout: 120_000 })
    await reconnect.click()

    await expect(onboarding, `${label}: first-flight settings survive reconnect`).toBeVisible({ timeout: 120_000 })
    for (const [index, select] of fields.entries()) {
        await expect(select, `${label}: saved ${fieldLabels[index]} survives reconnect`).toHaveValue(selectedValues[index])
    }

    if (restoreOverviewWindow) {
        await maximizeButton.click()
        restoreOverviewWindow = false
    }
    if ((await canvas.getAttribute('data-local-ship-id-assigned')) !== 'true') {
        const takeControl = runtimeControls.getByRole('button', { name: takeControlLabel, exact: true })
        await expect(takeControl, `${label}: bootstrap ship control action`).toBeVisible({ timeout: 120_000 })
        await expect(takeControl, `${label}: bootstrap ship control action is enabled after realtime connects`).toBeEnabled({
            timeout: 120_000
        })
        await takeControl.click()
    }
    await expectAuthoritativeShip()
    if (restoreOverviewWindow) await maximizeButton.click()
}
