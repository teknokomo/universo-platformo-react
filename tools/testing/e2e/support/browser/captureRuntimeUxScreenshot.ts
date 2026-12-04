import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { expect } from '@playwright/test'
import { PNG } from 'pngjs'
import type { Page, TestInfo } from '@playwright/test'

export type RuntimeUxScreenshotPixelEvidence = {
    width: number
    height: number
    opaquePixels: number
    colorBuckets: number
}

export type RuntimeUxScreenshotEvidence = {
    locale: string
    theme: string
    viewport: { width: number; height: number }
    artifactPath: string
    sha256: string
    pixels: RuntimeUxScreenshotPixelEvidence
}

export const assertRuntimeUxScreenshotPixels = (
    buffer: Buffer,
    viewport: { width: number; height: number },
    label: string
): RuntimeUxScreenshotPixelEvidence => {
    const image = PNG.sync.read(buffer)
    expect(image.width, `${label} screenshot width must cover the viewport`).toBeGreaterThanOrEqual(viewport.width - 1)
    expect(image.height, `${label} screenshot height must cover the viewport`).toBeGreaterThanOrEqual(viewport.height - 1)
    const colorBuckets = new Set<string>()
    let opaquePixels = 0
    const stepX = Math.max(1, Math.floor(image.width / 128))
    const stepY = Math.max(1, Math.floor(image.height / 128))
    for (let y = 0; y < image.height; y += stepY) {
        for (let x = 0; x < image.width; x += stepX) {
            const offset = (y * image.width + x) * 4
            if ((image.data[offset + 3] ?? 0) < 20) continue
            opaquePixels += 1
            colorBuckets.add(`${image.data[offset] >> 4}:${image.data[offset + 1] >> 4}:${image.data[offset + 2] >> 4}`)
        }
    }
    expect(opaquePixels, `${label} screenshot must contain visible painted pixels`).toBeGreaterThan(20)
    expect(colorBuckets.size, `${label} screenshot must contain meaningful color variation`).toBeGreaterThan(4)
    return { width: image.width, height: image.height, opaquePixels, colorBuckets: colorBuckets.size }
}

const safeSegment = (value: string): string =>
    value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/gu, '-')
        .replace(/\.{2,}/gu, '-')
        .replace(/^-+|-+$/gu, '') || 'runtime'

export const runtimeUxScreenshotFilename = (input: {
    label: string
    locale: string
    theme: string
    viewport: { width: number; height: number }
}): string => [input.label, input.locale, input.theme, `${input.viewport.width}x${input.viewport.height}`].map(safeSegment).join('-')

export const captureRuntimeUxScreenshot = async (input: {
    page: Page
    testInfo: TestInfo
    outputDirectory: string
    label: string
    locale: string
    theme: string
    viewport: { width: number; height: number }
}): Promise<RuntimeUxScreenshotEvidence> => {
    const filename = runtimeUxScreenshotFilename(input)
    const artifactPath = path.join(input.outputDirectory, `${filename}.png`)
    await fs.mkdir(input.outputDirectory, { recursive: true })
    await input.page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            })
    )
    const buffer = await input.page.screenshot({
        path: artifactPath,
        fullPage: true,
        animations: 'disabled',
        caret: 'hide'
    })
    const pixels = assertRuntimeUxScreenshotPixels(buffer, input.viewport, filename)
    await input.testInfo.attach(filename, { body: buffer, contentType: 'image/png' })
    return {
        locale: input.locale,
        theme: input.theme,
        viewport: { ...input.viewport },
        artifactPath: artifactPath.split(path.sep).join('/'),
        sha256: createHash('sha256').update(buffer).digest('hex'),
        pixels
    }
}
