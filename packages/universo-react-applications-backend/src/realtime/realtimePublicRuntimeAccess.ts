import type { DbExecutor } from '@universo-react/utils'
import { resolvePublicDashboardWorkspace } from '../services/applicationWorkspaces'
import { setPublicWorkspaceContext } from '../shared/publicRuntimeAccess'
import { resolvePublicApplication } from '../services/publicApplicationRuntime'

export interface PublishedPublicRealtimeContext {
    schemaName: string
    publicationId: string | null
    workspacesEnabled: boolean
    currentWorkspaceId: string | null
}

const readPublicationId = (installedReleaseMetadata: unknown): string | null => {
    if (!installedReleaseMetadata || typeof installedReleaseMetadata !== 'object' || Array.isArray(installedReleaseMetadata)) {
        return null
    }
    const publicationId = (installedReleaseMetadata as Record<string, unknown>).publicationId
    return typeof publicationId === 'string' ? publicationId : null
}

/** Keep the public application state, workspace, and realtime config in one published snapshot. */
export const withPublishedPublicRealtimeApplication = async <T>(
    executor: DbExecutor,
    applicationId: string,
    requestedWorkspaceId: string | null | undefined,
    work: (transaction: DbExecutor, context: PublishedPublicRealtimeContext) => Promise<T>
): Promise<T> =>
    executor.transaction(async (transaction) => {
        await transaction.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')

        const { application } = await resolvePublicApplication(transaction, applicationId)
        const publicWorkspace = application.workspacesEnabled
            ? await resolvePublicDashboardWorkspace(transaction, application.schemaName)
            : null
        const currentWorkspaceId = publicWorkspace?.workspaceId ?? null
        if (
            (application.workspacesEnabled && !currentWorkspaceId) ||
            (requestedWorkspaceId != null && requestedWorkspaceId !== currentWorkspaceId)
        ) {
            throw Object.assign(new Error('Realtime workspace is not available'), { statusCode: 403 })
        }
        const workspaceAvailable = await setPublicWorkspaceContext(transaction, application.schemaName, currentWorkspaceId)
        if (!workspaceAvailable) {
            throw Object.assign(new Error('Realtime workspace is not available'), { statusCode: 403 })
        }

        return work(transaction, {
            schemaName: application.schemaName,
            publicationId: readPublicationId(application.installedReleaseMetadata),
            workspacesEnabled: application.workspacesEnabled,
            currentWorkspaceId
        })
    })
