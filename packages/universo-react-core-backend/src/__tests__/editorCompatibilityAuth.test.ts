import type { Request } from 'express'
import { isEditorCompatibilityTokenRequest } from '../middlewares/editorCompatibilityAuth'

const createRequest = (path: string, token?: string): Request =>
    ({
        path,
        headers: token ? { 'x-playcanvas-editor-token': token } : {},
        get(name: string) {
            const value = (this as unknown as Request).headers[name.toLowerCase()]
            return Array.isArray(value) ? value[0] : value
        }
    } as unknown as Request)

describe('Editor compatibility JWT deferral', () => {
    const path = '/api/v1/metahub/metahub-1/playcanvas/editor-compatible/projects/project-1/assets'

    it('defers only the exact compatibility route when the signed-token header is present', () => {
        expect(isEditorCompatibilityTokenRequest(createRequest(path, 'signed-editor-token'))).toBe(true)
        expect(isEditorCompatibilityTokenRequest(createRequest(`${path}/script.mjs`, 'signed-editor-token'))).toBe(true)
    })

    it('does not defer missing/blank tokens or neighboring routes', () => {
        expect(isEditorCompatibilityTokenRequest(createRequest(path))).toBe(false)
        expect(isEditorCompatibilityTokenRequest(createRequest(path, '   '))).toBe(false)
        expect(isEditorCompatibilityTokenRequest(createRequest('/api/v1/metahub/metahub-1/modules', 'signed-editor-token'))).toBe(false)
        expect(
            isEditorCompatibilityTokenRequest(
                createRequest('/api/v1/metahub/metahub-1/playcanvas/editor-compatible/projects/project-1/../modules', 'signed-editor-token')
            )
        ).toBe(false)
    })
})
