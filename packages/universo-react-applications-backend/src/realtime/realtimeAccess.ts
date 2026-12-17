import { resolveEffectiveRolePermissions, type ApplicationRole } from '../routes/guards'

const MMOOMM_PRODUCT_ID = 'universo-mmoomm'

export const resolveRealtimeClientCanControl = (
    accessMode: 'member' | 'public',
    role: ApplicationRole,
    settings?: Record<string, unknown> | null,
    productId?: string | null
): boolean =>
    accessMode === 'member' &&
    (productId === MMOOMM_PRODUCT_ID || resolveEffectiveRolePermissions(role, settings ?? {}).editContent === true)

export const selectRealtimeControllerSessionId = (
    clients: readonly { sessionId: string }[],
    clientControl: ReadonlyMap<string, boolean>,
    excludedSessionId?: string
): string | null =>
    clients.find((candidate) => candidate.sessionId !== excludedSessionId && clientControl.get(candidate.sessionId) === true)?.sessionId ??
    null

const REALTIME_MATCHMAKE_METHODS = new Set(['join', 'joinOrCreate'])

export const isRealtimeMatchmakeMethodAllowed = (method: string): boolean => REALTIME_MATCHMAKE_METHODS.has(method)
