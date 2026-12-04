import '@testing-library/jest-dom'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// happy-dom reports zero-size element boxes, so MUI X DataGrid row virtualization
// measures a zero-height viewport and renders no row elements (the interpretation
// network table-view suites went rowless after a virtualizer dependency bump).
// Report a fixed usable viewport on observe so virtualized lists lay out normally.
class TestingResizeObserver {
    private callback: ResizeObserverCallback

    constructor(callback: ResizeObserverCallback) {
        this.callback = callback
    }

    observe(target: Element): void {
        const contentRect = {
            x: 0,
            y: 0,
            width: 1200,
            height: 800,
            top: 0,
            left: 0,
            right: 1200,
            bottom: 800,
            toJSON: () => ({})
        } as DOMRectReadOnly
        const entry = {
            target,
            contentRect,
            borderBoxSize: [{ inlineSize: 1200, blockSize: 800 }],
            contentBoxSize: [{ inlineSize: 1200, blockSize: 800 }],
            devicePixelContentBoxSize: [{ inlineSize: 1200, blockSize: 800 }]
        } as unknown as ResizeObserverEntry
        this.callback([entry], this as unknown as ResizeObserver)
    }

    unobserve(): void {
        // No-op: the fixed-size observation never changes.
    }

    disconnect(): void {
        // No-op: nothing to release.
    }
}

if (typeof globalThis.ResizeObserver === 'undefined' || process.env.VITEST_FIXED_RESIZE_OBSERVER !== 'false') {
    ;(globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
        TestingResizeObserver as unknown as typeof ResizeObserver
}

afterEach(() => {
    cleanup()
})
