import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '../../fixtures/test'
import { createLoggedInApiContext, disposeApiContext } from '../../support/backend/api-session.mjs'
import { repoRoot } from '../../support/env/load-e2e-env.mjs'
import {
    connectPackageThroughBrowser,
    createMetahubThroughBrowser,
    createProjectInstanceAndBindThroughBrowser
} from '../../support/mmoomm-app-export/metahub-authoring'
import {
    openFullscreenEditorThroughBrowser,
    setEditorDefaultProjectThroughBrowser
} from '../../support/mmoomm-app-export/runtime-authoring'

test('product CLI plan parses MMOOMM ESM scripts and reports invalid source', async ({ page, runManifest }, testInfo) => {
    test.setTimeout(600_000)
    const api = await createLoggedInApiContext({ email: runManifest.testUser.email, password: runManifest.testUser.password })
    let editorPage: Awaited<ReturnType<typeof openFullscreenEditorThroughBrowser>> | undefined
    try {
        const metahubId = await createMetahubThroughBrowser(page, {
            name: 'MMOOMM Script Parser',
            codename: 'MmoommScriptParser',
            description: 'Validate extracted MMOOMM ESM scripts in PlayCanvas Editor',
            template: 'playcanvas'
        })

        const packages = [
            {
                label: 'PlayCanvas Editor',
                packageName: '@universo-react/playcanvas-editor-frontend',
                version: '0.1.0',
                target: null,
                upstreamVersion: '2.30.4'
            },
            {
                label: 'PlayCanvas Engine',
                packageName: '@universo-react/playcanvas-engine',
                version: '0.1.0',
                target: 'client',
                upstreamVersion: '2.21.4'
            },
            {
                label: 'Colyseus Client',
                packageName: '@universo-react/colyseus-client',
                version: '0.1.0',
                target: 'client',
                upstreamVersion: '0.17.43'
            },
            {
                label: 'Colyseus Server',
                packageName: '@universo-react/colyseus-server',
                version: '0.1.0',
                target: 'server',
                upstreamVersion: '0.17.50'
            }
        ] as const

        await page.goto(`/metahub/${metahubId}/resources`)
        for (const entry of packages) {
            await connectPackageThroughBrowser(page, entry.label, { api, metahubId, expected: entry })
        }
        const projectId = await createProjectInstanceAndBindThroughBrowser(page, api, 'MMOOMM Script Parser', metahubId, {
            instanceCodename: 'mmoommScriptParser'
        })
        await setEditorDefaultProjectThroughBrowser(page, metahubId, 'MMOOMM Script Parser')
        editorPage = await openFullscreenEditorThroughBrowser(page, metahubId, projectId)

        const editorFrame = editorPage.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
        await editorFrame.locator('body').evaluate(() => {
            type ParseIssue = string | { message?: unknown }
            type ParseDiagnostic = {
                scriptNames: string[]
                scriptsInvalid: string[]
                attributesInvalid: string[]
            }
            type DiagnosticWindow = Window & {
                __universoScriptParseDiagnostics__?: Record<string, ParseDiagnostic>
                __universoEditorStatusErrors__?: string[]
                editor?: { call: (method: string, ...args: unknown[]) => unknown }
            }
            const diagnosticWindow = window as DiagnosticWindow
            const editor = diagnosticWindow.editor
            if (typeof editor?.call !== 'function') throw new Error('PlayCanvas Editor API is unavailable')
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
                        const toMessage = (issue: ParseIssue) =>
                            typeof issue === 'string'
                                ? issue
                                : typeof issue.message === 'string'
                                ? issue.message
                                : String(issue.message ?? 'Unknown parser error')
                        if (typeof assetId === 'number') {
                            const scriptEntries = Object.values(parsed?.scripts ?? {})
                            diagnosticWindow.__universoScriptParseDiagnostics__![String(assetId)] = {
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
        const scriptNames = ['flight-control.mjs', 'follow-camera.mjs', 'remote-ships.mjs']
        const expectedScriptNames: Record<string, string> = {
            'flight-control.mjs': 'flightControl',
            'follow-camera.mjs': 'followCamera',
            'remote-ships.mjs': 'remoteShips'
        }
        const configuredMmoommProductRoot = process.env.MMOOMM_PRODUCT_REPO_PATH?.trim()
        const mmoommProductRoot = configuredMmoommProductRoot
            ? path.resolve(repoRoot, configuredMmoommProductRoot)
            : path.resolve(repoRoot, '..', 'universo-mmoomm-playcanvas')
        const scripts = scriptNames.map((filename) => ({
            filename,
            source: fs.readFileSync(path.join(mmoommProductRoot, 'packages/authoring/projects/mmoomm-authoring/scripts', filename), 'utf8')
        }))
        const states: Array<{
            filename: string
            assetId: number
            loaded: boolean
            loading: boolean
            scriptNames: string[]
            parserDiagnostic: { scriptNames: string[]; scriptsInvalid: string[]; attributesInvalid: string[] } | null
        }> = []
        const readState = (assetId: number) =>
            editorFrame.locator('body').evaluate((_body, id) => {
                const assets = (
                    window as unknown as {
                        editor?: {
                            api?: {
                                globals?: {
                                    assets?: { get?: (id: number) => { get?: (field: string) => unknown } | null }
                                }
                            }
                        }
                    }
                ).editor?.api?.globals?.assets
                const data = assets?.get?.(id)?.get?.('data') as {
                    scripts?: Record<string, unknown>
                    loading?: boolean
                } | null
                return {
                    loaded: Boolean(data?.scripts && Object.keys(data.scripts).length > 0),
                    loading: data?.loading ?? true,
                    scriptNames: Object.keys(data?.scripts ?? {})
                }
            }, assetId)

        const readParserDiagnostic = (assetId: number) =>
            editorFrame.locator('body').evaluate((_body, id) => {
                const diagnosticWindow = window as Window & {
                    __universoScriptParseDiagnostics__?: Record<
                        string,
                        { scriptNames: string[]; scriptsInvalid: string[]; attributesInvalid: string[] }
                    >
                }
                return diagnosticWindow.__universoScriptParseDiagnostics__?.[String(id)] ?? null
            }, assetId)

        for (const script of scripts) {
            const assetId = await editorFrame.locator('body').evaluate(async (_body, input) => {
                const editor = (window as unknown as { editor?: { call?: (method: string, ...args: unknown[]) => unknown } }).editor
                if (typeof editor?.call !== 'function') throw new Error('PlayCanvas editor API is unavailable')
                return await new Promise<number>((resolve, reject) => {
                    const timeout = window.setTimeout(() => reject(new Error(`Timed out creating ${input.filename}`)), 30_000)
                    editor.call('assets:create:script', input, (asset: { get?: (field: string) => unknown } | null) => {
                        window.clearTimeout(timeout)
                        const id = asset?.get?.('id')
                        if (typeof id !== 'number') {
                            reject(new Error(`assets:create:script returned no numeric asset id for ${input.filename}`))
                            return
                        }
                        resolve(id)
                    })
                })
            }, script)
            await expect
                .poll(() => readState(assetId), { timeout: 30_000 })
                .toEqual(expect.objectContaining({ loaded: true, loading: false }))
            const state = await readState(assetId)
            const parserDiagnostic = await readParserDiagnostic(assetId)
            expect(state.scriptNames).toEqual([expectedScriptNames[script.filename]])
            expect(parserDiagnostic).toEqual({
                scriptNames: [expectedScriptNames[script.filename]],
                scriptsInvalid: [],
                attributesInvalid: []
            })
            states.push({ filename: script.filename, assetId, ...state, parserDiagnostic })
        }

        const invalidAssetId = await editorFrame.locator('body').evaluate(async () => {
            const assets = (
                window as unknown as {
                    editor?: {
                        api?: {
                            globals?: {
                                assets?: {
                                    createScript?: (options: { filename: string; text: string }) => Promise<{
                                        get?: (field: string) => unknown
                                    } | null>
                                }
                            }
                        }
                    }
                }
            ).editor?.api?.globals?.assets
            if (!assets?.createScript) throw new Error('PlayCanvas editor assets API is unavailable')
            const asset = await assets.createScript({
                filename: 'invalid-script.mjs',
                text: "import { Script } from 'playcanvas';\nexport class InvalidScript extends Script { initialize( {"
            })
            const id = asset?.get?.('id')
            if (typeof id !== 'number') throw new Error('createScript returned no numeric asset id for invalid-script.mjs')
            return id
        })
        await expect
            .poll(async () => (await readParserDiagnostic(invalidAssetId))?.scriptsInvalid.length ?? 0, { timeout: 30_000 })
            .toBeGreaterThan(0)
        await expect
            .poll(
                () =>
                    editorFrame.locator('body').evaluate(() => {
                        const diagnosticWindow = window as Window & { __universoEditorStatusErrors__?: string[] }
                        return diagnosticWindow.__universoEditorStatusErrors__?.some((message) => message.includes('invalid-script'))
                    }),
                { timeout: 30_000 }
            )
            .toBe(true)
        const invalidDiagnostic = await readParserDiagnostic(invalidAssetId)
        expect(invalidDiagnostic?.scriptNames).toEqual([])
        expect(invalidDiagnostic?.scriptsInvalid.length).toBeGreaterThan(0)

        await testInfo.attach('mmoomm-script-parser.json', {
            body: JSON.stringify(states, null, 2),
            contentType: 'application/json'
        })
        expect(states).toHaveLength(scripts.length)
    } finally {
        await editorPage?.close()
        await disposeApiContext(api)
    }
})
