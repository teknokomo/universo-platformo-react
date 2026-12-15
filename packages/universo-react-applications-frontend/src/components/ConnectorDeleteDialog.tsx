import { useTranslation } from 'react-i18next'
import { ConfirmDeleteDialog } from '@universo-react/template-mui/components/dialogs'
import type { Connector } from '../types'
import { getVLCString } from '../types'

export interface ConnectorDeleteDialogProps {
    /** Whether the dialog is open */
    open: boolean
    /** The connector that represents one publication source */
    connector: Connector | null
    /** Application ID for the owning application */
    applicationId: string
    /** Callback when dialog is closed */
    onClose: () => void
    /** Callback when delete is confirmed */
    onConfirm: (connector: Connector) => Promise<void> | void
    /** Whether delete operation is in progress */
    isDeleting?: boolean
    /** Error shown when removing the source fails */
    error?: string
    /** Current UI locale for connector name display */
    uiLocale?: string
}

/** Confirmation for removing an application publication source. */
export function ConnectorDeleteDialog({
    open,
    connector,
    onClose,
    onConfirm,
    isDeleting = false,
    error,
    uiLocale = 'en'
}: ConnectorDeleteDialogProps) {
    const { t } = useTranslation('applications')

    if (!connector) return null

    const connectorName = getVLCString(connector.name, uiLocale) || t('connectors.unnamedSource', 'Publication source')

    return (
        <ConfirmDeleteDialog
            open={open}
            title={t('connectors.deleteDialog.title', 'Remove publication source?')}
            description={t('connectors.deleteDialog.confirmation', {
                name: connectorName,
                defaultValue:
                    'Remove “{{name}}” from this application? The linked publication and its source metahub will remain unchanged.'
            })}
            confirmButtonText={t('connectors.deleteDialog.confirm', 'Remove source')}
            deletingButtonText={t('connectors.deleteDialog.deleting', 'Removing…')}
            cancelButtonText={t('connectors.deleteDialog.cancel', 'Cancel')}
            loading={isDeleting}
            error={error}
            onCancel={onClose}
            onConfirm={() => onConfirm(connector)}
            entityName={connectorName}
            entityType='publication source'
        />
    )
}

export default ConnectorDeleteDialog
