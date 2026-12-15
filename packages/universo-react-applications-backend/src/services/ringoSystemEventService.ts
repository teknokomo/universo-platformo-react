import { isValidUuid, isUuidV7, type DbExecutor } from '@universo-react/utils'
import { withTransactionSavepoint } from '@universo-react/utils/database'
import { playCanvasRingoSystemEventSchema, type PlayCanvasRingoSystemEvent } from '@teknokomo/platformo-react-contracts/playcanvas/ringo'
import { listAuthorizedRingoSystemEventProviderScopes, RINGO_SYSTEM_EVENT_PROVIDER_SCOPE_LIMIT } from '../persistence/ringoStore'
import { appendPrivateRingoSystemEvent } from '../persistence/ringoSystemEventStore'

export async function recordRingoSystemEvent(
    executor: DbExecutor,
    input: {
        applicationId: string
        workspaceId: string | null
        recipientUserId: string
        eventKey: string
        event: PlayCanvasRingoSystemEvent
    }
): Promise<void> {
    if (
        !isUuidV7(input.applicationId) ||
        (input.workspaceId !== null && !isUuidV7(input.workspaceId)) ||
        !isValidUuid(input.recipientUserId) ||
        input.eventKey.length < 1 ||
        input.eventKey.length > 512
    ) {
        throw new Error('Ringo system event scope is invalid')
    }
    const event = playCanvasRingoSystemEventSchema.parse(input.event)
    await withTransactionSavepoint(executor, async (tx) => {
        const providerScopes = await listAuthorizedRingoSystemEventProviderScopes(tx, {
            applicationId: input.applicationId,
            actorId: input.recipientUserId,
            workspaceId: input.workspaceId
        })
        if (providerScopes.length > RINGO_SYSTEM_EVENT_PROVIDER_SCOPE_LIMIT) {
            throw new Error('Ringo system event exceeds the provider scope limit')
        }

        for (const providerScope of providerScopes) {
            await appendPrivateRingoSystemEvent(tx, {
                applicationId: providerScope.providerApplicationId,
                workspaceId: providerScope.providerWorkspaceId,
                recipientUserId: input.recipientUserId,
                eventKey: input.eventKey,
                event
            })
        }
    })
}
