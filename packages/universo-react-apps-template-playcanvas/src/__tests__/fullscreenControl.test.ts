import '@testing-library/jest-dom/vitest'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { mountFullscreenControl } from '../fullscreenControl'
import { toggleFullscreen } from '../fullscreen'

afterEach(() => {
    document.body.replaceChildren()
})

describe('fullscreen control', () => {
    it('keeps a semantic native button when PCUI fails to load and toggles the CSS fallback', async () => {
        const root = document.createElement('div')
        const host = document.createElement('div')
        document.body.append(root, host)

        const control = mountFullscreenControl(host, {
            label: 'Toggle fullscreen',
            isPressed: () => root.dataset.fullscreenFallback === 'true',
            onActivate: () => toggleFullscreen(root),
            loadPcuiButton: async () => {
                throw new Error('PCUI unavailable')
            }
        })

        await Promise.resolve()
        const button = host.querySelector('button')
        expect(button).not.toBeNull()
        expect(button).toHaveAccessibleName('Toggle fullscreen')
        expect(button).toHaveAttribute('title', 'Toggle fullscreen')
        expect(button).toHaveAttribute('data-tooltip', 'Toggle fullscreen')
        expect(button?.textContent).toBe('⛶')
        button?.click()
        await vi.waitFor(() => expect(root.dataset.fullscreenFallback).toBe('true'))
        expect(button).toHaveAttribute('aria-pressed', 'true')

        button?.click()
        await vi.waitFor(() => expect(root.dataset.fullscreenFallback).toBeUndefined())
        expect(button).toHaveAttribute('aria-pressed', 'false')

        control.dispose()
        control.dispose()
        expect(host).toBeEmptyDOMElement()
    })

    it('mounts a keyboard-accessible PCUI control and destroys it on disposal', async () => {
        const host = document.createElement('div')
        document.body.append(host)
        const dom = document.createElement('div')
        const destroy = vi.fn()
        const onActivate = vi.fn()
        const control = mountFullscreenControl(host, {
            label: 'Toggle fullscreen',
            isPressed: () => false,
            onActivate,
            loadPcuiButton: async () => ({ dom, destroy })
        })

        await vi.waitFor(() => expect(host.firstElementChild).toBe(dom))
        expect(dom).toHaveAttribute('role', 'button')
        expect(dom).toHaveAttribute('tabindex', '0')
        expect(dom).toHaveAccessibleName('Toggle fullscreen')
        expect(dom).toHaveAttribute('title', 'Toggle fullscreen')
        expect(dom).toHaveAttribute('data-tooltip', 'Toggle fullscreen')
        dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        expect(onActivate).toHaveBeenCalledTimes(1)

        control.dispose()
        expect(destroy).toHaveBeenCalledTimes(1)
        expect(host).toBeEmptyDOMElement()
    })

    it('mounts the installed PCUI DOM Button API', async () => {
        const host = document.createElement('div')
        document.body.append(host)
        const control = mountFullscreenControl(host, {
            label: 'Toggle fullscreen',
            isPressed: () => false,
            onActivate: vi.fn()
        })

        await vi.waitFor(() => expect(host.querySelector('.pcui-button')).not.toBeNull())
        expect(host.querySelector('button')).toHaveAccessibleName('Toggle fullscreen')
        control.dispose()
    })

    it('falls back when the browser Fullscreen API is absent or rejects activation', async () => {
        const root = document.createElement('div')
        await toggleFullscreen(root)
        expect(root.dataset.fullscreenFallback).toBe('true')

        await toggleFullscreen(root)
        expect(root.dataset.fullscreenFallback).toBeUndefined()

        Object.defineProperty(root, 'requestFullscreen', {
            configurable: true,
            value: vi.fn().mockRejectedValue(new Error('Fullscreen permission denied'))
        })
        await toggleFullscreen(root)
        expect(root.dataset.fullscreenFallback).toBe('true')
    })

    it('requests browser fullscreen only after the accessible control is activated', async () => {
        const root = document.createElement('div')
        const host = document.createElement('div')
        document.body.append(root, host)
        const requestFullscreen = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(root, 'requestFullscreen', { configurable: true, value: requestFullscreen })

        const control = mountFullscreenControl(host, {
            label: 'Toggle fullscreen',
            isPressed: () => false,
            onActivate: () => toggleFullscreen(root),
            loadPcuiButton: async () => {
                throw new Error('Keep the semantic fallback button')
            }
        })

        await Promise.resolve()
        host.querySelector('button')?.click()
        await vi.waitFor(() => expect(requestFullscreen).toHaveBeenCalledTimes(1))
        expect(root.dataset.fullscreenFallback).toBeUndefined()
        control.dispose()
    })
})
