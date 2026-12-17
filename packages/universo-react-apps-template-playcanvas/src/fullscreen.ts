export function isFullscreenActive(root: HTMLElement): boolean {
    return root.ownerDocument.fullscreenElement === root || root.dataset.fullscreenFallback === 'true'
}

export async function toggleFullscreen(root: HTMLElement): Promise<void> {
    const document = root.ownerDocument

    if (root.dataset.fullscreenFallback === 'true') {
        delete root.dataset.fullscreenFallback
        return
    }

    if (document.fullscreenElement === root) {
        if (!document.exitFullscreen) return
        try {
            await document.exitFullscreen()
        } catch {
            // Keep the current fullscreen state when the browser refuses to exit it.
        }
        return
    }

    if (typeof root.requestFullscreen === 'function') {
        try {
            await root.requestFullscreen()
            return
        } catch {
            // The CSS viewport fallback remains available when browser fullscreen is denied.
        }
    }

    root.dataset.fullscreenFallback = 'true'
}
