import type { ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import AccountBalanceWalletRoundedIcon from '@mui/icons-material/AccountBalanceWalletRounded'
import CenterFocusStrongRoundedIcon from '@mui/icons-material/CenterFocusStrongRounded'
import LocalFireDepartmentRoundedIcon from '@mui/icons-material/LocalFireDepartmentRounded'
import MyLocationRoundedIcon from '@mui/icons-material/MyLocationRounded'
import PauseRoundedIcon from '@mui/icons-material/PauseRounded'
import RotateLeftRoundedIcon from '@mui/icons-material/RotateLeftRounded'
import RotateRightRoundedIcon from '@mui/icons-material/RotateRightRounded'
import ZoomInRoundedIcon from '@mui/icons-material/ZoomInRounded'
import ZoomOutRoundedIcon from '@mui/icons-material/ZoomOutRounded'
import type { PlayCanvasWidgetActionModel, PlayCanvasWidgetViewModel } from '@universo-react/playcanvas-host'
import { resolvePlayCanvasWidgetText } from './playcanvasWidgetPresentation'

const ACTION_ICONS: Record<PlayCanvasWidgetActionModel['icon'], ComponentType<{ fontSize?: 'small' }>> = {
    dialog: AccountBalanceWalletRoundedIcon,
    action: LocalFireDepartmentRoundedIcon,
    navigate: MyLocationRoundedIcon,
    stop: PauseRoundedIcon,
    'reset-view': CenterFocusStrongRoundedIcon,
    'zoom-in': ZoomInRoundedIcon,
    'zoom-out': ZoomOutRoundedIcon,
    'rotate-left': RotateLeftRoundedIcon,
    'rotate-right': RotateRightRoundedIcon
}

interface PlayCanvasWidgetToolbarProps {
    title: string
    viewModel: PlayCanvasWidgetViewModel
    canControlScene: boolean
    onAction(action: PlayCanvasWidgetActionModel): void
}

export default function PlayCanvasWidgetToolbar({ title, viewModel, canControlScene, onAction }: PlayCanvasWidgetToolbarProps) {
    const { t } = useTranslation('apps')

    return (
        <Stack direction='row' spacing={1} sx={{ mb: 1, minWidth: 0, flexWrap: 'wrap', rowGap: 1, alignItems: 'center' }}>
            <Typography variant='h6' data-testid='playcanvas-widget-title' sx={{ flex: { xs: '0 0 100%', sm: '1 1 auto' }, minWidth: 0 }}>
                {title}
            </Typography>
            <Typography
                variant='caption'
                role='status'
                aria-live='polite'
                data-testid={viewModel.status.testId ?? 'playcanvas-widget-status'}
                sx={{ color: 'text.secondary', minWidth: 0 }}
            >
                {resolvePlayCanvasWidgetText(viewModel.status.message, t)}
            </Typography>
            {viewModel.participants.total > 0 ? (
                <Typography variant='caption' data-testid='playcanvas-participants-status' sx={{ color: 'text.secondary', minWidth: 0 }}>
                    {canControlScene
                        ? t('playcanvasCanvas.participantsStatus', {
                              defaultValue: `Ships: ${viewModel.participants.total} (you + ${viewModel.participants.remote} remote)`,
                              total: viewModel.participants.total,
                              remote: viewModel.participants.remote
                          })
                        : t('playcanvasCanvas.participantsViewOnlyStatus', {
                              defaultValue: `Ships: ${viewModel.participants.total} (view only)`,
                              total: viewModel.participants.total
                          })}
                </Typography>
            ) : null}
            {viewModel.showViewOnly ? (
                <Typography variant='caption' data-testid='playcanvas-control-mode' sx={{ color: 'text.secondary', minWidth: 0 }}>
                    {t('playcanvasCanvas.viewOnly', 'View only')}
                </Typography>
            ) : null}
            {viewModel.actions.map((action) => {
                const label = resolvePlayCanvasWidgetText(action.label, t)
                const Icon = ACTION_ICONS[action.icon]
                return (
                    <Tooltip key={action.id} title={label}>
                        <span>
                            <IconButton
                                aria-label={label}
                                data-testid={`playcanvas-action-${action.id}`}
                                onClick={() => onAction(action)}
                                disabled={action.disabled}
                                size='small'
                                sx={{ '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}
                            >
                                <Icon fontSize='small' />
                            </IconButton>
                        </span>
                    </Tooltip>
                )
            })}
        </Stack>
    )
}
