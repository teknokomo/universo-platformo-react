import express, { type RequestHandler } from 'express'

export const PLAYCANVAS_PROJECT_JSON_BODY_LIMIT_BYTES = 24 * 1024 * 1024
const UUID_PATH_SEGMENT = '[0-9a-f]{8}-[0-9a-f]{4}-[1-7][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const API_V1_PREFIX = /^\/api\/v1(?=\/|$)/i
const PUBLICATION_VERSION_IMPORT_PATH = new RegExp(`^/metahub/${UUID_PATH_SEGMENT}/publication/${UUID_PATH_SEGMENT}/versions/import$`, 'i')
const NATIVE_PROJECT_PATH = `/metahub/${UUID_PATH_SEGMENT}/playcanvas/projects/${UUID_PATH_SEGMENT}`
const PLAYCANVAS_PROJECT_WRITE_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
    { method: 'PATCH', path: new RegExp(`^${NATIVE_PROJECT_PATH}$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/scenes/${UUID_PATH_SEGMENT}$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/assets/${UUID_PATH_SEGMENT}$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/assets/${UUID_PATH_SEGMENT}/file$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/script-assets/${UUID_PATH_SEGMENT}$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/script-bindings/${UUID_PATH_SEGMENT}$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/generated-artifacts/${UUID_PATH_SEGMENT}$`, 'i') },
    { method: 'POST', path: new RegExp(`^${NATIVE_PROJECT_PATH}/publish$`, 'i') },
    { method: 'PUT', path: new RegExp(`^${NATIVE_PROJECT_PATH}/files$`, 'i') },
    {
        method: 'PUT',
        path: new RegExp(
            `^/metahub/${UUID_PATH_SEGMENT}/playcanvas/editor-compatible/projects/${UUID_PATH_SEGMENT}/scenes/${UUID_PATH_SEGMENT}$`,
            'i'
        )
    },
    {
        method: 'PUT',
        path: new RegExp(
            `^/metahub/${UUID_PATH_SEGMENT}/playcanvas/editor-compatible/projects/${UUID_PATH_SEGMENT}/sourcefiles/[^/]+$`,
            'i'
        )
    }
]

const normalizePath = (pathname: string): string | null => {
    const pathWithoutQuery = pathname.split('?', 1)[0] ?? ''
    if (!API_V1_PREFIX.test(pathWithoutQuery)) return null

    const apiRelativePath = pathWithoutQuery.replace(API_V1_PREFIX, '')
    const withoutTrailingSlash = apiRelativePath.endsWith('/') ? apiRelativePath.slice(0, -1) : apiRelativePath
    if (withoutTrailingSlash.endsWith('/')) return null
    return withoutTrailingSlash.toLowerCase()
}

export const isSnapshotImportBodyRequest = (method: string, pathname: string): boolean => {
    if (method.toUpperCase() !== 'POST') return false
    const normalizedPath = normalizePath(pathname)
    if (!normalizedPath) return false
    return normalizedPath === '/metahubs/import' || PUBLICATION_VERSION_IMPORT_PATH.test(normalizedPath)
}

export const isPlayCanvasProjectWriteBodyRequest = (method: string, pathname: string): boolean => {
    const normalizedMethod = method.toUpperCase()
    const normalizedPath = normalizePath(pathname)
    if (!normalizedPath) return false
    return PLAYCANVAS_PROJECT_WRITE_ROUTES.some((route) => route.method === normalizedMethod && route.path.test(normalizedPath))
}

export const isRouteScopedJsonBodyRequest = (method: string, pathname: string): boolean =>
    isSnapshotImportBodyRequest(method, pathname) || isPlayCanvasProjectWriteBodyRequest(method, pathname)

const createJsonAndUrlEncodedBodyParser = (limit: string | number): RequestHandler => {
    const jsonParser = express.json({ limit, type: ['application/json', 'application/*+json'] })
    const urlEncodedParser = express.urlencoded({ limit, extended: true })

    return (req, res, next) => {
        jsonParser(req, res, (error) => {
            if (error) {
                next(error)
                return
            }
            urlEncodedParser(req, res, next)
        })
    }
}

export const createSnapshotImportJsonBodyParser = (limit = process.env.FILE_SIZE_LIMIT || '50mb'): RequestHandler =>
    createJsonAndUrlEncodedBodyParser(limit)

/**
 * The bound covers a 5 MiB scene payload and a 5 MiB file snapshot in one
 * request, including JSON escaping and the route envelope.
 */
export const createPlayCanvasProjectJsonBodyParser = (limit = PLAYCANVAS_PROJECT_JSON_BODY_LIMIT_BYTES): RequestHandler =>
    createJsonAndUrlEncodedBodyParser(limit)
