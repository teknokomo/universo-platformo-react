import { test, expect } from '../../fixtures/test'
import {
    createLoggedInApiContext,
    createPublicationLinkedApplication,
    disposeApiContext,
    getApplication,
    listPlayCanvasProjects,
    publishPlayCanvasProject,
    syncApplicationSchema
} from '../../support/backend/api-session.mjs'
import { apiGet } from '../../support/mmoomm-app-export/shared'
import { recordCreatedApplication, recordCreatedMetahub, recordCreatedPublication } from '../../support/backend/run-manifest.mjs'
import { applyBrowserPreferences } from '../../support/browser/preferences'
import { expectNoPageHorizontalOverflow, expectNoTechnicalLeakage } from '../../support/browser/runtimeUx'
import { authSelectors, toolbarSelectors } from '../../support/selectors/contracts'
import { importMmoommAppSnapshotThroughUi } from '../../support/mmoommAppSnapshotImport'
import { exportMetahubSnapshotThroughBrowser, expectMmoommEditorEntitiesVisible } from '../../support/mmoommPlaycanvasSceneAuthoring'
import {
    fetchPlayCanvasEditorCompatibilityConfig,
    playCanvasEditorSaveShortcut,
    readPlayCanvasEditorCompatibilityScene,
    readPlayCanvasEditorSceneSavePayload,
    readSerializedPlayCanvasEditorScene,
    waitForPlayCanvasEditorSceneSave,
    expectPlayCanvasEditorFullscreenHost,
    expectPlayCanvasEditorIframeLoaded
} from '../../support/playcanvasEditorAuthoring'
import { ensureMmoommShipControlLease } from '../../support/mmoommRuntimeProof'
import { expectMmoommVersionMismatchLocale } from '../../support/mmoommRuntimeProof.acceptance'
import { MMOOMM_MOVE_TO_TARGET_BUTTON_NAME } from '../../support/mmoommRuntimeProof.navigation'
import { createMmoommFullWindowApplicationLayout, expectMmoommFullWindowRuntimeReady } from '../../support/mmoommPlayCanvasRuntimeProof'

type LoggedInApiContext = Awaited<ReturnType<typeof createLoggedInApiContext>>
type SceneEntityEvidence = { name?: unknown; position?: unknown }
type PublishedRuntimeManifestEvidence = {
    projectId?: unknown
    runtimeManifest?: { assets?: Array<{ type?: unknown; url?: unknown }> }
}

const findAuthoringProjectId = async (api: LoggedInApiContext, metahubId: string): Promise<string> => {
    const response = (await listPlayCanvasProjects(api, metahubId)) as {
        items?: Array<{ id?: unknown; displayName?: unknown }>
    }
    const authoring = response.items?.find((project) =>
        JSON.stringify(project.displayName ?? {})
            .toLowerCase()
            .includes('mmoomm authoring')
    )
    if (typeof authoring?.id !== 'string') {
        throw new Error('MMOOMM snapshot must contain an authoring PlayCanvas project')
    }
    return authoring.id
}

const readPublishedScenePayload = async (
    api: LoggedInApiContext,
    metahubId: string,
    projectId: string
): Promise<{ entities?: SceneEntityEvidence[] }> => {
    const response = await apiGet(api, `/api/v1/metahub/${metahubId}/playcanvas/published-runtime-manifests`)
    expect(response.status, 'Reading the persisted PlayCanvas publication must return HTTP 200').toBe(200)
    const body = (await response.json()) as { items?: PublishedRuntimeManifestEvidence[] }
    const manifest = body.items?.find((item) => item.projectId === projectId)
    expect(manifest, 'The published manifest must contain the re-imported MMOOMM project').toBeDefined()
    const sceneAsset = manifest?.runtimeManifest?.assets?.find((asset) => asset.type === 'scene')
    expect(sceneAsset, 'The published manifest must contain its selected scene payload').toBeDefined()
    const sceneDataUrl = sceneAsset?.url
    expect(sceneDataUrl, 'The published scene must be persisted as a data URL').toEqual(expect.any(String))
    const dataUrl = /^data:[^,]*;base64,([A-Za-z0-9+/]+={0,2})$/u.exec(sceneDataUrl as string)
    expect(dataUrl, 'The published scene payload must be valid base64 JSON data').not.toBeNull()
    return JSON.parse(Buffer.from(dataUrl?.[1] ?? '', 'base64').toString('utf8')) as { entities?: SceneEntityEvidence[] }
}

const importSnapshotThroughUi = async (page: import('@playwright/test').Page, snapshotPath: string) => {
    await page.goto('/metahubs')
    await page.getByTestId(`${toolbarSelectors.primaryAction}-menu-trigger`).click()
    await page.getByRole('menuitem', { name: /import|импорт/i }).click()
    const dialog = page.getByRole('dialog', { name: /import|импорт/i })
    await expect(dialog).toBeVisible()
    await dialog.locator('input[type="file"]').setInputFiles(snapshotPath)
    const importButton = dialog.getByRole('button', { name: /import|импорт/i })
    await expect(importButton).toBeEnabled()
    await importButton.focus()
    const responsePromise = page.waitForResponse(
        (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/metahubs/import',
        { timeout: 420_000 }
    )
    await page.keyboard.press('Enter')
    const response = await responsePromise
    expect(response.status(), 'Re-importing the saved MMOOMM snapshot must return HTTP 201').toBe(201)
    const body = (await response.json()) as {
        metahub?: { id?: unknown }
        publication?: { id?: unknown }
    }
    if (typeof body.metahub?.id !== 'string' || typeof body.publication?.id !== 'string') {
        throw new Error('Re-imported MMOOMM snapshot must return its metahub and publication')
    }
    await expect(dialog).toHaveCount(0)
    await expectNoPageHorizontalOverflow(page, 'MMOOMM snapshot re-import dialog')
    await expectNoTechnicalLeakage(page.getByRole('main'), { label: 'MMOOMM snapshot re-import' })
    return { metahubId: body.metahub.id, publicationId: body.publication.id }
}

test('@flow @slow MMOOMM Editor save, export, re-import, publish, and touch runtime preserve scene changes', async ({
    browser,
    page,
    runManifest
}, testInfo) => {
    test.setTimeout(900_000)
    let api: LoggedInApiContext | null = null
    let mobileContext: import('@playwright/test').BrowserContext | null = null
    try {
        api = await createLoggedInApiContext(runManifest.testUser)
        const credentials = { email: runManifest.testUser.email, password: runManifest.testUser.password }
        const original = await importMmoommAppSnapshotThroughUi(page)
        await recordCreatedMetahub({ id: original.metahubId, name: original.metahubName, codename: 'UniversoMmoomm' })
        await recordCreatedPublication({ id: original.publicationId, metahubId: original.metahubId, schemaName: null })
        const originalProjectId = await findAuthoringProjectId(api, original.metahubId)

        await page.goto(
            `/metahub/${original.metahubId}/resources/packages/playcanvas-editor/editor/fullscreen?projectId=${encodeURIComponent(
                originalProjectId
            )}`
        )
        await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
        await expectPlayCanvasEditorFullscreenHost(page)
        await expectMmoommEditorEntitiesVisible(page, 'Imported MMOOMM scene before Inspector edit')
        const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        const initialScene = (await readSerializedPlayCanvasEditorScene(page)) as { entities?: SceneEntityEvidence[] }
        const initialShipPosition = initialScene.entities?.find((entity) => entity.name === 'MMOOMM Ship')?.position
        if (
            !Array.isArray(initialShipPosition) ||
            initialShipPosition.length !== 3 ||
            !initialShipPosition.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))
        ) {
            throw new Error('Imported MMOOMM Ship must have a finite three-dimensional position before Inspector editing')
        }

        const shipRow = editorFrame
            .locator('#layout-hierarchy .entities-treeview .pcui-treeview-item')
            .filter({ has: editorFrame.locator('.pcui-treeview-item-text', { hasText: /^MMOOMM Ship$/ }) })
            .last()
        await expect(shipRow.locator('> .pcui-treeview-item-contents')).toBeVisible()
        await shipRow.locator('> .pcui-treeview-item-contents').click()

        const attributesPanel = editorFrame.locator('#layout-attributes')
        const positionLabel = attributesPanel.getByText('Position', { exact: true })
        await expect(positionLabel).toBeVisible()
        const positionInspectorField = positionLabel.locator('xpath=..')
        const positionInputs = positionInspectorField.getByRole('textbox')
        await expect(positionInputs).toHaveCount(3)
        // The Editor exposes the vector fields in X/Y/Z order without axis-specific input labels.
        const positionXInput = positionInputs.nth(0)
        await expect(positionXInput).toBeVisible()
        expect(Number(await positionXInput.inputValue())).toBe(initialShipPosition[0])

        const keyboardSavedPosition = [initialShipPosition[0] + 1, initialShipPosition[1], initialShipPosition[2]]
        await positionXInput.focus()
        await positionXInput.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
        await positionXInput.pressSequentially(String(keyboardSavedPosition[0]))
        await positionXInput.press('Enter')
        await expect
            .poll(async () => {
                const editedScene = (await readSerializedPlayCanvasEditorScene(page)) as { entities?: SceneEntityEvidence[] }
                return editedScene.entities?.find((entity) => entity.name === 'MMOOMM Ship')?.position ?? null
            })
            .toEqual(keyboardSavedPosition)

        const saveResponsePromise = waitForPlayCanvasEditorSceneSave(page, original.metahubId)
        // Avoid the toolbar strip above the viewport and keep focus on the 3D canvas.
        await editorFrame.locator('#canvas-3d').click({ position: { x: 120, y: 150 } })
        await page.keyboard.press(playCanvasEditorSaveShortcut)
        const saveResponse = await saveResponsePromise
        const savePayload = readPlayCanvasEditorSceneSavePayload(saveResponse) as { entities?: SceneEntityEvidence[] }
        expect(savePayload.entities).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'MMOOMM Ship', position: keyboardSavedPosition })])
        )

        const compatibilityConfig = await fetchPlayCanvasEditorCompatibilityConfig(page, original.metahubId)
        const persistedSceneId = String(compatibilityConfig.defaultSceneId)
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
        await expectPlayCanvasEditorFullscreenHost(page)
        await expectMmoommEditorEntitiesVisible(page, 'MMOOMM scene after keyboard save and reopen')
        const persistedScene = (await readPlayCanvasEditorCompatibilityScene(page, compatibilityConfig, persistedSceneId)) as {
            item?: { payload?: { entities?: SceneEntityEvidence[] } }
        }
        expect(persistedScene.item?.payload?.entities).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'MMOOMM Ship', position: keyboardSavedPosition })])
        )
        const reopenedScene = (await readSerializedPlayCanvasEditorScene(page)) as { entities?: SceneEntityEvidence[] }
        expect(reopenedScene.entities).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'MMOOMM Ship', position: keyboardSavedPosition })])
        )

        const exportedSnapshotPath = testInfo.outputPath('mmoomm-editor-roundtrip-export.json')
        const exportedSnapshot = await exportMetahubSnapshotThroughBrowser(page, original.metahubId, exportedSnapshotPath)
        expect(exportedSnapshot.snapshotHash).toEqual(expect.any(String))
        const reimported = await importSnapshotThroughUi(page, exportedSnapshotPath)
        await recordCreatedMetahub({
            id: reimported.metahubId,
            name: 'MMOOMM editor round-trip re-import',
            codename: 'UniversoMmoommReimport'
        })
        await recordCreatedPublication({ id: reimported.publicationId, metahubId: reimported.metahubId, schemaName: null })

        const reimportedProjectId = await findAuthoringProjectId(api, reimported.metahubId)
        await page.goto(
            `/metahub/${reimported.metahubId}/resources/packages/playcanvas-editor/editor/fullscreen?projectId=${encodeURIComponent(
                reimportedProjectId
            )}`
        )
        await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
        await expectPlayCanvasEditorFullscreenHost(page)
        await expectMmoommEditorEntitiesVisible(page, 'MMOOMM scene after snapshot re-import')
        const reimportedScene = (await readSerializedPlayCanvasEditorScene(page)) as { entities?: SceneEntityEvidence[] }
        expect(reimportedScene.entities).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'MMOOMM Ship', position: keyboardSavedPosition })])
        )
        await expectNoPageHorizontalOverflow(page, 'MMOOMM re-imported Editor scene')
        await expectNoTechnicalLeakage(editorFrame.locator('body'), {
            label: 'MMOOMM re-imported Editor scene',
            checkUuidSubstrings: true
        })

        await publishPlayCanvasProject(api, reimported.metahubId, reimportedProjectId)
        const publishedScene = await readPublishedScenePayload(api, reimported.metahubId, reimportedProjectId)
        expect(publishedScene.entities).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'MMOOMM Ship', position: keyboardSavedPosition })])
        )
        const linked = await createPublicationLinkedApplication(api, reimported.metahubId, reimported.publicationId, {
            name: { en: `MMOOMM Editor Roundtrip ${runManifest.runId}` },
            namePrimaryLocale: 'en',
            createApplicationSchema: false
        })
        const applicationId = linked?.application?.id ?? linked?.id
        if (typeof applicationId !== 'string') {
            throw new Error('Published MMOOMM round-trip application did not return an application id')
        }
        await recordCreatedApplication({ id: applicationId })
        await syncApplicationSchema(api, applicationId)
        await expect
            .poll(async () => (await getApplication(api as LoggedInApiContext, applicationId))?.schemaStatus ?? null, {
                timeout: 180_000,
                message: 'Published MMOOMM round-trip application schema must persist as synced'
            })
            .toBe('synced')

        await createMmoommFullWindowApplicationLayout(api, applicationId, {
            en: `MMOOMM Editor Roundtrip ${runManifest.runId}`,
            ru: `MMOOMM: повторная проверка редактора ${runManifest.runId}`
        })
        await expectMmoommFullWindowRuntimeReady(page, applicationId, {
            locale: 'en',
            theme: 'light',
            label: 'Published MMOOMM Editor round-trip PlayCanvas runtime'
        })

        mobileContext = await browser.newContext({
            baseURL: new URL(page.url()).origin,
            storageState: { cookies: [], origins: [] },
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true
        })
        expect(await mobileContext.storageState(), 'Touch login retry must start from signed-out browser storage').toEqual({
            cookies: [],
            origins: []
        })
        const mobilePage = await mobileContext.newPage()
        let loginSubmissionAttempts = 0
        const loginEndpointPathnames: string[] = []
        const rejectFirstLoginSubmission = async (route: import('@playwright/test').Route) => {
            const request = route.request()
            const requestUrl = new URL(request.url())
            if (request.method() !== 'POST') {
                await route.continue()
                return
            }

            loginEndpointPathnames.push(requestUrl.pathname)
            if (!requestUrl.pathname.endsWith('/auth/login')) {
                await route.continue()
                return
            }

            loginSubmissionAttempts += 1
            if (loginSubmissionAttempts === 1) {
                await route.fulfill({
                    status: 401,
                    contentType: 'application/json',
                    body: JSON.stringify({ error: 'Invalid login credentials' })
                })
                return
            }

            await route.continue()
        }
        await mobilePage.route('**/auth/login*', rejectFirstLoginSubmission)
        try {
            await mobilePage.goto('/auth', { waitUntil: 'domcontentloaded' })
            await expect(mobilePage, 'A fresh touch context must stay on the login route').toHaveURL(/\/auth(?:[/?#]|$)/)
            await expect(mobilePage.getByTestId(authSelectors.emailInput)).toBeVisible()
            await expect(mobilePage.getByTestId(authSelectors.passwordInput)).toBeVisible()
            await expect(mobilePage.getByTestId(authSelectors.submitButton)).toBeEnabled()
            await mobilePage.getByTestId(authSelectors.emailInput).fill(credentials.email)
            await mobilePage.getByTestId(authSelectors.passwordInput).fill(credentials.password)
            expect(await mobilePage.getByTestId(authSelectors.emailInput).inputValue()).toBeTruthy()
            expect(await mobilePage.getByTestId(authSelectors.passwordInput).inputValue()).toBeTruthy()

            const firstLoginResponse = mobilePage.waitForResponse(
                (response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/auth/login'),
                { timeout: 15_000 }
            )
            await mobilePage.getByTestId(authSelectors.submitButton).click()
            const failedLoginResponse = await firstLoginResponse
            expect(failedLoginResponse.status(), 'The first controlled login attempt must return HTTP 401').toBe(401)
            expect(loginSubmissionAttempts).toBe(1)
            const loginError = mobilePage.getByRole('alert').first()
            await expect(loginError, 'The first rejected password attempt must show a visible form error').toBeVisible()
            await expect(loginError).toHaveText(/\S/)
            await expect(mobilePage).toHaveURL(/\/auth(?:[/?#]|$)/)

            const retryLoginResponse = mobilePage.waitForResponse(
                (response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/auth/login'),
                { timeout: 30_000 }
            )
            const authenticatedProfileResponse = mobilePage.waitForResponse(
                (response) => response.request().method() === 'GET' && new URL(response.url()).pathname.endsWith('/auth/me'),
                { timeout: 30_000 }
            )
            await mobilePage.getByTestId(authSelectors.submitButton).click()
            const successfulLoginResponse = await retryLoginResponse
            expect(successfulLoginResponse.status(), 'The retry must reach the real Platformo login handler').toBe(200)
            expect(loginSubmissionAttempts).toBe(2)
            const authenticatedProfile = await authenticatedProfileResponse
            expect(authenticatedProfile.status(), 'The browser session must read its authenticated profile').toBe(200)
            expect((await authenticatedProfile.json()).email).toBe(credentials.email)
            await expect(mobilePage).toHaveURL((url) => !url.pathname.startsWith('/auth'), { timeout: 30_000 })
        } finally {
            await mobilePage.unroute('**/auth/login*', rejectFirstLoginSubmission)
        }
        expect(loginSubmissionAttempts, 'The visible login form must submit twice and recover after the first rejection').toBe(2)
        expect(loginEndpointPathnames).toEqual(['/api/v1/auth/login', '/api/v1/auth/login'])
        await applyBrowserPreferences(mobilePage, { language: 'en' })
        const mobileRuntime = await expectMmoommFullWindowRuntimeReady(mobilePage, applicationId, {
            locale: 'en',
            theme: 'light',
            label: 'Published MMOOMM touch PlayCanvas runtime'
        })
        const moveButton = mobileRuntime.gameUi.getByRole('button', { name: MMOOMM_MOVE_TO_TARGET_BUTTON_NAME })
        const updatesBeforeTap = Number((await mobileRuntime.canvas.getAttribute('data-authoritative-updates')) ?? 0)
        await ensureMmoommShipControlLease(mobilePage, mobileRuntime.gameUi, 'Published MMOOMM touch movement')
        await moveButton.tap()
        await expect(mobileRuntime.canvas).toHaveAttribute('data-last-intent-kind', 'move_to_object', { timeout: 15_000 })
        await expect
            .poll(async () => Number((await mobileRuntime.canvas.getAttribute('data-authoritative-updates')) ?? 0), {
                timeout: 30_000,
                message: 'Touch control must reach the authoritative MMOOMM runtime state'
            })
            .toBeGreaterThan(updatesBeforeTap)
        await expectMmoommRuntimeNoTechnicalLeakage(mobileRuntime.gameUi, 'Published MMOOMM touch PlayCanvas runtime')
        await expectNoPageHorizontalOverflow(mobilePage, 'Published MMOOMM touch runtime')

        await expectMmoommVersionMismatchLocale(browser, credentials, applicationId, 'en')
        await expectMmoommVersionMismatchLocale(browser, credentials, applicationId, 'ru')
    } finally {
        await mobileContext?.close()
        if (api) await disposeApiContext(api)
    }
})
