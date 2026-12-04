import { useTranslation } from 'react-i18next'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import type { PlayCanvasWidgetAlertModel } from '@universo-react/playcanvas-host'
import { resolvePlayCanvasWidgetText } from './playcanvasWidgetPresentation'

export type PlayCanvasWidgetAlertSeverity = 'error' | 'info' | 'success' | 'warning'

export interface PlayCanvasWidgetAlert {
    severity: PlayCanvasWidgetAlertSeverity
    message: string
}

interface PlayCanvasWidgetAlertsProps {
    runtimeModuleAlert: PlayCanvasWidgetAlert | null
    manifestBindingAlert: PlayCanvasWidgetAlert | null
    error: string | null
    ready: boolean
    alerts: readonly PlayCanvasWidgetAlertModel[]
    onDismiss(alertId: string): void
    onAction(actionId: string): void
}

export default function PlayCanvasWidgetAlerts({
    runtimeModuleAlert,
    manifestBindingAlert,
    error,
    ready,
    alerts,
    onDismiss,
    onAction
}: PlayCanvasWidgetAlertsProps) {
    const { t } = useTranslation('apps')

    return (
        <>
            {runtimeModuleAlert ? <Alert severity={runtimeModuleAlert.severity}>{runtimeModuleAlert.message}</Alert> : null}
            {manifestBindingAlert ? <Alert severity={manifestBindingAlert.severity}>{manifestBindingAlert.message}</Alert> : null}
            {error ? <Alert severity='error'>{error}</Alert> : null}
            {!ready && !error && !runtimeModuleAlert && !manifestBindingAlert ? (
                <Alert severity='info'>{t('playcanvasCanvas.loading', 'Loading 3D scene...')}</Alert>
            ) : null}
            {ready
                ? alerts.map((alert) => (
                      <Alert
                          key={alert.id}
                          data-testid={alert.id}
                          severity={alert.tone}
                          onClose={alert.dismissible ? () => onDismiss(alert.id) : undefined}
                          action={
                              alert.action ? (
                                  <Button color='inherit' size='small' onClick={() => onAction(alert.action!.id)}>
                                      {resolvePlayCanvasWidgetText(alert.action.label, t)}
                                  </Button>
                              ) : undefined
                          }
                      >
                          {resolvePlayCanvasWidgetText(alert.message, t)}
                      </Alert>
                  ))
                : null}
        </>
    )
}
