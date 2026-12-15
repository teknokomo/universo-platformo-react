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
    }, 10_000)

    it('runs the caller disposer once when the application surface unmounts', () => {
        const dispose = vi.fn()
        const { unmount } = render(<PlayCanvasApplicationRuntime labels={labels} onMount={() => dispose} />)

        unmount()
        expect(dispose).toHaveBeenCalledTimes(1)
    })

    it('constrains the viewport and stacks navigation and panel on narrow screens', () => {
        const styles = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8')

        expect(styles).toMatch(/max-inline-size:\s*100vw/)
        expect(styles).toMatch(/overflow:\s*hidden/)
        expect(styles).toMatch(/@media\s*\(max-width:\s*48rem\)/)
        expect(styles).toMatch(/display:\s*flex/)
        expect(styles).toMatch(/flex:\s*1 1 0/)
        expect(styles).toMatch(/flex-direction:\s*column/)
        expect(styles).toMatch(/max-block-size:\s*min\(38dvh, 24rem\)/)
    })
})
