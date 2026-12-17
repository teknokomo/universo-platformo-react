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
    scriptName: string
    source: string
}

interface EditorScriptParseDiagnostic {
    assetName: string
    filename: string
    fileUrlPresent: boolean
    scriptNames: string[]
    scriptsInvalid: string[]
    attributesInvalid: string[]
    statusErrors: string[]
}

const installEditorScriptParseDiagnostics = async (page: Page): Promise<void> =>
    page
        .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        .locator('body')
        .evaluate(() => {
            type ParseIssue = string | { message?: unknown }
            type ParseDiagnostic = Omit<EditorScriptParseDiagnostic, 'statusErrors'>
            type DiagnosticWindow = Window & {
                __universoScriptParseDiagnostics__?: Record<string, ParseDiagnostic>
                __universoEditorStatusErrors__?: string[]
                editor?: { call: (method: string, ...args: unknown[]) => unknown }
            }
            const diagnosticWindow = window as DiagnosticWindow
            const editor = diagnosticWindow.editor
            if (typeof editor?.call !== 'function') throw new Error('PlayCanvas Editor API is unavailable')
            if (diagnosticWindow.__universoScriptParseDiagnostics__) return

            diagnosticWindow.__universoScriptParseDiagnostics__ = {}
            diagnosticWindow.__universoEditorStatusErrors__ = []
            const originalCall = editor.call.bind(editor)
            editor.call = (method, ...args) => {
                if (method === 'scripts:parse' && typeof args[1] === 'function') {
                    const observer = args[0] as { get?: (field: string) => unknown } | null
                    const assetId = observer?.get?.('id')
                    const callback = args[1] as (...callbackArgs: unknown[]) => unknown
                    args[1] = (error: unknown, result: unknown) => {
                        const parsed = result as {
                            scripts?: Record<string, { attributesInvalid?: ParseIssue[] }>
                            scriptsInvalid?: ParseIssue[]
                        } | null
                        const toMessage = (issue: ParseIssue): string =>
                            typeof issue === 'string'
                                ? issue
                                : typeof issue.message === 'string'
                                ? issue.message
                                : String(issue.message ?? 'Unknown parser error')
                        if (typeof assetId === 'number') {
                            const scriptEntries = Object.values(parsed?.scripts ?? {})
                            diagnosticWindow.__universoScriptParseDiagnostics__![String(assetId)] = {
                                assetName: String(observer?.get?.('name') ?? ''),
                                filename: String(observer?.get?.('file.filename') ?? ''),
                                fileUrlPresent: Boolean(observer?.get?.('file.url')),
                                scriptNames: Object.keys(parsed?.scripts ?? {}),
                                scriptsInvalid: (parsed?.scriptsInvalid ?? []).map(toMessage),
                                attributesInvalid: scriptEntries.flatMap((script) => (script.attributesInvalid ?? []).map(toMessage))
                            }
                        }
                        if (error) {
                            diagnosticWindow.__universoEditorStatusErrors__!.push(error instanceof Error ? error.message : String(error))
                        }
                        return callback(error, result)
                    }
                }
                if (method === 'status:error') {
                    diagnosticWindow.__universoEditorStatusErrors__!.push(String(args[0] ?? ''))
                }
                return originalCall(method, ...args)
            }
        })

const readEditorScriptParseDiagnostic = async (page: Page, assetId: number) =>
    page
        .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        .locator('body')
        .evaluate((_element, id) => {
            const diagnosticWindow = window as Window & {
                __universoScriptParseDiagnostics__?: Record<string, Omit<EditorScriptParseDiagnostic, 'statusErrors'>>
                __universoEditorStatusErrors__?: string[]
            }
            const parse = diagnosticWindow.__universoScriptParseDiagnostics__?.[String(id)]
            return parse ? { ...parse, statusErrors: [...(diagnosticWindow.__universoEditorStatusErrors__ ?? [])] } : null
        }, assetId)

const assertEditorScriptParseHookReady = async (page: Page): Promise<void> => {
    await expect
        .poll(
            () =>
                page
                    .frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
                    .locator('body')
                    .evaluate(() => {
                        const assets = (
                            window as unknown as {
                                editor?: {
                                    api?: {
                                        globals?: { assets?: { parseScriptCallback?: unknown } | null }
                                    }
                                }
                            }
                        ).editor?.api?.globals?.assets
                        return typeof assets?.parseScriptCallback === 'function'
                    }),
            {
                timeout: 30_000,
                message: 'PlayCanvas Editor script parse callback must be ready before authoring assets'
            }
        )
        .toBe(true)
}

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
 * the parse result into durable script-asset rows. The Editor API waits for the
 * parsed script metadata before its create callback resolves; the caller then
 * verifies the durable mirrored script-asset row.
 */
export const authorMmoommScriptAssetsThroughEditor = async (
    page: Page,
    scripts: ReadonlyArray<MmoommScriptAssetAuthoringInput>
): Promise<void> => {
    await assertEditorScriptParseHookReady(page)
    await installEditorScriptParseDiagnostics(page)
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
        const diagnostic = await readEditorScriptParseDiagnostic(page, assetId)
        if (!diagnostic) {
            throw new Error(
                `PlayCanvas Editor returned no parse diagnostics for ${script.filename} (parse callback was ready before asset creation)`
            )
        }
        if (
            diagnostic.scriptNames.length !== 1 ||
            diagnostic.scriptNames[0] !== script.scriptName ||
            diagnostic.scriptsInvalid.length > 0 ||
            diagnostic.attributesInvalid.length > 0
        ) {
            throw new Error(
                [
                    `PlayCanvas Editor did not parse ${script.filename} as ${script.scriptName}`,
                    `Asset: ${diagnostic.assetName || '(unnamed)'}`,
                    `Filename: ${diagnostic.filename || '(unknown)'}`,
                    `File URL available during parse: ${diagnostic.fileUrlPresent}`,
                    `Parsed scripts: ${diagnostic.scriptNames.join(', ') || '(none)'}`,
                    `Script errors: ${diagnostic.scriptsInvalid.join(' | ') || '(none)'}`,
                    `Attribute errors: ${diagnostic.attributesInvalid.join(' | ') || '(none)'}`,
                    `Editor status errors: ${diagnostic.statusErrors.join(' | ') || '(none)'}`
                ].join('\n')
            )
        }
    }
}
