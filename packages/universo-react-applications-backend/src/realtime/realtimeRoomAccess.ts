import type { Request } from 'express'
import { verifySupabaseJwt } from '@universo-react/auth-backend'
import { getPoolExecutor } from '@universo-react/database'
import type { DbExecutor } from '@universo-react/utils'
import { ensureApplicationAccess, resolveEffectiveRolePermissions, type ApplicationRole } from '../routes/guards'
import { findApplicationSchemaInfo } from '../persistence/applicationsStore'
import { resolveRuntimeWorkspaceAccess } from '../services/applicationWorkspaces'
import { getRequestDbExecutor } from '../utils'
import { resolveRealtimeClientCanControl } from './realtimeAccess'
import { withPublishedPublicRealtimeApplication } from './realtimePublicRuntimeAccess'
import type { RuntimeAccessValidator } from './fixedTickSceneRoomTypes'

type AuthenticatedRequest = Request & {
    user?: { id?: string }
    session?: { tokens?: { access?: string } }
}

export const resolveUserIdFromRequest = async (token: string | null, req?: Request): Promise<string | null> => {
    const authenticatedReq = req as AuthenticatedRequest | undefined
    const tokenToVerify = token || authenticatedReq?.session?.tokens?.access || null
    if (!tokenToVerify) return authenticatedReq?.user?.id ?? null
    const { payload } = await verifySupabaseJwt(tokenToVerify)
    const userId = payload.sub || payload.user_id || payload.uid
    return typeof userId === 'string' && userId.length > 0 ? userId : null
}

export const selectRealtimeDbExecutor = (accessMode: 'member' | 'public', req: Request | undefined, fallback: DbExecutor): DbExecutor =>
    accessMode === 'member' && req ? getRequestDbExecutor(req, fallback) : fallback

export const validateRuntimeAccess: RuntimeAccessValidator = async (subject, roomOptions) => {
    if (roomOptions.accessMode === 'public') {
        try {
            return await withPublishedPublicRealtimeApplication(
                getPoolExecutor(),
                roomOptions.applicationId,
                roomOptions.workspaceId,
                async (_transaction, publicRuntime) =>
                    publicRuntime.publicationId === roomOptions.publicationId &&
                    publicRuntime.currentWorkspaceId === (roomOptions.workspaceId ?? null)
            )
        } catch {
            return false
        }
    }
    if (!subject.ownerUserId) {
        return false
    }
    try {
        const executor = getPoolExecutor()
        const accessContext = await ensureApplicationAccess(executor, subject.ownerUserId, roomOptions.applicationId)
        const application = await findApplicationSchemaInfo(executor, roomOptions.applicationId)
        if (!application?.schemaName) {
            return false
        }
        const role = (accessContext.membership.role || 'member') as ApplicationRole
        if (
            subject.canControl &&
            !resolveRealtimeClientCanControl(roomOptions.accessMode, role, application.settings ?? {}, roomOptions.productId)
        ) {
            return false
        }
        if (application.workspacesEnabled) {
            const workspaceAccess = await resolveRuntimeWorkspaceAccess(executor, {
                schemaName: application.schemaName,
                workspacesEnabled: application.workspacesEnabled,
                userId: subject.ownerUserId,
                actorUserId: subject.ownerUserId,
                ensurePersonalWorkspace: false,
                allowUnassigned: resolveEffectiveRolePermissions(role, application.settings ?? {}).manageApplication === true
            })
            return Boolean(roomOptions.workspaceId && workspaceAccess.allowedWorkspaceIds.includes(roomOptions.workspaceId))
        }
        return true
    } catch {
        return false
    }
}

let runtimeAccessValidator: RuntimeAccessValidator = validateRuntimeAccess

export const setRuntimeAccessValidator = (validator: RuntimeAccessValidator | null): void => {
    runtimeAccessValidator = validator ?? validateRuntimeAccess
}

export const executeRuntimeAccessValidator = async (
    subject: Parameters<RuntimeAccessValidator>[0],
    roomOptions: Parameters<RuntimeAccessValidator>[1]
) => runtimeAccessValidator(subject, roomOptions)
