import { useTranslation } from 'react-i18next'
import Box from '@mui/material/Box'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import type { PlayCanvasWidgetChoicePanel as PlayCanvasWidgetChoicePanelModel } from '@universo-react/playcanvas-host'
import { resolvePlayCanvasWidgetText } from './playcanvasWidgetPresentation'

interface PlayCanvasChoicePanelProps {
    panel: PlayCanvasWidgetChoicePanelModel
    onSelect(panelId: string, value: string): void
}

export default function PlayCanvasWidgetChoicePanel({ panel, onSelect }: PlayCanvasChoicePanelProps) {
    const { t } = useTranslation('apps')
    if (panel.choices.length === 0) return null

    return (
        <Box
            data-testid={`playcanvas-widget-panel-${panel.id}`}
            sx={{
                mb: 1,
                p: 1,
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                bgcolor: 'background.default',
                minWidth: 0,
                '@media (max-width: 900px), (max-height: 700px)': {
                    maxHeight: 104,
                    overflowY: 'auto'
                }
            }}
        >
            <Stack
                direction='row'
                spacing={1}
                sx={{
                    mb: 1,
                    minWidth: 0,
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    rowGap: 0.5,
                    '@media (max-width: 900px), (max-height: 700px)': { mb: 0.5 }
                }}
            >
                <Typography variant='subtitle2' sx={{ minWidth: 0 }}>
                    {resolvePlayCanvasWidgetText(panel.label, t)}
                </Typography>
                {panel.selectedSummary ? (
                    <Typography
                        variant='caption'
                        data-testid={`playcanvas-widget-panel-${panel.id}-selected`}
                        sx={{ color: 'text.secondary', minWidth: 0 }}
                    >
                        {resolvePlayCanvasWidgetText(panel.selectedSummary, t)}
                    </Typography>
                ) : null}
            </Stack>
            <Stack
                direction='row'
                spacing={0.75}
                useFlexGap
                sx={{
                    flexWrap: 'wrap',
                    minWidth: 0,
                    '@media (max-width: 900px), (max-height: 700px)': {
                        flexWrap: 'nowrap',
                        overflowX: 'auto',
                        overflowY: 'hidden',
                        pb: 0.5
                    }
                }}
            >
                {panel.choices.map((choice) => (
                    <Box
                        key={choice.value}
                        component='button'
                        type='button'
                        data-testid={`playcanvas-widget-choice-${panel.id}-${choice.value}`}
                        aria-pressed={choice.pressed}
                        onClick={() => onSelect(panel.id, choice.value)}
                        sx={{
                            appearance: 'none',
                            border: 1,
                            borderColor: choice.pressed ? 'primary.main' : 'divider',
                            borderRadius: 1,
                            bgcolor: choice.pressed ? 'action.selected' : 'background.paper',
                            color: 'text.primary',
                            cursor: 'pointer',
                            font: 'inherit',
                            px: 1,
                            py: 0.5,
                            minWidth: 0,
                            maxWidth: { xs: '100%', sm: 220 },
                            '@media (max-width: 900px), (max-height: 700px)': { flex: '0 0 auto', maxWidth: 180, py: 0.375 },
                            textAlign: 'left',
                            '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 }
                        }}
                    >
                        <Typography component='span' variant='caption' sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
                            {resolvePlayCanvasWidgetText(choice.label, t)}
                        </Typography>
                        {choice.detail ? (
                            <Typography
                                component='span'
                                variant='caption'
                                sx={{ color: 'text.secondary', display: 'block', overflowWrap: 'anywhere' }}
                            >
                                {resolvePlayCanvasWidgetText(choice.detail, t)}
                            </Typography>
                        ) : null}
                    </Box>
                ))}
            </Stack>
        </Box>
    )
}
