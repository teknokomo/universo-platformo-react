import type { Page } from '@playwright/test'
import { PNG } from 'pngjs'

export const MMOOMM_EDITOR_ENTITY_NAMES = ['MMOOMM Ship', 'MMOOMM Station'] as const

export type MmoommEditorProjectionEvidence = {
    width: number
    height: number
    x: number
    y: number
    z: number
    visible: boolean
    bounds?: {
        minX: number
        minY: number
        maxX: number
        maxY: number
        visibleCornerCount: number
    }
}

export type MmoommEditorMeshPixelEvidence = {
    pngWidth: number
    pngHeight: number
    sampleCount: number
    lightPixelCount: number
    foregroundPixelCount: number
    colorBuckets: number
    bounds: NonNullable<MmoommEditorProjectionEvidence['bounds']>
}

const toPngCoordinate = (value: number, sourceSize: number, targetSize: number) => {
    if (sourceSize <= 0 || targetSize <= 0) return 0
    return Math.max(0, Math.min(targetSize - 1, Math.round((value / sourceSize) * (targetSize - 1))))
}

export const readMeshPixelsFromCanvasScreenshot = (
    screenshot: Buffer,
    projection: MmoommEditorProjectionEvidence,
    label: string
): MmoommEditorMeshPixelEvidence => {
    if (!projection.bounds) {
        throw new Error(`${label} projection bounds are not available`)
    }

    const png = PNG.sync.read(screenshot)
    const x1 = toPngCoordinate(projection.bounds.minX, projection.width, png.width)
    const x2 = toPngCoordinate(projection.bounds.maxX, projection.width, png.width)
    const y1 = toPngCoordinate(projection.bounds.minY, projection.height, png.height)
    const y2 = toPngCoordinate(projection.bounds.maxY, projection.height, png.height)
    const minX = Math.min(x1, x2)
    const maxX = Math.max(x1, x2)
    const minY = Math.min(y1, y2)
    const maxY = Math.max(y1, y2)
    const width = Math.max(1, maxX - minX + 1)
    const height = Math.max(1, maxY - minY + 1)
    const sampleStepX = Math.max(1, Math.floor(width / 18))
    const sampleStepY = Math.max(1, Math.floor(height / 18))
    const buckets = new Set<string>()
    let sampleCount = 0
    let lightPixelCount = 0
    let foregroundPixelCount = 0

    for (let y = minY; y <= maxY; y += sampleStepY) {
        for (let x = minX; x <= maxX; x += sampleStepX) {
            const index = (y * png.width + x) * 4
            const alpha = png.data[index + 3] ?? 0
            if (alpha < 16) continue
            const red = png.data[index] ?? 0
            const green = png.data[index + 1] ?? 0
            const blue = png.data[index + 2] ?? 0
            const maxChannel = Math.max(red, green, blue)
            const minChannel = Math.min(red, green, blue)
            const chroma = maxChannel - minChannel
            sampleCount += 1
            buckets.add(`${Math.floor(red / 24)}:${Math.floor(green / 24)}:${Math.floor(blue / 24)}`)
            if (red >= 105 && green >= 105 && blue >= 105) {
                lightPixelCount += 1
            }
            if ((red >= 90 && green >= 90 && blue >= 90) || (maxChannel >= 68 && chroma >= 22)) {
                foregroundPixelCount += 1
            }
        }
    }

    return {
        pngWidth: png.width,
        pngHeight: png.height,
        sampleCount,
        lightPixelCount,
        foregroundPixelCount,
        colorBuckets: buckets.size,
        bounds: projection.bounds
    }
}

export const readMmoommEditorProjectionEvidence = async (page: Page, entityNames: readonly string[] = MMOOMM_EDITOR_ENTITY_NAMES) => {
    const editorFrame = page.frameLocator('iframe[data-testid="playcanvas-editor-frame"]')
    return editorFrame.locator('body').evaluate((_, entityNames) => {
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
                          getPosition?: () => { x?: number; y?: number; z?: number }
                          getLocalScale?: () => { x?: number; y?: number; z?: number }
                      } | null
                  }
              }
            | null
            | undefined
        const cameraEntity = editor?.call?.('camera:current') as
            | { camera?: { worldToScreen?: (position: unknown) => { x?: number; y?: number; z?: number } } }
            | null
            | undefined
        const width = Number(app?.graphicsDevice?.width ?? 0)
        const height = Number(app?.graphicsDevice?.height ?? 0)
        const readProjection = (name: string): MmoommEditorProjectionEvidence => {
            const entity = app?.root?.findByName?.(name)
            const position = entity?.getPosition?.()
            const scale = entity?.getLocalScale?.()
            const projected = position ? cameraEntity?.camera?.worldToScreen?.(position) : null
            const x = Number(projected?.x ?? Number.NaN)
            const y = Number(projected?.y ?? Number.NaN)
            const z = Number(projected?.z ?? Number.NaN)
            const corners =
                position && scale
                    ? [-0.5, 0.5].flatMap((dx) =>
                          [-0.5, 0.5].flatMap((dy) =>
                              [-0.5, 0.5].map((dz) => ({
                                  x: Number(position.x ?? 0) + Number(scale.x ?? 1) * dx,
                                  y: Number(position.y ?? 0) + Number(scale.y ?? 1) * dy,
                                  z: Number(position.z ?? 0) + Number(scale.z ?? 1) * dz
                              }))
                          )
                      )
                    : []
            const projectedCorners = corners
                .map((corner) => cameraEntity?.camera?.worldToScreen?.(corner))
                .map((corner) => ({
                    x: Number(corner?.x ?? Number.NaN),
                    y: Number(corner?.y ?? Number.NaN),
                    z: Number(corner?.z ?? Number.NaN)
                }))
                .filter((corner) => Number.isFinite(corner.x) && Number.isFinite(corner.y) && Number.isFinite(corner.z))
            const visibleCornerCount = projectedCorners.filter(
                (corner) => corner.x >= 0 && corner.x <= width && corner.y >= 0 && corner.y <= height
            ).length
            const rawBounds =
                projectedCorners.length > 0
                    ? {
                          minX: Math.min(...projectedCorners.map((corner) => corner.x)),
                          minY: Math.min(...projectedCorners.map((corner) => corner.y)),
                          maxX: Math.max(...projectedCorners.map((corner) => corner.x)),
                          maxY: Math.max(...projectedCorners.map((corner) => corner.y))
                      }
                    : undefined
            const intersectsViewport =
                rawBounds !== undefined &&
                width > 0 &&
                height > 0 &&
                rawBounds.maxX >= 0 &&
                rawBounds.minX <= width &&
                rawBounds.maxY >= 0 &&
                rawBounds.minY <= height
            const bounds =
                rawBounds !== undefined && intersectsViewport
                    ? {
                          minX: Math.max(0, rawBounds.minX),
                          minY: Math.max(0, rawBounds.minY),
                          maxX: Math.min(width, rawBounds.maxX),
                          maxY: Math.min(height, rawBounds.maxY),
                          visibleCornerCount
                      }
                    : undefined
            return {
                width,
                height,
                x,
                y,
                z,
                ...(bounds ? { bounds } : {}),
                visible:
                    width > 0 &&
                    height > 0 &&
                    Number.isFinite(x) &&
                    Number.isFinite(y) &&
                    Number.isFinite(z) &&
                    z > 0 &&
                    x >= 0 &&
                    x <= width &&
                    y >= 0 &&
                    y <= height
            }
        }
        editor?.call?.('viewport:render')
        return Object.fromEntries(entityNames.map((name) => [name, readProjection(name)]))
    }, entityNames)
}
