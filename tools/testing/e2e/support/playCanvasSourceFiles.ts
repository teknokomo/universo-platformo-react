import { createHash } from 'node:crypto'
import type { APIResponse, Page } from '@playwright/test'
import type { PlayCanvasEditorCompatibilityConfig } from '@universo-react/types'
import { expect } from '../fixtures/test'
import { createPlayCanvasCompatibilityAuthHeaders, createPlayCanvasCompatibilityWriteHeaders } from './playcanvasEditorAuthoring'

export type PlayCanvasSourceFileSummary = {
    id: string
    path: string
    filename?: string
    name: string
    hash?: string | null
    size?: number | null
    mime?: string | null
    updatedAt?: string | null
}

export type PlayCanvasSourceFileDocument = PlayCanvasSourceFileSummary & { content: string }

export type PlayCanvasSourceFileMutation = {
    response: APIResponse
    payload: Record<string, unknown>
    item?: PlayCanvasSourceFileDocument
}

const readObject = async (response: APIResponse): Promise<Record<string, unknown>> => {
    const text = await response.text()
    if (!text) return {}
    try {
        const parsed = JSON.parse(text) as unknown
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { raw: text }
    } catch {
        return { raw: text }
    }
}

export const playCanvasSourceFilesPath = (metahubId: string, projectId: string): string =>
    `/api/v1/metahub/${encodeURIComponent(metahubId)}/playcanvas/editor-compatible/projects/${encodeURIComponent(projectId)}/sourcefiles`

export const playCanvasSourceFilePath = (metahubId: string, projectId: string, sourceFileId: string): string =>
    `${playCanvasSourceFilesPath(metahubId, projectId)}/${encodeURIComponent(sourceFileId)}`

export const sha256Text = (content: string): string => createHash('sha256').update(content).digest('hex')

export const listPlayCanvasSourceFiles = async (
    page: Page,
    config: PlayCanvasEditorCompatibilityConfig,
    metahubId: string,
    projectId: string
): Promise<PlayCanvasSourceFileSummary[]> => {
    const response = await page.request.get(new URL(playCanvasSourceFilesPath(metahubId, projectId), page.url()).toString(), {
        headers: createPlayCanvasCompatibilityAuthHeaders(page, config)
    })
    expect(response.status(), 'PlayCanvas sourcefile list must be available').toBe(200)
    const payload = await readObject(response)
    expect(Array.isArray(payload.items), 'PlayCanvas sourcefile list must return an items array').toBe(true)
    return payload.items as PlayCanvasSourceFileSummary[]
}

export const readPlayCanvasSourceFile = async (
    page: Page,
    config: PlayCanvasEditorCompatibilityConfig,
    metahubId: string,
    projectId: string,
    sourceFileId: string
): Promise<PlayCanvasSourceFileDocument> => {
    const response = await page.request.get(new URL(playCanvasSourceFilePath(metahubId, projectId, sourceFileId), page.url()).toString(), {
        headers: createPlayCanvasCompatibilityAuthHeaders(page, config)
    })
    expect(response.status(), `PlayCanvas sourcefile ${sourceFileId} must be readable`).toBe(200)
    const payload = await readObject(response)
    expect(payload.item, `PlayCanvas sourcefile ${sourceFileId} must return an item`).toEqual(expect.any(Object))
    return payload.item as PlayCanvasSourceFileDocument
}

export const writePlayCanvasSourceFile = async (
    page: Page,
    config: PlayCanvasEditorCompatibilityConfig,
    metahubId: string,
    projectId: string,
    sourceFileId: string,
    input: { requestId: string; path: string; content: string; expectedCurrentChecksum: string | null; name?: string }
): Promise<PlayCanvasSourceFileMutation> => {
    const response = await page.request.put(new URL(playCanvasSourceFilePath(metahubId, projectId, sourceFileId), page.url()).toString(), {
        data: {
            requestId: input.requestId,
            path: input.path,
            content: input.content,
            expectedCurrentChecksum: input.expectedCurrentChecksum,
            ...(input.name ? { name: input.name } : {})
        },
        headers: await createPlayCanvasCompatibilityWriteHeaders(page, config)
    })
    const payload = await readObject(response)
    return { response, payload, item: payload.item as PlayCanvasSourceFileDocument | undefined }
}

export const deletePlayCanvasSourceFile = async (
    page: Page,
    config: PlayCanvasEditorCompatibilityConfig,
    metahubId: string,
    projectId: string,
    sourceFileId: string,
    input: { requestId: string; expectedCurrentChecksum: string }
): Promise<PlayCanvasSourceFileMutation> => {
    const response = await page.request.delete(
        new URL(playCanvasSourceFilePath(metahubId, projectId, sourceFileId), page.url()).toString(),
        {
            data: input,
            headers: await createPlayCanvasCompatibilityWriteHeaders(page, config)
        }
    )
    return { response, payload: await readObject(response) }
}

export const listPlayCanvasScriptAssets = async (
    page: Page,
    metahubId: string,
    projectId: string
): Promise<Array<Record<string, unknown>>> => {
    const response = await page.request.get(
        new URL(
            `/api/v1/metahub/${encodeURIComponent(metahubId)}/playcanvas/projects/${encodeURIComponent(projectId)}/script-assets`,
            page.url()
        ).toString()
    )
    expect(response.status(), 'PlayCanvas script asset list must be available').toBe(200)
    const payload = await readObject(response)
    expect(Array.isArray(payload.items), 'PlayCanvas script asset list must return an items array').toBe(true)
    return payload.items as Array<Record<string, unknown>>
}

export const listPlayCanvasCompatibilityAssets = async (
    page: Page,
    config: PlayCanvasEditorCompatibilityConfig
): Promise<Array<Record<string, unknown>>> => {
    expect(config.endpoints?.assets, 'Compatibility config must expose the assets endpoint').toEqual(expect.any(String))
    const response = await page.request.get(new URL(String(config.endpoints?.assets), page.url()).toString(), {
        headers: createPlayCanvasCompatibilityAuthHeaders(page, config)
    })
    expect(response.status(), 'PlayCanvas compatibility asset list must be available').toBe(200)
    const payload = await readObject(response)
    expect(Array.isArray(payload.items), 'PlayCanvas compatibility asset list must return an items array').toBe(true)
    return payload.items as Array<Record<string, unknown>>
}

/** Writes the linked script mirror directly so the sourcefile transaction must fail closed and roll back. */
export const writePlayCanvasAssetFileForDrift = async (
    page: Page,
    config: PlayCanvasEditorCompatibilityConfig,
    metahubId: string,
    projectId: string,
    assetId: string,
    input: { sourcePath: string; content: string; expectedCurrentChecksum: string }
): Promise<void> => {
    const csrfResponse = await page.request.get(new URL(config.csrf?.tokenUrl ?? '/api/v1/auth/csrf', page.url()).toString())
    expect(csrfResponse.status(), 'Asset drift fixture must obtain a CSRF token').toBe(200)
    const csrfPayload = await readObject(csrfResponse)
    const csrfToken = csrfPayload.token ?? csrfPayload.csrfToken ?? (csrfPayload.item as { token?: unknown } | undefined)?.token
    expect(csrfToken, 'Asset drift fixture must receive a CSRF token').toEqual(expect.any(String))
    const response = await page.request.put(
        new URL(
            `/api/v1/metahub/${encodeURIComponent(metahubId)}/playcanvas/projects/${encodeURIComponent(
                projectId
            )}/assets/${encodeURIComponent(assetId)}/file?sourcePath=${encodeURIComponent(input.sourcePath)}`,
            page.url()
        ).toString(),
        {
            data: {
                sourcePath: input.sourcePath,
                contentBase64: Buffer.from(input.content, 'utf8').toString('base64'),
                expectedChecksum: null,
                expectedCurrentChecksum: input.expectedCurrentChecksum,
                mime: 'text/javascript'
            },
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Origin: new URL(page.url()).origin,
                Referer: page.url(),
                [String(config.csrf?.headerName)]: String(csrfToken)
            }
        }
    )
    expect(response.status(), 'Linked script mirror drift fixture must be written').toBe(200)
}
