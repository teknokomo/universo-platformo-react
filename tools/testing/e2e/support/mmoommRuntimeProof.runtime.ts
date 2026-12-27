import type { Browser, Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { createLoggedInBrowserContext, type UserCredentials } from './browser/auth'
import { applyBrowserPreferences } from './browser/preferences'
import { expectNoPageHorizontalOverflow, expectRuntimeUxViewportMatrix } from './browser/runtimeUx'
import {
    expectMmoommCameraClipEvidence,
    expectMmoommCameraControlsResponsive,
    expectMmoommCanvasContained,
    expectMmoommCanvasKeyboardFocus,
    expectMmoommCanvasPainted,
    expectMmoommCanvasToFillAvailableViewport,
    expectMmoommRuntimeControlAccessibleNames,
    expectMmoommRuntimeNoTechnicalLeakage,
    expectMmoommVisualLabCameraControlsResponsive,
    expectMmoommVisualLinkupCanvasFramed,
    expectMmoommVisualLinkupCanvasPainted,
    expectMmoommVisualLinkupDistinctMaterialEvidence,
    expectMmoommVisualLinkupVariantLegendUsable
} from './mmoommRuntimeProof.canvas'
import {
    MMOOMM_CANVAS_LABEL_BY_LOCALE,
    MMOOMM_MOVE_TO_TARGET_BUTTON_NAME,
    MMOOMM_REALTIME_CONNECTED_STATUS_TEXT,
    MMOOMM_RESET_CAMERA_BUTTON_NAME,
    MMOOMM_ROTATE_LEFT_BUTTON_NAME,
    MMOOMM_ROTATE_RIGHT_BUTTON_NAME,
    MMOOMM_RUNTIME_EXPECT_TIMEOUT,
    MMOOMM_STOP_BUTTON_NAME,
    MMOOMM_VISUAL_LINKUP_LAB_BUTTON_NAME,
    MMOOMM_WELCOME_BUTTON_NAME,
    MMOOMM_WELCOME_PAGE_BLOCK_TEXT_BY_LOCALE,
    MMOOMM_VISUAL_LAB_STATUS_TEXT,
    MMOOMM_ZOOM_IN_BUTTON_NAME,
    MMOOMM_ZOOM_OUT_BUTTON_NAME,
    expectMmoommOverviewTitle,
    expectMmoommGeneratedNavigation,
    getMmoommNavigation,
    getMmoommNavigationItem,
    openMmoommSpaceSection,
    openMmoommVisualLinkupLabSection
} from './mmoommRuntimeProof.navigation'

export interface MmoommRuntimeProofOptions {
    checkViewportMatrix?: boolean
    /** Reuse the route reached through a visible application link instead of navigating by id. */
    skipNavigation?: boolean
    /** Open the responsive navigation drawer through its touch target before checking its links. */
    openMobileNavigation?: boolean
    /**
     * Require a browser client runtime module in addition to the PlayCanvas
     * script-assets runtime. MMOOMM app snapshots intentionally use the
     * generic canvas widget with a server-only realtime module, so their
     * expected state is `not_required`.
     */
    expectClientRuntimeModule?: boolean
    label?: string
    locale?: 'en' | 'ru'
    welcomePageCodename?: string
    welcomePageHeading?: string
    overviewTitle?: { en: string; ru: string }
    welcomeSectionName?: { en: string; ru: string }
    spaceSectionName?: { en: string; ru: string }
    visualLabSectionName?: { en: string; ru: string }
    hiddenNavigationObjectNames?: Array<{ en: string; ru: string }>
    navigationItems?: Array<{ label: { en: string; ru: string }; family: string }>
}

const MMOOMM_SHIP_CONTROL_LABELS_BY_LOCALE = {
    en: {
        take: 'Take ship control',
        release: 'Release ship control',
        active: 'Ship control is active'
    },
    ru: {
        take: 'Взять управление кораблём',
        release: 'Освободить управление кораблём',
        active: 'Управление кораблём активно'
    }
} as const

const getMmoommShipControlLabels = async (page: Page, label: string) => {
    const language = (await page.locator('html').getAttribute('lang'))?.toLowerCase()
    if (language?.startsWith('en')) return MMOOMM_SHIP_CONTROL_LABELS_BY_LOCALE.en
    if (language?.startsWith('ru')) return MMOOMM_SHIP_CONTROL_LABELS_BY_LOCALE.ru
    throw new Error(`${label} must expose a supported EN/RU document language before checking ship control`)
}

export const expectMmoommShipControlLeaseActive = async (page: Page, widget: Locator, label: string): Promise<void> => {
    const labels = await getMmoommShipControlLabels(page, label)
    const takeControlButton = widget.getByRole('button', { name: labels.take, exact: true })
    const releaseControlButton = widget.getByRole('button', { name: labels.release, exact: true })
    const moveToTargetButton = widget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })

    await expect(takeControlButton, `${label} must keep lease acquisition visible but disabled while control is active`).toBeVisible({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(takeControlButton, `${label} must disable lease acquisition while control is active`).toBeDisabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(releaseControlButton, `${label} must show the localized active lease release action`).toBeVisible({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(releaseControlButton, `${label} must keep the active ship-control lease releasable`).toBeEnabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(moveToTargetButton, `${label} must allow flight while the lease is active`).toBeEnabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
}

export const expectMmoommShipControlLeaseRevoked = async (page: Page, widget: Locator, label: string): Promise<void> => {
    const labels = await getMmoommShipControlLabels(page, label)
    const takeControlButton = widget.getByRole('button', { name: labels.take, exact: true })
    const releaseControlButton = widget.getByRole('button', { name: labels.release, exact: true })
    const activeControlStatus = widget.getByText(labels.active, { exact: true })
    const moveToTargetButton = widget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })

    await expect(takeControlButton, `${label} must expose ship control after the server revokes the source-world lease`).toBeVisible({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(takeControlButton, `${label} must enable lease acquisition after the server revokes the source-world lease`).toBeEnabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(releaseControlButton, `${label} must remove the revoked lease release action`).toHaveCount(0, {
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(activeControlStatus, `${label} must clear the revoked lease status`).toHaveCount(0, {
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(moveToTargetButton, `${label} must block flight until a destination-world lease is acquired`).toBeDisabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
}

export const ensureMmoommShipControlLease = async (page: Page, widget: Locator, label: string): Promise<boolean> => {
    const labels = await getMmoommShipControlLabels(page, label)
    const takeControlButton = widget.getByRole('button', { name: labels.take, exact: true })
    const releaseControlButton = widget.getByRole('button', { name: labels.release, exact: true })
    const moveToTargetButton = widget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })

    const readLeaseActionState = async (): Promise<'active' | 'acquirable' | 'pending'> => {
        if (await releaseControlButton.isVisible().catch(() => false)) return 'active'
        if (await takeControlButton.isEnabled().catch(() => false)) return 'acquirable'
        return 'pending'
    }

    const waitForLeaseActionState = async (): Promise<'active' | 'acquirable' | 'pending'> => {
        await expect
            .poll(readLeaseActionState, {
                message: `${label} must settle on either an active lease or an available acquisition action`,
                timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
            })
            .not.toBe('pending')
        return readLeaseActionState()
    }

    if ((await waitForLeaseActionState()) === 'active') {
        await expectMmoommShipControlLeaseActive(page, widget, label)
        return false
    }

    await expect(moveToTargetButton, `${label} must reject flight before a ship-control lease is granted`).toBeDisabled()
    await expect(takeControlButton, `${label} must expose the localized ship-control lease action`).toBeVisible({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(releaseControlButton, `${label} must not expose release before a lease is active`).toHaveCount(0)

    let acquisitionRequested = false
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const actionState = await waitForLeaseActionState()
        if (actionState === 'active') {
            await expectMmoommShipControlLeaseActive(page, widget, label)
            return false
        }
        if (actionState === 'pending') continue

        try {
            await takeControlButton.click({ timeout: 5_000 })
            acquisitionRequested = true
            break
        } catch (error) {
            const nextActionState = await waitForLeaseActionState()
            if (nextActionState === 'active') {
                await expectMmoommShipControlLeaseActive(page, widget, label)
                return false
            }
            if (nextActionState !== 'acquirable' || attempt === 1) throw error
        }
    }

    if (!acquisitionRequested) {
        await expect(releaseControlButton, `${label} must acquire ship control after the action becomes available`).toBeVisible({
            timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
        })
    }
    await expect(takeControlButton, `${label} must disable lease acquisition after approval`).toBeDisabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(releaseControlButton, `${label} must replace lease acquisition with release after approval`).toBeVisible({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expectMmoommShipControlLeaseActive(page, widget, label)
    return true
}

export const releaseMmoommShipControlLease = async (page: Page, widget: Locator, label: string): Promise<void> => {
    const labels = await getMmoommShipControlLabels(page, label)
    const releaseControlButton = widget.getByRole('button', { name: labels.release, exact: true })
    const takeControlButton = widget.getByRole('button', { name: labels.take, exact: true })
    const activeControlStatus = widget.getByText(labels.active, { exact: true })
    const moveToTargetButton = widget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })

    await expect(releaseControlButton, `${label} must show the localized active lease release action`).toBeVisible()
    await expect(releaseControlButton, `${label} must expose the active lease release action`).toBeEnabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await releaseControlButton.click()
    await expect(releaseControlButton, `${label} must hide release after the lease is cleared`).toHaveCount(0, {
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(takeControlButton, `${label} must return to the lease acquisition state`).toBeEnabled({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(takeControlButton, `${label} must show the localized lease acquisition action`).toBeVisible()
    await expect(activeControlStatus, `${label} must clear the active lease status`).toBeHidden({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(moveToTargetButton, `${label} must lock movement after releasing control`).toBeDisabled()
}

const expectMmoommRuntimeLocaleLabels = async (
    page: Page,
    widget: Locator,
    canvas: Locator,
    locale: 'en' | 'ru',
    label: string,
    options: MmoommRuntimeProofOptions
) => {
    const navigation = getMmoommNavigation(page)
    const hiddenNames = options.hiddenNavigationObjectNames?.map((name) => name[locale]) ?? ['Flight Ship', 'Flight Station']
    for (const name of hiddenNames) {
        await expect(
            navigation.getByRole('link', { name, exact: true }),
            `${label} must keep ordinary Objects out of the generated primary navigation`
        ).toHaveCount(0)
    }
    if (locale === 'ru') {
        await expect(
            getMmoommNavigationItem(page, options.welcomeSectionName?.ru ?? 'Добро пожаловать'),
            `${label} must expose the Russian welcome menu item`
        ).toBeVisible()
        await expect(
            getMmoommNavigationItem(page, options.spaceSectionName?.ru ?? 'Космос'),
            `${label} must expose the Russian space menu item`
        ).toBeVisible()
        await expect(canvas, `${label} canvas must expose a Russian accessible name`).toHaveAttribute(
            'aria-label',
            'Интерактивная 3D-сцена полёта'
        )
        for (const name of [
            'Лететь к цели',
            'Остановить',
            'Сбросить камеру',
            'Приблизить',
            'Отдалить',
            'Повернуть влево',
            'Повернуть вправо'
        ]) {
            await expect(widget.getByRole('button', { name }), `${label} must expose Russian control "${name}"`).toBeVisible()
        }
    } else {
        await expect(
            getMmoommNavigationItem(page, options.welcomeSectionName?.en ?? 'Welcome'),
            `${label} must expose the English welcome menu item`
        ).toBeVisible()
        await expect(
            getMmoommNavigationItem(page, options.spaceSectionName?.en ?? 'Space'),
            `${label} must expose the English space menu item`
        ).toBeVisible()
    }
}

export const expectMmoommRuntimeReady = async (page: Page, applicationId: string, options: MmoommRuntimeProofOptions = {}) => {
    const label = options.label ?? 'MMOOMM app snapshot runtime'
    const locale = options.locale ?? 'en'
    const navigationLabels =
        options.welcomeSectionName || options.spaceSectionName || options.visualLabSectionName
            ? {
                  welcome: options.welcomeSectionName?.[locale] ?? (locale === 'ru' ? 'Добро пожаловать' : 'Welcome'),
                  space: options.spaceSectionName?.[locale] ?? (locale === 'ru' ? 'Космос' : 'Space'),
                  visualLab: options.visualLabSectionName?.[locale] ?? (locale === 'ru' ? 'Визуальная лаборатория' : 'Visual Linkup Lab')
              }
            : undefined
    if (!options.skipNavigation) await page.goto(`/a/${applicationId}`)
    const mobileNavigationOpener = options.openMobileNavigation ? page.getByRole('button', { name: /^(Open menu|Открыть меню)$/i }) : null
    if (mobileNavigationOpener) {
        await expect(mobileNavigationOpener, `${label} must expose the mobile navigation opener`).toBeVisible()
        await mobileNavigationOpener.tap()
    }
    await expectMmoommGeneratedNavigation(
        page,
        locale,
        label,
        navigationLabels,
        options.navigationItems?.map((item) => ({ label: item.label[locale], family: item.family })),
        options.hiddenNavigationObjectNames?.map((name) => name[locale])
    )
    if (mobileNavigationOpener) {
        await page.keyboard.press('Escape')
        await expect(mobileNavigationOpener, `${label} mobile navigation drawer must close and restore focus`).toHaveAttribute(
            'aria-expanded',
            'false'
        )
    }
    await expectMmoommOverviewTitle(page, locale, label, options.overviewTitle?.[locale])
    const welcomeNavigationItem = getMmoommNavigationItem(page, options.welcomeSectionName?.[locale] ?? MMOOMM_WELCOME_BUTTON_NAME)
    if (mobileNavigationOpener) {
        await mobileNavigationOpener.tap()
        await expect(getMmoommNavigation(page), `${label} mobile drawer must reopen before selecting its Welcome Page`).toBeVisible()
    }
    await expect(welcomeNavigationItem, `${label} must have one Welcome Page link`).toHaveCount(1)
    await expect(welcomeNavigationItem).toBeVisible({ timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    await welcomeNavigationItem.click()
    await page.waitForURL(
        (url) =>
            url.searchParams.get('targetKind') === 'page' &&
            url.searchParams.get('entityTypeCodename') === (options.welcomePageCodename ?? 'WelcomePage'),
        { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT }
    )
    const welcomePageBlocks = page.getByTestId('runtime-page-blocks')
    const welcomePageHeading = welcomePageBlocks.getByRole('heading', {
        name: options.welcomePageHeading ?? MMOOMM_WELCOME_PAGE_BLOCK_TEXT_BY_LOCALE[locale],
        exact: true
    })
    await expect(welcomePageHeading, `${label} must render the ${locale} welcome-page heading exactly once`).toHaveCount(1)
    await expect(welcomePageHeading).toBeVisible()
    await expect(page.getByTestId('playcanvas-canvas-widget')).toHaveCount(0)
    if (mobileNavigationOpener) {
        await mobileNavigationOpener.tap()
        await expect(getMmoommNavigation(page), `${label} mobile drawer must open before selecting Space`).toBeVisible()
    }
    await openMmoommSpaceSection(page, options.spaceSectionName?.[locale])

    const widget = page.getByTestId('playcanvas-canvas-widget')
    await expect(widget).toBeVisible({ timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    const canvas = page.getByTestId('playcanvas-canvas')
    await expect(canvas).toBeVisible({ timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    await expect(canvas).toHaveAttribute(
        'data-runtime-module-executed',
        options.expectClientRuntimeModule === false ? 'not_required' : 'true',
        { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT }
    )
    await expect(canvas).toHaveAttribute('data-realtime-status', /^(connected|restored)$/, { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    const realtimeStatus = await canvas.getAttribute('data-realtime-status')
    if (realtimeStatus !== 'connected' && realtimeStatus !== 'restored') {
        throw new Error(`${label} did not reach a connected MMOOMM realtime state`)
    }
    await expect(widget.getByTestId('playcanvas-realtime-status')).toHaveText(
        MMOOMM_REALTIME_CONNECTED_STATUS_TEXT[locale][realtimeStatus],
        { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT }
    )
    await expect(canvas).not.toHaveAttribute('data-realtime-status', 'version_mismatch')
    await expectMmoommCanvasPainted(page, canvas)
    await expectMmoommCanvasToFillAvailableViewport(page, canvas, label)
    await expectMmoommRuntimeControlAccessibleNames(widget, canvas, label, options.locale ?? 'en')
    if (options.locale) {
        await expectMmoommRuntimeLocaleLabels(page, widget, canvas, options.locale, label, options)
    }
    await expectMmoommCameraClipEvidence(canvas, label)
    const moveToTargetButton = widget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })
    const acquiredShipControlLease = await ensureMmoommShipControlLease(page, widget, label)
    try {
        await expect(moveToTargetButton, `${label} must enable movement only while ship control is active`).toBeEnabled()
        await moveToTargetButton.click()
        await expect(canvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', { timeout: 15_000 })
        await widget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME }).click()
        await expect(canvas).toHaveAttribute('data-last-intent-kind', 'stop', { timeout: 15_000 })
        await expectMmoommCameraControlsResponsive(page, widget, canvas, label)
        await expectMmoommCanvasKeyboardFocus(page, canvas, label, { verifyFlightActions: true })
    } finally {
        if (acquiredShipControlLease) await releaseMmoommShipControlLease(page, widget, label)
    }
    await expectMmoommCanvasContained(widget, canvas, label)
    await expectMmoommRuntimeNoTechnicalLeakage(widget, label)
    await expectNoPageHorizontalOverflow(page, label)

    if (options.checkViewportMatrix) {
        await expectRuntimeUxViewportMatrix(page, label, {
            beforeEachViewport: async () => {
                await expect(widget).toBeVisible()
                await expect(canvas).toBeVisible()
                await expectMmoommCanvasPainted(page, canvas)
                await expectMmoommCanvasToFillAvailableViewport(page, canvas, `${label} viewport matrix`)
                await expectMmoommCameraClipEvidence(canvas, `${label} viewport matrix`)
                await expectMmoommCanvasContained(widget, canvas, label)
            }
        })
    }

    return { widget, canvas }
}

export const expectMmoommVisualLinkupLabRuntimeReady = async (
    page: Page,
    applicationId: string,
    options: MmoommRuntimeProofOptions = {}
) => {
    const label = options.label ?? 'MMOOMM Visual Linkup Lab runtime'
    await page.goto(`/a/${applicationId}`)
    const locale = options.locale ?? 'en'
    const navigationLabels =
        options.welcomeSectionName || options.spaceSectionName || options.visualLabSectionName
            ? {
                  welcome: options.welcomeSectionName?.[locale] ?? (locale === 'ru' ? 'Добро пожаловать' : 'Welcome'),
                  space: options.spaceSectionName?.[locale] ?? (locale === 'ru' ? 'Космос' : 'Space'),
                  visualLab: options.visualLabSectionName?.[locale] ?? (locale === 'ru' ? 'Визуальная лаборатория' : 'Visual Linkup Lab')
              }
            : undefined
    await expectMmoommGeneratedNavigation(
        page,
        locale,
        label,
        navigationLabels,
        options.navigationItems?.map((item) => ({ label: item.label[locale], family: item.family })),
        options.hiddenNavigationObjectNames?.map((name) => name[locale])
    )
    await expect(getMmoommNavigationItem(page, options.welcomeSectionName?.[locale] ?? MMOOMM_WELCOME_BUTTON_NAME)).toBeVisible({
        timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
    })
    await expect(getMmoommNavigationItem(page, options.visualLabSectionName?.[locale] ?? MMOOMM_VISUAL_LINKUP_LAB_BUTTON_NAME)).toBeVisible(
        { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT }
    )
    await expect(page.getByTestId('playcanvas-canvas-widget')).toHaveCount(0)
    await openMmoommVisualLinkupLabSection(page, options.visualLabSectionName?.[locale])

    const widget = page.getByTestId('playcanvas-canvas-widget')
    await expect(widget).toBeVisible({ timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    const canvas = page.getByTestId('playcanvas-canvas')
    await expect(canvas).toBeVisible({ timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    await expect(canvas).toHaveAttribute('data-runtime-scene-mode', 'visual_lab', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
    await expect(canvas).toHaveAttribute('data-visual-lab-variant-count', '16')
    await expect
        .poll(async () => Number((await canvas.getAttribute('data-visual-lab-object-count')) ?? 0), {
            timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT
        })
        .toBeGreaterThanOrEqual(64)
    await expect(widget.getByTestId('playcanvas-runtime-mode-status')).toHaveText(MMOOMM_VISUAL_LAB_STATUS_TEXT[locale])
    await expectMmoommVisualLinkupCanvasPainted(page, canvas)
    await expectMmoommVisualLinkupCanvasFramed(page, canvas, `${label} initial overview`)
    const variantEvidence = await expectMmoommVisualLinkupVariantLegendUsable(page, widget, canvas, label, options.locale ?? 'en')
    await expectMmoommVisualLinkupDistinctMaterialEvidence(canvas, label, variantEvidence)
    await expectMmoommCanvasToFillAvailableViewport(page, canvas, label)
    await expect(canvas, `${label} canvas must expose its ${locale} accessible name`).toHaveAttribute(
        'aria-label',
        MMOOMM_CANVAS_LABEL_BY_LOCALE[locale]
    )
    await expect(
        widget.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME }),
        `${label} script-free visual lab must not expose gameplay movement controls`
    ).toHaveCount(0)
    await expect(
        widget.getByRole('button', { name: MMOOMM_STOP_BUTTON_NAME }),
        `${label} script-free visual lab must not expose gameplay movement controls`
    ).toHaveCount(0)
    await expect(widget.getByRole('button', { name: MMOOMM_RESET_CAMERA_BUTTON_NAME })).toBeVisible()
    await expect(widget.getByRole('button', { name: MMOOMM_ZOOM_IN_BUTTON_NAME })).toBeVisible()
    await expect(widget.getByRole('button', { name: MMOOMM_ZOOM_OUT_BUTTON_NAME })).toBeVisible()
    await expect(widget.getByRole('button', { name: MMOOMM_ROTATE_LEFT_BUTTON_NAME })).toBeVisible()
    await expect(widget.getByRole('button', { name: MMOOMM_ROTATE_RIGHT_BUTTON_NAME })).toBeVisible()
    await expectMmoommVisualLabCameraControlsResponsive(page, widget, canvas, label)
    await expectMmoommCanvasKeyboardFocus(page, canvas, label, {
        tabStopsBeforeCanvas: widget.getByTestId(/^playcanvas-widget-choice-visual-variants-/)
    })
    await expectMmoommCanvasContained(widget, canvas, label)
    await expectMmoommRuntimeNoTechnicalLeakage(widget, label)
    await expectNoPageHorizontalOverflow(page, label)

    if (options.checkViewportMatrix) {
        await expectRuntimeUxViewportMatrix(page, label, {
            beforeEachViewport: async () => {
                await expect(widget).toBeVisible()
                await expect(canvas).toBeVisible()
                await expectMmoommVisualLinkupCanvasPainted(page, canvas)
                await expectMmoommVisualLinkupCanvasFramed(page, canvas, `${label} viewport matrix`)
                await expectMmoommCanvasToFillAvailableViewport(page, canvas, `${label} viewport matrix`)
                await expectMmoommCanvasContained(widget, canvas, label)
            }
        })
    }

    return { widget, canvas }
}

export const expectMmoommConnectedRuntimeLocale = async (
    browser: Browser,
    credentials: UserCredentials,
    applicationId: string,
    locale: 'en' | 'ru',
    options: Pick<MmoommRuntimeProofOptions, 'expectClientRuntimeModule'> = {}
) => {
    const session = await createLoggedInBrowserContext(browser, credentials)
    try {
        await applyBrowserPreferences(session.page, { language: locale })
        await expectMmoommRuntimeReady(session.page, applicationId, {
            label: `MMOOMM connected runtime ${locale}`,
            locale,
            expectClientRuntimeModule: options.expectClientRuntimeModule ?? false
        })
    } finally {
        await session.context.close()
    }
}

export const expectMmoommUnauthorizedRuntime = async (
    browser: Browser,
    credentials: UserCredentials,
    applicationId: string,
    options: { locale?: 'en' | 'ru' } = {}
) => {
    const session = await createLoggedInBrowserContext(browser, credentials)
    try {
        const page = session.page
        if (options.locale) {
            await applyBrowserPreferences(page, { language: options.locale })
        }
        // A non-member sees either the read-only application's unavailable
        // state or the canvas-level realtime denial. The server-side 403 is
        // separately proved by expectMmoommAuthenticatedNonMemberMatchmakeRejected().
        await page.goto(`/a/${applicationId}?targetKind=object&entityTypeCodename=FlightWorld&locale=${options.locale ?? 'en'}`)
        const widget = page.getByTestId('playcanvas-canvas-widget')
        const canvas = page.getByTestId('playcanvas-canvas')
        const main = page.getByRole('main')
        const locale = options.locale ?? 'en'
        const unauthorizedMessage = widget.getByText(
            locale === 'ru'
                ? 'Управление в реальном времени недоступно для вашей учётной записи.'
                : 'Realtime control is not available for your account.',
            { exact: true }
        )
        const unavailableMessage = page
            .getByRole('alert')
            .getByText(locale === 'ru' ? 'Приложение сейчас недоступно.' : 'This application is currently unavailable.', {
                exact: true
            })
        await expect
            .poll(
                async () => {
                    if (await unauthorizedMessage.isVisible().catch(() => false)) return 'realtime-denied'
                    if (await unavailableMessage.isVisible().catch(() => false)) return 'application-unavailable'
                    return 'loading'
                },
                {
                    timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT,
                    message: `The non-member route must show a localized realtime denial or application-unavailable state (${locale})`
                }
            )
            .toMatch(/^(realtime-denied|application-unavailable)$/u)
        if (await unauthorizedMessage.isVisible().catch(() => false)) {
            await expect(widget).toBeVisible()
            await expect(canvas).toBeVisible()
            await expect(canvas).toHaveAttribute('data-realtime-status', 'unauthorized', { timeout: MMOOMM_RUNTIME_EXPECT_TIMEOUT })
            const moveButtonName = locale === 'ru' ? /лететь к цели/i : MMOOMM_MOVE_TO_TARGET_BUTTON_NAME
            const stopButtonName = locale === 'ru' ? /остановить/i : MMOOMM_STOP_BUTTON_NAME
            await expect(widget.getByRole('button', { name: moveButtonName })).toBeDisabled()
            await expect(widget.getByRole('button', { name: stopButtonName })).toBeDisabled()
            await expectMmoommRuntimeNoTechnicalLeakage(widget, 'MMOOMM unauthorized runtime widget')
            await expectMmoommCanvasContained(widget, canvas, 'MMOOMM unauthorized runtime')
        } else {
            await expect(unavailableMessage).toBeVisible()
            await expectMmoommRuntimeNoTechnicalLeakage(main, 'MMOOMM unauthorized runtime page')
        }
        await expectNoPageHorizontalOverflow(page, 'MMOOMM unauthorized runtime')
    } finally {
        await session.context.close()
    }
}
