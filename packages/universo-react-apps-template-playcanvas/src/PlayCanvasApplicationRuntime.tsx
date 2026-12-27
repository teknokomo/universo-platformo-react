import { useEffect, useLayoutEffect, useRef } from 'react'

import { mountFullscreenControl } from './fullscreenControl'
import { isFullscreenActive, toggleFullscreen } from './fullscreen'
import type { PlayCanvasApplicationRuntimeProps, PlayCanvasApplicationSlots } from './types'
import './styles.css'

export function PlayCanvasApplicationRuntime({ labels, onMount }: PlayCanvasApplicationRuntimeProps) {
    const rootRef = useRef<HTMLDivElement>(null)
    const toolbarRef = useRef<HTMLDivElement>(null)
    const fullscreenControlRef = useRef<HTMLDivElement>(null)
    const navigationRef = useRef<HTMLElement>(null)
    const panelRef = useRef<HTMLElement>(null)
    const overlayRef = useRef<HTMLDivElement>(null)
    const statusRef = useRef<HTMLDivElement>(null)
    const viewportRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)

    useLayoutEffect(() => {
        const root = rootRef.current
        const toolbar = toolbarRef.current
        const navigation = navigationRef.current
        const panel = panelRef.current
        const overlay = overlayRef.current
        const status = statusRef.current
        const viewport = viewportRef.current
        const canvas = canvasRef.current

        if (!root || !toolbar || !navigation || !panel || !overlay || !status || !viewport || !canvas) return

        const slots: PlayCanvasApplicationSlots = {
            root,
            toolbar,
            navigation,
            panel,
            overlay,
            status,
            viewport,
            canvas
        }
        const disposeMount = onMount(slots)
        let disposed = false

        return () => {
            if (disposed) return
            disposed = true
            disposeMount()
        }
    }, [onMount])

    useEffect(() => {
        const root = rootRef.current
        const controlHost = fullscreenControlRef.current
        if (!root || !controlHost) return

        const control = mountFullscreenControl(controlHost, {
            label: labels.fullscreen,
            isPressed: () => isFullscreenActive(root),
            onActivate: () => toggleFullscreen(root)
        })
        const syncFullscreenState = () => control.refresh()
        root.ownerDocument.addEventListener('fullscreenchange', syncFullscreenState)

        return () => {
            root.ownerDocument.removeEventListener('fullscreenchange', syncFullscreenState)
            control.dispose()
        }
    }, [labels.fullscreen])

    return (
        <div ref={rootRef} className='playcanvasApplicationRuntime' data-playcanvas-runtime>
            <div
                ref={toolbarRef}
                className='playcanvasApplicationRuntime__toolbar'
                role='toolbar'
                aria-label={labels.toolbar}
                data-slot='toolbar'
            ></div>
            <div className='playcanvasApplicationRuntime__workspace'>
                <nav
                    ref={navigationRef}
                    className='playcanvasApplicationRuntime__navigation'
                    aria-label={labels.navigation}
                    data-slot='navigation'
                >
                    <div className='playcanvasApplicationRuntime__navigationUtilities' data-playcanvas-runtime-utilities>
                        <div ref={fullscreenControlRef} className='playcanvasApplicationRuntime__fullscreenControl' />
                    </div>
                </nav>
                <div
                    ref={viewportRef}
                    className='playcanvasApplicationRuntime__viewport'
                    role='region'
                    aria-label={labels.viewport}
                    data-slot='viewport'
                >
                    <canvas
                        ref={canvasRef}
                        className='playcanvasApplicationRuntime__canvas'
                        role='img'
                        aria-label={labels.canvas}
                        tabIndex={0}
                    />
                </div>
                <aside ref={panelRef} className='playcanvasApplicationRuntime__panel' aria-label={labels.panel} data-slot='panel' />
            </div>
            <div
                ref={overlayRef}
                className='playcanvasApplicationRuntime__overlay'
                role='region'
                aria-label={labels.overlay}
                data-slot='overlay'
            />
            <div
                ref={statusRef}
                className='playcanvasApplicationRuntime__status'
                role='status'
                aria-label={labels.status}
                aria-live='polite'
                data-slot='status'
            />
        </div>
    )
}
