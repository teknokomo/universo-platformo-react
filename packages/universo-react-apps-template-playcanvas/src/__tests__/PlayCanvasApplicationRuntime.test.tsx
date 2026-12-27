import { readFileSync } from 'node:fs'
import path from 'node:path'

import '@testing-library/jest-dom/vitest'

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PlayCanvasApplicationRuntime } from '../PlayCanvasApplicationRuntime'
import type { PlayCanvasApplicationRuntimeProps, PlayCanvasRuntimeLabels } from '../types'

const labels: PlayCanvasRuntimeLabels = {
    toolbar: 'Application toolbar',
    navigation: 'Application navigation',
    panel: 'Application panel',
    overlay: 'Application overlay',
    status: 'Application status',
    viewport: '3D scene',
    canvas: '3D scene canvas',
    fullscreen: 'Toggle fullscreen'
}

afterEach(() => cleanup())

describe('PlayCanvasApplicationRuntime', () => {
    it('exposes labeled semantic slots and exactly one canvas without an MUI shell', () => {
        const mountedSlots = vi.fn<PlayCanvasApplicationRuntimeProps['onMount']>(() => vi.fn())
        const { container, getByRole } = render(<PlayCanvasApplicationRuntime labels={labels} onMount={mountedSlots} />)

        expect(getByRole('toolbar', { name: labels.toolbar })).toBeInTheDocument()
        expect(getByRole('navigation', { name: labels.navigation })).toBeInTheDocument()
        expect(getByRole('complementary', { name: labels.panel })).toBeInTheDocument()
        expect(getByRole('region', { name: labels.overlay })).toBeInTheDocument()
        expect(getByRole('status', { name: labels.status })).toBeInTheDocument()
        expect(getByRole('region', { name: labels.viewport })).toBeInTheDocument()
        expect(getByRole('img', { name: labels.canvas })).toBeInTheDocument()
        expect(container.querySelectorAll('canvas')).toHaveLength(1)
        expect(container.querySelector('[class*="Mui"]')).toBeNull()
        expect(container.querySelectorAll('[data-playcanvas-runtime]')).toHaveLength(1)
        expect(mountedSlots).toHaveBeenCalledTimes(1)

        const slots = mountedSlots.mock.calls[0]?.[0]
        expect(slots).toMatchObject({
            root: container.querySelector('[data-playcanvas-runtime]'),
            toolbar: getByRole('toolbar', { name: labels.toolbar }),
            navigation: getByRole('navigation', { name: labels.navigation }),
            panel: getByRole('complementary', { name: labels.panel }),
            overlay: getByRole('region', { name: labels.overlay }),
            status: getByRole('status', { name: labels.status }),
            viewport: getByRole('region', { name: labels.viewport }),
            canvas: getByRole('img', { name: labels.canvas })
        })
        expect(
            getByRole('navigation', { name: labels.navigation }).querySelector('[data-playcanvas-runtime-utilities]')
        ).toBeInTheDocument()
    }, 10_000)

    it('runs the caller disposer once when the application surface unmounts', () => {
        const dispose = vi.fn()
        const { unmount } = render(<PlayCanvasApplicationRuntime labels={labels} onMount={() => dispose} />)

        unmount()
        expect(dispose).toHaveBeenCalledTimes(1)
    })

    it('constrains the viewport and stacks navigation and panel on narrow screens', () => {
        const styles = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8')

        expect(styles).toMatch(/\.playcanvasApplicationRuntime\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime\[data-fullscreen-fallback='true'\]\s*\{[^}]*z-index:\s*2147483000;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__workspace\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__viewport\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__canvas\s*\{[^}]*inline-size:\s*100%;[^}]*block-size:\s*100%;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__toolbar\s*\{[^}]*display:\s*none;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__status\s*\{[^}]*display:\s*none;/s)
        expect(styles).toMatch(
            /\.playcanvasApplicationRuntime__productUi\[data-product-ui='mmoomm'\]\s*\{[^}]*inset:\s*0;[^}]*pointer-events:\s*none;/s
        )
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__navigation\s*\{[^}]*inline-size:\s*4\.5rem;[^}]*pointer-events:\s*none;/s)
        expect(styles).toMatch(/\.playcanvasApplicationRuntime__navigationUtilities\s*\{[^}]*inset-block-end:/s)
        expect(styles).toMatch(
            /\.playcanvasApplicationRuntime__return\s*\{[^}]*background:\s*var\(--playcanvas-runtime-return-background\);/s
        )
        expect(styles).toMatch(/--playcanvas-runtime-return-background:\s*rgb\(244 246 248 \/ 96%\)/)
        expect(styles).toMatch(
            /\.playcanvasApplicationRuntime__productUi\[data-product-ui='mmoomm'\]\s*>\s*\.mmoomm-browser-ui\s*\{[^}]*min-block-size:\s*0;/s
        )
        expect(styles).toMatch(/overflow:\s*hidden/)
        expect(styles).toMatch(/@media\s*\(max-width:\s*48rem\)/)
        expect(styles).toMatch(
            /\.playcanvasApplicationRuntime__navigation,\s*\.playcanvasApplicationRuntime__panel\s*\{[^}]*position:\s*absolute;/s
        )
        expect(styles).toMatch(/max-block-size:\s*min\(38dvh, 24rem\)/)
    })
})
