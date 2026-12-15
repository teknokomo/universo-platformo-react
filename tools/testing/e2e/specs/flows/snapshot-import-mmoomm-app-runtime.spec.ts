import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect } from '../../fixtures/test'
import {
    addApplicationMember,
    createAdminUser,
    createLoggedInApiContext,
    disposeApiContext,
    getApplication,
    getAssignableRoles,
    listPlayCanvasProjects,
    listPublicationApplications,
    syncApplicationSchema
} from '../../support/backend/api-session.mjs'
import { createBootstrapApiContext, disposeBootstrapApiContext } from '../../support/backend/bootstrap.mjs'
import {
    expectLocalizedValidation,
    expectLocatorsDoNotOverlap,
    expectNoPageHorizontalOverflow,
    expectNoTechnicalLeakage,
    expectTableHorizontalScrollConstrained,
    expectSemanticFieldControls,
    expectRuntimeUxViewportMatrix,
    waitForLayoutFrame
} from '../../support/browser/runtimeUx'
import { waitForSettledMutationResponse } from '../../support/browser/network'
import { toolbarSelectors } from '../../support/selectors/contracts'
import { captureRuntimeUxScreenshot, type RuntimeUxScreenshotEvidence } from '../../support/browser/captureRuntimeUxScreenshot'
import { resolvePathInsideRepository } from '../../support/fixtureOutputPath'
import {
    recordCreatedApplication,
    recordCreatedGlobalUser,
    recordCreatedMetahub,
    recordCreatedPublication
} from '../../support/backend/run-manifest.mjs'
import { loadE2eEnvironment } from '../../support/env/load-e2e-env.mjs'
import { importMmoommAppSnapshotThroughUi } from '../../support/mmoommAppSnapshotImport'
import { captureMmoommRollbackRows, writeMmoommRollbackEvidence } from '../../support/mmoommRollbackEvidence'
import { expectImportedMmoommSceneThroughFullscreenEditor } from '../../support/mmoommPlaycanvasSceneAuthoring'
import {
    MMOOMM_MOVE_TO_TARGET_BUTTON_NAME,
    MMOOMM_WELCOME_BUTTON_NAME,
    MMOOMM_WELCOME_PAGE_BLOCK_TEXT_BY_LOCALE,
    getMmoommNavigation
} from '../../support/mmoommRuntimeProof.navigation'
import {
    expectImportedMmoommVisualLinkupLabThroughFullscreenEditor,
    MMOOMM_VISUAL_LINKUP_LAB_PROJECT_NAME
} from '../../support/mmoommPlaycanvasVisualLinkup'
import { expectEconomyArrivalViaApi, fetchEconomySummaryViaApi } from '../../support/mmoommEconomyProof'
import {
    ensureMmoommShipControlLease,
    expectMmoommAuthenticatedNonMemberMatchmakeRejected,
    expectMmoommConnectedRuntimeLocale,
    expectMmoommCanvasPainted,
    expectMmoommRuntimeReady,
    expectMmoommVisualLinkupLabRuntimeReady,
    expectMmoommSecondClientAndReconnect,
    expectMmoommUnauthenticatedMatchmakeRejected,
    expectMmoommUnauthorizedRuntime,
    openMmoommSpaceSection
} from '../../support/mmoommRuntimeProof'
import { captureMmoommRuntimeParityTrace, expectMmoommRuntimeParityTrace } from '../../support/mmoommScriptAssetsProof'

type LoggedInApiContext = Awaited<ReturnType<typeof createLoggedInApiContext>>

const APPLICATION_CREATE_VIEWPORTS = [
    { name: 'desktop', width: 1920, height: 1080 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 }
]

const ECONOMY_QUANTITY_ERROR_BY_LOCALE = {
    en: 'Enter a quantity greater than zero.',
    ru: 'Укажите количество больше нуля.'
} as const

const createMmoommApplicationThroughPublicationUi = async (
    page: Page,
    api: LoggedInApiContext,
    metahubId: string,
    publicationId: string,
    applicationName: string,
    visibility: 'Closed' | 'Public' = 'Closed'
): Promise<string> => {
    await page.goto(`/metahub/${metahubId}/publication/${publicationId}/applications`)
    await expect(page.getByRole('heading', { name: 'Applications', exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Applications', exact: true })).toHaveAttribute('aria-selected', 'true')

    await page.getByTestId(toolbarSelectors.primaryAction).click()
    const dialog = page.getByRole('dialog', { name: 'Create Application' })
    await expect(dialog).toBeVisible()
    await expectSemanticFieldControls(dialog, { longTextLabels: ['Description'] })
    const createButton = dialog.getByRole('button', { name: 'Create', exact: true })
    await expect(createButton).toBeDisabled()
    const visibilityOption = dialog.getByRole('radio', { name: visibility, exact: true })
    if (visibility === 'Public') await visibilityOption.check()
    await expect(visibilityOption).toBeChecked()
    await expectRuntimeUxViewportMatrix(page, 'MMOOMM publication application creation dialog', {
        viewports: APPLICATION_CREATE_VIEWPORTS,
        beforeEachViewport: async () => expect(dialog).toBeVisible()
    })
    await dialog.getByLabel('Name').first().fill(applicationName)
    await dialog
        .getByLabel('Description')
        .first()
        .fill('MMOOMM application created from its selected publication.\nThe second line remains readable.')
    await expect(createButton).toBeEnabled()

    const creationResponse = waitForSettledMutationResponse(
        page,
        (response) =>
            response.request().method() === 'POST' &&
            response.url().endsWith(`/api/v1/metahub/${metahubId}/publication/${publicationId}/applications`),
        { label: 'Creating MMOOMM application from selected publication', timeout: 60_000 }
    )
    await createButton.focus()
    await page.keyboard.press('Enter')
    const response = await creationResponse
    if (!response.ok()) {
        throw new Error(`Creating MMOOMM application failed with ${response.status()} ${response.statusText()}`)
    }
    await expect(dialog).toHaveCount(0)

    let applicationId: string | null = null
    await expect
        .poll(
            async () => {
                const applications = await listPublicationApplications(api, metahubId, publicationId)
                const linked = (applications.items ?? []).find((item: { id?: string; name?: unknown }) =>
                    JSON.stringify(item.name ?? {}).includes(applicationName)
                )
                applicationId = typeof linked?.id === 'string' ? linked.id : null
                return applicationId
            },
            { timeout: 30_000, message: 'The new MMOOMM application should appear under the selected publication' }
        )
        .not.toBeNull()

    if (!applicationId) throw new Error('The selected publication did not return the browser-created MMOOMM application')
    await expect(page.getByRole('link', { name: applicationName, exact: true })).toHaveAttribute('href', `/a/${applicationId}`)
    return applicationId
}

const APP_RUNTIME_TIMEOUT = 180_000
type BrowserRegressionIssue = {
    source: 'console' | 'pageerror' | 'requestfailed' | 'response'
    text: string
    url?: string
    status?: number
}

const isIgnoredBrowserRegressionIssue = (issue: BrowserRegressionIssue) => {
    const isMiningStatePoll = /\/runtime\/economy\/mining\/state(?:\?|$)/.test(issue.url ?? '')
    const isRealtimeTransport = /(?:\/matchmake\/|\/realtime\/|fixed_tick_scene)/.test(issue.url ?? '')
    const isEditorArtifactToken = /\/playcanvas-editor\/editor-artifact-token\//.test(issue.url ?? '')
    const isEditorNavigationAbort = /\/api\/v1\/metahub\/[^/]+\/(?:board\/summary|settings)(?:\?|$)/.test(issue.url ?? '')
    const isPublicRuntimeNavigationAbort = /\/api\/v1\/public\/applications\/[^/]+\/runtime(?:\?|$)/.test(issue.url ?? '')
    if (issue.source === 'requestfailed' && (issue.text === 'net::ERR_ABORTED' || issue.text === 'net::ERR_NETWORK_CHANGED')) {
        // Navigating away from a fullscreen Editor session or switching runtime
        // targets can abort or switch networks for an in-flight read; terminal
        // 401/403/5xx responses stay watched.
        return (
            isMiningStatePoll || isRealtimeTransport || isEditorArtifactToken || isEditorNavigationAbort || isPublicRuntimeNavigationAbort
        )
    }
    // The deliberate offline legs fail only the in-flight mining poll and the
    // realtime transport. Other aborted/disconnected requests remain regressions.
    if (issue.source === 'requestfailed' && issue.text === 'net::ERR_INTERNET_DISCONNECTED') {
        return isMiningStatePoll || isRealtimeTransport
    }
    if (
        issue.source === 'console' &&
        issue.text.includes('WebSocket connection to') &&
        issue.text.includes('net::ERR_INTERNET_DISCONNECTED')
    ) {
        // Deliberate offline reconnect legs surface the WebSocket URL inside
        // the console text, while issue.url points at the emitting bundle.
        return true
    }
    if (issue.source === 'console' && issue.text === 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED') {
        return isMiningStatePoll || isRealtimeTransport
    }
    return issue.source === 'console' && issue.text === 'Permissions policy violation: xr-spatial-tracking is not allowed in this document.'
}

const isWatchedPlayCanvasEditorResponse = (url: string): boolean =>
    /\/resources\/packages\/playcanvas-editor\/editor\/fullscreen(?:\?|$)/.test(url) ||
    /\/playcanvas\/editor-(?:compatible|bridge)\//.test(url) ||
    /\/playcanvas-editor\/editor-artifact-token\//.test(url)

const readRuntimeProductAdapterKey = (url: string): string | null => {
    const pathname = new URL(url).pathname
    const match = pathname.match(/^\/api\/v1\/(public\/)?applications\/([^/]+)\/runtime\/playcanvas-browser-adapter$/u)
    if (!match) return null
    return `${match[1] ? 'public' : 'authenticated'}:${match[2]}`
}

const redactBrowserRegressionUrl = (url: string): string =>
    url.replace(/(\/playcanvas-editor\/editor-artifact-token\/)[^/?#]+/u, '$1[redacted]')

const watchBrowserRegressionIssues = (page: Page) => {
    const issues: BrowserRegressionIssue[] = []
    const pendingAuthPermissionAborts = new Map<string, BrowserRegressionIssue>()
    const completedRuntimeProductAdapters = new Set<string>()
    const pendingRuntimeProductAdapterAborts = new Map<string, BrowserRegressionIssue[]>()
    page.on('console', (message) => {
        if (message.type() === 'error') {
            const issue = { source: 'console' as const, text: message.text(), url: message.location().url || undefined }
            if (!isIgnoredBrowserRegressionIssue(issue)) {
                issues.push(issue)
            }
        }
    })
    page.on('pageerror', (error) => {
        const issue = { source: 'pageerror' as const, text: error.message }
        if (!isIgnoredBrowserRegressionIssue(issue)) {
            issues.push(issue)
        }
    })
    page.on('requestfailed', (request) => {
        const requestUrl = request.url()
        const issue = {
            source: 'requestfailed',
            text: request.failure()?.errorText ?? 'Request failed',
            url: redactBrowserRegressionUrl(requestUrl)
        } satisfies BrowserRegressionIssue
        const isAuthPermissionAbort =
            /\/api\/v1\/auth\/permissions(?:\?|$)/u.test(requestUrl) &&
            (issue.text === 'net::ERR_ABORTED' || issue.text === 'net::ERR_NETWORK_CHANGED')
        const runtimeProductAdapterKey = readRuntimeProductAdapterKey(requestUrl)
        if (runtimeProductAdapterKey && issue.text === 'net::ERR_ABORTED') {
            if (!completedRuntimeProductAdapters.has(runtimeProductAdapterKey)) {
                const pending = pendingRuntimeProductAdapterAborts.get(runtimeProductAdapterKey) ?? []
                pending.push(issue)
                pendingRuntimeProductAdapterAborts.set(runtimeProductAdapterKey, pending)
                issues.push(issue)
            }
            return
        }
        if (isAuthPermissionAbort) {
            pendingAuthPermissionAborts.set(requestUrl, issue)
            issues.push(issue)
        } else if (!isIgnoredBrowserRegressionIssue(issue)) {
            issues.push(issue)
        }
    })
    page.on('response', (response) => {
        const status = response.status()
        const requestUrl = response.url()
        if (response.ok()) {
            const pendingAbort = pendingAuthPermissionAborts.get(requestUrl)
            if (pendingAbort) {
                pendingAuthPermissionAborts.delete(requestUrl)
                const pendingIndex = issues.indexOf(pendingAbort)
                if (pendingIndex >= 0) issues.splice(pendingIndex, 1)
            }
            const runtimeProductAdapterKey = readRuntimeProductAdapterKey(requestUrl)
            if (runtimeProductAdapterKey) {
                completedRuntimeProductAdapters.add(runtimeProductAdapterKey)
                const pendingAborts = pendingRuntimeProductAdapterAborts.get(runtimeProductAdapterKey) ?? []
                pendingRuntimeProductAdapterAborts.delete(runtimeProductAdapterKey)
                for (const pendingProductAdapterAbort of pendingAborts) {
                    const pendingIndex = issues.indexOf(pendingProductAdapterAbort)
                    if (pendingIndex >= 0) issues.splice(pendingIndex, 1)
                }
            }
        }
        const url = redactBrowserRegressionUrl(requestUrl)
        if (isWatchedPlayCanvasEditorResponse(url) && (status === 401 || status === 403 || status >= 500)) {
            issues.push({
                source: 'response',
                text: `${status} ${response.statusText()}`,
                url,
                status
            })
        }
        if (readRuntimeProductAdapterKey(url) && !response.ok()) {
            issues.push({
                source: 'response',
                text: `${status} ${response.statusText()}`,
                url,
                status
            })
        }
    })
    return issues
}

const resolveGlobalRoleIds = (roles: Array<{ id?: string; codename?: string }>, roleCodenames: string[]) => {
    const roleMap = new Map(roles.map((role) => [String(role.codename).toLowerCase(), role.id]))
    const roleIds = roleCodenames.map((codename) => roleMap.get(codename.toLowerCase())).filter(Boolean)
    if (roleIds.length !== roleCodenames.length) {
        const missing = roleCodenames.filter((codename) => !roleMap.has(codename.toLowerCase()))
        throw new Error(`Assignable global role(s) not found: ${missing.join(', ')}`)
    }
    return roleIds
}

const switchRuntimeLocaleThroughControl = async (page: Page, locale: 'en' | 'ru'): Promise<void> => {
    const html = page.locator('html')
    const currentLocale = (await html.getAttribute('lang'))?.toLowerCase()
    if (currentLocale?.startsWith(locale)) return
    const isRussian = currentLocale?.startsWith('ru') === true
    const labels = isRussian ? { en: 'Английский', ru: 'Русский' } : { en: 'English', ru: 'Russian' }
    await page.getByTestId('runtime-language-switcher').click()
    await page.getByRole('menu').getByRole('menuitem', { name: labels[locale], exact: true }).click()
    await expect(html).toHaveAttribute('lang', locale)
}

const switchRuntimeThemeThroughControl = async (page: Page, theme: 'light' | 'dark'): Promise<void> => {
    const html = page.locator('html')
    if ((await html.getAttribute('data-mui-color-scheme')) === theme) return
    await page.locator('button[data-screenshot="toggle-mode"]').click()
    const isRussian = (await html.getAttribute('lang'))?.toLowerCase().startsWith('ru') === true
    const labels = isRussian ? { light: 'Светлая', dark: 'Тёмная' } : { light: 'Light', dark: 'Dark' }
    const label = labels[theme]
    await page.getByRole('menu').getByRole('menuitem', { name: label, exact: true }).click()
    await expect(html).toHaveAttribute('data-mui-color-scheme', theme)
}

test.describe('MMOOMM PlayCanvas Editor snapshot import runtime', () => {
    let api: LoggedInApiContext | null = null

    test.afterEach(async () => {
        if (api) {
            await disposeApiContext(api)
            api = null
        }
    })

    test('@legacy-mui @slow imported MMOOMM app snapshot exposes PlayCanvas Editor authored runtime', async ({
        browser,
        page,
        runManifest
    }, testInfo) => {
        // This is a deliberately broad product proof: snapshot import, two
        // fullscreen Editor sessions, publication/schema sync, role checks,
        // locale checks, viewport matrices, and a two-client reconnect flow.
        // The generated fixture contains 150 domain documents, so the
        // database schema sync alone can take several minutes on the minimal
        // local Supabase stack. Keep the timeout above the complete flow
        // budget without weakening any individual assertion timeout.
        test.setTimeout(900_000)
        const browserRegressionIssues = watchBrowserRegressionIssues(page)
        api = await createLoggedInApiContext({
            email: runManifest.testUser.email,
            password: runManifest.testUser.password
        })

        const imported = await importMmoommAppSnapshotThroughUi(page)
        const rollbackRowsBefore = process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH
            ? await captureMmoommRollbackRows(api, imported.metahubId)
            : null
        await recordCreatedMetahub({
            id: imported.metahubId,
            name: imported.metahubName,
            codename: 'UniversoMmoomm'
        })
        await recordCreatedPublication({
            id: imported.publicationId,
            metahubId: imported.metahubId,
            schemaName: null
        })

        await page.goto(`/metahub/${imported.metahubId}/resources`)
        await expect(page.getByRole('heading', { name: 'Resources' })).toBeVisible()
        await expect(page.getByTestId('metahub-packages-tab').getByRole('row', { name: /PlayCanvas Editor/ })).toBeVisible()
        await expect(page.getByTestId('metahub-packages-tab').getByRole('row', { name: /PlayCanvas Engine/ })).toBeVisible()
        await expect(page.getByTestId('metahub-packages-tab').getByRole('row', { name: /Colyseus Client/ })).toBeVisible()
        await expect(page.getByTestId('metahub-packages-tab').getByRole('row', { name: /Colyseus Server/ })).toBeVisible()
        await expectNoTechnicalLeakage(page.getByTestId('metahub-packages-tab'), {
            label: 'Imported MMOOMM resources packages table',
            checkUuidSubstrings: true
        })
        const packagesTab = page.getByTestId('metahub-packages-tab')
        const packagesTable = packagesTab.getByRole('table', { name: 'Packages', exact: true })
        const packagesTableContainer = packagesTable.locator('xpath=..')
        const resourcesViewport = page.viewportSize()
        await page.setViewportSize({ width: 390, height: 844 })
        await waitForLayoutFrame(page)
        await expectTableHorizontalScrollConstrained(packagesTableContainer, 'Imported MMOOMM resource packages table at mobile width')
        const tableScrollWidth = await packagesTableContainer.evaluate((node) => (node as HTMLElement).scrollWidth)
        const tableClientWidth = await packagesTableContainer.evaluate((node) => (node as HTMLElement).clientWidth)
        expect(tableScrollWidth, 'Imported MMOOMM resource table must overflow inside its own mobile scroll container').toBeGreaterThan(
            tableClientWidth
        )
        await packagesTableContainer.evaluate((node) => {
            const container = node as HTMLElement
            container.scrollLeft = container.scrollWidth
        })
        await expect.poll(() => packagesTableContainer.evaluate((node) => (node as HTMLElement).scrollLeft)).toBeGreaterThan(0)
        await expectNoPageHorizontalOverflow(page, 'Imported MMOOMM resource packages table at mobile width')
        await packagesTableContainer.evaluate((node) => {
            ;(node as HTMLElement).scrollLeft = 0
        })
        if (resourcesViewport) {
            await page.setViewportSize(resourcesViewport)
            await waitForLayoutFrame(page)
        }

        const projectsPayload = (await listPlayCanvasProjects(api, imported.metahubId)) as {
            items?: Array<{ id?: string; displayName?: unknown }>
        }
        const importedAuthoringProject = projectsPayload.items?.find((item) =>
            JSON.stringify(item.displayName ?? {})
                .toLowerCase()
                .includes('mmoomm authoring')
        )
        const importedVisualLabProject = projectsPayload.items?.find((item) =>
            JSON.stringify(item.displayName ?? {})
                .toLowerCase()
                .includes(MMOOMM_VISUAL_LINKUP_LAB_PROJECT_NAME.toLowerCase())
        )
        expect(importedAuthoringProject?.id).toEqual(expect.any(String))
        expect(importedVisualLabProject?.id).toEqual(expect.any(String))
        const scriptAssetsResponse = await page.request.get(
            `/api/v1/metahub/${imported.metahubId}/playcanvas/projects/${importedAuthoringProject?.id}/script-assets`
        )
        expect(scriptAssetsResponse.status()).toBe(200)
        const scriptAssetsPayload = (await scriptAssetsResponse.json()) as {
            items?: Array<{ scriptName?: string; scriptKind?: string; parseStatus?: string }>
        }
        expect(
            scriptAssetsPayload.items?.every((item) => item.scriptKind === 'esm' && item.parseStatus === 'ready'),
            'Imported MMOOMM script assets must be ready ESM assets'
        ).toBe(true)
        expect(scriptAssetsPayload.items?.map((item) => item.scriptName).sort()).toEqual(
            ['flightControl', 'followCamera', 'remoteShips'].sort()
        )

        const applicationName = `MMOOMM App Runtime ${runManifest.runId}`
        const applicationId = await createMmoommApplicationThroughPublicationUi(
            page,
            api,
            imported.metahubId,
            imported.publicationId,
            applicationName
        )
        await recordCreatedApplication({ id: applicationId })

        // Keep the authenticated publication workflow mounted while the large
        // fullscreen Editor sessions run in a second tab. This preserves the
        // normal app creation session and avoids restarting its global access
        // bootstrap after Editor teardown.
        const applicationFlowPage = page
        const applicationFlowBrowserRegressionIssues = browserRegressionIssues
        const editorPage = await page.context().newPage()
        const editorBrowserRegressionIssues = watchBrowserRegressionIssues(editorPage)

        await expectImportedMmoommSceneThroughFullscreenEditor(editorPage, imported.metahubId, testInfo, {
            projectId: importedAuthoringProject?.id ?? undefined,
            label: 'Imported MMOOMM Authoring fullscreen PlayCanvas Editor'
        })
        await expectImportedMmoommVisualLinkupLabThroughFullscreenEditor(
            editorPage,
            imported.metahubId,
            importedVisualLabProject?.id ?? '',
            testInfo
        )
        const editorRegressionIssues = [...browserRegressionIssues, ...editorBrowserRegressionIssues]
        expect(
            editorRegressionIssues,
            `Imported MMOOMM Editor browser regression issues: ${JSON.stringify(editorRegressionIssues)}`
        ).toEqual([])
        browserRegressionIssues.length = 0
        editorBrowserRegressionIssues.length = 0
        await editorPage.close()

        await syncApplicationSchema(api, applicationId)
        await expect
            .poll(
                async () => {
                    const persisted = await getApplication(api as LoggedInApiContext, applicationId)
                    return persisted?.schemaStatus ?? null
                },
                { timeout: APP_RUNTIME_TIMEOUT }
            )
            .toBe('synced')

        const bootstrapApi = await createBootstrapApiContext()
        let secondClientCredentials: { email: string; password: string } | null = null
        try {
            const memberPassword = process.env.E2E_TEST_USER_PASSWORD || 'ChangeMe_E2E-123456!'
            // The attempt suffix keeps retries collision-proof: Playwright retry #1
            // reused the same runId and the second create-user call failed with
            // "already registered" (CI, PR #934).
            const memberEmail = `e2e+${runManifest.runId}.${Date.now()}.mmoomm-non-member@${
                process.env.E2E_TEST_USER_EMAIL_DOMAIN || 'example.test'
            }`
            const defaultRoleCodenames = String(process.env.E2E_TEST_USER_ROLE_CODENAMES || 'User')
                .split(',')
                .map((entry) => entry.trim())
                .filter(Boolean)
            const assignableRoles = await getAssignableRoles(bootstrapApi)
            const roleIds = resolveGlobalRoleIds(assignableRoles, defaultRoleCodenames)
            const createdUser = await createAdminUser(bootstrapApi, {
                email: memberEmail,
                password: memberPassword,
                roleIds,
                comment: `Created for MMOOMM non-member realtime coverage ${runManifest.runId}`
            })
            await recordCreatedGlobalUser({ userId: createdUser.userId, email: createdUser.email ?? memberEmail })
            secondClientCredentials = { email: createdUser.email ?? memberEmail, password: memberPassword }
            await expectMmoommAuthenticatedNonMemberMatchmakeRejected(secondClientCredentials, applicationId)
            await expectMmoommUnauthorizedRuntime(browser, secondClientCredentials, applicationId)
            await expectMmoommUnauthorizedRuntime(browser, secondClientCredentials, applicationId, { locale: 'ru' })
            await addApplicationMember(api, applicationId, {
                email: secondClientCredentials.email,
                role: 'admin'
            })
        } finally {
            await disposeBootstrapApiContext(bootstrapApi)
        }
        if (!secondClientCredentials) {
            throw new Error('MMOOMM runtime second client credentials were not created')
        }

        await expectMmoommUnauthenticatedMatchmakeRejected(applicationId)
        await expectMmoommConnectedRuntimeLocale(
            browser,
            {
                email: runManifest.testUser.email,
                password: runManifest.testUser.password
            },
            applicationId,
            'ru'
        )
        const applicationEntry = applicationFlowPage.getByRole('link', { name: applicationName, exact: true })
        await expect(applicationEntry, 'The new application must be reachable from its visible publication list entry').toBeVisible()
        await expect(applicationEntry).toHaveAttribute('href', `/a/${applicationId}`)
        await expect(applicationEntry).toHaveAttribute('target', '_blank')
        await applicationEntry.focus()
        const runtimePagePromise = applicationFlowPage.context().waitForEvent('page', { timeout: APP_RUNTIME_TIMEOUT })
        await applicationFlowPage.keyboard.press('Enter')
        const runtimePage = await runtimePagePromise
        const runtimePageBrowserRegressionIssues = watchBrowserRegressionIssues(runtimePage)
        await runtimePage.waitForURL((url) => url.pathname === `/a/${applicationId}`, { timeout: APP_RUNTIME_TIMEOUT })
        await expectMmoommRuntimeReady(runtimePage, applicationId, {
            label: 'MMOOMM app snapshot runtime widget',
            checkViewportMatrix: true,
            expectClientRuntimeModule: false,
            skipNavigation: true
        })
        await expectMmoommVisualLinkupLabRuntimeReady(runtimePage, applicationId, {
            label: 'MMOOMM Visual Linkup Lab runtime widget',
            checkViewportMatrix: true
        })
        const primaryRuntime = await expectMmoommRuntimeReady(runtimePage, applicationId, {
            label: 'MMOOMM app snapshot runtime widget after Visual Linkup Lab proof',
            expectClientRuntimeModule: false
        })
        await expect(primaryRuntime.canvas).toHaveAttribute('data-scripts-loaded', 'true', { timeout: 60_000 })
        await expect(
            runtimePage.getByTestId('playcanvas-action-open-economy'),
            'An authenticated application member must be able to open the Economy dialog'
        ).toBeVisible()
        const uxScreenshots: RuntimeUxScreenshotEvidence[] = []
        const uxOutputDirectory = resolvePathInsideRepository(
            path.join('tools', 'testing', 'e2e', '.artifacts', 'mmoomm-ux', runManifest.runId),
            'MMOOMM runtime UX screenshot directory'
        )
        const uxViewports = [
            { name: 'desktop', width: 1920, height: 1080 },
            { name: 'tablet', width: 768, height: 1024 },
            { name: 'mobile', width: 390, height: 844 }
        ]
        for (const locale of ['en', 'ru'] as const) {
            for (const theme of ['light', 'dark'] as const) {
                await switchRuntimeLocaleThroughControl(runtimePage, locale)
                await switchRuntimeThemeThroughControl(runtimePage, theme)
                await runtimePage.reload()
                await expect(runtimePage.locator('html')).toHaveAttribute('lang', locale)
                await expect(runtimePage.locator('html')).toHaveAttribute('data-mui-color-scheme', theme)
                await waitForLayoutFrame(runtimePage)
                await expect(primaryRuntime.canvas, `${locale}/${theme}: runtime canvas`).toBeVisible()
                for (const viewport of uxViewports) {
                    await runtimePage.setViewportSize({ width: viewport.width, height: viewport.height })
                    await waitForLayoutFrame(runtimePage)
                    const label = `MMOOMM ${locale}/${theme}/${viewport.name}`
                    await expect(primaryRuntime.canvas, `${label}: canvas`).toBeVisible()
                    await expectLocatorsDoNotOverlap(
                        runtimePage.getByTestId('playcanvas-widget-title'),
                        runtimePage.getByTestId('playcanvas-realtime-status'),
                        `${label}: runtime header`
                    )
                    await expectNoPageHorizontalOverflow(runtimePage, label)
                    await expectNoTechnicalLeakage(runtimePage.locator('body'), { label, checkUuidSubstrings: true })
                    await runtimePage.mouse.move(0, 0)
                    await waitForLayoutFrame(runtimePage)
                    uxScreenshots.push(
                        await captureRuntimeUxScreenshot({
                            page: runtimePage,
                            testInfo,
                            outputDirectory: uxOutputDirectory,
                            label: 'mmoomm-runtime',
                            locale,
                            theme,
                            viewport
                        })
                    )
                }
            }
        }
        await primaryRuntime.canvas.focus()
        await expect(primaryRuntime.canvas).toBeFocused()
        await runtimePage.keyboard.press('Tab')
        await expect
            .poll(() =>
                runtimePage.evaluate(() => {
                    const active = document.activeElement
                    return !active || !active.matches('[data-testid="playcanvas-canvas"]')
                })
            )
            .toBe(true)
        await expect(primaryRuntime.canvas).toBeVisible()
        await runtimePage.setViewportSize({ width: 1280, height: 900 })
        await switchRuntimeLocaleThroughControl(runtimePage, 'en')
        await switchRuntimeThemeThroughControl(runtimePage, 'light')
        await waitForLayoutFrame(runtimePage)
        await testInfo.attach('mmoomm-runtime-ux-evidence.json', {
            body: Buffer.from(JSON.stringify({ applicationId, screenshots: uxScreenshots }, null, 2)),
            contentType: 'application/json'
        })
        const baselineTrace = await captureMmoommRuntimeParityTrace(runtimePage, primaryRuntime.canvas, {
            samples: 8,
            intervalMs: 100
        })
        expectMmoommRuntimeParityTrace(baselineTrace, 'MMOOMM published script-assets baseline')
        const movementTrace = await expectMmoommSecondClientAndReconnect(
            browser,
            secondClientCredentials,
            runtimePage,
            primaryRuntime.canvas,
            primaryRuntime.widget,
            applicationId
        )
        await testInfo.attach('mmoomm-runtime-parity-trace.json', {
            body: Buffer.from(JSON.stringify({ baseline: baselineTrace, movement: movementTrace }, null, 2)),
            contentType: 'application/json'
        })

        const economyApi = api as LoggedInApiContext
        const economyOpenAction = runtimePage.getByTestId('playcanvas-action-open-economy')
        const economyResponsiveViewports = [
            { name: 'tablet', width: 768, height: 1024 },
            { name: 'mobile', width: 390, height: 844 },
            { name: 'desktop', width: 1920, height: 1080 }
        ]

        await switchRuntimeLocaleThroughControl(runtimePage, 'en')
        await runtimePage.setViewportSize({ width: 390, height: 844 })
        await waitForLayoutFrame(runtimePage)
        const mobileMenuButton = runtimePage.getByRole('button', { name: 'Open menu', exact: true })
        const mobileNavigation = getMmoommNavigation(runtimePage)
        await expect(mobileMenuButton, 'MMOOMM mobile navigation opener at 390px').toBeVisible()
        await mobileMenuButton.press('Enter')
        await expect(mobileNavigation, 'MMOOMM mobile navigation must open').toBeVisible()
        await expectNoPageHorizontalOverflow(runtimePage, 'MMOOMM mobile navigation open at 390px')
        const welcomeLink = mobileNavigation.getByRole('link', { name: MMOOMM_WELCOME_BUTTON_NAME })
        await welcomeLink.press('Enter')
        await expect(runtimePage.getByText(MMOOMM_WELCOME_PAGE_BLOCK_TEXT_BY_LOCALE.en, { exact: false })).toBeVisible({
            timeout: APP_RUNTIME_TIMEOUT
        })
        await expect(mobileNavigation).toBeHidden()
        await mobileMenuButton.press('Enter')
        await expect(mobileNavigation).toBeVisible()
        const spaceLink = mobileNavigation.getByRole('link', { name: 'Space', exact: true })
        await spaceLink.press('Enter')
        await expect(primaryRuntime.canvas, 'MMOOMM mobile navigation must return to Space').toBeVisible({
            timeout: APP_RUNTIME_TIMEOUT
        })
        await expect(mobileNavigation).toBeHidden()

        await runtimePage.setViewportSize({ width: 1280, height: 900 })
        for (const locale of ['en', 'ru'] as const) {
            await switchRuntimeLocaleThroughControl(runtimePage, locale)
            await openMmoommSpaceSection(runtimePage)
            const economySummary = await fetchEconomySummaryViaApi(economyApi, applicationId)
            expect(economySummary.status, `MMOOMM ${locale} economy summary must load before trading`).toBe(200)
            if (economySummary.payload?.atStation !== true) {
                const moveToTarget = runtimePage
                    .getByTestId('playcanvas-canvas-widget')
                    .getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })
                await expect(moveToTarget, `MMOOMM ${locale} must expose the station flight control`).toBeVisible()
                await ensureMmoommShipControlLease(
                    runtimePage,
                    runtimePage.getByTestId('playcanvas-canvas-widget'),
                    `MMOOMM ${locale} station flight`
                )
                await moveToTarget.focus()
                await runtimePage.keyboard.press('Enter')
                await expect(primaryRuntime.canvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', {
                    timeout: 15_000
                })
                await expectEconomyArrivalViaApi(economyApi, applicationId, {
                    timeoutMs: APP_RUNTIME_TIMEOUT,
                    label: `MMOOMM ${locale} flight to the market station`
                })
            }

            await expect(economyOpenAction, `MMOOMM ${locale} member Economy action`).toBeVisible({ timeout: APP_RUNTIME_TIMEOUT })
            await economyOpenAction.press('Enter')

            const economyDialog = runtimePage.getByRole('dialog', {
                name: locale === 'ru' ? 'Экономика' : 'Economy',
                exact: true
            })
            const economyPanel = economyDialog.getByTestId('economy-panel')
            await expect(economyDialog, `MMOOMM ${locale} Economy dialog must open from the toolbar`).toBeVisible({
                timeout: APP_RUNTIME_TIMEOUT
            })
            await expect(economyPanel).toBeVisible()

            const sellQuantity = economyPanel.getByTestId('sell-quantity').getByRole('spinbutton')
            const buyQuantity = economyPanel.getByTestId('buy-quantity').getByRole('spinbutton')
            const sellButton = economyPanel.getByTestId('economy-trade-sell')
            const buyButton = economyPanel.getByTestId('economy-trade-buy')
            const localizedQuantityError = economyPanel.getByText(ECONOMY_QUANTITY_ERROR_BY_LOCALE[locale], { exact: true })
            const quantityLabel = locale === 'ru' ? 'Количество' : 'Quantity'
            await expect(economyPanel.getByRole('spinbutton', { name: quantityLabel, exact: true })).toHaveCount(2)
            await expect(sellQuantity).toBeEnabled({ timeout: APP_RUNTIME_TIMEOUT })

            await sellQuantity.fill('1')
            await buyQuantity.fill('1')
            await expect(sellButton, `MMOOMM ${locale} valid Sell quantity enables selling`).toBeEnabled()
            await expect(buyButton, `MMOOMM ${locale} valid Buy quantity enables buying`).toBeEnabled()

            await sellQuantity.press('ControlOrMeta+A')
            await sellQuantity.pressSequentially('0')
            await expect(sellQuantity).toHaveValue('0')
            await expect(localizedQuantityError, `MMOOMM ${locale} invalid Sell quantity must be localized`).toBeVisible()
            await expect(sellButton, `MMOOMM ${locale} invalid Sell quantity disables selling`).toBeDisabled()
            await expect(buyButton, `MMOOMM ${locale} valid Buy quantity remains enabled`).toBeEnabled()
            await expectLocalizedValidation(economyPanel, locale, { label: `MMOOMM ${locale} Economy quantity` })

            await buyQuantity.press('ControlOrMeta+A')
            await buyQuantity.pressSequentially('0')
            await expect(buyQuantity).toHaveValue('0')
            await expect(localizedQuantityError).toHaveCount(2)
            await expect(sellButton).toBeDisabled()
            await expect(buyButton, `MMOOMM ${locale} invalid Buy quantity disables buying`).toBeDisabled()
            for (const viewport of economyResponsiveViewports) {
                await runtimePage.setViewportSize({ width: viewport.width, height: viewport.height })
                await waitForLayoutFrame(runtimePage)
                const viewportLabel = `MMOOMM Economy dialog ${locale}/${viewport.name}`
                await expect(economyDialog, `${viewportLabel} dialog`).toBeVisible()
                await expect(localizedQuantityError, `${viewportLabel} localized validation`).toHaveCount(2)
                await expect(sellButton, `${viewportLabel} Sell disabled state`).toBeDisabled()
                await expect(buyButton, `${viewportLabel} Buy disabled state`).toBeDisabled()
                await expectNoPageHorizontalOverflow(runtimePage, viewportLabel)
            }

            await sellQuantity.fill('1')
            await expect(sellButton, `MMOOMM ${locale} valid Sell quantity restores selling`).toBeEnabled()
            await expect(buyButton, `MMOOMM ${locale} invalid Buy quantity remains disabled`).toBeDisabled()
            await expect(localizedQuantityError).toHaveCount(1)
            await buyQuantity.fill('1')
            await expect(buyButton, `MMOOMM ${locale} valid Buy quantity restores buying`).toBeEnabled()
            await expect(sellButton).toBeEnabled()
            await expect(localizedQuantityError).toHaveCount(0)

            const economyCloseButton = economyPanel.getByTestId('economy-dialog-close')
            await expect(economyCloseButton, `MMOOMM ${locale} Economy dialog close action`).toBeVisible()
            await economyCloseButton.press('Enter')
            await expect(economyPanel, `MMOOMM ${locale} Economy dialog must close from its keyboard-accessible action`).toBeHidden()
        }

        const importedMmoommBrowserRegressionIssues = [...applicationFlowBrowserRegressionIssues, ...runtimePageBrowserRegressionIssues]
        expect(
            importedMmoommBrowserRegressionIssues,
            `Imported MMOOMM browser regression issues: ${JSON.stringify(importedMmoommBrowserRegressionIssues)}`
        ).toEqual([])
        if (process.env.MMOOMM_ROLLBACK_EVIDENCE_PATH) {
            if (!rollbackRowsBefore) throw new Error('MMOOMM rollback row sentinels were not captured before runtime verification')
            const rollbackRowsAfter = await captureMmoommRollbackRows(api, imported.metahubId)
            writeMmoommRollbackEvidence({
                beforeRows: rollbackRowsBefore,
                afterRows: rollbackRowsAfter,
                metahubId: imported.metahubId,
                applicationId
            })
        }

        await runtimePage.close()
        await applicationFlowPage.getByRole('button', { name: 'Application actions', exact: true }).click()
        const applicationDashboardItem = applicationFlowPage.getByRole('menuitem', { name: 'Application dashboard', exact: true })
        const applicationDashboardPagePromise = applicationFlowPage.context().waitForEvent('page', { timeout: APP_RUNTIME_TIMEOUT })
        await applicationDashboardItem.click()
        const applicationDashboardPage = await applicationDashboardPagePromise
        const applicationDashboardBrowserRegressionIssues = watchBrowserRegressionIssues(applicationDashboardPage)
        await applicationDashboardPage.waitForURL((url) => url.pathname === `/a/${applicationId}/admin`, {
            timeout: APP_RUNTIME_TIMEOUT
        })
        const settingsLink = applicationDashboardPage
            .getByRole('link', { name: /^(Settings|Настройки)$/u })
            .and(applicationDashboardPage.locator(`a[href="/a/${applicationId}/admin/settings"]`))
        await expect(settingsLink, 'The application dashboard must expose its Settings navigation item').toBeVisible()
        await expect(settingsLink).toHaveAttribute('href', `/a/${applicationId}/admin/settings`)
        await settingsLink.click()
        await applicationDashboardPage.waitForURL((url) => url.pathname === `/a/${applicationId}/admin/settings`, {
            timeout: APP_RUNTIME_TIMEOUT
        })
        const publicVisibilitySwitch = applicationDashboardPage.getByTestId('application-settings-visibility-switch')
        await expect(publicVisibilitySwitch, 'Application settings must expose the visibility control to its owner').toBeVisible()
        await expect(publicVisibilitySwitch).not.toBeChecked()
        await publicVisibilitySwitch.check()
        const visibilitySaveResponse = applicationDashboardPage.waitForResponse((response) => {
            const url = new URL(response.url())
            return url.pathname === `/api/v1/applications/${applicationId}` && response.request().method() === 'PATCH'
        })
        await applicationDashboardPage.getByTestId('application-settings-general-save').click()
        const savedVisibilityResponse = await visibilitySaveResponse
        expect(savedVisibilityResponse.ok(), 'The application owner must be able to publish the app from Settings').toBe(true)
        await expect.poll(async () => (await getApplication(api as LoggedInApiContext, applicationId))?.isPublic).toBe(true)
        await applicationDashboardPage.close()
        const applicationBrowserRegressionIssues = [
            ...applicationFlowBrowserRegressionIssues,
            ...runtimePageBrowserRegressionIssues,
            ...applicationDashboardBrowserRegressionIssues
        ]
        expect(
            applicationBrowserRegressionIssues,
            `Application entry/dashboard browser regression issues: ${JSON.stringify(applicationBrowserRegressionIssues)}`
        ).toEqual([])
        await applicationFlowPage.close()

        const publicContext = await browser.newContext({
            baseURL: loadE2eEnvironment().baseURL,
            storageState: { cookies: [], origins: [] },
            ignoreHTTPSErrors: true,
            locale: 'en-US',
            timezoneId: 'UTC',
            colorScheme: 'light',
            reducedMotion: 'reduce',
            serviceWorkers: 'block',
            permissions: ['local-network-access'],
            viewport: { width: 1440, height: 900 }
        })
        const anonymousBootstrapResponse = await publicContext.request.get(
            new URL(`/api/v1/public/applications/${applicationId}/runtime`, loadE2eEnvironment().baseURL).toString(),
            { headers: { Accept: 'application/json' } }
        )
        const anonymousBootstrapPayload = await anonymousBootstrapResponse.json().catch(() => null)
        const anonymousBootstrapErrorCode =
            anonymousBootstrapPayload && typeof anonymousBootstrapPayload === 'object' && 'code' in anonymousBootstrapPayload
                ? String(anonymousBootstrapPayload.code)
                : null
        expect(
            anonymousBootstrapResponse.status(),
            `Anonymous public runtime bootstrap should return 200 (received ${anonymousBootstrapResponse.status()}${
                anonymousBootstrapErrorCode ? `: ${anonymousBootstrapErrorCode}` : ''
            })`
        ).toBe(200)
        const publicPage = await publicContext.newPage()
        const publicBrowserRegressionIssues = watchBrowserRegressionIssues(publicPage)
        const publicRuntimeResponses: Array<{ path: string; status: number; hasCookie: boolean }> = []
        const publicModuleRequests: Array<{ path: string; method: string; hasCookie: boolean }> = []
        publicPage.on('request', (request) => {
            const url = new URL(request.url())
            if (url.pathname.includes(`/applications/${applicationId}/runtime/modules`)) {
                const headers = request.headers()
                publicModuleRequests.push({
                    path: url.pathname,
                    method: request.method(),
                    hasCookie: Object.prototype.hasOwnProperty.call(headers, 'cookie')
                })
            }
        })
        publicPage.on('response', (response) => {
            const url = new URL(response.url())
            if (
                url.pathname === `/api/v1/public/applications/${applicationId}/runtime` ||
                url.pathname === `/api/v1/public/applications/${applicationId}/runtime/playcanvas-manifests` ||
                url.pathname === `/api/v1/public/applications/${applicationId}/runtime/playcanvas-browser-adapter`
            ) {
                const headers = response.request().headers()
                publicRuntimeResponses.push({
                    path: url.pathname,
                    status: response.status(),
                    hasCookie: Object.prototype.hasOwnProperty.call(headers, 'cookie')
                })
            }
        })
        try {
            expect(await publicPage.context().cookies()).toHaveLength(0)
            await publicPage.goto(`/a/${applicationId}`)
            const publicCanvas = publicPage.getByTestId('playcanvas-canvas')
            await expect(
                publicPage.getByTestId('playcanvas-canvas-widget'),
                'An anonymous visitor must be able to open the public MMOOMM app'
            ).toBeVisible({
                timeout: APP_RUNTIME_TIMEOUT
            })
            await expect(publicCanvas).toBeVisible({ timeout: APP_RUNTIME_TIMEOUT })
            await expectMmoommCanvasPainted(publicPage, publicCanvas)
            expect(publicModuleRequests, 'Public PlayCanvas must not request member application modules').toEqual([])
            await expect(publicCanvas).toHaveAttribute('data-realtime-status', /^(connected|restored)$/, { timeout: APP_RUNTIME_TIMEOUT })
            await expect(
                publicPage.getByTestId('playcanvas-action-open-economy'),
                'Anonymous visitors must not receive the member-only Economy action'
            ).toHaveCount(0)
            await expect(publicPage.getByTestId('playcanvas-control-mode')).toHaveText('View only')
            await expect
                .poll(
                    () =>
                        new Set(
                            publicRuntimeResponses
                                .filter((response) => response.status === 200 && !response.hasCookie)
                                .map((response) => response.path)
                        ).size,
                    {
                        timeout: APP_RUNTIME_TIMEOUT,
                        message: 'Anonymous PlayCanvas requests must use public read-only endpoints without cookies'
                    }
                )
                .toBe(3)
            expect(publicRuntimeResponses).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        path: `/api/v1/public/applications/${applicationId}/runtime`,
                        status: 200,
                        hasCookie: false
                    }),
                    expect.objectContaining({
                        path: `/api/v1/public/applications/${applicationId}/runtime/playcanvas-manifests`,
                        status: 200,
                        hasCookie: false
                    }),
                    expect.objectContaining({
                        path: `/api/v1/public/applications/${applicationId}/runtime/playcanvas-browser-adapter`,
                        status: 200,
                        hasCookie: false
                    })
                ])
            )

            const publicScreenshots: RuntimeUxScreenshotEvidence[] = []
            for (const locale of ['en', 'ru'] as const) {
                for (const theme of ['light', 'dark'] as const) {
                    await switchRuntimeLocaleThroughControl(publicPage, locale)
                    await switchRuntimeThemeThroughControl(publicPage, theme)
                    await publicPage.reload()
                    await expect(publicPage.locator('html')).toHaveAttribute('lang', locale)
                    await expect(publicPage.locator('html')).toHaveAttribute('data-mui-color-scheme', theme)
                    await expect(publicPage.getByTestId('playcanvas-control-mode')).toHaveText(
                        locale === 'ru' ? 'Только просмотр' : 'View only'
                    )
                    for (const viewport of uxViewports) {
                        await publicPage.setViewportSize({ width: viewport.width, height: viewport.height })
                        await waitForLayoutFrame(publicPage)
                        const label = `MMOOMM public ${locale}/${theme}/${viewport.name}`
                        await expect(publicCanvas, `${label}: canvas`).toBeVisible()
                        await expectLocatorsDoNotOverlap(
                            publicPage.getByTestId('playcanvas-widget-title'),
                            publicPage.getByTestId('playcanvas-realtime-status'),
                            `${label}: runtime header`
                        )
                        await expectNoPageHorizontalOverflow(publicPage, label)
                        await expectNoTechnicalLeakage(publicPage.locator('body'), { label, checkUuidSubstrings: true })
                        if (
                            (locale === 'en' && theme === 'light' && viewport.name === 'desktop') ||
                            (locale === 'ru' && theme === 'dark' && viewport.name === 'mobile')
                        ) {
                            publicScreenshots.push(
                                await captureRuntimeUxScreenshot({
                                    page: publicPage,
                                    testInfo,
                                    outputDirectory: uxOutputDirectory,
                                    label: 'mmoomm-public-runtime',
                                    locale,
                                    theme,
                                    viewport
                                })
                            )
                        }
                    }
                }
            }
            await publicCanvas.focus()
            await expect(publicCanvas).toBeFocused()
            await publicPage.keyboard.press('Tab')
            await expect
                .poll(() =>
                    publicPage.evaluate(() => {
                        const active = document.activeElement
                        return !active || !active.matches('[data-testid="playcanvas-canvas"]')
                    })
                )
                .toBe(true)
            await expect(publicCanvas).toBeVisible()
            await testInfo.attach('mmoomm-public-runtime-ux-evidence.json', {
                body: Buffer.from(
                    JSON.stringify({ applicationId, responses: publicRuntimeResponses, screenshots: publicScreenshots }, null, 2)
                ),
                contentType: 'application/json'
            })
            expect(
                publicBrowserRegressionIssues,
                `Anonymous MMOOMM browser regression issues: ${JSON.stringify(publicBrowserRegressionIssues)}`
            ).toEqual([])
        } finally {
            await publicContext.close()
        }
    })
})
