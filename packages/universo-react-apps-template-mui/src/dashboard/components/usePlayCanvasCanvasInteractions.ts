import { useCallback, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import type { PlayCanvasWidgetControllerInput, PlayCanvasWidgetController } from '@universo-react/playcanvas-host'

interface UsePlayCanvasCanvasInteractionsOptions {
    controller: PlayCanvasWidgetController | null
}

export function usePlayCanvasCanvasInteractions({ controller }: UsePlayCanvasCanvasInteractionsOptions) {
    const dragRef = useRef<{ x: number; y: number } | null>(null)
    const capturedPointerIdRef = useRef<number | null>(null)
    const draggedRef = useRef(false)

    const dispatch = useCallback((input: PlayCanvasWidgetControllerInput): void => controller?.dispatch(input), [controller])

    const releaseCapturedPointer = (canvas: HTMLCanvasElement | null): void => {
        const pointerId = capturedPointerIdRef.current
        if (canvas && pointerId !== null && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId)
        if (canvas) canvas.dataset.pointerCaptured = 'false'
        capturedPointerIdRef.current = null
    }

    const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
        event.currentTarget.setPointerCapture(event.pointerId)
        capturedPointerIdRef.current = event.pointerId
        event.currentTarget.dataset.pointerCaptured = 'true'
        draggedRef.current = false
        dragRef.current = { x: event.clientX, y: event.clientY }
    }

    const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>): void => {
        if (event.buttons === 0) {
            dispatch({ type: 'canvas', gesture: 'hover', clientX: event.clientX, clientY: event.clientY })
            return
        }
        if (!dragRef.current || event.buttons !== 1) return
        const deltaX = event.clientX - dragRef.current.x
        const deltaY = event.clientY - dragRef.current.y
        if (Math.abs(deltaX) + Math.abs(deltaY) > 5) draggedRef.current = true
        dragRef.current = { x: event.clientX, y: event.clientY }
        dispatch({ type: 'camera-drag', deltaX, deltaY })
    }

    const handlePointerUp = (event: PointerEvent<HTMLCanvasElement>): void => {
        releaseCapturedPointer(event.currentTarget)
        dragRef.current = null
    }

    const handlePointerCancel = (event: PointerEvent<HTMLCanvasElement>): void => {
        releaseCapturedPointer(event.currentTarget)
        dragRef.current = null
    }

    const handleCanvasClick = (event: MouseEvent<HTMLCanvasElement>): void => {
        if (draggedRef.current) return
        dispatch({ type: 'canvas', gesture: 'click', clientX: event.clientX, clientY: event.clientY })
    }

    const handleCanvasDoubleClick = (event: MouseEvent<HTMLCanvasElement>): void => {
        if (draggedRef.current) return
        dispatch({ type: 'canvas', gesture: 'double-click', clientX: event.clientX, clientY: event.clientY })
    }

    const handleCanvasKeyDown = (event: KeyboardEvent<HTMLCanvasElement>): void => {
        if (['Enter', 'Escape', 'f', 'F', '+', '=', '-', '_', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault()
        }
        if (event.key === 'Escape') {
            releaseCapturedPointer(event.currentTarget)
            dragRef.current = null
        }
        dispatch({ type: 'keyboard', key: event.key })
    }

    return {
        handlePointerDown,
        handlePointerMove,
        handlePointerUp,
        handlePointerCancel,
        handleCanvasClick,
        handleCanvasDoubleClick,
        handleCanvasKeyDown
    }
}
