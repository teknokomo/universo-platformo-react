import type { Page, Request, Response } from '@playwright/test'
import { expect } from '../fixtures/test'
import {
    assertMmoommNativeSceneScriptBindings,
    type MmoommNativeSceneScriptBinding
} from './mmoomm-app-export/mmoommNativeSceneScriptBindings.ts'
import {
    expectPlayCanvasEditorIframeLoaded,
    readPlayCanvasEditorCompatibilityScene,
    readSerializedPlayCanvasEditorScene,
    saveSerializedPlayCanvasEditorSceneThroughCompatibilityRest
} from './playcanvasEditorAuthoring'

/**
 * Saves native Editor script components while the authoring window is still
 * open, then proves the persisted payload retains order, attributes and state.
 */
export const authorMmoommNativeSceneScriptBindingsThroughEditorAndExpectReload = async (
    page: Page,
    metahubId: string,
    inputBindings: readonly MmoommNativeSceneScriptBinding[]
): Promise<MmoommNativeSceneScriptBinding[]> => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    await editorFrame.locator('body').evaluate((_element, bindings) => {
        const editor = (
            window as unknown as {
                editor?: { call?: (method: string, ...args: unknown[]) => unknown }
            }
        ).editor
        if (typeof editor?.call !== 'function') {
            throw new Error('PlayCanvas Editor API is not available for native script binding authoring')
        }
        const toObservers = (value: unknown): Array<{ get?: (path: string) => unknown; set?: (path: string, value: unknown) => void }> => {
            const list = value as { array?: () => unknown[] } | null | undefined
            const items = Array.isArray(value) ? value : typeof list?.array === 'function' ? list.array() : []
            return items.filter(
                (item): item is { get?: (path: string) => unknown; set?: (path: string, value: unknown) => void } =>
                    Boolean(item) && typeof item === 'object'
            )
        }
        const observers = [...toObservers(editor.call('entities:list')), ...toObservers(editor.call('entities:raw'))]
        const byId = new Map<string, { get?: (path: string) => unknown; set?: (path: string, value: unknown) => void }>()
        for (const observer of observers) {
            const id = observer.get?.('resource_id')
            if (typeof id === 'string' && id.length > 0 && !byId.has(id)) byId.set(id, observer)
        }
        const grouped = new Map<string, typeof bindings>()
        for (const binding of bindings) {
            const group = grouped.get(binding.sceneEntityStableId) ?? []
            group.push(binding)
            grouped.set(binding.sceneEntityStableId, group)
        }
        for (const [entityId, entityBindings] of grouped) {
            const observer = byId.get(entityId)
            if (!observer || typeof observer.set !== 'function') {
                throw new Error(`PlayCanvas Editor entity ${entityId} is not available for native script binding authoring`)
            }
            const existing = observer.get?.('components.script') as { scripts?: Record<string, unknown>; order?: unknown } | undefined
            const scripts: Record<string, unknown> = { ...(existing?.scripts ?? {}) }
            const order = entityBindings
                .slice()
                .sort((left, right) => left.sortOrder - right.sortOrder)
                .map((binding) => {
                    scripts[binding.scriptName] = {
                        enabled: binding.enabled,
                        attributes: binding.attributeValues
                    }
                    return binding.scriptName
                })
            observer.set('components.script', { enabled: true, scripts, order })
        }
    }, inputBindings)

    const savePayload = await readSerializedPlayCanvasEditorScene(page)
    assertMmoommNativeSceneScriptBindings(savePayload, inputBindings)
    const bindings = inputBindings

    const { requestId, compatibilityConfig, sceneId } = await saveSerializedPlayCanvasEditorSceneThroughCompatibilityRest(
        page,
        metahubId,
        savePayload
    )
    expect(requestId).toEqual(expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i))

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expectPlayCanvasEditorIframeLoaded(page, 'en', { readyTimeoutMs: 150_000 })
    const persistedScene = (await readPlayCanvasEditorCompatibilityScene(page, compatibilityConfig, sceneId)) as {
        item?: { payload?: Record<string, unknown> }
    }
    if (!persistedScene.item?.payload) {
        throw new Error('MMOOMM native scene script binding save did not persist a scene payload')
    }
    assertMmoommNativeSceneScriptBindings(persistedScene.item.payload, bindings)
    return bindings
}

export interface MmoommScriptAssetAuthoringInput {
    filename: string
    source: string
}

const readEditorScriptAssetParseState = async (page: Page, assetId: number) =>
    page
        .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        .locator('body')
        .evaluate((_element, id) => {
            const assets = (
                window as unknown as {
                    editor?: {
                        api?: {
                            globals?: {
                                assets?: { get?: (assetId: number) => { get?: (field: string) => unknown } | null } | null
                            }
                        }
                    }
                }
            ).editor?.api?.globals?.assets
            const data = assets?.get?.(id)?.get?.('data') as { scripts?: Record<string, unknown>; loading?: boolean } | null | undefined
            return {
                loaded: Boolean(data?.scripts && Object.keys(data.scripts).length > 0),
                loading: data?.loading ?? true
            }
        }, assetId)

const captureEditorAssetNetworkEvidence = async <T>(page: Page, work: () => Promise<T>): Promise<T> => {
    const events: string[] = []
    const requestPath = (request: Request): string | null => {
        try {
            const pathname = new URL(request.url()).pathname
            if (!pathname.includes('/playcanvas/editor-compatible/projects/')) return null
            if (request.method() !== 'OPTIONS' && !pathname.endsWith('/assets')) return null
            return pathname.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<id>')
        } catch {
            return null
        }
    }
    const onRequest = (request: Request): void => {
        const pathname = requestPath(request)
        if (!pathname) return
        const headers = request.headers()
        const preflight =
            request.method() === 'OPTIONS'
                ? ` origin=${headers.origin ?? '-'} requestedHeaders=${headers['access-control-request-headers'] ?? '-'} privateNetwork=${
                      headers['access-control-request-private-network'] ?? '-'
                  }`
                : ''
        events.push(`request ${request.method()} ${pathname}${preflight}`)
    }
    const onResponse = (response: Response): void => {
        const request = response.request()
        const pathname = requestPath(request)
        if (!pathname) return
        const headers = response.headers()
        events.push(
            `response ${request.method()} ${pathname} status=${response.status()} allowOrigin=${
                headers['access-control-allow-origin'] ?? '-'
            } allowCredentials=${headers['access-control-allow-credentials'] ?? '-'} allowHeaders=${
                headers['access-control-allow-headers'] ?? '-'
            } allowPrivateNetwork=${headers['access-control-allow-private-network'] ?? '-'}`
        )
    }
    const onRequestFailed = (request: Request): void => {
        const pathname = requestPath(request)
        if (pathname) events.push(`failed ${request.method()} ${pathname} error=${request.failure()?.errorText ?? 'unknown'}`)
    }

    page.on('request', onRequest)
    page.on('response', onResponse)
    page.on('requestfailed', onRequestFailed)
    try {
        return await work()
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown PlayCanvas Editor script authoring error'
        const evidence = events.length ? `\nBrowser asset request evidence:\n${events.slice(-20).join('\n')}` : ''
        throw new Error(`${message}${evidence}`)
    } finally {
        page.off('request', onRequest)
        page.off('response', onResponse)
        page.off('requestfailed', onRequestFailed)
    }
}

/**
 * Authors PlayCanvas script assets through the integrated Editor exactly like a
 * user pressing "+" → Script: the Editor command uploads the source, the
 * editor parses it through the ESM worker, and the compatibility backend mirrors
 * the parse result into durable script-asset rows. The poll proves the whole
 * create → upload → parse → ShareDB loop completed for every script.
 */
export const authorMmoommScriptAssetsThroughEditor = async (
    page: Page,
    scripts: ReadonlyArray<MmoommScriptAssetAuthoringInput>
): Promise<void> => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    for (const script of scripts) {
        const assetId = await captureEditorAssetNetworkEvidence(page, () =>
            editorFrame.locator('body').evaluate(
                async (_element, input) => {
                    const editor = (window as unknown as { editor?: { call?: (method: string, ...args: unknown[]) => unknown } }).editor
                    if (typeof editor?.call !== 'function') throw new Error('PlayCanvas Editor API is unavailable')
                    return await new Promise<number>((resolve, reject) => {
                        const originalCall = editor.call
                        let settled = false
                        let timeout: number | undefined
                        const finish = (callback: () => void) => {
                            if (settled) return
                            settled = true
                            if (timeout !== undefined) window.clearTimeout(timeout)
                            if (editor.call === interceptedCall) editor.call = originalCall
                            callback()
                        }
                        const errorMessage = (value: unknown): string => {
                            if (typeof value === 'string') return value.slice(0, 500)
                            if (value instanceof Error) return value.message.slice(0, 500)
                            if (value && typeof value === 'object' && 'message' in value && typeof value.message === 'string') {
                                return value.message.slice(0, 500)
                            }
                            return 'Unknown PlayCanvas Editor error'
                        }
                        const interceptedCall = (method: string, ...args: unknown[]) => {
                            if (method === 'status:error' && !settled) {
                                finish(() =>
                                    reject(new Error(`PlayCanvas Editor could not create ${input.filename}: ${errorMessage(args[0])}`))
                                )
                            }
                            return originalCall.call(editor, method, ...args)
                        }
                        editor.call = interceptedCall
                        timeout = window.setTimeout(
                            () => finish(() => reject(new Error(`Timed out creating ${input.filename} through the PlayCanvas Editor`))),
                            30_000
                        )
                        try {
                            if (!originalCall.call(editor, 'permissions:write')) {
                                finish(() => reject(new Error('PlayCanvas Editor write permission is required to create a script asset')))
                                return
                            }
                            editor.call(
                                'assets:create:script',
                                { filename: input.filename, text: input.source },
                                (asset: { get?: (field: string) => unknown } | null) => {
                                    const id = asset?.get?.('id')
                                    if (typeof id !== 'number') {
                                        finish(() =>
                                            reject(new Error(`assets:create:script returned no numeric asset id for ${input.filename}`))
                                        )
                                        return
                                    }
                                    finish(() => resolve(id))
                                }
                            )
                        } catch (error) {
                            finish(() => reject(new Error(`PlayCanvas Editor could not create ${input.filename}: ${errorMessage(error)}`)))
                        }
                    })
                },
                { filename: script.filename, source: script.source }
            )
        )
        await expect
            .poll(() => readEditorScriptAssetParseState(page, assetId), { timeout: 30_000 })
            .toEqual({ loaded: true, loading: false })
    }
}
