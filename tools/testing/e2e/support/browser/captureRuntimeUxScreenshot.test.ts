import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PNG } from 'pngjs'
import { assertRuntimeUxScreenshotPixels, runtimeUxScreenshotFilename } from './captureRuntimeUxScreenshot.ts'

const pngBuffer = (colors: Array<[number, number, number, number]>): Buffer => {
    const image = new PNG({ width: 320, height: 240 })
    for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
            const offset = (y * image.width + x) * 4
            const color = colors[(Math.floor(x / 80) + Math.floor(y / 60)) % colors.length]
            image.data[offset] = color[0]
            image.data[offset + 1] = color[1]
            image.data[offset + 2] = color[2]
            image.data[offset + 3] = color[3]
        }
    }
    return PNG.sync.write(image)
}

describe('runtime UX screenshot filenames', () => {
    it('creates portable deterministic names with locale, theme and viewport', () => {
        assert.equal(
            runtimeUxScreenshotFilename({
                label: 'MMOOMM Space / PlayCanvas Runtime',
                locale: 'ru',
                theme: 'dark',
                viewport: { width: 390, height: 844 }
            }),
            'mmoomm-space-playcanvas-runtime-ru-dark-390x844'
        )
    })

    it('replaces path separators and unsafe punctuation', () => {
        const filename = runtimeUxScreenshotFilename({
            label: '../Runtime\\Proof',
            locale: 'en',
            theme: 'light',
            viewport: { width: 1920, height: 1080 }
        })
        assert.equal(filename.includes('/'), false)
        assert.equal(filename.includes('\\'), false)
        assert.equal(filename.includes('..'), false)
    })

    it('accepts viewport-sized painted UI with meaningful color variation', () => {
        const evidence = assertRuntimeUxScreenshotPixels(
            pngBuffer([
                [10, 20, 30, 255],
                [240, 240, 240, 255],
                [20, 180, 220, 255],
                [220, 80, 160, 255],
                [80, 220, 120, 255],
                [220, 180, 40, 255],
                [120, 80, 220, 255],
                [40, 120, 180, 255]
            ]),
            { width: 320, height: 240 },
            'painted UI fixture'
        )
        assert.equal(evidence.width, 320)
        assert.equal(evidence.height, 240)
        assert.ok(evidence.opaquePixels > 20)
        assert.ok(evidence.colorBuckets > 4)
    })

    it('rejects a blank screenshot instead of treating its hash as evidence', () => {
        assert.throws(
            () => assertRuntimeUxScreenshotPixels(pngBuffer([[0, 0, 0, 255]]), { width: 320, height: 240 }, 'blank UI fixture'),
            /toBeGreaterThan/
        )
    })
})
