import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import type { KeyboardEventHandler, MouseEventHandler, PointerEventHandler, Ref } from 'react'
import type { PlayCanvasWidgetViewModel } from '@universo-react/playcanvas-host'
import type { PlayCanvasCanvasHeight } from './usePlayCanvasCanvasHeight'
import { resolvePlayCanvasWidgetText } from './playcanvasWidgetPresentation'
import { useTranslation } from 'react-i18next'

interface PlayCanvasCanvasSurfaceProps {
    canvasRef: Ref<HTMLCanvasElement>
    containerRef: Ref<HTMLDivElement>
    canvasHeight: PlayCanvasCanvasHeight
    ready: boolean
    viewModel: PlayCanvasWidgetViewModel
    onClick: MouseEventHandler<HTMLCanvasElement>
    onDoubleClick: MouseEventHandler<HTMLCanvasElement>
    onKeyDown: KeyboardEventHandler<HTMLCanvasElement>
    onPointerDown: PointerEventHandler<HTMLCanvasElement>
    onPointerMove: PointerEventHandler<HTMLCanvasElement>
    onPointerUp: PointerEventHandler<HTMLCanvasElement>
    onPointerCancel: PointerEventHandler<HTMLCanvasElement>
}

export default function PlayCanvasCanvasSurface({
    canvasRef,
    containerRef,
    canvasHeight,
    ready,
    viewModel,
    onClick,
    onDoubleClick,
    onKeyDown,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel
}: PlayCanvasCanvasSurfaceProps) {
    const { t } = useTranslation('apps')
    const hudItems = ready && viewModel.hud.visible ? viewModel.hud.items : []

    return (
        <Box
            ref={containerRef}
            sx={{ position: 'relative', width: '100%', minWidth: 0, height: canvasHeight, bgcolor: '#020611', overflow: 'hidden' }}
        >
            <canvas
                ref={canvasRef}
                data-testid='playcanvas-canvas'
                aria-label={t('playcanvasCanvas.canvasLabel', 'Interactive 3D scene')}
                tabIndex={0}
                onClick={onClick}
                onDoubleClick={onDoubleClick}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onPointerLeave={onPointerCancel}
                style={{ display: 'block', width: '100%', height: '100%', touchAction: 'none', backgroundColor: '#020611' }}
            />
            {hudItems.length > 0 ? (
                <Box
                    data-testid='playcanvas-widget-hud'
                    sx={{
                        position: 'absolute',
                        top: 8,
                        left: 8,
                        p: 1,
                        borderRadius: 1,
                        bgcolor: 'rgba(2, 6, 17, 0.72)',
                        pointerEvents: 'none',
                        maxWidth: 'calc(100% - 16px)',
                        minWidth: 0
                    }}
                >
                    {hudItems.map((item) => (
                        <Typography
                            key={item.id}
                            data-testid={`playcanvas-hud-${item.id}`}
                            variant='caption'
                            sx={{
                                display: 'block',
                                color:
                                    item.tone === 'warning'
                                        ? 'warning.light'
                                        : item.tone === 'error'
                                        ? 'error.light'
                                        : item.tone === 'success'
                                        ? 'success.light'
                                        : '#e2e8f0',
                                overflowWrap: 'anywhere'
                            }}
                        >
                            {resolvePlayCanvasWidgetText(item.message, t)}
                        </Typography>
                    ))}
                </Box>
            ) : null}
        </Box>
    )
}
