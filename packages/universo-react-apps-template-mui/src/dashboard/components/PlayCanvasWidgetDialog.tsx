import { useTranslation } from 'react-i18next'
import Button from '@mui/material/Button'
import LinearProgress from '@mui/material/LinearProgress'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import type { PlayCanvasWidgetDialogModel } from '@universo-react/playcanvas-host'
import StandardDialog from '../../components/dialogs/StandardDialog'
import { resolvePlayCanvasWidgetText } from './playcanvasWidgetPresentation'

interface PlayCanvasWidgetDialogProps {
    dialog: PlayCanvasWidgetDialogModel | null
    open: boolean
    onClose(): void
    onFieldChange(fieldId: string, value: string): void
    onAction(actionId: string): void
}

export default function PlayCanvasWidgetDialog({ dialog, open, onClose, onFieldChange, onAction }: PlayCanvasWidgetDialogProps) {
    const { t } = useTranslation('apps')
    if (!dialog) return null

    return (
        <StandardDialog
            open={open}
            onClose={onClose}
            title={resolvePlayCanvasWidgetText(dialog.title, t)}
            maxWidth='sm'
            fullWidth
            actions={
                <Button type='button' variant='outlined' onClick={onClose} data-testid={`${dialog.id}-dialog-close`}>
                    {dialog.closeLabel ? resolvePlayCanvasWidgetText(dialog.closeLabel, t) : t('common.close', 'Close')}
                </Button>
            }
        >
            <Stack spacing={2} sx={{ minWidth: 0, maxWidth: '100%' }} data-testid={`${dialog.id}-panel`}>
                {dialog.sections.map((section) => (
                    <Stack key={section.id} spacing={1} sx={{ minWidth: 0, maxWidth: '100%' }} data-testid={section.id}>
                        {section.title ? (
                            <Typography variant='subtitle2'>{resolvePlayCanvasWidgetText(section.title, t)}</Typography>
                        ) : null}
                        {section.description ? (
                            <Typography variant='body2' sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
                                {resolvePlayCanvasWidgetText(section.description, t)}
                            </Typography>
                        ) : null}
                        {section.rows?.map((row) => (
                            <Stack key={row.id} direction='row' spacing={1} useFlexGap sx={{ flexWrap: 'wrap', minWidth: 0 }}>
                                <Typography variant='body2' sx={{ fontWeight: 500, minWidth: 0, overflowWrap: 'anywhere' }}>
                                    {resolvePlayCanvasWidgetText(row.label, t)}
                                </Typography>
                                <Typography
                                    variant='body2'
                                    data-testid={row.id}
                                    sx={{
                                        color:
                                            row.tone === 'error'
                                                ? 'error.main'
                                                : row.tone === 'warning'
                                                ? 'warning.main'
                                                : 'text.secondary',
                                        minWidth: 0,
                                        overflowWrap: 'anywhere'
                                    }}
                                >
                                    {resolvePlayCanvasWidgetText(row.value, t)}
                                </Typography>
                            </Stack>
                        ))}
                        {section.progress ? (
                            <Stack spacing={0.5}>
                                <Typography variant='body2'>{resolvePlayCanvasWidgetText(section.progress.label, t)}</Typography>
                                <LinearProgress
                                    data-testid={`${section.id}-progress`}
                                    variant='determinate'
                                    value={
                                        section.progress.max > 0
                                            ? Math.min(100, Math.max(0, (section.progress.value / section.progress.max) * 100))
                                            : 0
                                    }
                                />
                            </Stack>
                        ) : null}
                        {section.fields?.map((field) => (
                            <TextField
                                key={field.id}
                                data-testid={field.id}
                                type={field.type}
                                label={resolvePlayCanvasWidgetText(field.label, t)}
                                value={field.value}
                                onChange={(event) => onFieldChange(field.id, event.target.value)}
                                error={field.error}
                                helperText={field.helperText ? resolvePlayCanvasWidgetText(field.helperText, t) : undefined}
                                disabled={field.disabled}
                                slotProps={{ htmlInput: { min: field.min, step: field.step } }}
                                sx={{ maxWidth: { xs: '100%', sm: 240 } }}
                            />
                        ))}
                        {section.actions?.length ? (
                            <Stack direction='row' spacing={1} useFlexGap sx={{ flexWrap: 'wrap', minWidth: 0 }}>
                                {section.actions.map((action) => (
                                    <Button
                                        key={action.id}
                                        data-testid={action.id}
                                        type='button'
                                        variant='contained'
                                        disabled={action.disabled}
                                        onClick={() => onAction(action.id)}
                                    >
                                        {resolvePlayCanvasWidgetText(action.label, t)}
                                    </Button>
                                ))}
                            </Stack>
                        ) : null}
                    </Stack>
                ))}
            </Stack>
        </StandardDialog>
    )
}
