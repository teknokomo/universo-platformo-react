import type { Browser } from '@playwright/test'
import { expect } from '@playwright/test'
import { createLoggedInBrowserContext, type UserCredentials } from './browser/auth'
import { applyBrowserPreferences } from './browser/preferences'
import { expectNoPageHorizontalOverflow } from './browser/runtimeUx'
import { expectMmoommCanvasPainted, expectMmoommRuntimeNoTechnicalLeakage } from './mmoommRuntimeProof.canvas'

/**
 * Exercises the localized runtime version-mismatch state using an isolated
 * browser response. No product/database records are modified by this proof.
 */
export const expectMmoommVersionMismatchLocale = async (
    browser: Browser,
    credentials: UserCredentials,
    applicationId: string,
    locale: 'en' | 'ru'
): Promise<void> => {
    const session = await createLoggedInBrowserContext(browser, credentials)
    try {
        const { page } = session
        await applyBrowserPreferences(page, { language: locale })
        await page.route(/\/matchmake\/joinOrCreate\/fixed_tick_scene(?:\?|$)/u, async (route) => {
            if (route.request().method() !== 'POST') {
                await route.fallback()
                return
            }
            await route.fulfill({
                status: 409,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'Conflict', code: 'version_mismatch' })
            })
        })
        await page.goto(`/a/${applicationId}?locale=${locale}`)

        const runtime = page.locator('[data-playcanvas-runtime]')
        const canvas = runtime.locator('canvas')
        const gameUi = page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
        await expect(runtime, `${locale} version-mismatch PlayCanvas runtime must be visible`).toBeVisible({ timeout: 180_000 })
        await expect(page.locator('[class^="Mui"], [class*=" Mui"]'), 'Version-mismatch runtime must not render MUI').toHaveCount(0)
        await expect(
            page.getByTestId('playcanvas-canvas-widget'),
            'Version-mismatch runtime must not render the retired MUI widget'
        ).toHaveCount(0)
        await expect(gameUi, `${locale} trusted MMOOMM PCUI must be mounted`).toBeVisible({ timeout: 180_000 })
        await expect(canvas).toBeVisible()
        await expectMmoommCanvasPainted(page, canvas)
        await expect(canvas).toHaveAttribute('data-realtime-status', 'version_mismatch')
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await expect(gameUi.locator('.mmoomm-browser-ui__status-message')).toHaveText(
            locale === 'ru' ? 'Версии не совпадают' : 'Realtime version mismatch'
        )
        await expect(
            gameUi.locator('.mmoomm-browser-ui__alert-message').filter({
                hasText:
                    locale === 'ru'
                        ? 'Версия приложения изменилась. Перезагрузите приложение.'
                        : 'Realtime version mismatch. Reload the application.'
            })
        ).toBeVisible()
        await expect(gameUi.getByRole('button', { name: /move to target|лететь к цели/i })).toBeDisabled()
        await expectMmoommRuntimeNoTechnicalLeakage(gameUi, `MMOOMM ${locale} version-mismatch PlayCanvas runtime`)
        await expectNoPageHorizontalOverflow(page, `MMOOMM ${locale} version-mismatch runtime`)
    } finally {
        await session.context.close()
    }
}
