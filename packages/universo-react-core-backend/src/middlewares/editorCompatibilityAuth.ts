import type { Request } from 'express'
import { isPlayCanvasEditorCompatibilityApiPath } from '@universo-react/utils'

/** Defer only signed-token Editor requests; the compatibility route guard remains the authority. */
export const isEditorCompatibilityTokenRequest = (req: Request): boolean => {
    // This check runs below the `/api/v1` mount, so Express strips the mount
    // prefix from `req.path`. The compatibility route pattern includes the
    // full API path; evaluate the original request target instead.
    const requestPath = (req.originalUrl || req.path).split('?')[0]
    return isPlayCanvasEditorCompatibilityApiPath(requestPath) && Boolean(req.get('x-playcanvas-editor-token')?.trim())
}
