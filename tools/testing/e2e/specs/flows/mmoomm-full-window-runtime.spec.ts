import { Buffer } from 'node:buffer'
import { arch, platform, release } from 'node:os'
import { test, expect } from '../../fixtures/test'
import { chromium, firefox } from '@playwright/test'
import type { BrowserContext, Locator, Response } from '@playwright/test'
import {
    addApplicationMember,
    createAdminUser,
    createLoggedInApiContext,
    createPublicationLinkedApplication,
    disposeApiContext,
    getApplication,
    getAssignableRoles,
    listApplicationLayouts,
    syncApplicationSchema,
    updateApplicationLayout
} from '../../support/backend/api-session.mjs'
import { createBootstrapApiContext, disposeBootstrapApiContext } from '../../support/backend/bootstrap.mjs'
import { loginThroughUi } from '../../support/browser/auth'
import { importMmoommAppSnapshotThroughUi } from '../../support/mmoommAppSnapshotImport'
import { expectEconomyArrivalViaApi, fetchEconomySummaryViaApi } from '../../support/mmoommEconomyProof'
import {
    recordCreatedApplication,
    recordCreatedGlobalUser,
    recordCreatedMetahub,
    recordCreatedPublication
} from '../../support/backend/run-manifest.mjs'
import { expectNoPageHorizontalOverflow, waitForLayoutFrame } from '../../support/browser/runtimeUx'
import {
    expectMmoommCanvasPainted,
    expectMmoommRuntimeNoTechnicalLeakage,
    readCanvasNumberDataset
} from '../../support/mmoommRuntimeProof.canvas'
import {
    ensureMmoommShipControlLease,
    expectMmoommShipControlLeaseActive,
    releaseMmoommShipControlLease
} from '../../support/mmoommRuntimeProof'
import { createMmoommFullWindowApplicationLayout, type MmoommApplicationLayoutRecord } from '../../support/mmoommPlayCanvasRuntimeProof'
import { completeMmoommFirstFlight } from '../../support/mmoommFirstFlight'
import { captureMmoommRollbackRows, writeMmoommRollbackEvidence } from '../../support/mmoommRollbackEvidence'

const readShipPosition = async (
    canvas: Locator,
    prefix: 'authoritativeShip' | 'remoteShip'
): Promise<{ x: number; y: number; z: number } | null> => {
    const [x, y, z] = await Promise.all(['X', 'Y', 'Z'].map((axis) => readCanvasNumberDataset(canvas, `${prefix}${axis}`)))
    return x === null || y === null || z === null ? null : { x, y, z }
}

const vectorDistance = (left: { x: number; y: number; z: number }, right: { x: number; y: number; z: number }): number =>
    Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z)

test.describe('MMOOMM authenticated full-window PlayCanvas runtime', () => {
    test('loads the pinned browser UI and renders localized full-window controls', async ({ page, browser, runManifest }, testInfo) => {
        test.setTimeout(900_000)
        const api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })
        let applicationId: string | null = null
        let previousDefaultLayout: MmoommApplicationLayoutRecord | null = null
        let playCanvasLayoutId: string | null = null

        try {
            const imported = await importMmoommAppSnapshotThroughUi(page)
            const rollbackRowsBefore = process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH
                ? await captureMmoommRollbackRows(api, imported.metahubId)
                : null
            await recordCreatedMetahub({ id: imported.metahubId, name: imported.metahubName, codename: 'UniversoMmoomm' })
            await recordCreatedPublication({ id: imported.publicationId, metahubId: imported.metahubId, schemaName: null })

            const linked = await createPublicationLinkedApplication(api, imported.metahubId, imported.publicationId, {
                name: { en: `MMOOMM Full Window ${runManifest.runId}` },
                namePrimaryLocale: 'en',
                createApplicationSchema: false
            })
            const createdApplicationId = linked?.application?.id ?? linked?.id
            if (typeof createdApplicationId !== 'string') {
                throw new Error('MMOOMM full-window application creation did not return an application id')
            }
            applicationId = createdApplicationId
            await recordCreatedApplication({ id: applicationId })
            await syncApplicationSchema(api, applicationId)
            await expect
                .poll(async () => (await getApplication(api, applicationId as string))?.schemaStatus ?? null, {
                    timeout: 180_000,
                    message: 'The MMOOMM application schema must finish syncing before runtime launch'
                })
                .toBe('synced')

            const playCanvasLayout = await createMmoommFullWindowApplicationLayout(api, applicationId, {
                en: `MMOOMM Full Window ${runManifest.runId}`,
                ru: `MMOOMM на весь экран ${runManifest.runId}`
            })
            previousDefaultLayout = playCanvasLayout.previousDefaultLayout
            playCanvasLayoutId = playCanvasLayout.layoutId

            let browserUiResponse: Response | undefined
            const captureBrowserUiResponse = (response: Response) => {
                const url = new URL(response.url())
                if (url.pathname === `/api/v1/applications/${applicationId}/runtime/playcanvas-browser-ui`) {
                    browserUiResponse = response
                }
            }
            page.on('response', captureBrowserUiResponse)

            const screenshotEvidence: Array<{ locale: string; theme: string; viewport: string; path: string }> = []
            const viewports = [
                { width: 1920, height: 1080, viewport: 'desktop' },
                { width: 768, height: 1024, viewport: 'tablet' },
                { width: 390, height: 844, viewport: 'mobile' }
            ] as const
            for (const locale of ['en', 'ru'] as const) {
                for (const theme of ['light', 'dark'] as const) {
                    for (const viewport of viewports) {
                        const state = { locale, theme, ...viewport }
                        await page.setViewportSize({ width: state.width, height: state.height })
                        await page.goto(`/a/${applicationId}?locale=${state.locale}&themeVariant=${state.theme}`)
                        await expect(page.locator('html')).toHaveAttribute('lang', state.locale)

                        const runtime = page.locator('[data-playcanvas-runtime]')
                        const canvas = runtime.locator('canvas')
                        const viewportLayer = runtime.locator('[data-slot="viewport"]')
                        const overlayLayer = runtime.locator('[data-slot="overlay"]')
                        const gameUi = page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
                        const stage = gameUi.locator('.mmoomm-browser-ui__stage')
                        const navigationRail = gameUi.locator('.mmoomm-browser-ui__rail')
                        const utilityFooter = runtime.locator('[data-playcanvas-runtime-utilities]')
                        const toolbar = runtime.locator('[role="toolbar"]')
                        const status = runtime.locator('[data-slot="status"]')
                        await expect(runtime, `${state.locale}/${state.theme}: full-window runtime`).toBeVisible({ timeout: 180_000 })
                        await expect(
                            page.locator('[class^="Mui"], [class*=" Mui"]'),
                            `${state.locale}/${state.theme}: the published MMOOMM page must not render the retired MUI shell`
                        ).toHaveCount(0)
                        await expect(
                            runtime.locator('[class^="Mui"], [class*=" Mui"]'),
                            `${state.locale}/${state.theme}: PlayCanvas runtime must not render MUI components`
                        ).toHaveCount(0)
                        await expect(toolbar).toHaveCSS('display', 'none')
                        await expect(status).toHaveCSS('display', 'none')
                        const fullscreenControl = utilityFooter.locator('[data-playcanvas-fullscreen-control]')
                        await expect(fullscreenControl, `${state.locale}/${state.viewport}: visible fullscreen control`).toBeVisible()
                        const fullscreenMetrics = await fullscreenControl.evaluate((element) => ({
                            clientWidth: element.clientWidth,
                            right: element.getBoundingClientRect().right,
                            scrollWidth: element.scrollWidth,
                            utilityRight: element.closest('[data-playcanvas-runtime-utilities]')?.getBoundingClientRect().right ?? 0
                        }))
                        expect(
                            fullscreenMetrics.scrollWidth,
                            `${state.locale}/${state.viewport}: fullscreen label must fit its control`
                        ).toBeLessThanOrEqual(fullscreenMetrics.clientWidth)
                        expect(
                            fullscreenMetrics.right,
                            `${state.locale}/${state.viewport}: fullscreen control must stay inside the utility footer`
                        ).toBeLessThanOrEqual(fullscreenMetrics.utilityRight)
                        await expect(canvas, `${state.locale}/${state.theme}: one interactive scene canvas`).toHaveCount(1)
                        await expect(canvas).toBeVisible()
                        await expectMmoommCanvasPainted(page, canvas)
                        await expect(gameUi, `${state.locale}/${state.theme}: trusted MMOOMM UI`).toBeVisible({ timeout: 180_000 })
                        const expectFullViewportLayout = async (label: string): Promise<void> => {
                            await expect
                                .poll(
                                    async () => {
                                        const [runtimeBounds, viewportBounds, canvasBounds, overlayBounds, gameUiBounds] =
                                            await Promise.all([
                                                runtime.boundingBox(),
                                                viewportLayer.boundingBox(),
                                                canvas.boundingBox(),
                                                overlayLayer.boundingBox(),
                                                gameUi.boundingBox()
                                            ])
                                        const stageBounds = await stage.boundingBox()
                                        const railBounds = await navigationRail.boundingBox()
                                        const viewportSize = page.viewportSize()
                                        if (
                                            !runtimeBounds ||
                                            !viewportBounds ||
                                            !canvasBounds ||
                                            !overlayBounds ||
                                            !gameUiBounds ||
                                            !stageBounds ||
                                            !railBounds ||
                                            !viewportSize
                                        ) {
                                            return false
                                        }
                                        const near = (actual: number, expected: number) => Math.abs(actual - expected) <= 2
                                        const runtimeLayersFillViewport = [
                                            runtimeBounds,
                                            viewportBounds,
                                            canvasBounds,
                                            overlayBounds
                                        ].every(
                                            (bounds) =>
                                                near(bounds.x, 0) &&
                                                near(bounds.y, 0) &&
                                                near(bounds.width, viewportSize.width) &&
                                                near(bounds.height, viewportSize.height)
                                        )
                                        const productUiFillsViewport =
                                            near(gameUiBounds.x, 0) &&
                                            near(gameUiBounds.y, 0) &&
                                            near(gameUiBounds.width, viewportSize.width) &&
                                            near(gameUiBounds.height, viewportSize.height)
                                        const railAndStageMatchViewport =
                                            state.viewport === 'mobile'
                                                ? near(stageBounds.x, 0) &&
                                                  near(stageBounds.y, gameUiBounds.y) &&
                                                  near(stageBounds.width, viewportSize.width) &&
                                                  near(stageBounds.y + stageBounds.height, railBounds.y) &&
                                                  near(railBounds.x, 0) &&
                                                  near(railBounds.width, viewportSize.width) &&
                                                  near(railBounds.y + railBounds.height, gameUiBounds.y + gameUiBounds.height)
                                                : near(railBounds.x, 0) &&
                                                  near(railBounds.y, gameUiBounds.y) &&
                                                  near(railBounds.height, gameUiBounds.height) &&
                                                  near(stageBounds.x, railBounds.x + railBounds.width) &&
                                                  near(stageBounds.y, gameUiBounds.y) &&
                                                  near(stageBounds.x + stageBounds.width, viewportSize.width) &&
                                                  near(stageBounds.height, gameUiBounds.height)
                                        return runtimeLayersFillViewport && productUiFillsViewport && railAndStageMatchViewport
                                    },
                                    { message: `${label}: runtime layers fill the viewport and the rail stays at its responsive edge` }
                                )
                                .toBe(true)
                            await expectNoPageHorizontalOverflow(page, label)
                        }
                        const expectVisibleStageContents = async (label: string): Promise<void> => {
                            const contents = await stage.evaluate((stageElement) => {
                                const stageBounds = stageElement.getBoundingClientRect()
                                const isVisible = (element: HTMLElement): boolean => {
                                    const style = getComputedStyle(element)
                                    const bounds = element.getBoundingClientRect()
                                    return (
                                        element.getClientRects().length > 0 &&
                                        style.display !== 'none' &&
                                        style.visibility !== 'hidden' &&
                                        Number(style.opacity) > 0 &&
                                        bounds.width > 0 &&
                                        bounds.height > 0
                                    )
                                }
                                const isInsideStage = (element: HTMLElement): boolean => {
                                    const bounds = element.getBoundingClientRect()
                                    return (
                                        bounds.left >= stageBounds.left - 1 &&
                                        bounds.top >= stageBounds.top - 1 &&
                                        bounds.right <= stageBounds.right + 1 &&
                                        bounds.bottom <= stageBounds.bottom + 1
                                    )
                                }
                                const visibleWindows = Array.from(
                                    stageElement.querySelectorAll<HTMLElement>('.mmoomm-browser-ui__window')
                                ).filter(isVisible)
                                const visibleControls = Array.from(
                                    stageElement.querySelectorAll<HTMLElement>('button, input, select, textarea, [role="button"]')
                                ).filter((element) => {
                                    if (!isVisible(element)) return false
                                    const bounds = element.getBoundingClientRect()
                                    return (
                                        bounds.right > stageBounds.left &&
                                        bounds.left < stageBounds.right &&
                                        bounds.bottom > stageBounds.top &&
                                        bounds.top < stageBounds.bottom
                                    )
                                })
                                return {
                                    visibleWindowCount: visibleWindows.length,
                                    visibleControlCount: visibleControls.length,
                                    windowsInsideStage: visibleWindows.every(isInsideStage),
                                    controlsInsideStage: visibleControls.every(isInsideStage)
                                }
                            })
                            expect(contents.visibleWindowCount, `${label}: at least one workspace window is visible`).toBeGreaterThan(0)
                            expect(contents.visibleControlCount, `${label}: at least one workspace control is visible`).toBeGreaterThan(0)
                            expect(contents.windowsInsideStage, `${label}: visible workspace windows stay inside the stage`).toBe(true)
                            expect(contents.controlsInsideStage, `${label}: visible workspace controls stay inside the stage`).toBe(true)
                        }
                        await expectFullViewportLayout(`MMOOMM full-window ${state.locale}/${state.theme}/${state.viewport}`)
                        const briefingExpectation =
                            state.locale === 'en' && state.theme === 'light' && state.viewport === 'desktop' ? 'required' : 'optional'
                        await completeMmoommFirstFlight(
                            page,
                            `MMOOMM full-window ${state.locale}/${state.theme}/${state.viewport}`,
                            briefingExpectation
                        )
                        const returnControl = runtime.locator('[data-playcanvas-return]')
                        await expect(returnControl).toBeVisible()
                        expect(
                            await returnControl.evaluate((element) => element.closest('[data-playcanvas-runtime-utilities]'))
                        ).not.toBeNull()
                        await expect(runtime.locator('[data-playcanvas-fullscreen-control]')).toBeVisible({ timeout: 30_000 })
                        await expect(runtime.locator('[data-slot="toolbar"]')).toHaveCSS('display', 'none')
                        await expect(runtime.locator('[data-slot="status"]')).toHaveCSS('display', 'none')
                        await expectMmoommRuntimeNoTechnicalLeakage(
                            gameUi,
                            `MMOOMM full-window ${state.locale}/${state.theme}/${state.viewport}`
                        )
                        await expect(gameUi).toHaveAttribute(
                            'aria-label',
                            state.locale === 'ru' ? 'Игровой интерфейс MMOOMM' : 'MMOOMM game interface'
                        )
                        await expect(runtime).toHaveAttribute('data-theme', state.theme)
                        await expect(gameUi.locator('.pcui-button').first()).toBeVisible()
                        await expect(gameUi.locator('.mmoomm-browser-ui__status-message')).toContainText(
                            state.locale === 'ru' ? 'Подключено' : 'Realtime connected',
                            { timeout: 180_000 }
                        )
                        await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 180_000 })
                        await expectFullViewportLayout(`MMOOMM full-window ${state.locale}/${state.theme}/${state.viewport}`)
                        await expectVisibleStageContents(`MMOOMM full-window ${state.locale}/${state.theme}/${state.viewport}`)
                        const bounds = await runtime.boundingBox()
                        expect(bounds?.height, 'The PlayCanvas surface must occupy the application viewport').toBe(state.height)
                        const screenshotPath = testInfo.outputPath(
                            `mmoomm-full-window-${state.locale}-${state.theme}-${state.viewport}.png`
                        )
                        await page.screenshot({ path: screenshotPath, fullPage: true })
                        await testInfo.attach(`mmoomm-full-window-${state.locale}-${state.theme}-${state.viewport}.png`, {
                            path: screenshotPath,
                            contentType: 'image/png'
                        })
                        screenshotEvidence.push({
                            locale: state.locale,
                            theme: state.theme,
                            viewport: state.viewport,
                            path: screenshotPath
                        })

                        if (state.viewport === 'mobile') {
                            const controlsToggle = gameUi.locator('[data-mmoomm-window-toggle="controls"]')
                            if ((await controlsToggle.getAttribute('aria-pressed')) !== 'true') await controlsToggle.click()
                            const controlsWindow = gameUi.locator('.mmoomm-browser-ui__window[data-mmoomm-window="controls"]')
                            await expect(
                                controlsWindow,
                                'The mobile game controls window must be reachable from the bottom rail'
                            ).toBeVisible()
                            const finalControl = controlsWindow.getByRole('button').last()
                            await finalControl.scrollIntoViewIfNeeded()
                            await expect(finalControl).toBeInViewport()
                            await expectFullViewportLayout(`MMOOMM mobile controls ${state.locale}/${state.theme}`)
                            await expectVisibleStageContents(`MMOOMM mobile controls ${state.locale}/${state.theme}`)
                            const scrolledScreenshotPath = testInfo.outputPath(
                                `mmoomm-full-window-${state.locale}-${state.theme}-mobile-controls.png`
                            )
                            await page.screenshot({ path: scrolledScreenshotPath, fullPage: true })
                            await testInfo.attach(`mmoomm-full-window-${state.locale}-${state.theme}-mobile-controls.png`, {
                                path: scrolledScreenshotPath,
                                contentType: 'image/png'
                            })
                            screenshotEvidence.push({
                                locale: state.locale,
                                theme: state.theme,
                                viewport: 'mobile-controls',
                                path: scrolledScreenshotPath
                            })
                            const telemetryToggle = gameUi.locator('[data-mmoomm-window-toggle="telemetry"]')
                            if ((await telemetryToggle.getAttribute('aria-pressed')) !== 'true') await telemetryToggle.click()
                            const telemetryWindow = gameUi.locator('.mmoomm-browser-ui__window[data-mmoomm-window="telemetry"]')
                            await expect(
                                telemetryWindow,
                                'The mobile telemetry window must be reachable from the bottom rail'
                            ).toBeVisible()
                            const hud = telemetryWindow.locator('.mmoomm-browser-ui__hud')
                            await hud.scrollIntoViewIfNeeded()
                            await expect(hud, 'The mobile status and cargo summary must remain reachable').toBeVisible()
                            await expectFullViewportLayout(`MMOOMM mobile telemetry ${state.locale}/${state.theme}`)
                            await expectVisibleStageContents(`MMOOMM mobile telemetry ${state.locale}/${state.theme}`)
                            const hudScreenshotPath = testInfo.outputPath(
                                `mmoomm-full-window-${state.locale}-${state.theme}-mobile-hud.png`
                            )
                            await page.screenshot({ path: hudScreenshotPath, fullPage: true })
                            await testInfo.attach(`mmoomm-full-window-${state.locale}-${state.theme}-mobile-hud.png`, {
                                path: hudScreenshotPath,
                                contentType: 'image/png'
                            })
                            screenshotEvidence.push({
                                locale: state.locale,
                                theme: state.theme,
                                viewport: 'mobile-hud',
                                path: hudScreenshotPath
                            })
                        }

                        if (state.locale === 'en' && state.theme === 'dark' && state.viewport === 'desktop') {
                            const takeShipControl = gameUi.getByRole('button', { name: 'Take ship control', exact: true })
                            const releaseShipControl = gameUi.getByRole('button', { name: 'Release ship control', exact: true })
                            const moveToTarget = gameUi.getByRole('button', { name: 'Move to target', exact: true })
                            const stopMovement = gameUi.getByRole('button', { name: 'Stop', exact: true })
                            const activeLeaseStatus = gameUi.getByText('Ship control is active', { exact: true })
                            const realtimeStatus = gameUi.locator('.mmoomm-browser-ui__status-message')
                            let contenderContext: BrowserContext | null = null

                            try {
                                await expect(takeShipControl, 'The localized lease acquisition action must be visible').toBeVisible()
                                await expect(takeShipControl, 'Automatic control disables manual acquisition').toBeDisabled()
                                await expect(releaseShipControl, 'Automatic control exposes the release action').toBeVisible()
                                await expect(activeLeaseStatus, 'The owner starts with an active control lease').toBeVisible({
                                    timeout: 30_000
                                })
                                await expect(moveToTarget, 'Ship movement is available on first entry').toBeEnabled()
                                expect(
                                    await ensureMmoommShipControlLease(page, gameUi, 'MMOOMM full-window owner en/dark/desktop'),
                                    'The owner must not need a manual lease acquisition click'
                                ).toBe(false)
                                await expect(activeLeaseStatus, 'The owner must see the active control lease').toBeVisible({
                                    timeout: 30_000
                                })
                                await expect(releaseShipControl, 'An active lease exposes the release action').toBeEnabled()
                                await expect(moveToTarget, 'Ship movement is available while the lease is active').toBeEnabled()
                                await waitForLayoutFrame(page)

                                const leaseScreenshotPath = testInfo.outputPath(
                                    'mmoomm-full-window-en-dark-desktop-control-lease-active.png'
                                )
                                await page.screenshot({ path: leaseScreenshotPath, fullPage: true })
                                await testInfo.attach('mmoomm-full-window-en-dark-desktop-control-lease-active.png', {
                                    path: leaseScreenshotPath,
                                    contentType: 'image/png'
                                })
                                screenshotEvidence.push({
                                    locale: 'en',
                                    theme: 'dark',
                                    viewport: 'desktop-control-lease-active',
                                    path: leaseScreenshotPath
                                })

                                const runtimeApplicationId = applicationId
                                if (!runtimeApplicationId) throw new Error('MMOOMM full-window application id is unavailable')
                                const initialEconomy = await fetchEconomySummaryViaApi(api, runtimeApplicationId)
                                expect(
                                    initialEconomy.status,
                                    'The authorized runtime economy snapshot must be available before flight'
                                ).toBe(200)
                                if (!initialEconomy.payload) throw new Error('MMOOMM runtime economy snapshot is missing')
                                if (!initialEconomy.payload.atStation) {
                                    await moveToTarget.click()
                                    await expectEconomyArrivalViaApi(api, runtimeApplicationId, {
                                        timeoutMs: 240_000,
                                        label: 'MMOOMM full-window visible flight action'
                                    })
                                    await waitForLayoutFrame(page)
                                    const arrivalScreenshotPath = testInfo.outputPath(
                                        'mmoomm-full-window-en-dark-desktop-station-arrival.png'
                                    )
                                    await page.screenshot({ path: arrivalScreenshotPath, fullPage: true })
                                    await testInfo.attach('mmoomm-full-window-en-dark-desktop-station-arrival.png', {
                                        path: arrivalScreenshotPath,
                                        contentType: 'image/png'
                                    })
                                    screenshotEvidence.push({
                                        locale: 'en',
                                        theme: 'dark',
                                        viewport: 'desktop-station-arrival',
                                        path: arrivalScreenshotPath
                                    })
                                    await stopMovement.click()
                                }

                                const bootstrapApi = await createBootstrapApiContext()
                                let secondUserCredentials: { email: string; password: string } | null = null
                                try {
                                    const password = process.env.E2E_TEST_USER_PASSWORD || 'ChangeMe_E2E-123456!'
                                    const emailDomain = process.env.E2E_TEST_USER_EMAIL_DOMAIN || 'example.test'
                                    const email = `e2e+${runManifest.runId}.${Date.now()}.mmoomm-multiplayer@${emailDomain}`
                                    const assignableRoles = await getAssignableRoles(bootstrapApi)
                                    const userRoleId = assignableRoles.find(
                                        (role: { id?: string; codename?: string }) => role.codename?.toLowerCase() === 'user'
                                    )?.id
                                    if (typeof userRoleId !== 'string') {
                                        throw new Error('The assignable User role is required for MMOOMM multiplayer coverage')
                                    }
                                    const member = await createAdminUser(bootstrapApi, {
                                        email,
                                        password,
                                        roleIds: [userRoleId],
                                        comment: `MMOOMM full-window multiplayer coverage ${runManifest.runId}`
                                    })
                                    if (typeof member?.userId !== 'string') {
                                        throw new Error('The MMOOMM second player account was not created')
                                    }
                                    await recordCreatedGlobalUser({ userId: member.userId, email: member.email ?? email })
                                    secondUserCredentials = { email: member.email ?? email, password }
                                    await addApplicationMember(api, runtimeApplicationId, {
                                        email: secondUserCredentials.email,
                                        role: 'admin'
                                    })
                                } finally {
                                    await disposeBootstrapApiContext(bootstrapApi)
                                }
                                if (!secondUserCredentials) {
                                    throw new Error('MMOOMM second player credentials were not created')
                                }

                                const primaryBrowserType = browser.browserType()
                                const secondaryBrowserType = primaryBrowserType.name() === 'chromium' ? firefox : chromium
                                expect(secondaryBrowserType.name()).not.toBe(primaryBrowserType.name())
                                const secondPlayerBrowser = await secondaryBrowserType.launch()
                                let secondPlayerContextForCleanup: BrowserContext | null = null
                                try {
                                    const secondPlayerContext = await secondPlayerBrowser.newContext({
                                        storageState: { cookies: [], origins: [] },
                                        locale: 'ru-RU',
                                        timezoneId: 'UTC',
                                        colorScheme: 'dark',
                                        reducedMotion: 'reduce',
                                        ignoreHTTPSErrors: true,
                                        permissions: secondaryBrowserType.name() === 'chromium' ? ['local-network-access'] : [],
                                        serviceWorkers: 'block',
                                        viewport: { width: state.width, height: state.height }
                                    })
                                    secondPlayerContextForCleanup = secondPlayerContext
                                    await testInfo.attach('mmoomm-full-window-cross-browser-engines.json', {
                                        body: Buffer.from(
                                            JSON.stringify({
                                                project: testInfo.project.name,
                                                host: { platform: platform(), release: release(), arch: arch() },
                                                viewports: [
                                                    { name: 'desktop', width: 1920, height: 1080 },
                                                    { name: 'tablet', width: 768, height: 1024 },
                                                    { name: 'mobile', width: 390, height: 844 }
                                                ],
                                                primary: { name: primaryBrowserType.name(), version: browser.version() },
                                                secondPlayer: {
                                                    name: secondaryBrowserType.name(),
                                                    version: secondPlayerBrowser.version()
                                                }
                                            }),
                                            'utf8'
                                        ),
                                        contentType: 'application/json'
                                    })
                                    const secondPlayerPage = await secondPlayerContext.newPage()
                                    await loginThroughUi(secondPlayerPage, secondUserCredentials)
                                    await secondPlayerPage.goto(
                                        new URL(`/a/${runtimeApplicationId}?locale=ru&themeVariant=dark`, secondPlayerPage.url()).toString()
                                    )
                                    await expect(secondPlayerPage.locator('html')).toHaveAttribute('lang', 'ru')
                                    const secondPlayerRuntime = secondPlayerPage.locator('[data-playcanvas-runtime]')
                                    const secondPlayerCanvas = secondPlayerRuntime.locator('canvas')
                                    const secondPlayerUi = secondPlayerPage.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
                                    await expect(
                                        secondPlayerRuntime,
                                        'A different application member must load the full-window PlayCanvas runtime'
                                    ).toBeVisible({
                                        timeout: 180_000
                                    })
                                    await expect(secondPlayerPage.locator('[class^="Mui"], [class*=" Mui"]')).toHaveCount(0)
                                    await expect(secondPlayerUi).toBeVisible({ timeout: 180_000 })
                                    await completeMmoommFirstFlight(
                                        secondPlayerPage,
                                        'MMOOMM full-window second player ru/dark/desktop',
                                        'required'
                                    )
                                    await expect(secondPlayerUi.locator('.mmoomm-browser-ui__status-message')).toContainText('Подключено', {
                                        timeout: 180_000
                                    })
                                    await expect(secondPlayerCanvas).toHaveAttribute('data-local-ship-id-assigned', 'true', {
                                        timeout: 180_000
                                    })
                                    await expect(secondPlayerCanvas).toHaveAttribute('data-ship-count', '2', { timeout: 60_000 })
                                    await expect(secondPlayerCanvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: 60_000 })
                                    await expect(canvas).toHaveAttribute('data-ship-count', '2', { timeout: 60_000 })
                                    await expect(canvas).toHaveAttribute('data-remote-ship-count', '1', { timeout: 60_000 })

                                    await expect
                                        .poll(
                                            async () => {
                                                const [firstLocal, secondRemote, secondLocal, firstRemote] = await Promise.all([
                                                    readShipPosition(canvas, 'authoritativeShip'),
                                                    readShipPosition(secondPlayerCanvas, 'remoteShip'),
                                                    readShipPosition(secondPlayerCanvas, 'authoritativeShip'),
                                                    readShipPosition(canvas, 'remoteShip')
                                                ])
                                                return (
                                                    firstLocal !== null &&
                                                    secondRemote !== null &&
                                                    secondLocal !== null &&
                                                    firstRemote !== null &&
                                                    vectorDistance(firstLocal, secondRemote) < 2 &&
                                                    vectorDistance(secondLocal, firstRemote) < 2
                                                )
                                            },
                                            {
                                                timeout: 60_000,
                                                message:
                                                    'Each player must see the other player ship through shared authoritative world state'
                                            }
                                        )
                                        .toBe(true)

                                    const secondPlayerTakeControl = secondPlayerUi.getByRole('button', {
                                        name: 'Взять управление кораблём',
                                        exact: true
                                    })
                                    const secondPlayerReleaseControl = secondPlayerUi.getByRole('button', {
                                        name: 'Освободить управление кораблём',
                                        exact: true
                                    })
                                    const secondPlayerMove = secondPlayerUi.getByRole('button', { name: 'Лететь к цели', exact: true })
                                    const secondPlayerStop = secondPlayerUi.getByRole('button', { name: 'Остановить', exact: true })
                                    const secondPlayerLeaseStatus = secondPlayerUi.getByText('Управление кораблём активно', { exact: true })
                                    await expect(activeLeaseStatus, 'The first player retains control of their own ship').toBeVisible()
                                    await expect(secondPlayerTakeControl, 'The second player starts with automatic control').toBeDisabled()
                                    await expect(
                                        secondPlayerReleaseControl,
                                        'The second player can release automatic control'
                                    ).toBeVisible()
                                    await expect(secondPlayerLeaseStatus, 'The second player lease is active').toBeVisible()
                                    await expect(secondPlayerMove, 'The second player can move the ship immediately').toBeEnabled()
                                    expect(
                                        await ensureMmoommShipControlLease(
                                            secondPlayerPage,
                                            secondPlayerUi,
                                            'MMOOMM full-window second player ru/dark/desktop'
                                        ),
                                        'The second player must not need a manual lease acquisition click'
                                    ).toBe(false)
                                    await expect(secondPlayerLeaseStatus).toBeVisible({ timeout: 30_000 })
                                    await expect(
                                        secondPlayerReleaseControl,
                                        'The Russian release action must be visible while owned'
                                    ).toBeVisible()
                                    await expect(secondPlayerMove).toBeEnabled()
                                    const leaseScreenshotPath = testInfo.outputPath(
                                        'mmoomm-full-window-ru-dark-desktop-control-lease-active.png'
                                    )
                                    await secondPlayerPage.screenshot({ path: leaseScreenshotPath, fullPage: true })
                                    await testInfo.attach('mmoomm-full-window-ru-dark-desktop-control-lease-active.png', {
                                        path: leaseScreenshotPath,
                                        contentType: 'image/png'
                                    })
                                    screenshotEvidence.push({
                                        locale: 'ru',
                                        theme: 'dark',
                                        viewport: 'desktop-control-lease-active',
                                        path: leaseScreenshotPath
                                    })
                                    const remotePositionBefore = await readShipPosition(canvas, 'remoteShip')
                                    if (!remotePositionBefore) {
                                        throw new Error('The first player must receive the second ship position before movement')
                                    }
                                    await secondPlayerMove.click()
                                    await expect(secondPlayerCanvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', {
                                        timeout: 15_000
                                    })
                                    await expect
                                        .poll(
                                            async () => {
                                                const nextRemotePosition = await readShipPosition(canvas, 'remoteShip')
                                                return (
                                                    nextRemotePosition !== null &&
                                                    vectorDistance(remotePositionBefore, nextRemotePosition) > 0.5
                                                )
                                            },
                                            {
                                                timeout: 60_000,
                                                message: 'The first player must observe the second player ship move in realtime'
                                            }
                                        )
                                        .toBe(true)
                                    await secondPlayerStop.click()
                                    await expect(secondPlayerCanvas, 'The second player can stop its direct flight').toHaveAttribute(
                                        'data-last-intent-kind',
                                        'stop',
                                        { timeout: 15_000 }
                                    )
                                    await releaseMmoommShipControlLease(
                                        secondPlayerPage,
                                        secondPlayerUi,
                                        'MMOOMM full-window second player ru/dark/desktop'
                                    )
                                    await expect(
                                        secondPlayerMove,
                                        'Ship movement is locked again after the second player releases its lease'
                                    ).toBeDisabled()

                                    const missionToggle = secondPlayerUi.locator('[data-mmoomm-window-toggle="missions"]')
                                    await expect(missionToggle, 'The published PCUI workspace must expose the mission board').toBeVisible()
                                    await missionToggle.click()
                                    const missionPanel = secondPlayerUi.locator('[data-mmoomm-missions]')
                                    await expect(missionPanel).toBeVisible()
                                    await expect(missionPanel.locator('.mmoomm-browser-ui__mission-card')).toHaveCount(3, {
                                        timeout: 60_000
                                    })

                                    const frontierMission = missionPanel
                                        .locator('.mmoomm-browser-ui__mission-card')
                                        .filter({ hasText: 'Дорога на окраину' })
                                    await frontierMission.getByRole('button', { name: 'Отклонить миссию', exact: true }).click()
                                    await expect(frontierMission).toContainText('Отклонена', { timeout: 30_000 })

                                    const oreMission = missionPanel
                                        .locator('.mmoomm-browser-ui__mission-card')
                                        .filter({ hasText: 'Первый контракт на руду' })
                                    await oreMission.getByRole('button', { name: 'Принять миссию', exact: true }).click()
                                    await expect(oreMission).toContainText('Выполняется', { timeout: 30_000 })
                                    await oreMission.getByRole('button', { name: 'Отказаться от миссии', exact: true }).click()
                                    await expect(oreMission).toContainText('Заброшена', { timeout: 30_000 })

                                    await missionPanel.locator('[data-mission-action="board-refresh"]').click()
                                    await expect(frontierMission).toContainText('Отклонена', { timeout: 30_000 })
                                    await expect(oreMission).toContainText('Заброшена', { timeout: 30_000 })

                                    const multiplayerScreenshotPath = testInfo.outputPath(
                                        'mmoomm-full-window-ru-dark-desktop-second-player-missions.png'
                                    )
                                    await secondPlayerPage.screenshot({ path: multiplayerScreenshotPath, fullPage: true })
                                    await testInfo.attach('mmoomm-full-window-ru-dark-desktop-second-player-missions.png', {
                                        path: multiplayerScreenshotPath,
                                        contentType: 'image/png'
                                    })
                                    screenshotEvidence.push({
                                        locale: 'ru',
                                        theme: 'dark',
                                        viewport: 'desktop-second-player-missions',
                                        path: multiplayerScreenshotPath
                                    })
                                    await expectMmoommRuntimeNoTechnicalLeakage(
                                        secondPlayerUi,
                                        'MMOOMM second player runtime ru/dark/desktop'
                                    )
                                    await expectNoPageHorizontalOverflow(secondPlayerPage, 'MMOOMM second player runtime ru/dark/desktop')
                                } finally {
                                    try {
                                        const secondPlayerPageForCleanup = secondPlayerContextForCleanup?.pages()[0]
                                        if (secondPlayerPageForCleanup) {
                                            const secondPlayerUiForCleanup = secondPlayerPageForCleanup.locator(
                                                '[data-product-ui="mmoomm"] .mmoomm-browser-ui'
                                            )
                                            const secondPlayerReleaseControl = secondPlayerUiForCleanup.getByRole('button', {
                                                name: 'Освободить управление кораблём',
                                                exact: true
                                            })
                                            if (
                                                (await secondPlayerReleaseControl.count()) > 0 &&
                                                (await secondPlayerReleaseControl.isEnabled())
                                            ) {
                                                await releaseMmoommShipControlLease(
                                                    secondPlayerPageForCleanup,
                                                    secondPlayerUiForCleanup,
                                                    'MMOOMM full-window second player cleanup'
                                                )
                                            }
                                        }
                                    } finally {
                                        try {
                                            await secondPlayerContextForCleanup?.close()
                                        } finally {
                                            await secondPlayerBrowser.close()
                                        }
                                    }
                                }
                                await expect(canvas).toHaveAttribute('data-ship-count', '1', { timeout: 60_000 })
                                await expect(canvas).toHaveAttribute('data-remote-ship-count', '0', { timeout: 60_000 })
                                await page.bringToFront()

                                contenderContext = await browser.newContext({
                                    storageState: await page.context().storageState(),
                                    locale: 'en-US',
                                    timezoneId: 'UTC',
                                    colorScheme: 'dark',
                                    reducedMotion: 'reduce',
                                    ignoreHTTPSErrors: true,
                                    permissions: browser.browserType().name() === 'chromium' ? ['local-network-access'] : [],
                                    serviceWorkers: 'block',
                                    viewport: { width: state.width, height: state.height }
                                })
                                const contenderPage = await contenderContext.newPage()
                                await contenderPage.goto(page.url())
                                await expect(contenderPage.locator('html')).toHaveAttribute('lang', 'en')

                                const contenderRuntime = contenderPage.locator('[data-playcanvas-runtime]')
                                const contenderCanvas = contenderRuntime.locator('canvas')
                                const contenderUi = contenderPage.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')
                                await expect(contenderRuntime, 'The second authenticated context must load the gameplay app').toBeVisible({
                                    timeout: 180_000
                                })
                                await expect(contenderRuntime).toHaveAttribute('data-theme', 'dark')
                                await expect(contenderUi).toBeVisible({ timeout: 180_000 })
                                await expect(contenderCanvas).toHaveAttribute('data-local-ship-id-assigned', 'true', {
                                    timeout: 180_000
                                })
                                await expect(contenderUi.locator('.mmoomm-browser-ui__status-message')).toContainText(
                                    'Realtime connected',
                                    { timeout: 180_000 }
                                )

                                const contenderTakeControl = contenderUi.getByRole('button', {
                                    name: 'Take ship control',
                                    exact: true
                                })
                                const contenderMovement = contenderUi.getByRole('button', { name: 'Move to target', exact: true })
                                await expect(contenderTakeControl, 'The automatic contender action is visible').toBeVisible()
                                await expect(contenderUi.locator('[data-mmoomm-control-lease-status]')).toHaveText(
                                    'Could not acquire ship control. Try again.',
                                    { timeout: 30_000 }
                                )
                                await expect(contenderMovement, 'Movement starts locked without a control lease').toBeDisabled()

                                await page.bringToFront()
                                await expect(activeLeaseStatus, 'The original owner keeps the active lease').toBeVisible()
                                await expect(moveToTarget).toBeEnabled()
                                await expect(contenderTakeControl, 'A denied automatic request leaves manual retry available').toBeEnabled()
                                await expect(contenderMovement, 'Movement stays locked in the context without the lease').toBeDisabled()
                                await expectMmoommRuntimeNoTechnicalLeakage(contenderUi, 'MMOOMM lease contender en/dark/desktop')

                                await expect(activeLeaseStatus, "The contender must not take the owner's active lease").toBeVisible()
                                await expect(moveToTarget).toBeEnabled()

                                await page.context().setOffline(true)
                                await expect(realtimeStatus, 'A dropped browser connection must expose its reconnect state').toHaveText(
                                    /Realtime reconnecting|Realtime disconnected/iu,
                                    { timeout: 30_000 }
                                )
                                await page.context().setOffline(false)
                                await expect(realtimeStatus, 'The same authenticated room session must recover after reconnect').toHaveText(
                                    /Realtime connected|Realtime restored/iu,
                                    { timeout: 90_000 }
                                )
                                await expectMmoommShipControlLeaseActive(page, gameUi, 'MMOOMM full-window owner after reconnect')
                                await stopMovement.click()
                                await expect(canvas, 'The owner can stop movement after reconnect').toHaveAttribute(
                                    'data-last-intent-kind',
                                    'stop',
                                    { timeout: 15_000 }
                                )
                                await moveToTarget.click()
                                await expect(canvas, 'The direct target-flight action must still dispatch after reconnect').toHaveAttribute(
                                    'data-last-intent-kind',
                                    'move_to_object',
                                    { timeout: 15_000 }
                                )
                                await stopMovement.click()
                                await expect(canvas).toHaveAttribute('data-last-intent-kind', 'stop', { timeout: 15_000 })
                                await releaseMmoommShipControlLease(page, gameUi, 'MMOOMM full-window owner en/dark/desktop')
                            } finally {
                                try {
                                    if (contenderContext) await contenderContext.close()
                                } finally {
                                    if (await releaseShipControl.count()) {
                                        await releaseMmoommShipControlLease(
                                            page,
                                            gameUi,
                                            'MMOOMM full-window owner en/dark/desktop cleanup'
                                        )
                                    }
                                }
                            }

                            await expect(activeLeaseStatus, 'Releasing control clears the active lease state').toHaveCount(0)
                            await expect(moveToTarget, 'Ship movement is disabled after the owner releases the lease').toBeDisabled()
                            await expect(takeShipControl).toBeEnabled()

                            const openEconomy = gameUi.getByRole('button', { name: /economy/i }).first()
                            await expect(openEconomy, 'PCUI should expose the published MMOOMM economy control').toBeVisible()
                            await openEconomy.focus()
                            await expect(openEconomy).toBeFocused()
                            await openEconomy.press('Enter')
                            const economyDialog = gameUi.getByRole('dialog')
                            await expect(
                                economyDialog,
                                'Enter must activate the focused PCUI action and open its accessible dialog'
                            ).toBeVisible()
                            await expect(
                                economyDialog.locator('input').first(),
                                'Initial dialog focus must go to the first editable field'
                            ).toBeFocused()
                            const dialogMetrics = await economyDialog.evaluate((element) => ({
                                clientHeight: element.clientHeight,
                                overflowY: getComputedStyle(element).overflowY,
                                scrollHeight: element.scrollHeight
                            }))
                            expect(dialogMetrics.overflowY, 'Long economy content must remain reachable in its dialog').toMatch(
                                /auto|scroll/
                            )
                            expect(
                                dialogMetrics.scrollHeight,
                                'The economy dialog must scroll when its content exceeds the viewport'
                            ).toBeGreaterThan(dialogMetrics.clientHeight)
                            const recentOperations = economyDialog.getByRole('heading', { name: /recent operations/i })
                            await recentOperations.scrollIntoViewIfNeeded()
                            await expect(
                                recentOperations,
                                'The final economy section must be reachable by scrolling the dialog'
                            ).toBeInViewport()
                            const dialogScreenshotPath = testInfo.outputPath('mmoomm-full-window-en-dark-desktop-economy-dialog.png')
                            await page.screenshot({ path: dialogScreenshotPath, fullPage: true })
                            await testInfo.attach('mmoomm-full-window-en-dark-desktop-economy-dialog.png', {
                                path: dialogScreenshotPath,
                                contentType: 'image/png'
                            })
                            screenshotEvidence.push({
                                locale: state.locale,
                                theme: state.theme,
                                viewport: 'desktop-economy-dialog',
                                path: dialogScreenshotPath
                            })
                            const finalEconomyRow = economyDialog.locator('.mmoomm-browser-ui__dialog-row').last()
                            await finalEconomyRow.scrollIntoViewIfNeeded()
                            await expect(
                                finalEconomyRow,
                                'The final economy operation row must be reachable inside the scrollable dialog'
                            ).toBeInViewport()
                            const operationsScreenshotPath = testInfo.outputPath(
                                'mmoomm-full-window-en-dark-desktop-economy-dialog-operations.png'
                            )
                            await page.screenshot({ path: operationsScreenshotPath, fullPage: true })
                            await testInfo.attach('mmoomm-full-window-en-dark-desktop-economy-dialog-operations.png', {
                                path: operationsScreenshotPath,
                                contentType: 'image/png'
                            })
                            screenshotEvidence.push({
                                locale: state.locale,
                                theme: state.theme,
                                viewport: 'desktop-economy-dialog-operations',
                                path: operationsScreenshotPath
                            })
                            const closeEconomy = economyDialog.getByRole('button', { name: /close/i })
                            await closeEconomy.focus()
                            await closeEconomy.press('Enter')
                            await expect(economyDialog).toHaveCount(0)

                            await openEconomy.press('Space')
                            await expect(economyDialog, 'Space must activate the focused native PCUI economy button').toBeVisible()
                            await economyDialog.getByRole('button', { name: /close/i }).press('Enter')
                            await expect(economyDialog).toHaveCount(0)
                        }
                        await waitForLayoutFrame(page)
                    }
                }
            }

            page.off('response', captureBrowserUiResponse)
            if (!browserUiResponse) throw new Error('The MMOOMM browser UI artifact was not requested by the authenticated runtime')
            expect(browserUiResponse.status()).toBe(200)
            expect(browserUiResponse.headers()['content-type']).toContain('text/javascript')
            expect(browserUiResponse.headers()['cache-control']).toContain('no-store')
            if (process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH) {
                if (!rollbackRowsBefore || !applicationId) {
                    throw new Error('MMOOMM rollback sentinel rows or linked application were not captured')
                }
                const rollbackRowsAfter = await captureMmoommRollbackRows(api, imported.metahubId)
                writeMmoommRollbackEvidence({
                    beforeRows: rollbackRowsBefore,
                    afterRows: rollbackRowsAfter,
                    metahubId: imported.metahubId,
                    applicationId
                })
            }
            await testInfo.attach('mmoomm-full-window-evidence.json', {
                body: Buffer.from(JSON.stringify({ applicationId, playCanvasLayoutId, screenshotEvidence }, null, 2)),
                contentType: 'application/json'
            })
        } finally {
            if (applicationId && previousDefaultLayout) {
                const currentLayouts = (await listApplicationLayouts(api, applicationId, { limit: 100, offset: 0 })) as {
                    items?: MmoommApplicationLayoutRecord[]
                }
                const currentPreviousLayout = currentLayouts.items?.find((layout) => layout.id === previousDefaultLayout?.id)
                if (currentPreviousLayout && !currentPreviousLayout.isDefault) {
                    await updateApplicationLayout(api, applicationId, currentPreviousLayout.id, {
                        isDefault: true,
                        expectedVersion: currentPreviousLayout.version
                    })
                }
            }
            await disposeApiContext(api)
        }
    })
})
