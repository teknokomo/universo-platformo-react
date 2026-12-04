import { createLocalizedContent, generateUuidV7 } from '@universo-react/utils'
import { expect, test } from '../../fixtures/test'
import {
    createSerializablePlayCanvasEditorEntity,
    expectPlayCanvasEditorIframeLoaded,
    fetchPlayCanvasEditorCompatibilityConfig,
    readPlayCanvasEditorCompatibilityScene,
    readSerializedPlayCanvasEditorScene,
    writePlayCanvasEditorCompatibilityScene,
    type PlayCanvasEditorCompatibilityConfig
} from '../../support/playcanvasEditorAuthoring'
import { createMetahub, createPlayCanvasProject, createLoggedInApiContext, disposeApiContext } from '../../support/backend/api-session.mjs'
import { recordCreatedMetahub } from '../../support/backend/run-manifest.mjs'
import { createLoggedInBrowserContext } from '../../support/browser/auth'
import { applyBrowserPreferences } from '../../support/browser/preferences'
import { expectNoPageHorizontalOverflow, expectNoTechnicalLeakage } from '../../support/browser/runtimeUx'
import type { Locator, Page, Request, Response, Route } from '@playwright/test'
import { calculateRelativeBrightness } from '../../support/browser/preferences'

type SceneSaveRequest = {
    requestId?: unknown
    expectedCurrentChecksum?: unknown
    payload?: { entities?: Array<{ id?: unknown; name?: unknown }> }
}

type PersistedSceneResponse = {
    item?: {
        scene?: { id?: unknown; projectId?: unknown; checksum?: unknown }
        payload?: { entities?: Array<{ id?: unknown; name?: unknown }> }
    }
}

const requireChecksum = (value: unknown): string => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) {
        throw new Error('PlayCanvas Editor scene save did not include a valid expected checksum')
    }
    return value
}

const expectSceneSavePrecondition = (actual: unknown, expected?: unknown): void => {
    if (expected !== undefined) {
        expect(actual).toBe(expected)
        return
    }
    if (actual !== null) requireChecksum(actual)
}

const openEditorSettingsDialog = async (page: Page) => {
    const editorRow = page.getByTestId('metahub-packages-tab').getByRole('row', { name: /PlayCanvas Editor/ })
    await editorRow.getByRole('button', { name: 'Actions for PlayCanvas Editor' }).click()
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await expect(page.getByRole('menu')).toHaveCount(0)
    const dialog = page.getByRole('dialog', { name: 'Package display settings' })
    await expect(dialog).toBeVisible()
    return dialog
}

const expectDialogFitsWithinViewport = async (page: Page, dialog: Locator, content: Locator, buttons: Locator[]) => {
    const viewport = page.viewportSize()
    const dialogBox = await dialog.boundingBox()
    expect(viewport, 'the browser must have a known viewport size').toBeTruthy()
    expect(dialogBox, 'the conflict dialog must have visible bounds').toBeTruthy()
    if (!viewport || !dialogBox) return

    expect(dialogBox.x).toBeGreaterThanOrEqual(0)
    expect(dialogBox.y).toBeGreaterThanOrEqual(0)
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(viewport.width + 1)
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(viewport.height + 1)

    for (const element of [content, ...buttons]) {
        await expect(element).toBeVisible()
        const elementBox = await element.boundingBox()
        expect(elementBox, 'visible dialog content must have bounds').toBeTruthy()
        if (!elementBox) continue
        expect(elementBox.x).toBeGreaterThanOrEqual(dialogBox.x - 1)
        expect(elementBox.y).toBeGreaterThanOrEqual(dialogBox.y - 1)
        expect(elementBox.x + elementBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 1)
        expect(elementBox.y + elementBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1)
    }
}

const readPersistedScene = async (
    page: Page,
    metahubId: string,
    config: PlayCanvasEditorCompatibilityConfig,
    sceneId: string
): Promise<PersistedSceneResponse> => {
    const activeConfig = await fetchPlayCanvasEditorCompatibilityConfig(page, metahubId)
    expect(activeConfig.projectId).toBe(config.projectId)
    const scene = (await readPlayCanvasEditorCompatibilityScene(page, activeConfig, sceneId)) as PersistedSceneResponse
    return scene
}

const readLiveShareDbSceneEntityNames = async (page: Page): Promise<string[]> =>
    page
        .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        .locator('body')
        .evaluate(() => {
            const entities = (
                window as unknown as {
                    editor?: {
                        api?: {
                            globals?: {
                                realtime?: {
                                    scenes?: { current?: { data?: { entities?: Record<string, { name?: unknown }> } } }
                                }
                            }
                        }
                    }
                }
            ).editor?.api?.globals?.realtime?.scenes?.current?.data?.entities
            if (!entities || typeof entities !== 'object') return []
            return Object.values(entities).flatMap((entity) => (typeof entity?.name === 'string' ? [entity.name] : []))
        })

const waitForEditorSceneSave = (page: Page, metahubId: string, projectId: string, sceneId: string): Promise<Response> =>
    page.waitForResponse(
        (response) => {
            const request = response.request()
            const pathname = new URL(response.url()).pathname
            return (
                request.method() === 'PUT' &&
                pathname === `/api/v1/metahub/${metahubId}/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`
            )
        },
        { timeout: 60_000 }
    )

type PausedSceneSave = {
    request: Request
    response: Promise<Response>
    release: () => void
    dispose: () => Promise<void>
}

const beginPausedSceneSave = async (
    page: Page,
    metahubId: string,
    projectId: string,
    sceneId: string,
    locale: 'en' | 'ru'
): Promise<PausedSceneSave> => {
    const targetPath = `/api/v1/metahub/${metahubId}/playcanvas/editor-compatible/projects/${projectId}/scenes/${sceneId}`
    const context = page.context()
    let resolveRequest: (request: Request) => void = () => undefined
    let releaseRoute: () => void = () => undefined
    let hasInterceptedRequest = false
    let hasReleasedRoute = false
    const requestPromise = new Promise<Request>((resolve) => {
        resolveRequest = resolve
    })
    const routeGate = new Promise<void>((resolve) => {
        releaseRoute = resolve
    })
    const routeMatcher = (url: URL) => url.pathname === targetPath
    const routeHandler = async (route: Route): Promise<void> => {
        if (route.request().method() !== 'PUT' || hasInterceptedRequest) {
            await route.continue()
            return
        }
        hasInterceptedRequest = true
        resolveRequest(route.request())
        await routeGate
        await route.continue()
    }
    await context.route(routeMatcher, routeHandler)
    const response = saveFromHost(page, metahubId, projectId, sceneId, locale)
    const request = await requestPromise
    const release = () => {
        if (hasReleasedRoute) return
        hasReleasedRoute = true
        releaseRoute()
    }
    const dispose = async () => {
        release()
        await context.unroute(routeMatcher, routeHandler)
    }
    return { request, response, release, dispose }
}

const saveFromHost = async (
    page: Page,
    metahubId: string,
    projectId: string,
    sceneId: string,
    locale: 'en' | 'ru',
    expectedStatus?: number
) => {
    const response = waitForEditorSceneSave(page, metahubId, projectId, sceneId)
    await page
        .getByTestId('playcanvas-editor-host-chrome')
        .getByRole('button', { name: locale === 'ru' ? 'Сохранить' : 'Save', exact: true })
        .click()
    const completedResponse = await response
    if (expectedStatus !== undefined) {
        const responseBody = await completedResponse.json().catch(() => null)
        const requestBody = completedResponse.request().postDataJSON() as SceneSaveRequest
        expect(
            completedResponse.status(),
            `the Editor save response status; requestId=${String(requestBody.requestId)}; expectedChecksum=${String(
                requestBody.expectedCurrentChecksum
            )}; response=${JSON.stringify(responseBody)}`
        ).toBe(expectedStatus)
    }
    return completedResponse
}

const readSaveRequest = (response: Response): SceneSaveRequest => response.request().postDataJSON() as SceneSaveRequest

const expectConflictResponse = async (response: Response, checksum: unknown, requestIds: string[]) => {
    expect(response.status(), 'the Editor save must receive a real backend conflict response').toBe(409)
    const responseBody = await response.json().catch(() => null)
    const request = readSaveRequest(response)
    expect(request.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    if (typeof request.requestId !== 'string') throw new Error('PlayCanvas scene conflict request did not include a UUIDv7 request id')
    expect(responseBody).toMatchObject({ ok: false, requestId: request.requestId, code: 'saveConflict', status: 409 })
    requestIds.push(request.requestId)
    expectSceneSavePrecondition(request.expectedCurrentChecksum, checksum)
    return { response, responseBody, request }
}

test('@flow @packages PlayCanvas Editor two-session stale checksum save conflict recovers in English and Russian', async ({
    browser,
    runManifest
}, testInfo) => {
    test.setTimeout(420_000)

    const metahubName = `E2E ${runManifest.runId} PlayCanvas stale save conflict`
    const metahubCodename = `${runManifest.runId}-playcanvas-stale-save-conflict`
    const projectName = `Conflict Scene ${runManifest.runId}`
    const conflictRequestIds: string[] = []
    const api = await createLoggedInApiContext({
        email: runManifest.testUser.email,
        password: runManifest.testUser.password
    })
    type BrowserSession = Awaited<ReturnType<typeof createLoggedInBrowserContext>>
    let sessionA: BrowserSession | null = null
    let sessionB: BrowserSession | null = null
    let cleanupFailed = false
    const pendingSaves: PausedSceneSave[] = []

    try {
        const metahub = await createMetahub(api, {
            name: { en: metahubName },
            namePrimaryLocale: 'en',
            codename: createLocalizedContent('en', metahubCodename)
        })
        if (typeof metahub?.id !== 'string') throw new Error('Metahub creation did not return an id for conflict coverage')
        await recordCreatedMetahub({ id: metahub.id, name: metahubName, codename: metahubCodename })
        await createPlayCanvasProject(api, metahub.id, {
            codename: createLocalizedContent('en', `${runManifest.runId}-stale-save-scene`),
            displayName: createLocalizedContent('en', projectName)
        })

        sessionA = await createLoggedInBrowserContext(browser, runManifest.testUser)
        sessionB = await createLoggedInBrowserContext(browser, runManifest.testUser)
        expect(sessionA.context).not.toBe(sessionB.context)
        await Promise.all([
            applyBrowserPreferences(sessionA.page, { language: 'en', isDarkMode: false }),
            applyBrowserPreferences(sessionB.page, { language: 'ru', isDarkMode: true })
        ])
        await Promise.all([
            sessionA.page.setViewportSize({ width: 1920, height: 1080 }),
            sessionB.page.setViewportSize({ width: 768, height: 1024 })
        ])
        await sessionB.page.setViewportSize({ width: 768, height: 1024 })

        await sessionA.page.goto(`/metahub/${metahub.id}/resources`)
        await expect(sessionA.page.getByTestId('metahub-packages-tab')).toBeVisible()
        await sessionA.page.getByRole('button', { name: 'Connect PlayCanvas Editor' }).click()
        const attachDialog = sessionA.page.getByRole('dialog', { name: 'Connect package' })
        await expect(attachDialog).toBeVisible()
        await attachDialog.getByRole('button', { name: 'Connect package' }).click()
        await expect(attachDialog).toHaveCount(0)
        const settingsDialog = await openEditorSettingsDialog(sessionA.page)
        await settingsDialog.getByLabel('Default project').click()
        await sessionA.page.getByRole('option', { name: projectName, exact: true }).click()
        await settingsDialog.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(settingsDialog).toHaveCount(0)

        const editorPath = `/metahub/${metahub.id}/resources/packages/playcanvas-editor/editor`
        await Promise.all([sessionA.page.goto(editorPath), sessionB.page.goto(editorPath)])
        await Promise.all([
            expect(sessionA.page.getByRole('heading', { name: 'PlayCanvas Editor' })).toBeVisible(),
            expect(sessionB.page.getByRole('heading', { name: 'PlayCanvas Editor' })).toBeVisible(),
            expectPlayCanvasEditorIframeLoaded(sessionA.page, 'en'),
            expectPlayCanvasEditorIframeLoaded(sessionB.page, 'ru')
        ])
        const [backgroundA, backgroundB] = await Promise.all([
            sessionA.page.evaluate(() => window.getComputedStyle(document.body).backgroundColor),
            sessionB.page.evaluate(() => window.getComputedStyle(document.body).backgroundColor)
        ])
        const brightnessA = calculateRelativeBrightness(backgroundA)
        const brightnessB = calculateRelativeBrightness(backgroundB)
        expect(brightnessA).not.toBeNull()
        expect(brightnessB).not.toBeNull()
        if (typeof brightnessA !== 'number' || typeof brightnessB !== 'number') {
            throw new Error('Unable to determine the rendered PlayCanvas Editor host theme')
        }
        expect(brightnessA, 'the English desktop session must render in light mode').toBeGreaterThan(180)
        expect(brightnessB, 'the Russian tablet session must render in dark mode').toBeLessThan(140)

        const configA = await fetchPlayCanvasEditorCompatibilityConfig(sessionA.page, metahub.id)
        const configB = await fetchPlayCanvasEditorCompatibilityConfig(sessionB.page, metahub.id)
        expect(configA.projectId).toBe(configB.projectId)
        expect(configA.defaultSceneId).toBe(configB.defaultSceneId)
        const projectId = String(configA.projectId)
        const sceneId = String(configA.defaultSceneId)
        if (!projectId || projectId === 'undefined' || !sceneId || sceneId === 'undefined') {
            throw new Error('PlayCanvas Editor returned an invalid project or scene identity')
        }

        const initialA = await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)
        const initialB = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
        const persistedInitialChecksum = typeof initialA.item?.scene?.checksum === 'string' ? initialA.item.scene.checksum : null
        expect(initialB.item?.scene?.checksum ?? null).toBe(persistedInitialChecksum)
        expect(String(initialA.item?.scene?.id)).toBe(sceneId)
        expect(String(initialA.item?.scene?.projectId)).toBe(projectId)
        const initialSceneA = await readSerializedPlayCanvasEditorScene(sessionA.page)
        const initialSceneB = await readSerializedPlayCanvasEditorScene(sessionB.page)
        expect(initialSceneA.entities).toEqual(initialSceneB.entities)

        const entityA = await createSerializablePlayCanvasEditorEntity(sessionA.page)
        await expect(sessionA.page.getByText('Unsaved changes')).toBeVisible()
        const sceneEditedInA = await readSerializedPlayCanvasEditorScene(sessionA.page)
        expect(sceneEditedInA.entities).toEqual(expect.arrayContaining([expect.objectContaining(entityA)]))
        await expect
            .poll(async () => {
                const scene = await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)
                return scene.item?.payload?.entities?.some((entity) => entity.id === entityA.id) ?? false
            })
            .toBe(true)
        const saveAResponse = await saveFromHost(sessionA.page, metahub.id, projectId, sceneId, 'en', 200)
        expect(saveAResponse.status()).toBe(200)
        await expect(sessionA.page.getByTestId('playcanvas-editor-host-chrome').getByText('Scene saved.')).toBeVisible()
        const persistedBeforeExternalWrite = await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)
        const checksumBeforeExternalWrite = requireChecksum(persistedBeforeExternalWrite.item?.scene?.checksum)
        expect(persistedBeforeExternalWrite.item?.payload?.entities).toEqual(expect.arrayContaining([expect.objectContaining(entityA)]))

        const sceneForExternalWrite = structuredClone(await readSerializedPlayCanvasEditorScene(sessionB.page))
        const externalRoot = sceneForExternalWrite.entities?.find((entity) => entity.id === 'root')
        expect(externalRoot?.name).toBe('Root')
        if (!externalRoot) throw new Error('The external scene update could not find the root entity')
        externalRoot.name = 'Root changed by another editor'
        const pendingSaveA = await beginPausedSceneSave(sessionA.page, metahub.id, projectId, sceneId, 'en')
        pendingSaves.push(pendingSaveA)
        const staleRequestA = pendingSaveA.request.postDataJSON() as SceneSaveRequest
        expectSceneSavePrecondition(staleRequestA.expectedCurrentChecksum, checksumBeforeExternalWrite)
        expect(staleRequestA.payload?.entities).toEqual(
            expect.arrayContaining([expect.objectContaining(entityA), expect.objectContaining({ id: 'root', name: 'Root' })])
        )
        const externalWrite = await writePlayCanvasEditorCompatibilityScene(
            sessionB.page,
            configA,
            sceneForExternalWrite as unknown as Record<string, unknown>,
            {
                sceneId,
                expectedCurrentChecksum: checksumBeforeExternalWrite,
                requestId: generateUuidV7()
            }
        )
        expect(externalWrite).toMatchObject({ ok: true })

        const afterA = await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)
        const checksumAfterA = requireChecksum(afterA.item?.scene?.checksum)
        expect(checksumBeforeExternalWrite).not.toBe(checksumAfterA)
        expect(afterA.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed by another editor' })
            ])
        )

        await Promise.all([
            expect
                .poll(async () => {
                    const scene = await readSerializedPlayCanvasEditorScene(sessionA.page)
                    return scene.entities?.some((entity) => entity.id === 'root' && entity.name === 'Root changed by another editor')
                })
                .toBe(true),
            expect
                .poll(async () => {
                    const scene = await readSerializedPlayCanvasEditorScene(sessionB.page)
                    return scene.entities?.some((entity) => entity.id === 'root' && entity.name === 'Root changed by another editor')
                })
                .toBe(true)
        ])
        await Promise.all([
            expect.poll(() => readLiveShareDbSceneEntityNames(sessionA.page)).toContain('Root changed by another editor'),
            expect.poll(() => readLiveShareDbSceneEntityNames(sessionB.page)).toContain('Root changed by another editor')
        ])
        pendingSaveA.release()
        const staleSaveResponseA = await pendingSaveA.response
        await pendingSaveA.dispose()
        pendingSaves.splice(pendingSaves.indexOf(pendingSaveA), 1)
        const conflictAEn = await expectConflictResponse(staleSaveResponseA, checksumBeforeExternalWrite, conflictRequestIds)

        const staleSceneA = await readSerializedPlayCanvasEditorScene(sessionA.page)
        expect(staleSceneA.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed by another editor' })
            ])
        )
        expect(conflictAEn.request.expectedCurrentChecksum).toBe(checksumBeforeExternalWrite)
        expect(conflictAEn.request.expectedCurrentChecksum).not.toBe(checksumAfterA)
        expect(conflictAEn.request.payload?.entities).toEqual(
            expect.arrayContaining([expect.objectContaining(entityA), expect.objectContaining({ id: 'root', name: 'Root' })])
        )
        const persistedAfterEnglishConflict = await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)
        expect(persistedAfterEnglishConflict.item?.scene?.checksum).toBe(checksumAfterA)
        expect(persistedAfterEnglishConflict.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed by another editor' })
            ])
        )

        const conflictDialogAEn = sessionA.page.getByRole('dialog', { name: 'Save conflict' })
        await expect(conflictDialogAEn).toBeVisible()
        await expect(
            sessionA.page
                .getByTestId('playcanvas-editor-save-conflict-alert')
                .getByText('The scene changed elsewhere. Reload the latest scene before saving again.', { exact: true })
        ).toBeVisible()
        const conflictBodyEn = conflictDialogAEn.getByText(
            'Another save changed this scene. Reload the latest stored scene, review it, and save again.',
            { exact: true }
        )
        await expect(conflictBodyEn).toBeVisible()
        await expectNoTechnicalLeakage(conflictDialogAEn, { label: 'PlayCanvas scene conflict dialog en', checkUuidSubstrings: true })
        await expectNoPageHorizontalOverflow(sessionA.page, 'PlayCanvas scene conflict dialog en')
        const keepEditingButtonEn = conflictDialogAEn.getByRole('button', { name: 'Keep editing', exact: true })
        const reloadLatestButtonEn = conflictDialogAEn.getByRole('button', { name: 'Reload latest', exact: true })
        await expectDialogFitsWithinViewport(sessionA.page, conflictDialogAEn, conflictBodyEn, [keepEditingButtonEn, reloadLatestButtonEn])
        await testInfo.attach('playcanvas-save-conflict-en-desktop-light.png', {
            body: await conflictDialogAEn.screenshot(),
            contentType: 'image/png'
        })
        expect(
            await conflictDialogAEn.evaluate((dialog) => dialog.contains(document.activeElement)),
            'the English conflict dialog must receive keyboard focus'
        ).toBe(true)
        await sessionA.page.keyboard.press('Tab')
        if (await reloadLatestButtonEn.evaluate((button) => document.activeElement === button)) {
            await sessionA.page.keyboard.press('Shift+Tab')
        }
        await expect(keepEditingButtonEn).toBeFocused()
        await sessionA.page.keyboard.press('Enter')
        await expect(conflictDialogAEn).toHaveCount(0)
        expect((await readSerializedPlayCanvasEditorScene(sessionA.page)).entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed by another editor' })
            ])
        )
        const saveAfterKeepEditingA = await saveFromHost(sessionA.page, metahub.id, projectId, sceneId, 'en', 200)
        expect(readSaveRequest(saveAfterKeepEditingA).expectedCurrentChecksum).toBe(checksumAfterA)
        await expect(sessionA.page.getByTestId('playcanvas-editor-host-chrome').getByText('Scene saved.')).toBeVisible()
        const checksumBeforeSecondExternalWrite = requireChecksum(
            (await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)).item?.scene?.checksum
        )

        const sceneForSecondExternalWrite = structuredClone(await readSerializedPlayCanvasEditorScene(sessionA.page))
        const secondExternalRoot = sceneForSecondExternalWrite.entities?.find((entity) => entity.id === 'root')
        expect(secondExternalRoot?.name).toBe('Root changed by another editor')
        if (!secondExternalRoot) throw new Error('The second external scene update could not find the root entity')
        secondExternalRoot.name = 'Root changed again by another editor'
        const pendingSaveB = await beginPausedSceneSave(sessionB.page, metahub.id, projectId, sceneId, 'ru')
        pendingSaves.push(pendingSaveB)
        const staleRequestB = pendingSaveB.request.postDataJSON() as SceneSaveRequest
        expectSceneSavePrecondition(staleRequestB.expectedCurrentChecksum, checksumBeforeSecondExternalWrite)
        expect(staleRequestB.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed by another editor' })
            ])
        )
        const secondExternalWrite = await writePlayCanvasEditorCompatibilityScene(
            sessionA.page,
            configA,
            sceneForSecondExternalWrite as unknown as Record<string, unknown>,
            {
                sceneId,
                expectedCurrentChecksum: checksumBeforeSecondExternalWrite,
                requestId: generateUuidV7()
            }
        )
        expect(secondExternalWrite).toMatchObject({ ok: true })
        const afterSecondExternalWrite = await readPersistedScene(sessionA.page, metahub.id, configA, sceneId)
        const checksumAfterSecondExternalWrite = requireChecksum(afterSecondExternalWrite.item?.scene?.checksum)
        expect(checksumAfterSecondExternalWrite).not.toBe(checksumBeforeSecondExternalWrite)
        expect(afterSecondExternalWrite.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )
        await Promise.all([
            expect
                .poll(async () => {
                    const scene = await readSerializedPlayCanvasEditorScene(sessionA.page)
                    return scene.entities?.some((entity) => entity.id === 'root' && entity.name === 'Root changed again by another editor')
                })
                .toBe(true),
            expect
                .poll(async () => {
                    const scene = await readSerializedPlayCanvasEditorScene(sessionB.page)
                    return scene.entities?.some((entity) => entity.id === 'root' && entity.name === 'Root changed again by another editor')
                })
                .toBe(true)
        ])
        await Promise.all([
            expect.poll(() => readLiveShareDbSceneEntityNames(sessionA.page)).toContain('Root changed again by another editor'),
            expect.poll(() => readLiveShareDbSceneEntityNames(sessionB.page)).toContain('Root changed again by another editor')
        ])
        pendingSaveB.release()
        const staleSaveResponseB = await pendingSaveB.response
        await pendingSaveB.dispose()
        pendingSaves.splice(pendingSaves.indexOf(pendingSaveB), 1)
        const conflictBRu = await expectConflictResponse(staleSaveResponseB, checksumBeforeSecondExternalWrite, conflictRequestIds)
        expect(conflictBRu.request.expectedCurrentChecksum).not.toBe(checksumAfterSecondExternalWrite)

        await expect
            .poll(async () => {
                const scene = await readSerializedPlayCanvasEditorScene(sessionB.page)
                return scene.entities?.some((entity) => entity.id === entityA.id) ?? false
            })
            .toBe(true)
        const staleSceneB = await readSerializedPlayCanvasEditorScene(sessionB.page)
        expect(staleSceneB.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )

        expect(conflictBRu.request.expectedCurrentChecksum).toBe(checksumBeforeSecondExternalWrite)
        expect(conflictBRu.request.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed by another editor' })
            ])
        )
        const afterFirstConflict = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
        expect(afterFirstConflict.item?.scene?.checksum).toBe(checksumAfterSecondExternalWrite)
        expect(afterFirstConflict.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )
        expect((await readSerializedPlayCanvasEditorScene(sessionB.page)).entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )

        const conflictDialogBRu = sessionB.page.getByRole('dialog', { name: 'Конфликт сохранения' })
        await expect(conflictDialogBRu).toBeVisible()
        await expect(
            sessionB.page
                .getByTestId('playcanvas-editor-save-conflict-alert')
                .getByText('Сцена была изменена в другом месте. Загрузите последнюю версию перед повторным сохранением.')
        ).toBeVisible()
        const conflictBodyRu = conflictDialogBRu.getByText(
            'Другое сохранение изменило эту сцену. Загрузите последнюю сохранённую версию, проверьте её и сохраните снова.',
            { exact: true }
        )
        await expect(conflictBodyRu).toBeVisible()
        await expectNoTechnicalLeakage(conflictDialogBRu, { label: 'PlayCanvas scene conflict dialog ru', checkUuidSubstrings: true })
        await expectNoPageHorizontalOverflow(sessionB.page, 'PlayCanvas scene conflict dialog ru')
        const continueEditingButton = conflictDialogBRu.getByRole('button', { name: 'Продолжить редактирование', exact: true })
        const reloadLatestButtonRu = conflictDialogBRu.getByRole('button', { name: 'Загрузить последнюю', exact: true })
        await expectDialogFitsWithinViewport(sessionB.page, conflictDialogBRu, conflictBodyRu, [
            continueEditingButton,
            reloadLatestButtonRu
        ])
        await testInfo.attach('playcanvas-save-conflict-ru-tablet-dark.png', {
            body: await conflictDialogBRu.screenshot(),
            contentType: 'image/png'
        })
        expect(
            await conflictDialogBRu.evaluate((dialog) => dialog.contains(document.activeElement)),
            'the conflict dialog must receive keyboard focus'
        ).toBe(true)
        const reloadNavigationB = sessionB.page.waitForEvent('framenavigated', (frame) => frame === sessionB?.page.mainFrame())
        await sessionB.page.keyboard.press('Tab')
        if (await continueEditingButton.evaluate((button) => document.activeElement === button)) {
            await sessionB.page.keyboard.press('Tab')
        }
        await expect(reloadLatestButtonRu).toBeFocused()
        await sessionB.page.keyboard.press('Enter')
        await reloadNavigationB
        await expectPlayCanvasEditorIframeLoaded(sessionB.page, 'ru')
        const sceneReloadedByB = await readSerializedPlayCanvasEditorScene(sessionB.page)
        expect(sceneReloadedByB.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )
        expect(await readLiveShareDbSceneEntityNames(sessionB.page)).toContain('Root changed again by another editor')
        const afterReloadB = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
        const checksumAfterReloadB = requireChecksum(afterReloadB.item?.scene?.checksum)
        expect(checksumAfterReloadB).toBe(checksumAfterSecondExternalWrite)

        const entityB = await createSerializablePlayCanvasEditorEntity(sessionB.page)
        await expect(sessionB.page.getByText('Несохранённые изменения')).toBeVisible()
        expect(await readLiveShareDbSceneEntityNames(sessionB.page)).toContain('Root changed again by another editor')
        const persistedImmediatelyBeforeSaveB = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
        const checksumImmediatelyBeforeSaveB = requireChecksum(persistedImmediatelyBeforeSaveB.item?.scene?.checksum)
        expect(persistedImmediatelyBeforeSaveB.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining(entityB),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )
        const editorChecksumBeforeSaveB = await sessionB.page
            .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
            .locator('body')
            .evaluate(() => {
                const bridge = (window as unknown as { __UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__?: { currentSceneChecksum?: unknown } })
                    .__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__
                return bridge?.currentSceneChecksum ?? null
            })
        const saveBResponse = await saveFromHost(sessionB.page, metahub.id, projectId, sceneId, 'ru')
        const saveBRequest = readSaveRequest(saveBResponse)
        const saveBResponseBody = await saveBResponse.json().catch(() => null)
        const describeScenePayload = (value: unknown) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return { type: typeof value }
            const payload = value as Record<string, unknown>
            const entities = Array.isArray(payload.entities) ? payload.entities : []
            const settings = payload.settings && typeof payload.settings === 'object' ? payload.settings : null
            const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : null
            return {
                keys: Object.keys(payload).sort(),
                entityNames: entities.map((entity) => (entity && typeof entity === 'object' ? (entity as { name?: unknown }).name : null)),
                settingsKeys: settings ? Object.keys(settings).sort() : [],
                metadataKeys: metadata ? Object.keys(metadata).sort() : [],
                assetsCount: Array.isArray(payload.assets) ? payload.assets.length : null
            }
        }
        expect(
            saveBResponse.status(),
            `session B save after reload; serverChecksum=${checksumImmediatelyBeforeSaveB}; editorChecksum=${String(
                editorChecksumBeforeSaveB
            )}; requestChecksum=${String(saveBRequest.expectedCurrentChecksum)}; requestPayload=${JSON.stringify(
                describeScenePayload(saveBRequest.payload)
            )}; serverPayload=${JSON.stringify(
                describeScenePayload(persistedImmediatelyBeforeSaveB.item?.payload)
            )}; response=${JSON.stringify(saveBResponseBody)}`
        ).toBe(200)
        expect(requireChecksum(saveBRequest.expectedCurrentChecksum)).toBe(checksumImmediatelyBeforeSaveB)
        await expect(sessionB.page.getByTestId('playcanvas-editor-host-chrome').getByText('Сцена сохранена.')).toBeVisible()
        await expect
            .poll(async () => {
                const scene = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
                return scene.item?.payload?.entities?.some((entity) => entity.id === entityB.id) ?? false
            })
            .toBe(true)
        const afterB = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
        const checksumAfterB = requireChecksum(afterB.item?.scene?.checksum)
        expect(checksumAfterB).not.toBe(checksumAfterSecondExternalWrite)
        expect(afterB.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining(entityB),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )

        const finalScene = await readPersistedScene(sessionB.page, metahub.id, configB, sceneId)
        expect(finalScene.item?.scene?.checksum).toBe(checksumAfterB)
        expect(finalScene.item?.payload?.entities).toEqual(
            expect.arrayContaining([
                expect.objectContaining(entityA),
                expect.objectContaining(entityB),
                expect.objectContaining({ id: 'root', name: 'Root changed again by another editor' })
            ])
        )
        await expectNoPageHorizontalOverflow(sessionB.page, 'Reloaded latest PlayCanvas Editor scene ru')
        expect(new Set(conflictRequestIds).size).toBe(2)
        testInfo.annotations.push({ type: 'playcanvas-editor-stale-save-conflicts', description: '2 real backend 409 responses' })
    } finally {
        const cleanupTasks = [
            ...pendingSaves.map((pendingSave) => pendingSave.dispose()),
            ...(sessionA ? [sessionA.context.close()] : []),
            ...(sessionB ? [sessionB.context.close()] : []),
            disposeApiContext(api)
        ]
        const cleanupResults = await Promise.allSettled(cleanupTasks)
        cleanupFailed = cleanupResults.some((result) => result.status === 'rejected')
        if (cleanupFailed)
            testInfo.annotations.push({ type: 'cleanup', description: 'One or more PlayCanvas test resources failed to close' })
    }
    if (cleanupFailed) throw new Error('One or more PlayCanvas conflict test resources failed to close')
})
