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
    expect(saveResponse.ok(), `${label}: starting choices API response (HTTP ${saveResponse.status()})`).toBe(true)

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
