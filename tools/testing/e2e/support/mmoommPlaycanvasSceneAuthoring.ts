import { readFile } from 'node:fs/promises'
import type { Page, TestInfo } from '@playwright/test'
import { validateSnapshotEnvelope } from '@universo-react/utils'
import { expect } from '../fixtures/test'
import { expectNoPageHorizontalOverflow } from './browser/runtimeUx'
import { expectMmoommScriptAssetsVisibleInEditor } from './mmoommScriptAssetsProof'
import {
    expectPlayCanvasEditorCanvasPainted,
    expectPlayCanvasEditorFullscreenHost,
    expectPlayCanvasEditorIframeLoaded,
    readSerializedPlayCanvasEditorScene,
    saveSerializedPlayCanvasEditorSceneThroughCompatibilityRest
} from './playcanvasEditorAuthoring'
import {
    MMOOMM_EDITOR_ENTITY_NAMES,
    readMeshPixelsFromCanvasScreenshot,
    readMmoommEditorProjectionEvidence,
    type MmoommEditorMeshPixelEvidence
} from './mmoommPlaycanvasEditorEvidence'

type MmoommEditorRenderableEvidence = {
    exists: boolean
    enabled: boolean
    renderEnabled: boolean
    renderType: string | null
    meshInstances: number
    hasMeshInstances: boolean
    position: { x: number; y: number; z: number } | null
    diffuse: { r: number; g: number; b: number } | null
}

const MMOOMM_EDITOR_LIGHT_NAME = 'MMOOMM Key Light'

const expectMmoommEditorEntityInspectable = async (page: Page, entityName: string, label: string) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    const hierarchy = editorFrame.locator('#layout-hierarchy .entities-treeview')
    const entityRow = hierarchy
        .locator('.pcui-treeview-item', { has: editorFrame.locator('.pcui-treeview-item-text', { hasText: entityName }) })
        .last()
    const entityRowContents = entityRow.locator('> .pcui-treeview-item-contents')
    const attributesPanel = editorFrame.locator('#layout-attributes')

    await expect(entityRowContents, `${label} hierarchy row must be visible`).toBeVisible()
    await expect
        .poll(
            () =>
                editorFrame.locator('body').evaluate((_, expectedName) => {
                    const editor = (
                        window as unknown as {
                            editor?: {
                                call?: (method: string, ...args: unknown[]) => unknown
                            }
                        }
                    ).editor
                    const toObserverArray = (value: unknown): Array<{ get?: (path: string) => unknown }> => {
                        if (Array.isArray(value)) return value as Array<{ get?: (path: string) => unknown }>
                        const list = value as { array?: () => unknown[] } | null | undefined
                        if (typeof list?.array !== 'function') return []
                        const items = list.array()
                        return Array.isArray(items) ? (items as Array<{ get?: (path: string) => unknown }>) : []
                    }
                    const observers = [
                        ...toObserverArray(editor?.call?.('entities:list')),
                        ...toObserverArray(editor?.call?.('entities:raw'))
                    ]
                    const observer = observers.find((candidate) => candidate?.get?.('name') === expectedName)
                    const app = editor?.call?.('viewport:app') as
                        | {
                              root?: {
                                  findByName?: (name: string) => {
                                      render?: { type?: string; meshInstances?: unknown[] }
                                  } | null
                              }
                          }
                        | null
                        | undefined
                    const entity = app?.root?.findByName?.(String(expectedName))
                    return {
                        hasObserverRender: observer?.get?.('components.render.type') === 'box',
                        hasEngineRender:
                            entity?.render?.type === 'box' &&
                            Array.isArray(entity.render.meshInstances) &&
                            entity.render.meshInstances.length > 0
                    }
                }, entityName),
            { timeout: 20_000 }
        )
        .toEqual({ hasObserverRender: true, hasEngineRender: true })
    await entityRowContents.click()
    await expect(attributesPanel, `${label} attributes panel must be visible`).toBeVisible()
    await expect
        .poll(
            () =>
                attributesPanel.evaluate((panel, expectedName) => {
                    const inputValues = Array.from(panel.querySelectorAll('input')).map((input) => input.value)
                    const text = panel.textContent ?? ''
                    const hasBoxInput = inputValues.some((value) => /\bbox\b/i.test(value))
                    const editor = (
                        window as unknown as {
                            editor?: { call?: (method: string, ...args: unknown[]) => unknown }
                        }
                    ).editor
                    const toObserverArray = (value: unknown): Array<{ get?: (path: string) => unknown }> => {
                        if (Array.isArray(value)) return value as Array<{ get?: (path: string) => unknown }>
                        const list = value as { array?: () => unknown[] } | null | undefined
                        if (typeof list?.array !== 'function') return []
                        const items = list.array()
                        return Array.isArray(items) ? (items as Array<{ get?: (path: string) => unknown }>) : []
                    }
                    const observer = [
                        ...toObserverArray(editor?.call?.('entities:list')),
                        ...toObserverArray(editor?.call?.('entities:raw'))
                    ].find((candidate) => candidate?.get?.('name') === expectedName)
                    const hasObserverRender = observer?.get?.('components.render.type') === 'box'
                    return {
                        hasEntityName: inputValues.includes(String(expectedName)),
                        hasRender: /\bRender\b/i.test(text) || hasBoxInput || hasObserverRender,
                        hasBox: /\bBox\b/i.test(text) || hasBoxInput || hasObserverRender
                    }
                }, entityName),
            { timeout: 20_000 }
        )
        .toEqual({
            hasEntityName: true,
            hasRender: true,
            hasBox: true
        })
}

const readMmoommEditorRenderableEvidence = async (page: Page) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    return editorFrame.locator('body').evaluate((_, entityNames) => {
        const editor = (
            window as unknown as {
                editor?: { call?: (method: string, ...args: unknown[]) => unknown }
            }
        ).editor
        const app = editor?.call?.('viewport:app') as
            | {
                  root?: {
                      findByName?: (name: string) => {
                          enabled?: boolean
                          getPosition?: () => { x?: number; y?: number; z?: number }
                          render?: { enabled?: boolean; meshInstances?: unknown[]; type?: string }
                      } | null
                  }
              }
            | null
            | undefined
        const readRenderable = (name: string): MmoommEditorRenderableEvidence => {
            const entity = app?.root?.findByName?.(name)
            const meshInstances = Array.isArray(entity?.render?.meshInstances) ? entity.render.meshInstances.length : 0
            const firstMaterial = Array.isArray(entity?.render?.meshInstances)
                ? (entity.render.meshInstances[0] as { material?: { diffuse?: { r?: number; g?: number; b?: number } } } | undefined)
                      ?.material
                : undefined
            const diffuse = firstMaterial?.diffuse
            const position = entity?.getPosition?.()
            return {
                exists: Boolean(entity),
                enabled: entity?.enabled !== false,
                renderEnabled: entity?.render?.enabled !== false,
                renderType: entity?.render?.type ?? null,
                meshInstances,
                hasMeshInstances: meshInstances > 0,
                position:
                    position && [position.x, position.y, position.z].every(Number.isFinite)
                        ? { x: Number(position.x), y: Number(position.y), z: Number(position.z) }
                        : null,
                diffuse:
                    diffuse && [diffuse.r, diffuse.g, diffuse.b].every(Number.isFinite)
                        ? { r: Number(diffuse.r), g: Number(diffuse.g), b: Number(diffuse.b) }
                        : null
            }
        }
        editor?.call?.('viewport:render')
        return Object.fromEntries(entityNames.map((name) => [name, readRenderable(name)]))
    }, MMOOMM_EDITOR_ENTITY_NAMES)
}

const readMmoommEditorLightingEvidence = async (page: Page) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    return editorFrame.locator('body').evaluate((_, lightName) => {
        const editor = (
            window as unknown as {
                editor?: { call?: (method: string, ...args: unknown[]) => unknown }
            }
        ).editor
        const app = editor?.call?.('viewport:app') as
            | {
                  root?: {
                      findByName?: (name: string) => {
                          enabled?: boolean
                          light?: { enabled?: boolean; type?: string; intensity?: number; color?: { r?: number; g?: number; b?: number } }
                      } | null
                  }
              }
            | null
            | undefined
        const light = app?.root?.findByName?.(String(lightName))
        return {
            exists: Boolean(light),
            enabled: light?.enabled !== false,
            lightEnabled: light?.light?.enabled !== false,
            type: light?.light?.type ?? null,
            intensity: Number(light?.light?.intensity ?? 0),
            color:
                light?.light?.color &&
                [light.light.color.r, light.light.color.g, light.light.color.b].every((value) => Number.isFinite(value))
                    ? {
                          r: Number(light.light.color.r),
                          g: Number(light.light.color.g),
                          b: Number(light.light.color.b)
                      }
                    : null
        }
    }, MMOOMM_EDITOR_LIGHT_NAME)
}

const expectMmoommEditorInitialViewportVisible = async (page: Page, label: string) => {
    await expect
        .poll(
            async () => {
                const projections = await readMmoommEditorProjectionEvidence(page)
                return MMOOMM_EDITOR_ENTITY_NAMES.filter((name) => {
                    const bounds = projections[name].bounds
                    return bounds !== undefined && bounds.maxX > bounds.minX + 4 && bounds.maxY > bounds.minY + 4
                }).length
            },
            { timeout: 20_000 }
        )
        .toBeGreaterThan(0)

    const projections = await readMmoommEditorProjectionEvidence(page)
    const canvasHost = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]').locator('#canvas-3d')
    const screenshot = await canvasHost.screenshot()
    const visiblePixelEvidence: MmoommEditorMeshPixelEvidence[] = []
    for (const entityName of MMOOMM_EDITOR_ENTITY_NAMES) {
        const projection = projections[entityName]
        expect(projection.width, `${label} ${entityName} viewport width must be positive`).toBeGreaterThan(0)
        expect(projection.height, `${label} ${entityName} viewport height must be positive`).toBeGreaterThan(0)
        expect(Number.isFinite(projection.x), `${label} ${entityName} initial x projection must be finite`).toBe(true)
        expect(Number.isFinite(projection.y), `${label} ${entityName} initial y projection must be finite`).toBe(true)
        expect(Number.isFinite(projection.z), `${label} ${entityName} initial z projection must be finite`).toBe(true)
        if (!projection.bounds) continue
        const pixelEvidence = readMeshPixelsFromCanvasScreenshot(screenshot, projection, `${label} ${entityName}`)
        expect(pixelEvidence.sampleCount, `${label} ${entityName} mesh bounds must contain sampled pixels`).toBeGreaterThan(8)
        if (pixelEvidence.lightPixelCount > Math.max(3, Math.floor(pixelEvidence.sampleCount * 0.08)) && pixelEvidence.colorBuckets > 1) {
            visiblePixelEvidence.push(pixelEvidence)
        }
    }
    expect(visiblePixelEvidence.length, `${label} must paint at least one MMOOMM mesh before camera focus`).toBeGreaterThan(0)
    return { projections, screenshot }
}

const expectMmoommEditorObjectFramed = async (page: Page, entityName: string, label: string) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    await editorFrame.locator('body').evaluate((_, expectedName) => {
        const editor = (
            window as unknown as {
                editor?: { call?: (method: string, ...args: unknown[]) => unknown }
            }
        ).editor
        const app = editor?.call?.('viewport:app') as
            | {
                  root?: {
                      findByName?: (name: string) => {
                          getPosition?: () => unknown
                          getLocalScale?: () => { x?: number; y?: number; z?: number }
                      } | null
                  }
              }
            | null
            | undefined
        const entity = app?.root?.findByName?.(String(expectedName))
        const position = entity?.getPosition?.()
        const scale = entity?.getLocalScale?.()
        const largestScale = Math.max(Number(scale?.x ?? 1), Number(scale?.y ?? 1), Number(scale?.z ?? 1))
        if (!position) {
            throw new Error(`PlayCanvas Editor viewport entity ${String(expectedName)} is not available for framing`)
        }
        editor?.call?.('camera:focus', position, Math.max(8, largestScale * 2.5))
        editor?.call?.('viewport:render')
    }, entityName)

    await expect
        .poll(
            () =>
                editorFrame.locator('body').evaluate((_, expectedName) => {
                    const editor = (
                        window as unknown as {
                            editor?: { call?: (method: string, ...args: unknown[]) => unknown }
                        }
                    ).editor
                    const app = editor?.call?.('viewport:app') as
                        | {
                              graphicsDevice?: { width?: number; height?: number }
                              root?: {
                                  findByName?: (name: string) => {
                                      getPosition?: () => unknown
                                  } | null
                              }
                          }
                        | null
                        | undefined
                    const cameraEntity = editor?.call?.('camera:current') as
                        | { camera?: { worldToScreen?: (position: unknown) => { x?: number; y?: number; z?: number } } }
                        | null
                        | undefined
                    const entity = app?.root?.findByName?.(String(expectedName))
                    const position = entity?.getPosition?.()
                    const projected = position ? cameraEntity?.camera?.worldToScreen?.(position) : null
                    return {
                        width: Number(app?.graphicsDevice?.width ?? 0),
                        height: Number(app?.graphicsDevice?.height ?? 0),
                        x: Number(projected?.x ?? Number.NaN),
                        y: Number(projected?.y ?? Number.NaN),
                        z: Number(projected?.z ?? Number.NaN),
                        framed:
                            Number(app?.graphicsDevice?.width ?? 0) > 0 &&
                            Number(app?.graphicsDevice?.height ?? 0) > 0 &&
                            Number.isFinite(projected?.x) &&
                            Number.isFinite(projected?.y) &&
                            Number.isFinite(projected?.z) &&
                            Number(projected?.x) > Number(app?.graphicsDevice?.width ?? 0) * 0.2 &&
                            Number(projected?.x) < Number(app?.graphicsDevice?.width ?? 0) * 0.8 &&
                            Number(projected?.y) > Number(app?.graphicsDevice?.height ?? 0) * 0.2 &&
                            Number(projected?.y) < Number(app?.graphicsDevice?.height ?? 0) * 0.8
                    }
                }, entityName),
            { timeout: 10_000 }
        )
        .toEqual(expect.objectContaining({ framed: true }))

    const projection = await editorFrame.locator('body').evaluate((_, expectedName) => {
        const editor = (
            window as unknown as {
                editor?: { call?: (method: string, ...args: unknown[]) => unknown }
            }
        ).editor
        const app = editor?.call?.('viewport:app') as {
            graphicsDevice?: { width?: number; height?: number }
            root?: { findByName?: (name: string) => { getPosition?: () => unknown } | null }
        }
        const cameraEntity = editor?.call?.('camera:current') as {
            camera?: { worldToScreen?: (position: unknown) => { x?: number; y?: number; z?: number } }
        }
        const entity = app?.root?.findByName?.(String(expectedName))
        const projected = entity?.getPosition ? cameraEntity?.camera?.worldToScreen?.(entity.getPosition()) : null
        return {
            width: Number(app?.graphicsDevice?.width ?? 0),
            height: Number(app?.graphicsDevice?.height ?? 0),
            x: Number(projected?.x ?? Number.NaN),
            y: Number(projected?.y ?? Number.NaN),
            z: Number(projected?.z ?? Number.NaN)
        }
    }, entityName)
    expect(projection.width, `${label} viewport width must be positive`).toBeGreaterThan(0)
    expect(projection.height, `${label} viewport height must be positive`).toBeGreaterThan(0)
    expect(Number.isFinite(projection.x), `${label} x projection must be finite`).toBe(true)
    expect(Number.isFinite(projection.y), `${label} y projection must be finite`).toBe(true)
    expect(Number.isFinite(projection.z), `${label} z projection must be finite`).toBe(true)
    expect(projection.x, `${label} must be framed horizontally`).toBeGreaterThan(projection.width * 0.2)
    expect(projection.x, `${label} must be framed horizontally`).toBeLessThan(projection.width * 0.8)
    expect(projection.y, `${label} must be framed vertically`).toBeGreaterThan(projection.height * 0.2)
    expect(projection.y, `${label} must be framed vertically`).toBeLessThan(projection.height * 0.8)
    return projection
}

export const expectMmoommEditorEntitiesVisible = async (
    page: Page,
    label: string,
    options: { preFocusScreenshotAttachmentName?: string; testInfo?: TestInfo } = {}
) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    const hierarchy = editorFrame.locator('#layout-hierarchy')

    await expect(hierarchy, `${label} hierarchy must be visible`).toBeVisible()
    await expect(hierarchy, `${label} hierarchy must list the authored ship`).toContainText('MMOOMM Ship')
    await expect(hierarchy, `${label} hierarchy must list the authored station`).toContainText('MMOOMM Station')
    await expect(hierarchy, `${label} hierarchy must list the authored key light`).toContainText(MMOOMM_EDITOR_LIGHT_NAME)
    await expectPlayCanvasEditorCanvasPainted(page, `${label} viewport`)
    for (const entityName of MMOOMM_EDITOR_ENTITY_NAMES) {
        await expectMmoommEditorEntityInspectable(page, entityName, `${label} ${entityName}`)
    }
    await expect
        .poll(() => readMmoommEditorRenderableEvidence(page), { timeout: 20_000 })
        .toEqual({
            'MMOOMM Ship': expect.objectContaining({
                exists: true,
                enabled: true,
                renderEnabled: true,
                renderType: 'box',
                hasMeshInstances: true
            }),
            'MMOOMM Station': expect.objectContaining({
                exists: true,
                enabled: true,
                renderEnabled: true,
                renderType: 'box',
                hasMeshInstances: true
            })
        })
    await expect
        .poll(() => readMmoommEditorLightingEvidence(page), { timeout: 20_000 })
        .toEqual(
            expect.objectContaining({
                exists: true,
                enabled: true,
                lightEnabled: true,
                type: 'directional',
                intensity: expect.any(Number),
                color: expect.objectContaining({ r: 1, g: 1, b: 1 })
            })
        )
    const lightingEvidence = await readMmoommEditorLightingEvidence(page)
    expect(lightingEvidence.intensity ?? 0, `${label} key light intensity must keep authored objects readable`).toBeGreaterThan(0)
    const renderEvidence = await readMmoommEditorRenderableEvidence(page)
    expect(
        renderEvidence['MMOOMM Ship'].meshInstances,
        `${label} ship must have render mesh instances in the editor viewport`
    ).toBeGreaterThan(0)
    expect(
        renderEvidence['MMOOMM Station'].meshInstances,
        `${label} station must have render mesh instances in the editor viewport`
    ).toBeGreaterThan(0)
    expect(renderEvidence['MMOOMM Ship'].position, `${label} ship must expose a finite world position`).not.toBeNull()
    expect(renderEvidence['MMOOMM Station'].position, `${label} station must expose a finite world position`).not.toBeNull()
    expect(renderEvidence['MMOOMM Ship'].diffuse, `${label} ship must use a readable white default material`).toEqual(
        expect.objectContaining({ r: expect.any(Number), g: expect.any(Number), b: expect.any(Number) })
    )
    expect(renderEvidence['MMOOMM Station'].diffuse, `${label} station must use a readable white default material`).toEqual(
        expect.objectContaining({ r: expect.any(Number), g: expect.any(Number), b: expect.any(Number) })
    )
    for (const entityName of MMOOMM_EDITOR_ENTITY_NAMES) {
        const diffuse = renderEvidence[entityName].diffuse
        expect(diffuse?.r ?? 0, `${label} ${entityName} material red channel must be light`).toBeGreaterThan(0.6)
        expect(diffuse?.g ?? 0, `${label} ${entityName} material green channel must be light`).toBeGreaterThan(0.6)
        expect(diffuse?.b ?? 0, `${label} ${entityName} material blue channel must be light`).toBeGreaterThan(0.6)
    }
    expect(renderEvidence['MMOOMM Ship'].position, `${label} ship and station must be distinct viewport objects`).not.toEqual(
        renderEvidence['MMOOMM Station'].position
    )

    const initialProjectionEvidence = await expectMmoommEditorInitialViewportVisible(page, `${label} initial viewport`)
    if (options.preFocusScreenshotAttachmentName && options.testInfo) {
        await options.testInfo.attach(options.preFocusScreenshotAttachmentName, {
            body: initialProjectionEvidence.screenshot,
            contentType: 'image/png'
        })
    }
    const shipProjection = await expectMmoommEditorObjectFramed(page, 'MMOOMM Ship', `${label} ship projection`)
    const stationProjection = await expectMmoommEditorObjectFramed(page, 'MMOOMM Station', `${label} station projection`)
    await expectPlayCanvasEditorCanvasPainted(page, `${label} framed viewport`)
    return { renderEvidence, initialProjectionEvidence, shipProjection, stationProjection }
}

export const expectImportedMmoommSceneThroughFullscreenEditor = async (
    page: Page,
    metahubId: string,
    testInfo: TestInfo,
    options: { projectId?: string; label?: string } = {}
) => {
    const projectQuery = options.projectId ? `?projectId=${encodeURIComponent(options.projectId)}` : ''
    const label = options.label ?? 'Imported MMOOMM fullscreen PlayCanvas Editor'
    await page.goto(`/metahub/${metahubId}/resources/packages/playcanvas-editor/editor/fullscreen${projectQuery}`)
    await expect(page).toHaveURL(
        new RegExp(
            `/metahub/${metahubId}/resources/packages/playcanvas-editor/editor/fullscreen${options.projectId ? '\\?projectId=' : '$'}`
        )
    )
    await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
    await expectPlayCanvasEditorFullscreenHost(page)
    await expectNoPageHorizontalOverflow(page, label)
    const scriptAssetEvidence = await expectMmoommScriptAssetsVisibleInEditor(
        page,
        ['flightControl', 'followCamera', 'remoteShips'],
        `${label} script assets`
    )
    await testInfo.attach('imported-mmoomm-editor-script-assets.json', {
        body: Buffer.from(JSON.stringify(scriptAssetEvidence, null, 2)),
        contentType: 'application/json'
    })
    await expectMmoommEditorEntitiesVisible(page, 'Imported MMOOMM scene before save', {
        preFocusScreenshotAttachmentName: 'imported-mmoomm-playcanvas-editor-initial-prefocus.png',
        testInfo
    })

    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    const savedShipPosition = await editorFrame.locator('body').evaluate(() => {
        const editor = (
            window as unknown as {
                editor?: {
                    api?: {
                        globals?: {
                            entities?: {
                                raw?: {
                                    array?: () => Array<{
                                        get?: (path: string) => unknown
                                        set?: (path: string, value: unknown) => void
                                    }>
                                }
                            }
                        }
                    }
                }
            }
        ).editor
        const ship = editor?.api?.globals?.entities?.raw?.array?.().find((entity) => entity.get?.('name') === 'MMOOMM Ship')
        const current = ship?.get?.('position')
        if (!ship?.set || !Array.isArray(current) || current.length !== 3) {
            throw new Error('Imported MMOOMM Ship observer position is not available for save/reload proof')
        }
        const next = [Number(current[0]) + 1, Number(current[1]), Number(current[2])]
        ship.set('position', next)
        return next
    })

    const savePayload = (await readSerializedPlayCanvasEditorScene(page)) as {
        entities?: Array<{ name?: unknown; position?: unknown }>
    } & Record<string, unknown>
    await saveSerializedPlayCanvasEditorSceneThroughCompatibilityRest(page, metahubId, savePayload)
    expect(savePayload.entities).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ name: 'MMOOMM Ship', position: savedShipPosition }),
            expect.objectContaining({ name: 'MMOOMM Station' })
        ])
    )

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
    await expectPlayCanvasEditorFullscreenHost(page)
    await expectMmoommEditorEntitiesVisible(page, 'Imported MMOOMM scene after save and reload')
    await expect
        .poll(
            () =>
                editorFrame.locator('body').evaluate(() => {
                    const bridge = (
                        window as unknown as {
                            __UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__?: {
                                serializeCurrentScene?: () => { entities?: Array<{ name?: unknown; position?: unknown }> }
                            }
                        }
                    ).__UNIVERSO_PLAYCANVAS_EDITOR_BRIDGE__
                    return bridge?.serializeCurrentScene?.().entities?.find((entity) => entity.name === 'MMOOMM Ship')?.position ?? null
                }),
            { timeout: 20_000 }
        )
        .toEqual(savedShipPosition)

    await testInfo.attach('imported-mmoomm-playcanvas-editor-fullscreen.png', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png'
    })
}

export const exportMetahubSnapshotThroughBrowser = async (page: Page, metahubId: string, downloadPath: string) => {
    await page.goto('/metahubs')
    const menuTrigger = page.getByTestId(`entity-menu-trigger-metahub-${metahubId}`)
    await expect(menuTrigger, 'MetahubList menu trigger for the generated metahub must be visible').toBeVisible()
    const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
    await menuTrigger.click()
    await page.getByTestId(`entity-menu-item-metahub-exportRuntime-${metahubId}`).click()
    const download = await downloadPromise
    expect(download.suggestedFilename(), 'Metahub snapshot download must be a JSON file').toMatch(/\.json$/i)
    await download.saveAs(downloadPath)
    const fileContent = await readFile(downloadPath, 'utf8')
    return validateSnapshotEnvelope(JSON.parse(fileContent) as Record<string, unknown>)
}
