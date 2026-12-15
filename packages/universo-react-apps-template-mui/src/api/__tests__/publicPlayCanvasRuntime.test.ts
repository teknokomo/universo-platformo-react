import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_ADAPTER_ABI_VERSION } from '@teknokomo/platformo-react-contracts/playcanvas/host'
import {
    fetchRuntimePlayCanvasBrowserAdapter,
    fetchRuntimePlayCanvasBrowserUi,
    fetchRuntimePlayCanvasManifests,
    requestPlayCanvasWidgetApi
} from '../api'

const descriptor = {
    adapterAbiVersion: BROWSER_ADAPTER_ABI_VERSION,
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    protocolVersion: 2,
    schemaFingerprint: 'mmoomm-schema-v1',
    artifactHash: 'a'.repeat(64)
}

const browserUiDescriptor = {
    artifactType: 'mmoomm-browser-ui' as const,
    browserUiAbiVersion: 1,
    productId: 'universo-mmoomm',
    productVersion: '0.1.0',
    hostContractVersion: 3,
    moduleFormat: 'esm' as const,
    artifactHash: 'b'.repeat(64)
}

describe('public PlayCanvas runtime API', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('loads manifests anonymously from a public application reference', async () => {
        const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ manifests: [] }) })
        vi.stubGlobal('fetch', fetcher)

        const result = await fetchRuntimePlayCanvasManifests({
            apiBaseUrl: 'https://platform.example/api/v1',
            applicationId: 'Mmoomm Demo',
            runtimeAccessMode: 'public'
        })

        expect(result.manifests).toEqual([])
        expect(fetcher).toHaveBeenCalledWith(
            'https://platform.example/api/v1/public/applications/Mmoomm%20Demo/runtime/playcanvas-manifests',
            { credentials: 'omit', cache: 'no-store' }
        )
    })

    it('parses the authenticated manifest source widget projection and defaults older responses to no sources', async () => {
        const widgetId = '0190a9b5-3cde-7abc-8def-0123456789b0'
        const source = {
            widgetId,
            scopeEntityId: null,
            title: { en: 'Main flight', ru: 'Основной полёт' }
        }
        const fetcher = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                manifests: [
                    {
                        schemaVersion: '1',
                        projectId: '0190a9b5-3cde-7abc-8def-0123456789ae',
                        sceneId: null,
                        checksum: 'c'.repeat(64),
                        assets: [],
                        scripts: [],
                        sourceWidgets: [source]
                    },
                    {
                        schemaVersion: '1',
                        projectId: '0190a9b5-3cde-7abc-8def-0123456789af',
                        sceneId: null,
                        checksum: 'd'.repeat(64),
                        assets: [],
                        scripts: []
                    }
                ]
            })
        })
        vi.stubGlobal('fetch', fetcher)

        const result = await fetchRuntimePlayCanvasManifests({
            apiBaseUrl: 'https://platform.example/api/v1',
            applicationId: '0190a9b5-3cde-7abc-8def-0123456789ab'
        })

        expect(result.manifests.map((manifest) => manifest.sourceWidgets)).toEqual([[source], []])
    })

    it('loads the exact browser adapter descriptor anonymously without cookies', async () => {
        const fetcher = vi.fn().mockResolvedValue(
            new Response(new Uint8Array([1, 2, 3]), {
                status: 200,
                headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
            })
        )
        vi.stubGlobal('fetch', fetcher)

        const bytes = await fetchRuntimePlayCanvasBrowserAdapter({
            apiBaseUrl: 'https://platform.example/api/v1',
            applicationId: 'Mmoomm Demo',
            descriptor,
            runtimeAccessMode: 'public'
        })

        const [requestUrl, requestInit] = fetcher.mock.calls[0] as [string, RequestInit]
        const url = new URL(requestUrl)
        expect(url.pathname).toBe('/api/v1/public/applications/Mmoomm%20Demo/runtime/playcanvas-browser-adapter')
        expect(url.searchParams.get('artifactHash')).toBe(descriptor.artifactHash)
        expect(requestInit).toEqual({ credentials: 'omit', cache: 'no-store' })
        expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3])
    })

    it('forwards query cancellation to the browser adapter fetch', async () => {
        const signal = new AbortController().signal
        const fetcher = vi.fn().mockResolvedValue(
            new Response(new Uint8Array([1]), {
                status: 200,
                headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
            })
        )
        vi.stubGlobal('fetch', fetcher)

        await fetchRuntimePlayCanvasBrowserAdapter({
            apiBaseUrl: 'https://platform.example/api/v1',
            applicationId: 'app-1',
            descriptor,
            runtimeAccessMode: 'public',
            signal
        })

        expect(fetcher.mock.calls[0]?.[1]).toEqual({ credentials: 'omit', cache: 'no-store', signal })
    })

    it('preserves the HTTP status when a pinned browser adapter is rejected', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response(JSON.stringify({ error: 'PRODUCT_ADAPTER_SCHEMA_MISMATCH' }), {
                    status: 409,
                    headers: { 'Content-Type': 'application/json' }
                })
            )
        )

        await expect(
            fetchRuntimePlayCanvasBrowserAdapter({
                apiBaseUrl: 'https://platform.example/api/v1',
                applicationId: 'Mmoomm Demo',
                descriptor,
                runtimeAccessMode: 'public'
            })
        ).rejects.toMatchObject({
            name: 'AppsApiError',
            status: 409,
            message: 'PRODUCT_ADAPTER_SCHEMA_MISMATCH'
        })
    })

    it('keeps the member route and credential policy as the default', async () => {
        const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ manifests: [] }) })
        vi.stubGlobal('fetch', fetcher)

        await fetchRuntimePlayCanvasManifests({
            apiBaseUrl: 'https://platform.example/api/v1',
            applicationId: '0190a9b5-3cde-7abc-8def-0123456789ab'
        })

        expect(fetcher).toHaveBeenCalledWith(
            'https://platform.example/api/v1/applications/0190a9b5-3cde-7abc-8def-0123456789ab/runtime/playcanvas-manifests',
            { credentials: 'include', cache: 'no-store' }
        )
    })

    it('loads the trusted product UI only from the authenticated application route', async () => {
        const fetcher = vi.fn().mockResolvedValue(
            new Response(new Uint8Array([4, 5, 6]), {
                status: 200,
                headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
            })
        )
        vi.stubGlobal('fetch', fetcher)

        const bytes = await fetchRuntimePlayCanvasBrowserUi({
            apiBaseUrl: 'https://platform.example/api/v1',
            applicationId: 'app-1',
            descriptor: browserUiDescriptor
        })

        const [requestUrl, requestInit] = fetcher.mock.calls[0] as [string, RequestInit]
        const url = new URL(requestUrl)
        expect(url.pathname).toBe('/api/v1/applications/app-1/runtime/playcanvas-browser-ui')
        expect(url.searchParams.get('artifactHash')).toBe(browserUiDescriptor.artifactHash)
        expect(requestInit).toEqual({ credentials: 'include', cache: 'no-store' })
        expect([...new Uint8Array(bytes)]).toEqual([4, 5, 6])
    })

    it('does not duplicate the runtime route when a widget request includes its base segment', async () => {
        const fetcher = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ events: [] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            })
        )
        vi.stubGlobal('fetch', fetcher)

        await requestPlayCanvasWidgetApi('/api/v1', 'app-1', {
            method: 'GET',
            path: '/runtime/mmoomm/activity'
        })

        expect(fetcher).toHaveBeenCalledWith('http://localhost:3000/api/v1/applications/app-1/runtime/mmoomm/activity', {
            credentials: 'include',
            method: 'GET'
        })
    })

    it('keeps MMOOMM command posts on the expected authenticated route', async () => {
        const fetcher = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
            const pathname = new URL(String(input)).pathname
            const payload = pathname.endsWith('/auth/csrf') ? { csrfToken: 'csrf-token' } : { accepted: true }
            return new Response(JSON.stringify(payload), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            })
        })
        vi.stubGlobal('fetch', fetcher)

        await requestPlayCanvasWidgetApi('/api/v1', 'app-1', {
            method: 'POST',
            path: '/runtime/mmoomm/commands',
            body: { commandName: 'mmoomm.ship.select' }
        })

        const commandCall = fetcher.mock.calls.find(([input]) => new URL(String(input)).pathname.endsWith('/mmoomm/commands'))
        expect(commandCall).toBeDefined()
        expect(new URL(String(commandCall?.[0])).pathname).toBe('/api/v1/applications/app-1/runtime/mmoomm/commands')
    })
})
