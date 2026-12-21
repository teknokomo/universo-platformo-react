import type { Page } from '@playwright/test'
import { expect } from '../fixtures/test'

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

export const saveMmoommPilotPreferencesThroughUi = async (
    page: Page,
    label: string
): Promise<{ readonly locale: 'ru'; readonly theme: 'dark'; readonly cameraSensitivity: 145 }> => {
    const onboarding = page.locator('[data-mmoomm-onboarding]')
    const locale = onboarding.locator('[data-onboarding-field="locale"]')
    const theme = onboarding.locator('[data-onboarding-field="theme"]')
    const sensitivity = onboarding.locator('[data-onboarding-field="camera-sensitivity"]')
    const overviewWindow = page.locator('[data-mmoomm-window="overview"]')
    const maximizeButton = overviewWindow.locator('[data-mmoomm-window-action="maximize"]')
    let restoreOverviewWindow = false

    await expect(onboarding, `${label}: pilot onboarding panel`).toBeVisible({ timeout: 120_000 })
    if (!(await locale.isVisible())) {
        await expect(maximizeButton, `${label}: maximize the first-flight settings window`).toBeVisible()
        await maximizeButton.click()
        restoreOverviewWindow = true
    }

    await expect(locale, `${label}: locale preference`).toBeVisible()
    await expect(theme, `${label}: theme preference`).toBeVisible()
    await expect(sensitivity, `${label}: camera sensitivity preference`).toBeVisible()
    await locale.selectOption('ru')
    await theme.selectOption('dark')
    await sensitivity.fill('145')

    const saveResponsePromise = page.waitForResponse(
        (response) => {
            const request = response.request()
            return (
                request.method() === 'POST' &&
                new URL(response.url()).pathname.endsWith('/runtime/mmoomm/commands') &&
                request.postData()?.includes('"commandName":"mmoomm.onboarding.update"') === true
            )
        },
        { timeout: 30_000 }
    )
    await onboarding.getByRole('button', { name: 'Save settings', exact: true }).click()
    const saveResponse = await saveResponsePromise
    expect(saveResponse.status(), `${label}: authenticated preference update`).toBe(200)

    const payload: unknown = await saveResponse.json()
    if (!isRecord(payload) || !isRecord(payload.result) || !isRecord(payload.result.settings)) {
        throw new Error(`${label}: preference update returned an invalid runtime result`)
    }
    expect(payload.result.settingsConfigured, `${label}: settings are marked configured`).toBe(true)
    expect(payload.result.settings).toEqual({ locale: 'ru', theme: 'dark', cameraSensitivity: 145 })
    await expect(locale, `${label}: saved locale`).toHaveValue('ru')
    await expect(theme, `${label}: saved theme`).toHaveValue('dark')
    await expect(sensitivity, `${label}: saved camera sensitivity`).toHaveValue('145')

    if (restoreOverviewWindow) await maximizeButton.click()
    return { locale: 'ru', theme: 'dark', cameraSensitivity: 145 }
}
