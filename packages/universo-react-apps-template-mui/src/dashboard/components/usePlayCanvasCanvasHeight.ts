import { useEffect, useState, type RefObject } from 'react'
import type { PlayCanvasWidgetViewModel } from '@universo-react/playcanvas-host'

interface UsePlayCanvasCanvasHeightOptions {
    widgetRef: RefObject<HTMLDivElement | null>
    containerRef: RefObject<HTMLDivElement | null>
    heightMode: string
    minHeight: number
    sceneReady: boolean
    error: string | null
    ready: boolean
    viewModel: PlayCanvasWidgetViewModel
    language: string
}

export type PlayCanvasCanvasHeight = number | string | { xs: string; md: string }

export function usePlayCanvasCanvasHeight({
    widgetRef,
    containerRef,
    heightMode,
    minHeight,
    sceneReady,
    error,
    ready,
    viewModel,
    language
}: UsePlayCanvasCanvasHeightOptions): PlayCanvasCanvasHeight {
    const [measuredCanvasHeight, setMeasuredCanvasHeight] = useState<number | null>(null)

    useEffect(() => {
        if (heightMode !== 'fitViewport' || !sceneReady) {
            setMeasuredCanvasHeight(null)
            return undefined
        }

        const updateMeasuredHeight = () => {
            const container = containerRef.current
            if (!container) return
            const rect = container.getBoundingClientRect()
            const viewportHeight = Math.min(
                window.visualViewport?.height ?? window.innerHeight,
                document.documentElement.clientHeight || window.innerHeight
            )
            const viewportWidth = Math.min(
                window.visualViewport?.width ?? window.innerWidth,
                document.documentElement.clientWidth || window.innerWidth
            )
            // Match the runtime main Stack bottom padding and avoid a page overflow.
            const bottomGap = viewportWidth < 600 ? 19 : 24
            const availableHeight = Math.max(1, viewportHeight - rect.top - bottomGap)
            const nextHeight = Math.floor(Math.min(1200, availableHeight))
            setMeasuredCanvasHeight((current) => (current === nextHeight ? current : nextHeight))
        }

        updateMeasuredHeight()
        window.addEventListener('resize', updateMeasuredHeight)
        window.visualViewport?.addEventListener('resize', updateMeasuredHeight)
        const observer = new ResizeObserver(updateMeasuredHeight)
        const container = containerRef.current
        const widget = widgetRef.current
        if (container) {
            observer.observe(container)
        }
        if (widget && widget !== container) {
            observer.observe(widget)
        }
        return () => {
            window.removeEventListener('resize', updateMeasuredHeight)
            window.visualViewport?.removeEventListener('resize', updateMeasuredHeight)
            observer.disconnect()
        }
    }, [
        error,
        minHeight,
        ready,
        viewModel.participants.total,
        viewModel.status.id,
        viewModel.showViewOnly,
        sceneReady,
        heightMode,
        language,
        containerRef,
        widgetRef
    ])

    return heightMode === 'fitViewport'
        ? measuredCanvasHeight ?? {
              xs: 'clamp(320px, calc(100dvh - 220px), 1200px)',
              md: `clamp(${minHeight}px, calc(100dvh - 180px), 1200px)`
          }
        : minHeight
}
