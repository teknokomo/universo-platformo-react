import type { Browser } from '@playwright/test'
import { expect } from '@playwright/test'
import { createLoggedInBrowserContext, type UserCredentials } from './browser/auth'
import { applyBrowserPreferences } from './browser/preferences'
import { expectNoPageHorizontalOverflow } from './browser/runtimeUx'
import { expectMmoommRuntimeNoTechnicalLeakage } from './mmoommRuntimeProof.canvas'
import { openMmoommSpaceSection } from './mmoommRuntimeProof.navigation'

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
        await openMmoommSpaceSection(page, locale === 'ru' ? 'Космос' : 'Space')

        const widget = page.getByTestId('playcanvas-canvas-widget')
        const canvas = page.getByTestId('playcanvas-canvas')
        await expect(widget, `${locale} version-mismatch widget must be visible`).toBeVisible()
        await expect(canvas).toHaveAttribute('data-realtime-status', 'version_mismatch')
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await expect(widget.getByTestId('playcanvas-realtime-status')).toHaveText(
            locale === 'ru' ? 'Версии не совпадают' : 'Realtime version mismatch'
        )
        await expect(
            widget.getByText(
                locale === 'ru'
                    ? 'Версия приложения изменилась. Перезагрузите приложение.'
                    : 'Realtime version mismatch. Reload the application.',
                { exact: true }
            )
        ).toBeVisible()
        await expect(widget.getByRole('button', { name: /move to target|лететь к цели/i })).toBeDisabled()
        await expectMmoommRuntimeNoTechnicalLeakage(widget, `MMOOMM ${locale} version-mismatch runtime`)
        await expectNoPageHorizontalOverflow(page, `MMOOMM ${locale} version-mismatch runtime`)
    } finally {
        await session.context.close()
    }
}
