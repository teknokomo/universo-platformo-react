import type { Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { createApplicationLayout, getApplicationLayout, listApplicationLayouts, updateApplicationLayout } from './backend/api-session.mjs'
import { expectNoPageHorizontalOverflow } from './browser/runtimeUx'
import { apiGet } from './mmoomm-app-export/shared'
import { expectMmoommCanvasPainted, expectMmoommRuntimeNoTechnicalLeakage } from './mmoommRuntimeProof.canvas'

export type MmoommApplicationLayoutRecord = {
    id: string
    version: number
    isDefault: boolean
    scopeEntityId: string | null
}

export type MmoommPublishedGameplayManifest = {
    projectId: string
    sceneId: string | null
    checksum: string
    metadata?: {
        productId?: unknown
        mmoomm?: { scene?: { objects?: unknown[] } }
    }
    browserAdapter?: unknown
    browserUi?: unknown
    sourceWidgets?: Array<{ widgetId?: unknown; scopeEntityId?: unknown }>
}

type ApiContext = Parameters<typeof createApplicationLayout>[0]

const unwrapItem = <T>(value: { item?: T } | T): T =>
    value && typeof value === 'object' && 'item' in value && value.item ? value.item : (value as T)

/** Pins an application to its one published MMOOMM scene through the full-window PlayCanvas template. */
export const createMmoommFullWindowApplicationLayout = async (
    api: ApiContext,
    applicationId: string,
    name: { en: string; ru: string }
): Promise<{ layoutId: string; previousDefaultLayout: MmoommApplicationLayoutRecord; manifest: MmoommPublishedGameplayManifest }> => {
    const layoutsPayload = (await listApplicationLayouts(api, applicationId, { limit: 100, offset: 0 })) as {
        items?: MmoommApplicationLayoutRecord[]
    }
    const previousDefaultLayout = layoutsPayload.items?.find((layout) => layout.isDefault && layout.scopeEntityId === null)
    if (!previousDefaultLayout) throw new Error('The linked MMOOMM application did not expose a default global layout')

    const manifestsResponse = await apiGet(api, `/api/v1/applications/${applicationId}/runtime/playcanvas-manifests`)
    expect(manifestsResponse.status, 'The authenticated application must expose its published PlayCanvas manifests').toBe(200)
    const manifestPayload = (await manifestsResponse.json()) as { manifests?: MmoommPublishedGameplayManifest[] }
    const gameplayManifests = (manifestPayload.manifests ?? []).filter((candidate) => {
        const productMetadata = candidate.metadata?.mmoomm
        return (
            Boolean(candidate.browserAdapter && candidate.browserUi) &&
            candidate.metadata?.productId === 'universo-mmoomm' &&
            Array.isArray(productMetadata?.scene?.objects) &&
            productMetadata.scene.objects.length > 0
        )
    })
    if (gameplayManifests.length !== 1) {
        throw new Error(`Expected one published MMOOMM gameplay scene with trusted browser artifacts; found ${gameplayManifests.length}`)
    }
    const manifest = gameplayManifests[0]
    if (!manifest) throw new Error('The published MMOOMM scene did not expose its trusted browser adapter and UI descriptors')
    const sourceWidgets = manifest.sourceWidgets ?? []
    if (sourceWidgets.length !== 1 || typeof sourceWidgets[0]?.widgetId !== 'string') {
        throw new Error(`Expected one active MMOOMM widget source for the gameplay scene; found ${sourceWidgets.length}`)
    }

    const createdResponse = await createApplicationLayout(api, applicationId, {
        templateKey: 'playcanvas',
        scopeEntityId: null,
        name,
        isActive: true,
        isDefault: false,
        sortOrder: 100,
        config: {
            runtimeManifest: {
                source: 'publishedManifest',
                projectId: manifest.projectId,
                sceneId: manifest.sceneId,
                checksum: manifest.checksum,
                widgetId: sourceWidgets[0].widgetId,
                failClosed: true
            }
        }
    })
    const created = unwrapItem(createdResponse) as MmoommApplicationLayoutRecord
    if (typeof created?.id !== 'string' || typeof created.version !== 'number') {
        throw new Error('The PlayCanvas application layout was not created with a version')
    }
    await updateApplicationLayout(api, applicationId, created.id, { isDefault: true, expectedVersion: created.version })

    const persisted = unwrapItem(await getApplicationLayout(api, applicationId, created.id)) as MmoommApplicationLayoutRecord & {
        templateKey?: string
        config?: { runtimeManifest?: Record<string, unknown> }
    }
    expect(persisted.templateKey, 'The published application must use the full-window PlayCanvas template').toBe('playcanvas')
    expect(persisted.scopeEntityId ?? null).toBeNull()
    expect(persisted.isDefault, 'The full-window PlayCanvas layout must be the default application layout').toBe(true)
    expect(persisted.config?.runtimeManifest, 'The PlayCanvas layout must pin the published scene hash').toMatchObject({
        source: 'publishedManifest',
        projectId: manifest.projectId,
        sceneId: manifest.sceneId,
        checksum: manifest.checksum,
        widgetId: sourceWidgets[0].widgetId,
        failClosed: true
    })

    return { layoutId: created.id, previousDefaultLayout, manifest }
}

export const expectMmoommFullWindowRuntimeReady = async (
    page: Page,
    applicationId: string,
    options: { locale: 'en' | 'ru'; theme: 'light' | 'dark'; label: string }
): Promise<{ runtime: Locator; gameUi: Locator; canvas: Locator }> => {
    await page.goto(`/a/${applicationId}?locale=${options.locale}&themeVariant=${options.theme}`)
    const runtime = page.locator('[data-playcanvas-runtime]')
    const canvas = runtime.locator('canvas')
    const gameUi = page.locator('[data-product-ui="mmoomm"] .mmoomm-browser-ui')

    await expect(page.locator('html'), `${options.label} must use the requested document locale`).toHaveAttribute('lang', options.locale)
    await expect(runtime, `${options.label} must use the full-window PlayCanvas template`).toBeVisible({ timeout: 180_000 })
    await expect(page.locator('[class^="Mui"], [class*=" Mui"]'), `${options.label} must not render the retired MUI shell`).toHaveCount(0)
    await expect(page.getByTestId('playcanvas-canvas-widget'), `${options.label} must not render the old MUI canvas widget`).toHaveCount(0)
    await expect(canvas, `${options.label} must render one PlayCanvas scene`).toHaveCount(1)
    await expect(canvas).toBeVisible()
    await expectMmoommCanvasPainted(page, canvas)
    await expect(gameUi, `${options.label} must mount the trusted MMOOMM PCUI`).toBeVisible({ timeout: 180_000 })
    await expect(gameUi.locator('.mmoomm-browser-ui__status-message')).toContainText(
        options.locale === 'ru' ? 'Подключено' : 'Realtime connected',
        { timeout: 180_000 }
    )
    await expect(canvas).toHaveAttribute('data-local-ship-id-assigned', 'true', { timeout: 180_000 })
    await expectMmoommRuntimeNoTechnicalLeakage(gameUi, options.label)
    await expectNoPageHorizontalOverflow(page, options.label)
    return { runtime, gameUi, canvas }
}
