import { describe, expect, it } from 'vitest'

import { isPlayCanvasEditorCompatibilityApiPath, isPublicRoute, isWhitelistedApiPath } from '..'

describe('public UI route matching', () => {
    it('does not treat the dual anonymous/authenticated application runtime URL as public', () => {
        // `/a/:applicationRef/*` serves the anonymous public probe and the
        // authenticated fallback on the same URL. Marking it public would
        // suppress the 401 -> /auth redirect for expired member sessions.
        expect(isPublicRoute('/a/019e8381-8c57-7d73-9f15-a9c27237c703')).toBe(false)
        expect(isPublicRoute('/a/meridian-consortium/campaign/overview')).toBe(false)
        expect(isPublicRoute('/a/meridian-consortium/admin')).toBe(false)
        expect(isPublicRoute('/a/meridian-consortium/admin/settings')).toBe(false)
    })

    it('keeps the genuinely anonymous UI routes public', () => {
        expect(isPublicRoute('/')).toBe(true)
        expect(isPublicRoute('/auth')).toBe(true)
        expect(isPublicRoute('/terms')).toBe(true)
        expect(isPublicRoute('/p/sample-publication')).toBe(true)
    })
})

describe('public API route matching', () => {
    it('allows only GETs for public locale content and published metahub slug routes', () => {
        for (const route of ['/api/v1/locales/content', '/api/v1/locales/ui']) {
            expect(isWhitelistedApiPath(route, 'GET')).toBe(true)
            expect(isWhitelistedApiPath(`${route}?locale=ru`, 'GET')).toBe(true)
            expect(isWhitelistedApiPath(route, 'POST')).toBe(false)
            expect(isWhitelistedApiPath(route)).toBe(false)
        }

        const publicMetahubRoutes = [
            '/api/v1/public/metahub/my-project',
            '/api/v1/public/metahub/my-project/tree-entities',
            '/api/v1/public/metahub/my-project/tree-entity/hub',
            '/api/v1/public/metahub/my-project/tree-entity/hub/objects',
            '/api/v1/public/metahub/my-project/tree-entity/hub/object/items',
            '/api/v1/public/metahub/my-project/tree-entity/hub/object/items/components',
            '/api/v1/public/metahub/my-project/tree-entity/hub/object/items/records',
            '/api/v1/public/metahub/my-project/tree-entity/hub/object/items/record/019e8381-8c57-7d73-9f15-a9c27237c703'
        ]

        for (const route of publicMetahubRoutes) {
            expect(isWhitelistedApiPath(route, 'GET')).toBe(true)
            expect(isWhitelistedApiPath(`${route}/private`, 'GET')).toBe(false)
            expect(isWhitelistedApiPath(route, 'POST')).toBe(false)
        }

        expect(isWhitelistedApiPath('/api/v1/locales/admin', 'GET')).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/public/metahub/my-project/packages', 'GET')).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/public/metahub/My-Project', 'GET')).toBe(false)
    })

    it('allows only a valid public Messenger attribution reference and short id', () => {
        const applicationId = '019e8381-8c57-7d73-9f15-a9c27237c703'
        const shortId = 'A'.repeat(22)

        expect(isWhitelistedApiPath(`/api/v1/public/applications/${applicationId}/attribution/${shortId}`)).toBe(true)
        expect(isWhitelistedApiPath(`/api/v1/public/applications/meridian-73/attribution/${shortId}`)).toBe(true)
        expect(isWhitelistedApiPath(`/api/v1/public/applications/UPPERCASE/attribution/${shortId}`)).toBe(false)
        expect(isWhitelistedApiPath(`/api/v1/public/applications/meridian-73/attribution/${'A'.repeat(21)}`)).toBe(false)
        expect(isWhitelistedApiPath(`/api/v1/public/applications/meridian-73/attribution/${shortId}/extra`)).toBe(false)
    })

    it('allows only the exact public application runtime endpoint', () => {
        expect(isWhitelistedApiPath('/api/v1/public/applications/consortium/runtime')).toBe(true)
        expect(
            isWhitelistedApiPath('/api/v1/public/applications/consortium/runtime/widgets/interpretation-workspace/interpretation-network')
        ).toBe(true)
        expect(isWhitelistedApiPath('/api/v1/public/applications/consortium/runtime?locale=ru')).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/public/applications/consortium/runtime/extra')).toBe(false)
        expect(
            isWhitelistedApiPath(
                '/api/v1/public/applications/consortium/runtime/widgets/interpretation-workspace/interpretation-network/extra'
            )
        ).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/public/applications/consortium/runtime-malicious')).toBe(false)
    })

    it('allows only a valid single-segment global short-link resolver path', () => {
        expect(isWhitelistedApiPath('/api/v1/public/l/marathon-grade-5')).toBe(true)
        expect(isWhitelistedApiPath('/api/v1/public/l/a')).toBe(true)
        expect(isWhitelistedApiPath('/api/v1/public/l/MARATHON')).toBe(true)
        expect(isWhitelistedApiPath('/api/v1/public/l/Marathon-Grade-5')).toBe(true)
        expect(isWhitelistedApiPath('/api/v1/public/l/-marathon')).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/public/l/marathon/extra')).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/public/l/marathon/release')).toBe(false)
    })

    it('allows only the explicitly published guest application routes', () => {
        const applicationId = '019e8381-8c57-7d73-9f15-a9c27237c703'
        const attemptId = '019e8381-8c57-7d73-9f15-a9c27237c704'
        const moduleId = '019e8381-8c57-7d73-9f15-a9c27237c705'

        for (const route of [
            `links/lyceum-grade-5`,
            'guest-session',
            'runtime',
            'runtime/attempts/start',
            `runtime/attempts/${attemptId}`,
            `runtime/attempts/${attemptId}/continue`,
            `runtime/attempts/${attemptId}/answers`,
            `runtime/attempts/${attemptId}/finalize`,
            'runtime/guest-progress',
            'runtime/modules',
            `runtime/modules/${moduleId}/client`
        ]) {
            expect(isWhitelistedApiPath(`/api/v1/public/a/${applicationId}/${route}`)).toBe(true)
        }

        expect(isWhitelistedApiPath('/api/v1/public/a/not-an-uuid/guest-session')).toBe(false)
        expect(isWhitelistedApiPath(`/api/v1/public/a/${applicationId}/runtime/admin`)).toBe(false)
        expect(isWhitelistedApiPath(`/api/v1/public/a/${applicationId}/runtime/attempts/${attemptId}/answers/extra`)).toBe(false)
        expect(isWhitelistedApiPath(`/api/v1/public/a/${applicationId}/links/invalid%2fsegment`)).toBe(false)
    })

    it('matches only the exact PlayCanvas Editor compatibility route family for route-local authentication', () => {
        const base =
            '/api/v1/metahub/019e8381-8c57-7d73-9f15-a9c27237c703/playcanvas/editor-compatible/projects/019e8381-8c57-7d73-9f15-a9c27237c704'
        expect(isPlayCanvasEditorCompatibilityApiPath(`${base}/scenes/019e8381-8c57-7d73-9f15-a9c27237c705`)).toBe(true)
        expect(isPlayCanvasEditorCompatibilityApiPath(`${base}/assets`)).toBe(true)
        expect(isPlayCanvasEditorCompatibilityApiPath(`${base}/config?mode=full_boot`)).toBe(true)
        expect(isPlayCanvasEditorCompatibilityApiPath(`${base}/scenes`)).toBe(true)
        expect(isPlayCanvasEditorCompatibilityApiPath(`${base}/scenes/../packages`)).toBe(false)
        expect(isPlayCanvasEditorCompatibilityApiPath(`${base}/../modules`)).toBe(false)
        expect(isPlayCanvasEditorCompatibilityApiPath('/api/v1/metahub/019e8381-8c57-7d73-9f15-a9c27237c703/playcanvas/projects')).toBe(
            false
        )
        expect(isWhitelistedApiPath(`${base}/scenes/019e8381-8c57-7d73-9f15-a9c27237c705`)).toBe(false)
    })

    it('allows signed PlayCanvas Editor artifact asset URLs without whitelisting neighboring package routes', () => {
        expect(
            isWhitelistedApiPath(
                '/api/v1/metahub/019e8381-8c57-7d73-9f15-a9c27237c703/packages/playcanvas-editor/editor-artifact-token/signed-token/assets/editor.js'
            )
        ).toBe(true)

        expect(
            isWhitelistedApiPath(
                '/api/v1/metahub/019e8381-8c57-7d73-9f15-a9c27237c703/packages/playcanvas-editor/editor-artifact/index.html'
            )
        ).toBe(false)
        expect(isWhitelistedApiPath('/api/v1/metahub/019e8381-8c57-7d73-9f15-a9c27237c703/packages')).toBe(false)
    })
})
