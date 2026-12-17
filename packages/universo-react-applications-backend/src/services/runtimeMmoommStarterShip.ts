import { UpdateFailure } from '../shared/runtimeHelpers'
import type { MmoommDomainRow, createMmoommDomainStore } from '../persistence/runtimeMmoommDomainStore'
import { commandUnavailable, OBJECTS, readString } from './runtimeMmoommCommandSupport'
import type { MmoommRuntimeCommandContext } from './runtimeMmoommCommandTypes'

type RuntimeDomainStore = ReturnType<typeof createMmoommDomainStore>

/** Finds or creates the actor's starter ship under the shared cross-command advisory lock. */
export const ensureMmoommStarterShip = async (
    store: RuntimeDomainStore,
    context: Pick<MmoommRuntimeCommandContext, 'applicationId' | 'actorId' | 'workspaceId'>,
    requestedShipId?: string
): Promise<MmoommDomainRow> => {
    if (requestedShipId !== undefined) {
        const ship = await store.findById(OBJECTS.ship, requestedShipId)
        if (readString(ship.fields.OwnerUserId) !== context.actorId) {
            throw new UpdateFailure(404, { error: 'Runtime object or row was not found', code: 'RUNTIME_COMMAND_NOT_FOUND' })
        }
        return ship
    }

    await store.lockAdvisory(`mmoomm-starter-ship:${context.applicationId}:${context.workspaceId ?? 'global'}:${context.actorId}`)
    const existing = await store.findByField(OBJECTS.ship, 'OwnerUserId', context.actorId)
    if (existing) return existing

    const world = await store.findByField(OBJECTS.world, 'IsDefault', true)
    if (!world) return commandUnavailable()
    return store.insert({
        codename: OBJECTS.ship,
        values: {
            NameEn: 'Rookie Ship',
            NameRu: 'Стартовый корабль',
            OwnerUserId: context.actorId,
            WorldId: world.id,
            PositionX: 0,
            PositionY: 0,
            PositionZ: 0,
            ControllerFencingToken: 0
        }
    })
}
